/*
 * 数据卡图表（折线图 / 饼图）的纯函数与时间表：不依赖 remotion / react，服务端单测可直接 import。
 *
 * 参考官方 Elements 的数据可视化（Line Chart：折线用 pathLength = 1 的 dashoffset 逐帧画出、
 * 数据点依次弹出、最新值标签在末尾压入；Pie Chart：扇形随角度揭示画出、图例逐条滑入），
 * 但按我们的竖屏 1080×1920 数据卡版式与「落定后静止」原则重写，不引第三方依赖。
 */

import { motionProfile } from "./motion-profile";

export type ChartKind = "line" | "pie";

export const CHART_KINDS: readonly ChartKind[] = ["line", "pie"];

/** 数据卡上的一个图表数据点：label 是横轴 / 图例文字，value 必须是正数（由服务端校验后传入） */
export type StatChartPoint = {
  label: string;
  value: number;
  hint?: string;
};

/** 解析图表类型：只认 line / pie（忽略大小写与空白），其余返回 undefined */
export function parseChartKind(value: unknown): ChartKind | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim().toLowerCase();
  return (CHART_KINDS as readonly string[]).includes(raw) ? (raw as ChartKind) : undefined;
}

/**
 * 图表点数的上下限（与柱状上限一致：最多 6 个，再多横轴标签 / 图例会挤成一团）。
 * - 折线：至少 2 个点才成线（1 个点没有趋势可言）。
 * - 饼图：1 个点就是占 100% 的整圆（「全部收入都来自工资」这类单一项构成是有效的），所以最小是 1。
 *   组件侧用 `kind === "pie" ? 1 : 2` 判定；服务端 cards.ts 的 chartReady 目前仍写死 `>= 2`，见交付说明。
 */
export const CHART_MIN_POINTS = 2;
/** 全圆（饼图单一项）时，扇区从 0° 扫到 360° 的路径由 pieSlicePath 用两段半圆画出 */
export const CHART_MAX_POINTS = 6;

/** 折线图纵轴：不从 0 起（「从 20 涨到 80」画成从 0 起是一条平线，看不出趋势），上下各留 8% 余量 */
export function lineChartRange(values: number[]): { min: number; max: number } {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return { min: 0, max: 1 };
  const low = Math.min(...finite);
  const high = Math.max(...finite);
  if (high === low) {
    // 全部相等：给一个上下对称的窗口，线画在正中，不除零
    const pad = Math.max(1, Math.abs(low) * 0.1);
    return { min: low - pad, max: high + pad };
  }
  const span = high - low;
  return { min: low - span * 0.08, max: high + span * 0.08 };
}

export type LineChartPoint = {
  label: string;
  value: number;
  hint?: string;
  /** 归一化坐标：x 在 [0,1]，y 在 [0,1]（0 = 顶部最高值） */
  nx: number;
  ny: number;
  /** 在画布里的像素坐标（含左右 / 上下留白） */
  x: number;
  y: number;
};

/**
 * 把数据点换算到绘图区像素坐标。宽度为绘图区宽，高度为绘图区高；
 * 左右各留出半个点的位置（由调用方决定），点之间等距。
 */
export function lineChartPoints(
  data: { label?: string; value: number; hint?: string }[],
  plotWidth: number,
  plotHeight: number,
): LineChartPoint[] {
  const items = data.filter((d) => Number.isFinite(d.value));
  const { min, max } = lineChartRange(items.map((d) => d.value));
  const count = items.length;
  const span = max - min;
  return items.map((d, index) => {
    const nx = count <= 1 ? 0.5 : index / (count - 1);
    const ny = span > 0 ? (max - d.value) / span : 0.5;
    return { label: d.label ?? "", value: d.value, hint: d.hint, nx, ny, x: nx * plotWidth, y: ny * plotHeight };
  });
}

/** 折线 SVG 路径：M 起点后每点一条 L，直线段（官方 Line Chart 也是直线段，数据点自己带圆点） */
export function lineChartPath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  const fmt = (n: number) => String(Number(n.toFixed(2)));
  return points.map((p, i) => `${i === 0 ? "M" : "L"} ${fmt(p.x)} ${fmt(p.y)}`).join(" ");
}

/** 折线图纵轴刻度：从 max 往下取 3 条（顶 / 中 / 底），并给出对应 y 像素 */
export function lineChartGrid(values: number[], plotHeight: number, lines = 3): { value: number; y: number }[] {
  const finite = values.filter((v) => Number.isFinite(v));
  const { min, max } = lineChartRange(finite);
  const count = Math.max(2, Math.floor(lines));
  return Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1);
    const value = max - (max - min) * t;
    return { value, y: t * plotHeight };
  });
}

/** 刻度数字的显示：整数原样，小数保留 1 位；大数缩写由调用方给（这里只负责不出现 1e-7 之类） */
export function formatAxisValue(value: number): string {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(1).replace(/\.0$/, "")}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 100) return String(Math.round(value));
  return String(Number(value.toFixed(1)));
}

// ———————————————————————————————— 饼图 ————————————————————————————————

export type PieSlice = {
  label: string;
  value: number;
  hint?: string;
  /** 占总量比例 0..1 */
  ratio: number;
  /**
   * 图例上显示的整数百分比：整组用「最大余数法」分配，总和恰好 100，每个值与精确占比相差不到 1。
   * 逐项各自四舍五入会出现 3 项 33+33+33=99、6 项 17×6=102 这类对不上账的情况，所以按组分配。
   */
  percent: number;
  /** 起始角 / 结束角（度，0 = 12 点方向，顺时针） */
  startAngle: number;
  endAngle: number;
  /** 归一化到 360° 画布后的起止角 */
  startDeg: number;
  endDeg: number;
};

/**
 * 最大余数法（Hamilton 法）把一组占比分配成整数百分比：先各自向下取整，
 * 剩下的百分点按小数余数从大到小各补 1（余数相同按原顺序），因此整组之和恒为 100。
 * 非正数 / 非有限值按 0 计；全为 0（或空数组）时返回全 0（没有可分配的总量）。
 */
export function piePercents(ratios: number[]): number[] {
  const safe = ratios.map((r) => (Number.isFinite(r) && r > 0 ? r : 0));
  const total = safe.reduce((sum, r) => sum + r, 0);
  if (!(total > 0)) return safe.map(() => 0);
  const exact = safe.map((r) => (r / total) * 100);
  const out = exact.map((v) => Math.floor(v));
  let remaining = 100 - out.reduce((sum, v) => sum + v, 0);
  if (remaining > 0 && out.length > 0) {
    const order = exact.map((v, i) => ({ i, rem: v - (out[i] ?? 0) })).sort((a, b) => b.rem - a.rem || a.i - b.i);
    for (let k = 0; k < order.length && remaining > 0; k++) {
      const idx = order[k]!.i;
      out[idx] = (out[idx] ?? 0) + 1;
      remaining--;
    }
    // 浮点误差下极罕见地还会剩（floors 之和远低于 99）：按顺序补齐，保证总和仍是 100
    for (let k = 0; remaining > 0; k = (k + 1) % out.length) {
      out[k] = (out[k] ?? 0) + 1;
      remaining--;
    }
  }
  return out;
}

/** 准备饼图扇区：按顺序累加角度，角度 = 占比 × 360；非正数被过滤掉，总数为 0 时返回空 */
export function pieSlices(data: { label?: string; value: number; hint?: string }[]): PieSlice[] {
  const items = data
    .map((d) => ({ ...d, value: Number.isFinite(d.value) && d.value > 0 ? d.value : 0 }))
    .filter((d) => d.value > 0);
  const total = items.reduce((sum, d) => sum + d.value, 0);
  if (total <= 0) return [];
  const percents = piePercents(items.map((d) => d.value));
  let angle = 0;
  return items.map((d, i) => {
    const ratio = d.value / total;
    const startAngle = angle;
    const endAngle = angle + ratio * 360;
    angle = endAngle;
    return {
      label: d.label ?? "",
      value: d.value,
      hint: d.hint,
      ratio,
      percent: percents[i] ?? 0,
      startAngle,
      endAngle,
      startDeg: startAngle,
      endDeg: endAngle,
    };
  });
}

/**
 * 官方 Pie Chart 的扇形路径：M 圆心 → L 起点 → A 圆弧 → Z。
 * endAngle <= startAngle 时退化为空（很小的扇区在揭示早期不画，避免除零 / 反向弧）。
 * 扫过的角度达到整圆（≥ 360°，例如单一项占 100%）时，SVG 单条圆弧的起点与终点重合会退化成点，
 * 改为从 12 点方向出发的两段半圆（各 180°、大弧标志 1）拼成完整圆盘。
 */
export function pieSlicePath(center: number, radius: number, startAngle: number, endAngle: number): string {
  const sweep = endAngle - startAngle;
  if (!(sweep > 0)) return `M ${center} ${center}`;
  const fmt = (n: number) => String(Number(n.toFixed(2)));
  if (sweep >= 360 - 1e-9) {
    const top = fmt(center - radius);
    const bottom = fmt(center + radius);
    const r = fmt(radius);
    const c = fmt(center);
    return `M ${c} ${top} A ${r} ${r} 0 1 1 ${c} ${bottom} A ${r} ${r} 0 1 1 ${c} ${top} Z`;
  }
  const toRad = (deg: number) => ((deg - 90) * Math.PI) / 180;
  const sr = toRad(startAngle);
  const er = toRad(endAngle);
  const sx = center + radius * Math.cos(sr);
  const sy = center + radius * Math.sin(sr);
  const ex = center + radius * Math.cos(er);
  const ey = center + radius * Math.sin(er);
  const largeArc = sweep > 180 ? 1 : 0;
  return `M ${fmt(center)} ${fmt(center)} L ${fmt(sx)} ${fmt(sy)} A ${fmt(radius)} ${fmt(radius)} 0 ${largeArc} 1 ${fmt(ex)} ${fmt(ey)} Z`;
}

/** 扇区中心角（度）：给引导线 / 标签方向用；空扇区返回起止中值 */
export function pieMidAngle(slice: { startAngle: number; endAngle: number }): number {
  return (slice.startAngle + slice.endAngle) / 2;
}

/** 百分比文案：占比小于 1% 写「<1%」，其余取整；整数不带小数点 */
export function piePercentText(ratio: number): string {
  const pct = Math.max(0, Math.min(1, ratio)) * 100;
  if (pct > 0 && pct < 1) return "<1%";
  return `${Math.round(pct)}%`;
}

// ———————————————————————————————— 时间表 ————————————————————————————————

/** 图表动画三个阶段（秒）：网格 / 底圆先淡入，图线 / 扇区再揭示，最后数据点 / 图例 / 标签落定 */
export const CHART_AXIS_SEC = 0.22;
export const CHART_REVEAL_SEC = 1.05;
export const CHART_REVEAL_STAGGER_SEC = 0.05;
/** 数据点回弹一次要多久（秒）：落定帧必须晚于「最后一个点出现 + 回弹收住」 */
export const CHART_POINT_POP_SEC = 0.34;

export type ChartSchedule = {
  /** 网格 / 底圆 / 坐标轴开始淡入的帧 */
  axisFrame: number;
  /** 折线 / 扇区开始揭示的帧 */
  revealStart: number;
  /** 揭示总帧数（折线整条画完；饼图整圈转完） */
  revealFrames: number;
  /** 全部落定（最后一个数据点 / 图例到位）的帧 */
  landFrame: number;
};

/**
 * 自适应时间表：完整数据卡按默认节奏（网格 0.22s → 揭示 1.05s → 点 / 图例再收 0.3s）；
 * 段落分镜里只有一两秒的数据卡按「剩余时长的前 68%」整体压缩（与柱状同一思路）。
 *
 * `totalFrames` 是 `startFrame` 所在时间轴的总帧数：段落分镜的 `<Sequence>` 里就是场景总帧数
 * （useVideoConfig().durationInFrames 已被 Sequence 覆盖为场景帧数，startFrame 为 0）；
 * 叠加层 / 透明层里是整段的总帧数，startFrame 是卡片上屏的绝对帧。预算 = 剩余时长
 * (totalFrames - startFrame) 的前 68%，且任何情况下 landFrame 都不超过 totalFrames - 1。
 *
 * 落定帧要包住三件事：网格淡入（axis）、图线 / 扇区画完（reveal）、以及最晚出现的第 6 个点
 * 弹出 + 回弹收住（settleTail = 0.34s，同时覆盖徽标与饼图末条图例的 0.26s 滑入）。
 * 压缩时先把 axis / tail 收到最小比例，再按落定约束缩短 reveal；仍然放不下才退到场景尾帧、
 * 允许 reveal 低于 0.3s；极短到连末点回弹都装不下时，至少保证末点不晚于最后一帧、landFrame 钉在尾帧。
 */
export function fitChartSchedule(
  fps: number,
  startFrame: number,
  totalFrames?: number,
  animationStyle?: string,
): ChartSchedule {
  const safeFps = Math.max(1, Number.isFinite(fps) && fps > 0 ? fps : 24);
  const start = Math.round(Math.max(0, startFrame));
  const profile = motionProfile(animationStyle);
  const axisWanted = Math.max(2, Math.round(CHART_AXIS_SEC * safeFps));
  const baseReveal = Math.max(4, Math.round(CHART_REVEAL_SEC * safeFps));
  // 档位只缩放「揭示」自身的时长；坐标轴淡入与触发时刻不变，standard 下与旧值逐位一致
  const revealWanted = profile.style === "standard" ? baseReveal : Math.max(4, Math.round(baseReveal * profile.time));
  const tailWanted = Math.max(2, Math.round(0.34 * safeFps));
  // 末点回弹时长：同时覆盖最新值徽标（0.34s）与饼图末条图例滑入（0.26s）
  const baseTail = Math.max(1, Math.round(CHART_POINT_POP_SEC * safeFps));
  // 末点回弹也是入场动效，随档位缩放；落定约束用它，保证不越过场景尾
  const settleTail = profile.style === "standard" ? baseTail : Math.max(1, Math.round(baseTail * profile.time));
  const finish = (s: ChartSchedule): ChartSchedule => {
    const lastPoint = s.revealStart + Math.round(s.revealFrames * POINT_LAST_FRACTION);
    return { ...s, landFrame: Math.max(s.landFrame, lastPoint + settleTail) };
  };
  if (!totalFrames || !Number.isFinite(totalFrames) || totalFrames <= 0) {
    return finish({
      axisFrame: start,
      revealStart: start + axisWanted,
      revealFrames: revealWanted,
      landFrame: start + axisWanted + revealWanted + tailWanted,
    });
  }
  const total = Math.max(1, Math.round(totalFrames));
  const lastFrame = Math.max(0, total - 1);
  const remaining = Math.max(0, total - start);
  const softEnd = Math.min(lastFrame, start + Math.floor(remaining * 0.68));

  // 默认节奏：整段（含末点回弹）都落在剩余时长的前 68% 内就直接用
  const wanted = finish({
    axisFrame: start,
    revealStart: start + axisWanted,
    revealFrames: revealWanted,
    landFrame: start + axisWanted + revealWanted + tailWanted,
  });
  if (wanted.landFrame <= softEnd) return wanted;

  const minAxis = Math.max(1, Math.round(0.08 * safeFps));
  const minTail = Math.max(1, Math.round(0.08 * safeFps));
  const minReveal = Math.max(2, Math.round(0.3 * safeFps));
  /** 满足 round(reveal × 0.905) <= room 的最大 reveal 帧数（放不下返回 -1） */
  const maxRevealFor = (room: number): number => {
    if (room < 0) return -1;
    let r = Math.floor(room / POINT_LAST_FRACTION) + 2;
    while (r > 0 && Math.round(r * POINT_LAST_FRACTION) > room) r--;
    while (Math.round((r + 1) * POINT_LAST_FRACTION) <= room) r++;
    return r;
  };
  /** 在跨度 span（相对 start 的帧数）内排一版；tiny=true 时允许 axis/tail/reveal 低于正常下限 */
  const plan = (span: number, tiny: boolean): ChartSchedule | null => {
    if (!(span >= 0)) return null;
    const axisMin = tiny ? 0 : minAxis;
    const tailMin = tiny ? 0 : minTail;
    const revealMin = tiny ? 1 : minReveal;
    const axis = Math.min(axisWanted, Math.max(axisMin, Math.floor(span * 0.15)));
    const tail = Math.min(tailWanted, Math.max(tailMin, Math.floor(span * 0.15)));
    // 落定约束：axis + 末点出现时刻 + 回弹 <= span；以及基础时长 axis + reveal + tail <= span
    const settleRoom = span - axis - settleTail;
    const maxReveal = Math.min(maxRevealFor(settleRoom), span - axis - tail);
    if (maxReveal < revealMin) return null;
    const reveal = Math.min(revealWanted, maxReveal);
    if (reveal < revealMin) return null;
    const base: ChartSchedule = {
      axisFrame: start,
      revealStart: start + axis,
      revealFrames: reveal,
      landFrame: start + axis + reveal + tail,
    };
    const settled = finish(base);
    if (settled.landFrame > lastFrame) return null;
    return settled;
  };

  const softSpan = softEnd - start;
  const hardSpan = lastFrame - start;
  // 1) 先守住剩余时长的前 68%（正常压缩：axis/tail 收到最小比例，reveal 按末点回弹约束缩短）
  const soft = plan(softSpan, false) ?? plan(softSpan, true);
  if (soft) return soft;
  // 2) 68% 内装不下末点回弹：退到场景尾帧，仍保留正常最小节奏
  const hard = plan(hardSpan, false);
  if (hard) return hard;
  // 3) 场景实在太短：允许 axis/tail/reveal 低于正常下限，只要求所有动作（含末点回弹）收在尾帧前
  const tiny = plan(hardSpan, true);
  if (tiny) return tiny;
  // 4) 连回弹时长都装不下：至少让揭示画完、6 个点都在最后一帧前出现（末点回弹只能被截断），
  //    landFrame 钉在尾帧——绝不越界。揭示时长同时受「末点不越过尾帧」(maxRevealFor) 与「线本身画完」(endRoom) 约束。
  const axisFrame = Math.min(start, lastFrame);
  const revealStart = Math.min(start, lastFrame);
  const endRoom = lastFrame - revealStart;
  const revealByEnd = Math.max(0, maxRevealFor(endRoom));
  const revealFrames = Math.max(1, Math.min(revealWanted, revealByEnd, endRoom));
  return { axisFrame, revealStart, revealFrames, landFrame: lastFrame };
}

/** 第 6 个（上限）数据点出现的时刻占揭示时长的比例 */
const POINT_LAST_FRACTION = 0.905;

/** 折线揭示进度 0..1：三次缓出（先快后慢，笔锋在末尾收住），开始前 0、结束后恒 1 */
export function chartReveal(frame: number, schedule: ChartSchedule): number {
  const t = (frame - schedule.revealStart) / Math.max(1, schedule.revealFrames);
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - clamped, 3);
}

/** 饼图揭示角（度）：0..360，用三次缓入缓出（官方 Easing.inOut(cubic)），转满就停 */
export function pieRevealAngle(frame: number, schedule: ChartSchedule): number {
  const t = Math.min(1, Math.max(0, (frame - schedule.revealStart) / Math.max(1, schedule.revealFrames)));
  const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  return eased * 360;
}

/**
 * 折线图第 index 个数据点的弹出时刻：按揭示时长等比排布——首点在揭示开始后约 28% 处出现
 * （先让线描出一小段，再亮第一个点），之后每点比前一点晚约 13% 揭示时长；最晚不超过揭示的 92%，
 * 保证全部点都在线描完之前弹出、落定前完成回弹。
 */
export function chartPointFrame(index: number, fps: number, schedule: ChartSchedule): number {
  void fps;
  const i = Math.max(0, Math.floor(index));
  // 6 个点（上限）时末点落在 0.905：全部不晚于 0.92，且相邻两点始终可分
  const fraction = Math.min(0.92, 0.28 + 0.125 * i);
  return schedule.revealStart + Math.round(schedule.revealFrames * fraction);
}

/** 数据点弹出进度 0..1（带 1.3 的小回弹，官方用的是 0.34,1.56,0.64,1 的弹簧曲线） */
export function chartPointPop(frame: number, appearFrame: number, fps: number, animationStyle?: string): number {
  const profile = motionProfile(animationStyle);
  const base = Math.max(1, Math.round(CHART_POINT_POP_SEC * Math.max(1, fps)));
  const duration = profile.style === "standard" ? base : Math.max(1, Math.round(base * profile.time));
  const t = Math.min(1, Math.max(0, (frame - appearFrame) / duration));
  // 三次缓出 + 轻微过冲（峰值约 1.12），到 t = 1 恰好收在 1
  return t >= 1 ? 1 : 1 - Math.pow(1 - t, 3) + 0.12 * Math.sin(Math.PI * t);
}

/** 图例条目出现时刻：从揭示开始起逐条错开约 12% 揭示时长（官方 Pie Chart 的图例逐条滑入） */
export function chartLegendFrame(index: number, fps: number, schedule: ChartSchedule): number {
  void fps;
  const i = Math.max(0, Math.floor(index));
  return schedule.revealStart + Math.round(i * schedule.revealFrames * 0.12);
}
