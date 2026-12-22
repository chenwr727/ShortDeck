import { createRequire } from "node:module";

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
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  return `${h}:${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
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

/**
 * 优先在标点后切长 cue，找不到合规切法时返回 null。
 * 直接按 3 行硬切会把「永辉广州」拆到两条 cue，观众要等下一句才知道是同一家店。
 */
function punctuationChunks(text: string, maxChars: number): string[] | null {
  const clauses = (text.match(CLAUSE) ?? [text]).map((clause) => clause.trim()).filter(Boolean);
  if (clauses.length < 2) return null;

  const fits = (candidate: string) => wrapLines(escapeAssText(candidate), maxChars).length <= MAX_SUBTITLE_LINES;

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
  return covered / plain.length > maxCoverage ? [] : present;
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
 * 先用白色，到点用 ASS `\t` 在 140ms 内过渡到主色；念到之前保持普通字幕色。
 */
export function applyAssHighlight(
  layoutText: string,
  patterns: string[],
  accentHex: string,
  cue?: { start: number; marks?: CueMark[] },
): string {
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
      if (relMs > 80) {
        // 先保持白色，等旁白念到这个词再切主色
        open = `{\\1c&HFFFFFF&\\t(${relMs},${relMs + 140},\\1c${colour})}`;
      }
    }
    out += `${layoutText.slice(cursor, range.start)}${open}${span}{\\r}`;
    cursor = range.end;
  }
  return out + layoutText.slice(cursor);
}

export type SubtitleMotion = "off" | "pop";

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

/** 高亮词的颜色开关：有词时间时先白后主色，没有时直接主色 */
function assColourOpen(layoutText: string, layoutIndex: number, colour: string, cue: CueLike): string {
  if (!cue.marks || cue.marks.length === 0) return `\\1c${colour}`;
  const plainStart = plainIndexBefore(layoutText, layoutIndex);
  const absolute = markTimeAt(cue.marks, plainStart, cue.start);
  const relMs = Math.round((absolute - cue.start) * 1000);
  return relMs > 80 ? `\\1c&HFFFFFF&\\t(${relMs},${relMs + 140},\\1c${colour})` : `\\1c${colour}`;
}

type CueLike = { start: number; marks?: CueMark[] };

/**
 * 动效字幕 pop：按词时间锚点把每个词包成独立 ASS 覆盖块，
 * 词未念到时透明且略缩小，念到那一刻在 160ms 内放大到原尺寸并淡入。
 * 没有词时间时整句一起弹入；关键词高亮仍按原有时间在同一词块里切主色。
 */
export function applyAssPop(layoutText: string, cue: CueLike, patterns: string[], accentHex?: string): string {
  const colour = hexToAssColour(accentHex ?? "") ?? "&H3C5AFF&";
  const map = layoutPlainMap(layoutText);
  const wordMarks = (cue.marks ?? []).filter((mark) => mark.at < map.length);
  const spans: { start: number; end: number; time: number }[] = [];
  if (wordMarks.length === 0) {
    spans.push({ start: 0, end: layoutText.length, time: cue.start });
  } else {
    for (let i = 0; i < wordMarks.length; i++) {
      const mark = wordMarks[i] as CueMark;
      const next = wordMarks[i + 1];
      const start = i === 0 ? 0 : (map[mark.at] ?? layoutText.length);
      const end = next ? (map[next.at] ?? layoutText.length) : layoutText.length;
      if (end > start) spans.push({ start, end, time: mark.time });
    }
  }

  const ranges = patterns.length > 0 ? findHighlightRanges(layoutText, patterns) : [];
  let out = "";
  for (const span of spans) {
    const popRel = Math.max(0, Math.round((span.time - cue.start) * 1000));
    const popTag = `\\alpha&HFF&\\fscx88\\fscy88\\t(${popRel},${popRel + 160},\\alpha&H00&\\fscx100\\fscy100)`;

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
        out += `{${popTag}}`;
        if (piece.hl) out += `{${assColourOpen(layoutText, piece.start, colour, cue)}}`;
      } else if (piece.hl) {
        out += `{${assColourOpen(layoutText, piece.start, colour, cue)}}`;
      } else {
        out += "{\\1c&HFFFFFF&}";
      }
      out += text;
    });
    out += "{\\r}";
  }
  return out;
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
export function splitLongCue(cue: SubtitleCue, maxChars: number): SubtitleCue[] {
  if (cue.style !== "Subtitle" || cue.end <= cue.start) return [cue];

  const lines = wrapLines(escapeAssText(cue.text), maxChars);
  if (lines.length <= MAX_SUBTITLE_LINES) return [cue];

  const chunks = punctuationChunks(cue.text, maxChars) ?? lineChunks(lines);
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

/** 转义后折行 */
export function layoutCueText(text: string, o: AssOptions): string {
  return wrapAssText(escapeAssText(text), o.maxChars);
}

export function buildAss(
  cues: SubtitleCue[],
  o: AssOptions,
  highlightAccent?: string,
  motion: SubtitleMotion = "off",
): string {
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
    `Style: Subtitle,${o.fontName},${o.subtitleSize},&H00FFFFFF,&H00FFFFFF,&H00000000,${o.shadowColour},0,0,0,0,100,100,0.5,0,1,${o.subtitleOutline},${o.subtitleShadow},2,${o.marginL},${o.marginR},${o.subtitleMarginV},1`,
    `Style: Title,${o.fontName},${o.titleSize},&H00FFFFFF,&H00FFFFFF,&H00000000,${o.shadowColour},0,0,0,0,100,100,0.5,0,1,${o.titleOutline},${o.titleShadow},5,${o.marginL},${o.marginR},${o.titleMarginV},1`,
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
        decorated = applyAssPop(laid, cue, patterns, highlightAccent);
      } else if (highlightAccent && patterns.length > 0) {
        decorated = applyAssHighlight(laid, patterns, highlightAccent, cue);
      }
    }
    return `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},${cue.style},,0,0,0,,${decorated}`;
  });

  return `${[...header, ...events].join("\n")}\n`;
}
