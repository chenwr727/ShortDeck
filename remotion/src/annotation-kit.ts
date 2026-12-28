/*
 * 手绘标注（圈注 / 删除线 / 强调线）的纯函数：标注类型解析、落笔节奏，以及一笔手绘路径的几何生成。
 * 不依赖 remotion / react，服务端单测可以直接 import 验证路径确定性与落笔进度；视图组件在 annotation.tsx。
 *
 * 参考官方 Elements 的 Text Effects（Circle Marker / Strike Through / Text Marker，底层是 rough-notation）：
 * 都是「旁白讲到那里，笔才走到那里」的一笔线条。这里不引第三方依赖，用带种子的极坐标扰动
 * 生成一条略有抖动、首尾略过冲的平滑三次贝塞尔路径，配合 pathLength = 1 的 dashoffset 逐帧画出。
 */

import { motionProfile, scaleDuration } from "./motion-profile";
export type AnnotationKind = "underline" | "circle" | "strike";

export const ANNOTATION_KINDS: readonly AnnotationKind[] = ["underline", "circle", "strike"];

/** 解析草稿 / 配置里写的标注方式：只认 underline / circle / strike（忽略大小写与空白），其余返回 undefined */
export function parseAnnotation(value: unknown): AnnotationKind | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim().toLowerCase();
  return (ANNOTATION_KINDS as readonly string[]).includes(raw) ? (raw as AnnotationKind) : undefined;
}

/** 缺省标注方式：underline（StatementCard 一直以来的手绘强调线），未知值也回落到它 */
export function normalizeAnnotation(value: unknown): AnnotationKind {
  return parseAnnotation(value) ?? "underline";
}

/**
 * 按强调词跨了几行决定实际画哪种标注：
 * 圈注只能圈住一行里的整段词——强调词被折行拆成两截时，单圈某一截会读成「只圈了半个词」，
 * 所以跨行的 circle 退回旧版手绘强调线（每截各划一条，与升级前一致）；
 * 删除线逐行划掉是自然排法，跨行不退回；underline 本来就是旧版。
 */
export function resolveAnnotation(kind: AnnotationKind, accentLineCount: number): AnnotationKind {
  return kind === "circle" && accentLineCount > 1 ? "underline" : kind;
}

/** 各种标注的落笔时长（秒）：圈注绕一整圈最慢，删除线一笔划过最快；强调线与旧版 0.42s 一致 */
export const ANNOTATION_DRAW_SEC: Record<AnnotationKind, number> = {
  underline: 0.42,
  circle: 0.58,
  strike: 0.34,
};

/** 落笔时长换算成帧；再短也留 6 帧，避免短场景里一闪而过或除零 */
export function annotationDrawFrames(kind: AnnotationKind, fps: number, animationStyle?: string): number {
  // 非法 / 非正 fps 兜底成 24，避免 0 或负数把帧数压成 0
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  const base = Math.max(6, Math.round(safeFps * ANNOTATION_DRAW_SEC[kind]));
  const profile = motionProfile(animationStyle);
  // 档位只缩放「落笔」自身时长；标准档保持旧数值与下限
  return profile.style === "standard" ? base : scaleDuration(base, profile, Math.min(6, base));
}

/** 三次缓出 0..1；手写一遍避免纯函数依赖 remotion 运行时 */
function easeOutCubic(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return 1 - Math.pow(1 - t, 3);
}

/** 落笔进度：在 [startFrame, startFrame + durationFrames] 内 0→1，三次缓出；开始前恒 0，结束后恒 1（静止） */
export function annotationProgress(frame: number, startFrame: number, durationFrames: number): number {
  return easeOutCubic((frame - startFrame) / Math.max(1, durationFrames));
}

/**
 * 落笔起点（帧）：强调线（underline）沿用旧节奏——比最后一个词清晰落定略早 0.18s；
 * 圈注 / 删除线等字先完全清楚再动笔（圈注晚 0.04s，删除线在落定当帧），避免笔和模糊的字抢注意力。
 */
export function annotationStartFrame(
  kind: AnnotationKind,
  lastWordEndFrame: number,
  fps: number,
  override?: number,
): number {
  if (override !== undefined) return override;
  const safeFps = Math.max(1, fps);
  if (kind === "underline") return Math.max(0, lastWordEndFrame - Math.round(safeFps * 0.18));
  if (kind === "circle") return Math.max(0, lastWordEndFrame + Math.round(safeFps * 0.04));
  return Math.max(0, lastWordEndFrame - Math.round(safeFps * 0.04));
}

/**
 * 落笔的可行时间窗：在完整场景里与 annotationStartFrame + annotationDrawFrames 完全一致
 * （underline 保持旧节奏，其余两类等字清楚再落笔）；短场景里收进场景时长内：
 * 1. 先把绘制时长压到「场景剩余帧数」，起笔时刻尽量不动；
 * 2. 若压缩后不足惯常时长的一半、且前面还有空帧，则把起笔提前，尽量保住惯常时长；
 * 3. 起笔不晚于最后一帧，绘制时长至少 1 帧——任何场景（哪怕只有 4 帧）都能在切走前落完笔。
 */
export function annotationTiming(
  kind: AnnotationKind,
  lastWordEndFrame: number,
  fps: number,
  durationInFrames: number,
  override?: number,
  animationStyle?: string,
): { start: number; duration: number } {
  const wanted = annotationDrawFrames(kind, fps, animationStyle);
  const total = Math.max(1, Math.round(Number.isFinite(durationInFrames) ? durationInFrames : 1));
  const lastFrame = total - 1;
  let start = Math.min(Math.max(0, Math.round(annotationStartFrame(kind, lastWordEndFrame, fps, override))), lastFrame);
  let duration = wanted;
  if (start + duration > total) {
    duration = Math.max(1, total - start);
    const comfortable = Math.max(1, Math.ceil(wanted / 2));
    if (duration < comfortable && start > 0) {
      start = Math.max(0, total - Math.min(wanted, total));
      duration = Math.min(wanted, total);
    }
  }
  return { start, duration };
}

/** 笔触粗细（px，按题字字号缩放）：删除线最粗压得住字，强调线沿用旧值 */
export function annotationStrokeWidth(kind: AnnotationKind, fontSize: number): number {
  const size = Math.max(1, Number.isFinite(fontSize) ? fontSize : 96);
  if (kind === "circle") return Math.max(4, Math.round(size * 0.066));
  // 删除线要压得住粗体字的笔画：比强调词的字干还略粗一点才读得出「划掉」
  if (kind === "strike") return Math.max(4, Math.round(size * 0.088));
  return Math.max(3, Math.round(size * 0.06));
}

/** 标注相对强调词外框要外扩的留白（px）：ε 给笔触与抖动留出呼吸空间 */
export function annotationPadding(kind: AnnotationKind, fontSize: number): { padX: number; padY: number } {
  const size = Math.max(1, Number.isFinite(fontSize) ? fontSize : 96);
  if (kind === "circle") return { padX: Math.round(size * 0.36), padY: Math.round(size * 0.15) };
  if (kind === "strike") return { padX: Math.round(size * 0.17), padY: 0 };
  return { padX: 0, padY: 0 };
}

// ———————————————————————————————— 手绘路径几何 ————————————————————————————————

/** 固定种子的伪随机数发生器（mulberry32）：同一 seed 在任意机器 / 任意帧都得到同一条路径 */
function seeded(seed: number): () => number {
  let state = Math.floor(Number.isFinite(seed) ? seed : 1) >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Point = { x: number; y: number };

function fmt(value: number): string {
  return String(Number(value.toFixed(2)));
}

/** 过点平滑三次贝塞尔（Catmull-Rom 转 Bézier）：路径穿过每个采样点，端点不越界 */
function smoothPath(points: Point[]): string {
  if (points.length < 2) return "";
  const first = points[0]!;
  let d = `M ${fmt(first.x)} ${fmt(first.y)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(c2x)} ${fmt(c2y)}, ${fmt(p2.x)} ${fmt(p2.y)}`;
  }
  return d;
}

/**
 * 手绘圈注：绕强调词一笔画出一圈略微变形的椭圆，首尾不闭合、多绕约 26° 并稍稍外扩，
 * 像圆珠笔快速圈出的重点（起笔在左上、顺时针、收笔回到左上外侧）。路径完全落在 [0,width]×[0,height] 内。
 */
export function handCirclePath(width: number, height: number, strokeWidth: number, seed = 1): string {
  const W = Math.max(12, width);
  const H = Math.max(12, height);
  const stroke = Math.max(1, strokeWidth);
  const rand = seeded(seed * 7919 + 17);
  const tau = Math.PI * 2;
  const p1 = rand() * tau;
  const p2 = rand() * tau;
  const p3 = rand() * tau;
  const p4 = rand() * tau;
  const p5 = rand() * tau;
  const dx = rand() * tau;

  // 中心线离视口边缘至少留出「半个笔触 + 1px」；再把抖动与末端外扩的幅度算进半径
  const margin = stroke * 0.55 + 1;
  const wobbleMax = 1 + 0.028 + 0.02 + 0.011 + 0.04;
  const rx = Math.max(2, (W / 2 - margin) / wobbleMax);
  const ry = Math.max(2, (H / 2 - margin) / wobbleMax);
  const cx = W / 2 + Math.cos(dx) * Math.min(1.6, W * 0.006);
  const cy = H / 2 + Math.sin(dx) * Math.min(1.4, H * 0.006);
  const driftX = Math.min(2, W * 0.008);
  const driftY = Math.min(2, H * 0.01);

  const start = -Math.PI * 0.72;
  const sweep = tau + 0.46;
  const steps = 30;
  const points: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const theta = start + sweep * t;
    // 径向的慢波抖动 + 末端随 t 略微放大（收笔那一段压在起笔圈外）
    const radial =
      1 +
      0.028 * Math.sin(2 * theta + p1) +
      0.02 * Math.sin(3 * theta + p2) +
      0.011 * Math.sin(5 * theta + p3) +
      0.04 * t;
    const x = cx + Math.cos(theta) * rx * radial + Math.sin(theta + p4) * driftX;
    const y = cy + Math.sin(theta) * ry * radial + Math.sin(2 * theta + p5) * driftY;
    points.push({
      x: Math.min(W - 0.2, Math.max(0.2, x)),
      y: Math.min(H - 0.2, Math.max(0.2, y)),
    });
  }
  return smoothPath(points);
}

/**
 * 手绘删除线：从左下到右上略微上扬的一笔粗线，中段带一点手写的波浪，两端各留一点出锋；
 * 纵向始终压在文字行的中部（不会跑到字顶或字脚），完全落在 [0,width]×[0,height] 内。
 */
export function handStrikePath(width: number, height: number, strokeWidth: number, seed = 1): string {
  const W = Math.max(12, width);
  const H = Math.max(12, height);
  const stroke = Math.max(1, strokeWidth);
  const rand = seeded(seed * 3571 + 29);
  const tau = Math.PI * 2;
  const p1 = rand() * tau;
  const p2 = rand() * tau;

  const marginX = Math.min(W * 0.08, stroke * 1.1 + 2);
  const x0 = marginX;
  const x1 = W - marginX;
  // 行中光学中心略偏下；两端高差控制在约 8% 行高内，右端略高
  const cy = H / 2 + H * 0.012;
  const slope = Math.min(H * 0.08, 12);
  const ampLow = Math.min(H * 0.026, 5);
  const ampHigh = Math.min(H * 0.011, 2);
  const steps = 16;
  const points: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t;
    const base = cy + slope * (0.5 - t);
    const wave = ampLow * Math.sin(t * Math.PI * 1.7 + p1) + ampHigh * Math.sin(t * Math.PI * 3.4 + p2);
    const y = base + wave;
    points.push({
      x: Math.min(W - 0.2, Math.max(0.2, x)),
      y: Math.min(H - stroke * 0.5 - 0.5, Math.max(stroke * 0.5 + 0.5, y)),
    });
  }
  return smoothPath(points);
}
