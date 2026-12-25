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

/**
 * jieba 分词，并把被切开的数字+单位重新粘起来（29块 + 9 → 29块9）。
 *
 * jieba 的 simple 模式会把空白吞掉；这里先把空白单独切出来，再贴到前一个词的末尾，
 * 所以每个 token 拼回去与原文逐字一致（含空格、换行、全角空格），折行时空白跟着前一个词走，
 * 不会凭空消失，也不会跑到行首。只有不含空白的文本与旧实现完全一致。
 */
function tokensOf(text: string): string[] {
  const tokens: string[] = [];
  let leading = "";
  for (const part of text.match(/\s+|\S+/g) ?? []) {
    if (/^\s+$/.test(part)) {
      if (tokens.length > 0) tokens[tokens.length - 1] += part;
      else leading += part;
      continue;
    }
    const before = tokens.length;
    for (const token of jieba.doSegment(part, { simple: true })) {
      if (!token) continue;
      const prev = tokens.at(-1);
      // 只在本段非空白文本内部做数字 / 后缀 / 字母数字粘连，不跨过空白
      if (tokens.length > before && prev !== undefined && joinsToken(prev, token)) {
        tokens[tokens.length - 1] = prev + token;
      } else {
        tokens.push(token);
      }
    }
    // 分词器把某个片段整个丢掉时兜底保留（保证不丢字）
    if (tokens.length === before) tokens.push(part);
  }
  if (leading) {
    if (tokens.length > 0) tokens[0] = leading + tokens[0];
    else tokens.push(leading);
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

/**
 * 按词装行：每个 token 不拆，放不下就换行；只有比整行还长的 token 才硬切（英文长单词也只有这时才切开）。
 * token 自带的空白（词尾空格）原样留在行尾，不裁剪——行与行拼回去与原文逐字一致，
 * UnderlineCard 才能按长度把每一行对回原文字符下标。只有单个 token 本身超过行宽才可能超过预算。
 */
function packTokens(tokens: string[], perLine: number): string[] {
  const budget = Math.max(1, Math.floor(perLine));
  const lines: string[] = [];
  let line = "";

  for (const token of tokens) {
    if (!token) continue;
    const chars = Array.from(token);
    if (chars.length > budget) {
      if (line) {
        lines.push(line);
        line = "";
      }
      // 超长词：先把词尾空白摘出来，按预算硬切词本身，再把空白挂回最后一块
      const word = token.replace(/\s+$/, "");
      const trailing = token.slice(word.length);
      const wordChars = Array.from(word);
      if (wordChars.length === 0) {
        // 纯空白串比整行还长（极端情况）：同样按预算切块
        for (let i = 0; i < chars.length; i += budget) lines.push(chars.slice(i, i + budget).join(""));
        continue;
      }
      const pieces: string[] = [];
      for (let i = 0; i < wordChars.length; i += budget) pieces.push(wordChars.slice(i, i + budget).join(""));
      pieces[pieces.length - 1] += trailing;
      lines.push(...pieces);
      continue;
    }
    if (line && Array.from(line + token).length > budget) {
      lines.push(line);
      line = token;
    } else {
      line += token;
    }
  }
  if (line) lines.push(line);

  return balanceTokens(lines);
}

/** 末行只剩一两个词时，从上一行末尾挪一个词下来，避免孤字吊尾 */
function balanceTokens(lines: string[]): string[] {
  if (lines.length < 2) return lines;
  const last = lines.at(-1) ?? "";
  const prev = lines.at(-2) ?? "";
  // 行尾空白是原文的一部分（留给上一行），不参与「末行是否太短」的宽度估算
  const lastWidth = Array.from(last.replace(/[，。、；：！？\s]/g, "")).length;
  const prevWidth = Array.from(prev.replace(/\s+$/, "")).length;
  if (!last || lastWidth >= (prevWidth + lastWidth) * 0.34) return lines;

  const prevTokens = tokensOf(prev);
  if (prevTokens.length < 2) return lines;
  const moved = prevTokens.pop() as string;
  // 词尾空白跟着词一起挪走，不算进词长（否则带空格的英文短词永远挪不动）
  if (Array.from(moved.replace(/\s+$/, "")).length > 4) return lines;
  lines[lines.length - 2] = prevTokens.join("");
  lines[lines.length - 1] = moved + last;
  return lines;
}

/** 按词断行，英文、数字和中文词都不从中间切（除非单个词比整行还长）；空格保留在词尾，拼回去与原文一致 */
function breakLines(text: string, perLine: number): string[] {
  return packTokens(tokensOf(text), perLine);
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

/** 折行后的一行及其在原文里的字符区间（下标基于 Array.from(text)） */
export type PhraseLine = {
  /** 行文本（含行尾空白时也是原文的一部分） */
  line: string;
  /** 起始字符下标（含） */
  start: number;
  /** 结束字符下标（不含） */
  end: number;
};

/**
 * 把折行结果对回原文字符区间：wrapPhrase 保留原文的每个字符（含空格），按行长度顺序切回即可。
 * 若传入的 lines 与原文拼不回一致（例如外部手写的断行），按 perLine 做定宽兜底切分，
 * 保证任何一行都不超过预算、顺序与原文一致——绝不回退成整段不折行的一块。
 */
export function layoutPhrase(text: string, perLine: number, lines: string[] = wrapPhrase(text, perLine)): PhraseLine[] {
  const chars = Array.from(text);
  const out: PhraseLine[] = [];
  let cursor = 0;
  for (const line of lines) {
    const len = Array.from(line).length;
    out.push({ line, start: cursor, end: Math.min(chars.length, cursor + len) });
    cursor += len;
  }
  if (cursor === chars.length && out.every((item) => chars.slice(item.start, item.end).join("") === item.line)) {
    return out;
  }
  // 兜底：定宽硬切，每行 ≤ perLine，覆盖全文且不重叠
  const budget = Math.max(1, Math.floor(perLine));
  const fallback: PhraseLine[] = [];
  for (let i = 0; i < chars.length; i += budget) {
    const end = Math.min(chars.length, i + budget);
    fallback.push({ line: chars.slice(i, end).join(""), start: i, end });
  }
  return fallback;
}

/** 与后端 scenes.ts 的 normalize 同一组字符：数「正文字数」时不计标点与空白 */
const PLAIN_STRIP = /[\s，,。.！!？?；;：:、“”‘’"'（）()《》〈〉【】…—\-·~]/u;

function isPlainChar(char: string): boolean {
  return !PLAIN_STRIP.test(char);
}

/** UnderlineCard 逐字划线需要的高亮映射：重点短语在原文里的字符区间 + 正文字符序号 */
export type UnderlineEmphasis = {
  /** 重点短语是否在原文里找到（且非空） */
  has: boolean;
  /** 重点短语起始字符下标（含） */
  start: number;
  /** 结束字符下标（不含） */
  end: number;
  /** 重点短语之前（不含）出现的正文字数：第 k 个正文字的划线序号 = plainAfter[abs] - plainBefore */
  plainBefore: number;
  /** 重点短语里的正文字数（标点、空白不计）；也是划线进度 1 对应的笔尖终点 */
  plainCount: number;
  /** plainAfter[i] = 连第 i 个字符在内已经出现的正文字数 */
  plainAfter: number[];
  /** 全文正文字数 */
  plainTotal: number;
};

/**
 * 计算 UnderlineCard 的高亮 / 逐字变色映射。下标全部基于 Array.from(text)，
 * 空白与标点不占正文字数：英文 / 带空格的摘录里，「AI 时代」的序号是连续的 1..4，不会被空格撑开。
 */
export function underlineEmphasis(text: string, emphasis: string): UnderlineEmphasis {
  const chars = Array.from(text);
  const plainAfter: number[] = [];
  let plainTotal = 0;
  for (const char of chars) {
    if (isPlainChar(char)) plainTotal += 1;
    plainAfter.push(plainTotal);
  }
  const rawAt = emphasis ? text.indexOf(emphasis) : -1;
  const start = rawAt >= 0 ? Array.from(text.slice(0, rawAt)).length : -1;
  const length = rawAt >= 0 ? Array.from(emphasis).length : 0;
  const has = start >= 0 && length > 0;
  const end = has ? start + length : -1;
  const plainBefore = has && start > 0 ? plainAfter[start - 1]! : 0;
  let plainCount = 0;
  if (has) {
    for (let i = start; i < end; i++) if (isPlainChar(chars[i]!)) plainCount += 1;
  }
  return { has, start, end, plainBefore, plainCount, plainAfter, plainTotal };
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

  // 含空白（英文 / 中英混排）：空格已随前一个词装行，不能再按字符挪字凑匀
  // （字符级挪动会把空格挤到行首、把单词拆开）。只按词重排到平均行宽；拼回去与原文逐字一致。
  if (/\s/.test(text)) {
    if (ideal >= perLine) return first;
    const second = breakLines(text, ideal);
    return second.length >= 2 ? second : first;
  }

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
