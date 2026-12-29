/*
 * 数据卡柱状区的动效时间表（纯函数，不依赖 remotion / react，服务端单测可直接 import）。
 *
 * 旧版：四根柱子用同一个弹簧在 0.2 秒内几乎同时弹出，数字是静态的，读起来像「一屏全倒出来」。
 * 新版：大数字滚完落定后，柱子逐根出现——标签先浮入，条从零开始三次缓出填到目标长度，
 * 条上的数值同步从 0 滚到目标值，落定后不再变化。峰值条在填充过程中带一层柔和主色辉光，
 * 让「最高的一项」不必只靠颜色也能一眼看到。全程不回弹，落定后静止可读。
 */

import { motionProfile, scaleStagger } from "./motion-profile";

/** 大数字滚动（startFrame+4 ~ startFrame+28 帧）与落定缩放收完之后，柱子才动 */
export const STAT_BAR_FIRST_DELAY_SEC = 1.25;
export const STAT_BAR_STAGGER_SEC = 0.2;
export const STAT_BAR_LABEL_LEAD_SEC = 0.1;
export const STAT_BAR_FILL_SEC = 0.58;
export const STAT_BAR_APPEAR_SEC = 0.3;

export type StatBarSchedule = {
  /** 这一行（标签 + 数值）开始出现的帧 */
  labelFrame: number;
  /** 条开始填充的帧 */
  fillStart: number;
  /** 条填满所需帧数 */
  fillFrames: number;
  /** 条填满落定的帧（之后不再变化）；标签行入场也在这一帧前收完 */
  landFrame: number;
  /** 标签行入场（透明度、上浮位移）所需帧数；缺省按 STAT_BAR_APPEAR_SEC × fps，极短场景会压到 1 帧 */
  appearFrames?: number;
};

/** 标签行入场帧数：默认 0.3 秒，至少 1 帧 */
function barAppearFrames(fps: number): number {
  return Math.max(1, Math.round(STAT_BAR_APPEAR_SEC * Math.max(1, fps)));
}

/** 第 index 根柱子的时间表；所有时刻都相对 startFrame（数据卡上屏帧） */
export function statBarSchedule(index: number, fps: number, startFrame = 0): StatBarSchedule {
  const safeFps = Math.max(1, Number.isFinite(fps) && fps > 0 ? fps : 24);
  const i = Math.max(0, Math.floor(index));
  const base = Math.round(Math.max(0, startFrame));
  const appearFrames = barAppearFrames(safeFps);
  const labelFrame = base + Math.round((STAT_BAR_FIRST_DELAY_SEC + i * STAT_BAR_STAGGER_SEC) * safeFps);
  const fillStart = labelFrame + Math.max(1, Math.round(STAT_BAR_LABEL_LEAD_SEC * safeFps));
  const fillFrames = Math.max(2, Math.round(STAT_BAR_FILL_SEC * safeFps));
  return {
    labelFrame,
    fillStart,
    fillFrames,
    // 落定 = 条填满且标签行也已到位；默认节奏下填充总比标签入场晚收（14 帧 vs 7 帧），结果与旧版一致
    landFrame: Math.max(fillStart + fillFrames, labelFrame + appearFrames),
    appearFrames,
  };
}

/** 大数字滚动 + 落定缩放收完所需的帧数（相对 startFrame）：这之前柱子不动 */
export const STAT_VALUE_SETTLE_FRAMES = 32;

/** 大数字滚动开始的帧（相对 startFrame）：板子入场 4 帧后才开始数 */
export const STAT_VALUE_LEAD_FRAMES = 4;
/** 大数字从 0 滚到目标值的默认帧数（start+4 ~ start+28） */
export const STAT_VALUE_COUNT_FRAMES = 24;
/** 按台词对齐时，落定比「念完」早的帧数：滚动尾帧不压着语音 */
export const STAT_VALUE_EARLY_FRAMES = 1;

export type StatValueWindow = {
  /** 滚动起点帧：这一帧起数字从 0 开始数（透明度也此时入场） */
  startFrame: number;
  /** 滚动落点帧：这一帧起显示最终值 */
  endFrame: number;
  /** 是否按台词落点对齐；false = 旧版固定节奏（start+4 ~ start+28） */
  aligned: boolean;
};

/**
 * 大数字 count-up 的滚动窗口。
 *
 * 缺省（不传 valueAtSec）沿用旧版：板子入场后 start+4 起滚、start+28 落定。
 * 传了 valueAtSec（旁白把大数字念完的时刻，与 startFrame / frame 同一时间基准，0 = 本层起点）
 * 就把落点对到那一刻前 1 帧（STAT_VALUE_EARLY_FRAMES），滚动最长仍是 24 帧；
 * 念完得比板子入场还早（来不及对齐）时退回旧版节奏，不把窗口压成 0 帧。
 * 传了 totalFrames（本段时间轴总帧数）时落点不越过 totalFrames - 1：
 * 超出会被片段末尾截断，数字永远停在滚动中途、落不到终值，宁可提前落定。
 */
export function statValueWindow(
  startFrame: number,
  fps: number,
  valueAtSec?: number,
  totalFrames?: number,
): StatValueWindow {
  const safeFps = Math.max(1, Number.isFinite(fps) && fps > 0 ? fps : 24);
  const start = Math.round(Math.max(0, startFrame));
  const legacy: StatValueWindow = {
    startFrame: start + STAT_VALUE_LEAD_FRAMES,
    endFrame: start + STAT_VALUE_LEAD_FRAMES + STAT_VALUE_COUNT_FRAMES,
    aligned: false,
  };
  if (valueAtSec === undefined || !Number.isFinite(valueAtSec)) return legacy;
  let endFrame = Math.round(Math.max(0, valueAtSec) * safeFps) - STAT_VALUE_EARLY_FRAMES;
  if (totalFrames !== undefined && Number.isFinite(totalFrames) && totalFrames > 0) {
    endFrame = Math.min(endFrame, Math.max(0, Math.round(totalFrames) - 1));
  }
  // 至少留 2 帧滚动，否则等于直接跳出终值，不如按旧节奏滚完
  if (endFrame < start + STAT_VALUE_LEAD_FRAMES + 2) return legacy;
  return {
    startFrame: Math.max(start + STAT_VALUE_LEAD_FRAMES, endFrame - STAT_VALUE_COUNT_FRAMES),
    endFrame,
    aligned: true,
  };
}

/** 压缩后的一组时间参数（都相对 start） */
type BarFit = {
  delay: number;
  lead: number;
  stagger: number;
  fill: number;
  appearFrames: number;
};

/**
 * 在跨度 span（相对 start 的帧数）内为 n 根柱子找一组参数。
 * 约束：delay + (n-1)*stagger + max(lead + fill, appearFrames) <= span，delay >= delayFloor。
 * 做法：枚举填充帧数 fill（默认值往下到 1），在剩余宽度里尽量保留错峰；
 * 按「错峰与填充各自保留的比例」取平衡点（最大化两者较小值），让两者一起按比例缩，
 * 而不是先把错峰压到 0。起始等待优先用默认值，放不下时压到刚好用满预算，但不早于 delayFloor。
 * 放不下返回 null，由调用方换更宽的上限或更小的下限重试。
 */
function fitBarTail(
  n: number,
  span: number,
  delayFloor: number,
  firstWanted: number,
  fillWanted: number,
  staggerWanted: number,
  lead: number,
  appearFrames: number,
): BarFit | null {
  const available = span - delayFloor;
  if (available < 0) return null;
  let best: { fill: number; stagger: number; kept: number } | null = null;
  for (let fill = fillWanted; fill >= 1; fill--) {
    const tail = Math.max(lead + fill, appearFrames);
    const staggerRoom = available - tail;
    if (staggerRoom < 0) continue;
    const stagger = n > 1 ? Math.min(staggerWanted, Math.floor(staggerRoom / (n - 1))) : 0;
    const kept = n > 1 && staggerWanted > 0 ? Math.min(fill / fillWanted, stagger / staggerWanted) : fill / fillWanted;
    if (!best || kept > best.kept + 1e-12 || (Math.abs(kept - best.kept) <= 1e-12 && fill > best.fill)) {
      best = { fill, stagger, kept };
    }
  }
  if (!best) return null;
  const tail = (n - 1) * best.stagger + Math.max(lead + best.fill, appearFrames);
  const delay = Math.max(delayFloor, Math.min(firstWanted, span - tail));
  if (delay + tail > span) return null;
  return { delay, lead, stagger: best.stagger, fill: best.fill, appearFrames };
}

/**
 * 整组柱子的自适应时间表：
 * 默认节奏（1.25 秒起第一根、每根错 0.2 秒、每根填 0.58 秒）留给 5 秒以上的完整卡片；
 * 段落分镜里的数据卡可能只有一两秒，必须把「先等大数字落定、再逐根填满」压进剩余时长的前 70% 内，
 * 否则切场时柱子还在一半。
 *
 * `totalFrames` 是 `startFrame` 所在时间轴的总帧数：段落分镜的 `<Sequence>` 里是场景总帧数
 * （useVideoConfig().durationInFrames 已被 Sequence 覆盖为场景帧数，startFrame 为 0）；
 * 叠加层（overlay / 透明层）里是整段的总帧数，startFrame 是卡片上屏的绝对帧。
 * 剩余时长 = totalFrames - startFrame；正常场景的预算终点是
 * start + floor((totalFrames - start) * 0.7)，硬上限是 totalFrames - 1（任何分支都不越过）。
 * 不传 totalFrames（或非正 / 非有限）→ 返回默认节奏（不压缩）。
 *
 * 压缩策略（把所有候选档位都算出来，按层级 + 保留比例排序取最优，见下方「候选打分」注释）：
 * 1) 优先进 70% 预算，同时保留逐根错峰与按比例填充（默认标签节奏；不够时把标签提前量 / 入场压小）；
 * 2) 若 70% 内只能换到「全部柱子同一帧冒出」：宁可退到场景尾帧内保留错峰（仍 ≤ totalFrames - 1）；
 * 3) 场景短到装不下「等大数字落定 + 错峰」（如 ≤ 2 秒的 4 根）：保留大数字落定，错峰压到 1 帧逐根亮；
 * 4) 极短场景（约 < 1.1 秒）连大数字落定都等不到：把开始时刻尽量后推（不抢在数字滚动前）、填充压到 1 帧；
 * 5) 起点已在片尾或更晚：全部钉在 totalFrames - 1（至少 0），不产生越界帧。
 */
export function fitStatBarSchedules(
  count: number,
  fps: number,
  startFrame = 0,
  totalFrames?: number,
  animationStyle?: string,
): StatBarSchedule[] {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return [];
  const safeFps = Math.max(1, Number.isFinite(fps) && fps > 0 ? fps : 24);
  const start = Math.round(Math.max(0, startFrame));
  const wanted = Array.from({ length: n }, (_, i) => statBarSchedule(i, safeFps, start));
  if (!totalFrames || !Number.isFinite(totalFrames) || totalFrames <= 0) return wanted;

  const total = Math.max(1, Math.round(totalFrames));
  const lastFrame = total - 1;
  const profile = motionProfile(animationStyle);
  const firstWanted = Math.round(STAT_BAR_FIRST_DELAY_SEC * safeFps);
  // 档位只缩放「每根柱子自身」的填充时长与错峰（入场动效）；第一根柱子的触发时刻（等大数字落定 1.25s）
  // 与旁白对齐，不缩放。standard 下数值与旧版完全一致。
  const baseFill = Math.max(2, Math.round(STAT_BAR_FILL_SEC * safeFps));
  const baseStagger = Math.max(1, Math.round(STAT_BAR_STAGGER_SEC * safeFps));
  const fillWanted = profile.style === "standard" ? baseFill : Math.max(2, Math.round(baseFill * profile.time));
  const staggerWanted = profile.style === "standard" ? baseStagger : Math.max(1, scaleStagger(baseStagger, profile));
  const leadWanted = Math.max(1, Math.round(STAT_BAR_LABEL_LEAD_SEC * safeFps));
  const appearWanted = barAppearFrames(safeFps);
  // 最早开始：大数字滚动（start+4..start+28）与落定缩放（start+4..start+30）收完，绝不抢跑
  const delayFloor = Math.min(firstWanted, Math.max(0, STAT_VALUE_SETTLE_FRAMES - 2));
  // 剩余时长 = 时间轴总长 - 起点；正常场景只用到剩余时长的前 70%，留清晰停留
  const remaining = Math.max(0, total - start);
  const softEnd = Math.min(lastFrame, start + Math.floor(remaining * 0.7));
  const softSpan = Math.max(0, softEnd - start);
  const hardSpan = Math.max(0, lastFrame - start);

  if (wanted[n - 1]!.landFrame <= start + softSpan) return wanted;

  const build = (fit: BarFit): StatBarSchedule[] =>
    Array.from({ length: n }, (_, i) => {
      const labelFrame = start + fit.delay + i * fit.stagger;
      const fillStart = labelFrame + fit.lead;
      return {
        labelFrame,
        fillStart,
        fillFrames: fit.fill,
        landFrame: Math.max(fillStart + fit.fill, labelFrame + fit.appearFrames),
        appearFrames: fit.appearFrames,
      };
    });

  /*
   * 候选打分（不是「第一个能放下的就用」——那样短场景里会选到「有跨度但所有柱子挤在同一帧」的方案）：
   * 每档候选给出 fit 与 kept（错峰 / 填充各自保留比例取较小值，0..1）。排序按「层级」：
   *   tier 0：等到大数字落定 + 落在 70% 预算内 + 错峰 / 填充按比例保留（kept 最大者胜，其次填充长、错峰大、起得早）；
   *   tier 1：等到大数字落定 + 仍逐根错开、填充按比例保留，但 70% 预算放不下、落到场景尾帧（仍 ≤ total-1）；
   *   tier 2：等到大数字落定 + 落在 70% 预算内，但错峰 / 填充被压到 0（所有柱子同一帧出现、单帧填完）；
   *   tier 3：等到大数字落定，但只在场景尾帧内放得下且没有错峰；
   *   tier 4：场景短到连大数字落定都等不到——把开始时刻尽量往后推，再比 kept / 填充，绝不抢跑。
   * 即：宁可「错开但收在场景尾」，也不要「全部同一帧冒出来」；1.5 秒左右的场景确实只剩这两种选择。
   */
  type Scored = { fit: BarFit; tier: number; kept: number; soft: boolean; floorKept: boolean };
  const scored: Scored[] = [];
  const consider = (
    span: number,
    floor: number,
    lead: number,
    appear: number,
    fillCap = fillWanted,
    staggerCap = staggerWanted,
  ) => {
    const fit = fitBarTail(n, span, floor, firstWanted, fillCap, staggerCap, lead, appear);
    if (!fit) return;
    const used = fit.delay + (n - 1) * fit.stagger + Math.max(fit.lead + fit.fill, fit.appearFrames);
    if (start + used > lastFrame) return;
    const kept =
      n > 1 && staggerWanted > 0 ? Math.min(fit.fill / fillWanted, fit.stagger / staggerWanted) : fit.fill / fillWanted;
    const soft = start + used <= softEnd;
    const floorKept = fit.delay >= delayFloor;
    // 是否真的逐根错开（n > 1 时看错峰帧数；n === 1 无错峰可言，不算被压到 0）
    const staggered = n <= 1 || fit.stagger >= 1;
    const tier = !floorKept ? 4 : !soft ? (staggered ? 1 : 3) : staggered && kept > 0 ? 0 : 2;
    scored.push({ fit, tier, kept, soft, floorKept });
  };
  // 正常压缩档：默认标签节奏 → 标签提前量压到 1 帧 → 标签入场压到 1 帧；跨度先用 70% 预算再用场景尾帧
  for (const span of [softSpan, hardSpan]) {
    for (const [lead, appear] of [
      [leadWanted, appearWanted],
      [1, appearWanted],
      [1, 1],
    ] as const) {
      consider(span, delayFloor, lead, appear);
    }
  }
  // 场景短到连大数字落定都等不到：起始等待下限降到 0（仍然尽量晚），标签节奏同上
  for (const span of [softSpan, hardSpan]) {
    for (const [lead, appear] of [
      [leadWanted, appearWanted],
      [1, appearWanted],
      [1, 1],
    ] as const) {
      consider(span, 0, lead, appear);
    }
  }
  // 最后手段：填充压到 1 帧、错峰允许为 0、标签提前量 1 帧，至少不越过场景尾
  consider(hardSpan, 0, 1, 1, 1, staggerWanted);
  consider(hardSpan, 0, 1, 1, 1, 0);
  consider(hardSpan, 0, 0, 1, 1, 0);
  if (scored.length > 0) {
    scored.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.tier === 4) {
        // 等不到大数字落定：开始时刻尽量晚（宁可晚点匆忙出现，也不要抢在大数字前面），再比 kept / 填充
        if (a.fit.delay !== b.fit.delay) return b.fit.delay - a.fit.delay;
        if (Math.abs(b.kept - a.kept) > 1e-9) return b.kept - a.kept;
        if (a.fit.stagger !== b.fit.stagger) return b.fit.stagger - a.fit.stagger;
        return b.fit.fill - a.fit.fill;
      }
      // tier 0..3：均衡保留错峰与填充的比例优先（kept 大者胜），其次更长的填充、更大的错峰、更早开始（更多静止时间）
      if (Math.abs(b.kept - a.kept) > 1e-9) return b.kept - a.kept;
      if (a.fit.fill !== b.fit.fill) return b.fit.fill - a.fit.fill;
      if (a.fit.stagger !== b.fit.stagger) return b.fit.stagger - a.fit.stagger;
      return a.fit.delay - b.fit.delay;
    });
    return build(scored[0]!.fit);
  }
  // 起点已在片尾（或更晚）：全部钉在最后一帧（至少 0），任何情况下都不产生越界帧
  const pinned = Math.max(0, lastFrame);
  return Array.from({ length: n }, () => ({
    labelFrame: pinned,
    fillStart: pinned,
    fillFrames: 1,
    landFrame: pinned,
    appearFrames: 1,
  }));
}

/** 整组柱子全部落定的帧（0 根时返回 startFrame） */
export function statBarsLandFrame(count: number, fps: number, startFrame = 0): number {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return Math.round(Math.max(0, startFrame));
  return statBarSchedule(n - 1, fps, startFrame).landFrame;
}

/** 三次缓出 0..1；手写一遍避免依赖 remotion 运行时 */
function easeOutCubic(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return 1 - Math.pow(1 - t, 3);
}

export type StatBarState = {
  /** 标签行入场进度 0..1（透明度、上浮位移用） */
  appear: number;
  /** 条与数值的填充进度 0..1 */
  fill: number;
};

/** 给定帧（绝对帧或相对 startFrame 的帧均可，只要与 schedule 同基准）的柱子状态 */
export function statBarState(frame: number, schedule: StatBarSchedule, fps: number): StatBarState {
  const safeFps = Math.max(1, Number.isFinite(fps) && fps > 0 ? fps : 24);
  // 极短场景的 schedule 自带压缩后的标签入场帧数；没有时按默认 0.3 秒（兼容旧 schedule 对象）
  const appearFrames =
    typeof schedule.appearFrames === "number" && Number.isFinite(schedule.appearFrames)
      ? Math.max(1, Math.round(schedule.appearFrames))
      : barAppearFrames(safeFps);
  return {
    appear: easeOutCubic((frame - schedule.labelFrame) / appearFrames),
    fill: easeOutCubic((frame - schedule.fillStart) / Math.max(1, schedule.fillFrames)),
  };
}

/**
 * 柱状数值的滚动显示：按进度从 0 线性滚到目标值，小数位与原值一致（最多两位）。
 * 进度为 1 时与旧版的 `${bar.value}` 逐字一致（整数不带小数点）。
 */
export function formatBarCount(value: number, progress: number): string {
  if (!Number.isFinite(value)) return "";
  const p = Math.min(1, Math.max(0, progress));
  if (p >= 1) return String(value);
  const decimals = Number.isInteger(value) ? 0 : Math.min(2, (String(value).split(".")[1] ?? "").length);
  return (value * p).toFixed(decimals);
}

/**
 * 峰值条落定后的辉光半径（px）：随填充渐强，到落定附近最亮，之后保持一小圈静态柔光。
 * 只是视觉强调，不改变布局；填充到 0 时没有光。
 */
export function peakGlowRadius(fill: number, width: number): number {
  const p = Math.min(1, Math.max(0, fill));
  if (p <= 0) return 0;
  return Math.round(width * 0.016 * p);
}
