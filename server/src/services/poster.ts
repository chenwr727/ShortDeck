import fs from "node:fs";
import { loadConfig, numberOrZero } from "../config.js";
import { runFfmpeg } from "./ffmpeg.js";

/**
 * 成片海报（播放器 poster / 平台封面）。
 *
 * 有片头时首帧本身就是封面；没有片头又开了画面淡入时，首帧仍是一块黑。
 * 这里统一抽「淡入已经走完」的画面，让首屏和下载的封面都不是黑场。
 */
const POSTER_AFTER_FADE = 0.3;
/** 播放器最大高度约 420px，960 高足够高 DPI，又不至于每次拖几百 KB */
const POSTER_HEIGHT = 960;
const POSTER_QUALITY = "4";
/** 抽一帧而已，卡住就是环境有问题，不值得等满三分钟 */
const POSTER_IDLE_TIMEOUT_MS = 20_000;

/** 海报与成片同目录同名，重合成后成片 mtime 变新，海报自然失效 */
export function posterPath(video: string): string {
  return video.replace(/\.[^.\\/]+$/, "") + ".poster.jpg";
}

function isFresh(target: string, video: string): boolean {
  try {
    const poster = fs.statSync(target);
    if (poster.size === 0) return false;
    // 比成片新才算同一版的产物
    return poster.mtimeMs >= fs.statSync(video).mtimeMs;
  } catch {
    return false;
  }
}

/**
 * 取帧时刻。
 *
 * 只会往淡入之后取，所以即便配置和实际成片对不上（改了淡入时长还没重合），
 * 抽到的也只会更靠后、不会更黑。
 */
function grabAt(): number {
  return Math.max(0, numberOrZero(loadConfig().VIDEO_FADE_IN, 0)) + POSTER_AFTER_FADE;
}

async function grab(video: string, at: number, target: string): Promise<boolean> {
  // 临时名带随机后缀：同一版成片被并发请求时不会互相踩写一半的图
  const tmp = `${target}.${process.pid}.${Date.now()}.jpg`;
  try {
    await runFfmpeg(
      [
        "-ss",
        at.toFixed(3),
        "-i",
        video,
        "-frames:v",
        "1",
        "-vf",
        `scale=-2:${POSTER_HEIGHT}`,
        "-q:v",
        POSTER_QUALITY,
        tmp,
      ],
      { idleTimeoutMs: POSTER_IDLE_TIMEOUT_MS },
    );
    if (!fs.existsSync(tmp) || fs.statSync(tmp).size === 0) return false;
    fs.renameSync(tmp, target);
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * 拿到成片对应的海报，没有就现抽一张。
 *
 * 返回 null 表示抽不出来（缺 ffmpeg、片子太短等），调用方按「没有海报」处理即可 ——
 * 这只是首屏观感，不该让它把播放变成错误。
 */
export async function ensurePoster(video: string): Promise<string | null> {
  if (!fs.existsSync(video)) return null;

  const target = posterPath(video);
  if (isFresh(target, video)) return target;

  const at = grabAt();
  // 段子太短时定位会越过片尾，逐级回退，最后退回首帧
  for (const candidate of [at, at / 2, 0]) {
    if (await grab(video, candidate, target)) return target;
  }
  return null;
}
