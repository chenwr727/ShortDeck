import * as segmentitModule from "segmentit";

/*
 * 中文没有空格，纯按字数断行会把「厨师」拆成「厨 / 师」。
 * 用 jieba 词典的纯 JS 实现先分词，再按词装行；Remotion 渲染在 Chrome 里，
 * 原生 nodejieba 进不来，segmentit 是能在浏览器里跑的 jieba 词典实现。
 *
 * 打包器走 ESM 构建（具名导出），Node 直接跑单测时走 CJS 构建（只有 default），
 * 两种形态都接住，text.ts 才能在服务端单测里直接验证断行规则。
 */
const segmentit =
  "Segment" in segmentitModule
    ? segmentitModule
    : ((segmentitModule as unknown as { default?: typeof segmentitModule }).default ?? segmentitModule);
const jieba = segmentit.useDefault(new segmentit.Segment());

/** jieba 分词，并把被切开的数字+单位重新粘起来（29块 + 9 → 29块9） */
function tokensOf(text: string): string[] {
  const tokens: string[] = [];
  for (const token of jieba.doSegment(text, { simple: true })) {
    if (!token) continue;
    const prev = tokens.at(-1);
    if (prev && joinsToken(prev, token)) tokens[tokens.length - 1] = prev + token;
    else tokens.push(token);
  }
  return tokens;
}

/** 单字后缀：断在它前面会把「生鲜区卖」拆成「生鲜 / 区卖」 */
const SUFFIX = new Set(Array.from("区店市省县镇村街路层楼号期届季"));

/** 两段拼接处是否还是同一个数字或字母数字串（8GB+128GB / 15% / 29块9） */
function joinsToken(left: string, right: string): boolean {
  const l = Array.from(left).at(-1) ?? "";
  const r = Array.from(right)[0] ?? "";
  if (!l || !r) return false;
  // 后缀开头的词并回前一个词：生鲜 + 区卖 → 生鲜区卖
  if (/[一-鿿]/.test(l) && SUFFIX.has(r)) return true;
  // 字母数字与连接符不拆：8GB + 128GB
  if (/[A-Za-z0-9]/.test(l) && /[A-Za-z0-9%+./-]/.test(r)) return true;
  if (/[%+./-]/.test(l) && /[A-Za-z0-9]/.test(r)) return true;
  if (/[0-9]/.test(l) && (/[0-9]/.test(r) || NUMERIC_UNITS.has(r))) return true;
  if (NUMERIC_UNITS.has(l) && (/[0-9]/.test(r) || CN_DIGITS.has(r))) return true;
  if (CN_DIGITS.has(l) && (CN_DIGITS.has(r) || NUMERIC_UNITS.has(r))) return true;
  return false;
}

/** 按词装行：每个 token 不拆，放不下就换行；超长 token 只能硬切 */
function packTokens(tokens: string[], perLine: number): string[] {
  const lines: string[] = [];
  let line = "";

  for (const token of tokens) {
    if (!token) continue;
    const chars = Array.from(token);
    if (chars.length > perLine) {
      if (line) {
        lines.push(line);
        line = "";
      }
      for (let i = 0; i < chars.length; i += perLine) lines.push(chars.slice(i, i + perLine).join(""));
      continue;
    }
    if (line && Array.from(line + token).length > perLine) {
      lines.push(line);
      line = token;
    } else {
      line += token;
    }
  }
  if (line) lines.push(line);

  return balanceTokens(lines.map((l) => l.trim()).filter(Boolean));
}

/** 末行只剩一两个词时，从上一行末尾挪一个词下来，避免孤字吊尾 */
function balanceTokens(lines: string[]): string[] {
  if (lines.length < 2) return lines;
  const last = lines.at(-1) ?? "";
  const prev = lines.at(-2) ?? "";
  const lastWidth = Array.from(last.replace(/[，。、；：！？]/g, "")).length;
  if (!last || lastWidth >= (Array.from(prev).length + lastWidth) * 0.34) return lines;

  const prevTokens = tokensOf(prev);
  if (prevTokens.length < 2) return lines;
  const moved = prevTokens.pop() as string;
  if (Array.from(moved).length > 4) return lines;
  lines[lines.length - 2] = prevTokens.join("");
  lines[lines.length - 1] = moved + last;
  return lines;
}

/** 按词断行，英文、数字和中文词都不从中间切 */
function breakLines(text: string, perLine: number): string[] {
  return packTokens(tokensOf(text), perLine).slice(0, 5);
}

/** 标点优先断行：顺着逗号等标点断，每行一个完整小句；小句超宽再按词装 */
export function wrapPhrase(text: string, perLine: number): string[] {
  const count = (s: string) => Array.from(s).length;
  if (count(text) <= perLine) return [text];

  // 贪婪匹配：一串非标点 + 可选的一个标点，即「半句话」；「·」也当分隔符
  const clauses = text.match(/[^，。、；：！？·]+[，。、；：！？·]?/g) ?? [text];
  const lines: string[] = [];
  let line = "";

  for (const clause of clauses) {
    if (count(clause) > perLine) {
      // 单个小句超宽时按词装行，尾随标点挂回最后一行
      const tailPunct = /[，。、；：！？]$/.exec(clause)?.[0] ?? "";
      const pure = tailPunct ? clause.slice(0, -tailPunct.length) : clause;
      const pieces = evenSplit(pure, perLine);
      if (tailPunct && pieces.length > 0) pieces[pieces.length - 1] += tailPunct;

      if (line) {
        lines.push(line);
        line = "";
      }
      lines.push(...pieces);
      continue;
    }

    if (line && count(line + clause) > perLine) {
      lines.push(line);
      line = clause;
    } else {
      line += clause;
    }
  }

  if (line) lines.push(line);

  // 行数软上限 4 行；超出就整段按词重排，宁可多一行也不拆词
  if (lines.length <= 4) return lines;
  return evenSplit(lines.join(""), perLine);
}

/** 超宽文本按词分行；单个词太长时只能按字硬切 */
function evenSplit(text: string, perLine: number): string[] {
  const chars = Array.from(text);
  if (chars.length <= perLine) return [text];
  return packTokens(tokensOf(text), perLine);
}

/** 中文数字，与量词连写时视为整体 */
const CN_DIGITS = new Set(Array.from("零一二三四五六七八九十百千万亿两半"));

/** 紧跟在数字后的单位与量词，和数字绑在一起不拆 */
const NUMERIC_UNITS = new Set(Array.from("％%万亿千百十元块倍年月日号点分秒米克吨人个只条件次度岁天周号"));

/** 按容器宽度断行，行数偏多时按平均字数再断一次并收匀 */
export function wrapTitle(text: string, perLine: number): string[] {
  const first = breakLines(text, perLine);
  if (first.length < 2) return first;

  const total = first.reduce((sum, line) => sum + Array.from(line).length, 0);
  const ideal = Math.ceil(total / first.length);

  const picked =
    ideal >= perLine
      ? first
      : (() => {
          const second = breakLines(text, ideal);
          return second.length >= 2 ? second : first;
        })();

  const settled = avoidPunctuationStart(balance(picked));
  // 含数字的标题走 evenSplit，字符级挪动容易把 230亿 / 二十天 这类拆开
  if (/[\d零一二三四五六七八九十百千万亿两半]/.test(text)) {
    return avoidSplitNegation(avoidPunctuationStart(evenSplit(text, perLine)));
  }
  return avoidSplitNegation(settled);
}

/**
 * 单字否定词不能吊在行尾：「贾老板不 / 造车了」会把「不造车」读成两截。
 * 把行尾的否定字挪到下一行行首（上一行只剩它一个字时不动）。
 */
const NEGATION_HEAD = /[不没未别非无莫]/;

function avoidSplitNegation(lines: string[]): string[] {
  const out = [...lines];
  for (let i = 0; i < out.length - 1; i++) {
    const prev = out[i] ?? "";
    const next = out[i + 1] ?? "";
    if (!prev || !next) continue;
    const chars = Array.from(prev);
    if (chars.length <= 1) continue;
    const last = chars.at(-1) ?? "";
    if (!NEGATION_HEAD.test(last)) continue;
    chars.pop();
    out[i] = chars.join("");
    out[i + 1] = last + next;
  }
  // 否定字被单独挤成一行时，并回下一行
  for (let i = out.length - 2; i >= 0; i--) {
    const cur = out[i] ?? "";
    const next = out[i + 1] ?? "";
    if (Array.from(cur).length === 1 && NEGATION_HEAD.test(cur) && next) {
      out[i] = "";
      out[i + 1] = cur + next;
    }
  }
  return out.filter(Boolean);
}

/** 中文避头尾：标点不能出现在行首，把上一行最后一个字带下来 */
function avoidPunctuationStart(lines: string[]): string[] {
  const bad = /^[，。、；：！？）》」』】…—·]/;

  for (let i = 1; i < lines.length; i++) {
    const current = lines[i] ?? "";
    const prev = lines[i - 1] ?? "";
    if (!bad.test(current) || prev.length <= 1) continue;

    const head = prev.slice(0, -1);
    const tail = prev.slice(-1) + current;
    // 把上一行末字带下来时可能切开数字，宁可行首带标点也别断数字
    if (isTokenBroken(head, tail)) continue;

    lines[i - 1] = head;
    lines[i] = tail;
  }

  return lines;
}

/** 最后一行只剩一两个字会很难看，把上一行的字挪下来凑匀 */
function balance(lines: string[]): string[] {
  if (lines.length < 2) return lines;

  const last = lines[lines.length - 1] ?? "";
  const prev = lines[lines.length - 2] ?? "";
  if (!last || last.length >= (prev.length + last.length) * 0.34) return lines;

  const target = Math.ceil((prev.length + last.length) / 2);
  const move = prev.length - target;
  if (move <= 0) return lines;

  // 回移落在数字或英文中间会让整句读不通，放弃这次凑匀
  const head = prev.slice(0, target);
  const tail = prev.slice(target) + last;
  if (isTokenBroken(head, tail)) return lines;

  lines[lines.length - 2] = head;
  lines[lines.length - 1] = tail;
  return lines;
}

/** 两段拼接处是否切开了数字或英文单词 */
function isTokenBroken(head: string, tail: string): boolean {
  const left = Array.from(head).pop() ?? "";
  const right = Array.from(tail)[0] ?? "";
  if (/[0-9]/.test(left) && /[0-9]/.test(right)) return true;
  if (/[0-9]/.test(left) && NUMERIC_UNITS.has(right)) return true;
  return /[A-Za-z]/.test(left) && /[A-Za-z]/.test(right);
}
