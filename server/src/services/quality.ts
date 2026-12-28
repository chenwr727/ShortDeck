/**
 * 成片验收：对合成好的 _output.mp4 做成片级探测，产出结构化报告。
 *
 * 只看最终交付物，不看中间产物：容器 / 分辨率 / 帧率 / 音视频流 / 时长漂移 /
 * 黑场 / 音量与削波 / 长静音，外加合成阶段带过来的业务告警（缺版式卡、无实拍素材兜底）。
 * 判定分为 pass（通过）/ warn（通过但有提醒）/ fail（不通过），fail 不会删掉成片，
 * 由界面明确展示给用户。
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { findBinary } from "./deps.js";
import type { QualityCheck, QualityReport, QualityStatus } from "../types.js";

const execFileAsync = promisify(execFile);

/** 成片验收报告文件名（任务工作区内） */
export const QUALITY_REPORT_FILE = "_quality-report.json";
/** 合成阶段写下的计划元数据，缓存复用成片时据此重放验收 */
export const COMPOSE_META_FILE = "_compose-meta.json";

/** 黑场检测的最短持续秒数（比它短的不算黑场，避免把单帧转场闪黑当问题） */
export const BLACK_DETECT_MIN_SEC = 0.5;
/** 静音检测阈值与最短持续秒数 */
export const SILENCE_DETECT_DB = -50;
export const SILENCE_DETECT_MIN_SEC = 3;

export interface QualityContext {
  /** 期望分辨率 */
  width: number;
  /** 期望分辨率 */
  height: number;
  /** 期望帧率 */
  fps: number;
  /** 计划时长（秒）；拿不到时跳过时长漂移判定并给出提醒 */
  expectedDurationSec?: number;
  /** 合成时缺了几张已确认的版式卡 */
  missingCards?: number;
  /** 本次合成是否配置了已确认的版式卡；没有配置时（旧任务 / 关闭版式）不报「缺卡」检查项 */
  cardsExpected?: boolean;
  /** 没有可用实拍素材、改用设计卡或分镜兜底的段落数 */
  fallbackSections?: number;
  /** 合成实际使用的转场秒数；0 表示无转场 */
  transitionSec?: number;
  /** 成片指纹（缓存复用时用于确认报告仍对得上） */
  fingerprint?: string;
  /** 成片文件戳（大小:时间戳） */
  outputStamp?: string;
}

/** 合成阶段写盘的计划元数据 */
export interface ComposeMeta {
  fingerprint?: string;
  width: number;
  height: number;
  fps: number;
  expectedDurationSec?: number;
  transitionSec?: number;
  missingCards?: number;
  cardsExpected?: boolean;
  fallbackSections?: number;
}

export interface VideoStreamInfo {
  codec: string;
  width: number;
  height: number;
  /** 由 r_frame_rate 换算的数值帧率 */
  fps: number | null;
}

export interface AudioStreamInfo {
  codec: string;
  sampleRate: number | null;
  channels: number | null;
}

export interface MediaProbe {
  formatName: string;
  durationSec: number;
  sizeBytes: number;
  /** 取面积最大的非封面视频流 */
  video: VideoStreamInfo | null;
  audio: AudioStreamInfo | null;
  videoStreams: number;
  audioStreams: number;
}

export interface BlackSegment {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface SilenceSegment {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface OutputScan {
  black: BlackSegment[];
  silences: SilenceSegment[];
  meanVolumeDb?: number;
  maxVolumeDb?: number;
}

export interface QualityInput {
  probe: MediaProbe;
  /** 画面/音频扫描结果；null 表示未执行或失败 */
  scan: OutputScan | null;
  /** 扫描失败原因（scan 为 null 时） */
  scanError?: string;
  ctx: QualityContext;
  tools?: { ffmpeg?: string; ffprobe?: string };
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  sample_rate?: string;
  channels?: number;
  disposition?: { attached_pic?: number };
}

interface ProbeJson {
  streams?: ProbeStream[];
  format?: { format_name?: string; duration?: string; size?: string };
}

/** "24/1" / "24000/1001" / "24" → 数值帧率 */
export function parseFrameRate(value: string | undefined | null): number | null {
  if (!value) return null;
  const text = String(value).trim();
  if (!text) return null;
  const [numText, denText] = text.split("/");
  const num = Number(numText);
  const den = denText === undefined ? 1 : Number(denText);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0 || num <= 0) return null;
  const fps = num / den;
  return Number.isFinite(fps) && fps > 0 ? fps : null;
}

/** 解析 ffprobe -of json 的输出；缺少关键信息（时长/分辨率）时视为无法读取 */
export function parseProbeJson(raw: string): MediaProbe {
  const data = JSON.parse(raw) as ProbeJson;
  const streams = Array.isArray(data.streams) ? data.streams : [];
  let videoStreams = 0;
  let audioStreams = 0;
  let video: VideoStreamInfo | null = null;
  let audio: AudioStreamInfo | null = null;

  for (const s of streams) {
    if (s.codec_type === "video") {
      // 封面图是 attached_pic，不算视频流
      if (s.disposition?.attached_pic) continue;
      videoStreams += 1;
      const w = Number(s.width);
      const h = Number(s.height);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        if (!video || w * h > video.width * video.height) {
          video = {
            codec: String(s.codec_name ?? "unknown"),
            width: w,
            height: h,
            fps: parseFrameRate(s.r_frame_rate ?? s.avg_frame_rate),
          };
        }
      }
    } else if (s.codec_type === "audio") {
      audioStreams += 1;
      if (!audio) {
        const sr = Number(s.sample_rate);
        const ch = Number(s.channels);
        audio = {
          codec: String(s.codec_name ?? "unknown"),
          sampleRate: Number.isFinite(sr) && sr > 0 ? sr : null,
          channels: Number.isFinite(ch) && ch > 0 ? ch : null,
        };
      }
    }
  }

  const duration = Number(data.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error("成片时长读不出来（文件可能不完整）");
  }
  return {
    formatName: String(data.format?.format_name ?? ""),
    durationSec: duration,
    sizeBytes: Number(data.format?.size) > 0 ? Number(data.format?.size) : 0,
    video,
    audio,
    videoStreams,
    audioStreams,
  };
}

/** 解析 blackdetect 的 stderr 行 */
export function parseBlackSegments(stderr: string): BlackSegment[] {
  const out: BlackSegment[] = [];
  const re = /black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr)) !== null) {
    const startSec = Number(m[1]);
    const endSec = Number(m[2]);
    const durationSec = Number(m[3]);
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && Number.isFinite(durationSec)) {
      out.push({ startSec, endSec, durationSec });
    }
  }
  return out;
}

/** 解析 volumedetect 的 stderr 行 */
export function parseVolume(stderr: string): { meanVolumeDb?: number; maxVolumeDb?: number } {
  const mean = /mean_volume:\s*(-?[\d.]+)\s*dB/.exec(stderr);
  const max = /max_volume:\s*(-?[\d.]+)\s*dB/.exec(stderr);
  const result: { meanVolumeDb?: number; maxVolumeDb?: number } = {};
  if (mean) {
    const v = Number(mean[1]);
    if (Number.isFinite(v)) result.meanVolumeDb = v;
  }
  if (max) {
    const v = Number(max[1]);
    if (Number.isFinite(v)) result.maxVolumeDb = v;
  }
  return result;
}

/**
 * 解析 silencedetect 的 stderr。
 * ffmpeg 只在静音结束时打印 silence_end；到结尾仍在静音时只打印了 silence_start，
 * 这里把没有配对的起点按 totalDuration 收尾（拿不到时长就忽略该段）。
 */
export function parseSilences(stderr: string, totalDurationSec?: number): SilenceSegment[] {
  const out: SilenceSegment[] = [];
  let openStart: number | null = null;
  for (const line of stderr.split("\n")) {
    const start = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (start) {
      const v = Number(start[1]);
      if (Number.isFinite(v)) openStart = Math.max(0, v);
      continue;
    }
    const end = /silence_end:\s*(-?[\d.]+)(?:\s*\|\s*silence_duration:\s*(-?[\d.]+))?/.exec(line);
    if (end && openStart !== null) {
      const endSec = Number(end[1]);
      if (Number.isFinite(endSec) && endSec >= openStart) {
        const durationSec =
          end[2] !== undefined && Number.isFinite(Number(end[2])) ? Number(end[2]) : endSec - openStart;
        out.push({ startSec: openStart, endSec, durationSec });
      }
      openStart = null;
    }
  }
  if (openStart !== null && totalDurationSec !== undefined && Number.isFinite(totalDurationSec)) {
    const endSec = Math.max(openStart, totalDurationSec);
    if (endSec - openStart > 0) out.push({ startSec: openStart, endSec, durationSec: endSec - openStart });
  }
  return out;
}

/** 解析单次扫描的完整 stderr（blackdetect + silencedetect + volumedetect 合并输出） */
export function parseOutputScan(stderr: string, totalDurationSec?: number): OutputScan {
  const volume = parseVolume(stderr);
  return {
    black: parseBlackSegments(stderr),
    silences: parseSilences(stderr, totalDurationSec),
    ...(volume.meanVolumeDb !== undefined ? { meanVolumeDb: volume.meanVolumeDb } : {}),
    ...(volume.maxVolumeDb !== undefined ? { maxVolumeDb: volume.maxVolumeDb } : {}),
  };
}

function round1(value: number): string {
  return value.toFixed(1);
}

function round2(value: number): string {
  return value.toFixed(2);
}

function fmtSec(value: number): string {
  return `${round1(value)}s`;
}

/**
 * 纯判定：不碰 IO。输入探测结果与扫描结果，输出验收报告。
 *
 * 阈值：
 * - 时长漂移：允许 max(1.0s, 计划 3%)，超过 max(3.0s, 计划 10%) 不通过
 * - 黑场：转场本身带出的黑场允许（max(1.0s, 转场+0.5s)），超过 2.5 倍且 ≥3s 不通过
 * - 音量：平均 ≤ -45 dB 视为近乎无声（不通过），< -32 dB 提醒；峰值 ≥ -0.05 dB 提醒可能削波
 */
export function evaluateQuality(input: QualityInput): QualityReport {
  const { probe, scan, scanError, ctx, tools } = input;
  const checks: QualityCheck[] = [];

  // 1) 容器
  if (probe.formatName.toLowerCase().includes("mp4")) {
    checks.push({ id: "container", status: "pass", detail: "MP4 容器" });
  } else {
    checks.push({
      id: "container",
      status: "warn",
      detail: `容器格式为 ${probe.formatName || "未知"}，不是 MP4`,
    });
  }

  // 2) 视频流
  if (probe.videoStreams === 0 || !probe.video) {
    checks.push({ id: "video-stream", status: "fail", detail: "成片里没有可读的视频流" });
  } else {
    checks.push({
      id: "video-stream",
      status: probe.videoStreams > 1 ? "warn" : "pass",
      detail: probe.videoStreams > 1 ? `有 ${probe.videoStreams} 条视频流，播放器可能只取第一条` : "1 条视频流",
    });
  }

  // 3) 分辨率
  if (probe.video) {
    const matched = probe.video.width === ctx.width && probe.video.height === ctx.height;
    checks.push({
      id: "resolution",
      status: matched ? "pass" : "fail",
      detail: `成片 ${probe.video.width}×${probe.video.height}，计划 ${ctx.width}×${ctx.height}`,
      threshold: `${ctx.width}×${ctx.height}`,
    });
  }

  // 4) 帧率
  if (probe.video) {
    const actual = probe.video.fps;
    if (actual === null) {
      checks.push({ id: "fps", status: "warn", detail: "读不出成片帧率" });
    } else {
      const matched = Math.abs(actual - ctx.fps) <= 0.05;
      checks.push({
        id: "fps",
        status: matched ? "pass" : "warn",
        detail: `成片 ${Number.isInteger(actual) ? actual : actual.toFixed(2)} fps，计划 ${ctx.fps} fps`,
        threshold: `${ctx.fps} fps ±0.05`,
      });
    }
  }

  // 5) 视频编码
  if (probe.video) {
    const h264 = probe.video.codec === "h264";
    checks.push({
      id: "video-codec",
      status: h264 ? "pass" : "warn",
      detail: `视频编码 ${probe.video.codec}${h264 ? "" : "（预期 h264）"}`,
      threshold: "h264",
    });
  }

  // 6) 音轨
  if (probe.audioStreams === 0 || !probe.audio) {
    checks.push({ id: "audio-stream", status: "fail", detail: "成片没有音轨" });
  } else {
    checks.push({
      id: "audio-stream",
      status: probe.audioStreams > 1 ? "warn" : "pass",
      detail: probe.audioStreams > 1 ? `有 ${probe.audioStreams} 条音轨` : "1 条音轨",
    });
    const aac = probe.audio.codec === "aac";
    checks.push({
      id: "audio-codec",
      status: aac ? "pass" : "warn",
      detail: `音频编码 ${probe.audio.codec}${aac ? "" : "（预期 aac）"}`,
      threshold: "aac",
    });
  }

  // 7) 时长漂移
  if (ctx.expectedDurationSec !== undefined && ctx.expectedDurationSec > 0) {
    const expected = ctx.expectedDurationSec;
    const actual = probe.durationSec;
    const diff = Math.abs(actual - expected);
    const warnAt = Math.max(1.0, expected * 0.03);
    const failAt = Math.max(3.0, expected * 0.1);
    const status: QualityStatus = diff > failAt ? "fail" : diff > warnAt ? "warn" : "pass";
    checks.push({
      id: "duration",
      status,
      detail: `成片 ${fmtSec(actual)}，计划 ${fmtSec(expected)}，偏差 ${round2(diff)}s（${round1((diff / expected) * 100)}%）`,
      threshold: `偏差 ≤ ${round2(warnAt)}s 通过；> ${round2(failAt)}s 不通过`,
    });
  } else {
    checks.push({
      id: "duration",
      status: "warn",
      detail: "缺少合成计划时长，未校验时长漂移",
    });
  }

  // 8) 画面 / 音频扫描
  if (scanError) {
    checks.push({ id: "scan", status: "warn", detail: `画面与音频扫描未完成：${scanError}` });
  }
  if (scan) {
    if (probe.video) {
      const longest = scan.black.reduce((max, seg) => Math.max(max, seg.durationSec), 0);
      const total = scan.black.reduce((sum, seg) => sum + seg.durationSec, 0);
      const warnAt = Math.max(1.0, (ctx.transitionSec ?? 0) + 0.5);
      const failAt = Math.max(3.0, warnAt * 2.5);
      const status: QualityStatus = longest > failAt ? "fail" : longest > warnAt ? "warn" : "pass";
      checks.push({
        id: "black",
        status,
        detail: scan.black.length
          ? `最长连续黑场 ${fmtSec(longest)}，合计 ${fmtSec(total)}（${scan.black.length} 段）`
          : `未检测到 ≥${BLACK_DETECT_MIN_SEC}s 的连续黑场`,
        threshold: `> ${round1(warnAt)}s 提醒；> ${round1(failAt)}s 不通过`,
      });
    }
    if (probe.audio) {
      const mean = scan.meanVolumeDb;
      const max = scan.maxVolumeDb;
      if (mean === undefined || max === undefined) {
        checks.push({ id: "volume", status: "warn", detail: "未能读出成片音量" });
      } else {
        let status: QualityStatus = "pass";
        let note = `平均 ${mean.toFixed(1)} dB，峰值 ${max.toFixed(1)} dB`;
        if (mean <= -45) {
          status = "fail";
          note += "；平均音量过低，成片近乎无声";
        } else if (mean < -32) {
          status = "warn";
          note += "；平均音量偏低";
        }
        if (max >= -0.05) {
          if (status === "pass") status = "warn";
          note += "；峰值接近 0 dB，可能已削波";
        }
        checks.push({
          id: "volume",
          status,
          detail: note,
          threshold: "平均 ≤ -45 dB 不通过；< -32 dB 提醒；峰值 ≥ -0.05 dB 提醒",
        });
      }

      const longestSilence = scan.silences.reduce((max, seg) => Math.max(max, seg.durationSec), 0);
      const totalSilence = scan.silences.reduce((sum, seg) => sum + seg.durationSec, 0);
      const warnSilence = Math.max(8, probe.durationSec * 0.15);
      const failSilence = Math.max(30, probe.durationSec * 0.4);
      const status: QualityStatus =
        longestSilence > failSilence ? "fail" : longestSilence > warnSilence ? "warn" : "pass";
      checks.push({
        id: "silence",
        status,
        detail: scan.silences.length
          ? `最长连续静音 ${fmtSec(longestSilence)}，合计 ${fmtSec(totalSilence)}（${scan.silences.length} 段）`
          : `未检测到 ≥${SILENCE_DETECT_MIN_SEC}s 的连续静音`,
        threshold: `> ${round1(warnSilence)}s 提醒；> ${round1(failSilence)}s 不通过`,
      });
    }
  }

  // 9) 合成时带过来的业务告警
  if (ctx.missingCards !== undefined && (ctx.missingCards > 0 || ctx.cardsExpected !== false)) {
    checks.push({
      id: "missing-cards",
      status: ctx.missingCards > 0 ? "fail" : "pass",
      detail:
        ctx.missingCards > 0
          ? `缺 ${ctx.missingCards} 张已确认的版式卡，成片与确认内容不一致`
          : "已确认的版式卡均已渲入",
    });
  }
  if (ctx.fallbackSections !== undefined && ctx.fallbackSections > 0) {
    checks.push({
      id: "fallback-footage",
      status: "warn",
      detail: `${ctx.fallbackSections} 段没有可用实拍素材，已用设计卡或分镜场景替代`,
    });
  }

  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const c of checks) counts[c.status] += 1;
  const status: QualityStatus = counts.fail > 0 ? "fail" : counts.warn > 0 ? "warn" : "pass";

  const report: QualityReport = {
    checkedAt: new Date().toISOString(),
    probe: probe.video
      ? {
          durationSec: probe.durationSec,
          width: probe.video.width,
          height: probe.video.height,
          ...(probe.video.codec ? { videoCodec: probe.video.codec } : {}),
          ...(probe.audio ? { audioCodec: probe.audio.codec } : {}),
          ...(probe.video.fps !== null
            ? { fps: `${Number.isInteger(probe.video.fps) ? probe.video.fps : round2(probe.video.fps)}` }
            : {}),
          ...(probe.audio?.sampleRate ? { audioSampleRate: probe.audio.sampleRate } : {}),
          ...(probe.audio?.channels ? { audioChannels: probe.audio.channels } : {}),
        }
      : undefined,
    ...(ctx.expectedDurationSec !== undefined ? { plannedDurationSec: ctx.expectedDurationSec } : {}),
    status,
    checks,
    counts,
    ...(tools ? { tools } : {}),
    ...(ctx.fingerprint ? { fingerprint: ctx.fingerprint } : {}),
    ...(ctx.outputStamp ? { outputStamp: ctx.outputStamp } : {}),
  };
  if (!report.probe) delete report.probe;
  return report;
}

const EMPTY_COUNTS = { pass: 0, warn: 0, fail: 0 };

/** ffprobe 读详细规格 */
export async function probeDetailed(file: string, opts: { signal?: AbortSignal } = {}): Promise<MediaProbe> {
  const bin = findBinary("ffprobe");
  if (!bin) throw new Error("找不到 ffprobe");
  try {
    const { stdout } = await execFileAsync(
      bin,
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,sample_rate,channels:stream_disposition=attached_pic",
        "-show_entries",
        "format=format_name,duration,size",
        "-of",
        "json",
        file,
      ],
      { signal: opts.signal, maxBuffer: 4 * 1024 * 1024 },
    );
    return parseProbeJson(String(stdout));
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    const detail = (error as { stderr?: string }).stderr?.trim() || (error as Error).message;
    throw new Error(detail.slice(-400), { cause: error });
  }
}

/** 一次 ffmpeg 扫描：缩到 320 宽做 blackdetect，声音做 silencedetect + volumedetect */
export async function scanOutput(
  file: string,
  opts: { hasVideo: boolean; hasAudio: boolean; durationSec?: number; signal?: AbortSignal } = {
    hasVideo: true,
    hasAudio: true,
  },
): Promise<OutputScan> {
  const bin = findBinary("ffmpeg");
  if (!bin) throw new Error("找不到 ffmpeg");
  if (!opts.hasVideo && !opts.hasAudio) return { black: [], silences: [] };

  const args = ["-hide_banner", "-nostdin", "-nostats", "-i", file];
  if (opts.hasVideo) {
    args.push("-vf", `scale=320:-2,blackdetect=d=${BLACK_DETECT_MIN_SEC}:pix_th=0.10`);
  } else {
    args.push("-vn");
  }
  if (opts.hasAudio) {
    args.push("-af", `silencedetect=n=${SILENCE_DETECT_DB}dB:d=${SILENCE_DETECT_MIN_SEC},volumedetect`);
  } else {
    args.push("-an");
  }
  args.push("-f", "null", "-");

  let stderr: string;
  try {
    const result = await execFileAsync(bin, args, {
      signal: opts.signal,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    stderr = String(result.stderr ?? "");
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    const detail = (error as { stderr?: string }).stderr?.trim() || (error as Error).message;
    throw new Error(detail.slice(-400), { cause: error });
  }
  return parseOutputScan(stderr, opts.durationSec);
}

let toolsPromise: Promise<{ ffmpeg?: string; ffprobe?: string }> | null = null;

/** 记录本次验收用的 ffmpeg / ffprobe 版本首行，便于复测时对照 */
export function toolVersions(): Promise<{ ffmpeg?: string; ffprobe?: string }> {
  if (toolsPromise) return toolsPromise;
  toolsPromise = (async () => {
    const out: { ffmpeg?: string; ffprobe?: string } = {};
    for (const name of ["ffmpeg", "ffprobe"] as const) {
      const bin = findBinary(name);
      if (!bin) continue;
      try {
        const { stdout } = await execFileAsync(bin, ["-version"], { maxBuffer: 1024 * 1024, windowsHide: true });
        const first = String(stdout).split(/\r?\n/)[0]?.trim();
        if (first) out[name] = first.slice(0, 160);
      } catch {
        // 版本只作参考，读不到就不记
      }
    }
    return out;
  })();
  return toolsPromise;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 完整验收：探测 → 扫描 → 判定。probe 失败也返回 fail 报告而不抛错（调用方仍能展示） */
export async function analyzeOutput(
  file: string,
  ctx: QualityContext,
  opts: { signal?: AbortSignal } = {},
): Promise<QualityReport> {
  const tools = await toolVersions().catch(() => undefined);
  let probe: MediaProbe;
  try {
    probe = await probeDetailed(file, opts);
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    const detail = `ffprobe 无法读取成片：${errorDetail(error)}`;
    return {
      checkedAt: new Date().toISOString(),
      status: "fail",
      checks: [{ id: "probe", status: "fail", detail }],
      counts: { pass: 0, warn: 0, fail: 1 },
      ...(tools ? { tools } : {}),
      ...(ctx.fingerprint ? { fingerprint: ctx.fingerprint } : {}),
      ...(ctx.outputStamp ? { outputStamp: ctx.outputStamp } : {}),
    };
  }

  let scan: OutputScan | null = null;
  let scanError: string | undefined;
  try {
    scan = await scanOutput(file, {
      hasVideo: Boolean(probe.video),
      hasAudio: Boolean(probe.audio),
      durationSec: probe.durationSec,
      signal: opts.signal,
    });
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    scanError = errorDetail(error);
  }
  return evaluateQuality({ probe, scan, scanError, ctx, tools });
}

/** 读取合成阶段写下的计划元数据；与当前指纹不符时返回 null */
export function readComposeMeta(workspace: string, fingerprint?: string): ComposeMeta | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(workspace, COMPOSE_META_FILE), "utf-8")) as Partial<ComposeMeta>;
    if (!raw || typeof raw !== "object") return null;
    if (typeof raw.width !== "number" || typeof raw.height !== "number" || typeof raw.fps !== "number") return null;
    if (fingerprint !== undefined && raw.fingerprint !== fingerprint) return null;
    return raw as ComposeMeta;
  } catch {
    return null;
  }
}

/** 读回已经写盘的验收报告；缺失或损坏时返回 null */
export function readQualityReport(workspace: string): QualityReport | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(workspace, QUALITY_REPORT_FILE), "utf-8")) as QualityReport;
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.checks) || typeof raw.status !== "string") return null;
    return raw;
  } catch {
    return null;
  }
}

/** 把验收报告写回工作区（_quality-report.json）；写不进去只影响事后复查，不影响成片 */
export function writeQualityReport(workspace: string, report: QualityReport): boolean {
  try {
    fs.writeFileSync(path.join(workspace, QUALITY_REPORT_FILE), JSON.stringify(report, null, 2), "utf-8");
    return true;
  } catch {
    return false;
  }
}

/** 供测试/失败兜底用：只有一个 fail 项的草稿报告 */
export function failureReport(detail: string): QualityReport {
  return {
    checkedAt: new Date().toISOString(),
    status: "fail",
    checks: [{ id: "probe", status: "fail", detail }],
    counts: { ...EMPTY_COUNTS, fail: 1 },
  };
}
