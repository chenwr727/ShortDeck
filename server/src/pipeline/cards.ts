import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { animationStyle, bool, cardAccentPalette, loadConfig, numberOrZero, type AppConfig } from "../config.js";
import { CARD_TEMPLATES, defaultTemplate, isTemplateFor } from "../card-templates.js";
import { ensureDir } from "../paths.js";
import { chat, extractJsonObject } from "../services/llm.js";
import { applyPromptVars, loadCardPrompts, type CardPrompts } from "../services/prompts.js";
import { lastRenderErrorMessage, renderCard, renderCardLayer, renderCardStill } from "../services/remotion.js";
import { runFfmpeg } from "../services/ffmpeg.js";
import { transcriptFingerprint } from "./tts.js";
import type {
  AudioManifest,
  AudioWordTiming,
  CardBeat,
  CardKind,
  CardManifest,
  CardPrefs,
  CardSpec,
  MaterialManifest,
  TaskContext,
  Transcript,
} from "../types.js";
import { stageText, UNKNOWN_REASON } from "../errors.js";
import { logText } from "../logs.js";

const DEFAULT_LABEL: Record<CardKind, string> = {
  // 片头标题已经够明确，不再加「AI 摘要」这类类型标签
  intro: "",
  chapter: "PART",
  // 与默认标题「关注我，下期见」错开，避免一屏重复
  outro: "THE END",
  quote: "观点",
  // 信息卡自己已经说明画的是什么，不再统一标「详解」
  info: "",
};

const MAX_TITLE = 14;
const MAX_CHAPTER = 12;
/** 片头副标题：一行能读完，1080 宽下大约 16 个字 */
const MAX_INTRO_SUBTITLE = 16;

interface CardPlan {
  introSec: number;
  chapterSec: number;
  outroSec: number;
}

const DEFAULT_CHAPTER_SEC = 2;

/** 章节卡总量上限：再多的段也只插这么多张，避免成片全是卡片 */
export const MAX_CHAPTER_CARDS = 6;

/**
 * 让模型挑章节时最多给几张。
 * 章节卡应只标真正的话题转折（通常 0–2 张）；平铺直叙的段落不硬塞，
 * AI 明确返回空数组时就真的不出章节卡（不再退回每段一张）。
 */
export const MAX_AI_CHAPTER_CARDS = 2;

/**
 * 段落短于这个秒数就不插章节卡。
 * 一张 2 秒的章节卡再加转场，会把一个 7、8 秒的短段落切掉三分之一；
 * 这种段落直接接在前一张卡/上一段后面更顺。
 */
export const MIN_CHAPTER_PARAGRAPH_SEC = 10;

/**
 * 适合插章节卡的段号（从第 2 段起，最多 MAX_CHAPTER_CARDS 张）。
 * 时长未知（音频清单缺失）时不拦，保持旧行为。
 */
export function chapterParagraphs(audio: AudioManifest | null | undefined, paragraphCount: number): number[] {
  const out: number[] = [];
  for (let paragraph = 2; paragraph <= paragraphCount; paragraph++) {
    const seconds = audio?.paragraphs.find((entry) => entry.index === paragraph)?.duration;
    if (typeof seconds === "number" && Number.isFinite(seconds) && seconds < MIN_CHAPTER_PARAGRAPH_SEC) continue;
    out.push(paragraph);
    if (out.length >= MAX_CHAPTER_CARDS) break;
  }
  return out;
}

/** 按实际张数给章节卡编号 1..N 并回填总数；编号上屏，指纹需重算 */
function numberChapters(items: CardSpec[], width: number, height: number, fps: number): CardSpec[] {
  const chapters = items
    .filter((item) => item.kind === "chapter")
    .sort((a, b) => (a.paragraph ?? 0) - (b.paragraph ?? 0));
  const total = chapters.length;
  if (total === 0) return items;
  chapters.forEach((item, index) => {
    item.chapterIndex = index + 1;
    item.chapterTotal = total;
    item.fingerprint = cardFingerprint(item, width, height, fps);
  });
  return items;
}

/** 片头完整展示（不含退场转场）的最短秒数 */
export const MIN_INTRO_HOLD_SEC = 1;

/**
 * 片头卡的实际时长（秒）。
 *
 * 片头和正文之间走转场，这段时间片头已经在淡出；TITLE_DURATION 填得比转场还短时，
 * 片头几乎只剩一次淡出。开启时至少留出「转场 + 最短完整展示」，0 仍表示不出片头。
 */
export function introDurationFor(cfg: AppConfig, requested: number): number {
  if (!(requested > 0)) return 0;
  const transition = numberOrZero(cfg.TRANSITION_DURATION, 0);
  const floor = Math.round((transition + MIN_INTRO_HOLD_SEC) * 10) / 10;
  return Math.max(requested, floor);
}

/** 三类卡片由各自时长决定：0 = 不出 */
export function cardDefaults(cfg: AppConfig): CardPlan {
  return {
    introSec: introDurationFor(cfg, Math.max(0, numberOrZero(cfg.TITLE_DURATION, 0))),
    chapterSec: Math.max(0, numberOrZero(cfg.CHAPTER_DURATION, DEFAULT_CHAPTER_SEC)),
    outroSec: Math.max(0, numberOrZero(cfg.OUTRO_DURATION, 0)),
  };
}

/** 各类卡实际时长；overrides 为绝对值，0 = 不出，undefined 才回落配置 */
export function cardPlan(
  cfg: AppConfig,
  paragraphs: number,
  overrides: {
    introDurationSec?: number;
    chapterDurationSec?: number;
    outroDurationSec?: number;
  } = {},
): CardPlan {
  const chapterLimit = Math.max(0, Math.min(paragraphs - 1, MAX_CHAPTER_CARDS));
  const base = cardDefaults(cfg);

  const pick = (manual: number | undefined, fallback: number) =>
    manual === undefined ? fallback : Math.max(0, manual);

  const plan: CardPlan = {
    introSec: introDurationFor(cfg, pick(overrides.introDurationSec, base.introSec)),
    // 章节卡插在段落之间，只有 1 段时没有位置
    chapterSec: chapterLimit > 0 ? pick(overrides.chapterDurationSec, base.chapterSec) : 0,
    outroSec: pick(overrides.outroDurationSec, base.outroSec),
  };

  return plan;
}

function pickAccent(value: unknown, palette: string[]): string {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  const hit = palette.find((color) => color.toLowerCase() === raw);
  return hit ?? palette[0] ?? "#ff5a3c";
}

/** 右栏对照色：从色板挑冷暖与左栏相反的一个，不硬编码蓝色 */
function contrastAccent(palette: string[], base: string): string {
  const hueOf = (hex: string): number | null => {
    const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return null;
    const n = parseInt(m[1] as string, 16);
    const r = ((n >> 16) & 255) / 255;
    const g = ((n >> 8) & 255) / 255;
    const b = (n & 255) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max === min) return null;
    const d = max - min;
    let h: number;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    return h < 0 ? h + 360 : h;
  };

  const baseHue = hueOf(base);
  // 灰色（无有效色相）就当作中性，优先找一个有彩色相的
  const others = palette.filter((color) => color.toLowerCase() !== base.toLowerCase());
  if (baseHue === null) return others[0] ?? base;

  const isCool = (h: number): boolean => h >= 170 && h <= 300;
  const wantCool = !isCool(baseHue);
  const match = others.find((color) => {
    const h = hueOf(color);
    if (h === null) return false;
    return wantCool ? isCool(h) : !isCool(h);
  });
  return match ?? others[0] ?? "#3b82f6";
}

/** 用户手动点过的配色；没选或不在色板里返回 null，交给 AI/配置决定 */
function manualAccent(prefs: CardPrefs | null | undefined, palette: string[]): string | null {
  const raw = (prefs?.accent ?? "").trim().toLowerCase();
  if (!raw) return null;
  return palette.find((color) => color.toLowerCase() === raw) ?? null;
}

/** 显示宽度：半角按半个汉字折算，避免「Anthropic」被当成九个字 */
function widthOf(text: string): number {
  let width = 0;
  for (const char of text) width += char.charCodeAt(0) <= 0x7f ? 0.5 : 1;
  return width;
}

/** 按显示宽度切到上限以内，返回切出的字符数组 */
function sliceByWidth(chars: string[], max: number): string[] {
  const out: string[] = [];
  let width = 0;
  for (const char of chars) {
    const next = width + (char.charCodeAt(0) <= 0x7f ? 0.5 : 1);
    if (next > max) break;
    out.push(char);
    width = next;
  }
  return out;
}

/** 清理并限长文案，优先断在标点：强断点留 25%，弱断点留 45%，否则硬切 */
export function cleanCardText(
  value: unknown,
  max: number,
  /** 词边界截断时是否补省略号；人物姓名不需要，补了反而像名字没说完 */
  options: { ellipsisOnWordBreak?: boolean } = {},
): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!text) return "";

  const chars = Array.from(text);
  if (widthOf(text) <= max) return stripTailPunct(text);

  const cut = sliceByWidth(chars, max);
  const strong = /[。.！!？?；;：:…—]/;
  const weak = /[，,、]/;

  // 强断点允许更早断，弱断点要求断得更晚一些
  for (let i = cut.length - 1; i >= Math.max(3, Math.floor(cut.length * 0.25)); i--) {
    if (strong.test(cut[i] as string)) return stripTailPunct(cut.slice(0, i + 1).join(""));
  }
  // 再找弱断点：要求断到上限的 45%
  for (let i = cut.length - 1; i >= Math.max(4, Math.floor(cut.length * 0.45)); i--) {
    if (weak.test(cut[i] as string)) return stripTailPunct(cut.slice(0, i + 1).join(""));
  }

  // 空格同样是断点，拉丁姓名不切在词中间
  for (let i = cut.length - 1; i >= Math.max(4, Math.floor(cut.length * 0.45)); i--) {
    if (cut[i] !== " ") continue;
    const head = cut.slice(0, i);
    const text = stripTailPunct(head.join(""));
    if (options.ellipsisOnWordBreak === false) return text;
    // 省略号也占宽度，正文先让出一格
    return `${stripTailPunct(sliceByWidth(head, max - 1).join(""))}…`;
  }

  // 没有断点可依：切到上限内，补省略号提示下文还有
  return `${stripTailPunct(sliceByWidth(cut, max - 1).join(""))}…`;
}

function stripTailPunct(text: string): string {
  return text.replace(/[，,。.；;：:！!？?、…\-—]+$/g, "");
}

/**
 * 片头副标题：补足片头钩子没说完的信息。
 *
 * 视频标题通常是整条片子的总结，和片头钩子刚好互补（「鸡没动钱变了」+
 * 「同一只鸡，两个柜台」）；两者重复时才退回首句的第一个短句。
 */
export function introSubtitle(transcript: Transcript, introTitle = ""): string {
  const videoTitle = cleanCardText(transcript.title ?? "", MAX_INTRO_SUBTITLE);
  if (videoTitle && normalizeLine(videoTitle) !== normalizeLine(introTitle)) return videoTitle;

  const first = transcript.paragraphs[0]?.dialogues[0];
  const text = dialogueText(first ?? {}).trim();
  const sentence = text.split(/[。！？!?；;\n]/)[0]?.trim() ?? "";
  const clause = sentence.split(/[，,]/)[0]?.trim() ?? "";
  // 短句太短承不住信息，退回整句再截断
  const pick = Array.from(clause).length >= 6 ? clause : sentence;
  return cleanCardText(pick, MAX_INTRO_SUBTITLE);
}

/**
 * 标题里的增长表述要和原文数字一致。
 *
 * 模型爱把「同比增长 62.4%」概括成「翻倍/翻番」，卡面看着有冲击力，
 * 但和旁白里的数字当场打架。原文没有明确翻倍、也没有 ≥100% 的增长时，
 * 把翻倍类词降成中性的「大增」。
 */
export function softenGrowthClaim(title: string, source: string): string {
  if (!title) return title;
  if (!/(翻一番|翻一倍|翻倍|翻番|double(?:d|s)?)/i.test(title)) return title;

  const percent = [...source.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((m) => Number(m[1]));
  const supported = /(翻一番|翻一倍|翻倍|翻番|两倍|一倍|double(?:d|s)?)/i.test(source) || percent.some((n) => n >= 100);
  if (supported) return title;

  return title.replace(/翻一番|翻一倍|翻倍|翻番/g, "大增").replace(/double(?:d|s)?/gi, "surge");
}

/** 把柱子数值/单位拼进正则前转义 */
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 大数字按「万 / 亿」缩写：100000000 → 1 亿，少于一万原样返回 */
export function abbreviateNumber(text: string): string {
  // 只处理纯数字（可带小数），带单位或汉字的写法原样返回
  const m = text.trim().match(/^(\d+)(\.\d+)?$/);
  if (!m) return text;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 1e4) return text;

  const units: { scale: number; suffix: string }[] = [
    { scale: 1e8, suffix: "亿" },
    { scale: 1e4, suffix: "万" },
  ];
  for (const { scale, suffix } of units) {
    if (n >= scale) {
      // 去掉小数尾零：1.0 亿写成 1 亿，1.25 亿照留
      const short = String(Number((n / scale).toFixed(2)));
      return `${short} ${suffix}`;
    }
  }
  return text;
}

/** 剥掉 hint 里的数值只留单位：`32%` → `%`，避免渲染成「3232%」 */
export function unitOf(hint: string): string {
  return hint.replace(/^[\d.\s]+/, "").trim();
}

/** 中文数字字表，支持到「亿」量级（数据卡的实际用不到更大） */
const CN_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 位数单位：逐级乘在已累计的小节上 */
const CN_SMALL_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
/** 量级单位：收尾一段并把整段乘上它 */
const CN_BIG_UNITS: Record<string, number> = { 万: 1e4, 亿: 1e8 };

/** 阿拉伯数字后面跟着的中文量级后缀 */
const CN_MAGNITUDE: Record<string, number> = { 万: 1e4, 亿: 1e8, 千: 1e3, 百: 100 };

/**
 * 解析柱子数值，认阿拉伯数字与中文数字；约数（几十万）无法还原，返回 null。
 */
export function parseBarValue(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? raw : null;
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return null;

  // 阿拉伯数字（可带小数与千分位），后面可能跟中文量级
  const arabic = text.match(/^([\d,]+(?:\.\d+)?)\s*([亿万千百])?/);
  if (arabic) {
    const n = Number((arabic[1] as string).replace(/,/g, ""));
    if (!Number.isFinite(n) || n <= 0) return null;
    const unit = arabic[2];
    if (unit === undefined) {
      // 「0.5成」按十分之一算，其余（3秒 / 32% / 30万元）只取数值
      return text.trimEnd().endsWith("成") ? n * 10 : n;
    }
    // 「30万元」的「万」是元的量级，与「1.2亿」同口径
    return n * (CN_MAGNITUDE[unit] as number);
  }

  // 约数不画柱子：几十万、上百、破亿 都没有确切值
  if (/[几数近约上破余]/.test(text)) return null;

  /** 「一成」是十分之一；「成」收在量级之外单独算 */
  let total = 0;
  /** 尚未乘上量级单位的累计值 */
  let section = 0;
  /** 当前待用数字，null 表示还没有 */
  let digit: number | null = null;
  /** 本小节是否已经出现过数字，用来区分「十」与「三千万」里的空位 */
  let sectionStarted = false;
  /** 小数点后的位数，>0 时按小数处理 */
  let decimals = 0;
  let matched = false;

  /** 取出待用数字；本小节还没有数字时才用 fallback */
  const takeDigit = (fallback: number): number => {
    const value = digit ?? fallback;
    digit = null;
    sectionStarted = true;
    return value;
  };

  for (const ch of text) {
    if (CN_DIGITS[ch] !== undefined) {
      const d = CN_DIGITS[ch] as number;
      matched = true;
      if (decimals > 0) {
        // 小数位：1.5 → 一又五 —— 按位累加
        section += d / 10 ** decimals;
        decimals += 1;
        continue;
      }
      if (digit !== null && d > 0 && digit === 0) {
        // 「一零五」这类连写不做数位展开，保持直觉值
        digit = d;
        continue;
      }
      digit = d;
      continue;
    }

    if (ch === "点" || ch === ".") {
      // 「一点五」的小数点：把已有值落进 section，后续数字按小数位累加
      matched = true;
      section += takeDigit(0);
      decimals = 1;
      continue;
    }

    const small = CN_SMALL_UNITS[ch];
    if (small !== undefined) {
      matched = true;
      // 本小节还没出现过数字时「十」等于 10；已有数字则按位相乘
      const factor = digit ?? (sectionStarted ? 0 : 1);
      digit = null;
      sectionStarted = true;
      section += factor * small;
      decimals = 0;
      continue;
    }

    const big = CN_BIG_UNITS[ch];
    if (big !== undefined) {
      matched = true;
      // 量级单位把当前整段乘上去，再并入 total 等待下一段
      const factor = digit ?? (sectionStarted ? 0 : 1);
      digit = null;
      section = (section + factor) * big;
      total += section;
      section = 0;
      sectionStarted = false;
      decimals = 0;
      continue;
    }

    if (ch === "成") {
      matched = true;
      total += (section + takeDigit(1)) * 10;
      section = 0;
      sectionStarted = false;
      decimals = 0;
      continue;
    }
    // 其他字（单位、标点）直接跳过
  }

  const result = total + section + (digit ?? 0);
  return matched && result > 0 ? Math.round(result * 1e6) / 1e6 : null;
}

/** 只留字：去掉标点与空白，用于把「台词片段」对到具体某一句 */
function normalizeLine(text: string): string {
  return text.replace(/[\s，,。.！!？?；;：:、“”‘’"'（）()《》〈〉【】…—\-·~]/g, "");
}

/**
 * 两行是否在说同一句：一方包含另一方，或字面重合度 ≥ 75%（至少 4 字）。
 */
function sameSaying(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const short = Array.from(a.length <= b.length ? a : b);
  if (short.length < 4) return false;
  const long = a.length <= b.length ? b : a;
  const hit = short.filter((ch) => long.includes(ch)).length;
  return hit / short.length >= 0.75;
}

/** 引用去标点后必须是台词子串，至少 3 字 */
function citedBy(quote: string | undefined, ground: string): boolean {
  const needle = normalizeLine(quote ?? "");
  return needle.length >= 3 && normalizeLine(ground).includes(needle);
}

/** 合成阶段拿到的分句时间；duration / words 用于定位片段在句内的真实时刻 */
export interface BeatSentence {
  text: string;
  start: number;
  /** 这一句 TTS 的时长；老调用方不传时退回句子起点 */
  duration?: number;
  /** TTS 词级时间戳（相对音频起点）；有就用真实词时间，不再按字数估算 */
  words?: AudioWordTiming[];
}

/**
 * 用词级时间戳把片段起点换算成句内绝对秒数。
 *
 * 把各词去标点后拼起来作为定位尺，找到 quote 第一个字落在哪个词里；
 * 若片段从词中间开始，按词内字位线性插值。文本和分词拼不回同一串
 * （数字/英文被 TTS 规范化等）时，长度一致才按原字位近似映射，否则退回估算。
 */
function quoteTimeByWords(needle: string, sentence: BeatSentence, fallbackIndex: number): number | null {
  const words = sentence.words;
  if (!words || words.length === 0) return null;
  const parts: { norm: string; start: number; end: number }[] = [];
  for (const word of words) {
    const norm = normalizeLine(word.text);
    if (!norm) continue;
    parts.push({ norm, start: word.start, end: word.end });
  }
  if (parts.length === 0) return null;

  const joined = parts.map((part) => part.norm).join("");
  const hay = normalizeLine(sentence.text);
  let index = joined.indexOf(needle);
  if (index < 0) {
    if (fallbackIndex >= 0 && joined.length === hay.length) index = fallbackIndex;
    else return null;
  }

  let cursor = 0;
  for (const part of parts) {
    const length = part.norm.length;
    if (index < cursor + length) {
      const within = (index - cursor) / length;
      const local = part.start + (part.end - part.start) * within;
      if (!Number.isFinite(local)) return null;
      const bounded =
        sentence.duration && sentence.duration > 0
          ? Math.max(0, Math.min(sentence.duration, local))
          : Math.max(0, local);
      return Math.round((sentence.start + bounded) * 100) / 100;
    }
    cursor += length;
  }
  return null;
}

/**
 * 台词片段对齐到秒数；对不上返回 null，宁可不出现也不挂错时间。
 *
 * 有词级时间戳（Edge / CosyVoice / 豆包）时用真实词时间；没有时退回到句内按字位比例
 * 插值 —— 分句时间只有整句起点，像「2029 年前…2030 年起…」这种一句里两个节点，
 * 按字位估算也能错开，但不如词级对齐准。
 */
export function resolveQuote(quote: string | undefined, sentences: BeatSentence[]): number | null {
  const needle = normalizeLine(quote ?? "");
  if (needle.length < 2) return null;
  for (const sentence of sentences) {
    const hay = normalizeLine(sentence.text);
    const at = hay.indexOf(needle);
    if (at < 0) continue;
    const byWords = quoteTimeByWords(needle, sentence, at);
    if (byWords !== null) return byWords;
    if (at === 0 || !sentence.duration || sentence.duration <= 0) return sentence.start;
    const ratio = at / Math.max(1, hay.length);
    return Math.round((sentence.start + sentence.duration * ratio) * 100) / 100;
  }
  return null;
}

/**
 * 数据卡大数字被念完的绝对秒数（与传入 sentences 同一时间基准）；定位不到返回 undefined。
 *
 * 数据卡在 statQuote 的起点就上屏，而大数字往往在引用后半句才念到（「121家受访出版社里，28家…」）。
 * 这里把 stat.value 定位到 statQuote 片段内：取片段最后一个字所在词的结束时刻（词级时间戳），
 * 没有词时间时按句内字位比例估算。文案写法与 TTS 读法对不上（value 是「1030.3万辆」而台词读作
 * 「一千零三十点三万辆」）时返回 undefined，让卡片退回旧版固定节奏，不猜一个错时刻。
 */
export function statValueEndSec(spec: CardSpec, sentences: BeatSentence[]): number | undefined {
  const value = spec.stat?.value;
  const quote = spec.statQuote;
  if (!value || !quote || !spec.compositionId.startsWith("StatCard")) return undefined;
  const needle = normalizeLine(value);
  const quoteNorm = normalizeLine(quote);
  if (!needle || !quoteNorm) return undefined;

  for (const sentence of sentences) {
    const hay = normalizeLine(sentence.text);
    const quoteAt = hay.indexOf(quoteNorm);
    if (quoteAt < 0) continue;
    const valueInQuote = quoteNorm.indexOf(needle);
    if (valueInQuote < 0) return undefined;
    const absStart = quoteAt + valueInQuote;
    const absEnd = absStart + needle.length;

    const parts: { norm: string; start: number; end: number }[] = [];
    for (const word of sentence.words ?? []) {
      const norm = normalizeLine(word.text);
      if (norm) parts.push({ norm, start: word.start, end: word.end });
    }
    if (parts.length > 0) {
      const joined = parts.map((part) => part.norm).join("");
      // 词文本拼不回正文时只有长度一致才按同一字位映射（与 quoteTimeByWords 同一口径）
      const sameLength = joined.length === hay.length;
      let jStart = -1;
      const joinedQuoteAt = joined.indexOf(quoteNorm);
      if (joinedQuoteAt >= 0) {
        const candidate = joined.indexOf(needle, joinedQuoteAt);
        if (candidate >= joinedQuoteAt && candidate + needle.length <= joinedQuoteAt + quoteNorm.length) {
          jStart = candidate;
        }
      }
      if (jStart < 0 && sameLength) jStart = absStart;
      if (jStart >= 0) {
        const lastIndex = jStart + needle.length - 1;
        let cursor = 0;
        for (const part of parts) {
          if (lastIndex < cursor + part.norm.length) {
            if (!Number.isFinite(part.end)) break;
            const bounded =
              sentence.duration && sentence.duration > 0
                ? Math.min(sentence.duration, Math.max(0, part.end))
                : Math.max(0, part.end);
            return Math.round((sentence.start + bounded) * 100) / 100;
          }
          cursor += part.norm.length;
        }
      }
    }

    // 没有词时间（或词文本与正文对不上）：按 value 末尾在句内的字位比例估算；连句长都没有就不猜
    if (sentence.duration && sentence.duration > 0 && hay.length > 0) {
      const bounded = Math.min(sentence.duration, (sentence.duration * absEnd) / hay.length);
      return Math.round((sentence.start + bounded) * 100) / 100;
    }
    return undefined;
  }
  return undefined;
}

/**
 * 时间线节点各自的出现秒数，保持节点顺序。
 *
 * 未定位到的节点返回 null，组件继续用原来的固定节奏点亮；
 * 整张卡都没有 quote 时返回 undefined，行为和旧版一致。
 */
export function timelineTimes(
  timeline: CardSpec["timeline"],
  sentences: BeatSentence[],
  startSec = 0,
): (number | null)[] | undefined {
  if (!timeline || timeline.length === 0) return undefined;
  const out = timeline.map((item) => {
    const at = resolveQuote(item.quote, sentences);
    return at === null ? null : Math.max(0, Math.round((at - startSec) * 100) / 100);
  });
  return out.some((at) => at !== null) ? out : undefined;
}

/** 最后一条要点至少留这么久给人看，否则刚浮上来就换场 */
const BEAT_MIN_TAIL = 1.6;

/** 相邻两条要点至少隔这么久，否则读起来像同时出现 */
const BEAT_MIN_GAP = 1.2;

/** 要点解析成「何时出现 + 写什么」并排序；少于两条整组丢弃。传 durationSec 时从后往前收住片尾 */
export function resolveBeats(
  beats: CardBeat[] | undefined,
  sentences: BeatSentence[],
  durationSec = 0,
): { text: string; at: number }[] | undefined {
  if (!beats || beats.length === 0 || sentences.length === 0) return undefined;
  const out: { text: string; at: number }[] = [];
  for (const beat of beats) {
    const at = resolveQuote(beat.quote, sentences);
    if (at === null) continue;
    out.push({ text: beat.text, at: Math.round(at * 100) / 100 });
  }
  if (out.length < 2) return undefined;
  out.sort((a, b) => a.at - b.at);

  if (durationSec > 0) {
    /* 从后往前压：每条不晚于下一条的窗口上界，也不与它挤在 BEAT_MIN_GAP 内 */
    let ceiling = durationSec - Math.min(BEAT_MIN_TAIL, durationSec * 0.25);
    for (let i = out.length - 1; i >= 0; i--) {
      const beat = out[i]!;
      if (beat.at > ceiling) beat.at = Math.round(Math.max(0, ceiling) * 100) / 100;
      ceiling = Math.min(ceiling, beat.at - BEAT_MIN_GAP);
    }
  }

  return out;
}

/** 最后一条内容出现后还留多久给人读（秒） */
export const CARD_HOLD_AFTER_LAST_SEC = 2.8;

/** 没有分时内容（只有大数字 / 一句判断）的静态卡展示秒数 */
export const CARD_STATIC_HOLD_SEC = 7;

/**
 * 离场收场总时长（秒），与 remotion/src/card-kit.tsx 的 EXIT_FADE_SEC 保持一致。
 * 不是整层一起淡：前 0.25 秒文字与玻璃板淡出，板子走后剩下的时间把压暗罩缓缓揭开，
 * 中间不会出现「半透明灰字叠在正在变亮的实拍上」的脏帧。
 */
export const CARD_EXIT_FADE_SEC = 0.55;

/**
 * 数据卡：早于上屏多久之前的要点不再「补课」（秒）。
 * 晚于上屏、或刚说完不到这个宽限的要点保留（夹到上屏时刻一起出）；更早的已经被旁白讲完，
 * 这时再随板子弹出来只会变成一屏扎堆的旧话。其他卡片从段首上屏，不存在这个问题。
 */
export const BEAT_LATE_GRACE_SEC = 0.8;

/**
 * 数据卡的要点出场时刻：上屏前早就讲过的丢掉，剩下的夹到不早于上屏时刻。
 *
 * 必须放在 resolveBeats 之后调用 —— resolveBeats 有「少于两条整组丢弃」的规则，
 * 先过滤会让「本来两条、其中一条是旧话」的卡整组消失，连该留的那条也没了。
 */
export function clampStatBeats(
  beats: { text: string; at: number }[] | undefined,
  startSec: number,
): { text: string; at: number }[] | undefined {
  if (!beats || beats.length === 0) return undefined;
  // 秒数保留两位小数，减法是浮点：7.65 - 0.8 = 6.8500000000000005，正好落在边界的要点要给一点容差
  const kept = beats.filter((beat) => beat.at >= startSec - BEAT_LATE_GRACE_SEC - 1e-6);
  if (kept.length === 0) return undefined;
  return kept.map((beat) => ({ ...beat, at: Math.max(beat.at, startSec) }));
}

/**
 * 信息卡退场时刻（段内绝对秒数）；undefined 表示一直留到段尾。
 *
 * 以前卡片从 startSec 一直挂到段落结束：旁白早讲到下一件事，面板还压着画面。
 * 现在按最后一条内容（要点 / 对比栏 / 时间线节点）出现后再留 2.8 秒，
 * 随后用 CARD_EXIT_FADE_SEC 收场（板子先淡、暗罩后揭），把画面还给实拍；
 * 没有分时内容的静态卡展示 7 秒后收。
 * 离段尾太近（不足 0.8 秒）就不做淡出，直接留到段尾，免得淡到一半被硬切。
 */
export function infoCardExitSec(input: {
  startSec: number;
  durationSec: number;
  /** 最后一条内容出现的绝对秒数；不传表示这张卡没有分时内容 */
  lastContentSec?: number;
}): number | undefined {
  const { startSec, durationSec, lastContentSec } = input;
  if (!(durationSec > 0)) return undefined;
  const timed = lastContentSec !== undefined && Number.isFinite(lastContentSec);
  const anchor = timed ? lastContentSec : startSec;
  const exit = Math.min(
    durationSec,
    Math.max(startSec, anchor) + (timed ? CARD_HOLD_AFTER_LAST_SEC : CARD_STATIC_HOLD_SEC),
  );
  if (durationSec - exit < 0.8) return undefined;
  if (exit - CARD_EXIT_FADE_SEC <= startSec + 0.2) return undefined;
  return Math.round(exit * 100) / 100;
}

/**
 * 数据卡的退场时刻：在原规则（最后一条要点出现后留 2.8 秒，静态卡展示 7 秒）之上，
 * 再保证「大数字被念完后再留 2.8 秒」，两者取较晚者。
 *
 * 只延后、不提前：大数字的时刻不是「最后一条内容出现」，而是「内容念完」。
 * 直接把它当成普通内容时刻会把静态卡的 7 秒展示压成「念完 + 2.8 秒」，
 * 引用前 2 秒上屏、4 秒才念完的卡 6.8 秒就退场，反而比原来更早。
 * baseExit 为 undefined（原规则决定留到段尾）时保持 undefined。
 */
export function statCardExitSec(input: {
  startSec: number;
  durationSec: number;
  /** 原规则算出的自然退场时刻（undefined = 留到段尾） */
  baseExit: number | undefined;
  /** 大数字被念完的绝对秒数；undefined 表示定位不到、不影响退场 */
  valueAtSec?: number;
}): number | undefined {
  const { startSec, durationSec, baseExit, valueAtSec } = input;
  if (baseExit === undefined) return undefined;
  if (valueAtSec === undefined || !Number.isFinite(valueAtSec)) return baseExit;
  const timedExit = infoCardExitSec({ startSec, durationSec, lastContentSec: valueAtSec });
  if (timedExit === undefined) return baseExit;
  return Math.max(baseExit, timedExit);
}

/** 一段最多配几张信息卡 */
export const MAX_INFO_CARDS = 3;
/** 一张信息卡至少要讲到几句台词（给了句区间时）：一句就换卡等于跟着字幕闪 */
export const MIN_INFO_CARD_SENTENCES = 2;
/** 同一段里相邻两张卡之间至少留出的纯实拍间隔（秒） */
export const CARD_WINDOW_GAP_SEC = 0.25;
/** 一张卡在窗口里最少要占的时长（秒）：够板子入场 + 0.55 秒两段退场走完 */
export const CARD_MIN_WINDOW_SEC = 1.2;

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 信息卡在段落里的出场窗口（段内绝对秒数） */
export interface InfoCardWindow {
  /** 上屏时刻：板子 / 文字从这时起入场 */
  startSec: number;
  /** 必须收场的上限：非末卡是下一张卡上屏前 CARD_WINDOW_GAP_SEC，末卡是段尾 */
  limitSec: number;
}

/** 单张卡自然想上屏的时刻：句区间首句起点与内容时机取晚者 */
function cardDesiredStart(spec: CardSpec, sentences: BeatSentence[], durationSec: number): number {
  const from = spec.fromSentence;
  const first =
    typeof from === "number" && Number.isInteger(from) && from >= 0 && from < sentences.length
      ? (sentences[from]?.start ?? 0)
      : 0;
  return Math.max(0, first, cardStartSec(spec, sentences, durationSec));
}

/**
 * 同一段多张信息卡的出场窗口：按卡片顺序排好，互不重叠，中间允许只留实拍。
 *
 * 每张卡的「想起」时刻 = max(句区间首句的起点, 卡面内容的自然时机)：
 *   - 内容时机：StatCard 等旁白念到大数字（statQuote）、CompareCard 等左栏主角第一次被提到；
 *   - 句区间：给了 fromSentence 时，卡只在讲这几句时才上屏，不提前剧透。
 * 后一张不早于前一张上屏后 CARD_MIN_WINDOW_SEC + CARD_WINDOW_GAP_SEC，保证前一张有完整的
 * 入场、停留、退场时间；段尾放不下最后一张时，从末卡往前整体挪。
 * 极短段落（连 n 个最短窗口都排不下）退回均分：每张占 total/n，张与张之间仍留 GAP。
 * 返回的 limitSec 是硬上限：非末卡必须在下一张上屏前 CARD_WINDOW_GAP_SEC 收完。
 * 段长无效（≤ 0）时不排窗口，返回空数组，由调用方回退到画到段尾。
 */
export function planInfoCardWindows(
  specs: CardSpec[],
  sentences: BeatSentence[],
  durationSec: number,
): InfoCardWindow[] {
  const n = specs.length;
  if (n === 0 || !(durationSec > 0)) return [];
  const total = durationSec;
  // 单张且没有句区间（旧数据 / 手动单卡）：完全沿用旧算法——想上屏的时刻只由内容决定，
  // 不设最短窗口，段尾放不放得下都照旧（不提前、不裁剪）
  if (n === 1 && specs[0]!.fromSentence === undefined) {
    return [{ startSec: roundTwo(Math.max(0, cardStartSec(specs[0]!, sentences, total))), limitSec: roundTwo(total) }];
  }
  const spacing = CARD_MIN_WINDOW_SEC + CARD_WINDOW_GAP_SEC;
  const latestLast = Math.max(0, total - CARD_MIN_WINDOW_SEC);
  if (total < n * spacing - CARD_WINDOW_GAP_SEC) {
    // 放不下：均分，张间仍留出 GAP
    const share = total / n;
    return specs.map((_, i) => ({
      startSec: roundTwo(i * share),
      limitSec:
        i < n - 1 ? roundTwo(Math.max(roundTwo(i * share), (i + 1) * share - CARD_WINDOW_GAP_SEC)) : roundTwo(total),
    }));
  }
  const desired = specs.map((spec) =>
    roundTwo(Math.max(0, Math.min(latestLast, cardDesiredStart(spec, sentences, total)))),
  );
  const starts = desired.slice();
  // 正向排：后一张给前一张留够最短窗口与间隔
  for (let i = 1; i < n; i++) {
    starts[i] = roundTwo(Math.max(starts[i]!, roundTwo(starts[i - 1]! + spacing)));
  }
  // 末卡顶到段尾：从后往前压
  if (starts[n - 1]! > latestLast) starts[n - 1] = latestLast;
  for (let i = n - 2; i >= 0; i--) {
    starts[i] = roundTwo(Math.max(0, Math.min(starts[i]!, roundTwo(starts[i + 1]! - spacing))));
  }
  return starts.map((start, i) => ({
    startSec: start,
    limitSec: i < n - 1 ? roundTwo(starts[i + 1]! - CARD_WINDOW_GAP_SEC) : roundTwo(total),
  }));
}

// 渲染行为变更时 +1，让旧缓存失效
// v3：信息板改为跟着内容出现，旧的空板产物不能复用
// v4：对比卡两栏摊平成 left/right、玻璃板改半透明、数字按字宽收缩 ——
//     这几处改的是渲染逻辑，数据没变，指纹不跟着动就会一直复用旧产物
// v5：v4 的产物是在 clipProps 还没转发 left/right 时渲的，两栏是空的，必须作废
// v6：数据卡的柱子改为「数值+单位」拼接，旧产物只显示一个孤立单位，必须重渲
// v7：堆叠对比卡去掉了贴在文字下沿的栏底线（观感是给正文加下划线）
// v8：比例值字号、时间线点亮节奏、卡片板高度与内边距调整，旧产物必须重渲
// v9：中文断行改用 jieba 分词，旧产物可能把「厨师」这类词拆开
// v10：片头改为「首帧即封面」——标题第 0 帧可见、素材抽帧做底、新增副标题
// v11：章节卡也改为第 0 帧完整显示；数据卡按台词提到数字再上屏
// v12：TimelineCard 节点按台词 quote 点亮，分句内按字符位置插值
// v13：信息卡按最后一条内容错峰退场（淡出），不再整段常驻
// v14：全屏卡片与兜底观点卡改用 StageBackdrop 动态图文背景（全 Remotion 场景化）
// v15：去掉满屏卡片与背景的持续推近/漂移/旋转，镜头保持静止
// v16：清单卡全屏版垂直居中，对比卡两栏入场滑动收小
// v17：要点行展开（card-kit BeatList）先撑开行高再淡入文字，不再裁出半截字
// v18：信息层退场改为分两段——文字 / 玻璃板先淡，压暗罩后揭，中间不再有发灰的双重曝光
// v19：一段实拍上可按台词先后叠多张信息卡（每张有自己的上屏 / 退场窗口），要点与时间线按窗口延后入场
// v20：片头底图提亮（不再压到近黑），旧片头缓存必须重渲，否则封面仍是暗的
// v21：观点卡（QuoteCard）题字改为逐词模糊聚焦 + 上浮，旧卡面缓存必须重渲
// v22：片头增加钩子第二拍——副标题里的数字 / 对立短语由白转主色并划出下划线（第 0 帧封面不变）
// v23：数据卡柱子改为逐根生长（标签浮入、条与数值一起从 0 填到目标值、峰值条带柔光），旧的柱状动画必须重渲
// v24：数据卡柱子上限 4→6 根；5~6 根时收紧行距与字号，旧的数据卡图层必须重渲
// v25：引文类卡支持浅色纸感主题（theme=paper）；主题进指纹，换主题必须重渲
// v26：陈述卡强调词支持手绘标注（annotation：circle 圈注 / strike 删除线）；标注方式进指纹，换标注必须重渲
// v27：数据卡支持可选图表（stat.chart：line 折线图 / pie 饼图）；图表在信息层里同样生效，故图层指纹一并升到 Lv13
// v28：时间线卡未点亮节点提高可读性；对比卡长机构名放宽到 12 字（渲染端缩字号 / 省略号兜底）；
//      数据卡大数字改等宽数字，count-up 落点对齐到台词念完前 1 帧（valueAtSec），故图层指纹一并升到 Lv14
// v29：片头钩子第二拍加强——空格分两拍的副标题也能识别钩子；钩子短语起拍放大到 1.1 倍回落钉住 + 主色柔光，
//      旧片头卡面必须重渲（第 0 帧封面仍与旧版一致）
const CARD_RENDER_VERSION = 29;

/** 只算影响画面的字段：参数不变就命中缓存 */
export function cardFingerprint(spec: CardSpec, width: number, height: number, fps: number): string {
  const payload = [
    `r${CARD_RENDER_VERSION}`,
    spec.compositionId,
    spec.title,
    spec.subtitle ?? "",
    // 封面底图只影响片头画面；来源变了（换了第一段素材）片头必须重渲
    spec.kind === "intro" ? (spec.bgSource ?? spec.bgImage ?? "") : "",
    spec.label,
    spec.handle ?? "",
    spec.accent,
    // 只有 paper 才换画面；缺省 / dark 都是原来的深色卡面，指纹一致
    spec.theme === "paper" ? "paper" : "",
    // 只有非缺省的标注方式才换画面：缺省 / underline 都是旧版手绘强调线，指纹一致
    spec.annotation === "circle" || spec.annotation === "strike" ? spec.annotation : "",
    // 只有非 standard 的动效档位才换画面：standard 与旧版逐帧一致、指纹不变，旧缓存继续命中
    spec.animationStyle === "calm" || spec.animationStyle === "lively" ? spec.animationStyle : "",
    spec.durationSec.toFixed(3),
    `${width}x${height}@${fps}`,
    /*
     * 卡片上的文案也必须进指纹。
     * 早先只有标题和时长，于是「重新生成这张卡、换个说法」会命中旧产物，
     * 表现是改了文案画面却一点没变。信息卡字段全部收进来。
     */
    JSON.stringify([
      spec.avatar ?? "",
      spec.role ?? "",
      spec.line ?? "",
      spec.compare ?? null,
      spec.timeline ?? null,
      spec.stat ?? null,
      spec.diagram ?? null,
      // 上屏时刻按这句话定位；换了出处，图层出现的时间就变了
      spec.statQuote ?? null,
      spec.diagramQuote ?? null,
      spec.beats ?? null,
      // 章节卡的序号直接画在画面中央，不参与指纹就会一直命中旧编号
      spec.chapterIndex ?? null,
      spec.chapterTotal ?? null,
    ]),
  ].join("|");
  return createHash("md5").update(payload).digest("hex").slice(0, 12);
}

export function cardSignature(transcript: Transcript, width: number, height: number): string {
  return `${transcriptFingerprint(transcript)}|${width}x${height}`;
}

/** 版式参数指纹：素材匹配时生成的卡片据此判断到确认时是否仍然有效 */
export function cardPrefsSignature(prefs?: CardPrefs | null): string {
  const json = JSON.stringify(prefs ?? null);
  // 空对象与「没选过」等价：前端回传的空 prefs 不应让刚生成的卡片作废
  return json === "{}" ? "null" : json;
}

function normalizeSpec(spec: CardSpec, cfg: AppConfig, width: number, height: number, fps: number): CardSpec {
  const palette = cardAccentPalette(cfg);
  // 人物卡标题是人名，用姓名上限；再用通用 14 字去收会把长姓名截成半个人
  const person = spec.compositionId.startsWith("PersonCard");
  const normalized: CardSpec = {
    ...spec,
    title: cleanCardText(
      spec.title,
      person ? MAX_PERSON_NAME : spec.kind === "chapter" ? MAX_CHAPTER : MAX_TITLE,
      person ? { ellipsisOnWordBreak: false } : undefined,
    ),
    ...(spec.subtitle ? { subtitle: cleanCardText(spec.subtitle, MAX_INTRO_SUBTITLE) } : {}),
    label: (spec.label ?? "").trim() || DEFAULT_LABEL[spec.kind],
    /*
     * 主色只在色板内挑。
     *
     * 右栏对照色不走这条：它是按主色算出来的冷/暖对照色，用户把主色设成冷色时
     * 算出来可能落在色板外。硬换回 palette[0] 会让左右两栏变成同一个颜色，
     * 对比卡就不再是对比了 —— 这里保留原值，只在格式明显非法时兜底。
     */
    accent: pickAccent(spec.accent, palette),
    ...(spec.rightAccent !== undefined
      ? { rightAccent: /^#[0-9a-f]{6}$/i.test(spec.rightAccent) ? spec.rightAccent : (palette[1] ?? "#3b82f6") }
      : {}),
  };
  // 主题只认 dark / paper；旧数据没有这个字段（= 深色），非法值同样清掉，不写进缓存指纹
  delete normalized.theme;
  if (spec.theme !== undefined) {
    const theme = String(spec.theme).trim().toLowerCase();
    if (theme === "dark" || theme === "paper") normalized.theme = theme;
  }
  // 手绘标注同理：只认 underline / circle / strike；缺省 underline 不写字段，非法值清掉
  delete normalized.annotation;
  if (spec.annotation !== undefined) {
    const annotation = String(spec.annotation).trim().toLowerCase();
    if (annotation === "underline" || annotation === "circle" || annotation === "strike") {
      normalized.annotation = annotation;
    }
  }
  // 动效强度档：由全局 ANIMATION_STYLE 解析后写进 spec（旧草稿没有这个字段，统一补上），
  // 参与指纹——切到 calm / lively 后旧卡片视频、静帧与信息层都不会被复用
  normalized.animationStyle = animationStyle(cfg);
  normalized.fingerprint = cardFingerprint(normalized, width, height, fps);
  return normalized;
}

interface DraftCard {
  title?: string;
  /** 片头副标题，只有 intro 用 */
  subtitle?: string;
  template?: string;
}

/** 立场文案上限：卡片按栏宽折行，这里只防极端超长 */
const MAX_STANCE = 24;
const MAX_NOTE = 22;
/** 对比卡标题上限，要容得下「A vs B：改口与沉默」这类对照结构 */
const MAX_COMPARE_TITLE = 20;
/** 人物身份常带修饰语（「美国总统·幕后头号推手」），18 字不够 */
const MAX_ROLE = 22;
/**
 * 对比卡栏名上限：机构全名常到 10~12 字（「韩国出版协会与出版学会」11 字），
 * 8 字会把机构名截成「韩国出版协会与…」。放宽到 12 字后仍由渲染端按栏宽缩字号，
 * 缩到下限还放不下才省略，不会再在数据阶段就把机构名砍断。
 */
const MAX_COMPARE_NAME = 12;
/** 人物卡姓名要容下拉丁全名（Martin Shkreli 是 15 字），截断就认不出是谁 */
const MAX_PERSON_NAME = 18;
const MAX_TIMELINE_NODES = 4;
const MAX_TIMELINE_TEXT = 16;
/** 时间标签上限 */
const MAX_TIMELINE_TIME = 10;
/** 图示卡的节点数：漏斗 3~5 级、金字塔 3~4 层、循环 3~4 环、矩阵固定 4 格 */
const DIAGRAM_LIMITS: Record<string, { min: number; max: number }> = {
  FunnelCard: { min: 3, max: 5 },
  PyramidCard: { min: 3, max: 4 },
  CycleCard: { min: 3, max: 4 },
  MatrixCard: { min: 4, max: 4 },
};
/** 图示节点的名字上限（漏斗阶段名 / 金字塔层级 / 循环环节 / 矩阵格名） */
const MAX_DIAGRAM_LABEL = 10;
/** 图示节点的说明上限 */
const MAX_DIAGRAM_TEXT = 16;
/** 数据卡最多画 6 根柱子（5 根明细 + 1 根「其他」），再多画面就挤了；超出的合并成「其他」 */
const STAT_MAX_BARS = 6;
/** 一页卡最多三条要点：再多就不叫要点，等于把字幕搬到画面上 */
const MAX_BEATS = 3;
const MAX_BEAT_TEXT = 14;
/** 定位用的台词片段上限，够长才好对上，太长说明模型在复述整句 */
const MAX_QUOTE = 24;

/** 模型给的要点：text 是画面上那一行，quote 用来定位它在第几句被讲到 */
function parseBeats(draft: DraftInfoCard, ground?: string): CardBeat[] | undefined {
  const list = (draft.beats ?? [])
    .slice(0, MAX_BEATS)
    .map((beat) => ({
      text: cleanCardText(beat?.text, MAX_BEAT_TEXT),
      quote: (beat?.quote ?? "").trim().slice(0, MAX_QUOTE),
    }))
    // 片段太短会匹配到别的句子，宁缺勿错
    .filter((beat) => beat.text && normalizeLine(beat.quote).length >= 3)
    .filter((beat) => !ground || citedBy(beat.quote, ground));
  return list.length >= 2 ? list : undefined;
}

function sideQuote(value: string | undefined): string | undefined {
  const quote = (value ?? "").trim().slice(0, MAX_QUOTE);
  return normalizeLine(quote).length >= 3 ? quote : undefined;
}

/** 头像位只接受 1 个汉字：音译名取首字会认错人，也拒绝占位符 */
export function avatarChar(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  const chars = Array.from(text);
  if (chars.length !== 1) return "";
  return /[\u4e00-\u9fa5]/.test(chars[0] as string) ? (chars[0] as string) : "";
}

/** 变体映射到基类：校验按基类走，compositionId 保留变体 id */
const VARIANT_BASE: Record<string, string> = {
  PersonCardHero: "PersonCard",
  PersonCardCompact: "PersonCard",
  CompareCardStacked: "CompareCard",
  StatCardSplit: "StatCard",
};

/** 变体 id → 组件认的 variant 名（基类没有 variant，走组件默认值） */
const VARIANT_NAME: Record<string, string> = {
  PersonCardHero: "hero",
  PersonCardCompact: "compact",
  CompareCardStacked: "stacked",
  StatCardSplit: "split",
};

/** 模型草稿转 CardSpec；模板越界或必备字段缺失就整张丢弃，不猜不补 */
export function draftInfoToSpec(
  draft: DraftInfoCard,
  accent: string,
  durationSec: number,
  paragraph: number,
  /** 色板：对比卡右栏要从里面取一个冷色，跟左栏形成对照 */
  palette: string[] = [],
  /** 传了才做溯源校验 */
  ground?: string,
): CardSpec | null {
  const template = typeof draft.template === "string" ? draft.template : "";
  if (!isTemplateFor("info", template)) return null;

  /*
   * 变体只是同一套字段换排版，字段校验完全共用。
   * 这里把 「PersonCardHero」还原成基类 「PersonCard」 再走后面的分支，
   * 不用为每个变体复制一遍校验逻辑 —— 复制出来的两份迟早会不一致。
   */
  const baseTemplate = VARIANT_BASE[template] ?? template;

  const base = {
    id: `info-${paragraph}-${template}`,
    kind: "info" as const,
    compositionId: template,
    paragraph,
    title: cleanCardText(draft.title, MAX_TITLE) || "",
    label: DEFAULT_LABEL.info,
    accent,
    durationSec,
  };

  if (baseTemplate === "PersonCard") {
    const name = cleanCardText(draft.title, MAX_PERSON_NAME, { ellipsisOnWordBreak: false });
    if (!name) return null;
    const role = cleanCardText(draft.role, MAX_ROLE);
    // 判断句要能讲完整：截到 14 字会把「…是幕后推手」砍成「…是幕后」。
    // 卡片按栏宽折行，这里只防极端超长。
    const line = cleanCardText(draft.line, MAX_STANCE);
    if (!role && !line) return null;
    if (ground && !citedBy(draft.lineQuote, ground)) return null;
    // 头像字：只接受单个汉字，其余一律留空（音译名本来就不该有字）
    const avatar = avatarChar(draft.avatar);
    // 有要点就逐条上屏代替整句判断；没有就退回静态的一句
    return {
      ...base,
      title: name,
      avatar: avatar || undefined,
      role: role || undefined,
      line: line || undefined,
      beats: parseBeats(draft, ground),
    };
  }

  if (baseTemplate === "ListCard") {
    const title = cleanCardText(draft.title, MAX_TITLE);
    // 清单卡就是一组逐条出现的要点：标题 + 至少两条要点，缺一不可
    const beats = parseBeats(draft, ground);
    if (!title || !beats) return null;
    return { ...base, title, beats };
  }

  if (baseTemplate === "CompareCard") {
    const leftName = cleanCardText(draft.left?.name, MAX_COMPARE_NAME);
    const leftStance = cleanCardText(draft.left?.stance, MAX_STANCE);
    const rightName = cleanCardText(draft.right?.name, MAX_COMPARE_NAME);
    const rightStance = cleanCardText(draft.right?.stance, MAX_STANCE);
    // 对比卡必须两边都成对，缺一边就不是对比
    if (!leftName || !leftStance || !rightName || !rightStance) return null;
    // 两栏都要有台词出处
    if (ground && !(citedBy(draft.left?.quote, ground) && citedBy(draft.right?.quote, ground))) return null;

    /*
     * 标题不能复述左右栏的人名。
     * 模型爱写「贝森特 vs 鲁比奥」当标题，而下面两栏已经各有一个同样的名字，
     * 卡片上就出现三次，看着像排版出了错。重复时直接换成概括性的说法。
     */
    const rawTitle = cleanCardText(draft.title, MAX_COMPARE_TITLE);
    const repeats = rawTitle.includes(leftName) || rawTitle.includes(rightName);
    const title = !rawTitle || repeats ? "两种反应" : rawTitle;

    return {
      ...base,
      title,
      // 右栏取与左栏相反的冷暖色，左右才是两种态度
      rightAccent: contrastAccent(palette.length > 0 ? palette : [accent], accent),
      compare: {
        left: {
          name: leftName,
          stance: leftStance,
          note: cleanCardText(draft.left?.note, MAX_NOTE) || undefined,
          quote: sideQuote(draft.left?.quote),
        },
        right: {
          name: rightName,
          stance: rightStance,
          note: cleanCardText(draft.right?.note, MAX_NOTE) || undefined,
          quote: sideQuote(draft.right?.quote),
        },
      },
    };
  }

  if (baseTemplate === "TimelineCard") {
    const seen = new Set<string>();
    const nodes = (draft.timeline ?? [])
      .slice(0, MAX_TIMELINE_NODES)
      .filter((node) => !ground || citedBy(node?.quote, ground))
      .map((node) => ({
        time: cleanCardText(node?.time, MAX_TIMELINE_TIME),
        text: cleanCardText(node?.text, MAX_TIMELINE_TEXT),
        // 合成时按它算这个节点的点亮时刻；校验没过时留空，组件走固定节奏
        quote: sideQuote(node?.quote),
      }))
      .filter((node) => node.time && node.text)
      // 同时间标签只留首个，避免时间轴读不出先后
      .filter((node) => (seen.has(node.time) ? false : (seen.add(node.time), true)));
    // 少于两个节点就构不成「先后」，退回实拍更有意义
    if (nodes.length < 2) return null;
    /*
     * 标题与任一节点重名时换成通用标题。
     * 之前重名就改用次节点，结果标题又和第二个节点一模一样；
     * 时间线卡只要一个能概括全卡的标题，节点本身已经在下面。
     */
    const draftTitle = cleanCardText(draft.title, MAX_TITLE);
    const repeatsNode = Boolean(draftTitle) && nodes.some((node) => node.text === draftTitle);
    const title = draftTitle && !repeatsNode ? draftTitle : "时间线";
    return { ...base, title, timeline: nodes };
  }

  if (baseTemplate === "StatCard") {
    /*
     * 大数字可能是数字类型：提示词要求 value 用阿拉伯数字，
     * 模型就照做给了 `"value": 3` 而不是 `"3"`。
     * cleanCardText 只认字符串，数字会被当成空值 —— 整张卡就被判「没有主数字」丢掉。
     * 数字本来就该是数字，这里转成字符串再洗。
     */
    const rawValue = typeof draft.stat?.value === "number" ? String(draft.stat.value) : draft.stat?.value;
    // 先缩写再洗：100000000 是九个字符，先 cleanCardText(…, 10) 会把更长的数字拦腰截断
    const value = cleanCardText(abbreviateNumber(String(rawValue ?? "")), 10);
    if (!value) return null;
    if (ground && !citedBy(draft.stat?.quote, ground)) return null;

    // 模型常把 bars 放在卡片顶层，两处都接住（见 DraftInfoCard.bars 的注释）
    const rawBars = draft.stat?.bars ?? draft.bars ?? [];
    /*
     * 图表（可选）：kind 只认 line / pie；points 缺省复用 bars。
     * 图表与柱子共用同一套数值清洗（parseBarValue / unitOf）与量纲校验，避免同一张卡上图表与柱子各说各话。
     */
    const rawChart = draft.stat?.chart;
    const chartKindRaw = rawChart && typeof rawChart.kind === "string" ? rawChart.kind.trim().toLowerCase() : "";
    const chartKind = chartKindRaw === "line" || chartKindRaw === "pie" ? chartKindRaw : undefined;
    const rawChartPoints = chartKind ? (Array.isArray(rawChart?.points) ? rawChart.points : rawBars) : [];
    const cleanedChartPoints = rawChartPoints
      .map((point) => ({
        label: cleanCardText(point?.label, 8) || "",
        value: parseBarValue(point?.value) ?? 0,
        hint: unitOf(cleanCardText(point?.hint, 10)) || undefined,
      }))
      .filter((point) => point.label && point.value > 0);

    const cleaned = rawBars
      .map((bar) => ({
        label: cleanCardText(bar?.label, MAX_NOTE),
        // 模型常写中文数字（七成 / 破亿），Number() 会得到 NaN 把柱子整根丢掉
        value: parseBarValue(bar?.value) ?? 0,
        // hint 可能自带数值（"32%"），剥掉后只留单位，渲染侧会拼成「数值+单位」
        hint: unitOf(cleanCardText(bar?.hint, 10)) || undefined,
      }))
      .filter((bar) => bar.label && bar.value > 0);

    /* 柱子共用一把尺子：单位不同，或量级差 100 倍以上就不画 */
    const units = [...new Set(cleaned.map((bar) => bar.hint ?? "").filter(Boolean))];
    const magnitudeOk = (() => {
      if (cleaned.length < 2) return true;
      const values = cleaned.map((bar) => Math.abs(bar.value)).filter((n) => n > 0);
      if (values.length < 2) return true;
      return Math.max(...values) / Math.min(...values) < 100;
    })();
    // 一根柱子没有对比对象，画出来只是一条满格横杠，不提供任何信息
    const comparable = cleaned.length >= 2 && units.length <= 1 && magnitudeOk;
    /*
     * 图表：折线 2~6 个点（1 个点没有趋势可画）；饼图 1~6 个点（1 个点 = 占 100% 的整圆，渲染侧支持）。
     * 先取前 6 个有效点再校验，第 7 个及以后的点不参与判定：点多不是错误，不因第 7 个离群值把整张图丢掉。
     * 单位必须完全一致：所有点都没有 hint，或所有点都写同一个单位；有单位与没单位混在一起无法同图比较。
     * 只有饼图额外要求量级差 < 100 倍（饼图比的是占比，量级悬殊时小扇区几乎不可见、易误导）；
     * 折线图纵轴按数据范围自适应，不要求零起点，允许 1000 / 5 这种真实跨度。
     */
    const chartPointsWithinLimit = cleanedChartPoints.slice(0, STAT_MAX_BARS);
    const chartUnits = [...new Set(chartPointsWithinLimit.map((p) => p.hint ?? ""))];
    const chartMagnitudeOk = (() => {
      if (chartKind !== "pie" || chartPointsWithinLimit.length < 2) return true;
      const values = chartPointsWithinLimit.map((p) => Math.abs(p.value)).filter((n) => n > 0);
      if (values.length < 2) return true;
      return Math.max(...values) / Math.min(...values) < 100;
    })();
    // 最少点数按图表类型区分：饼图单点即可（整圆），折线至少两点；与 remotion/src/StatCard.tsx 的 chartMinPoints 一致
    const chartMinPoints = chartKind === "pie" ? 1 : 2;
    const chartReady =
      chartKind !== undefined &&
      chartPointsWithinLimit.length >= chartMinPoints &&
      chartUnits.length <= 1 &&
      chartMagnitudeOk;
    const chartPointsFinal = chartReady ? chartPointsWithinLimit : undefined;

    /*
     * 最多画 STAT_MAX_BARS 根柱子。超出的不是直接丢掉 —— 那样旁白念了 8 个数、
     * 画面只有 6 根，剩下两项既没画出来也没交代去哪了，数据卡的可信度就没了。
     *
     * 留前 STAT_MAX_BARS-1 根明细，最后一根放合并后的「其他」：尾部各项之和。
     * 不把最后一根本身也算进「其他」，否则那根真实数据会莫名消失。
     * 只剩一项时沿用该项原名，所以正好 STAT_MAX_BARS 根时全部按明细展示、不生成「其他」。
     */
    const detailCount = STAT_MAX_BARS - 1;
    // 量纲对不齐就整组不要：合并成「其他」只会把人和元加在一起，错得更离谱
    const kept = comparable ? cleaned.slice(0, detailCount) : [];
    const rest = comparable ? cleaned.slice(detailCount) : [];
    if (rest.length > 0) {
      const sum = rest.reduce((acc, bar) => acc + bar.value, 0);
      kept.push({
        // 合并项的条数写进 label：hint 是拼在数值后面的单位，写「2 项合计」会变成「102 项合计」
        label: rest.length === 1 ? (rest[0]?.label ?? "其他") : `其他（${rest.length} 项）`,
        value: sum,
        hint: units[0] || undefined,
      });
    }

    /*
     * 标题和大数字不能是同一个词。
     *
     * 模型经常把 title 写成跟 stat.value 一模一样的短语（「日活破亿」配「日活破亿」），
     * 上屏就是标题一行、下面再放一遍超大号的同样四个字 —— 一屏说两遍，等于没说。
     * 撞上了就只留大数字：数字本身已经是最强的信息，标题这时是纯冗余。
     */
    const rawTitle = cleanCardText(draft.title, MAX_TITLE);
    const titleEchoesValue = Boolean(rawTitle) && normalizeLine(rawTitle) === normalizeLine(value);
    const draftTitle = rawTitle && !titleEchoesValue ? rawTitle : undefined;

    /*
     * 要点也不能重复大数字。
     *
     * 大数字「日活破亿」配要点「日活破亿不收会员费」时，观众先读到一遍大字，
     * 紧接着又读一遍同样的开头，第二遍读到一半才出现新信息 —— 那半行是白占的。
     * 把与大数字开头重复的那条丢掉，剩下两条仍然构成「要点」。
     */
    const deduped = parseBeats(draft, ground)?.filter(
      (beat) => !normalizeLine(beat.text).startsWith(normalizeLine(value)),
    );

    /*
     * 纯数字型的大数字必须带说明。
     *
     * 「七成」「35%」这种 value 自己说不清是什么的七成 —— 观众看到的第一眼
     * 只有一个大号百分数，caption 空着就等于让人猜。而「日活破亿」这类
     * 自带主语的 value 不需要。
     * 模型没给 caption 时，把 note 的第一句挪上来顶上，总比空着强。
     */
    const needsCaption = /^[\d.]+%?[万亿千百十]?[成倍]?$|^[零一二三四五六七八九十百千万亿两]+[成倍]$/.test(
      value.trim(),
    );
    // 同 bars，模型也常把 caption 提到卡片顶层
    const rawCaption = cleanCardText(draft.stat?.caption ?? draft.caption, MAX_NOTE);
    const rawNote = cleanCardText(draft.stat?.note, MAX_NOTE);
    /* 省略号会被 stripTailPunct 剥掉，洗之前先记下是不是残句 */
    const rawNoteIsFragment = /[…]\s*$|\.\.\.\s*$/.test(String(draft.stat?.note ?? "").trim());

    /*
     * caption 从 note 里借过来时，note 要把借走的还回去。
     *
     * 否则「七成」下面先是 caption「用户来自下沉市场」，
     * 紧接着 note 又来一遍「用户来自下沉市场，消费力有限」—— 同一句话隔两行说两次。
     * 借走第一句后 note 只留剩下的；剩下没有内容就不显示了。
     */
    const borrowed =
      !rawCaption && needsCaption && rawNote ? rawNote.split(/[，,。；;]/)[0]?.slice(0, MAX_NOTE) : undefined;
    const caption = rawCaption || borrowed || undefined;
    const noteRest = borrowed
      ? rawNote
          .slice(borrowed.length)
          .replace(/^[，,。；;]+/, "")
          .trim()
      : rawNote;

    /* 要点不与 caption 重复；caption 是数字的注解且位置更靠上，要点让位 */
    const captionKey = caption ? normalizeLine(caption) : "";
    const beatsKept = deduped?.filter((beat) => {
      if (!captionKey) return true;
      return !sameSaying(captionKey, normalizeLine(beat.text));
    });

    /*
     * note 不能是要点里的半截话。
     *
     * 模型常把 note 写成某个要点的片段：大数字「3秒」下面单起一行「一个反转」，
     * 而要点已经有一整条「三秒一个反转」—— 同一件事说两遍，还只说了半句，
     * 单看这行根本不知道「一个反转」承接的是什么。
     * 要点已经说全了，note 再重复半句就是噪音，丢掉。
     */
    /*
     * note 不能只是把某根柱子翻译成一句话。
     *
     * 「全球AI芯片总产量只有35到45吉瓦」紧挨着柱状图的「全球AI芯片 45吉瓦」，
     * 卡面上同一组数字隔两行说两次。note 里出现柱子已经画出的数字就丢掉；
     * 讲代价、对比、成因的 note 用的是别的数，不受影响。
     */
    const noteNumbers = (noteRest.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => n.replace(/\.0+$/, ""));
    /*
     * 只认「数值 + 单位」都撞上的复述：柱子「3 家」和 note「3 个月前」
     * 不是同一件事，只比数字会把有用的说明误删。
     */
    const noteEchoesBars = noteNumbers.some((n) => {
      const bar = kept.find((entry) => String(Math.abs(entry.value)) === n);
      if (!bar) return false;
      const unit = bar.hint ?? "";
      // 没有单位就判断不了「数值 + 单位」是否复述，别用一个数字误删有用的 note
      if (!unit) return false;
      return new RegExp(`${escapeRe(n)}\\s*${escapeRe(unit)}`).test(noteRest);
    });

    /* 以省略号收尾的 note 是残句，直接丢掉 */
    const noteKept =
      noteRest &&
      !rawNoteIsFragment &&
      !noteEchoesBars &&
      !(
        Array.from(noteRest).length <= 8 &&
        (beatsKept ?? []).some((beat) => normalizeLine(beat.text).includes(normalizeLine(noteRest)))
      )
        ? noteRest
        : undefined;

    /* note 已说完整的要点整条丢掉；只丢高度重合的，概括与细节不算重复 */
    const noteKey = noteKept ? normalizeLine(noteKept) : "";
    const beatsFinal = noteKey
      ? beatsKept?.filter((beat) => !sameSaying(noteKey, normalizeLine(beat.text)))
      : beatsKept;

    /* 标题兜底顺序：模型标题 → caption → 大数字；借 caption 时要清掉 stat.caption */
    const borrowedTitle = !draftTitle && caption ? caption : undefined;
    // 标题原本就和大数字同词时，别再兜底回大数字，否则又变成一屏说两遍
    const title = draftTitle ?? borrowedTitle ?? (needsCaption || titleEchoesValue ? undefined : value);

    return {
      ...base,
      // 始终覆盖 base 里的原始标题：去重后 title 为 undefined 时必须真的清空
      title: title ?? "",
      // 主数字的台词出处：合成阶段据此算这张卡什么时候上屏
      statQuote: sideQuote(draft.stat?.quote),
      stat: {
        value,
        caption: borrowedTitle ? undefined : caption,
        note: noteKept,
        bars: kept.length > 0 ? kept : undefined,
        chart: chartPointsFinal ? { kind: chartKind!, points: chartPointsFinal } : undefined,
      },
      // 少于两条就整组不要，与 parseBeats 的既有规则保持一致
      beats: beatsFinal && beatsFinal.length >= 2 ? beatsFinal : undefined,
    };
  }

  /*
   * 图示卡（漏斗 / 金字塔 / 循环 / 矩阵）：同一套 diagram 节点字段，只是排法不同，
   * 所以四种模板共用下面这段校验 —— 节点数的上下限按模板查 DIAGRAM_LIMITS。
   */
  if (baseTemplate in DIAGRAM_LIMITS) {
    const limits = DIAGRAM_LIMITS[baseTemplate]!;
    const seen = new Set<string>();
    const nodes = (Array.isArray(draft.diagram) ? draft.diagram : [])
      .slice(0, limits.max)
      .map((node) => ({
        label: cleanCardText(typeof node?.label === "string" ? node.label : "", MAX_DIAGRAM_LABEL),
        text: cleanCardText(typeof node?.text === "string" ? node.text : "", MAX_DIAGRAM_TEXT),
        quote: sideQuote(typeof node?.quote === "string" ? node.quote : undefined),
      }))
      .filter((node) => node.label)
      // 同名节点只留第一个，避免漏斗 / 金字塔里出现两个一样的阶段
      .filter((node) => (seen.has(node.label) ? false : (seen.add(node.label), true)))
      .map((node) => ({
        label: node.label,
        text: node.text || undefined,
        // 节点没写出处时整卡出处兜底；两者都没有就留空，组件走固定节奏
        quote: node.quote ?? sideQuote(draft.diagramQuote),
      }));
    // 节点数不足就构不成这张图：漏斗 < 3 级不像漏斗、矩阵必须 4 格
    if (nodes.length < limits.min) return null;
    // 有 ground（生成阶段）时每个节点必须有可溯源出处，与其它模板一致
    if (ground && !nodes.every((node) => citedBy(node.quote, ground))) return null;
    const draftTitle = cleanCardText(draft.title, MAX_TITLE);
    const repeats = Boolean(draftTitle) && nodes.some((node) => node.label === draftTitle);
    return {
      ...base,
      title: draftTitle && !repeats ? draftTitle : "",
      diagram: nodes,
    };
  }

  return null;
}

/**
 * 跨段去重用的主题键。不能返回空串：空串会让 includes("") 恒真，后面每段都被跳过。
 *
 * 对比卡用左右两侧而不是标题：标题容易被写成「两种反应」这类空话，
 * 真正区分两张卡的是它比的是谁。标题重复由 cardTitleKey 单独兜。
 */
export function cardTopicKey(spec: CardSpec): string {
  if (spec.compare) return `${spec.compare.left.name} vs ${spec.compare.right.name}`;
  const title = (spec.title ?? "").trim();
  if (title) return title;
  if (spec.stat) return [spec.stat.caption, spec.stat.value].filter(Boolean).join(" · ");
  return "";
}

/** 上屏标题，用来拦住两张同名的卡 */
export function cardTitleKey(spec: CardSpec): string {
  return normalizeLine((spec.title ?? "").trim());
}

/**
 * 字幕关键词联动：把卡片上跟着旁白出现的要点 / 对比栏 / 时间线 / 大数字的
 * 台词出处抽成待高亮关键词。长句里已包含更短关键词时只留短的
 * （例如 statQuote 里含大数字 value，只高亮数字本身）。
 */
export function cardHighlightPatterns(spec: CardSpec): string[] {
  const raw: string[] = [];
  if (spec.stat?.value) raw.push(spec.stat.value);
  if (spec.statQuote) raw.push(spec.statQuote);
  for (const beat of spec.beats ?? []) raw.push(beat.quote);
  if (spec.compare) raw.push(spec.compare.left.quote ?? "", spec.compare.right.quote ?? "");
  for (const node of spec.timeline ?? []) if (node.quote) raw.push(node.quote);

  const items = [...new Set(raw.map((value) => value.trim()).filter(Boolean))]
    .map((value) => ({ raw: value, norm: normalizeLine(value) }))
    .filter((item) => item.norm.length >= 2);
  const kept = items.filter(
    (item) =>
      !items.some((other) => other !== item && other.norm.length < item.norm.length && item.norm.includes(other.norm)),
  );
  return kept.sort((a, b) => b.norm.length - a.norm.length).map((item) => item.raw);
}

interface DraftChapters {
  style?: string;
  intro?: DraftCard;
  chapters?: { paragraph?: number; title?: string; template?: string }[];
  outro?: DraftCard;
  /** 信息卡：模型自己判断哪段配哪张 */
  infoCards?: DraftInfoCard[];
}

/** 模型给出的信息卡草稿，字段全是 unknown，落库前统一校验 */
export interface DraftInfoCard {
  paragraph?: number;
  template?: string;
  title?: string;
  /** PersonCard：头像位上的 1 个汉字，音译名留空 */
  avatar?: string;
  role?: string;
  line?: string;
  /** line 的台词出处 */
  lineQuote?: string;
  left?: { name?: string; stance?: string; note?: string; quote?: string };
  right?: { name?: string; stance?: string; note?: string; quote?: string };
  /** 台词出处 */
  timeline?: { time?: string; text?: string; quote?: string }[];
  /** 逐条上屏的要点：text 上屏，quote 定位它在第几句被讲到 */
  beats?: { text?: string; quote?: string }[];
  stat?: {
    /** 声明成 unknown：模型按「阿拉伯数字」的要求会直接给数字 3，不是字符串 "3" */
    value?: unknown;
    caption?: string;
    note?: string;
    /** 台词出处 */
    quote?: string;
    /** 柱子 value 声明为 unknown：模型会给字符串或数字，统一交给 parseBarValue */
    bars?: { label?: string; value?: unknown; hint?: string }[];
    /** 可选图表：折线图（看趋势）/ 饼图（看构成）；points 缺省复用 bars */
    chart?: { kind?: unknown; points?: { label?: string; value?: unknown; hint?: string }[] };
  };
  /** 模型常把 bars / caption 放在卡片顶层，两处都接住 */
  caption?: string;
  bars?: { label?: string; value?: unknown; hint?: string }[];
  /**
   * 图示卡（Funnel / Pyramid / Cycle / Matrix）的节点列表与整卡台词出处。
   * 节点顺序即视觉顺序：漏斗从上到下、金字塔从顶到底（模型按从顶到底给）、循环顺时针、矩阵 2×2。
   */
  diagram?: { label?: unknown; text?: unknown; quote?: unknown }[];
  diagramQuote?: string;
}

function templateList(kind: CardKind): string {
  return CARD_TEMPLATES[kind].map((template) => `${template.id}（${template.name}：${template.hint}）`).join(" / ");
}

/** 取台词正文，兼容 contents: string[] 与 content: string 两种结构 */
export function dialogueText(dialogue: { contents?: string[]; content?: string }): string {
  if (Array.isArray(dialogue.contents)) return dialogue.contents.join("");
  return typeof dialogue.content === "string" ? dialogue.content : "";
}

/** 整篇台词，用于片头标题的「翻倍」降级校验 */
export function transcriptText(transcript: Transcript): string {
  return transcript.paragraphs.map((paragraph) => (paragraph.dialogues ?? []).map(dialogueText).join(" ")).join(" ");
}

function buildPrompt(
  transcript: Transcript,
  chapterLimit: number,
  template: string,
  chapterEligible?: Set<number>,
  audio?: AudioManifest | null,
): string {
  const lines = transcript.paragraphs.map((paragraph, index) => {
    const first = dialogueText(paragraph.dialogues[0] ?? {});
    const paragraphNo = index + 1;
    const seconds = audio?.paragraphs.find((entry) => entry.index === paragraphNo)?.duration;
    const duration =
      typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? `（约 ${Math.round(seconds)} 秒）` : "";
    const eligible = chapterEligible?.has(paragraphNo) ? " 【可插章节卡】" : "";
    return `第 ${paragraphNo} 段${duration} · 主题：${paragraph.description || "无"} · 首句：${first}${eligible}`;
  });

  const shape: Record<string, unknown> = {
    style: "一句话风格说明",
    intro: { title: "...", subtitle: "...", template: "TitleCard" },
    chapters: [{ paragraph: 2, title: "...", template: "ChapterCard" }],
    outro: { title: "...", template: "OutroCard" },
  };

  return applyPromptVars(template, {
    TITLE: transcript.title,
    PARAGRAPHS: lines.join("\n"),
    CHAPTER_LIMIT: String(chapterLimit),
    INTRO_TEMPLATES: templateList("intro"),
    CHAPTER_TEMPLATES: templateList("chapter"),
    OUTRO_TEMPLATES: templateList("outro"),
    SHAPE: JSON.stringify(shape),
  });
}

async function pickAccentByVision(
  ctx: TaskContext,
  material: MaterialManifest | null,
  palette: string[],
  cfg: AppConfig,
  prompts: CardPrompts,
): Promise<string | null> {
  if (!bool(cfg.VISION_SELECT, true)) return null;

  const images = (material?.items ?? [])
    .flatMap((item) => [item.imageUrl, ...(item.shots ?? []).map((shot) => shot.imageUrl)])
    .filter((url): url is string => typeof url === "string" && url.startsWith("http"))
    .slice(0, 2);
  if (images.length === 0) return null;

  try {
    const text = await chat(prompts.accentSystem, applyPromptVars(prompts.accentUser, { PALETTE: palette.join(" ") }), {
      images,
      json: true,
      temperature: 0.4,
      retries: 0,
      signal: ctx.signal,
    });
    const json = extractJsonObject(text);
    const raw = json ? (JSON.parse(json) as { accent?: string; reason?: string }) : null;
    const wanted = typeof raw?.accent === "string" ? raw.accent.trim().toLowerCase() : "";
    const hit = palette.find((color) => color.toLowerCase() === wanted);
    if (!hit) return null;
    ctx.log(
      logText("accentFromFrame", {
        accent: hit,
        note: raw?.reason
          ? { zh: `（${cleanCardText(raw.reason, 12)}）`, en: ` (${cleanCardText(raw.reason, 12)})` }
          : "",
      }),
    );
    return hit;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    ctx.log(logText("accentVisionFailed", { reason: error instanceof Error ? error.message : String(error) }), "warn");
    return null;
  }
}

/** AI 失败或超时时的兜底清单 */
function fallbackManifest(
  cfg: AppConfig,
  transcript: Transcript,
  audio: AudioManifest | null,
  width: number,
  height: number,
  fps: number,
  prefs?: CardPrefs | null,
): CardManifest {
  const items: CardSpec[] = [];
  const palette = cardAccentPalette(cfg);
  const accent = manualAccent(prefs, palette) ?? palette[0] ?? "#ff5a3c";
  const plan = cardPlan(cfg, transcript.paragraphs.length, prefs ?? {});

  if (plan.introSec > 0) {
    items.push(
      normalizeSpec(
        {
          id: "intro",
          kind: "intro",
          compositionId: defaultTemplate("intro"),
          title: transcript.title,
          subtitle: introSubtitle(transcript, transcript.title),
          label: DEFAULT_LABEL.intro,
          accent,
          durationSec: plan.introSec,
        },
        cfg,
        width,
        height,
        fps,
      ),
    );
  }

  if (plan.chapterSec > 0) {
    for (const paragraph of chapterParagraphs(audio, transcript.paragraphs.length)) {
      const source = transcript.paragraphs[paragraph - 1];
      if (!source) continue;
      const first = source.dialogues[0]?.contents[0] ?? source.description ?? "";
      items.push(
        normalizeSpec(
          {
            id: `chapter-${paragraph}`,
            kind: "chapter",
            compositionId: defaultTemplate("chapter"),
            paragraph,
            title: first,
            label: `${DEFAULT_LABEL.chapter}`,
            accent,
            durationSec: plan.chapterSec,
          },
          cfg,
          width,
          height,
          fps,
        ),
      );
    }
  }

  const outroSec = plan.outroSec;
  if (outroSec > 0) {
    items.push(
      normalizeSpec(
        {
          id: "outro",
          kind: "outro",
          compositionId: defaultTemplate("outro"),
          title: (cfg.OUTRO_TITLE ?? "").trim() || "关注我，下期见",
          label: DEFAULT_LABEL.outro,
          handle: (cfg.OUTRO_HANDLE ?? "").trim() || undefined,
          accent,
          durationSec: outroSec,
        },
        cfg,
        width,
        height,
        fps,
      ),
    );
  }

  return {
    items: numberChapters(items, width, height, fps),
    style: "内置模板",
    signature: cardSignature(transcript, width, height),
  };
}

/** 按内置模板补建指定类型（wanted 只放真正缺的类型），规则与 fallbackManifest 一致 */
export function buildCards(
  cfg: AppConfig,
  transcript: Transcript,
  wanted: Iterable<CardKind>,
  secs: Partial<Record<CardKind, number>>,
  accent: string,
  width: number,
  height: number,
  fps: number,
): CardSpec[] {
  const want = new Set(wanted);
  const items: CardSpec[] = [];
  const push = (spec: CardSpec) => items.push(normalizeSpec(spec, cfg, width, height, fps));

  if (want.has("intro")) {
    push({
      id: "intro",
      kind: "intro",
      compositionId: defaultTemplate("intro"),
      title: transcript.title,
      subtitle: introSubtitle(transcript, transcript.title),
      label: DEFAULT_LABEL.intro,
      accent,
      durationSec: secs.intro ?? 0,
    });
  }

  // 章节卡插在段落之间：第 1 段前面不放，最多 MAX_CHAPTER_CARDS 张
  if (want.has("chapter")) {
    const limit = Math.max(0, Math.min(transcript.paragraphs.length - 1, MAX_CHAPTER_CARDS));
    transcript.paragraphs.slice(1, limit + 1).forEach((paragraph, offset) => {
      const index = offset + 2;
      push({
        id: `chapter-${index}`,
        kind: "chapter",
        compositionId: defaultTemplate("chapter"),
        paragraph: index,
        title: paragraph.dialogues[0]?.contents[0] ?? paragraph.description ?? "",
        label: DEFAULT_LABEL.chapter,
        accent,
        durationSec: secs.chapter ?? 0,
      });
    });
  }

  if (want.has("outro")) {
    push({
      id: "outro",
      kind: "outro",
      compositionId: defaultTemplate("outro"),
      title: (cfg.OUTRO_TITLE ?? "").trim() || "关注我，下期见",
      label: DEFAULT_LABEL.outro,
      handle: (cfg.OUTRO_HANDLE ?? "").trim() || undefined,
      accent,
      durationSec: secs.outro ?? 0,
    });
  }

  return numberChapters(items, width, height, fps);
}

/** 一次 LLM 调用产出整份清单，失败退回内置模板，不阻塞流水线 */
export async function runCardsStage(
  ctx: TaskContext,
  transcript: Transcript,
  audio: AudioManifest | null,
  material: MaterialManifest | null,
  prefs?: CardPrefs | null,
): Promise<CardManifest> {
  const cfg = loadConfig();
  const { width, height, fps } = ctx.options;
  const palette = cardAccentPalette(cfg);
  const paragraphs = transcript.paragraphs.length;
  // 太短的段落不插章节卡：2 秒过场卡会把 7、8 秒的段落切掉三分之一
  const eligibleChapters = new Set(chapterParagraphs(audio, paragraphs));
  const chapterLimit = eligibleChapters.size;

  const plan = cardPlan(cfg, paragraphs, prefs ?? {});
  const chapterSec = chapterLimit > 0 ? plan.chapterSec : 0;
  const aiChapterLimit = Math.min(chapterLimit, MAX_AI_CHAPTER_CARDS);
  const fallback = fallbackManifest(cfg, transcript, audio, width, height, fps, prefs);
  fallback.prefsSignature = cardPrefsSignature(prefs);

  /** 片头有可用素材时抽一帧当封面底图；没有就保持纯设计底 */
  const withCover = async (items: CardSpec[]): Promise<CardSpec[]> => {
    const intro = items.find((item) => item.kind === "intro");
    if (intro && material) await attachIntroBackdrop(intro, material, width, height, fps);
    return items;
  };

  if (plan.introSec === 0 && chapterSec === 0 && plan.outroSec === 0) {
    ctx.log(logText("noCardTypes"), "warn");
    await withCover(fallback.items);
    return fallback;
  }

  ctx.markStage("cards", "running", stageText("designingCards"));
  ctx.log(logText("aiDrafting"));

  const prompts = loadCardPrompts();

  // 手动点过配色就用它，否则交给视觉模型，再不行用色板第一个
  const manual = manualAccent(prefs, palette);
  if (manual) ctx.log(logText("accentManual", { accent: manual }));
  const accent = manual ?? (await pickAccentByVision(ctx, material, palette, cfg, prompts)) ?? palette[0] ?? "#ff5a3c";

  let draft: DraftChapters | null = null;
  try {
    const text = await chat(
      prompts.chaptersSystem,
      buildPrompt(transcript, aiChapterLimit, prompts.chaptersUser, eligibleChapters, audio),
      {
        json: true,
        temperature: 0.8,
        signal: ctx.signal,
      },
    );
    const json = extractJsonObject(text);
    draft = json ? (JSON.parse(json) as DraftChapters) : null;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    ctx.log(logText("aiDraftFailed", { reason: error instanceof Error ? error.message : String(error) }), "warn");
  }

  if (!draft) {
    await withCover(fallback.items);
    return fallback;
  }

  const items: CardSpec[] = [];
  const introSec = plan.introSec;
  if (introSec > 0) {
    // 模型可能把 title 写成数字；先收成字符串，introSubtitle 才不会被它弄崩
    const rawIntroTitle = typeof draft.intro?.title === "string" ? draft.intro.title : "";
    const introTitle = softenGrowthClaim(
      cleanCardText(rawIntroTitle, MAX_TITLE) || transcript.title,
      transcriptText(transcript),
    );
    items.push(
      normalizeSpec(
        {
          id: "intro",
          kind: "intro",
          compositionId: isTemplateFor("intro", draft.intro?.template)
            ? draft.intro.template
            : defaultTemplate("intro"),
          title: introTitle,
          subtitle: cleanCardText(draft.intro?.subtitle, MAX_INTRO_SUBTITLE) || introSubtitle(transcript, introTitle),
          label: DEFAULT_LABEL.intro,
          accent,
          durationSec: introSec,
        },
        cfg,
        width,
        height,
        fps,
      ),
    );
  }

  if (chapterSec > 0) {
    const seen = new Set<number>();
    /*
     * 模型给了 chapters 字段（哪怕是空数组）就尊重它的判断：
     * 空数组 = 这段内容没有需要标出的转折，不再退回每段一张。
     * 只有字段整个缺失（模型输出不规范）才用兜底清单，避免章节卡全丢。
     */
    const hasChapterField = Array.isArray(draft.chapters);
    const drafts = (Array.isArray(draft.chapters) ? draft.chapters : []).slice(0, aiChapterLimit);
    for (const entry of drafts) {
      const paragraph = Number(entry?.paragraph);
      if (!Number.isFinite(paragraph) || paragraph < 2 || paragraph > paragraphs) continue;
      if (!eligibleChapters.has(paragraph)) continue;
      if (seen.has(paragraph)) continue;
      const paragraphBody = transcript.paragraphs[paragraph - 1]?.dialogues.map(dialogueText).join(" ") ?? "";
      const title = softenGrowthClaim(cleanCardText(entry?.title, MAX_CHAPTER), paragraphBody);
      if (!title) continue;
      seen.add(paragraph);
      items.push(
        normalizeSpec(
          {
            id: `chapter-${paragraph}`,
            kind: "chapter",
            compositionId: isTemplateFor("chapter", entry?.template) ? entry.template : defaultTemplate("chapter"),
            paragraph,
            title,
            label: DEFAULT_LABEL.chapter,
            accent,
            durationSec: chapterSec,
          },
          cfg,
          width,
          height,
          fps,
        ),
      );
    }

    // 只有模型根本没给 chapters 字段时才退回兜底清单
    if (!hasChapterField) {
      for (const item of fallback.items) {
        if (item.kind === "chapter") items.push(item);
      }
    }
  }

  const outroSec = plan.outroSec;
  if (outroSec > 0) {
    items.push(
      normalizeSpec(
        {
          id: "outro",
          kind: "outro",
          compositionId: isTemplateFor("outro", draft.outro?.template)
            ? draft.outro.template
            : defaultTemplate("outro"),
          title: (cfg.OUTRO_TITLE ?? "").trim() || draft.outro?.title || "关注我，下期见",
          label: DEFAULT_LABEL.outro,
          handle: (cfg.OUTRO_HANDLE ?? "").trim() || undefined,
          accent,
          durationSec: outroSec,
        },
        cfg,
        width,
        height,
        fps,
      ),
    );
  }

  // 信息卡不在这里生成：它和实拍一样是「素材」，由用户在素材页逐段指定，
  // 结果挂在 material.items[].infoCards 上（一段可按台词先后叠多张）。版式阶段只管片头/章节/片尾。

  const style = cleanCardText(draft.style, 24) || "AI 定制";
  const numbered = await withCover(numberChapters(items, width, height, fps));
  ctx.log(logText("cardsGenerated", { n: numbered.length, style }));
  for (const item of numbered) {
    const where = item.paragraph ? `第 ${item.paragraph} 段` : item.kind === "intro" ? "片头" : "片尾";
    ctx.log(`  ${where}：${item.title}（${item.durationSec}s · ${item.compositionId}）`);
  }

  return {
    items: numbered,
    style,
    signature: cardSignature(transcript, width, height),
    prefsSignature: cardPrefsSignature(prefs),
  };
}

export async function rewriteCardTitle(
  ctx: TaskContext,
  transcript: Transcript,
  spec: CardSpec,
  used: string[],
): Promise<string | null> {
  const paragraph = spec.paragraph ? transcript.paragraphs[spec.paragraph - 1] : undefined;
  const context = paragraph
    ? `这一段主题：${paragraph.description || "无"}\n这一段首句：${paragraph.dialogues[0]?.contents[0] ?? ""}`
    : `视频标题：${transcript.title}`;

  const prompts = loadCardPrompts();
  const user = applyPromptVars(prompts.rewriteTitleUser, {
    CONTEXT: context,
    CARD_TYPE: spec.kind === "chapter" ? "章节卡" : spec.kind === "intro" ? "片头" : "片尾",
    TITLE: spec.title,
    USED_TITLES: used.length > 0 ? `已经用过的标题（必须避开）：${used.join(" / ")}` : "",
    LENGTH_HINT: spec.kind === "chapter" ? "4-10 字的章节名" : "不超过 10 字的钩子",
  })
    .split("\n")
    .filter(Boolean)
    .join("\n");

  try {
    const text = await chat(prompts.rewriteTitleSystem, user, {
      json: true,
      temperature: 1,
      signal: ctx.signal,
      retries: 1,
    });
    const json = extractJsonObject(text);
    const title = cleanCardText(json ? (JSON.parse(json) as { title?: string }).title : "", MAX_CHAPTER);
    if (title && !used.includes(title)) {
      ctx.log(logText("rewriteTitle", { title }));
      return title;
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    ctx.log(logText("rewriteFailed", { reason: error instanceof Error ? error.message : String(error) }), "warn");
  }

  return null;
}

export function nextAccent(spec: CardSpec, cfg: AppConfig = loadConfig()): string {
  const palette = cardAccentPalette(cfg);
  const index = palette.indexOf(spec.accent);
  return palette[(index + 1) % palette.length] ?? palette[0] ?? "#ff5a3c";
}

export function normalizeCard(spec: CardSpec, cfg: AppConfig, width: number, height: number, fps: number): CardSpec {
  return normalizeSpec(spec, cfg, width, height, fps);
}

/** 原地补齐章节卡序号，供从磁盘读回的旧清单使用 */
export function fillChapterNumbers(items: CardSpec[], width: number, height: number, fps: number): CardSpec[] {
  return numberChapters(items, width, height, fps);
}

/** 文件名带指纹：改了参数就不会复用旧产物 */
export function cardFiles(workspace: string, spec: CardSpec): { video: string; still: string } {
  const dir = path.join(workspace, "cards");
  const base = `${spec.id}-${spec.fingerprint ?? "raw"}`;
  return { video: path.join(dir, `${base}.mp4`), still: path.join(dir, `${base}.png`) };
}

/** 章节卡的「第几张 / 共几张」，用 numberChapters 回填的值 */
function chapterIndex(spec: CardSpec): number {
  return spec.chapterIndex ?? spec.paragraph ?? 1;
}

function chapterTotal(spec: CardSpec, total: number): number {
  if (spec.kind !== "chapter") return total;
  return spec.chapterTotal ?? Math.max(total, spec.paragraph ?? 1);
}

/** 信息卡专属字段的渲染参数，视频与静帧共用 */
interface InfoCardProps {
  avatar?: string;
  role?: string;
  line?: string;
  rightAccent?: string;
  /** CompareCard 的左右两栏。组件签名是平铺的 left / right，不是嵌套的 compare */
  left?: unknown;
  right?: unknown;
  timeline?: unknown;
  stat?: unknown;
  diagram?: unknown;
  bgImage?: string;
  /** 排版变体；从 compositionId 推导，组件只认 variant */
  variant?: string;
  /** 引文类卡主题：paper 浅色纸感；缺省 = 深色光晕 */
  theme?: string;
  /** StatementCard 手绘标注：underline 缺省 / circle / strike */
  annotation?: string;
  /** 动效强度档：calm / standard / lively；缺省按全局 ANIMATION_STYLE */
  animationStyle?: string;
  /** 透明信息层紧凑版式 */
  compact?: boolean;
}

/**
 * 渲染时实际生效的动效档位：spec 上已由 normalizeCard 写入全局档位；
 * 旧任务读回的 spec 可能没有该字段，兜底回落到当前全局设置，保证切换档位后旧任务也生效。
 */
function specAnimationStyle(spec: CardSpec): string {
  return spec.animationStyle ?? animationStyle(loadConfig());
}

/** 信息卡专属字段摊平成渲染参数，视频与静帧共用 */
function infoCardProps(spec: CardSpec): InfoCardProps {
  const out: InfoCardProps = {};
  // compositionId 是白名单里的变体 id，组件需要的是 variant 名
  const variant = VARIANT_NAME[spec.compositionId];
  if (variant) out.variant = variant;
  if (spec.avatar !== undefined) out.avatar = spec.avatar;
  if (spec.role !== undefined) out.role = spec.role;
  if (spec.line !== undefined) out.line = spec.line;
  if (spec.rightAccent !== undefined) out.rightAccent = spec.rightAccent;
  /* 对比卡两栏摊平成 left / right：CompareCard 的组件签名是平铺的 */
  if (spec.compare) {
    out.left = spec.compare.left;
    out.right = spec.compare.right;
  }
  if (spec.timeline !== undefined) out.timeline = spec.timeline;
  if (spec.stat !== undefined) out.stat = spec.stat;
  if (spec.diagram !== undefined) out.diagram = spec.diagram;
  if (spec.bgImage !== undefined) out.bgImage = spec.bgImage;
  if (spec.theme !== undefined) out.theme = spec.theme;
  if (spec.annotation !== undefined) out.annotation = spec.annotation;
  if (spec.compact) out.compact = true;
  out.animationStyle = specAnimationStyle(spec);
  return out;
}

/** 两栏最晚隔这么久出现，避免一栏等到段落快结束才亮 */
const COMPARE_MAX_SPAN = 6;

/** 后出现的一栏至少要留这么久给人读，否则等于没出现 */
const COMPARE_MIN_TAIL = 5;

/** 对比卡两栏各自的出现时刻；只对上一栏时另一栏错开 0.4 秒，别同时砸出来 */
export function compareTimes(
  compare: CardSpec["compare"],
  sentences: BeatSentence[],
  /** 本段时长：用来收住「一栏等到片尾才亮」的极端情况 */
  durationSec = 0,
): { left: number; right: number } | undefined {
  if (!compare || sentences.length === 0) return undefined;
  const left = resolveQuote(compare.left.quote, sentences);
  const right = resolveQuote(compare.right.quote, sentences);
  if (left === null && right === null) return undefined;

  /*
   * 左栏必须不晚于右栏：模型经常把两栏的 quote 写反，照搬会让右栏先出现，
   * 卡片讲的是「A 却 B」，视觉上却先亮 B，读起来是反的。两栏都对齐上时取小的当左。
   */
  const both = left !== null && right !== null;
  const leftAt = both ? Math.min(left, right) : (left ?? Math.max(0, (right ?? 0) - 0.4));
  let rightAt = both ? Math.max(left, right) : (right ?? leftAt + 0.4);

  /*
   * 收两栏的跨度，再兜一次「右栏没有展示时间」。
   * 两道限制可能互相打架（跨度上限比重算出的还晚），取更小的那个。
   */
  if (durationSec > 0) {
    const bySpan = leftAt + Math.min(COMPARE_MAX_SPAN, durationSec * 0.4);
    const byTail = Math.max(leftAt + 0.4, durationSec - Math.min(COMPARE_MIN_TAIL, durationSec * 0.35));
    rightAt = Math.min(rightAt, Math.min(bySpan, byTail));
  }

  return { left: Math.round(leftAt * 100) / 100, right: Math.round(rightAt * 100) / 100 };
}

/**
 * CompareCard 的整卡上屏时刻：等左栏主角第一次被提到。
 *
 * 信息卡按段落生成，P3 前半段在讲盒马/大润发/永辉的现炒价格，卡片却在
 * 段首就挂「绝味关店」，和旁白对不上。左栏名字是这张卡的主角，等它在
 * 分句里第一次出现再上屏；其他卡仍从段首开始。
 */
export function cardStartSec(spec: CardSpec, sentences: BeatSentence[], durationSec: number): number {
  /*
   * 数据卡等旁白把大数字说出来再上屏。
   * 以前 StatCard 从段首就挂，P1 在 2 秒处就打出「1%到2%」，旁白 10 秒才讲到，
   * 悬念当场被剧透。台词里实在定位不到才退回段首。
   */
  if (spec.compositionId.startsWith("StatCard") && spec.statQuote) {
    const at = resolveQuote(spec.statQuote, sentences);
    if (at === null) return 0;
    const latest = durationSec > 0 ? Math.max(0, durationSec - 3) : at;
    return Math.min(at, latest);
  }

  if (!spec.compositionId.startsWith("CompareCard") || !spec.compare) return 0;
  const name = spec.compare.left?.name ?? "";
  // 中文名取前两个字；拉丁名（OpenAI / Anthropic）取第一个词，不能直接放弃延迟
  const cjkKey = Array.from(name)
    .filter((ch) => /[一-鿿]/.test(ch))
    .slice(0, 2)
    .join("");
  const latinKey = name.trim().split(/\s+/)[0]?.slice(0, 12) ?? "";
  const key = cjkKey || latinKey;
  // 中文两个字的简称（「绝味」）是有效的；拉丁词太短才容易误匹配
  if (!key || (!cjkKey && normalizeLine(key).length < 3)) return 0;

  const needle = normalizeLine(key).toLocaleLowerCase();
  const hit = sentences.find((sentence) => normalizeLine(sentence.text).toLocaleLowerCase().includes(needle));
  // 主角一开始就在讲，或只剩不到 3 秒，别为了延迟而延迟
  if (!hit || hit.start < 2.5) return 0;
  const latest = durationSec > 0 ? Math.max(0, durationSec - 3) : hit.start;
  return Math.min(hit.start, latest);
}

/** 出现时刻进指纹：配音时长变了，要点秒数就变了，产物必须重渲 */
function timingSuffix(
  beats: { text: string; at: number }[] | undefined,
  compareAt: unknown,
  timelineAt?: (number | null)[],
  valueAtSec?: number,
): string {
  if (!beats && !compareAt && !timelineAt && valueAtSec === undefined) return "";
  const hash = createHash("md5")
    .update(JSON.stringify([beats ?? null, compareAt ?? null, timelineAt ?? null, valueAtSec ?? null]))
    .digest("hex")
    .slice(0, 8);
  return `-t${hash}`;
}

/** 渲染一张卡并缓存；durationSec 由合成阶段传入，让信息卡撑满整段旁白 */
export async function ensureCardVideo(
  ctx: TaskContext,
  spec: CardSpec,
  total: number,
  durationSec?: number,
  sentences?: BeatSentence[],
): Promise<string | null> {
  const finalSec = durationSec && durationSec > 0 ? durationSec : spec.durationSec;
  const beats = resolveBeats(spec.beats, sentences ?? [], finalSec);
  const compareAt = compareTimes(spec.compare, sentences ?? [], finalSec);
  const timelineAt = timelineTimes(spec.timeline, sentences ?? []);
  const diagramAt = spec.diagram?.length
    ? spec.diagram.map((node) => {
        const at = resolveQuote(node.quote, sentences ?? []);
        return at === null ? null : Math.max(0, Math.round(at * 100) / 100);
      })
    : undefined;
  /*
   * 这里不传 valueAtSec：ensureCardVideo 渲染的整卡从第 0 帧铺满整段（没有素材时的兜底），
   * 按台词对齐会让大数字在十几秒里处于不可见状态，标题和说明文字却已经在屏上。
   * 对齐只用于「等引用开始才上屏」的透明信息层（ensureCardLayer）与段落分镜（scenes.ts）。
   */
  // 旧 spec 没有 animationStyle 时用当前全局档位；同时进临时指纹，避免切档后命中旧的缓存文件名
  const animStyle = specAnimationStyle(spec);
  // 时长变了产物就不一样：把它并进指纹，避免命中旧的短卡
  const renderSpec: CardSpec = {
    ...spec,
    animationStyle: animStyle,
    durationSec: finalSec,
    fingerprint: durationSec
      ? `${spec.fingerprint ?? "raw"}${animStyle === "standard" ? "" : `-${animStyle}`}-d${Math.round(finalSec * 10)}${timingSuffix(beats, compareAt, timelineAt)}`
      : spec.fingerprint,
  };
  const { video } = cardFiles(ctx.workspace, renderSpec);
  if (fs.existsSync(video) && fs.statSync(video).size > 0) {
    spec.videoPath = video;
    return video;
  }

  ensureDir(path.dirname(video));
  const ok = await renderCard({
    compositionId: renderSpec.compositionId,
    title: renderSpec.title,
    subtitle: renderSpec.subtitle,
    label: renderSpec.label,
    handle: renderSpec.handle,
    accent: spec.accent,
    // 片头专属：副标题里的钩子短语第二拍点亮；其它模板不传
    ...(renderSpec.kind === "intro" ? { hook: true } : {}),
    index: chapterIndex(renderSpec),
    total: chapterTotal(renderSpec, total),
    ...infoCardProps(spec),
    beats,
    compareAt,
    timelineAt,
    diagramAt,
    width: ctx.options.width,
    height: ctx.options.height,
    fps: ctx.options.fps,
    durationSec: finalSec,
    output: video,
    signal: ctx.signal,
  });

  if (!ok) {
    ctx.log(
      logText("cardRenderFailed", { title: spec.title, reason: lastRenderErrorMessage() || UNKNOWN_REASON }),
      "error",
    );
    return null;
  }
  spec.videoPath = video;
  return video;
}

/** 静帧渲染串行排队：并发拉起多个 headless Chrome 会互相抢 CPU */
let stillChain: Promise<unknown> = Promise.resolve();

export function ensureCardStill(ctx: TaskContext, spec: CardSpec, total: number): Promise<string | null> {
  const job = stillChain.then(() => renderCardStillNow(ctx, spec, total));
  // 前一张失败不能卡住后面所有卡，所以吞掉链上的异常，只把异常留给 job 本身
  stillChain = job.catch(() => undefined);
  return job;
}

async function renderCardStillNow(ctx: TaskContext, spec: CardSpec, total: number): Promise<string | null> {
  const { still } = cardFiles(ctx.workspace, spec);
  if (fs.existsSync(still) && fs.statSync(still).size > 0) {
    spec.stillPath = still;
    return still;
  }

  ensureDir(path.dirname(still));
  /*
   * 静帧与成片共用同一份参数。静帧没有分句时间，
   * 按「前半段走完」铺开：第一条 10%，均匀推进，最后一条落在 55%。
   */
  const N = spec.beats?.length ?? 0;
  const beats =
    spec.beats && N > 0
      ? spec.beats.map((beat, i) => ({
          text: beat.text,
          at: Math.round((0.1 + (i / Math.max(1, N - 1)) * 0.45) * spec.durationSec * 100) / 100,
        }))
      : undefined;
  const compareAt =
    spec.compare && spec.compare.left && spec.compare.right ? { left: 0, right: 0.15 * spec.durationSec } : undefined;

  const stillSpec: CardSpec = { ...spec, animationStyle: specAnimationStyle(spec) };
  const ok = await renderCardStill({
    compositionId: stillSpec.compositionId,
    title: spec.title,
    subtitle: spec.subtitle,
    label: spec.label,
    handle: spec.handle,
    accent: spec.accent,
    ...(spec.kind === "intro" ? { hook: true } : {}),
    ...infoCardProps(stillSpec),
    beats,
    compareAt,
    /*
     * 有逐条要点时取 78% —— 默认的 62% 对「最后一条要到 55% 才出现」的卡
     * 太靠前，入场动画还没走完；78% 时所有元素都稳定下来了，也不会太接近片尾。
     */
    ...(beats && beats.length > 0 ? { frame: Math.round(spec.durationSec * 0.78 * ctx.options.fps) } : {}),
    index: chapterIndex(spec),
    total: chapterTotal(spec, total),
    width: ctx.options.width,
    height: ctx.options.height,
    fps: ctx.options.fps,
    durationSec: spec.durationSec,
    output: still,
    signal: ctx.signal,
  });

  if (!ok) {
    ctx.log(logText("stillRenderFailed", { reason: lastRenderErrorMessage() || UNKNOWN_REASON }), "warn");
    return null;
  }
  spec.stillPath = still;
  return still;
}

/** 生成信息卡时的附加约束：换某一张卡、或已有卡时再加一张 */
export interface InfoCardGenOptions {
  /** 只能在这些句子里出卡（0 起、含两端）：换某张卡时沿用它的句区间 */
  within?: { from: number; to: number };
  /** 已被本段别的卡占用的句下标（0 起）：新卡不得覆盖这些句子 */
  forbidden?: number[];
  /** 最多生成几张；不传默认 MAX_INFO_CARDS，固定模板时只出一张 */
  maxCards?: number;
  /** 本段已有的卡片 id，新卡避开它们 */
  existingIds?: string[];
  /**
   * 换卡时要保留的旧 id：校验仍按旧区间来，
   * 但 id 不换——前端格子 key、静帧文件名都凭它对应，换了 id 旧静帧就成孤儿文件、格子 key 也会变。
   */
  keepId?: string;
}

/** 模型草稿的校验结果：通过校验的卡 + 被丢弃的原因计数（只用于日志） */
export interface InfoCardDraftValidation {
  cards: CardSpec[];
  /** 区间合格，但字段不全或台词里找不到出处而被丢掉的模板名 */
  dropped: string[];
  /** 时间线卡被剔掉的节点数合计 */
  trimmed: number;
}

/**
 * 校验模型给的 cards 数组，转成 CardSpec 列表。
 *
 * 每张卡必须带 from / to（句号从 1 起、含两端、整数），至少连续覆盖 2 句、不能越界；
 * 不得覆盖 forbidden 里的句子（本段别的卡已经用掉的），也不得和已接受的卡重叠——
 * 重叠直接丢后一张；中间留空档是允许的（那几句只放实拍）。
 * 每张卡的出处只从它自己那几句里找：quote 落在别的句子上就算没出处。
 * 通过区间校验但字段不全 / 摘不出出处的卡记进 dropped，不猜不补。
 */
export function validateInfoCardsDraft(
  rawCards: unknown,
  sentences: { text: string }[],
  accent: string,
  durationSec: number,
  paragraph: number,
  palette: string[] = [],
  options: {
    fixedTemplate?: string;
    /** 已被占用的句下标（0 起） */
    forbidden?: Iterable<number>;
    /** 最多接受几张；固定模板时最多 1 张 */
    maxCards?: number;
    /** 已被占用的卡片 id */
    existingIds?: Iterable<string>;
    /** 换卡时要保留的旧 id（只给第一张成立的卡用） */
    keepId?: string;
  } = {},
): InfoCardDraftValidation {
  const result: InfoCardDraftValidation = { cards: [], dropped: [], trimmed: 0 };
  if (!Array.isArray(rawCards) || sentences.length === 0) return result;
  // 整段只有一句时退让：「至少两句」是为了不在一段里跟着字幕闪，不是要禁掉单句段落的卡
  const minLines = Math.min(MIN_INFO_CARD_SENTENCES, sentences.length);
  const forbidden = new Set<number>(options.forbidden ?? []);
  const taken = new Set<string>(options.existingIds ?? []);
  const cap = Math.max(0, Math.min(options.fixedTemplate ? 1 : MAX_INFO_CARDS, options.maxCards ?? MAX_INFO_CARDS));
  const ranges: { from: number; to: number }[] = [];

  for (const raw of rawCards) {
    if (result.cards.length >= cap) break;
    if (!raw || typeof raw !== "object") continue;
    const draft = raw as DraftInfoCard & { from?: unknown; to?: unknown };
    const from = typeof draft.from === "number" ? draft.from : Number.NaN;
    const to = typeof draft.to === "number" ? draft.to : Number.NaN;
    if (!Number.isInteger(from) || !Number.isInteger(to)) continue;
    if (from < 1 || to > sentences.length || from > to) continue;
    if (to - from + 1 < minLines) continue;
    if (ranges.some((range) => from <= range.to && to >= range.from)) continue;
    let blocked = false;
    for (let n = from; n <= to; n++) {
      if (forbidden.has(n - 1)) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    const template = options.fixedTemplate ?? (typeof draft.template === "string" ? draft.template : "");
    if (!isTemplateFor("info", template)) continue;
    const ground = sentences
      .slice(from - 1, to)
      .map((sentence) => sentence.text)
      .join("");
    const spec = draftInfoToSpec({ ...draft, template }, accent, durationSec, paragraph, palette, ground);
    if (!spec) {
      result.dropped.push(template);
      continue;
    }
    if (spec.timeline && Array.isArray(draft.timeline) && draft.timeline.length > spec.timeline.length) {
      result.trimmed += draft.timeline.length - spec.timeline.length;
    }
    /*
     * id 带上句区间：同一段里两张卡用同一个模板也不会撞文件名。
     * 换卡（keepId）：沿用旧 id，但只允许第一张用——同一批里出了第二张就不能再占这个 id 了。
     */
    const keep =
      options.keepId && !result.cards.some((card) => card.id === options.keepId) ? options.keepId : undefined;
    let id = keep ?? `info-${paragraph}-${from}-${to}-${template}`;
    if (!keep) for (let n = 2; taken.has(id); n++) id = `info-${paragraph}-${from}-${to}-${template}-${n}`;
    taken.add(id);
    ranges.push({ from, to });
    result.cards.push({ ...spec, id, fromSentence: from - 1, toSentence: to - 1 });
  }
  return result;
}

/** 一段的台词分句文本：以配音清单（与合成阶段同源）为准，没有就退回剧本分句 */
function paragraphSentences(
  ctx: TaskContext,
  para: { dialogues: { contents?: string[]; content?: string }[] },
  paragraph: number,
): string[] {
  let sentences: string[] = [];
  try {
    const audio = JSON.parse(fs.readFileSync(path.join(ctx.workspace, "_durations.json"), "utf-8")) as AudioManifest;
    sentences = (audio.paragraphs.find((entry) => entry.index === paragraph)?.dialogues ?? []).flatMap((entry) =>
      entry.files.map((file) => file.text),
    );
  } catch {
    // 还没有配音清单：退回剧本里的分句
  }
  if (sentences.length === 0) {
    sentences = para.dialogues.flatMap((dialogue) =>
      Array.isArray(dialogue.contents)
        ? dialogue.contents
        : typeof dialogue.content === "string"
          ? [dialogue.content]
          : [],
    );
  }
  return sentences.map((text) => text.trim()).filter(Boolean);
}

/**
 * 为单段生成信息卡（0–3 张）：只读这一段，由素材页手动触发或自动配卡调用。
 *
 * 模型按句区间给每张卡选一段连续台词（至少 2 句），同一段可以先后换多张卡、中间留空档。
 * 返回空数组表示这段不适合做卡 / 模型没给出可用字段。
 */
export async function generateInfoCardForParagraph(
  ctx: TaskContext,
  paragraph: number,
  total: number,
  durationSec: number,
  accent: string,
  /** 指定模板时跳过模型判断，直接按该模板生成（只出一张） */
  forceTemplate?: string,
  /** 一键配置时已用过的主题，传给后面的段避免重复主角 */
  usedTopics?: string[],
  /** 已上屏的标题，重复时把后一张的标题摘掉 */
  usedTitles?: string[],
  /** 换单张卡 / 再加一张时的约束 */
  options: InfoCardGenOptions = {},
): Promise<CardSpec[]> {
  // 从工作区读剧本：TaskContext 不带 state，这条路径由素材页按需调用
  let para: { description?: string; dialogues: { contents?: string[]; content?: string }[] } | undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ctx.workspace, "_transcript.json"), "utf-8")) as Transcript;
    para = raw.paragraphs[paragraph - 1];
  } catch {
    return [];
  }
  if (!para) return [];

  const sentences = paragraphSentences(ctx, para, paragraph);
  if (sentences.length === 0) return [];
  const body = sentences.join(" ");
  const cfg = loadConfig();

  // 指定模板时把它固定下来，其余交给模型判断
  const fixed = forceTemplate && isTemplateFor("info", forceTemplate) ? forceTemplate : undefined;
  const specs = await askInfoCards(
    ctx,
    paragraph,
    para.description ?? "",
    body,
    sentences,
    fixed,
    accent,
    durationSec,
    cardAccentPalette(cfg),
    usedTopics,
    {
      within: options.within,
      forbidden: options.forbidden,
      maxCards: options.maxCards,
      existingIds: options.existingIds,
      keepId: options.keepId,
    },
  );

  if (specs.length === 0) {
    ctx.log(logText("notFitCard", { n: paragraph }), "warn");
    return [];
  }

  /*
   * 一键配置时，同一主题已经出现在别的段落（或本段已出的卡）就别再出一张 —— 两张同名卡比没有更难看。
   *
   * topic 为空表示这张卡自己说不出主题（模型只给了 stat 字段）。
   * 空串不能参与去重：`includes("")` 恒为真，一张没有标题的卡会把后面全挡掉。
   * 说不清主题的卡按「不重复」处理，宁可多出一张，也不整片断卡。
   */
  const topics = [...(usedTopics ?? [])];
  const titles = [...(usedTitles ?? [])];
  const out: CardSpec[] = [];
  for (const spec of specs) {
    const topic = cardTopicKey(spec);
    if (topic && topics.includes(topic)) {
      ctx.log(logText("titleUsed", { n: paragraph, title: topic }), "warn");
      continue;
    }

    // 先按上屏尺寸规整，再用规整后的标题去重：截断后的标题才是观众看到的
    const normalized = normalizeSpec(spec, cfg, ctx.options.width, ctx.options.height, ctx.options.fps);
    // 模型把「增长 62.4%」写成翻番时按原文降级，卡面标题才不和旁白打架
    const softened = softenGrowthClaim(normalized.title, body);
    if (softened !== normalized.title) {
      normalized.title = softened;
      normalized.fingerprint = cardFingerprint(normalized, ctx.options.width, ctx.options.height, ctx.options.fps);
    }
    const titleKey = cardTitleKey(normalized);
    if (titleKey && titles.includes(titleKey)) {
      ctx.log(logText("titleRepeated", { n: paragraph, title: normalized.title ?? "" }), "warn");
      normalized.title = "";
      normalized.fingerprint = cardFingerprint(normalized, ctx.options.width, ctx.options.height, ctx.options.fps);
    }
    if (topic) topics.push(topic);
    if (titleKey) titles.push(titleKey);
    out.push(normalized);
  }

  return out;
}

/** 让模型为一段内容挑 0–3 张卡并填字段；模型没给可用内容时返回空数组 */
async function askInfoCards(
  ctx: TaskContext,
  paragraph: number,
  description: string,
  body: string,
  /** 本段的台词分句（与合成阶段同源，顺序一致），模型按 1 起的句号引用 */
  sentences: string[],
  fixedTemplate: string | undefined,
  accent: string,
  durationSec: number,
  palette: string[],
  /** 已经用过的主题（别的段落、或本段已有的卡），提示模型避开 */
  usedTopics: string[] | undefined,
  options: InfoCardGenOptions,
): Promise<CardSpec[]> {
  const prompts = loadCardPrompts();
  const within = options.within;
  const cap = fixedTemplate ? 1 : Math.max(1, Math.min(MAX_INFO_CARDS, options.maxCards ?? MAX_INFO_CARDS));
  const prompt = applyPromptVars(prompts.infoCardUser, {
    CONTENT: description || body,
    BODY: body,
    SENTENCES: sentences.map((text, i) => `${i + 1}. ${text}`).join("\n"),
    SENTENCE_COUNT: String(sentences.length),
    MAX_CARDS: String(cap),
    SCOPE: within
      ? `\n这次只换第 ${within.from + 1}–${within.to + 1} 句上的那一张卡：新卡的 from / to 必须落在 ${within.from + 1}~${within.to + 1} 之间（覆盖整段或其中连续几句都行，仍至少 2 句），只出一张（cards 只有 1 个元素）。`
      : options.forbidden && options.forbidden.length > 0
        ? `\n注意：这一段已经有信息卡了。第 ${[...new Set(options.forbidden)]
            .sort((a, b) => a - b)
            .map((i) => i + 1)
            .join(
              "、",
            )} 句已经被别的卡用掉：新卡的 from / to 不能包含这些句号，只能从剩下的、连续至少两句的台词里挑一段，只出这一张新卡（cards 只有 1 个元素），已有的卡不要重复输出。`
        : "",
    STAT_MAX_BARS: String(STAT_MAX_BARS),
    FIXED_TEMPLATE: fixedTemplate ? `本次固定用 ${fixedTemplate}：每张卡都用这个模板，只出一张。` : "",
    USED_TOPICS:
      usedTopics && usedTopics.length > 0
        ? `注意：这些主题已经用过：${usedTopics.join("、")}。不要再做介绍同一个人/同一对立面的卡，换这一段里别的角度；实在没有别的角度就不出卡（cards 输出空数组）。`
        : "",
  });

  const text = await chat(prompts.infoCardSystem, prompt, {
    json: true,
    temperature: 0.6,
    signal: ctx.signal,
  });
  const json = extractJsonObject(text);
  if (!json) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }

  /*
   * 新格式：{"cards":[{from,to,template,…}]}；也容忍直接给数组。
   * 旧格式（顶层一张卡、没有 from/to）按「覆盖整段 / 旧卡的句区间」折算成一张，模型偶尔会退回老习惯。
   */
  let rawCards: unknown[] = [];
  if (Array.isArray(parsed)) {
    rawCards = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as { cards?: unknown; template?: unknown };
    if (Array.isArray(obj.cards)) {
      rawCards = obj.cards;
    } else if (typeof obj.template === "string") {
      rawCards = [
        {
          ...obj,
          from: within ? within.from + 1 : 1,
          to: within ? within.to + 1 : sentences.length,
        },
      ];
    }
  }

  const forbidden = new Set<number>(options.forbidden ?? []);
  if (within) {
    for (let i = 0; i < sentences.length; i++) if (i < within.from || i > within.to) forbidden.add(i);
  }
  const { cards, dropped, trimmed } = validateInfoCardsDraft(
    rawCards,
    sentences.map((line) => ({ text: line })),
    accent,
    durationSec,
    paragraph,
    palette,
    { fixedTemplate, forbidden, maxCards: cap, existingIds: options.existingIds, keepId: options.keepId },
  );

  if (dropped.length > 0) {
    ctx.log(logText("infoCardUngrounded", { n: paragraph, what: dropped.join("、") }), "warn");
  }
  if (trimmed > 0) {
    ctx.log(logText("infoCardTrimmed", { n: paragraph, k: trimmed }), "warn");
  }

  return cards;
}

/** 抽一帧素材当底图并转 data URI：bundle 的 publicDir 为 null，读不到本地路径 */
export async function materialFrameDataUri(
  videoPath: string,
  width: number,
  height: number,
  atSec = 2,
): Promise<string | null> {
  const out = path.join(
    path.dirname(videoPath),
    `.frame-${createHash("sha1").update(videoPath).digest("hex").slice(0, 8)}.jpg`,
  );
  try {
    await runFfmpeg([
      "-y",
      "-ss",
      String(Math.max(0, atSec)),
      "-i",
      videoPath,
      "-frames:v",
      "1",
      // 与成片同构图：先按比例放大再居中裁切，避免拉伸
      "-vf",
      `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`,
      "-q:v",
      "4",
      out,
    ]);
    if (!fs.existsSync(out) || fs.statSync(out).size === 0) return null;
    return `data:image/jpeg;base64,${fs.readFileSync(out).toString("base64")}`;
  } catch {
    return null;
  } finally {
    fs.rmSync(out, { force: true });
  }
}

/**
 * 片头封面底图：从第一段可用素材抽一帧。
 *
 * 纯色渐变做封面在信息流里太弱，真实画面压暗后做底，标题才有「片子感」。
 * 抽不到就保持纯设计底，不影响片头渲染。
 */
export async function attachIntroBackdrop(
  spec: CardSpec,
  material: MaterialManifest | null | undefined,
  width: number,
  height: number,
  fps: number,
): Promise<boolean> {
  if (spec.kind !== "intro") return false;

  const item = (material?.items ?? [])
    .slice()
    .sort((a, b) => a.paragraph - b.paragraph)
    .find((entry) => !entry.fallback && entry.videoPath && fs.existsSync(entry.videoPath));
  if (!item?.videoPath) return false;

  // 素材没换就不重复抽帧；换了第一段素材，封面底图必须跟着换
  const stat = fs.statSync(item.videoPath);
  const source = `${item.videoPath}:${stat.size}:${Math.round(stat.mtimeMs)}`;
  if (spec.bgSource === source) return false;

  const frame = await materialFrameDataUri(item.videoPath, width, height);
  if (!frame) return false;

  spec.bgImage = frame;
  spec.bgSource = source;
  spec.fingerprint = cardFingerprint(spec, width, height, fps);
  return true;
}

/** 渲染信息卡的 VP9 透明层，叠在素材上；素材本身由 renderParagraph 渲染 */
export async function ensureCardLayer(
  ctx: TaskContext,
  spec: CardSpec,
  total: number,
  durationSec?: number,
  sentences?: BeatSentence[],
  /** 同一段多张卡时由 planInfoCardWindows 排好的窗口；不传则按旧规则自己算 */
  window?: InfoCardWindow,
): Promise<string | null> {
  const finalSec = durationSec && durationSec > 0 ? durationSec : spec.durationSec;
  const startSec = window ? window.startSec : cardStartSec(spec, sentences ?? [], finalSec);
  // 这张卡最晚要在什么时候收完：单张是段尾，多张的非末卡是下一张上屏前
  const limitSec = window ? window.limitSec : finalSec;
  const mustExit = Boolean(window) && window!.limitSec < finalSec;
  /*
   * StatCard 的图层内部时间是段内绝对时间：板子自己按 startSec 延后，
   * BeatList 也按绝对秒数触发。这里再减 startSec 会让要点在板子出现前
   * 就播完。其他卡片是「整层从 startSec 开始」，要改成相对时间。
   */
  const statCard = spec.compositionId.startsWith("StatCard");
  /*
   * StatCard：图层内部时间是段内绝对时间，BeatList 按绝对秒数触发。
   * 早于上屏很久的要点已经在旁白里讲完，不再随板子「补课」，直接丢掉（见 clampStatBeats）。
   * 其他卡片从段首上屏，把秒数换算成相对 startSec 即可。
   */
  const resolvedBeats = resolveBeats(spec.beats, sentences ?? [], finalSec);
  const beats = statCard
    ? clampStatBeats(resolvedBeats, startSec)
    : resolvedBeats?.map((beat) => ({ ...beat, at: Math.max(0, beat.at - startSec) }));
  const rawCompareAt = compareTimes(spec.compare, sentences ?? [], finalSec);
  const compareAt = rawCompareAt
    ? { left: Math.max(0, rawCompareAt.left - startSec), right: Math.max(0, rawCompareAt.right - startSec) }
    : undefined;
  const timelineAt = timelineTimes(spec.timeline, sentences ?? [], startSec);
  /*
   * 图示卡（漏斗 / 金字塔 / 循环 / 矩阵）的节点出现时刻：与时间线同一套 quote 定位，
   * 相对本卡上屏时刻（startSec）算秒数；定位不到的节点交给组件按固定节奏补。
   */
  const diagramAt = spec.diagram?.length
    ? spec.diagram.map((node) => {
        const at = resolveQuote(node.quote, sentences ?? []);
        return at === null ? null : Math.max(0, Math.round((at - startSec) * 100) / 100);
      })
    : undefined;
  /*
   * 数据卡大数字被念完的时刻：图层内 StatCard 的时间是段内绝对时间
   * （组件按 startFrame = startSec × fps 对齐），所以这里不减去 startSec。
   */
  const valueAtRaw = statCard ? statValueEndSec(spec, sentences ?? []) : undefined;
  const valueAtSec = valueAtRaw === undefined ? undefined : Math.max(0, valueAtRaw);

  /*
   * 退场时刻：最后一条分时内容出现后再留一会儿，接着淡出收起，把画面还给实拍。
   * 各类分时时间在这里统一还原成段内绝对秒数：
   *   StatCard 的 beats 已是绝对时间；其他卡的 beats 相对 startSec；
   *   compareAt / timelineAt 相对 startSec。
   */
  const lastTimes: number[] = [];
  if (spec.kind === "info") {
    for (const beat of beats ?? []) lastTimes.push(statCard ? beat.at : startSec + beat.at);
    if (compareAt) lastTimes.push(startSec + compareAt.left, startSec + compareAt.right);
    if (!statCard && timelineAt) {
      for (const at of timelineAt) if (typeof at === "number") lastTimes.push(startSec + at);
    }
    if (!statCard && diagramAt) {
      for (const at of diagramAt) if (typeof at === "number") lastTimes.push(startSec + at);
    }
    // TimelineCard 没有 quote 时间时退回固定节奏，节点大约在段长 45% 内亮完
    if (spec.compositionId === "TimelineCard" && !timelineAt && (spec.timeline?.length ?? 0) > 0) {
      lastTimes.push(finalSec * 0.45);
    }
    // 图示卡同理：没有 quote 时间时节点按固定节奏在前 45% 内铺完
    if (
      spec.compositionId in DIAGRAM_LIMITS &&
      !diagramAt?.some((at) => typeof at === "number") &&
      (spec.diagram?.length ?? 0) > 0
    ) {
      lastTimes.push(startSec + (finalSec - startSec) * 0.45);
    }
  }
  const naturalExit =
    spec.kind === "info"
      ? infoCardExitSec({
          startSec,
          durationSec: limitSec,
          ...(lastTimes.length > 0 ? { lastContentSec: Math.max(...lastTimes) } : {}),
        })
      : undefined;
  /*
   * 数据卡：大数字念完也算「最后一条内容」，但只延后不提前（见 statCardExitSec）。
   */
  const naturalExitFinal =
    spec.kind === "info"
      ? statCardExitSec({ startSec, durationSec: limitSec, baseExit: naturalExit, valueAtSec })
      : naturalExit;
  /*
   * 非末卡必须在前一张退场、下一张上屏之前收完（窗口已保证 limitSec - startSec ≥ 1.2 秒）：
   * 分时内容自然收场早于上限就用自然时刻，否则（内容拖到上限、或静态展示 7 秒撑出窗口）
   * 就在上限强制收。末卡沿用旧规则：undefined = 留到段尾。
   */
  const exitSec = mustExit
    ? naturalExitFinal !== undefined && naturalExitFinal <= limitSec
      ? naturalExitFinal
      : roundTwo(limitSec)
    : naturalExitFinal;

  /*
   * 时长进指纹：换段落时长就要重渲图层。
   * Lv8 是图层缓存版本：
   *   v1 的图层里误画了静帧底图（整框不透明，把素材盖成死图）；
   *   v2 的图层是「板子第 0 帧就挂上」的空板；
   *   v3 的对比卡会等右栏的台词一直等到段落快结束（板子半边空着）；
   *   v4 的对比卡从段首就挂「绝味关店」，和前半段讲盒马/大润发价格对不上；
   *   v5 把 CompareCard 延到左栏主角第一次被提到再上屏；
   *   v6 TimelineCard 节点按 quote 点亮，句内按字符位置插值；
   *   v7 要点未到时间不再占位，数据卡等板子不再留一大块空窗；
   *   v8 信息层按最后一条内容退场淡出，不再整段常驻；
   *   v9 数据卡不再把上屏前早已讲过的要点夹到上屏时刻「补课」；退场改为分两段（板子先淡、压暗罩后揭）。
   *   v10 同一段可按台词换多张信息卡：每张按自己的窗口上屏、到上限强制收场，后一张接着上。
   *   v11 数据卡柱子改为逐根生长 + 数值滚动，旧的静态柱状图层不能复用。
   *   v12 数据卡柱子上限 4→6 根，5~6 根改用紧凑行距，旧的柱状图层不能复用。
   *   v13 数据卡可选图表（折线图 / 饼图）。
   *   v14 数据卡大数字滚动按台词念完的时刻对齐（valueAtSec），落定前柱子不动；时间线卡未点亮项提亮、
   *       对比卡长机构名先缩字号再省略 —— 旧图层里数字滚动过早、未点亮项看不清，一律重渲。
   *   v15 同段多卡时第 2 张起使用紧凑叠层（整板 ×0.8 顶到上方、压暗罩调轻）—— 旧图层
   *       没有 compact 标记，必须带 -c 重渲，不能复用满带版。
   * 不升版本就会一直命中那批旧图层。
   */
  const layerSpec: CardSpec = {
    ...spec,
    animationStyle: specAnimationStyle(spec),
    durationSec: finalSec,
    fingerprint: `${spec.fingerprint ?? "raw"}${specAnimationStyle(spec) === "standard" ? "" : `-${specAnimationStyle(spec)}`}${spec.compact ? "-c" : ""}-Lv15-${Math.round(finalSec * 10)}${timingSuffix(beats, compareAt, timelineAt, valueAtSec)}-s${Math.round(startSec * 10)}-x${exitSec ? Math.round(exitSec * 10) : 0}`,
  };
  const dir = path.join(ctx.workspace, "cards");
  const file = path.join(dir, `${layerSpec.id}-${layerSpec.fingerprint}.webm`);

  if (fs.existsSync(file) && fs.statSync(file).size > 0) return file;

  ensureDir(dir);
  const ok = await renderCardLayer({
    compositionId: layerSpec.compositionId,
    title: layerSpec.title,
    subtitle: layerSpec.subtitle,
    label: layerSpec.label,
    handle: layerSpec.handle,
    accent: layerSpec.accent,
    index: chapterIndex(layerSpec),
    total: chapterTotal(layerSpec, total),
    ...infoCardProps(layerSpec),
    beats,
    compareAt,
    timelineAt,
    diagramAt,
    valueAtSec,
    startSec,
    exitSec,
    width: ctx.options.width,
    height: ctx.options.height,
    fps: ctx.options.fps,
    durationSec: finalSec,
    output: file,
    signal: ctx.signal,
  });

  if (!ok) {
    ctx.log(
      logText("infoLayerRenderFailed", {
        title: layerSpec.title,
        reason: lastRenderErrorMessage() || UNKNOWN_REASON,
      }),
      "warn",
    );
    return null;
  }
  return file;
}
