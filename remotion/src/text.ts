/** 按字符宽度断行，英文单词尽量不切断 */
function breakLines(text: string, perLine: number): string[] {
  const tokens = text.match(/[A-Za-z0-9]+|\s+|[^\sA-Za-z0-9]/g) ?? [];
  const lines: string[] = [];
  let line = "";

  for (const token of tokens) {
    const next = line + token;
    if (Array.from(next.trim()).length > perLine && line.trim()) {
      lines.push(line.trim());
      line = token.trimStart();
    } else {
      line = next;
    }
  }
  if (line.trim()) lines.push(line.trim());

  return lines.filter(Boolean).slice(0, 5);
}

/** 标点优先断行：顺着逗号等标点断，每行一个完整小句 */
export function wrapPhrase(text: string, perLine: number): string[] {
  const count = (s: string) => Array.from(s).length;
  if (count(text) <= perLine) return [text];

  // 贪婪匹配：一串非标点 + 可选的一个标点，即「半句话」
  const clauses = text.match(/[^，。、；：！？]+[，。、；：！？]?/g) ?? [text];
  const lines: string[] = [];
  let line = "";

  for (const clause of clauses) {
    if (count(clause) > perLine) {
      // 单个小句超宽时硬断：先摘下尾随标点，均分后挂回行末，各段各自成行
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

  // 行数软上限 4 行；超出则整段重新均分，保证不丢字且每行放得下
  if (lines.length <= 4) return lines;
  return evenSplit(lines.join(""), perLine);
}

/** 把一段超宽文本均分成若干行，最长与最短只差一字 */
function evenSplit(text: string, perLine: number): string[] {
  const chars = Array.from(text);
  const rows = Math.ceil(chars.length / perLine);
  if (rows <= 1) return [text];

  const byWord = splitAtWords(chars, perLine);
  if (byWord.length <= rows) return byWord;

  // 每行至少几个字，余数摊给前面几行
  const base = Math.floor(chars.length / rows);
  const extra = chars.length % rows;

  const out: string[] = [];
  let cursor = 0;
  for (let i = 0; i < rows; i++) {
    const take = base + (i < extra ? 1 : 0);
    if (take <= 0) continue;
    out.push(chars.slice(cursor, cursor + take).join(""));
    cursor += take;
  }
  if (cursor < chars.length) out[out.length - 1] += chars.slice(cursor).join("");
  return out;
}

/** 按行宽贪心断行，断点避开常见双字词中间 */
function splitAtWords(chars: string[], perLine: number): string[] {
  const out: string[] = [];
  let cursor = 0;

  while (cursor < chars.length) {
    let end = Math.min(cursor + perLine, chars.length);
    if (end < chars.length) {
      // 断点卡在词中间就回收，落到词边界为止
      for (let guard = 0; guard < perLine && end > cursor + 1 && isWordSplit(chars, end); guard++) {
        const next = retreatTo(chars, cursor, end);
        // 整词放不下时保持原断点，避免空行与死循环
        if (next === end || next <= cursor) break;
        end = next;
      }
    }
    out.push(chars.slice(cursor, end).join(""));
    cursor = end;
  }

  // 末行只有一两字时，从上一行回移，避免孤字吊尾
  if (out.length >= 2) {
    const last = out[out.length - 1] ?? "";
    const prev = out[out.length - 2] ?? "";
    // 去掉标点后算实际字数，单个标点不算孤立
    const lastWidth = Array.from(last.replace(/[，。、；：！？]/g, "")).length;
    const prevChars = Array.from(prev);
    if (lastWidth <= 1 && prevChars.length > 2) {
      const moved = prevChars.pop() as string;
      out[out.length - 2] = prevChars.join("");
      out[out.length - 1] = moved + last;
    }
  }

  return out;
}

/** 断在英文单词或数字串里时退到其起点，其余情况退一格 */
function retreatTo(chars: string[], start: number, end: number): number {
  const left = chars[end - 1] ?? "";
  const right = chars[end] ?? "";
  if (/[A-Za-z]/.test(left) && /[A-Za-z]/.test(right)) return backToWordStart(chars, start, end);
  if (/[0-9]/.test(left) && /[0-9]/.test(right)) return backToNumberStart(chars, start, end);
  return end - 1;
}

/** 回退到当前英文单词的起点，退不过行首就保持原断点 */
function backToWordStart(chars: string[], start: number, end: number): number {
  let at = end;
  while (at > start && /[A-Za-z]/.test(chars[at - 1] ?? "")) at -= 1;
  return at > start ? at : end;
}

/** 回退到数字串起点；数字在行首放不下时保持原断点 */
function backToNumberStart(chars: string[], start: number, end: number): number {
  let at = end;
  while (at > start && /[0-9]/.test(chars[at - 1] ?? "")) at -= 1;
  return at > start ? at : end;
}

/** 断点是否落在词中间：常见双字词、英文单词或数字里 */
function isWordSplit(chars: string[], end: number): boolean {
  if (end <= 0 || end >= chars.length) return false;
  const left = chars[end - 1] ?? "";
  const right = chars[end] ?? "";

  // 英文单词不拆：断点两侧都是字母就算词中间
  if (/[A-Za-z]/.test(left) && /[A-Za-z]/.test(right)) return true;

  // 数字不拆：148% 断成 1 / 48% 会让整句读不通
  if (/[0-9]/.test(left) && /[0-9]/.test(right)) return true;
  if (/[0-9]/.test(left) && NUMERIC_UNITS.has(right)) return true;

  if (!/[\u4e00-\u9fff]/.test(left) || !/[\u4e00-\u9fff]/.test(right)) return false;

  // 中文数字与量词连写（二十天、三百块）不拆
  if (CN_DIGITS.has(left) && (CN_DIGITS.has(right) || NUMERIC_UNITS.has(right))) return true;
  return COMMON_WORDS.has(`${left}${right}`);
}

/** 中文数字，与量词连写时视为整体 */
const CN_DIGITS = new Set(Array.from("零一二三四五六七八九十百千万亿两半"));

/** 紧跟在数字后的单位与量词，和数字绑在一起不拆 */
const NUMERIC_UNITS = new Set(Array.from("％%万亿千百十元块倍年月日号点分秒米克吨人个只条件次度岁天周号"));

/** 高频双字词，只用于避免在词中间断行 */
const COMMON_WORDS = new Set([
  "机器",
  "买家",
  "现金",
  "五年",
  "二手",
  "系统",
  "更新",
  "输入",
  "输出",
  "时间",
  "价格",
  "数据",
  "产品",
  "功能",
  "版本",
  "内存",
  "屏幕",
  "电池",
  "芯片",
  "相机",
  "信号",
  "网络",
  "服务",
  "平台",
  "客户",
  "公司",
  "市场",
  "成本",
  "收入",
  "费用",
  "问题",
  "答案",
  "方法",
  "结果",
  "原因",
  "效果",
  "方向",
  "选择",
  "习惯",
  "经验",
  "能力",
]);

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
    return avoidPunctuationStart(evenSplit(text, perLine));
  }
  return settled;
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
