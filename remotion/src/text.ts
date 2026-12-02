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
  return out;
}

/** 按容器宽度断行，行数偏多时按平均字数再断一次并收匀 */
export function wrapTitle(text: string, perLine: number): string[] {
  const first = breakLines(text, perLine);
  if (first.length < 2) return first;

  const total = first.reduce((sum, line) => sum + Array.from(line).length, 0);
  const ideal = Math.ceil(total / first.length);

  if (ideal >= perLine) return avoidPunctuationStart(balance(first));

  const second = breakLines(text, ideal);
  return avoidPunctuationStart(balance(second.length >= 2 ? second : first));
}

/** 中文避头尾：标点不能出现在行首，把上一行最后一个字带下来 */
function avoidPunctuationStart(lines: string[]): string[] {
  const bad = /^[，。、；：！？）》」』】…—·]/;

  for (let i = 1; i < lines.length; i++) {
    const current = lines[i] ?? "";
    const prev = lines[i - 1] ?? "";
    if (!bad.test(current) || prev.length <= 1) continue;

    lines[i - 1] = prev.slice(0, -1);
    lines[i] = prev.slice(-1) + current;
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

  lines[lines.length - 2] = prev.slice(0, target);
  lines[lines.length - 1] = prev.slice(target) + last;
  return lines;
}
