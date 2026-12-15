import assert from "node:assert/strict";
import test from "node:test";
import { charsPerLine, escapeAssText, MAX_SUBTITLE_LINES, splitLongCue, wrapAssText, wrapLines } from "./subtitle.js";

/** 96 号字在 1080 宽、左右各 108 边距下的容量 */
const MAX96 = charsPerLine(1080 - 108 - 108, 96);
/** 视频默认 72 号字下的容量，正好会触发「永辉 / 广州」那种三行硬切 */
const MAX72 = charsPerLine(1080 - 108 - 108, 72);

function linesOf(text: string, maxChars = MAX96): string[] {
  return wrapAssText(escapeAssText(text), maxChars).split("\\N");
}

test("短到放得下时不折行", () => {
  assert.deepEqual(linesOf("就这一句"), ["就这一句"]);
});

test("折行后拼回去与原文逐字一致", () => {
  const texts = [
    "本来大家都以为要等到周日，结果昨晚他人就回来了。",
    "倒黄的主力，其实是共和党里的强硬派。",
    "一跌狠了，董事会和两党，谁都坐不住。",
  ];
  for (const text of texts) {
    assert.equal(linesOf(text).join(""), text);
  }
});

test("每行都不超过容量", () => {
  const text = "他说这句话的时候，语气里带着一种说不出的疲惫。";
  for (const line of linesOf(text)) {
    assert.ok([...line].length <= MAX96, `「${line}」超出行宽`);
  }
});

test("标点不落在行首", () => {
  const texts = [
    "本来大家都以为要等到周日，结果昨晚他人就回来了。",
    "倒黄的主力，其实是共和党里的强硬派。",
    "这一波操作让整个行业都没想到，连对手都愣住了。",
  ];
  for (const text of texts) {
    for (const line of linesOf(text).slice(1)) {
      assert.doesNotMatch(line, /^[，。、；：！？）】」』]/, `「${line}」以标点开头`);
    }
  }
});

/**
 * 回归：单字虚词不该孤零零挂在行尾。
 * 曾经「本来大家都以为要|等到周日」把助动词「要」悬在行尾，是本轮修掉的问题。
 */
test("单字虚词不悬在行尾", () => {
  const lines = linesOf("本来大家都以为要等到周日，结果昨晚他人就回来了。");
  assert.ok(!lines.slice(0, -1).some((line) => /[要会能想让把被给跟和与及或向从对]$/.test(line)), lines.join(" / "));
});

test("不产生明显过短的行", () => {
  const texts = [
    "本来大家都以为要等到周日，结果昨晚他人就回来了。",
    "他说这句话的时候，语气里带着一种说不出的疲惫。",
    "如果他们真的决定这么做，那我们就只能另想办法了。",
  ];
  for (const text of texts) {
    const lens = linesOf(text).map((line) => [...line].length);
    assert.ok(Math.min(...lens) >= 4, `出现 ${Math.min(...lens)} 字的畸短行：${linesOf(text).join(" / ")}`);
  }
});

/**
 * 回归：数字词被拆到两行。
 *
 * Intl.Segmenter 对不认识的词组会退化成逐字切分，「两|亿」「追|剧」的接缝
 * 于是拿到词接缝待遇（代价几乎为零），DP 顺手就在那里断开。实测成片里
 * 「从零干到两／亿用户」「跟当年不追／剧没法上班」都是这么产生的。
 */
test("不把数字词拆到两行", () => {
  for (const text of ["两年半，从零干到两亿用户，猜猜是啥？", "i人管两亿用户？那我这e人还有啥盼头。"]) {
    assert.ok(
      !linesOf(text)
        .slice(1)
        .some((line) => /^[亿万千百十]/.test(line)),
      linesOf(text).join(" / "),
    );
  }
});

/**
 * 回归：「从零干到两／亿用户」。
 *
 * 上一条只按 MAX96（11 字）验，断点正好落在「亿」之后，看着是过的。
 * 但 9 字宽下整句 18 字只能切成两行各 9，唯一的断点恰好劈开「两亿」——
 * 行数被写死成理论值，DP 除了拆数字无路可走。修法是撞上禁止接缝时
 * 允许多加一行。这条按多个宽度扫，卡的就是那个死角。
 */
test("任何行宽下都不劈开数字", () => {
  const NUMERAL = /[〇零一二三四五六七八九十百千万亿两0-9.]/;
  const MEASURE = /[个次件条位名本台套份年月日天周秒分块元毛角户人家只张页步倍]/;
  const texts = [
    "两年半，从零干到两亿用户，猜猜是啥？",
    "日活破两亿，卡在一点二亿整整五个月。",
    "这部剧分账收入两亿三千万。",
    "成本一个亿，分账两个亿。",
  ];

  for (const text of texts) {
    for (let maxChars = 6; maxChars <= 14; maxChars++) {
      const lines = linesOf(text, maxChars);
      for (let i = 0; i < lines.length - 1; i++) {
        const last = [...(lines[i] as string)].pop() ?? "";
        const next = [...(lines[i + 1] as string)][0] ?? "";
        const split = NUMERAL.test(last) && (NUMERAL.test(next) || MEASURE.test(next));
        assert.ok(!split, `${maxChars} 字宽把数字劈开了：「${lines.join(" / ")}」`);
      }
    }
  }
});

test("不把常见双字词拆到两行", () => {
  const cases: [string, RegExp][] = [
    ["这我懂，跟当年不追剧没法上班一样。", /^剧/],
    ["倒黄的主力，其实是共和党里的强硬派。", /^党/],
    ["俩看仿真人，俩看3D漫，一个看真人。", /^漫/],
  ];
  for (const [text, bad] of cases) {
    assert.ok(
      !linesOf(text)
        .slice(1)
        .some((line) => bad.test(line)),
      linesOf(text).join(" / "),
    );
  }
});

test("转义后不再含可能破坏 ASS 解析的字符", () => {
  const escaped = escapeAssText("他说：{这里}要用\\斜杠");
  assert.doesNotMatch(escaped, /[{}]/);
  assert.doesNotMatch(escaped, /\\/);
});

test("字号越大每行能放的字越少", () => {
  const area = 1080 - 108 - 108;
  assert.ok(charsPerLine(area, 96) < charsPerLine(area, 72));
  assert.equal(charsPerLine(area, 0), 0);
});

test("超长字幕切成多条：每段不超过行数上限，时间首尾相接", () => {
  const text =
    "先说结论，他们不是输在技术上，而是输在把技术当成了全部，等反应过来的时候，市场已经换了赛道，钱也烧完了。";
  const cue = { text, start: 10, end: 16, style: "Subtitle" as const };
  const pieces = splitLongCue(cue, MAX96);

  assert.ok(pieces.length > 1, "超长字幕应该被拆开");
  assert.equal(pieces[0]?.start, 10);
  assert.equal(pieces.at(-1)?.end, 16);
  for (let i = 1; i < pieces.length; i++) assert.equal(pieces[i]?.start, pieces[i - 1]?.end);
  for (const piece of pieces) {
    assert.ok(wrapLines(escapeAssText(piece.text), MAX96).length <= MAX_SUBTITLE_LINES, piece.text);
  }
  // 拆开只是分段显示，文字不能丢
  assert.equal(pieces.map((piece) => piece.text).join(""), text);
});

test("切长 cue 优先在标点处切，不把「永辉广州」拆到两条", () => {
  const text = "我还在超市看见盒马辣椒炒肉配米饭不到20，大润发食堂人均12到15，永辉广州现炒快餐3个菜12、4个菜15。";
  const cue = { text, start: 10, end: 16.7, style: "Subtitle" as const };
  const pieces = splitLongCue(cue, MAX72);

  assert.ok(pieces.length > 1, "这条应该被拆开");
  assert.equal(pieces.map((piece) => piece.text).join(""), text);
  assert.ok(
    pieces.some((piece) => piece.text.includes("永辉广州")),
    `「永辉广州」被拆开了：${pieces.map((piece) => piece.text).join(" | ")}`,
  );
  for (const piece of pieces) {
    assert.ok(wrapLines(escapeAssText(piece.text), MAX72).length <= MAX_SUBTITLE_LINES, piece.text);
  }
});

test("未收录品牌 + 地名保持在同一行：永辉广州", () => {
  const lines = wrapLines(escapeAssText("大润发食堂人均12到15，永辉广州现炒快餐3个菜12、4个菜15。"), MAX72);
  assert.ok(
    lines.some((line) => line.includes("永辉广州")),
    `「永辉广州」被折到两行了：${lines.join(" | ")}`,
  );
});

test("短字幕和标题字幕不拆", () => {
  const short = { text: "就这一句", start: 0, end: 2, style: "Subtitle" as const };
  assert.deepEqual(splitLongCue(short, MAX96), [short]);

  const title = { text: "很长的一条标题也不会被拆成多段", start: 0, end: 2, style: "Title" as const };
  assert.deepEqual(splitLongCue(title, MAX96), [title]);
});
