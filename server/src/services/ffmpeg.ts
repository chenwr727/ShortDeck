import { spawn } from "node:child_process";
import { findBinary } from "./deps.js";
import { userError } from "../errors.js";

/**
 * 成片与 Remotion 素材的统一输出色彩：有限范围 (tv) + bt709，并把标签写全。
 *
 * Remotion 渲出的 H.264 是全范围 yuvj420p，混进 tv 范围的实拍片段一起 xfade 后，
 * ffmpeg 会把成片标成 yuvj420p/pc 却留着 hybrid 的时间与色域信息；部分播放器和平台
 * 把它当有限范围解读就会整体发灰发暗。这里在重编码时真正做范围/矩阵转换，再显式写标签。
 */
export const TV_BT709_FILTER =
  "scale=out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709";
export const TV_BT709_TAGS = [
  "-color_range",
  "tv",
  "-colorspace",
  "bt709",
  "-color_primaries",
  "bt709",
  "-color_trc",
  "bt709",
];
/** 参与 composeFingerprint：输出色彩规则变了，旧成片必须按新规则重编码 */
export const FINAL_COLOR_RULE = "tv-bt709-1";

export interface FfmpegOptions {
  signal?: AbortSignal;
  cwd?: string;
  /** 总时长 ms，用于换算进度 */
  totalMs?: number;
  onProgress?: (ratio: number) => void;
  idleTimeoutMs?: number;
}

export function ffmpegPath(): string {
  const bin = findBinary("ffmpeg");
  if (!bin) {
    throw userError("noFfmpeg", 500);
  }
  return bin;
}

/** 解析 time= 报进度，空闲超时中断，失败带 stderr 尾部 */
export function runFfmpeg(args: string[], opts: FfmpegOptions = {}): Promise<void> {
  const bin = ffmpegPath();
  const idleTimeoutMs = opts.idleTimeoutMs ?? 180_000;

  return new Promise((resolve, reject) => {
    const proc = spawn(bin, ["-hide_banner", "-nostdin", "-y", ...args], {
      cwd: opts.cwd,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });

    let stderr = "";
    let lastOutput = Date.now();
    let killedByIdle = false;

    const watchdog = setInterval(() => {
      if (Date.now() - lastOutput > idleTimeoutMs) {
        killedByIdle = true;
        proc.kill();
      }
    }, 5000);

    proc.stderr.on("data", (buf: Buffer) => {
      lastOutput = Date.now();
      const chunk = buf.toString();
      stderr = (stderr + chunk).slice(-8000);

      const match = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(chunk);
      if (match && opts.totalMs && opts.onProgress) {
        const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
        opts.onProgress(Math.min(1, (seconds * 1000) / opts.totalMs));
      }
    });

    const onAbort = () => proc.kill();
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    proc.on("error", (error) => {
      clearInterval(watchdog);
      opts.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });

    proc.on("close", (code) => {
      clearInterval(watchdog);
      opts.signal?.removeEventListener("abort", onAbort);

      if (killedByIdle) {
        reject(new Error(`ffmpeg ${idleTimeoutMs / 1000}s 无输出，已中断`));
        return;
      }
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`ffmpeg 退出码 ${code}：\n${stderr.slice(-1200)}`));
    });
  });
}
