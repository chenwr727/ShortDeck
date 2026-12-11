import { createRequire } from "node:module";

export interface SubtitleCue {
  text: string;
  start: number;
  end: number;
  style: "Subtitle" | "Title";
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

/** 两个相邻分词之间的接缝等级：数词粘连与中英交界按词内处理，单字落在实词一侧按不确定处理 */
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
  if (mixed) return Break.Inside;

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

  for (let at = 0; at < chars.length; at++) {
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

const MID_WORD_COST = 300;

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
  const blocked = (cuts: number[] | null) => !cuts || cuts.some((cut) => (levels[cut] as number) === Break.Forbidden);
  if (!blocked(preferred)) return preferred;

  const relaxed = solveLines(chars, width, maxChars, levels, lineCount + 1);
  if (!blocked(relaxed)) return relaxed;

  // 两种都避不开（极短文本），保住原先的均衡切法
  return preferred ?? relaxed;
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
  return lines;
}

/** 按可见宽度折行，行间用 \N */
export function wrapAssText(text: string, maxChars: number): string {
  return wrapLines(text, maxChars).join("\\N");
}

/** 单条字幕最多渲染的行数；再多会顶进画面中部的信息板 */
export const MAX_SUBTITLE_LINES = 3;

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

/**
 * 超长字幕切成多条按时间先后播放。
 *
 * 一条台词折出四五行时，顶上几行会压住信息板；这里优先在标点处切成
 * 每段最多 MAX_SUBTITLE_LINES 行，时长按各段可见宽度分配，读音不变。
 */
export function splitLongCue(cue: SubtitleCue, maxChars: number): SubtitleCue[] {
  if (cue.style !== "Subtitle" || cue.end <= cue.start) return [cue];

  const lines = wrapLines(escapeAssText(cue.text), maxChars);
  if (lines.length <= MAX_SUBTITLE_LINES) return [cue];

  const chunks = punctuationChunks(cue.text, maxChars) ?? lineChunks(lines);

  const widths = chunks.map((chunk) => textWidth(chunk));
  const total = widths.reduce((sum, width) => sum + width, 0) || 1;
  const duration = cue.end - cue.start;

  const pieces: SubtitleCue[] = [];
  let start = cue.start;
  chunks.forEach((chunk, i) => {
    const end = i === chunks.length - 1 ? cue.end : start + (duration * (widths[i] ?? 0)) / total;
    pieces.push({ ...cue, text: chunk, start, end });
    start = end;
  });
  return pieces;
}

/** 转义后折行 */
export function layoutCueText(text: string, o: AssOptions): string {
  return wrapAssText(escapeAssText(text), o.maxChars);
}

export function buildAss(cues: SubtitleCue[], o: AssOptions): string {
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

  const events = cues.map(
    (cue) =>
      `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},${cue.style},,0,0,0,,${layoutCueText(
        cue.text,
        o,
      )}`,
  );

  return `${[...header, ...events].join("\n")}\n`;
}
