import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  evaluateQuality,
  parseBlackSegments,
  parseFrameRate,
  parseOutputScan,
  parseProbeJson,
  parseSilences,
  parseVolume,
  readComposeMeta,
  readQualityReport,
  COMPOSE_META_FILE,
  QUALITY_REPORT_FILE,
  type MediaProbe,
  type OutputScan,
  type QualityContext,
} from "./quality.js";

function probeOf(overrides: Partial<MediaProbe> = {}): MediaProbe {
  return {
    formatName: "mov,mp4,m4a,3gp,3g2,mj2",
    durationSec: 60,
    sizeBytes: 1024,
    video: { codec: "h264", width: 1080, height: 1920, fps: 24 },
    audio: { codec: "aac", sampleRate: 44100, channels: 2 },
    videoStreams: 1,
    audioStreams: 1,
    ...overrides,
  };
}

function ctxOf(overrides: Partial<QualityContext> = {}): QualityContext {
  return { width: 1080, height: 1920, fps: 24, expectedDurationSec: 60, transitionSec: 0.5, ...overrides };
}

function scanOf(overrides: Partial<OutputScan> = {}): OutputScan {
  return { black: [], silences: [], meanVolumeDb: -18, maxVolumeDb: -1.2, ...overrides };
}

function statusOf(report: ReturnType<typeof evaluateQuality>, id: string): string {
  return report.checks.find((c) => c.id === id)?.status ?? "missing";
}

test("帧率字符串换算", () => {
  assert.equal(parseFrameRate("24/1"), 24);
  assert.ok(Math.abs((parseFrameRate("24000/1001") ?? 0) - 23.976) < 0.01);
  assert.equal(parseFrameRate("30"), 30);
  assert.equal(parseFrameRate("0/0"), null);
  assert.equal(parseFrameRate(""), null);
  assert.equal(parseFrameRate(undefined), null);
});

test("ffprobe JSON：跳过封面流，取面积最大视频流与第一条音轨", () => {
  const raw = JSON.stringify({
    streams: [
      { codec_type: "video", codec_name: "mjpeg", width: 300, height: 300, disposition: { attached_pic: 1 } },
      { codec_type: "video", codec_name: "h264", width: 720, height: 1280, r_frame_rate: "24/1" },
      { codec_type: "video", codec_name: "h264", width: 1080, height: 1920, r_frame_rate: "30/1" },
      { codec_type: "audio", codec_name: "aac", sample_rate: "44100", channels: 2 },
      { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 1 },
    ],
    format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "42.500000", size: "2048" },
  });
  const probe = parseProbeJson(raw);
  assert.equal(probe.durationSec, 42.5);
  assert.equal(probe.video?.width, 1080);
  assert.equal(probe.video?.height, 1920);
  assert.equal(probe.video?.fps, 30);
  assert.equal(probe.videoStreams, 2);
  assert.equal(probe.audioStreams, 2);
  assert.equal(probe.audio?.sampleRate, 44100);
  assert.equal(probe.audio?.channels, 2);
});

test("ffprobe JSON：时长读不出时报错", () => {
  assert.throws(() => parseProbeJson(JSON.stringify({ streams: [], format: {} })), /时长/);
});

test("blackdetect 多段解析", () => {
  const stderr = [
    "[blackdetect @ 0x1] black_start:1.2 black_end:1.9 black_duration:0.7",
    "[blackdetect @ 0x1] black_start:10 black_end:10.6 black_duration:0.6",
    "[blackdetect @ 0x1] black_start:20 black_end:20.4 black_duration:0.4",
  ].join("\n");
  const segs = parseBlackSegments(stderr);
  assert.equal(segs.length, 3);
  assert.deepEqual(segs[0], { startSec: 1.2, endSec: 1.9, durationSec: 0.7 });
  assert.equal(segs[2]?.durationSec, 0.4);
});

test("volumedetect 解析平均与峰值", () => {
  const stderr =
    "[Parsed_volumedetect_0 @ 0x1] mean_volume: -19.7 dB\n[Parsed_volumedetect_0 @ 0x1] max_volume: -1.3 dB";
  assert.deepEqual(parseVolume(stderr), { meanVolumeDb: -19.7, maxVolumeDb: -1.3 });
  assert.deepEqual(parseVolume("没有任何音量行"), {});
});

test("silencedetect：配对片段，以及结尾未收尾的静音按总时长收口", () => {
  const stderr = [
    "[silencedetect @ 0x1] silence_start: 2.0",
    "[silencedetect @ 0x1] silence_end: 6.5 | silence_duration: 4.5",
    "[silencedetect @ 0x1] silence_start: 58.0",
  ].join("\n");
  const segs = parseSilences(stderr, 60);
  assert.equal(segs.length, 2);
  assert.deepEqual(segs[0], { startSec: 2, endSec: 6.5, durationSec: 4.5 });
  assert.deepEqual(segs[1], { startSec: 58, endSec: 60, durationSec: 2 });
  // 没有总时长时，未收尾的那段忽略
  assert.equal(parseSilences(stderr).length, 1);
});

test("合并扫描解析三类输出", () => {
  const scan = parseOutputScan(
    [
      "[blackdetect @ 0x1] black_start:3 black_end:3.6 black_duration:0.6",
      "[silencedetect @ 0x1] silence_start: 10",
      "[silencedetect @ 0x1] silence_end: 15 | silence_duration: 5",
      "[Parsed_volumedetect_0 @ 0x1] mean_volume: -22.5 dB",
      "[Parsed_volumedetect_0 @ 0x1] max_volume: -0.2 dB",
    ].join("\n"),
    60,
  );
  assert.equal(scan.black.length, 1);
  assert.equal(scan.silences.length, 1);
  assert.equal(scan.meanVolumeDb, -22.5);
  assert.equal(scan.maxVolumeDb, -0.2);
});

test("正常成片全部通过", () => {
  const report = evaluateQuality({ probe: probeOf(), scan: scanOf(), ctx: ctxOf() });
  assert.equal(report.status, "pass");
  assert.equal(report.counts.fail, 0);
  assert.equal(report.counts.warn, 0);
  assert.equal(statusOf(report, "resolution"), "pass");
  assert.equal(statusOf(report, "duration"), "pass");
  assert.equal(statusOf(report, "black"), "pass");
  assert.equal(statusOf(report, "volume"), "pass");
  assert.equal(statusOf(report, "silence"), "pass");
  assert.equal(statusOf(report, "missing-cards"), "missing");
  assert.equal(report.probe?.width, 1080);
  assert.equal(report.probe?.fps, "24");
  assert.equal(report.plannedDurationSec, 60);
});

test("分辨率不符与没有音轨 / 没有视频流判 fail", () => {
  const report = evaluateQuality({
    probe: probeOf({ video: { codec: "h264", width: 720, height: 1280, fps: 24 }, audio: null, audioStreams: 0 }),
    scan: scanOf(),
    ctx: ctxOf(),
  });
  assert.equal(report.status, "fail");
  assert.equal(statusOf(report, "resolution"), "fail");
  assert.equal(statusOf(report, "audio-stream"), "fail");

  const noVideo = evaluateQuality({ probe: probeOf({ video: null, videoStreams: 0 }), scan: scanOf(), ctx: ctxOf() });
  assert.equal(statusOf(noVideo, "video-stream"), "fail");
  assert.equal(noVideo.status, "fail");
});

test("时长漂移：2% 内通过，超过 3% 提醒，超过 10% 不通过", () => {
  const pass = evaluateQuality({ probe: probeOf({ durationSec: 61.2 }), scan: scanOf(), ctx: ctxOf() });
  assert.equal(statusOf(pass, "duration"), "pass");
  const warn = evaluateQuality({ probe: probeOf({ durationSec: 63 }), scan: scanOf(), ctx: ctxOf() });
  assert.equal(statusOf(warn, "duration"), "warn");
  assert.equal(warn.status, "warn");
  const fail = evaluateQuality({ probe: probeOf({ durationSec: 68 }), scan: scanOf(), ctx: ctxOf() });
  assert.equal(statusOf(fail, "duration"), "fail");
  assert.equal(fail.status, "fail");
});

test("缺计划时长时只提醒，不误判", () => {
  const report = evaluateQuality({ probe: probeOf(), scan: scanOf(), ctx: ctxOf({ expectedDurationSec: undefined }) });
  assert.equal(statusOf(report, "duration"), "warn");
  assert.equal(report.status, "warn");
  assert.equal(report.plannedDurationSec, undefined);
});

test("黑场：转场本身允许，过长提醒/不通过", () => {
  const intro = evaluateQuality({
    probe: probeOf(),
    scan: scanOf({ black: [{ startSec: 2, endSec: 2.6, durationSec: 0.6 }] }),
    ctx: ctxOf({ transitionSec: 0.5 }),
  });
  assert.equal(statusOf(intro, "black"), "pass");
  const warn = evaluateQuality({
    probe: probeOf(),
    scan: scanOf({ black: [{ startSec: 10, endSec: 12, durationSec: 2 }] }),
    ctx: ctxOf({ transitionSec: 0.5 }),
  });
  assert.equal(statusOf(warn, "black"), "warn");
  const fail = evaluateQuality({
    probe: probeOf(),
    scan: scanOf({ black: [{ startSec: 30, endSec: 34, durationSec: 4 }] }),
    ctx: ctxOf({ transitionSec: 0.5 }),
  });
  assert.equal(statusOf(fail, "black"), "fail");
});

test("音量：偏低提醒，近乎无声不通过，峰值触顶提醒", () => {
  const low = evaluateQuality({ probe: probeOf(), scan: scanOf({ meanVolumeDb: -36 }), ctx: ctxOf() });
  assert.equal(statusOf(low, "volume"), "warn");
  const silent = evaluateQuality({ probe: probeOf(), scan: scanOf({ meanVolumeDb: -50 }), ctx: ctxOf() });
  assert.equal(statusOf(silent, "volume"), "fail");
  const clip = evaluateQuality({ probe: probeOf(), scan: scanOf({ maxVolumeDb: 0 }), ctx: ctxOf() });
  assert.equal(statusOf(clip, "volume"), "warn");
});

test("长静音：超过阈值提醒/不通过", () => {
  const warn = evaluateQuality({
    probe: probeOf(),
    scan: scanOf({ silences: [{ startSec: 10, endSec: 20, durationSec: 10 }] }),
    ctx: ctxOf(),
  });
  assert.equal(statusOf(warn, "silence"), "warn");
  const fail = evaluateQuality({
    probe: probeOf(),
    scan: scanOf({ silences: [{ startSec: 10, endSec: 45, durationSec: 35 }] }),
    ctx: ctxOf(),
  });
  assert.equal(statusOf(fail, "silence"), "fail");
});

test("扫描失败只记提醒，不把成片判死", () => {
  const report = evaluateQuality({ probe: probeOf(), scan: null, scanError: "ffmpeg 退出码 1", ctx: ctxOf() });
  assert.equal(statusOf(report, "scan"), "warn");
  assert.equal(report.status, "warn");
});

test("合成阶段的业务告警：缺卡不通过，兜底段提醒", () => {
  const missing = evaluateQuality({ probe: probeOf(), scan: scanOf(), ctx: ctxOf({ missingCards: 2 }) });
  assert.equal(statusOf(missing, "missing-cards"), "fail");
  assert.equal(missing.status, "fail");
  const fallback = evaluateQuality({ probe: probeOf(), scan: scanOf(), ctx: ctxOf({ fallbackSections: 1 }) });
  assert.equal(statusOf(fallback, "fallback-footage"), "warn");
  assert.equal(fallback.status, "warn");
  const allGood = evaluateQuality({
    probe: probeOf(),
    scan: scanOf(),
    ctx: ctxOf({ fallbackSections: 0, missingCards: 0 }),
  });
  assert.equal(statusOf(allGood, "missing-cards"), "pass");
  assert.equal(statusOf(allGood, "fallback-footage"), "missing");

  // 本次没配版式卡（旧任务 / 关闭版式）时不报「缺卡」项，避免「均已渲入」的误导
  const noCards = evaluateQuality({
    probe: probeOf(),
    scan: scanOf(),
    ctx: ctxOf({ missingCards: 0, cardsExpected: false }),
  });
  assert.equal(statusOf(noCards, "missing-cards"), "missing");
  // 缺了卡就是缺了，不论是否声明期望
  const missingNoFlag = evaluateQuality({ probe: probeOf(), scan: scanOf(), ctx: ctxOf({ missingCards: 1 }) });
  assert.equal(statusOf(missingNoFlag, "missing-cards"), "fail");
});

test("帧率不一致只提醒、非 h264 / mp4 容器提醒", () => {
  const report = evaluateQuality({
    probe: probeOf({ video: { codec: "vp9", width: 1080, height: 1920, fps: 30 }, formatName: "matroska,webm" }),
    scan: scanOf(),
    ctx: ctxOf(),
  });
  assert.equal(statusOf(report, "fps"), "warn");
  assert.equal(statusOf(report, "video-codec"), "warn");
  assert.equal(statusOf(report, "container"), "warn");
});

test("多视频流 / 多音轨提醒", () => {
  const report = evaluateQuality({
    probe: probeOf({ videoStreams: 2, audioStreams: 2 }),
    scan: scanOf(),
    ctx: ctxOf(),
  });
  assert.equal(statusOf(report, "video-stream"), "warn");
  assert.equal(statusOf(report, "audio-stream"), "warn");
});

test("计划元数据与验收报告读盘：路径不符/损坏返回 null，指纹不对返回 null", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quality-meta-"));
  try {
    fs.writeFileSync(
      path.join(dir, COMPOSE_META_FILE),
      JSON.stringify({
        fingerprint: "fp1",
        width: 1080,
        height: 1920,
        fps: 24,
        expectedDurationSec: 60,
        transitionSec: 0.5,
        missingCards: 0,
        fallbackSections: 0,
      }),
      "utf-8",
    );
    const meta = readComposeMeta(dir, "fp1");
    assert.equal(meta?.expectedDurationSec, 60);
    assert.equal(readComposeMeta(dir, "other"), null);
    assert.equal(readComposeMeta(path.join(dir, "nope"), "fp1"), null);

    // 损坏的 JSON 不抛错
    fs.writeFileSync(path.join(dir, QUALITY_REPORT_FILE), "{bad", "utf-8");
    assert.equal(readQualityReport(dir), null);

    const report = evaluateQuality({ probe: probeOf(), scan: scanOf(), ctx: ctxOf() });
    fs.writeFileSync(path.join(dir, QUALITY_REPORT_FILE), JSON.stringify(report), "utf-8");
    assert.equal(readQualityReport(dir)?.status, "pass");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
