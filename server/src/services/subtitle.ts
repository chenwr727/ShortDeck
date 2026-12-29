import { createRequire } from "node:module";
import { motionProfile, scaleDuration, soften } from "./motion-profile.js";

export interface SubtitleCue {
  text: string;
  start: number;
  end: number;
  style: "Subtitle" | "Title";
  /** 词级时间锚点：去标点正文第 at 个字开始念的绝对时刻（秒） */
  marks?: CueMark[];
  /** 卡片要点对应的关键词（与卡面联动高亮） */
  highlight?: string[];
}

/**
 * 字幕默认色：暖白 #f4f1ea（ASS 内联 BGR 写法 &HEAF1F4&）。
 * 与 remotion/src/subtitle-motion.ts 的 SUBTITLE_TEXT_COLOUR 同值（单测锁住）。
 */
export const SUBTITLE_TEXT_COLOUR = "#f4f1ea";
/** ASS 内联颜色 &HBBGGRR&（带尾 &）；Style 行 AABBGGRR 直接写 `&H00${去掉首尾}` */
export const SUBTITLE_ASS_TEXT_COLOUR = "&HEAF1F4&";
const WARM_WHITE = SUBTITLE_ASS_TEXT_COLOUR;
const WARM_WHITE_STYLE = "&H00EAF1F4";

/**
 * 分层柔影参数（与 remotion/src/subtitle-motion.ts 的 SUBTITLE_SHADOW_LAYERS 同值，单测锁住）。
 * offset / blur 是相对样式 shadow 值的倍数（脚本 px）；weight 是该层相对阴影基础不透明度的占比。
 * libass 的一个事件只能整体 `\blur`（会把填充也模糊掉），所以 ASS 侧用多条低层级、只画阴影的
 * Dialogue 叠加出这组柔影；Remotion 侧直接展开成多条带 blur 的 CSS text-shadow。
 */
export const SUBTITLE_SHADOW_LAYERS = [
  { offset: 0.55, blur: 0.45, weight: 0.3 },
  { offset: 1.05, blur: 1.5, weight: 0.22 },
  { offset: 1.6, blur: 3.4, weight: 0.12 },
] as const;

export interface CueMark {
  /** 去标点后的字符下标 */
  at: number;
  /** 绝对时刻（秒） */
  time: number;
}

export interface AssOptions {
  width: number;
  height: number;
  fontName: string;
  subtitleSize: number;
  titleSize: number;
  subtitleMarginV: number;
  titleMarginV: number;
  marginL: number;
  marginR: number;
  subtitleOutline: number;
  titleOutline: number;
  subtitleShadow: number;
  titleShadow: number;
  /** AABBGGRR */
  shadowColour: string;
  maxChars: number;
}

export function formatAssTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  // 先取整到「厘秒」再拆分进位：直接对秒 toFixed(2) 会把 59.999 写成 0:00:60.00 非法时间戳
  const totalCs = Math.round((clamped + Number.EPSILON) * 100);
  const cs = totalCs % 100;
  const totalSec = (totalCs - cs) / 100;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

/** 替换 ASS 语法字符 */
export function escapeAssText(text: string): string {
  return text.replace(/\\/g, "／").replace(/\{/g, "（").replace(/\}/g, "）").replace(/\r?\n/g, " ").trim();
}

const CJK = /[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/;

/** 汉字实测占宽约为字号的 0.76 倍 */
export const CJK_WIDTH_EM = 0.76;

/** 全角 1，半角 0.5 */
function charWidth(ch: string): number {
  return CJK.test(ch) ? 1 : 0.5;
}

export function charsPerLine(areaPx: number, fontSize: number): number {
  if (fontSize <= 0) return 0;
  return Math.max(4, Math.floor(areaPx / (fontSize * CJK_WIDTH_EM)));
}

/** 行首禁止出现的标点 */
const TAIL_PUNCT = /^[，。、；：！？）】」』…—,.;:!?)]$/;

/** 只能贴在前字之后的后附成分 */
const BAD_LINE_START = /^[的地得着了过们之其]$/;

/** 断在其后会产生悬空字 */
const BAD_LINE_END =
  /[的了着过地得是把被靠对向从为以之其个只次种件条位名句段张本台套份但更还也就都又才再然而并或因所如既虽可却将且于是若则]$/;

/*
 * jieba 词典的纯 JS 实现，和卡片断行用同一套分词。
 * segmentit 是 CJS，Node 的 ESM 加载器认不出具名导出，这里用 require 取。
 */
const require = createRequire(import.meta.url);
const jiebaModule = require("segmentit") as typeof import("segmentit");
const jieba = jiebaModule.useDefault(new jiebaModule.Segment());

/** 断点等级：词内 0 / 不确定 1 / 词接缝 2 / 标点后 3 / 禁止 4 */
const Break = {
  Inside: 0,
  Uncertain: 1,
  BetweenWords: 2,
  AfterPunct: 3,
  /** 数字内部：代价高到 DP 只会在实在排不下时才选 */
  Forbidden: 4,
} as const;

/** 单个汉字；用于判断接缝是否可信 */
const HAN_CHAR = /^[\u2e80-\u9fff\uf900-\ufaff]$/;

/** 半角字母数字 */
const ALNUM_CHAR = /^[A-Za-z0-9]$/;

interface Segment {
  /** 该段在字符数组里的起点 */
  index: number;
  /** 该段字符数 */
  length: number;
  text: string;
  /** segmentit 的词性位掩码；补齐的空格/标点段没有词性 */
  pos?: number | number[];
}

/** 两个相邻分词之间的接缝等级：中英交界与单字实词按不确定处理，单字落在虚词一侧按词接缝处理 */
/** 单字后缀：断在它前面会把「生鲜区」这类词拆开 */
const SUFFIX = new Set(Array.from("区店市省县镇村街路层楼号期届季"));

/** segmentit 词性位掩码里的地名（ns） */
const PLACE_POS = 64;

function hasPos(segment: Segment, pos: number): boolean {
  return Array.isArray(segment.pos) ? segment.pos.includes(pos) : segment.pos === pos;
}

function seamLevel(prev: Segment, next: Segment, chars: string[]): number {
  const prevLast = prev.text.slice(-1);
  const nextFirst = next.text.slice(0, 1);
  // 空格两侧天然可以断行
  if (/\s/.test(prevLast) || /\s/.test(nextFirst)) return Break.BetweenWords;
  // 「生鲜 / 区卖」这种把后缀甩到行首的断法，尽量别选
  if (SUFFIX.has(nextFirst)) return Break.Forbidden;
  // 未收录的品牌/店名 + 地名（「永辉广州」）不要断在中间
  if (prev.pos === undefined && hasPos(next, PLACE_POS)) return Break.Forbidden;
  const mixed =
    (HAN_CHAR.test(prevLast) && ALNUM_CHAR.test(nextFirst)) || (ALNUM_CHAR.test(prevLast) && HAN_CHAR.test(nextFirst));
  /*
   * 中英交界是分词器切出来的词接缝（「AI / 递归」「FF / 干了」），不是词内。
   * 以前当词内处理，结果「AI|递归」拿不到可断点，DP 只好到「递归」中间去断。
   * 降价成「不确定」：优先走别的接缝，实在需要时仍可在这里断。
   */
  if (mixed) return Break.Uncertain;

  /*
   * 两个相邻单字：可能是词典没收录、被逐字切开的词（「两 / 亿」），
   * 保持词内等级，现在 MID_WORD_COST 足够高，DP 不会为了均衡去拆它。
   */
  if (prev.length === 1 && next.length === 1) return Break.Inside;

  // 单字在实词一侧：不可信，但也不能完全禁止，否则没法断行
  if (next.length === 1) {
    const ch = chars[next.index] ?? "";
    return HAN_CHAR.test(ch) && !FUNC_WORD.has(ch) && !TAIL_PUNCT.test(ch) ? Break.Uncertain : Break.BetweenWords;
  }
  if (prev.length === 1) {
    const ch = chars[prev.index] ?? "";
    return HAN_CHAR.test(ch) && !FUNC_WORD.has(ch) && !TAIL_PUNCT.test(ch) ? Break.Uncertain : Break.BetweenWords;
  }
  return Break.BetweenWords;
}

/** 数字串内部、数词与量级单位、数词与量词三类字符 */
const NUMERAL = /^[〇零一二三四五六七八九十百千万亿两0-9.]$/;
const MAGNITUDE = /^[十百千万亿]$/;
const MEASURE = /^[个次件条位名本台套份年月日天周秒分块元毛角户人家只张页步倍成折分厘]$/;

/** 这个接缝是否落在数字内部（即不许断） */
function isNumeralSeam(prev: string, next: string): boolean {
  if (!NUMERAL.test(prev)) return false;
  if (NUMERAL.test(next)) return true;
  // 「两亿」的「亿」是量级，前面接数词就不许断
  if (MAGNITUDE.test(next)) return true;
  return MEASURE.test(next);
}

/** 在 chars 里从 from 开始找 token，找到返回字符下标，找不到返回 -1 */
function findToken(chars: string[], token: string[], from: number): number {
  outer: for (let i = from; i <= chars.length - token.length; i++) {
    for (let j = 0; j < token.length; j++) {
      if (chars[i + j] !== token[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/** 字母数字与连接符视为一个整体：8GB+128GB / 15% / AI */
function joinsAlnum(left: string, right: string): boolean {
  const l = Array.from(left).at(-1) ?? "";
  const r = Array.from(right)[0] ?? "";
  if (!l || !r) return false;
  if (/[A-Za-z0-9]/.test(l) && /[A-Za-z0-9%+./-]/.test(r)) return true;
  if (/[%+./-]/.test(l) && /[A-Za-z0-9]/.test(r)) return true;
  return false;
}

/**
 * jieba 分词，补齐被它丢掉的空格/符号，再把 8GB+128GB 这类字母数字串粘回去。
 * 索引按字符（code point）算，和 chars 数组保持一致。
 */
function jiebaParts(text: string): Segment[] {
  const chars = [...text];
  const raw: Segment[] = [];
  let cursor = 0;

  const push = (index: number, token: string, pos?: number | number[]) => {
    const length = [...token].length;
    if (length > 0) raw.push({ index, length, text: token, pos });
  };

  for (const token of jieba.doSegment(text, { simple: false })) {
    const word = [...token.w];
    if (word.length === 0) continue;
    const at = findToken(chars, word, cursor);
    // 对不上就跳过，避免把后续索引整体带偏
    if (at < 0) continue;
    if (at > cursor) push(cursor, chars.slice(cursor, at).join(""));
    push(at, token.w, token.p);
    cursor = at + word.length;
  }
  if (cursor < chars.length) push(cursor, chars.slice(cursor).join(""));

  const parts: Segment[] = [];
  for (const part of raw) {
    const prev = parts.at(-1);
    if (prev && joinsAlnum(prev.text, part.text)) {
      prev.text += part.text;
      prev.length += part.length;
      prev.pos = undefined;
    } else {
      parts.push({ ...part });
    }
  }
  return parts;
}

/** 标记每个位置前一位的断点等级 */
function breakLevels(text: string, size: number): Uint8Array {
  const levels = new Uint8Array(size + 1);
  const chars = [...text];
  const parts = jiebaParts(text);

  // 词内部的单字后缀（「生鲜区」整词被切出时）同样不许断在它前面
  for (const part of parts) {
    if (part.length <= 1) continue;
    const last = part.text.slice(-1);
    if (SUFFIX.has(last)) levels[part.index + part.length - 1] = Break.Forbidden;
  }

  for (let i = 1; i < parts.length; i++) {
    const prev = parts[i - 1];
    const next = parts[i];
    if (!prev || !next) continue;
    levels[next.index] = seamLevel(prev, next, chars);
  }

  // 小数点、千分位逗号夹在数字中间时不是句读标点，不能当成可断点（「249.」/「8万」）
  const isNumericSep = (at: number) => {
    const ch = chars[at];
    return (ch === "." || ch === ",") && /[0-9]/.test(chars[at - 1] ?? "") && /[0-9]/.test(chars[at + 1] ?? "");
  };
  for (let at = 0; at < chars.length; at++) {
    if (isNumericSep(at)) continue;
    if (TAIL_PUNCT.test(chars[at] as string)) levels[at + 1] = Break.AfterPunct;
  }

  // 数词粘连在标点之后应用：标点后断行永远合法，其余数字内部一律禁止
  for (let at = 1; at < chars.length; at++) {
    if ((levels[at] as number) === Break.AfterPunct) continue;
    const prev = chars[at - 1] as string;
    const next = chars[at] as string;
    if (isNumeralSeam(prev, next)) levels[at] = Break.Forbidden;
  }
  return levels;
}

/**
 * 词内断行代价：同样只作最后退让。
 *
 * 以前是 300，行宽均衡的平方误差轻松压过它，成片里出现过
 * 「AI递 / 归」「所 / 以」这种把词劈成两行的断法。
 * 比 FORBIDDEN 略低：真要退让时先拆词，不拆数字。
 */
const MID_WORD_COST = 50000;

/** 数字内部断行代价：远高于任何可接受的行长偏差，只作最后退让 */
const FORBIDDEN_SEAM_COST = 100000;
/** 不确定接缝代价：介于词内与词接缝之间偏上 */
const UNCERTAIN_SEAM_COST = 200;
const WORD_SEAM_COST = 6;
const BAD_EDGE_COST = 120;
const HEAD_PUNCT_COST = 2000;

/** 封闭类虚词：只收单字虚词，实词不在此列 */
const FUNC_WORD = new Set<string>(
  "的了着过地得是把被给跟和与及或向从对为在以于而且并却只更但还也就都又才再很最不没要想会能可该让使将他她它个次种件条位名本台套份当由于是因所如若虽则此".split(
    "",
  ),
);

/** 悬空虚词代价，只罚行尾不罚行首 */
const TAIL_FUNC_COST = 120;

/** 顿号悬在行尾代价：下一行直接从并列项开始，断得难看 */
const LINE_END_ENUM_COST = 80;

/** 畸短行代价：低于目标宽度 55% 的行额外记一笔，逼 DP 选更均衡的切法 */
const SHORT_LINE_COST = 400;
const SHORT_LINE_RATIO = 0.55;

/** 给定行数求最优切法，排不下返回 null */
function solveLines(
  chars: string[],
  width: number[],
  maxChars: number,
  levels: Uint8Array,
  lineCount: number,
): number[] | null {
  const n = chars.length;
  const total = width[n] as number;
  const target = total / lineCount;
  const span = (from: number, to: number): number => (width[to] as number) - (width[from] as number);

  // best[k][i]：k 行排完 chars[i..] 的最小代价；next[k][i]：首行结束位置
  const INF = Number.POSITIVE_INFINITY;
  const best: number[][] = Array.from({ length: lineCount + 1 }, () => new Array<number>(n + 1).fill(INF));
  const next: number[][] = Array.from({ length: lineCount + 1 }, () => new Array<number>(n + 1).fill(n));

  for (let k = 0; k <= lineCount; k++) best[k]![n] = 0;

  for (let k = 1; k <= lineCount; k++) {
    const bestHere = best[k] as number[];
    const bestRest = best[k - 1] as number[];
    const nextHere = next[k] as number[];

    for (let start = n - 1; start >= 0; start--) {
      for (let end = start + 1; end <= n; end++) {
        const lineWidth = span(start, end);
        if (lineWidth > maxChars) break;

        let cost = (target - lineWidth) ** 2;

        if (end < n) {
          // 只对非末行判畸短：最后一行多半是余数，天然短
          if (lineWidth < target * SHORT_LINE_RATIO) cost += SHORT_LINE_COST;

          const head = chars[end] as string;
          if (TAIL_PUNCT.test(head)) cost += HEAD_PUNCT_COST;
          else {
            const level = levels[end] as number;
            if (level === Break.Forbidden) cost += FORBIDDEN_SEAM_COST;
            else if (level === Break.Inside) cost += MID_WORD_COST;
            else if (level === Break.Uncertain) cost += UNCERTAIN_SEAM_COST;
            else if (level === Break.BetweenWords) cost += WORD_SEAM_COST;
          }
          const tail = chars[end - 1] as string;
          if (BAD_LINE_START.test(head)) cost += BAD_EDGE_COST;
          if (BAD_LINE_END.test(tail)) cost += BAD_EDGE_COST;
          // 分词器已判定这是单字词：让它在行尾单独悬着最难看
          if (FUNC_WORD.has(tail)) cost += TAIL_FUNC_COST;
          if (tail === "、") cost += LINE_END_ENUM_COST;
        }

        const rest = bestRest[end] as number;
        if (rest === INF) continue;

        const totalCost = cost + rest;
        if (totalCost < (bestHere[start] as number)) {
          bestHere[start] = totalCost;
          nextHere[start] = end;
        }
      }
    }
  }

  if (best[lineCount]![0] === INF) return null;

  const cuts: number[] = [];
  let at = 0;
  for (let k = lineCount; k >= 1; k--) {
    const end = (next[k] as number[])[at] as number;
    // 断点必须前进，防止异常输入死循环
    const safeEnd = end > at ? Math.min(end, n) : k === 1 ? n : at + 1;
    cuts.push(safeEnd);
    at = safeEnd;
  }
  return cuts;
}

/** 行数尽量贴住理论值；最优解踩了禁止接缝时宁可多加一行 */
function optLines(chars: string[], width: number[], maxChars: number, levels: Uint8Array): number[] | null {
  const total = width[width.length - 1] as number;
  const lineCount = Math.max(1, Math.ceil(total / maxChars));

  const preferred = solveLines(chars, width, maxChars, levels, lineCount);
  // 词内和禁止接缝（数字内部）都算「踩线」：宁多加一行，也不拆词/拆数字
  const blocked = (cuts: number[] | null) => {
    if (!cuts) return true;
    return cuts.some((cut) => {
      const level = levels[cut] as number;
      return level === Break.Forbidden || level === Break.Inside;
    });
  };
  if (!blocked(preferred)) return preferred;

  const relaxed = solveLines(chars, width, maxChars, levels, lineCount + 1);
  if (!blocked(relaxed)) return relaxed;

  // 两种都避不开（极短文本），保住原先的均衡切法
  return preferred ?? relaxed;
}

/**
 * 标点不能落在行首：DP 在两行容量刚好卡满时只能把逗号甩到下一行，
 * 这里把上一行末字带下来一起开头（行宽最多多出一个字，比行首逗号自然）。
 */
function avoidHeadPunct(lines: string[]): string[] {
  const out = [...lines];
  for (let i = 1; i < out.length; i++) {
    let guard = 0;
    while (guard < 4) {
      const current = Array.from(out[i] ?? "");
      const head = current[0] ?? "";
      const prev = Array.from(out[i - 1] ?? "");
      if (!TAIL_PUNCT.test(head) || prev.length <= 1) break;
      const moved = prev.pop() as string;
      out[i - 1] = prev.join("");
      out[i] = moved + current.join("");
      guard += 1;
    }
  }
  return out;
}

/** 按可见宽度折行，返回每行文本 */
export function wrapLines(text: string, maxChars: number): string[] {
  if (maxChars < 4) return [text];

  const chars = [...text];
  // width[i]：前 i 个字的累计可见宽度
  const width: number[] = [0];
  for (const ch of chars) width.push((width[width.length - 1] as number) + charWidth(ch));
  const total = width[width.length - 1] as number;
  const n = chars.length;
  if (total <= maxChars) return [text];

  const levels = breakLevels(text, n);
  const cuts = optLines(chars, width, maxChars, levels);
  if (!cuts) return [text];

  const lines: string[] = [];
  let at = 0;
  for (const cut of cuts) {
    lines.push(chars.slice(at, cut).join(""));
    at = cut;
  }
  return avoidHeadPunct(lines);
}

/** 按可见宽度折行，行间用 \N */
export function wrapAssText(text: string, maxChars: number): string {
  return wrapLines(text, maxChars).join("\\N");
}

/**
 * 单条字幕最多渲染的行数；再多会顶进画面中部的信息板。
 *
 * 从 3 降到 2：竖屏里三行字幕加上方的信息卡太压画面，
 * 超出的句子按标点切成前后两条 cue（时长按可见宽度分配）。
 */
export const MAX_SUBTITLE_LINES = 2;

/** 可见宽度：汉字 1，半角 0.5 */
export function textWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += charWidth(ch);
  return width;
}

/** 按标点切出的最小语义段，标点跟着前一段走 */
const CLAUSE = /[^，。、；：！？…]+[，。、；：！？…]?/g;

/** 把标点切成的小句按字数预算合并成尽量少的两页 */
function budgetChunks(clauses: string[], fits: (candidate: string) => boolean, budgetChars: number): string[] | null {
  if (clauses.length < 2 || budgetChars < 2) return null;
  // 时间预算优先：找出一个两行装得下的切点，前半页不超预算、尽量接近一半宽度
  const totalWidth = clauses.reduce((sum, clause) => sum + textWidth(clause), 0);
  const target = totalWidth / 2;
  let best: { chunks: string[]; balance: number } | null = null;
  for (let cut = 1; cut < clauses.length; cut++) {
    const head = clauses.slice(0, cut).join("");
    const tail = clauses.slice(cut).join("");
    if (!fits(head) || !fits(tail)) continue;
    if (textWidth(head) > budgetChars + 2) continue;
    const balance = Math.abs(textWidth(head) - target);
    if (!best || balance < best.balance) best = { chunks: [head, tail], balance };
  }
  if (best) {
    // 拆开后的半页仍超时（原句太长）：对超时的半页继续按同一预算递归拆
    const refine = (chunk: string): string[] => {
      if (textWidth(chunk) <= budgetChars + 2) return [chunk];
      const parts = (chunk.match(CLAUSE) ?? [chunk]).map((clause) => clause.trim()).filter(Boolean);
      if (parts.length < 2) return [chunk];
      return budgetChunks(parts, fits, Math.max(4, Math.ceil(textWidth(chunk) / 2))) ?? [chunk];
    };
    return best.chunks.flatMap(refine);
  }
  // 整句在断点上装不进两行：退回逐句合并的贪心切法
  const chunks: string[] = [];
  let joined = "";
  for (const clause of clauses) {
    const next = joined + clause;
    if (joined !== "" && (textWidth(next) > budgetChars || !fits(next))) {
      chunks.push(joined);
      joined = clause;
    } else {
      joined = next;
    }
  }
  if (joined !== "") chunks.push(joined);
  if (chunks.length < 2) return null;
  const allFit = chunks.every(fits);
  return allFit ? chunks : null;
}

/**
 * 优先在标点后切长 cue，找不到合规切法时返回 null。
 * 直接按 3 行硬切会把「永辉广州」拆到两条 cue，观众要等下一句才知道是同一家店。
 */
function punctuationChunks(text: string, maxChars: number, maxSec?: number, durationSec?: number): string[] | null {
  const clauses = (text.match(CLAUSE) ?? [text]).map((clause) => clause.trim()).filter(Boolean);
  if (clauses.length < 2) return null;

  const fits = (candidate: string) => wrapLines(escapeAssText(candidate), maxChars).length <= MAX_SUBTITLE_LINES;

  /*
   * 时间预算优先：两行装得下但整句话 7 秒多，观众要一直盯着同一页，
   * 这种长页在小句边界处拆成前后两页（例如 95% 在呼吁立法 / 62.8% 想要什么）。
   * 预算内每页不超过总字数的一半向上取整，避免一页长一页短。
   */
  if (maxSec !== undefined && maxSec > 0 && durationSec !== undefined && durationSec > maxSec) {
    const totalWidth = textWidth(clauses.join(""));
    const budgetChars = Math.max(4, Math.ceil(totalWidth / 2));
    const balanced = budgetChunks(clauses, fits, budgetChars);
    if (balanced) return balanced;
  }

  // best[i]：clauses[i..] 最少切成几段；next[i] 记录第一段结束的位置
  const count = clauses.length;
  const best = new Array<number>(count + 1).fill(Number.POSITIVE_INFINITY);
  const next = new Array<number>(count + 1).fill(-1);
  best[count] = 0;

  for (let i = count - 1; i >= 0; i--) {
    let joined = "";
    for (let j = i; j < count; j++) {
      joined += clauses[j] ?? "";
      if (!fits(joined)) break;
      const rest = best[j + 1] ?? Number.POSITIVE_INFINITY;
      if (rest + 1 < (best[i] ?? Number.POSITIVE_INFINITY)) {
        best[i] = rest + 1;
        next[i] = j + 1;
      }
    }
  }

  if (!Number.isFinite(best[0])) return null;

  const chunks: string[] = [];
  for (let i = 0; i < count;) {
    const j = next[i] ?? -1;
    if (j <= i) return null;
    chunks.push(clauses.slice(i, j).join(""));
    i = j;
  }
  return chunks.length > 1 ? chunks : null;
}

/** 退路：按行硬切，保证超长 cue 仍能被拆开 */
function lineChunks(lines: string[]): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < lines.length; i += MAX_SUBTITLE_LINES) {
    chunks.push(lines.slice(i, i + MAX_SUBTITLE_LINES).join(""));
  }
  return chunks;
}

/** 定位尺与字幕折行共用的去标点规则：标点不占词时间 */
const MARK_STRIP = /[\s，,。.！!？?；;：:、“”‘’"'（）()《》〈〉【】…—\-·~]/g;
const MARK_SKIP = /[\s，,。.！!？?；;：:、“”‘’"'（）()《》〈〉【】…—\-·~\\]/;

/** 去掉标点空白后的正文，用作词时间锚点的下标空间 */
export function markPlainText(text: string): string {
  return text.replace(MARK_STRIP, "");
}

/** #rrggbb → ASS 内联颜色 &HBBGGRR&；格式不合法返回 null */
export function hexToAssColour(hex: string): string | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!match) return null;
  const [, r, g, b] = match;
  return `&H${(b as string).toUpperCase()}${(g as string).toUpperCase()}${(r as string).toUpperCase()}&`;
}

/**
 * 在已折好行的字幕文本里找关键词区间（下标按原字符串）。
 * 匹配时忽略标点/空白/换行符 `\N`，所以关键词跨行或台词里带不带逗号都能对上。
 */
export function findHighlightRanges(text: string, patterns: string[]): { start: number; end: number }[] {
  const map: number[] = [];
  let normalized = "";
  for (let i = 0; i < text.length;) {
    if (text[i] === "\\" && text[i + 1] === "N") {
      i += 2;
      continue;
    }
    const ch = text[i] as string;
    if (!MARK_SKIP.test(ch)) {
      normalized += ch;
      map.push(i);
    }
    i += 1;
  }

  const ranges: { start: number; end: number }[] = [];
  for (const pattern of patterns) {
    const needle = markPlainText(pattern);
    if (needle.length < 2) continue;
    let from = 0;
    while (from <= normalized.length - needle.length) {
      const at = normalized.indexOf(needle, from);
      if (at < 0) break;
      const start = map[at] as number;
      const end = at + needle.length < map.length ? (map[at + needle.length] as number) : text.length;
      ranges.push({ start, end });
      from = at + needle.length;
    }
  }
  if (ranges.length === 0) return ranges;

  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: { start: number; end: number }[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

/**
 * 按单条 cue 的实际台词过滤关键词：只保留真正出现在这句里的词；
 * 如果几个词合起来几乎盖满整句（例如卡片把整句出处都标成关键词），
 * 整条字幕都会变橙、失去高亮意义，这时干脆不标色。
 */
export function fitCueHighlights(text: string, patterns: string[], maxCoverage = 0.8): string[] {
  if (patterns.length === 0) return [];
  const plain = markPlainText(text);
  if (!plain) return [];
  const marked = new Uint8Array(plain.length);
  const present: string[] = [];
  for (const pattern of patterns) {
    const needle = markPlainText(pattern);
    if (needle.length < 2) continue;
    let matched = false;
    let from = 0;
    while (from <= plain.length - needle.length) {
      const at = plain.indexOf(needle, from);
      if (at < 0) break;
      matched = true;
      marked.fill(1, at, at + needle.length);
      from = at + needle.length;
    }
    if (matched) present.push(pattern);
  }
  if (present.length === 0) return [];
  let covered = 0;
  for (const value of marked) covered += value;
  if (covered / plain.length > maxCoverage) return [];
  /*
   * 每页最多一个强调词：同一条字幕里命中多个候选时，取“最先念到”的那个，
   * 同起点取更长的（更完整的短语）；与 cardHighlightPatterns 的“长句含短词只留短的”互补。
   */
  let best = present[0] as string;
  let bestAt = plain.indexOf(markPlainText(best));
  for (const pattern of present.slice(1)) {
    const at = plain.indexOf(markPlainText(pattern));
    if (at < bestAt || (at === bestAt && markPlainText(pattern).length > markPlainText(best).length)) {
      best = pattern;
      bestAt = at;
    }
  }
  return [best];
}

/** 折好行的字幕里，某个原串下标之前有多少个「去标点正文字位」 */
function plainIndexBefore(text: string, layoutIndex: number): number {
  let count = 0;
  for (let i = 0; i < layoutIndex;) {
    if (text[i] === "\\" && text[i + 1] === "N") {
      i += 2;
      continue;
    }
    const ch = text[i] as string;
    if (!MARK_SKIP.test(ch)) count += 1;
    i += 1;
  }
  return count;
}

/**
 * 给折好行的 ASS 字幕文本按关键词插入主色标签；没有命中时原样返回。
 *
 * 传入 cue（start/marks）时按词时间让关键词在真正念到时才亮起：
 * 先用暖白，到点用 ASS `\t` 在 140ms 内过渡到主色；念到之前保持普通字幕色。
 */
export function applyAssHighlight(layoutText: string, patterns: string[], accentHex: string, cue?: CueLike): string {
  const ranges = findHighlightRanges(layoutText, patterns);
  if (ranges.length === 0) return layoutText;
  const colour = hexToAssColour(accentHex) ?? "&H3C5AFF&";
  let out = "";
  let cursor = 0;
  for (const range of ranges) {
    const span = layoutText.slice(range.start, range.end);
    let open = `{\\c${colour}}`;
    if (cue?.marks && cue.marks.length > 0) {
      const plainStart = plainIndexBefore(layoutText, range.start);
      const absolute = markTimeAt(cue.marks, plainStart, cue.start);
      const relMs = Math.round((absolute - cue.start) * 1000);
      // 锚点晚于 cue.end（过期）或念到得够早：直接主色，绝不把 \t 排到这条字幕消失之后
      if (relMs > 80 && !isLateMark(absolute, cue)) {
        // 先保持暖白，等旁白念到这个词再切主色
        open = `{\\1c${WARM_WHITE}\\t(${relMs},${relMs + 140},\\1c${colour})}`;
      }
    }
    out += `${layoutText.slice(cursor, range.start)}${open}${span}{\\r}`;
    cursor = range.end;
  }
  return out + layoutText.slice(cursor);
}

export type SubtitleMotion = "off" | "pop" | "focus" | "rise" | "karaoke" | "stamp";

/** 遮罩上升：整条字幕从遮罩下方升入并落定（毫秒，与 remotion/src/subtitle-motion.ts 同值） */
export const SUBTITLE_RISE_MS = 340;
/** 关键词盖章：关键词从放大状态压回原尺寸并显形（毫秒） */
export const SUBTITLE_STAMP_MS = 180;
/** 关键词盖章的起始放大倍数 */
export const SUBTITLE_STAMP_FROM_SCALE = 1.48;

/** 去标点正文字位 → 折行后 layoutText 下标（跳过 \N 与标点空白） */
function layoutPlainMap(layoutText: string): number[] {
  const map: number[] = [];
  for (let i = 0; i < layoutText.length;) {
    if (layoutText[i] === "\\" && layoutText[i + 1] === "N") {
      i += 2;
      continue;
    }
    const ch = layoutText[i] as string;
    if (!MARK_SKIP.test(ch)) map.push(i);
    i += 1;
  }
  return map;
}

/** 词锚点晚于 cue.end：说明开拍前已经念过，入场类动效应直接落定而不是等一个永远不会到的时刻 */
function isLateMark(time: number, cue: CueLike): boolean {
  return cue.end !== undefined && Number.isFinite(cue.end) && time >= cue.end - 1e-9;
}

/** 高亮词的颜色开关：有词时间时先白后主色，没有时直接主色；锚点已过期则直接主色 */
function assColourOpen(layoutText: string, layoutIndex: number, colour: string, cue: CueLike): string {
  if (!cue.marks || cue.marks.length === 0) return `\\1c${colour}`;
  const plainStart = plainIndexBefore(layoutText, layoutIndex);
  const absolute = markTimeAt(cue.marks, plainStart, cue.start);
  if (isLateMark(absolute, cue)) return `\\1c${colour}`;
  const relMs = Math.round((absolute - cue.start) * 1000);
  return relMs > 80 ? `\\1c${WARM_WHITE}\\t(${relMs},${relMs + 140},\\1c${colour})` : `\\1c${colour}`;
}

type CueLike = { start: number; end?: number; marks?: CueMark[] };

/** 按词时间锚点把已折行文本切成入口块：每块从该词念到的时刻开始出现，块内包含其后的标点 */
function assWordSpans(layoutText: string, cue: CueLike): { start: number; end: number; time: number }[] {
  const map = layoutPlainMap(layoutText);
  const wordMarks = (cue.marks ?? []).filter((mark) => mark.at < map.length);
  const spans: { start: number; end: number; time: number }[] = [];
  if (wordMarks.length === 0) {
    spans.push({ start: 0, end: layoutText.length, time: cue.start });
    return spans;
  }
  for (let i = 0; i < wordMarks.length; i++) {
    const mark = wordMarks[i] as CueMark;
    const next = wordMarks[i + 1];
    const start = i === 0 ? 0 : (map[mark.at] ?? layoutText.length);
    const end = next ? (map[next.at] ?? layoutText.length) : layoutText.length;
    if (end > start) spans.push({ start, end, time: mark.time });
  }
  return spans;
}

/**
 * 动效字幕的公共骨架：按词时间锚点把每个词包成独立 ASS 覆盖块，
 * 入场标签由 motionTag 决定；关键词高亮仍按原有时间在同一词块里切主色。
 */
function applyAssWordMotion(
  layoutText: string,
  cue: CueLike,
  patterns: string[],
  colour: string,
  motionTag: (relMs: number) => string,
): string {
  const spans = assWordSpans(layoutText, cue);
  const ranges = patterns.length > 0 ? findHighlightRanges(layoutText, patterns) : [];
  let out = "";
  for (const span of spans) {
    // 负值哨兵 = 锚点晚于 cue.end，motionTag 据此直接给落定样式
    const relMs = isLateMark(span.time, cue) ? -1 : Math.max(0, Math.round((span.time - cue.start) * 1000));
    const entryTag = motionTag(relMs);

    const pieces: { start: number; end: number; hl: boolean }[] = [];
    let cursor = span.start;
    for (const range of ranges) {
      if (range.end <= span.start || range.start >= span.end) continue;
      const hlStart = Math.max(span.start, range.start);
      const hlEnd = Math.min(span.end, range.end);
      if (hlStart > cursor) pieces.push({ start: cursor, end: hlStart, hl: false });
      if (hlEnd > hlStart) pieces.push({ start: hlStart, end: hlEnd, hl: true });
      cursor = hlEnd;
    }
    if (cursor < span.end) pieces.push({ start: cursor, end: span.end, hl: false });
    if (pieces.length === 0) pieces.push({ start: span.start, end: span.end, hl: false });

    pieces.forEach((piece, index) => {
      const text = layoutText.slice(piece.start, piece.end);
      if (index === 0) {
        out += `{${entryTag}}`;
        if (piece.hl) out += `{${assColourOpen(layoutText, piece.start, colour, cue)}}`;
      } else if (piece.hl) {
        out += `{${assColourOpen(layoutText, piece.start, colour, cue)}}`;
      } else {
        // 恢复主色必须带 \1c 前缀：{&HEAF1F4&} 只是无效的覆盖块，
        // 高亮词之后会一路留在主色里（整句变红）。
        out += `{\\1c${WARM_WHITE}}`;
      }
      out += text;
    });
    out += "{\\r}";
  }
  return out;
}

/**
 * 动效字幕 pop：词未念到时透明且略缩小，念到那一刻在 160ms 内放大到原尺寸并淡入。
 * 没有词时间时整句一起弹入；关键词高亮仍按原有时间在同一词块里切主色。
 */
export function applyAssPop(
  layoutText: string,
  cue: CueLike,
  patterns: string[],
  accentHex?: string,
  animationStyleValue?: string,
): string {
  const profile = motionProfile(animationStyleValue);
  const colour = hexToAssColour(accentHex ?? "") ?? "&H3C5AFF&";
  // 档位只改入场自身的时长与起始缩放；standard 下仍是 88 / 160，与旧版逐字符一致
  const fromScale = Math.round(soften(88, 100, profile));
  const durationMs = scaleDuration(160, profile);
  return applyAssWordMotion(layoutText, cue, patterns, colour, (relMs) => {
    if (relMs < 0) return "\\alpha&H00&\\fscx100\\fscy100";
    return `\\alpha&HFF&\\fscx${fromScale}\\fscy${fromScale}\\t(${relMs},${relMs + durationMs},\\alpha&H00&\\fscx100\\fscy100)`;
  });
}

/**
 * focus 的解析曲线（与 remotion/src/subtitle-motion.ts 的 subtitleFocusCurve 同源）：
 * - 透明度：前 35% 窗口（98ms）线性 0→1，先显形；
 * - 模糊：整段 280ms 从 6 脚本 px 按三次缓出收干到 0；
 * - 缩放：整段 280ms 从 94% 按三次缓出回到 100%。
 * ASS 的 \t 只支持幂函数，无法原生表达 (1-t)^3；这里把曲线切成 SUBTITLE_FOCUS_STAGES 段折线，
 * 每段一个 \t，时间首尾相接（libass 顺序应用，每段从上一段末尾值继续）。
 */
export const SUBTITLE_FOCUS_MS = 280;
export const SUBTITLE_FOCUS_BLUR = 6;
export const SUBTITLE_FOCUS_STAGES = 4;
export const SUBTITLE_FOCUS_OPACITY_PORTION = 0.35;

const assNum = (value: number): string => String(Number(value.toFixed(2)));

/** focus 单个词的入口标签序列；relMs < 0 表示锚点过期，直接落定（不透明、无模糊、原尺寸） */
export function assFocusEntry(relMs: number, animationStyleValue?: string): string {
  if (relMs < 0) return "\\alpha&H00&\\blur0\\fscx100\\fscy100";
  const profile = motionProfile(animationStyleValue);
  const blurFrom = soften(SUBTITLE_FOCUS_BLUR, 0, profile);
  const scaleFrom = soften(94, 100, profile);
  const durationMs = scaleDuration(SUBTITLE_FOCUS_MS, profile);
  const t = Math.max(0, Math.round(relMs));
  const parts: string[] = [`\\alpha&HFF&\\blur${assNum(blurFrom)}\\fscx${assNum(scaleFrom)}\\fscy${assNum(scaleFrom)}`];
  const alphaEnd = t + Math.round(durationMs * SUBTITLE_FOCUS_OPACITY_PORTION);
  parts.push(`\\t(${t},${alphaEnd},\\alpha&H00&)`);
  // 折线的节点：三次缓出到第 i/N 个时间处，blur/scale 分别走了多少
  const nodes = Array.from({ length: SUBTITLE_FOCUS_STAGES + 1 }, (_, i) => {
    const raw = i / SUBTITLE_FOCUS_STAGES;
    const progress = 1 - Math.pow(1 - raw, 3);
    return {
      at: t + Math.round(durationMs * raw),
      blur: blurFrom * (1 - progress),
      scale: scaleFrom + (100 - scaleFrom) * progress,
    };
  });
  for (let i = 1; i < nodes.length; i++) {
    const from = nodes[i - 1]!;
    const to = nodes[i]!;
    // 末段固定收到整数目标值，避免 99.99 之类的浮点尾巴
    const blur = i === nodes.length - 1 ? 0 : to.blur;
    const scale = i === nodes.length - 1 ? 100 : to.scale;
    parts.push(`\\t(${from.at},${to.at},\\blur${assNum(blur)}\\fscx${assNum(scale)}\\fscy${assNum(scale)})`);
  }
  return parts.join("");
}

/**
 * 动效字幕 focus：逐词虚焦聚焦。词未念到时透明、略小且带高斯模糊，
 * 念到后在 280ms 内按三条曲线落到清晰（半透明先在前 35% 显形，模糊与缩放全程三次缓出，不回弹）。
 * 没有词时间时整句一起聚焦；关键词高亮仍按原有时间在同一词块里切主色。
 */
export function applyAssFocus(
  layoutText: string,
  cue: CueLike,
  patterns: string[],
  accentHex?: string,
  animationStyleValue?: string,
): string {
  const colour = hexToAssColour(accentHex ?? "") ?? "&H3C5AFF&";
  return applyAssWordMotion(layoutText, cue, patterns, colour, (relMs) => assFocusEntry(relMs, animationStyleValue));
}

/**
 * 动效字幕 rise：遮罩上升。
 * 整条字幕（含折行）从最终位置下方升入，用固定的矩形遮罩把还在下方的部分裁掉，
 * `\move` 走完后停在原位，之后完全静止；关键词仍按原有词时间从暖白过渡到主色。
 * `\move` 会覆盖内置的底边居中定位，必须按 Alignment 2 的锚点（画面底边居中的 MarginV 处）给出坐标；
 * 位移量 = 块高（1.17 × 行数 × size）+ 遮罩下沿余量（0.35em + 描边 + 阴影 + 取整）+ 顶部描边，
 * 保证第 0 帧整块文字（含描边）都在遮罩之外；落定后遮罩上下仍包住整块墨迹。
 * 只用于 Subtitle 样式（Alignment 2，底边居中）。
 */
export function applyAssRise(
  layoutText: string,
  cue: CueLike,
  patterns: string[],
  accentHex: string | undefined,
  box: {
    width: number;
    height: number;
    subtitleSize: number;
    subtitleMarginV: number;
    subtitleOutline?: number;
    subtitleShadow?: number;
  },
  animationStyleValue?: string,
): string {
  const colour = hexToAssColour(accentHex ?? "") ?? "&H3C5AFF&";
  const lines = Math.max(1, layoutText.split("\\N").length);
  const size = Math.max(1, box.subtitleSize);
  const cx = Math.round(box.width / 2);
  const yEnd = Math.round(box.height - box.subtitleMarginV);
  /*
   * 与 remotion/src/subtitle-motion.ts 的 subtitleRiseGeometry 同式（单位脚本 px）：
   * 块高 = 1.17 × 行数 × size；遮罩上下各多留 0.25em / 0.35em，再按本样式的 outline、shadow 外扩，
   * 保证落定后描边/阴影不被切、首帧整块（含顶部描边）都在遮罩下沿之外。
   */
  const block = 1.17 * lines * size;
  const outline = Math.max(0, box.subtitleOutline ?? 0);
  const shadow = Math.max(0, box.subtitleShadow ?? 0);
  const clipTopOffset = block + 0.25 * size + outline;
  const clipBottomOffset = 0.35 * size + outline + shadow + 0.02 * size;
  const drop = block + clipBottomOffset + outline + 0.02 * size;
  const clipTop = Math.floor(yEnd - clipTopOffset);
  const clipBottom = Math.floor(yEnd + clipBottomOffset);
  const startY = Math.ceil(yEnd + drop);
  // 只缩时长，不缩位移：drop 是「首帧整块（含描边）都在遮罩外」的下界，缩了就会漏出半截字
  const durationMs = scaleDuration(SUBTITLE_RISE_MS, motionProfile(animationStyleValue));
  const head = `\\move(${cx},${startY},${cx},${yEnd},0,${durationMs})\\clip(0,${clipTop},${Math.round(box.width)},${clipBottom})`;

  const ranges = patterns.length > 0 ? findHighlightRanges(layoutText, patterns) : [];
  if (ranges.length === 0) return `{${head}}${layoutText}`;
  // 关键词只换颜色、不加会重置整条定位的 \r，否则 \move / \clip 会被清掉
  let out = `{${head}}`;
  let cursor = 0;
  for (const range of ranges) {
    out += layoutText.slice(cursor, range.start);
    out += `{${assColourOpen(layoutText, range.start, colour, cue)}}${layoutText.slice(range.start, range.end)}{\\1c${WARM_WHITE}}`;
    cursor = range.end;
  }
  return out + layoutText.slice(cursor);
}

/**
 * 动效字幕 karaoke：卡拉 OK 填色。
 * 原生 ASS 逐词 `\kf` 扫描：未念到是暖白（SecondaryColour），念到的那一刻起按该词时长从左到右扫成主色
 * （PrimaryColour），扫过的部分保持主色；第一个词之前的空档用一个不含文字的 `\k` 占位，
 * 最后一个词扫到 cue 结束。没有词时间时整句在 cue 时长内扫一遍。
 * 整句最终都会是主色，所以这种风格下不再叠加关键词高亮（高亮本来就包含在填色里）。
 */
export function applyAssKaraoke(
  layoutText: string,
  cue: { start: number; end: number; marks?: CueMark[] },
  accentHex?: string,
): string {
  const colour = hexToAssColour(accentHex ?? "") ?? "&H3C5AFF&";
  const spans = assWordSpans(layoutText, cue);
  // ASS 的 \k / \kf 时长单位是「厘秒」，这里全程用厘秒计算，标签里的数字直接可用
  const totalCs = Math.max(1, Math.round((cue.end - cue.start) * 100));
  const late = (time: number) => time >= cue.end - 1e-9;
  const hasWordMarks = spans.length > 1 || (cue.marks ?? []).some((mark) => mark.at < markPlainText(layoutText).length);
  // 已经过期（锚点在 cue.end 或之后）的词：开拍前念过，从一开始就是主色，不参与扫描
  const toCs = (seconds: number) => Math.max(0, Math.min(totalCs, Math.round((seconds - cue.start) * 100)));

  /*
   * libass 中 \kf 的新效果段必须紧贴在新行的第一个可见字形前；
   * 直接把 {\kf..} 写在 \N 前会把换行算进上一段扫描，或让下一行落入上一段的时长。
   * 所以按 \N 拆成物理行，每行单独计扫描时长（有词时间：该行所有词的实际区间之和；
   * 无词时间：按该行可见字数占全句的比例分总时长，先扫完上一行再扫下一行——与 Remotion karaokeTimeline 一致）。
   * 无词时间时不再把整段 \N 文本放进一个 {\kf}。
   */
  if (!hasWordMarks) {
    const plainLines = layoutText.split("\\N");
    const visibleCount = plainLines.map((line) => Array.from(line).filter((ch) => !MARK_SKIP.test(ch)).length);
    const totalVisible = visibleCount.reduce((sum, n) => sum + n, 0) || 1;
    let out = `{\\1c${colour}\\2c${WARM_WHITE}}`;
    let consumed = 0;
    plainLines.forEach((line, index) => {
      if (index > 0) out += "\\N";
      if (!line) return;
      const visible = visibleCount[index] ?? 0;
      const isLastVisible = visibleCount.slice(index + 1).every((n) => n === 0);
      const start = Math.round((totalCs * consumed) / totalVisible);
      consumed += visible;
      const end = isLastVisible ? totalCs : Math.round((totalCs * consumed) / totalVisible);
      // 每个物理行各自一个 {\kf}，紧贴该行第一个字符；\N 留在标签外，不占扫描时长
      out += visible > 0 ? `{\\kf${Math.max(0, end - start)}}${line}` : line;
    });
    return out;
  }

  /*
   * 有词时间：每个词从自己念到的时刻扫到下一个词开始，最后一个词扫到 cue.end；
   * 一部分词已过期（锚点在 cue.end 之后）时，这些词从一开始就是主色，未过期的词仍照常扫描。
   * 按原始布局顺序逐词输出，\N 留在它原本所在的词块尾部，不单独占扫描时长。
   */
  const timed: { line: string; from: number; to: number }[] = [];
  let cursor = 0;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i] as { start: number; end: number; time: number };
    const next = spans[i + 1];
    const expired = late(span.time);
    const from = expired ? cursor : Math.max(cursor, toCs(span.time));
    const to = expired ? cursor : next && !late(next.time) ? Math.max(from, toCs(next.time)) : totalCs;
    timed.push({ line: layoutText.slice(span.start, span.end), from, to });
    cursor = to;
  }
  let out = `{\\1c${colour}\\2c${WARM_WHITE}}`;
  let clock = 0;
  for (const item of timed) {
    // 前一个词结束后到本词开始前的空档用 \k 占位，不把空档算进任何一个词自己的扫描
    if (item.from > clock) out += `{\\k${item.from - clock}}`;
    out += `{\\kf${Math.max(0, item.to - item.from)}}${item.line}`;
    clock = item.to;
  }
  // 末尾只剩空档才需要占位（clock === 0 说明整句都是过期词，静态主色即可，不补空标签）
  if (clock > 0 && clock < totalCs) out += `{\\k${totalCs - clock}}`;
  return out;
}

/**
 * 动效字幕 stamp：关键词盖章。
 * 普通文字一上屏就是暖白；关键词（与卡片联动的 highlight）先不显示主色填充（描边与阴影始终可见），
 * 等旁白念到它时从 1.48 倍、透明填充在 180ms 内压回原尺寸并显形为主色，像盖下一枚章；落定后保持主色不动。
 * 只有关键词本字参与盖章：命中区间里夹带的逗号、空白与 \N 保持静态暖白字，不缩放、不隐藏。
 * 没有词时间或关键词就在句首时直接以主色出现；没有关键词时整条字幕保持静态暖白。
 * 缩放只作用于关键词字形，相邻文字会随之让位再回位，属正常的逐帧重排。
 */
export function applyAssStamp(
  layoutText: string,
  cue: CueLike,
  patterns: string[],
  accentHex?: string,
  animationStyleValue?: string,
): string {
  if (patterns.length === 0) return layoutText;
  const ranges = findHighlightRanges(layoutText, patterns);
  if (ranges.length === 0) return layoutText;
  const colour = hexToAssColour(accentHex ?? "") ?? "&H3C5AFF&";
  const profile = motionProfile(animationStyleValue);
  const fromScale = Math.round(soften(SUBTITLE_STAMP_FROM_SCALE * 100, 100, profile));
  const durationMs = scaleDuration(SUBTITLE_STAMP_MS, profile);
  /*
   * 只盖关键词本字：findHighlightRanges 会把命中末尾之后的标点/空白一并包进来（静态高亮想连标点一起变色）。
   * stamp 若缩放/隐藏整个区间，标点会先消失、跟着放大再回弹，明显不是印章。这里把每个命中区间
   * 修剪成若干段「连续可见字」（跳过标点空白与 \N），标点和换行保持静态暖白字，每一段可见字是一枚章。
   */
  const runs: { start: number; end: number }[] = [];
  for (const range of ranges) {
    let runStart = -1;
    for (let at = range.start; at < range.end && at < layoutText.length;) {
      // \N 是两个字符的折行转义：整体当不可见分隔符跳过，绝不能把 N 当成关键词字母一起盖章
      if (layoutText[at] === "\\" && layoutText[at + 1] === "N") {
        if (runStart >= 0) {
          runs.push({ start: runStart, end: at });
          runStart = -1;
        }
        at += 2;
        continue;
      }
      const visible = !MARK_SKIP.test(layoutText[at] as string);
      if (visible && runStart < 0) runStart = at;
      if (!visible && runStart >= 0) {
        runs.push({ start: runStart, end: at });
        runStart = -1;
      }
      at += 1;
    }
    if (runStart >= 0) runs.push({ start: runStart, end: range.end });
  }
  if (runs.length === 0) return layoutText;
  let out = "";
  let cursor = 0;
  for (const run of runs) {
    if (run.start < cursor) continue;
    out += layoutText.slice(cursor, run.start);
    const text = layoutText.slice(run.start, run.end);
    let relMs: number | undefined;
    if (cue.marks && cue.marks.length > 0) {
      const plainStart = plainIndexBefore(layoutText, run.start);
      const absolute = markTimeAt(cue.marks, plainStart, cue.start);
      relMs = isLateMark(absolute, cue) ? 0 : Math.round((absolute - cue.start) * 1000);
    }
    if (relMs === undefined || relMs <= 40) {
      out += `{\\1c${colour}}${text}{\\1c${WARM_WHITE}}`;
    } else {
      // 只藏主色填充（\1a），描边与阴影始终可见；位移动画也只动 1a / fscx / fscy，落定后逐项复位
      out +=
        `{\\1c${colour}\\1a&HFF&\\fscx${fromScale}\\fscy${fromScale}` +
        `\\t(${relMs},${relMs + durationMs},\\1a&H00&\\fscx100\\fscy100)}` +
        text +
        `{\\1c${WARM_WHITE}\\1a&H00&\\fscx100\\fscy100}`;
    }
    cursor = run.end;
  }
  return out + layoutText.slice(cursor);
}

/**
 * 用 TTS 词级时间戳（Edge / CosyVoice / 豆包）构造字幕时间锚点。
 * 每个词起点记一条 `(去标点字位, 绝对秒数)`，末尾补一条锚点收住句尾。
 */
export function buildCueMarks(
  text: string,
  words: { text: string; start: number }[],
  startAbs: number,
  duration: number,
): CueMark[] | undefined {
  const marks: CueMark[] = [];
  let cursor = 0;
  for (const word of words) {
    const norm = markPlainText(word.text);
    if (!norm) continue;
    marks.push({ at: cursor, time: startAbs + Math.max(0, word.start) });
    cursor += norm.length;
  }
  if (marks.length === 0) return undefined;
  const total = markPlainText(text).length;
  if (duration > 0 && cursor < total) marks.push({ at: total, time: startAbs + duration });
  return marks;
}

/** 去标点正文字位对应的绝对秒数；越过末端锚点时退回给定上界 */
function markTimeAt(marks: CueMark[], at: number, fallback: number): number {
  if (at <= (marks[0]?.at ?? 0)) return (marks[0]?.time ?? fallback) || fallback;
  for (let i = 0; i < marks.length - 1; i++) {
    const left = marks[i] as CueMark;
    const right = marks[i + 1] as CueMark;
    if (at <= right.at) {
      const span = right.at - left.at;
      if (span <= 0) return left.time;
      return left.time + ((right.time - left.time) * (at - left.at)) / span;
    }
  }
  const last = marks[marks.length - 1] as CueMark;
  return last.time;
}

/**
 * 超长字幕切成多条按时间先后播放。
 *
 * 一条台词折出四五行时，顶上几行会压住信息板；这里优先在标点处切成
 * 每段最多 MAX_SUBTITLE_LINES 行。有词时间锚点时按每段首字的真实念到时刻切，
 * 没有时才按各段可见宽度分配。
 */
export function splitLongCue(cue: SubtitleCue, maxChars: number, maxSec?: number): SubtitleCue[] {
  if (cue.style !== "Subtitle" || cue.end <= cue.start) return [cue];

  const lines = wrapLines(escapeAssText(cue.text), maxChars);
  const overTime = maxSec !== undefined && maxSec > 0 && cue.end - cue.start > maxSec;
  if (lines.length <= MAX_SUBTITLE_LINES && !overTime) return [cue];

  const chunks =
    punctuationChunks(cue.text, maxChars, maxSec, cue.end - cue.start) ??
    (lines.length > MAX_SUBTITLE_LINES ? lineChunks(lines) : [cue.text]);
  const widths = chunks.map((chunk) => textWidth(chunk));
  const total = widths.reduce((sum, width) => sum + width, 0) || 1;
  const duration = cue.end - cue.start;

  // 先算按宽度分配的起点，再用词时间锚点校正（锚点不可信时保留宽度分配）
  const ratioStarts: number[] = [];
  let offsetWidth = 0;
  chunks.forEach((_, i) => {
    ratioStarts.push(cue.start + (duration * offsetWidth) / total);
    offsetWidth += widths[i] ?? 0;
  });
  const starts = ratioStarts.slice();
  if (cue.marks && cue.marks.length > 0) {
    let plainOffset = 0;
    for (let i = 1; i < chunks.length; i++) {
      plainOffset += markPlainText(chunks[i - 1] ?? "").length;
      const mapped = markTimeAt(cue.marks, plainOffset, starts[i] as number);
      const prev = starts[i - 1] as number;
      if (mapped > prev + 0.05 && mapped < cue.end - 0.05) starts[i] = mapped;
    }
  }

  return chunks.map((chunk, i) => ({
    ...cue,
    text: chunk,
    start: starts[i] as number,
    end: i + 1 < chunks.length ? (starts[i + 1] as number) : cue.end,
    marks: undefined,
  }));
}

/** 十六进制两位大写（0..255） */
function assHex2(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
}

/** 从 AABBGGRR 的 shadowColour 解析基础不透明度（ASS alpha 反算）；解析失败退回 0.5 */
function shadowBaseOpacity(shadowColour: string): number {
  const match = /^&H([0-9a-fA-F]{2})[0-9a-fA-F]{6}&?$/.exec(shadowColour.trim());
  if (!match) return 0.5;
  return 1 - Number.parseInt(match[1]!, 16) / 255;
}

/**
 * 把一条已装饰的 ASS 字幕文本改写成「只画阴影」的副本：
 * - 自定义样式 Primary / Secondary / Outline 全透明，只由 BackColour（经 \4a）着色；
 * - 前缀给本层柔影的 \blurB \shadS（S = shadow 值 × offset，B = shadow 值 × blur）\4c 黑 \4a 本层 alpha；
 * - 所有 \alpha&HXX&（含 \t 内的）按本层 alpha 映射成等价的 \4a：0x00 → 本层 alpha，0xFF → 隐藏；
 * - 去掉会盖掉柔影自身的 \blur、会重置 \shad/\4a 的 \r、只影响填充的 \1a/\2c，以及会影响阴影层可见填充的 \1c。
 * 保留 \move/\clip/\fscx/\fscy 与 \t 的缩放/透明度节奏：阴影跟着文字一块动、一块显隐。
 */
export function buildAssShadowText(decorated: string, layerAlpha: number, shad: number, blur: number): string {
  const alpha = Math.max(0, Math.min(255, Math.round(layerAlpha)));
  const aa = assHex2(alpha);
  const mapAlpha = (xx: string): string => {
    const value = Number.parseInt(xx, 16);
    // 0x00（完全不透明）→ 映射到本层 alpha；0xFF（全透明）仍是 FF；其余线性插值
    return `\\4a&H${assHex2(alpha + ((255 - alpha) * value) / 255)}&`;
  };
  const body = decorated.replace(/\{([^}]*)\}/g, (_whole, block: string) => {
    const next = block
      .replace(/\\alpha&H([0-9A-Fa-f]{2})&/g, (_m, xx: string) => mapAlpha(xx))
      .replace(/\\t\(([^)]*?)\\alpha&H([0-9A-Fa-f]{2})&/g, (_m, head: string, xx: string) => {
        return `\\t(${head}${mapAlpha(xx)}`;
      })
      .replace(/\\1a&H[0-9A-Fa-f]{2}&/g, "")
      .replace(/\\2c&H[0-9A-Fa-f]{6}&/g, "")
      .replace(/\\blur[\d.]+/g, "")
      .replace(/\\r(?![a-z])/g, "");
    return `{${next}}`;
  });
  return `{\\blur${assNum(blur)}\\shad${assNum(shad)}\\4c&H000000&\\4a&H${aa}&}${body}`;
}

/** 转义后折行 */
export function layoutCueText(text: string, o: AssOptions): string {
  return wrapAssText(escapeAssText(text), o.maxChars);
}

export function buildAss(
  cues: SubtitleCue[],
  o: AssOptions,
  highlightAccent?: string,
  motion: SubtitleMotion = "off",
  animationStyleValue: string = "standard",
): string {
  const shadowBase = shadowBaseOpacity(o.shadowColour);
  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${o.width}`,
    `PlayResY: ${o.height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // 主样式 Shadow=0：实心投影由下面的低层级「只画阴影」事件叠出分层柔影
    `Style: Subtitle,${o.fontName},${o.subtitleSize},${WARM_WHITE_STYLE},${WARM_WHITE_STYLE},&H00000000,${o.shadowColour},0,0,0,0,100,100,0.5,0,1,${o.subtitleOutline},0,2,${o.marginL},${o.marginR},${o.subtitleMarginV},1`,
    `Style: Title,${o.fontName},${o.titleSize},${WARM_WHITE_STYLE},${WARM_WHITE_STYLE},&H00000000,${o.shadowColour},0,0,0,0,100,100,0.5,0,1,${o.titleOutline},0,5,${o.marginL},${o.marginR},${o.titleMarginV},1`,
    // 只画阴影的样式：Primary/Secondary/Outline 全透明（&HFF），只有 BackColour 可见；\shad 由事件内按层给
    `Style: SubtitleShadow,${o.fontName},${o.subtitleSize},&HFF000000,&HFF000000,&HFF000000,${o.shadowColour},0,0,0,0,100,100,0.5,0,1,${o.subtitleOutline},${o.subtitleShadow},2,${o.marginL},${o.marginR},${o.subtitleMarginV},1`,
    `Style: TitleShadow,${o.fontName},${o.titleSize},&HFF000000,&HFF000000,&HFF000000,${o.shadowColour},0,0,0,0,100,100,0.5,0,1,${o.titleOutline},${o.titleShadow},5,${o.marginL},${o.marginR},${o.titleMarginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  const events = cues.map((cue) => {
    const laid = layoutCueText(cue.text, o);
    const patterns = cue.highlight ?? [];
    let decorated = laid;
    if (cue.style === "Subtitle") {
      if (motion === "pop") {
        decorated = applyAssPop(laid, cue, patterns, highlightAccent, animationStyleValue);
      } else if (motion === "focus") {
        decorated = applyAssFocus(laid, cue, patterns, highlightAccent, animationStyleValue);
      } else if (motion === "rise") {
        decorated = applyAssRise(laid, cue, patterns, highlightAccent, o, animationStyleValue);
      } else if (motion === "karaoke") {
        decorated = applyAssKaraoke(laid, cue, highlightAccent);
      } else if (motion === "stamp") {
        decorated = applyAssStamp(laid, cue, patterns, highlightAccent, animationStyleValue);
      } else if (highlightAccent && patterns.length > 0) {
        decorated = applyAssHighlight(laid, patterns, highlightAccent, cue);
      }
    }
    const start = formatAssTime(cue.start);
    const end = formatAssTime(cue.end);
    const shadowStyle = cue.style === "Title" ? "TitleShadow" : "SubtitleShadow";
    const shadowValue = cue.style === "Title" ? o.titleShadow : o.subtitleShadow;
    const lines = [`Dialogue: 0,${start},${end},${cue.style},,0,0,0,,${decorated}`];
    // 多层柔影：低层级（-1 最贴近文字、-n 最外最虚），每条只画一层，主事件始终在最前
    if (shadowValue > 0) {
      SUBTITLE_SHADOW_LAYERS.forEach((layer, index) => {
        const layerAlpha = Math.round(255 * (1 - Math.max(0, Math.min(1, shadowBase * layer.weight))));
        const shadowText =
          cue.style === "Title"
            ? `{\\blur${assNum(layer.blur * shadowValue)}\\shad${assNum(layer.offset * shadowValue)}\\4c&H000000&\\4a&H${assHex2(layerAlpha)}&}${decorated}`
            : buildAssShadowText(decorated, layerAlpha, layer.offset * shadowValue, layer.blur * shadowValue);
        lines.push(`Dialogue: -${index + 1},${start},${end},${shadowStyle},,0,0,0,,${shadowText}`);
      });
    }
    return lines.join("\n");
  });

  return `${[...header, ...events].join("\n")}\n`;
}
