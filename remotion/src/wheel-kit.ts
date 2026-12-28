/*
 * 槽轮文字（Spinning Text Wheel）的纯函数与时间表：不依赖 remotion / react，服务端单测可直接 import。
 *
 * 参考官方 Elements 的 Spinning Text Wheel（remotion.dev/elements/text/spinning-text-wheel）：
 * 一排候选词绕一根水平轴排成一个竖着的 3D 圆环（translateZ = cos(θ)·R、translateY = sin(θ)·R、rotateX(θ)，
 * 内层再反向 rotateX 让字面正对观众），用一条长弹簧从「转到第 1 项」减速落定在选中的那一项；
 * 选中项在进度 0.88→1 时从 0.28 的暗色升到 1，其余项保持 0.28 的暗色；容器上下用遮罩渐隐。
 *
 * 我们的场景：挂在陈述卡（或独立的 WheelCard）里当「开场钩子」——先转三四个候选，
 * 在弹簧减速时把答案项点亮成主色，全部落定后静止。全部由帧驱动，无 CSS transition / 随机数。
 */

import { motionProfile } from "./motion-profile";

/** 弹簧参数照搬官方：质量 10、阻尼 200、刚度 200 —— 过阻尼，转起来「呼呼」减速但不回弹 */
export const WHEEL_SPRING = { mass: 10, damping: 200, stiffness: 200 } as const;
/** 弹簧持续时间占场景总帧数的比例（官方 durationInFrames × 0.75），留 25% 给落定后的清晰停留 */
export const WHEEL_DURATION_RATIO = 0.75;
/** 弹簧停止阈值（官方 durationRestThreshold: 0.0001） */
export const WHEEL_REST_THRESHOLD = 0.0001;
/** 用多少项排成圆环：官方是 7 项。Project 里给 3~7 项 */
export const WHEEL_MIN_ITEMS = 3;
export const WHEEL_MAX_ITEMS = 7;

/** 标题 / 眉题的槽位最多 3 个候选（每个不超过 8 个字）—— 槽轮存在感来自「转」而不是「长」 */
export const WHEEL_MAX_WORDS = 3;
export const WHEEL_MAX_WORD_LENGTH = 8;

/** 解析一组候选词：按换行 / 逗号 / 顿号 / 分号 / 竖线 / 空白切，去空、去重、截长；至少 3 项（不足的返回空数组） */
export function parseWheelItems(raw: unknown, max = WHEEL_MAX_ITEMS): string[] {
  const text = Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === "string").join("\n")
    : typeof raw === "string"
      ? raw
      : "";
  // 空白也算分隔符：候选词是一个个短词（「失业 年龄太大 行业不景气」），中文词内部没有空格；
  // 全角空格 \u3000 同样被 \s 覆盖。原有逗号 / 顿号 / 分号 / 竖线 / 换行照旧。
  const parts = text
    .split(/[\s,，、;；|]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const clipped = Array.from(part).slice(0, 16).join("");
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    out.push(clipped);
    if (out.length >= Math.max(1, max)) break;
  }
  return out.length >= WHEEL_MIN_ITEMS ? out : [];
}

/** 候选词数量为 count 时圆环上相邻两项的夹角（弧度） */
export function wheelStepAngle(count: number): number {
  return (Math.PI * 2) / Math.max(1, Math.floor(count));
}

/** 弹簧单步积分的状态（与 remotion 的 springCalculation 同结构：位置 + 速度 + 上次时刻 ms） */
type WheelSpringState = { current: number; velocity: number; lastTimestamp: number };

/**
 * 过阻尼弹簧「逐帧」积分一步：与 Remotion `spring()` 的数值实现逐步同构，而不是连续时间解析解。
 *
 * Remotion 的 spring（v4.0.545，`spring-utils.ts` 的 advance）每一帧按「距上一帧的毫秒差（上限 64ms）」推进一次：
 *   δ = min(now − lastTimestamp, 64)，t = δ / 1000，ζ = c / (2√(km))，ω0 = √(k/m)，v0 = −velocity，x0 = 1 − current
 *   ζ < 1（欠阻尼）：ω1 = ω0√(1 − ζ²)，u = e^{−ζω0t}(sin(ω1t)(v0 + ζω0x0)/ω1 + x0cos(ω1t))，x = 1 − u
 *   ζ ≥ 1（临界 / 过阻尼）：Remotion 用的是**临界阻尼闭式** x = 1 − e^{−ω0t}(x0 + (v0 + ω0x0)t)
 * 注意：ζ = 200/(2√2000) ≈ 2.236 属过阻尼，但 Remotion 的 advance 在 `zeta < 1 ? under : criticallyDamped`
 * 分支里给 ζ ≥ 1 用的是临界阻尼式（不是带 sinh 的过阻尼解析解）。实测只有照这个分支写，
 * 逐帧值与 Remotion 的 spring() 才完全相等（差值 0，见 wheel.test.ts）；用真正的过阻尼解会差 0.28 量级。
 *
 * 连续解析解（与帧率无关）还会高估「静止」所需时间：8.78s；而 Remotion 的 measureSpring 在 24fps 下
 * 只数出 64 帧（≈2.67s）——离散步长把早期进度推得快得多，且帧率越高自然帧数越多（30fps→79，60fps→158）。
 * 所以这里复刻离散推进，进度曲线才能与 Remotion 对齐。
 */
function wheelSpringAdvance(state: WheelSpringState, nowMs: number): WheelSpringState {
  const { mass: m, damping: c, stiffness: k } = WHEEL_SPRING;
  const dt = Math.min(nowMs - state.lastTimestamp, 64);
  const t = dt / 1000;
  const x0 = 1 - state.current;
  const v0 = -state.velocity;
  const zeta = c / (2 * Math.sqrt(k * m));
  const omega0 = Math.sqrt(k / m);
  if (zeta < 1) {
    const omega1 = omega0 * Math.sqrt(1 - zeta * zeta);
    const sin1 = Math.sin(omega1 * t);
    const cos1 = Math.cos(omega1 * t);
    const envelope = Math.exp(-zeta * omega0 * t);
    const frag = envelope * (sin1 * ((v0 + zeta * omega0 * x0) / omega1) + x0 * cos1);
    const position = 1 - frag;
    const velocity = zeta * omega0 * frag - envelope * (cos1 * (v0 + zeta * omega0 * x0) - omega1 * x0 * sin1);
    return { current: position, velocity, lastTimestamp: nowMs };
  }
  // ζ ≥ 1：与 Remotion 的 criticallyDamped 分支逐式一致（本参数组实际走这里）
  const envelope = Math.exp(-omega0 * t);
  const position = 1 - envelope * (x0 + (v0 + omega0 * x0) * t);
  const velocity = envelope * (v0 * (t * omega0 - 1) + t * x0 * omega0 * omega0);
  return { current: position, velocity, lastTimestamp: nowMs };
}

/** 弹簧从第 0 帧逐帧积分到第 frame 帧（整数帧、fps 固定）；等价于 Remotion `springCalculation` */
function wheelSpringAtFrame(frame: number, fps: number): number {
  const safeFps = Math.max(1, Number.isFinite(fps) && fps > 0 ? fps : 24);
  const target = Math.max(0, frame);
  const whole = Math.floor(target);
  let state: WheelSpringState = { current: 0, velocity: 0, lastTimestamp: 0 };
  for (let f = 1; f <= whole; f++) state = wheelSpringAdvance(state, (f / safeFps) * 1000);
  if (target > whole) state = wheelSpringAdvance(state, (target / safeFps) * 1000);
  return state.current;
}

/**
 * 弹簧到达静止阈值（|1 − x| < threshold）所需的帧数——与 Remotion `measureSpring` 同一算法：
 * 从第 0 帧起逐帧（1/fps 秒）推进，直到差值小于阈值；之后再观察 20 帧确认没有回到阈值之上，
 * 返回的 finishedFrame 可能比首次达标晚几帧。24fps 下该配置为 64 帧（≈2.67s），30fps 为 79 帧，60fps 为 158 帧。
 * 给定 fps 下只取决于帧率，与场景时长无关，所以按 fps 缓存一次（O(自然帧数)）。
 */
const naturalFramesCache = new Map<string, number>();
export function wheelNaturalFrames(fps: number, threshold: number = WHEEL_REST_THRESHOLD): number {
  const safeFps = Math.max(1, Number.isFinite(fps) && fps > 0 ? fps : 24);
  const safeThreshold = Number.isFinite(threshold) && threshold > 0 ? threshold : WHEEL_REST_THRESHOLD;
  const cacheKey = `${safeFps}:${safeThreshold}`;
  const cached = naturalFramesCache.get(cacheKey);
  if (cached !== undefined) return cached;
  if (safeThreshold >= 1) {
    naturalFramesCache.set(cacheKey, 0);
    return 0;
  }
  let frame = 0;
  const diffAt = (f: number) => Math.abs(1 - wheelSpringAtFrame(f, safeFps));
  while (diffAt(frame) >= safeThreshold) frame++;
  let finishedFrame = frame;
  for (let i = 0; i < 20; i++) {
    frame++;
    if (diffAt(frame) >= safeThreshold) {
      i = 0;
      finishedFrame = frame + 1;
    }
  }
  naturalFramesCache.set(cacheKey, finishedFrame);
  return finishedFrame;
}

/**
 * 24fps 下弹簧的自然静止时间（秒）= wheelNaturalFrames(24) / 24 = 64 / 24 ≈ 2.667s。
 * 注意：这是 Remotion `measureSpring` 的离散步进结果（与旧版连续解析算出的 8.78s 不同——旧值会导致
 * 进度曲线与 Remotion 不一致）；自然时长本身随 fps 变，新代码请用 wheelNaturalFrames(fps)。
 */
export const WHEEL_NATURAL_REST_SEC: number = wheelNaturalFrames(24) / 24;

/** 一次 spring 调用里「把自然帧压进 durationInFrames」后的进度（纯函数，按 fps 缓存整数帧序列） */
type ScaledNatural = { total: number; values: number[] };
const scaledNaturalCache = new Map<string, ScaledNatural>();
function scaledNatural(natural: number, fps: number, total: number): number[] {
  const key = `${natural}:${fps}:${total}`;
  const cached = scaledNaturalCache.get(key);
  if (cached) return cached.values;
  // 96 帧（durationInFrames 的上限惯例是 2^16，实际场景 < 200 帧）按整数帧预计算；超出时惰性算
  const values: number[] = [];
  for (let f = 0; f <= total; f++) {
    // Remotion: durationProcessed = frame / (durationInFrames / naturalDuration) → 自然帧坐标（可带小数）
    const naturalFrame = (f / total) * natural;
    values.push(wheelSpringAtFrame(naturalFrame, fps));
  }
  scaledNaturalCache.set(key, { total, values });
  return values;
}

/**
 * 弹簧进度 0..1：frame=0 → 0（停在目标前 1 圈），frame ≥ durationInFrames → 1（停在选中的那一项）。
 *
 * 与 Remotion 的 spring({ frame, fps, config: WHEEL_SPRING, durationInFrames, durationRestThreshold: 0.0001 })
 * 逐帧一致（误差 < 1e-9）：自然时长取 wheelNaturalFrames(fps)，再把自然帧坐标
 * `frame / (durationInFrames / naturalFrames)` 代入同一套逐帧积分。
 * 注意 durationInFrames 是「弹簧持续时间」，不是整个场景：WheelCard 传的是 round(场景帧数 × 0.75)。
 * frame > durationInFrames 时 Remotion 的 spring 直接返回 to=1，这里同样钉在 1。
 */
export function wheelSpringProgress(frame: number, fps: number, durationInFrames: number): number {
  const safeFps = Math.max(1, Number.isFinite(fps) && fps > 0 ? fps : 24);
  const total = Math.max(
    1,
    Math.round(Number.isFinite(durationInFrames) && durationInFrames > 0 ? durationInFrames : 48),
  );
  if (!(frame > 0)) return 0;
  // Remotion：delayProcessed > passedDurationInFrames 才直接返回 to=1；恰好等于 durationInFrames 时仍按
  // 自然帧坐标 naturalDuration 取一次值（= 0.9999… 的静止阈值内），所以用 `>` 而不是 `>=`
  if (frame > total) return 1;
  const natural = wheelNaturalFrames(safeFps);
  const values = scaledNatural(natural, safeFps, total);
  const whole = Math.floor(frame);
  const frac = frame - whole;
  const a = values[whole] ?? 0;
  const b = values[Math.min(total, whole + 1)] ?? 1;
  return Math.min(1, Math.max(0, a + (b - a) * frac));
}

/** 圆环旋转量：一开始多转一整圈（rotation=1），弹簧进度走到 1 时停在选中项（rotation=0） */
export function wheelRotation(frame: number, fps: number, durationInFrames: number): number {
  return 1 - wheelSpringProgress(frame, fps, durationInFrames);
}

/**
 * 第 index 个候选在某一帧的 3D 姿态：
 * - wheelIndex = index / count + rotation，决定它在圆环上的角位置；
 * - angle = wheelIndex × 2π；rotateXdeg = wheelIndex × 360（每项朝向圆心再翻正）；
 * - depth = cos(angle) × radius（translateZ），rise = sin(angle) × radius（translateY）。
 */
export function wheelItemPose(
  index: number,
  count: number,
  rotation: number,
  radius: number,
): {
  wheelIndex: number;
  angle: number;
  rotateX: number;
  z: number;
  y: number;
} {
  const n = Math.max(1, Math.floor(count));
  const wheelIndex = index / n + rotation;
  const angle = wheelIndex * Math.PI * 2;
  return {
    wheelIndex,
    angle,
    rotateX: wheelIndex * 360,
    z: Math.cos(angle) * radius,
    y: Math.sin(angle) * radius,
  };
}

/**
 * 每一项的透明度：选中项（index 0）在进度 0.88→1 时从 0.28 升到 1；其余恒为 0.28。
 * 官方用的是 interpolate(progress, [0.88, 1], [0.28, 1])。
 * 进度进入静止阈值（≥ 1 − 1e-4，即 Remotion spring 在落定帧停下的位置）时直接满值 1：
 * 落定帧就是「选中项完全点亮」的帧，不应带着弹簧阈值那点 0.0005 的残差（0.99949 → 1）。
 */
export function wheelItemOpacity(index: number, progress: number): number {
  if (index !== 0) return 0.28;
  if (progress <= 0.88) return 0.28;
  if (progress >= 1 - WHEEL_REST_THRESHOLD) return 1;
  const t = (progress - 0.88) / 0.12;
  return 0.28 + 0.72 * t;
}

/**
 * 选中项的高亮强度 0..1（0.28→1 映射到 0..1），用来给选中词叠主色 / 光晕。
 * 进度进入静止阈值（≥ 1 − 1e-4）即视为完全落定、返回 1：Remotion 的 spring 在 durationInFrames 帧停在
 * 0.99990…（不是严格的 1），高亮在落定帧就该是满亮度（映射值 0.99918 与 1 肉眼无差，但语义上「已点亮」）。
 */
export function wheelHighlight(progress: number): number {
  if (progress >= 1 - WHEEL_REST_THRESHOLD) return 1;
  return Math.max(0, Math.min(1, (progress - 0.88) / 0.12));
}

/**
 * 选中项字的颜色：高亮 0 时是偏灰的白（暗态仍读得出是候选词），高亮 1 时是主色；
 * 中间按高亮强度线性混色。手算 rgb 插值而不是用 CSS color-mix，老内核 / 各种无头浏览器都稳。
 */
export function wheelItemColor(accent: string, highlight: number): string {
  const match = /^#([0-9a-f]{6})$/i.exec(accent.trim());
  const hex = match ? match[1]! : "ff5a3c";
  const target = [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
  // 暗态：rgba(245,247,255,0.78) 叠在深底上大致是 #c5c7ce 的观感，这里直接给一个不透明的灰白
  const idle = [214, 216, 224];
  const t = Math.max(0, Math.min(1, highlight));
  const mix = target.map((c, i) => Math.round(idle[i]! + (c - idle[i]!) * t));
  return `rgb(${mix[0]}, ${mix[1]}, ${mix[2]})`;
}

/**
 * 槽轮弹簧的持续帧数：默认占场景 75%。
 * 档位按 time 缩放（calm 转得更久、lively 更快），并封顶到场景的 88%，
 * 保证 calm 档下仍有落定后的清晰停留；碗纯函数，轮播组件与单测共用。
 */
export function wheelDuration(durationInFrames: number, animationStyle?: string): number {
  const total = Math.max(1, Math.round(durationInFrames));
  const base = Math.max(1, Math.round(total * WHEEL_DURATION_RATIO));
  const profile = motionProfile(animationStyle);
  if (profile.style === "standard") return base;
  return Math.max(1, Math.min(Math.round(base * profile.time), Math.round(total * 0.88)));
}

/** 落定帧：弹簧持续时长结束时（场景时长的 75%），之后画面不变 */
export function wheelLandFrame(durationInFrames: number, animationStyle?: string): number {
  return wheelDuration(durationInFrames, animationStyle);
}

/** 候选词长度统一后，槽轮字号按最长的一项收进可用宽度 */
export function wheelFontSize(items: string[], availableWidth: number, baseSize: number): number {
  const longest = items.reduce((max, item) => Math.max(max, Array.from(item).length), 1);
  // 汉字宽≈字号，拉丁字母约 0.58：这里按汉字保守估
  const fit = availableWidth / (longest * 1.04);
  return Math.round(Math.max(baseSize * 0.42, Math.min(baseSize, fit)));
}
