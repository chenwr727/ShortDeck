/**
 * 字幕词级动效的纯函数层：把后端按 libass 规则折好的行 + 词时间锚点切成「词组」，
 * 再按帧算出每个词的样式与关键词颜色。
 *
 * 不依赖 remotion / react，服务端测试可以直接 import（与 typography-kit.ts 同一约定）。
 * 与 ASS 路径（server/src/services/subtitle.ts 的 applyAssPop / applyAssFocus / applyAssRise /
 * applyAssKaraoke / applyAssStamp）保持同一套语义：
 * - 有词时间时逐词入场，没词时间时整行一起入场；
 * - 标点空白跟随前一个词（行首标点归第一个词）；
 * - 关键词只在本句出现时才上主色；动效开启时按词时间先从暖白过渡到主色。
 * - 词时间按 cue 的 [start, end] 夹住；起点落在 cue 结束之后的词视为「开拍前已经念过」：
 *   入场类动效直接落定，卡拉 OK 从句首开始扫，绝不因锚点漂移而整句不可见。
 */

import { motionProfile, scaleDuration, soften, type MotionProfile } from "./motion-profile";

/** 与服务端 subtitle.ts 的 MARK_SKIP 一致：标点空白不参与关键词匹配 */
const SKIP = /[\s，,。.！!？?；;：:、“”‘’"'（）()《》〈〉【】…—\-·~\\]/;

export type SubtitleMark = { at: number; time: number };

/** 同一词内连续同色（普通暖白 / 关键词主色）的一段文字 */
export type SubtitleTone = {
  text: string;
  hl: boolean;
  /** 关键词开始变主色的绝对时刻（秒）；仅 hl 且 cue 带词时间时存在。晚于 cue.end 的锚点记作 cue.start - 1（已落定） */
  hlStart?: number;
};

/** 一个入场单位：有词时间时是一个词，没有时是整行 */
export type SubtitleWordGroup = {
  /**
   * 该单位开始入场的绝对时刻（秒）；没有词时间时 undefined，整行共用 0 起点。
   * 锚点晚于 cue.end 时记作 cue.start - 1（负数相对起点），样式函数据此直接按落定处理。
   */
  start?: number;
  tones: SubtitleTone[];
};

export type SubtitleMotionName = "off" | "pop" | "focus" | "rise" | "karaoke" | "stamp";

/** 与 ASS 的 \t 时长对齐（毫秒） */
export const SUBTITLE_POP_MS = 160;
export const SUBTITLE_FOCUS_MS = 280;
export const SUBTITLE_RISE_MS = 340;
export const SUBTITLE_KARAOKE_MS = 140;
export const SUBTITLE_STAMP_MS = 180;
export const SUBTITLE_STAMP_FROM_SCALE = 1.48;
export const SUBTITLE_HIGHLIGHT_MS = 140;
/** 念到得够早就直接上主色，不再从暖白过渡（与 ASS 的 relMs <= 80 一致） */
export const SUBTITLE_HIGHLIGHT_DIRECT_MS = 80;
/**
 * ASS 字号 → CSS 字号的比例（libass 72 号字墨迹宽约 54px，CSS 72px 则接近全角 72px）。
 * SubtitleLayer 的字号、rise 位移与 focus 模糊半径都按这个比例从「脚本像素」换算成 CSS 像素。
 */
export const SUBTITLE_ASS_FONT_SCALE = 0.75;
/**
 * focus 的起始高斯模糊半径，单位是 **脚本像素**（= ASS 的 `\blur6`）。
 * Remotion 侧 CSS 字号只有脚本字号的 0.75 倍，所以 CSS `blur()` 半径 = 6 × 0.75 = 4.5px，
 * 两条路径的模糊半径相对字形的大小一致（6 脚本 px / 字号 = 4.5 CSS px / CSS 字号）。
 */
export const SUBTITLE_FOCUS_BLUR_SCRIPT_PX = 6;
/** focus 的透明度在前 35% 窗口内线性升到 1：先显形，再让模糊慢慢收干 */
export const SUBTITLE_FOCUS_OPACITY_PORTION = 0.35;
/** ASS 的 `\t` 只能做幂函数缓动，把三次缓出用 N 段线性 `\t` 逼真；这与 Remotion 用同一条曲线 */
export const SUBTITLE_FOCUS_STAGES = 4;
/**
 * rise 几何（单位：脚本字号 size；两条路径共用这一个公式，见 subtitleRiseGeometry）。
 * 每行文字块高估算为 1.17 × size（与 Remotion 的 CSS 行高 1.17 × CSS 字号、即 0.8775 × size CSS px 等价），
 * 遮罩下沿再多留 0.35 × size，上沿多留 0.25 × size；outline / shadow 按脚本像素额外计入安全边。
 */
export const SUBTITLE_RISE_LINE_EM = 1.17;
export const SUBTITLE_RISE_PAD_EM = 0.35;
export const SUBTITLE_RISE_TOP_EM = 0.25;

/**
 * 字幕默认色：暖白 #f4f1ea。与 server/src/services/subtitle.ts 的 SUBTITLE_TEXT_COLOUR 同值（单测锁住）。
 * 不再用纯白：暖白在暖调/浅调素材上更耐看，也不刺眼。
 */
export const SUBTITLE_TEXT_COLOUR = "#f4f1ea";

/**
 * 分层柔影参数（与 server/src/services/subtitle.ts 的 SUBTITLE_SHADOW_LAYERS 同值，单测锁住）。
 * offset / blur 是相对样式 shadow 值的倍数（脚本 px）；weight 是该层相对阴影基础不透明度的占比。
 * Remotion 展开成多条带 blur 的 CSS text-shadow；ASS 侧用多条低层级、只画阴影的 Dialogue 叠加出同一组柔影
 * （libass 的一个事件只能整体 `\blur`，会把填充一起模糊掉）。
 */
export const SUBTITLE_SHADOW_LAYERS = [
  { offset: 0.55, blur: 0.45, weight: 0.3 },
  { offset: 1.05, blur: 1.5, weight: 0.22 },
  { offset: 1.6, blur: 3.4, weight: 0.12 },
] as const;

/**
 * 解析 ASS 的 AABBGGRR 颜色（`&H80000000` 或带尾 `&` 的 `&H80000000&`）为 CSS rgba 三元组 + 基础不透明度。
 * 解析失败时回退黑色 0.5（与旧版单层阴影一致）。
 */
export function parseAssShadowColour(colour: string): { r: number; g: number; b: number; opacity: number } {
  const match = /^&H([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})&?$/.exec(colour.trim());
  if (!match) return { r: 0, g: 0, b: 0, opacity: 0.5 };
  const aa = Number.parseInt(match[1]!, 16);
  const bb = Number.parseInt(match[2]!, 16);
  const gg = Number.parseInt(match[3]!, 16);
  const rr = Number.parseInt(match[4]!, 16);
  return { r: rr, g: gg, b: bb, opacity: 1 - aa / 255 };
}

/**
 * 把分层柔影展开成 CSS text-shadow 列表（不含 8 向外扩描边）。
 * shadowPx 为样式 shadow 值（脚本 px；ASS 的 Alignment/字号换算后就是 CSS 像素），
 * shadowColour 为 AABBGGRR；每层不透明度 = 基础不透明度 × weight。
 */
export function subtitleShadowCss(shadowPx: number, shadowColour: string): string[] {
  const shadow = Math.max(0, shadowPx);
  if (shadow <= 0) return [];
  const { r, g, b, opacity } = parseAssShadowColour(shadowColour);
  return SUBTITLE_SHADOW_LAYERS.map((layer) => {
    const offset = (layer.offset * shadow).toFixed(2);
    const blur = (layer.blur * shadow).toFixed(2);
    const alpha = Math.max(0, Math.min(1, opacity * layer.weight));
    return `${offset}px ${offset}px ${blur}px rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  });
}

/** 逐行算出关键词命中区间（忽略标点空白，允许跨行命中） */
export function highlightRangesByLine(lines: string[], patterns: string[]): { start: number; end: number }[][] {
  const charsByLine = lines.map((line) => Array.from(line));
  const positions: { line: number; col: number }[] = [];
  let normalized = "";
  charsByLine.forEach((chars, line) => {
    chars.forEach((ch, col) => {
      if (SKIP.test(ch)) return;
      normalized += ch;
      positions.push({ line, col });
    });
  });

  const ranges = charsByLine.map(() => [] as { start: number; end: number }[]);
  for (const pattern of patterns) {
    const needle = Array.from(pattern)
      .filter((ch) => !SKIP.test(ch))
      .join("");
    if (needle.length < 2) continue;
    let from = 0;
    while (from <= normalized.length - needle.length) {
      const at = normalized.indexOf(needle, from);
      if (at < 0) break;
      const first = positions[at];
      const after = positions[at + needle.length - 1];
      if (first && after) {
        for (let line = first.line; line <= after.line; line++) {
          const start = line === first.line ? first.col : 0;
          const end = line === after.line ? after.col + 1 : charsByLine[line]!.length;
          if (end > start) ranges[line]!.push({ start, end });
        }
      }
      from = at + needle.length;
    }
  }

  return ranges.map((list) => {
    list.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: { start: number; end: number }[] = [];
    for (const range of list) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
      else merged.push({ ...range });
    }
    return merged;
  });
}

/** 去标点正文字位对应的绝对秒数；与服务端 markTimeAt 同式，越过末端锚点时取最后一个锚点 */
function markTimeAt(marks: { at: number; time: number }[], at: number, fallback: number): number {
  if (at <= (marks[0]?.at ?? 0)) return (marks[0]?.time ?? fallback) || fallback;
  for (let i = 0; i < marks.length - 1; i++) {
    const left = marks[i]!;
    const right = marks[i + 1]!;
    if (at <= right.at) {
      const span = right.at - left.at;
      if (span <= 0) return left.time;
      return left.time + ((right.time - left.time) * (at - left.at)) / span;
    }
  }
  return marks[marks.length - 1]!.time;
}

/**
 * 把折好的每行切成入场词组。
 * @param lines 已折好的行（不含 \N）
 * @param marks 词时间锚点：at 是去标点正文字位，time 是绝对秒数；只在动效开启时传
 * @param highlight 与卡片联动的关键词；只在 accent 可用时传
 */
export function groupSubtitleLines(
  lines: string[],
  marks?: SubtitleMark[],
  highlight?: string[],
  bounds?: { start: number; end: number },
  stampVisibleOnly = false,
): SubtitleWordGroup[][] {
  const charsByLine = lines.map((line) => Array.from(line));
  const normIndexByLine: number[][] = charsByLine.map((chars) => chars.map(() => -1));
  const positions: { line: number; col: number }[] = [];
  charsByLine.forEach((chars, line) => {
    chars.forEach((ch, col) => {
      if (SKIP.test(ch)) return;
      normIndexByLine[line]![col] = positions.length;
      positions.push({ line, col });
    });
  });

  const timeMarks = (marks ?? [])
    .filter((mark) => Number.isFinite(mark.at) && Number.isFinite(mark.time))
    .map((mark, index) => {
      let time = mark.time;
      if (bounds) {
        // 夹到 [cue.start, cue.end]；晚于结束的锚点记作 start - 1，表示「开拍前已经念过」→ 直接落定
        if (time >= bounds.end - 1e-9) time = bounds.start - 1;
        else time = Math.min(Math.max(time, bounds.start), bounds.end);
      }
      return { at: Math.max(0, Math.floor(mark.at)), time, index };
    })
    .sort((a, b) => a.at - b.at || a.index - b.index);
  // 词起点只认落在字间的锚点；末尾收口锚点（at == 正文字数）只参与插值，不另起一词
  const starts = timeMarks.filter((mark) => mark.at < positions.length);
  const worded = starts.length > 0;

  // 每个正文字位属于第几个词（首个词起点之前的内容归第一个词，与 ASS 第一段从 0 开始一致）
  const ordinalByNorm: number[] = new Array<number>(positions.length).fill(0);
  for (let k = 1; k < starts.length; k++) {
    const from = starts[k]!.at;
    const to = k + 1 < starts.length ? starts[k + 1]!.at : positions.length;
    for (let i = from; i < to && i < positions.length; i++) ordinalByNorm[i] = k;
  }

  const rangesByLine = highlight && highlight.length > 0 ? highlightRangesByLine(lines, highlight) : null;
  const hlByLine = charsByLine.map((chars, line) => {
    const flags = new Array<boolean>(chars.length).fill(false);
    if (stampVisibleOnly) {
      // stamp 只盖关键词本字（连续的可见字）：匹配区间里夹带的逗号、空格等标点保持静态暖白字，
      // 不缩放、不透明、不跟着变色。连续可见的关键词字即使被词时间拆成多个 group/tone，也由
      // stampOnsets 共用第一枚字的起点；被标点隔开的两个关键词各自成章。
      for (const range of rangesByLine?.[line] ?? []) {
        for (let col = range.start; col < range.end && col < chars.length; col++) {
          if (!SKIP.test(chars[col]!)) flags[col] = true;
        }
      }
      return flags;
    }
    for (const range of rangesByLine?.[line] ?? []) {
      for (let col = range.start; col < range.end && col < chars.length; col++) flags[col] = true;
    }
    return flags;
  });

  const out: SubtitleWordGroup[][] = [];
  // 标点空白跟随前一个词；但折行后行首的标点不能单独成词（会孤零零早一步入场），
  // 先攒起来，交给本行第一个有字的词一起入场
  let carry = 0;
  for (let line = 0; line < charsByLine.length; line++) {
    const chars = charsByLine[line]!;
    const groups: SubtitleWordGroup[] = [];
    let group: SubtitleWordGroup | null = null;
    let currentOrdinal: number | undefined = undefined;
    let pending = "";
    for (let col = 0; col < chars.length; col++) {
      const ch = chars[col]!;
      const normIndex = normIndexByLine[line]![col]!;
      let ordinal: number | undefined;
      if (worded) {
        if (normIndex >= 0) {
          ordinal = ordinalByNorm[normIndex]!;
          carry = ordinal;
        } else {
          ordinal = carry;
        }
      }
      const hl = hlByLine[line]![col]!;
      if (worded && normIndex < 0 && !group && groups.length === 0) {
        // 行首标点 / 空白：等本行第一个词出现再一起入场
        pending += ch;
        continue;
      }
      if (!group || ordinal !== currentOrdinal) {
        group = {
          start: worded && ordinal !== undefined ? starts[Math.min(ordinal, starts.length - 1)]?.time : undefined,
          tones: [],
        };
        groups.push(group);
        currentOrdinal = ordinal;
      }
      let tone = group.tones[group.tones.length - 1];
      if (!tone || tone.hl !== hl) {
        tone = { text: "", hl };
        if (hl && worded && normIndex >= 0) tone.hlStart = markTimeAt(timeMarks, normIndex, 0);
        group.tones.push(tone);
      }
      if (pending) {
        tone.text += pending;
        pending = "";
      }
      tone.text += ch;
    }
    if (pending) {
      // 整行只有标点（极少见）：并到上一行最后一个词，跟随它入场
      const previous = out[out.length - 1];
      const lastGroup = previous?.[previous.length - 1];
      const lastTone = lastGroup?.tones[lastGroup.tones.length - 1];
      if (lastTone) lastTone.text += pending;
      else groups.push({ tones: [{ text: pending, hl: false }] });
    }
    out.push(groups);
  }
  return out;
}

function easeOutCubic(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return 1 - Math.pow(1 - t, 3);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export type SubtitleWordStyle = {
  display: "inline-block";
  opacity?: number;
  filter?: string;
  transform?: string;
  transformOrigin?: string;
  willChange?: string;
};

/**
 * focus 的解析曲线（与 ASS applyAssFocus 的「分段三次缓出 ≈ 三次缓出 + 前 35% 线性淡入」同源）：
 * - 模糊半径 = 6 脚本 px × (1 - easeOutCubic(raw))，整段 280ms 三次缓出收干（CSS 侧再乘 0.75 → 4.5px）；
 * - 透明度 = clamp01(raw / 0.35)，前 35% 线性到 1，此后恒为 1；到 35% 时模糊还剩 6 × 0.65³ ≈ 1.65 脚本 px；
 * - 缩放 = 0.94 + 0.06 × easeOutCubic(raw)。
 */
export function subtitleFocusCurve(
  raw: number,
  animationStyle?: string,
): {
  opacity: number;
  blurScriptPx: number;
  scale: number;
  progress: number;
} {
  const profile = motionProfile(animationStyle);
  const t = clamp01(raw);
  const progress = easeOutCubic(t);
  const plain = profile.amplitude === 1;
  const blurFrom = soften(SUBTITLE_FOCUS_BLUR_SCRIPT_PX, 0, profile);
  const scaleFrom = soften(0.94, 1, profile);
  return {
    opacity: clamp01(t / SUBTITLE_FOCUS_OPACITY_PORTION),
    blurScriptPx: plain ? SUBTITLE_FOCUS_BLUR_SCRIPT_PX * (1 - progress) : blurFrom * (1 - progress),
    scale: plain ? 0.94 + 0.06 * progress : scaleFrom + (1 - scaleFrom) * progress,
    progress,
  };
}

/**
 * 单个词在给定帧的样式（frame 是相对 cue 起点的帧号）。
 * pop：略小 → 原尺寸，三次缓出放大淡入（不做过冲）；
 * focus：半透明 + 略小 + 高斯模糊 → 清晰落定，先显形再收清模糊（曲线见 subtitleFocusCurve），
 *        落定后撤掉 filter / transform / willChange；
 * relStartSec < 0（锚点晚于 cue.end 被夹回落定，见 groupSubtitleLines 的 bounds）直接按落定处理。
 * 其它 motion 返回 null，调用方按静态文本渲染。
 */
export function subtitleWordStyle(
  motion: string,
  frame: number,
  relStartSec: number,
  fps: number,
  animationStyle?: string,
): SubtitleWordStyle | null {
  if (motion !== "pop" && motion !== "focus") return null;
  const profile = motionProfile(animationStyle);
  const safeFps = Math.max(1, fps);
  // 负数代表「开拍前已经念过」（锚点被夹回落定），不能当成 0 从头演一遍
  if (Number.isFinite(relStartSec) && relStartSec < 0) return { display: "inline-block" };
  const start = Number.isFinite(relStartSec) ? Math.max(0, relStartSec) : 0;
  const startFrame = Math.round(start * safeFps);
  const durationMs = motion === "pop" ? SUBTITLE_POP_MS : SUBTITLE_FOCUS_MS;
  const durationFrames = scaleDuration(Math.round((durationMs / 1000) * safeFps), profile);
  const raw = clamp01((frame - startFrame) / durationFrames);
  const progress = easeOutCubic(raw);
  if (progress >= 1) return { display: "inline-block" };

  if (motion === "pop") {
    const from = soften(0.88, 1, profile);
    const scale = profile.amplitude === 1 ? 0.88 + 0.12 * progress : from + (1 - from) * progress;
    return {
      display: "inline-block",
      opacity: progress,
      transform: `scale(${scale.toFixed(4)})`,
      transformOrigin: "center bottom",
      willChange: "opacity, transform",
    };
  }

  // 对焦感：先在前 35% 显形，模糊半径全程三次缓出收干，落定与透明度到位不同步
  const curve = subtitleFocusCurve(raw, animationStyle);
  const radius = curve.blurScriptPx * SUBTITLE_ASS_FONT_SCALE;
  return {
    display: "inline-block",
    // 先显形、再收清模糊（与题字 blurFocus 的节奏一致）
    opacity: curve.opacity,
    filter: radius > 0.05 ? `blur(${radius.toFixed(2)}px)` : undefined,
    transform: `scale(${curve.scale.toFixed(4)})`,
    transformOrigin: "center bottom",
    willChange: "opacity, filter, transform",
  };
}

/** rise 的几何参数（单位：脚本像素）：startY 是首帧基线，yEnd 是落定基线，clipTop/clipBottom 是遮罩窗口 */
export type SubtitleRiseGeometry = {
  lines: number;
  size: number;
  /** 整个上升位移（脚本 px）= 文字块高 + 遮罩下沿额外余量 + 顶部墨迹外扩；首帧连描边都在遮罩下方 */
  drop: number;
  /** 遮罩上沿相对落定基线的偏移（正数，脚本 px）= 文字块高 + 0.25 × size + 描边 */
  clipTopOffset: number;
  /** 遮罩下沿相对落定基线的偏移（正数，脚本 px）= 0.35 × size + outline + shadow + 0.02 × size */
  clipBottomOffset: number;
};

/**
 * rise 几何的唯一公式：ASS 的 \move/\clip 与 Remotion 的 line wrapper / 外层 translateY 都用它。
 * 坐标以「最终对齐锚点处的文字块基线」为 0，向下的偏移为正。
 * - yEnd = Alignment 2 的底边居中锚点（height - marginV），即文字块底边；
 * - 文字块高 = LINE_EM × lines × size；首帧位移 drop = 块高 + clipBottomOffset + outline + 0.02 × size；
 * - 首帧文字块最高点的墨迹（含描边）在 yEnd + drop − 块高 − outline，仍比遮罩下沿 yEnd + clipBottomOffset 更靠下；
 * - 遮罩上沿 = yEnd - clipTopOffset（= 落定文字块最高点再往上 TOP_EM × size，落定后不出血）。
 * 描边/阴影按 CSS/脚本像素计（两条路径的 text-shadow 用同一组 outline/shadow 数值）。
 */
export function subtitleRiseGeometry(
  lines: number,
  size: number,
  outlineScriptPx = 0,
  shadowScriptPx = 0,
  animationStyle?: string,
): SubtitleRiseGeometry {
  const n = Math.max(1, Math.floor(lines));
  const s = Math.max(1, size);
  // 行盒总高：Remotion 的 CSS line-height 与 ASS 的估算步进数值相同（都是 1.17 × 脚本字号），
  // 所以坐标统一用脚本 px；Remotion 侧再乘 0.75 换成 CSS px，与字号换算同一比例。
  const block = SUBTITLE_RISE_LINE_EM * n * s;
  // 描边最大外扩 = outline，阴影外扩 = max(outline, shadow)（右下投影），再留 0.02em 的取整余量
  const outline = Math.max(0, outlineScriptPx);
  const shadow = Math.max(0, shadowScriptPx);
  const clipTopOffset = block + SUBTITLE_RISE_TOP_EM * s + outline;
  const clipBottomOffset = SUBTITLE_RISE_PAD_EM * s + outline + shadow + 0.02 * s;
  // 首帧：整块顶边（含描边）必须在遮罩下沿之下。落定块顶 = yEnd − block − 0.25em − outline（相对锚点）；
  // 首帧块顶 = yEnd + drop − block − outline > yEnd + clipBottomOffset。
  // rise 只缩时长、不缩位移量：drop 必须保证首帧整块文字仍在遮罩外，缩了幅度就会在首帧漏出半截字
  void animationStyle;
  const drop = block + clipBottomOffset + outline + 0.02 * s;
  return { lines: n, size: s, drop, clipTopOffset, clipBottomOffset };
}

/**
 * Remotion rise 的容器样式（纯函数，方便单测）：
 * - 只有一层 translateY，且它在遮罩内部的整块文字上；遮罩容器本身永远不 translate（否则遮罩跟着走，等于没裁）；
 * - 单个 `overflow: hidden` 遮罩把整块（多行一起）裁成一个窗口；上下各自外扩 padTop/padBottom，并用等量负 margin
 *   抵消占位，pad 已包含描边/阴影/取整余量，落定后不会裁到墨迹；
 * - 落定后 inner 不返回 transform，整个动效不残留样式。
 * @param shiftCssPx 当前帧要下移的 CSS 像素（= drop × 0.75 × (1 - progress)）
 * @param _lineHeightCssPx 每行实际行高（CSS px，仅用于调用方自检；窗口高度由内容撑开）
 * @param padTopCssPx 遮罩上沿在文字块上方的余量（= (0.25 × size + outline) × 0.75）
 * @param padBottomCssPx 遮罩下沿在文字块下方的余量（= clipBottomOffset × 0.75）
 */
export function subtitleRiseLayout(
  lineCount: number,
  shiftCssPx: number,
  _lineHeightCssPx: number,
  padTopCssPx: number,
  padBottomCssPx: number,
): {
  settled: boolean;
  mask: { overflow: "hidden"; paddingTop: string; paddingBottom: string; marginTop: string; marginBottom: string };
  inner: { transform?: string };
  lines: number;
} {
  void lineCount;
  const settled = Math.abs(shiftCssPx) < 1e-6;
  const shift = `translateY(${shiftCssPx.toFixed(3)}px)`;
  const top = Math.max(0, padTopCssPx);
  const bottom = Math.max(0, padBottomCssPx);
  return {
    settled,
    mask: {
      overflow: "hidden",
      paddingTop: `${top.toFixed(3)}px`,
      paddingBottom: `${bottom.toFixed(3)}px`,
      marginTop: `-${top.toFixed(3)}px`,
      marginBottom: `-${bottom.toFixed(3)}px`,
    },
    inner: settled ? {} : { transform: shift },
    lines: Math.max(1, Math.floor(lineCount)),
  };
}

function parseHex(colour: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(colour.trim());
  if (!match) return null;
  const value = Number.parseInt(match[1]!, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** 两个 #rrggbb 颜色按 t（0..1）线性混合；任一非法时退回到 to */
export function mixHex(from: string, to: string, t: number): string {
  const a = parseHex(from);
  const b = parseHex(to);
  if (!a || !b) return to;
  const k = clamp01(t);
  const channel = (index: number) => Math.round(a[index]! + (b[index]! - a[index]!) * k);
  const hex = [channel(0), channel(1), channel(2)].map((value) => value.toString(16).padStart(2, "0")).join("");
  return `#${hex}`;
}

/**
 * 关键词在给定帧的颜色：没有词时间 / 念到得够早 → 直接主色；
 * 否则从暖白出发，在开始念到后的 140ms 内过渡到主色（对应 ASS 的 \t(relMs,relMs+140,\1c主色)）。
 * @param frameRelMs 相对 cue 起点的毫秒数
 * @param hlStartRelMs 关键词开始念到的相对毫秒数；undefined 表示没有词时间
 */
export function highlightedSubtitleColour(accent: string, frameRelMs: number, hlStartRelMs?: number): string {
  if (hlStartRelMs === undefined || !Number.isFinite(hlStartRelMs) || hlStartRelMs <= SUBTITLE_HIGHLIGHT_DIRECT_MS) {
    return accent;
  }
  const t = clamp01((frameRelMs - hlStartRelMs) / SUBTITLE_HIGHLIGHT_MS);
  if (t >= 1) return accent;
  return mixHex(SUBTITLE_TEXT_COLOUR, accent, t);
}

/** rise：整条字幕的遮罩上升进度 0..1（340ms 三次缓出，落定后恒为 1）；frame 是相对 cue 起点的帧号 */
export function subtitleRiseProgress(frame: number, fps: number, animationStyle?: string): number {
  const safeFps = Math.max(1, fps);
  const frames = scaleDuration(Math.round((SUBTITLE_RISE_MS / 1000) * safeFps), motionProfile(animationStyle));
  return easeOutCubic(clamp01(frame / frames));
}

/** 一条字幕里每个词组的卡拉 OK 扫描区间（秒，绝对时间，与 style 用同一时钟） */
export type KaraokeSpan = { from: number; to: number };

/**
 * 给 groupSubtitleLines 的输出配上每个词组的扫描区间：
 * - 有词时间：一个词从它被念到的时刻扫到下一个词开始的时刻（跨行也连续），最后一个词扫到 cue 结束；
 * - 没有词时间：每行是一个整句，按各行正文字数把 cue 时长依次分给各行（先扫完上一行再扫下一行），
 *   与 ASS 路径整段布局文字一遍扫完的顺序一致。
 * 返回与 groups 同形状的二维数组；from 永远不大于 to。
 */
export function karaokeTimeline(groups: SubtitleWordGroup[][], cueStart: number, cueEnd: number): KaraokeSpan[][] {
  const start = cueStart;
  const end = Math.max(cueStart, cueEnd);
  const worded = groups.some((line) => line.some((group) => group.start !== undefined));
  if (!worded) {
    const weights = groups.map((line) =>
      Math.max(
        1,
        Array.from(line.map((group) => group.tones.map((tone) => tone.text).join("")).join("")).filter(
          (ch) => !SKIP.test(ch),
        ).length,
      ),
    );
    const total = weights.reduce((sum, value) => sum + value, 0) || 1;
    let cursor = start;
    return groups.map((line, lineIndex) => {
      const to = lineIndex === groups.length - 1 ? end : cursor + ((end - start) * (weights[lineIndex] ?? 1)) / total;
      const from = cursor;
      cursor = to;
      return line.map(() => ({ from, to }));
    });
  }
  const flat: { line: number; index: number; start: number }[] = [];
  groups.forEach((line, lineIndex) => {
    line.forEach((group, groupIndex) => {
      if (group.start === undefined) return;
      flat.push({ line: lineIndex, index: groupIndex, start: Math.max(start, Math.min(end, group.start)) });
    });
  });
  flat.sort((a, b) => a.start - b.start || a.line - b.line || a.index - b.index);
  return groups.map((line, lineIndex) =>
    line.map((group, groupIndex) => {
      // 锚点晚于 cue.end：开拍前就念过了，整词从第 0 帧起已是主色（不能重新扫一遍）
      if (group.start !== undefined && group.start < start) return { from: start - 1, to: start - 1 };
      const position = flat.findIndex((entry) => entry.line === lineIndex && entry.index === groupIndex);
      const from = position < 0 ? start : flat[position]!.start;
      const next = position < 0 ? undefined : flat[position + 1];
      const to = Math.max(from, next ? Math.max(from, next.start) : end);
      // 没有词时间的行（理论上少见）：整行跟 cue 同步
      return group.start === undefined ? { from: start, to: end } : { from, to };
    }),
  );
}

/** karaoke：某个词在给定帧的填充进度 0..1（线性扫描，与 ASS 的 \kf 一致） */
export function karaokeFill(frame: number, fps: number, fromSec: number, toSec: number): number {
  const safeFps = Math.max(1, fps);
  const frameSec = frame / safeFps;
  const from = Number.isFinite(fromSec) ? fromSec : 0;
  const to = Number.isFinite(toSec) ? toSec : from;
  if (to <= from) return frameSec >= to ? 1 : 0;
  return clamp01((frameSec - from) / (to - from));
}

export type SubtitleStampStyle = {
  display: "inline-block";
  opacity?: number;
  transform?: string;
  transformOrigin?: string;
  willChange?: string;
};

/**
 * stamp：关键词盖章。念到之前不可见（已放大到 1.48 倍），念到后在 180ms 内从放大 + 透明压回原尺寸、
 * 三次缓出显形（不回弹）；落定后只返回 display，撤掉 opacity / transform / willChange。
 * @param frame 相对 cue 起点的帧号
 * @param relStartSec 关键词开始被念到的时刻（相对 cue 起点，秒）；undefined 或 <= 40ms 直接落定
 */
export function subtitleStampStyle(
  frame: number,
  relStartSec: number | undefined,
  fps: number,
  animationStyle?: string,
): SubtitleStampStyle {
  if (relStartSec === undefined || !Number.isFinite(relStartSec) || relStartSec * 1000 <= 40) {
    return { display: "inline-block" };
  }
  // 负数 = 锚点晚于 cue.end 被夹回落定，直接以终态出现
  if (relStartSec < 0) return { display: "inline-block" };
  const profile: MotionProfile = motionProfile(animationStyle);
  const safeFps = Math.max(1, fps);
  const startFrame = Math.round(Math.max(0, relStartSec) * safeFps);
  const durationFrames = scaleDuration(Math.round((SUBTITLE_STAMP_MS / 1000) * safeFps), profile);
  const raw = clamp01((frame - startFrame) / durationFrames);
  const progress = easeOutCubic(raw);
  if (progress >= 1) return { display: "inline-block" };
  const from = soften(SUBTITLE_STAMP_FROM_SCALE, 1, profile);
  const scale =
    profile.amplitude === 1
      ? SUBTITLE_STAMP_FROM_SCALE + (1 - SUBTITLE_STAMP_FROM_SCALE) * progress
      : from + (1 - from) * progress;
  return {
    display: "inline-block",
    opacity: raw <= 0 ? 0 : progress,
    transform: `scale(${scale.toFixed(4)})`,
    transformOrigin: "center bottom",
    willChange: "opacity, transform",
  };
}
