import { motionProfile, scaleDuration, scaleStagger } from "./motion-profile";

/*
 * 题字动效的纯函数：切词、错峰时间表、单词实时样式，以及把整段文字切成带入场槽位的小块。
 * 不依赖 remotion / react，服务端单测可以直接 import 验证节奏与文本完整性；
 * 视图组件在 typography.tsx。
 *
 * 参考 Remotion Bits 的 AnimatedText（逐词错峰、blur / 位移 / 透明度组合）与官方 Elements
 * 的 Text Marker，但不引第三方依赖，也不依赖空格分词：中文用 Intl.Segmenter 切词
 * （不可用时回退到「连续拉丁字母 / 数字成词 + 单字 CJK + 完整 emoji 序列」），
 * 标点与空白粘在相邻实词上，任意文案渲染出来都与原文逐字一致。
 */

export type TextToken = {
  /** 文本片段（含紧随其后的空白或标点） */
  text: string;
  /** 是否需要单独入场的实词；纯标点、空白为 false（并入相邻词） */
  word: boolean;
};

type SegmenterLike = {
  segment(text: string): Iterable<{ segment: string; isWordLike?: boolean }>;
};
type SegmenterCtor = new (locale: string, options: { granularity: "word" }) => SegmenterLike;

let cachedSegmenter: SegmenterLike | null | undefined;

function wordSegmenter(): SegmenterLike | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  const Ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
  cachedSegmenter = Ctor ? new Ctor("zh-Hans", { granularity: "word" }) : null;
  return cachedSegmenter;
}

const ZWJ = "\u200d";
const VARIATION_SELECTOR = /[\ufe00-\ufe0f]/u;
const SKIN_TONE = /[\u{1f3fb}-\u{1f3ff}]/u;
const REGIONAL_INDICATOR = /[\u{1f1e6}-\u{1f1ff}]/u;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const LATIN_OR_DIGIT = /[\p{Script=Latin}\p{N}]/u;

/**
 * 没有 Intl.Segmenter 时的确定性回退切词（纯函数，单测直接覆盖）：
 * - 连续的拉丁字母 / 数字（含词内 ' 与 -）合成一个词，不在单词中间起动画；
 * - ZWJ 连接的 emoji（👨‍👩‍👧‍👦）、带变体选择符 / 肤色 / keycap 的 emoji、区域指示符旗帜都保持完整；
 * - CJK 等其他文字逐字成词，空白 / 标点 word=false（随后并入相邻实词）。
 * 只决定节奏，所有 code point 原样保留，拼回去与原文逐字一致。
 */
export function splitTitleTokensFallback(text: string): TextToken[] {
  const raw: TextToken[] = [];
  const points = Array.from(text);
  const push = (value: string, word: boolean) => raw.push({ text: value, word });
  let i = 0;
  while (i < points.length) {
    const cp = points[i]!;
    if (ZWJ === cp) {
      // 孤立的 ZWJ：不单独起动画，也不会被当成词
      push(cp, false);
      i += 1;
      continue;
    }
    // 区域指示符成对组成旗帜
    if (REGIONAL_INDICATOR.test(cp)) {
      let end = i + 1;
      if (end < points.length && REGIONAL_INDICATOR.test(points[end]!)) end += 1;
      push(points.slice(i, end).join(""), true);
      i = end;
      continue;
    }
    // emoji（含 ZWJ 序列、变体选择符、肤色、keycap）
    if (PICTOGRAPH.test(cp) || (cp.codePointAt(0) ?? 0) >= 0x1f000) {
      let end = i + 1;
      const takeModifiers = () => {
        while (end < points.length && (VARIATION_SELECTOR.test(points[end]!) || SKIN_TONE.test(points[end]!))) end += 1;
      };
      takeModifiers();
      while (end + 1 < points.length && points[end] === ZWJ) {
        end += 2;
        takeModifiers();
      }
      // 数字 keycap：1️⃣ / #️⃣，含 U+20E3
      if (end < points.length && points[end] === "\u20e3") end += 1;
      push(points.slice(i, end).join(""), true);
      i = end;
      continue;
    }
    if (LATIN_OR_DIGIT.test(cp)) {
      let end = i + 1;
      while (end < points.length) {
        const next = points[end]!;
        if (LATIN_OR_DIGIT.test(next)) {
          end += 1;
          continue;
        }
        // 词内的 ' 与 -（don't / state-of-the-art）：后面必须还是拉丁字母或数字
        if ((next === "'" || next === "-" || next === "’") && LATIN_OR_DIGIT.test(points[end + 1] ?? "")) {
          end += 2;
          continue;
        }
        break;
      }
      push(points.slice(i, end).join(""), true);
      i = end;
      continue;
    }
    // 组合记号 / 变体选择符跟着前一个 token，不单独成词
    if (VARIATION_SELECTOR.test(cp) || /[\p{M}]/u.test(cp)) {
      const prev = raw.at(-1);
      if (prev) prev.text += cp;
      else push(cp, false);
      i += 1;
      continue;
    }
    const word = /[\p{L}\p{N}]/u.test(cp);
    push(cp, word);
    i += 1;
  }
  return mergeRawTokens(raw);
}

/** 标点 / 空白并入相邻实词，句首标点并进第一个实词；返回最终词元 */
function mergeRawTokens(raw: TextToken[]): TextToken[] {
  const tokens: TextToken[] = [];
  for (const part of raw) {
    const prev = tokens.at(-1);
    if (!part.word) {
      if (prev) prev.text += part.text;
      else tokens.push({ text: part.text, word: false });
    } else {
      tokens.push({ ...part });
    }
  }
  if (tokens.length > 1 && !tokens[0]!.word && tokens[1]!.word) {
    tokens[1]!.text = tokens[0]!.text + tokens[1]!.text;
    tokens.shift();
  }
  return tokens;
}

/**
 * 把一句话切成带入场时机的词元。切词只影响动画节奏，不改变任何字符：
 * - 空白、标点不单独起动画，粘在前一个实词后面；句首的并入第一个实词；
 * - 相邻的虚词 / 否定字（「不是」「还在」）按词整体入场，不会拆成前后两截。
 */
export function splitTitleTokens(text: string): TextToken[] {
  if (!text) return [];
  const segmenter = wordSegmenter();
  const raw: TextToken[] = [];
  if (segmenter) {
    for (const part of segmenter.segment(text)) {
      if (!part.segment) continue;
      raw.push({ text: part.segment, word: part.isWordLike === true });
    }
  } else {
    return splitTitleTokensFallback(text);
  }
  return mergeRawTokens(raw);
}

export type BlurFocusOptions = {
  /** 词与词之间错开的帧数（默认 fps × 0.0625，24fps 约 2 帧 ≈ 83ms） */
  staggerFrames?: number;
  /** 单个词从模糊到清晰的时长（帧），默认 fps × 0.6（24fps 约 14 帧 ≈ 0.58s） */
  durationFrames?: number;
  /** 初始上浮距离（px） */
  rise?: number;
  /** 初始模糊半径（px） */
  blur?: number;
};

export type TitleWordSchedule = { delay: number; duration: number };

/** 题字入场窗口占场景时长的上限：留给清晰可读的时间至少六成 */
export const TITLE_ENTRY_WINDOW_RATIO = 0.42;

/** 单个词入场时长（帧）的下限：再短的场景也尽量留够 6 帧让字从模糊到清晰 */
export const TITLE_MIN_ENTRY_FRAMES = 6;

/**
 * 整句的错峰时间表：每个实词的入场起点与单字时长。
 * 全部词的入场在场景前 42% 内收完；词多 / 场景短时自动压缩错峰与单字时长，
 * 保证画面还在时已经清晰可读，不会切走时还糊着。
 * 例外：极短场景里 42% 的窗口不足 6 帧时，窗口会略微放宽到 startFrame + 6 帧（但不超过场景总时长），
 * 保证单字时长在可行时始终 ≥ 6 帧；场景本身不够 6 帧时按实际可用帧数压缩。
 */
export function titleSchedule(
  wordCount: number,
  fps: number,
  options: BlurFocusOptions & { startFrame?: number; durationInFrames: number; animationStyle?: string },
): TitleWordSchedule[] {
  const count = Math.max(0, Math.floor(wordCount));
  if (count === 0) return [];
  const totalFrames = Math.max(1, Math.floor(options.durationInFrames));
  const ratioWindow = Math.max(1, Math.floor(totalFrames * TITLE_ENTRY_WINDOW_RATIO));
  const start = Math.min(Math.max(0, Math.round(options.startFrame ?? 0)), Math.max(0, ratioWindow - 1));
  // 短场景让窗口略微超过 42%，但不能超过场景总时长
  const windowFrames = Math.min(totalFrames, Math.max(ratioWindow, start + TITLE_MIN_ENTRY_FRAMES));
  const available = Math.max(1, windowFrames - start);
  const safeFps = Math.max(1, fps);
  const profile = motionProfile(options.animationStyle);
  const baseStagger = options.staggerFrames ?? Math.max(1, Math.round(safeFps * 0.0625));
  const baseDuration = options.durationFrames ?? Math.max(6, Math.round(safeFps * 0.6));
  // 标准档沿用旧数值；其它档按 stagger / time 缩放错峰与单字入场时长
  const staggerWanted =
    profile.style === "standard" ? Math.max(0, Math.round(baseStagger)) : scaleStagger(baseStagger, profile);
  const durationWanted =
    profile.style === "standard" ? Math.max(1, Math.round(baseDuration)) : scaleDuration(baseDuration, profile, 1);

  let duration = Math.max(1, Math.min(durationWanted, available));
  let stagger = count > 1 ? staggerWanted : 0;
  if (count > 1 && duration + (count - 1) * stagger > available) {
    let room = Math.max(0, available - duration);
    stagger = Math.min(stagger, Math.floor(room / (count - 1)));
    // 错峰压到 0 仍放不下：把单字时长也压小，再把腾出的时间还给错峰
    if (stagger === 0 && duration > TITLE_MIN_ENTRY_FRAMES) {
      duration = Math.max(TITLE_MIN_ENTRY_FRAMES, Math.floor(available / count));
      room = Math.max(0, available - duration);
      stagger = Math.min(staggerWanted, Math.floor(room / (count - 1)));
    }
  }
  const out: TitleWordSchedule[] = [];
  for (let i = 0; i < count; i++) out.push({ delay: start + i * stagger, duration });
  return out;
}

/** 最后一个词落定的帧（即全部题字清晰可读的时刻）；空表返回 0 */
export function titleEntryEnd(schedule: TitleWordSchedule[]): number {
  let end = 0;
  for (const item of schedule) end = Math.max(end, item.delay + item.duration);
  return end;
}

/** 三次缓出 0..1；手写一遍避免纯函数依赖 remotion 运行时 */
function easeOutCubic(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return 1 - Math.pow(1 - t, 3);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export type WordMotionStyle = {
  display: "inline-block";
  opacity: number;
  filter?: string;
  transform?: string;
  willChange?: string;
};

/**
 * 单个词在给定帧的样式：三次缓出、无回弹。
 * opacity 在进度 0.34 时就到 1（先显形、再收清模糊）；落定后 filter / transform / willChange 全部撤掉，
 * 静态可读且不占合成层。
 */
export function blurFocusStyle(
  frame: number,
  schedule: TitleWordSchedule,
  rise: number,
  blur: number,
  animationStyle?: string,
): WordMotionStyle {
  const duration = Math.max(1, schedule.duration);
  const progress = easeOutCubic((frame - schedule.delay) / duration);
  const settled = progress >= 1;
  const opacity = clamp01(progress / 0.34);
  const profile = motionProfile(animationStyle);
  // 幅度按档位缩放：calm 初始模糊 / 上浮更小，lively 更大；standard 下与旧值逐位一致
  const fromBlur = profile.amplitude === 1 ? Math.max(0, blur) : Math.max(0, blur) * profile.amplitude;
  const fromRise = profile.amplitude === 1 ? rise : rise * profile.amplitude;
  const scale =
    profile.amplitude === 1 ? 0.985 + 0.015 * progress : 1 - (1 - 0.985) * profile.amplitude * (1 - progress);
  const radius = (1 - progress) * fromBlur;
  return {
    display: "inline-block",
    opacity,
    filter: !settled && radius > 0.05 ? `blur(${radius.toFixed(2)}px)` : undefined,
    transform: settled
      ? undefined
      : `translateY(${(-fromRise * (1 - progress)).toFixed(2)}px) scale(${scale.toFixed(4)})`,
    willChange: settled ? undefined : "opacity, filter, transform",
  };
}

/** 手绘强调线的落笔进度：在 [startFrame, startFrame + durationFrames] 内 0→1，同样三次缓出 */
export function sketchProgress(frame: number, startFrame: number, durationFrames: number): number {
  return easeOutCubic((frame - startFrame) / Math.max(1, durationFrames));
}

export type TitleGlyph = {
  /** 与相邻块同槽位 / 同强调状态的字符合并后的文本 */
  text: string;
  /** 入场错峰槽位（第几个实词） */
  slot: number;
  /** 是否落在主色强调文案范围内 */
  accent: boolean;
};

/**
 * 把折好行的标题切成逐行的入场小块：每个实词获得一个槽位，紧随其后的标点 / 空白沿用该槽位；
 * 强调词用字符区间判定，可以跨词、跨标点，但不会把同一个词拆成两段动画。
 * 所有块按顺序拼回去必须与 lines.join("") 完全一致（单测保证），标点、空格、中英文都不丢。
 */
export function buildTitleLines(lines: string[], accent = ""): TitleGlyph[][] {
  const full = lines.join("");
  const chars = Array.from(full);
  const slotOf = new Array<number>(chars.length).fill(0);
  const accentOf = new Array<boolean>(chars.length).fill(false);

  let cursor = 0;
  let wordIndex = -1;
  for (const token of splitTitleTokens(full)) {
    const len = Array.from(token.text).length;
    if (token.word) wordIndex += 1;
    const slot = Math.max(0, wordIndex);
    for (let i = 0; i < len && cursor + i < chars.length; i++) slotOf[cursor + i] = slot;
    cursor += len;
  }

  if (accent) {
    const at = full.indexOf(accent);
    if (at >= 0) {
      const start = Array.from(full.slice(0, at)).length;
      const end = start + Array.from(accent).length;
      for (let i = start; i < end && i < chars.length; i++) accentOf[i] = true;
    }
  }

  let lineStart = 0;
  return lines.map((line) => {
    const len = Array.from(line).length;
    const glyphs: TitleGlyph[] = [];
    for (let i = 0; i < len;) {
      const abs = lineStart + i;
      let j = i + 1;
      while (j < len && slotOf[lineStart + j] === slotOf[abs] && accentOf[lineStart + j] === accentOf[abs]) {
        j += 1;
      }
      glyphs.push({
        text: chars.slice(abs, lineStart + j).join(""),
        slot: slotOf[abs] ?? 0,
        accent: accentOf[abs] ?? false,
      });
      i = j;
    }
    lineStart += len;
    return glyphs;
  });
}
