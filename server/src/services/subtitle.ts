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

/** 环境不支持分词器时为 null */
const segmenter = (() => {
  try {
    return new Intl.Segmenter("zh-CN", { granularity: "word" });
  } catch {
    return null;
  }
})();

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
}

/** 两个相邻分词之间的接缝等级：数词粘连与中英交界按词内处理，单字落在实词一侧按不确定处理 */
function seamLevel(prev: Segment, next: Segment, chars: string[]): number {
  const prevLast = prev.text.slice(-1);
  const nextFirst = next.text.slice(0, 1);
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

/** 标记每个位置前一位的断点等级 */
function breakLevels(text: string, size: number): Uint8Array {
  const levels = new Uint8Array(size + 1);
  const chars = [...text];

  if (!segmenter) {
    let index = 0;
    for (const ch of chars) {
      index += 1;
      if (TAIL_PUNCT.test(ch)) levels[index] = Break.AfterPunct;
    }
    return levels;
  }

  const parts: Segment[] = [...segmenter.segment(text)].map((part) => ({
    index: part.index,
    length: [...part.segment].length,
    text: part.segment,
  }));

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

/**
 * 超长字幕切成多条按时间先后播放。
 *
 * 一条台词折出四五行时，顶上几行会压住信息板；这里按折行结果切成
 * 每段最多 MAX_SUBTITLE_LINES 行，时长按各段可见宽度分配，读音不变。
 */
export function splitLongCue(cue: SubtitleCue, maxChars: number): SubtitleCue[] {
  if (cue.style !== "Subtitle" || cue.end <= cue.start) return [cue];

  const lines = wrapLines(escapeAssText(cue.text), maxChars);
  if (lines.length <= MAX_SUBTITLE_LINES) return [cue];

  const chunks: string[] = [];
  for (let i = 0; i < lines.length; i += MAX_SUBTITLE_LINES) {
    chunks.push(lines.slice(i, i + MAX_SUBTITLE_LINES).join(""));
  }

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
