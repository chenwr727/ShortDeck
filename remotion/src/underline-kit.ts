import { motionProfile, scaleDuration } from "./motion-profile";

/*
 * 原文划线卡的纯函数：把「重点短语逐字念到的时刻」换算成划线笔尖的进度。
 * 不依赖 remotion / react，服务端单测可直接 import 验证锚点、钳制与兜底节奏；
 * 视图组件在 UnderlineCard.tsx。
 */

/** 重点短语的一个时间锚点：at = 已念到的正文字数（0..重点字数），time = 秒（相对场景起点） */
export type UnderlineMark = { at: number; time: number };

/** 没有词时间 / 没有锚点时的兜底节奏：入场落定后起笔，匀速划完 */
export const UNDERLINE_FALLBACK_DELAY_SEC = 0.7;
export const UNDERLINE_FALLBACK_SWEEP_SEC = 1.1;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

type Anchor = { frame: number; fraction: number };

/**
 * 把服务端锚点整理成按帧升序、进度不减的折线：
 * 非法数值丢掉；同一帧只留进度最大的一条；秒换算成场景内局部帧并收进 [0, 总帧-1]。
 */
function normalizeAnchors(
  marks: UnderlineMark[] | undefined,
  plainCount: number,
  fps: number,
  durationInFrames: number,
): Anchor[] {
  if (!Array.isArray(marks) || marks.length === 0) return [];
  const lastFrame = Math.max(0, durationInFrames - 1);
  const byFrame = new Map<number, number>();
  for (const mark of marks) {
    if (!mark || typeof mark !== "object") continue;
    if (!Number.isFinite(mark.at) || !Number.isFinite(mark.time)) continue;
    const frame = Math.min(lastFrame, Math.max(0, Math.round(mark.time * fps)));
    const fraction = clamp01(mark.at / plainCount);
    const prev = byFrame.get(frame);
    if (prev === undefined || fraction > prev) byFrame.set(frame, fraction);
  }
  const frames = [...byFrame.keys()].sort((a, b) => a - b);
  const anchors: Anchor[] = [];
  let ceiling = 0;
  for (const frame of frames) {
    ceiling = Math.max(ceiling, byFrame.get(frame) ?? 0);
    anchors.push({ frame, fraction: ceiling });
  }
  return anchors;
}

/**
 * 当前帧划过重点短语的比例（0..1，1 表示整段下划线已画完）。
 *
 * 有锚点时按「逐字念到」分段线性推进：第 k 个字开口那一刻笔尖刚到它的起点，念完才整字变色；
 * 没有锚点时退回匀速兜底：入场后延迟约 0.7s 起笔、约 1.1s 匀速划完，并保证不晚于场景 62%。
 */
export function underlineFront(
  marks: UnderlineMark[] | undefined,
  frame: number,
  fps: number,
  plainCount: number,
  durationInFrames: number,
  animationStyle?: string,
): number {
  const count = Math.max(1, Math.floor(plainCount));
  const safeFps = Math.max(1, fps);
  const totalFrames = Math.max(1, Math.floor(durationInFrames));
  const anchors = normalizeAnchors(marks, count, safeFps, totalFrames);

  if (anchors.length === 0) {
    // 兜底节奏（无词时间）属于入场动效，按档位缩放；有词时间的逐字划线跟旁白走，不缩放
    const profile = motionProfile(animationStyle);
    const start = Math.min(Math.round(safeFps * UNDERLINE_FALLBACK_DELAY_SEC), Math.floor(totalFrames * 0.24));
    const baseWanted = Math.max(6, Math.round(safeFps * UNDERLINE_FALLBACK_SWEEP_SEC));
    const wanted = profile.style === "standard" ? baseWanted : scaleDuration(baseWanted, profile, 6);
    const end = Math.max(start + 6, Math.min(start + wanted, Math.round(totalFrames * 0.62)));
    // 匀速：手写感来自笔尖持续往前推，不是先快后慢地弹出来
    return clamp01((frame - start) / Math.max(1, end - start));
  }

  const first = anchors[0]!;
  const last = anchors[anchors.length - 1]!;
  if (frame <= first.frame) return first.fraction;
  if (frame >= last.frame) return last.fraction;
  for (let i = 0; i < anchors.length - 1; i++) {
    const left = anchors[i]!;
    const right = anchors[i + 1]!;
    if (frame <= right.frame) {
      const span = right.frame - left.frame;
      if (span <= 0) return right.fraction;
      const progress = (frame - left.frame) / span;
      return clamp01(left.fraction + (right.fraction - left.fraction) * progress);
    }
  }
  return last.fraction;
}

/**
 * 重点短语里第 plainOrdinalEnd 个字（1 起）的变色混合比例：0 = 还是正文墨色，1 = 已是主色。
 * 该字开口时刚好开始变色、念完时全变主色，与笔尖走到它的终点同步。
 */
export function underlineInkMix(front: number, plainOrdinalEnd: number, plainCount: number): number {
  if (!(plainOrdinalEnd > 0) || !(plainCount > 0)) return 0;
  return clamp01(front * plainCount - (plainOrdinalEnd - 1));
}
