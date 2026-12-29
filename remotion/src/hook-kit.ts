/*
 * 片头「钩子第二拍」的纯函数：从副标题里挑出最抓眼的一段（数字 / 对立小句），
 * 以及那一拍的时间表。不依赖 remotion / react，服务端单测可直接 import。
 *
 * 设计约束（首帧封面规则）：第 0 帧画面必须与旧版完全一致 —— 标题、副标题、强调线都在；
 * 钩子强调是第 0 帧之后才发生的「第二拍」：副标题里的钩子短语从白色过渡到主色，
 * 同时下方的主色下划线从左向右划出，把观众视线钉在冲突 / 数字上。
 * 参考 Remocn 的 hook-punch / crash-zoom「先静止抛出钩子，再给一击」的两拍节奏，
 * 但保持封面可静态截取、不回弹、不遮挡主标题。
 */

import { motionProfile } from "./motion-profile";

export type HookKind = "number" | "clause";

export type HookRange = {
  /** 在 Array.from(text) 的字符下标（含） */
  start: number;
  /** 结束下标（不含） */
  end: number;
  /** 原文片段，与 text 逐字一致 */
  text: string;
  kind: HookKind;
};

/** 小句分隔符；ASCII 句点单独处理（夹在数字之间是小数点，不能断） */
const PUNCT = /[，,。！!？?；;：:、\n\r\t]/;
const ARABIC = /[0-9０-９]/;
const CN_NUMERAL = /[零〇一二两三四五六七八九十百千万亿]/;
const NUM_LINK = /[.．]/;
const WORDLIKE = /[\u3400-\u9fffA-Za-z]/;
const CN_MAGNITUDE = /[十百千万亿]/;

/** 紧跟数字的单位，长单位在前 */
const UNITS_LONG = ["个月", "小时", "分钟", "公里"];
const UNITS_SINGLE = /[%％亿万千百倍元块年天个家台人次只条步层位岁斤吨度分秒米]/;
/** 数词 / 量词之后出现这些字，说明紧跟的是副词、否定词或助词，不是被计数的名词 */
const STOP_AFTER_NUM = /[都也还又才已却就的得地吗呢吧啊呀哦嘛了着过不没别很太真最更在会能要想是这那每各某]/;
/** 成对引号：开 → 闭 */
const QUOTE_PAIRS: Record<string, string> = {
  "“": "”",
  "‘": "’",
  "「": "」",
  "『": "』",
  "（": "）",
  "(": ")",
  "《": "》",
};
const QUOTE_CLOSERS = new Set(Object.values(QUOTE_PAIRS));

/**
 * 从 chars[i] 开始读一个「数字 + 单位（+ 可选量词 / 数量级）」；读不到时返回 null。
 * - 阿拉伯数字：整数 / 小数 → 可选数量级（万/亿/千/百/十）→ 可选量词（个/家/台…），无单位裸数字也算；
 * - 中文数词：连续数词 + 数量级（万/亿/千/百/十作为数字的一部分，如「一个亿」「三千万」）→ 单位；
 *   以数量级结尾（十万 / 一个亿 / 三千万）本身即数量；以量词 / 单位结尾的，要看后面是否接着像名词的实词。
 */
function readNumberToken(chars: string[], from: number): { end: number; kind: HookKind; cn: boolean } | null {
  const ch = chars[from] ?? "";
  const arabic = ARABIC.test(ch);
  if (!arabic && !CN_NUMERAL.test(ch)) return null;

  let i = from;
  const runStart = i;
  let endsWithMagnitude = false;
  let hasUnit = false;
  if (arabic) {
    while (i < chars.length && ARABIC.test(chars[i] ?? "")) i++;
    while (i < chars.length && NUM_LINK.test(chars[i] ?? "") && ARABIC.test(chars[i + 1] ?? "")) {
      i += 2;
      while (i < chars.length && ARABIC.test(chars[i] ?? "")) i++;
    }
    const restLong = chars.slice(i, i + 2).join("");
    const long = UNITS_LONG.find((unit) => unit === restLong);
    if (long) {
      return { end: i + 2, kind: "number", cn: false };
    }
    if (CN_MAGNITUDE.test(chars[i] ?? "")) {
      // 数量级（3万 / 1.2亿）：后面还可跟一个量词（3万个）
      i += 1;
      if (/[个家台件只条张位名]/.test(chars[i] ?? "")) i += 1;
      return { end: i, kind: "number", cn: false };
    }
    if (UNITS_SINGLE.test(chars[i] ?? "")) i += 1;
    return { end: i, kind: "number", cn: false };
  } else {
    // 中文数词：数字与数量级交错，最多 6 字（一亿两千万 / 三千万 / 二十万）
    let count = 0;
    while (i < chars.length && count < 4 && CN_NUMERAL.test(chars[i] ?? "")) {
      // 数词串不能以数量级开头（「千万不要」「百万富翁」不是数量）；「十万」「十二」这类以「十」开头的除外
      if (count === 0 && CN_MAGNITUDE.test(chars[i] ?? "") && chars[i] !== "十") return null;
      if (CN_MAGNITUDE.test(chars[i] ?? "")) endsWithMagnitude = true;
      else endsWithMagnitude = false;
      i++;
      count++;
    }
    if (i === runStart) return null;
    // 「十」开头的串：必须是 十 + 数字 / 数量级（十二 / 十万），单独的「十」交给单位规则
    if (chars[runStart] === "十" && count === 1) endsWithMagnitude = false;
  }

  const restLong = chars.slice(i, i + 2).join("");
  const long = UNITS_LONG.find((unit) => unit === restLong);
  let unitEnd = i;
  if (long) unitEnd = i + 2;
  else if (UNITS_SINGLE.test(chars[i] ?? "")) unitEnd = i + 1;
  if (unitEnd > i) {
    hasUnit = true;
    // 「十分重要」的「十分」是程度副词，不是十分钟
    if (!arabic && chars[runStart] === "十" && chars.slice(runStart, unitEnd).join("") === "十分") return null;
    // 量词后面再跟数量级：一个亿 / 十个亿 / 三万块？——量词 + 亿 / 万 合起来仍是数量
    if (!long && CN_MAGNITUDE.test(chars[unitEnd] ?? "")) {
      unitEnd += 1;
      endsWithMagnitude = true;
    }
  }
  // 没有单位的裸阿拉伯数字（如「95」）也算钩子；中文数词必须以数量级结尾（一个亿 / 三千万）或带单位
  if (!arabic && !hasUnit && !endsWithMagnitude) return null;

  if (!arabic && hasUnit && !endsWithMagnitude) {
    // 以量词 / 单位结尾：后面必须接一个像名词的实词，否则只是「两个都…」「一个不小心」这类副词结构
    const next = chars[unitEnd] ?? "";
    if (
      !next ||
      !WORDLIKE.test(next) ||
      STOP_AFTER_NUM.test(next) ||
      CN_NUMERAL.test(next) ||
      !/[A-Za-z\u3400-\u9fff]/.test(next)
    ) {
      return null;
    }
  }
  return { end: unitEnd, kind: "number", cn: !arabic };
}

/**
 * 在副标题里找钩子短语：
 * 1. 优先数字 / 百分比 / 数量 + 单位所在的小句；中文数词把后面的名词一起带上（「两个柜台」）；
 * 2. 没有数字时，多分句取最后一个够短的分句（转折落点，如「鸡没动，钱变了」→「钱变了」）；
 * 3. 只有一个小句、或选中的小句超过 14 字时宁可不加钩子，返回 null（整句点亮等于没点亮，保持静态副标题）。
 */
export function findHookPhrase(text: string): HookRange | null {
  const chars = Array.from(text ?? "");
  if (chars.length < 2) return null;

  // 切成小句（下标基于 chars）
  const clauses: { start: number; end: number }[] = [];
  let cursor = 0;
  for (let i = 0; i <= chars.length; i++) {
    const ch = chars[i] ?? "";
    const decimalDot = ch === "." && ARABIC.test(chars[i - 1] ?? "") && ARABIC.test(chars[i + 1] ?? "");
    /*
     * 空格也算小句分隔：模型生成的副标题常用空格分隔两拍（「每种一本 匿名买空出版社」），
     * 没有标点时整句会被当成一个分句、钩子直接落空。数字之间的空格不受影响（数字 token
     * 不跨空格读取，两拍本来就该分开）。
     */
    const breakChar = ch === " " || ch === "　" || ch === "\t";
    if (i === chars.length || (!decimalDot && (PUNCT.test(ch) || ch === "." || breakChar))) {
      let start = cursor;
      let end = i;
      while (start < end && /\s/.test(chars[start] ?? "")) start++;
      while (end > start && /\s/.test(chars[end - 1] ?? "")) end--;
      // 上一个句读之后的孤立闭引号（引号里的句子刚结束）不归下一个分句：丢掉闭引号，别让「然后走了」带上半截引号
      while (start < end && QUOTE_CLOSERS.has(chars[start] ?? "") && !QUOTE_PAIRS[chars[start] ?? ""]) start += 1;
      /*
       * 成对引号整体进出：开引号后面若在句读之后能找到配对的闭引号，就把闭引号（连同引号内的句读）一起带上；
       * 找不到配对的孤立开引号（如前面有别的分句时被截断的引号）直接丢掉，不能只留半边。
       */
      const closer = QUOTE_PAIRS[chars[start] ?? ""];
      if (closer) {
        let j = end;
        while (j < chars.length && (PUNCT.test(chars[j] ?? "") || chars[j] === "." || chars[j] === "…")) j++;
        if (chars[j] === closer) end = j + 1;
        else start += 1;
      }
      if (end > start) clauses.push({ start, end });
      cursor = i + 1;
    }
  }
  if (clauses.length === 0) return null;

  // 1) 数字钩子：从后往前找，优先落在转折 / 落点那一句（「同一只鸡，两个柜台」取「两个柜台」）
  for (const clause of [...clauses].reverse()) {
    for (let i = clause.start; i < clause.end; i++) {
      const token = readNumberToken(chars, i);
      if (!token) continue;
      let end = Math.min(token.end, clause.end);
      // 中文数词把紧随的名词带上，最多 3 个字（「两个 / 柜台」→ 两个柜台）；遇到副词 / 助词就停（两个柜台 | 都涨价）
      if (token.cn) {
        let extra = 0;
        while (
          end < clause.end &&
          extra < 3 &&
          WORDLIKE.test(chars[end] ?? "") &&
          !CN_NUMERAL.test(chars[end] ?? "") &&
          !STOP_AFTER_NUM.test(chars[end] ?? "")
        ) {
          end++;
          extra++;
        }
      }
      // 只有「一个」这类光杆数量、没有名词也没有数量级的不算（readNumberToken 已经挡掉大部分，这里再兜一层）
      if (end > i && end - i >= 2) {
        const phrase = chars.slice(i, end).join("");
        if (!token.cn || token.end > i + 1 || end > token.end) {
          return { start: i, end, text: phrase, kind: "number" };
        }
      }
    }
  }

  /*
   * 2) 没有数字：只有一个分句时不加钩子（整句点亮等于没点亮，还改了原封面的留白）；
   *    多个分句时取最后一个够短的（通常是转折后的落点，如「鸡没动，钱变了」里的「钱变了」），
   *    没有合适的分句再退回第一个。
   */
  if (clauses.length < 2) return null;
  const lengthOf = (clause: { start: number; end: number }) => clause.end - clause.start;
  const picked =
    [...clauses].reverse().find((clause) => lengthOf(clause) >= 2 && lengthOf(clause) <= 10) ?? clauses[0]!;
  const length = lengthOf(picked);
  if (length < 2 || length > 14) return null;
  return { start: picked.start, end: picked.end, text: chars.slice(picked.start, picked.end).join(""), kind: "clause" };
}

export type HookParts = {
  before: string;
  hook: string;
  after: string;
  kind: HookKind;
  /** hook 为空时不属于任何一段：整句都是 before */
  hasHook: boolean;
};

/** 把副标题切成「钩子前 / 钩子 / 钩子后」三段；拼回去必须与原文逐字一致 */
export function splitHook(text: string): HookParts {
  const range = findHookPhrase(text);
  if (!range) return { before: text, hook: "", after: "", kind: "clause", hasHook: false };
  const chars = Array.from(text);
  return {
    before: chars.slice(0, range.start).join(""),
    hook: chars.slice(range.start, range.end).join(""),
    after: chars.slice(range.end).join(""),
    kind: range.kind,
    hasHook: true,
  };
}

export type HookChunk = {
  /** 原样字符块：拼回去必须与传入的钩子短语逐字一致 */
  text: string;
  /** 进度权重：可见字符数（单个 emoji / 旗帜算 1）；纯空白块权重 0 */
  weight: number;
};

const HOOK_EMOJI = /\p{Extended_Pictographic}/u;
const HOOK_ZWJ = "\u200d";
/** 变体选择符（FE00–FE0F）、肤色修饰（1F3FB–1F3FF）与组合用 keycap（20E3）都算前一个 emoji 的附属，不成块 */
function isHookModifier(cp: string): boolean {
  const code = cp.codePointAt(0) ?? 0;
  return (code >= 0xfe00 && code <= 0xfe0f) || (code >= 0x1f3fb && code <= 0x1f3ff) || code === 0x20e3;
}
const HOOK_FLAG = /[\u{1f1e6}-\u{1f1ff}]/u;
const HOOK_WORD = /[\p{Script=Latin}\p{N}]/u;

/**
 * 把钩子短语切成「不可断行的最小块」，用于让下划线逐块贴在文字正下方（副标题折行也不会跑位）：
 * - 连续的拉丁字母 / 数字（含词内 ' -）合成一块；
 * - CJK 等逐字成块（中文本来可在任意两字间折行，逐字画线也不会露出半个字没线）；
 * - 完整 emoji 序列（ZWJ 家庭、肤色、变体选择符、国旗）算一块，不被从中间切开；
 * - 空白单独成块（权重 0，只占位不划线），保证拼回去逐字一致、空格宽度不变。
 */
export function hookChunks(hook: string): HookChunk[] {
  const points = Array.from(hook ?? "");
  const chunks: HookChunk[] = [];
  const push = (parts: string[], weight: number) => {
    const text = parts.join("");
    if (!text) return;
    const last = chunks.at(-1);
    // 相邻空白合并，避免每个空格一个 inline-block 改变空格折叠
    if (last && weight === 0 && last.weight === 0) last.text += text;
    else chunks.push({ text, weight });
  };
  let i = 0;
  while (i < points.length) {
    const cp = points[i]!;
    if (/\s/.test(cp)) {
      let end = i + 1;
      while (end < points.length && /\s/.test(points[end]!)) end += 1;
      push(points.slice(i, end), 0);
      i = end;
      continue;
    }
    if (HOOK_FLAG.test(cp)) {
      let end = i + 1;
      if (end < points.length && HOOK_FLAG.test(points[end]!)) end += 1;
      push(points.slice(i, end), 1);
      i = end;
      continue;
    }
    if (HOOK_EMOJI.test(cp) || (cp.codePointAt(0) ?? 0) >= 0x1f000) {
      let end = i + 1;
      const modifiers = () => {
        while (end < points.length && isHookModifier(points[end]!)) end += 1;
      };
      modifiers();
      while (end + 1 < points.length && points[end] === HOOK_ZWJ) {
        end += 2;
        modifiers();
      }
      push(points.slice(i, end), 1);
      i = end;
      continue;
    }
    if (HOOK_WORD.test(cp)) {
      let end = i + 1;
      while (end < points.length) {
        const next = points[end]!;
        if (HOOK_WORD.test(next)) {
          end += 1;
          continue;
        }
        if ((next === "'" || next === "-" || next === "’") && HOOK_WORD.test(points[end + 1] ?? "")) {
          end += 2;
          continue;
        }
        break;
      }
      push(points.slice(i, end), end - i);
      i = end;
      continue;
    }
    // 组合记号 / 变体选择符并入前一块（或与当前字符一起成块），不单独占权重
    if (/[\p{M}\ufe00-\ufe0f]/u.test(cp)) {
      const last = chunks.at(-1);
      if (last && last.weight > 0) {
        last.text += cp;
      } else {
        push([cp], 1);
      }
      i += 1;
      continue;
    }
    push([cp], 1);
    i += 1;
  }
  return chunks;
}

export type HookBeat = {
  /** 钩子拍开始的帧（相对片段起点） */
  startFrame: number;
  /** 这一拍持续的帧数 */
  durationFrames: number;
};

/**
 * 钩子第二拍的时间表：整拍在前 55% 内收完，剩下的时间留给观众看清；
 * 第 0 帧永远是 progress = 0（封面与旧版一致），到点后保持 1（不晃、不回弹）。
 */
export function hookBeat(fps: number, durationInFrames: number, animationStyle?: string): HookBeat {
  const safeFps = Math.max(1, fps);
  const total = Math.max(1, Math.round(durationInFrames));
  const startFrame = Math.max(2, Math.round(total * 0.2));
  const baseWanted = Math.max(4, Math.round(safeFps * 0.5));
  const profile = motionProfile(animationStyle);
  // 起拍时刻（前 20%）不变；只缩放这一拍自身的持续时长，仍收在前 55% 内
  const wanted = profile.style === "standard" ? baseWanted : Math.max(4, Math.round(baseWanted * profile.time));
  const room = Math.max(2, Math.round(total * 0.55) - startFrame);
  const durationFrames = Math.min(wanted, room);
  return { startFrame, durationFrames: Math.max(2, durationFrames) };
}

function easeOutCubic(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return 1 - Math.pow(1 - t, 3);
}

/** 给定帧的钩子进度：0 = 封面原样，1 = 主色 + 下划线划满 */
export function hookProgress(frame: number, beat: HookBeat): number {
  return easeOutCubic((frame - beat.startFrame) / Math.max(1, beat.durationFrames));
}

/**
 * 钩子的「一击」放大系数：起拍后先冲到峰值（标准档 1.12 倍，在整拍前 30% 附近），
 * 再回落到 1 并钉住（不回弹），静止后文字和封面时一样大，不会长期撑大副标题。
 * 输入是帧而不是缓出后的进度：progress 本身前几帧就冲到 0.7 以上，直接拿它算缩放会把
 * 峰值挤进 1 帧里看不见，所以这里按「拍内时间」（起拍 → 起拍 + 整拍时长）独立取 0~1。
 */
export function hookScale(frame: number, beat: HookBeat, animationStyle?: string): number {
  const elapsed = (frame - beat.startFrame) / Math.max(1, beat.durationFrames);
  if (elapsed <= 0) return 1;
  const profile = motionProfile(animationStyle);
  const peakDelta = profile.style === "calm" ? 0.06 : profile.style === "lively" ? 0.18 : 0.12;
  const attack = 0.3;
  const t = Math.min(1, elapsed);
  const bump = t < attack ? easeOutCubic(t / attack) : 1 - easeOutCubic((t - attack) / (1 - attack));
  return 1 + peakDelta * bump;
}

/**
 * 钩子文字主色光晕的强度 0~1：跟着缩放峰值一起亮起来，回落后仍保留（钉到 1），
 * 让视线停在钩子上，不随拍子结束消失。
 */
export function hookPunch(frame: number, beat: HookBeat): number {
  const elapsed = (frame - beat.startFrame) / Math.max(1, beat.durationFrames);
  return easeOutCubic(Math.min(1, Math.max(0, elapsed / 0.4)));
}

function parseHex(colour: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(colour.trim());
  if (!match) return null;
  const value = Number.parseInt(match[1]!, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/**
 * 钩子文字颜色：从副标题原本的白色（带透明度）过渡到主色。
 * 透明度线性趋近 1，颜色三次缓出由进度驱动；主色非法时退回白色。
 */
export function hookTextColour(progress: number, accent: string, baseAlpha = 0.86): string {
  const p = Math.min(1, Math.max(0, progress));
  const rgb = parseHex(accent) ?? [255, 255, 255];
  const alpha = baseAlpha + (1 - baseAlpha) * p;
  const mix = (index: number) => {
    const from = 255;
    const value = from + (rgb[index]! - from) * p;
    return Math.round(Math.min(255, Math.max(0, value)));
  };
  if (p <= 0) return `rgba(255, 255, 255, ${baseAlpha})`;
  if (p >= 1) return `rgb(${rgb.join(", ")})`;
  return `rgba(${mix(0)}, ${mix(1)}, ${mix(2)}, ${alpha.toFixed(3)})`;
}
