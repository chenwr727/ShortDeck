/**
 * 动效强度档（ANIMATION_STYLE）的服务端副本：数值与 remotion/src/motion-profile.ts 完全一致。
 *
 * 为什么要复制一份：打包时只把 server/ 目录放进 payload（见 desktop/scripts/stage-server.mjs），
 * 运行期读不到 remotion/ 源码，所以服务端不能 import 那边的模块。
 * 两边参数表由 server/src/services/subtitle-motion.test.ts 的一致性用例锁住，改一边必须改另一边。
 *
 * 三档只改变「入场 / 切场自身」的时长与幅度：
 * - time：时长倍率，>1 更慢，<1 更快；
 * - amplitude：位移 / 缩放 / 模糊等「偏离终态」的幅度倍率；
 * - stagger：多个元素之间的错峰倍率；
 * - damping：spring 阻尼倍率，>1 回弹更小、<1 回弹更明显。
 * standard 档所有倍率都是 1，因此 ASS 输出与未引入本档位前逐字符一致。
 *
 * 不参与档位缩放的动效：与语音时间对齐的部分（karaoke 扫描、关键词变色、逐字划线、
 * 盖章 / 柱状 / 图表 / 数据卡上屏的触发时刻）——它们必须跟着旁白走。
 */

export type AnimationStyle = "calm" | "standard" | "lively";

export const ANIMATION_STYLES: readonly AnimationStyle[] = ["calm", "standard", "lively"];

/** 解析档位；缺省 / 未知值一律回落 standard（与旧行为一致） */
export function animationStyle(value: unknown): AnimationStyle {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  return raw === "calm" || raw === "lively" ? raw : "standard";
}

export type MotionProfile = {
  style: AnimationStyle;
  time: number;
  amplitude: number;
  stagger: number;
  damping: number;
};

export const MOTION_PROFILES: Record<AnimationStyle, MotionProfile> = {
  calm: { style: "calm", time: 1.25, amplitude: 0.65, stagger: 1.15, damping: 1.4 },
  standard: { style: "standard", time: 1, amplitude: 1, stagger: 1, damping: 1 },
  lively: { style: "lively", time: 0.8, amplitude: 1.3, stagger: 0.7, damping: 0.72 },
};

export function motionProfile(value: unknown): MotionProfile {
  return MOTION_PROFILES[animationStyle(value)];
}

/** 把帧数 / 毫秒数按档位缩放（至少 min） */
export function scaleDuration(base: number, profile?: MotionProfile, min = 1): number {
  const p = profile ?? MOTION_PROFILES.standard;
  if (p.time === 1) return Math.max(min, Math.round(base));
  return Math.max(min, Math.round(base * p.time));
}

/** 已知初值与终值，按幅度倍率求初值：终值 + (初值 − 终值) × amplitude */
export function soften(from: number, to: number, profile?: MotionProfile): number {
  const p = profile ?? MOTION_PROFILES.standard;
  if (p.amplitude === 1) return from;
  return to + (from - to) * p.amplitude;
}
