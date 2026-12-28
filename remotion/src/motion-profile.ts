/**
 * 动效强度档（ANIMATION_STYLE）的共享参数表：纯函数、不依赖 React / Remotion，
 * 渲染组件与 server 单测都可直接引用。
 *
 * 三档只改变「入场 / 切场自身」的时长与幅度：
 * - time：时长倍率，>1 更慢，<1 更快；
 * - amplitude：位移 / 缩放 / 模糊等「偏离终态」的幅度倍率；
 * - stagger：多个元素之间的错峰倍率；
 * - damping：spring 阻尼倍率，>1 回弹更小、<1 回弹更明显。
 * standard 档所有倍率都是 1，因此输出与未引入本档位前逐帧一致，旧成片缓存不受影响。
 *
 * 不参与档位缩放的动效：与语音时间对齐的部分（karaoke 扫描、关键词变色、逐字划线、
 * 盖章 / 柱状 / 图表 / 数据卡上屏的触发时刻）——它们必须跟着旁白走，不能因为档位变快或变慢。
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
  /** 时长倍率 */
  time: number;
  /** 幅度倍率（偏离终态的位移 / 缩放 / 模糊） */
  amplitude: number;
  /** 多元素错峰倍率 */
  stagger: number;
  /** spring 阻尼倍率 */
  damping: number;
};

export const MOTION_PROFILES: Record<AnimationStyle, MotionProfile> = {
  // 从容：更慢、更轻、回弹更少
  calm: { style: "calm", time: 1.25, amplitude: 0.65, stagger: 1.15, damping: 1.4 },
  // 标准：与引入档位之前完全一致
  standard: { style: "standard", time: 1, amplitude: 1, stagger: 1, damping: 1 },
  // 活泼：更快、更大幅度、回弹更明显
  lively: { style: "lively", time: 0.8, amplitude: 1.3, stagger: 0.7, damping: 0.72 },
};

export function motionProfile(value: unknown): MotionProfile {
  return MOTION_PROFILES[animationStyle(value)];
}

/** 把帧数 / 毫秒数按档位缩放（至少 1） */
export function scaleDuration(base: number, profile?: MotionProfile, min = 1): number {
  const p = profile ?? MOTION_PROFILES.standard;
  if (p.time === 1) return Math.max(min, Math.round(base));
  return Math.max(min, Math.round(base * p.time));
}

/** 把「相对终态的偏移量」按档位缩放：amplitude 越小越接近终态 */
export function scaleOffset(offset: number, profile?: MotionProfile): number {
  const p = profile ?? MOTION_PROFILES.standard;
  return offset * p.amplitude;
}

/**
 * 已知初值与终值，按幅度倍率求初值：终值 + (初值 − 终值) × amplitude。
 * 例：pop 缩放初值 0.88 → calm 0.922 / lively 0.844（终值 1）。
 */
export function soften(from: number, to: number, profile?: MotionProfile): number {
  const p = profile ?? MOTION_PROFILES.standard;
  // 标准档直接返回原值：避免 to + (from - to) 的浮点尾数让旧输出出现 1 ulp 的差异
  if (p.amplitude === 1) return from;
  return to + (from - to) * p.amplitude;
}

/** 多元素错峰：基础间距按 stagger 倍率缩放，四舍五入且不小于 0 */
export function scaleStagger(frames: number, profile?: MotionProfile): number {
  const p = profile ?? MOTION_PROFILES.standard;
  return Math.max(0, Math.round(frames * p.stagger));
}
