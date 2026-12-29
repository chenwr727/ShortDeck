import assert from "node:assert/strict";
import test from "node:test";
import {
  applyAssHighlight,
  applyAssFocus,
  applyAssKaraoke,
  applyAssPop,
  applyAssRise,
  applyAssStamp,
  assFocusEntry,
  buildAss,
  buildAssShadowText,
  buildCueMarks,
  charsPerLine,
  escapeAssText,
  findHighlightRanges,
  fitCueHighlights,
  hexToAssColour,
  formatAssTime,
  SUBTITLE_RISE_MS,
  SUBTITLE_SHADOW_LAYERS,
  SUBTITLE_STAMP_FROM_SCALE,
  SUBTITLE_STAMP_MS,
  SUBTITLE_TEXT_COLOUR,
  MAX_SUBTITLE_LINES,
  markPlainText,
  splitLongCue,
  wrapAssText,
  wrapLines,
} from "./subtitle.js";

/** focus 的四段折线 \t（每段只动 blur/fscx/fscy；alpha 由前 35% 的独立 \t 负责） */
const FOCUS_CURVE = [
  "\\t(0,70,\\blur2.53\\fscx97.47\\fscy97.47)",
  "\\t(70,140,\\blur0.75\\fscx99.25\\fscy99.25)",
  "\\t(140,210,\\blur0.09\\fscx99.91\\fscy99.91)",
  "\\t(210,280,\\blur0\\fscx100\\fscy100)",
].join("");
const FOCUS_AT = (rel: number) =>
  `\\t(${rel},${rel + 98},\\alpha&H00&)${FOCUS_CURVE.replace(/\\t\((\d+),(\d+),/g, (_, a, b) => `\\t(${rel + Number(a)},${rel + Number(b)},`)}`;
const FOCUS_AT_0 = FOCUS_AT(0);
const FOCUS_AT_100 = FOCUS_AT(100);
const FOCUS_AT_1000 = FOCUS_AT(1000);
const FOCUS_AT_2000 = FOCUS_AT(2000);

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

/**
 * 回归：成片里出现过「AI递 / 归」「所 / 以」。
 *
 * 中英交界的词接缝（AI|递归）被当成词内，词内断行代价又压不过行宽均衡，
 * DP 就把「递归」「所以」劈到了两行。
 */
test("不把「AI递归」「所以」拆到两行", () => {
  const text = "他发了十八分钟微博，理由叫AI递归——AI自己进化，人卷不动了，所以未来三年95%的车企可能消失。";
  for (const maxChars of [MAX96, MAX72]) {
    const raw = wrapAssText(escapeAssText(text), maxChars);
    assert.ok(!raw.includes("递\\N归"), raw);
    assert.ok(!raw.includes("所\\N以"), raw);
    assert.ok(
      wrapLines(escapeAssText(text), maxChars).some((line) => line.includes("AI递归")),
      `「AI递归」被拆开了：「${raw}」`,
    );
  }
});

/**
 * 回归：小数点被当成句读标点，行宽较窄时「249.8」被断成「249.」/「8万」。
 */
test("任何行宽下都不拆小数和数字", () => {
  const text = "今年前三季度营收249.8万美元，涨了513.8%，几乎全来自机器人，汽车可以忽略不计。";
  const SPLIT_NUMBER = /\d\.\|\d|\d\|\.\d|\d\|\d/;
  for (let maxChars = 8; maxChars <= MAX72; maxChars++) {
    const joined = linesOf(text, maxChars).join("|");
    assert.ok(!SPLIT_NUMBER.test(joined), `${maxChars} 字宽把数字拆开了：「${joined}」`);
  }
});

test("顿号不悬在行尾", () => {
  const lines = linesOf("机器人累计卖了817台，表演、接待、安防、学校教具，全是小生意，但比烧钱的车强。", MAX72);
  assert.ok(!lines.slice(0, -1).some((line) => line.endsWith("、")), lines.join(" / "));
});

test("竖屏单条字幕最多两行：超出的长台词按标点拆成多条 cue", () => {
  assert.equal(MAX_SUBTITLE_LINES, 2);
  const text = "他发了十八分钟微博，理由叫AI递归——AI自己进化，人卷不动了，所以未来三年95%的车企可能消失。";
  const cue = { text, start: 10, end: 20, style: "Subtitle" as const };
  const pieces = splitLongCue(cue, MAX72);

  assert.equal(pieces.length, 2);
  assert.equal(pieces.map((piece) => piece.text).join(""), text);
  assert.equal(pieces[0]?.start, 10);
  assert.equal(pieces.at(-1)?.end, 20);
  for (const piece of pieces) {
    assert.ok(wrapLines(escapeAssText(piece.text), MAX72).length <= MAX_SUBTITLE_LINES, piece.text);
    assert.ok(!wrapAssText(escapeAssText(piece.text), MAX72).includes("递\\N归"), piece.text);
  }
});

test("单页超时拆分：两行装得下但停留超 6 秒的句子，在标点处拆成前后两页", () => {
  const text = "95%的受访出版社在呼吁立法，62.8%最想要标准合同和授权分成。";
  const cue = { text, start: 10, end: 17.75, style: "Subtitle" as const };
  const pieces = splitLongCue(cue, 17, 6);
  assert.equal(pieces.length, 2);
  assert.equal(pieces.map((piece) => piece.text).join(""), text);
  assert.equal(pieces[0]?.text, "95%的受访出版社在呼吁立法，");
  assert.equal(pieces[1]?.text, "62.8%最想要标准合同和授权分成。");
  assert.equal(pieces[0]?.start, 10);
  assert.equal(pieces.at(-1)?.end, 17.75);
  // 两页各在两行以内
  for (const piece of pieces)
    assert.ok(wrapLines(escapeAssText(piece.text), 17).length <= MAX_SUBTITLE_LINES, piece.text);
  // 预算内的句子不拆；maxSec=0 也不拆
  const short = splitLongCue({ text: "第一句话，第二句话。", start: 0, end: 3, style: "Subtitle" }, 17, 6);
  assert.deepEqual(
    short.map((piece) => piece.text),
    ["第一句话，第二句话。"],
  );
  const off = splitLongCue(
    { text: "第一句话说完了，第二句话也在这里说完。", start: 0, end: 8, style: "Subtitle" },
    17,
    0,
  );
  assert.deepEqual(
    off.map((piece) => piece.text),
    ["第一句话说完了，第二句话也在这里说完。"],
  );
});

test("单页超时拆分：词时间锚点把第二页起点对到真实开口时刻", () => {
  const text = "95%的受访出版社在呼吁立法，62.8%最想要标准合同和授权分成。";
  // 第一页去掉标点后 14 字：第二页从第 14 个字念到的时刻开始
  const cue = {
    text,
    start: 10,
    end: 17.75,
    style: "Subtitle" as const,
    marks: [
      { at: 0, time: 10.1 },
      { at: 14, time: 13.4 },
      { at: 30, time: 17.7 },
    ],
  };
  const pieces = splitLongCue(cue, 17, 6);
  assert.equal(pieces.length, 2);
  assert.equal(pieces[1]?.start, 13.4);
  assert.equal(pieces[1]?.marks, undefined);
});

test("词时间锚点：去标点字位与真实时刻对齐", () => {
  assert.equal(markPlainText("FF干了十二年，烧了四十个亿。"), "FF干了十二年烧了四十个亿");
  const marks = buildCueMarks(
    "FF干了十二年，烧了四十个亿。",
    [
      { text: "FF", start: 0.1 },
      { text: "干", start: 0.65 },
      { text: "了", start: 0.825 },
      { text: "十二", start: 0.912 },
      { text: "年", start: 1.262 },
      { text: "，", start: 1.6 },
      { text: "烧", start: 1.8 },
    ],
    10,
    3,
  );
  assert.deepEqual(marks, [
    { at: 0, time: 10.1 },
    { at: 2, time: 10.65 },
    { at: 3, time: 10.825 },
    { at: 4, time: 10.912 },
    { at: 6, time: 11.262 },
    { at: 7, time: 11.8 },
    // 末尾补锚点收住句尾（去标点正文共 13 字，最后一条词起点在第 7 字）
    { at: 13, time: 13 },
  ]);
});

test("超长字幕按词时间锚点切分：第二段从真实念到的时刻开始，而非按宽度比例", () => {
  const text = "他发了十八分钟微博，理由叫AI递归——AI自己进化，人卷不动了，所以未来三年95%的车企可能消失。";
  // 比例分配时第二段约在 14.2s；锚点把「人卷不动了…」提前到真实念到的 9.5s
  const cue = {
    text,
    start: 8,
    end: 20,
    style: "Subtitle" as const,
    marks: [
      { at: 0, time: 8.1 },
      { at: 22, time: 9.5 },
      { at: 43, time: 18 },
    ],
  };
  const pieces = splitLongCue(cue, MAX72);
  assert.ok(pieces.length >= 2);
  const second = pieces[1]!;
  assert.equal(second.start, 9.5);
  assert.equal(pieces[0]?.start, 8);
  assert.equal(pieces.at(-1)?.end, 20);
  // 切完的片段不再携带整句锚点
  assert.equal(second.marks, undefined);
});

test("没有锚点时仍按宽度比例切分超长字幕", () => {
  const text = "他发了十八分钟微博，理由叫AI递归——AI自己进化，人卷不动了，所以未来三年95%的车企可能消失。";
  const cue = { text, start: 8, end: 20, style: "Subtitle" as const };
  const pieces = splitLongCue(cue, MAX72);
  assert.ok(pieces.length >= 2);
  // 按宽度比例：第一段占 22/43 字宽 → 第二段起点约 14.2s
  assert.ok(Math.abs((pieces[1]?.start ?? 0) - 14.2) < 0.1, `second start=${pieces[1]?.start}`);
});

test("主色转 ASS 内联颜色：BBGGRR 顺序，非法值返回 null", () => {
  assert.equal(hexToAssColour("#ff5a3c"), "&H3C5AFF&");
  assert.equal(hexToAssColour("#fff"), null);
  assert.equal(hexToAssColour("red"), null);
});

test("字幕关键词高亮：忽略标点、能跨 \\N 折行，重叠区间合并", () => {
  // 台词里带逗号，关键词不带标点也能定位
  const layout = "机器人累计卖了817台，\\N表演、接待全是小生意";
  // 「卖了817台表演」跨过逗号和换行符
  const ranges = findHighlightRanges(layout, ["卖了817台表演"]);
  assert.equal(ranges.length, 1);
  // 区间收在下一个可见字之前，夹带的标点一起上色
  assert.equal(layout.slice(ranges[0]!.start, ranges[0]!.end), "卖了817台，\\N表演、");

  const out = applyAssHighlight(layout, ["卖了817台", "817台表演"], "#ff5a3c");
  assert.equal(out, "机器人累计{\\c&H3C5AFF&}卖了817台，\\N表演、{\\r}接待全是小生意");
  // 没命中时原样返回
  assert.equal(applyAssHighlight(layout, ["完全无关"], "#ff5a3c"), layout);
});

test("有关键词词时间时：念到之前保持白色，到点用 \\t 过渡到主色", () => {
  const layout = "今天买了苹果";
  // 去标点正文：今(0)天(1)买(2)了(3)苹(4)果(5)； cue 从 10s 开始，「苹」在 12s 被念到
  const out = applyAssHighlight(layout, ["苹果"], "#ff5a3c", {
    start: 10,
    marks: [
      { at: 0, time: 10.1 },
      { at: 4, time: 12 },
    ],
  });
  assert.equal(out, "今天买了{\\1c&HEAF1F4&\\t(2000,2140,\\1c&H3C5AFF&)}苹果{\\r}");
  // 句首就念到的词（相对时间 <= 80ms）直接上色，不额外延迟
  const atStart = applyAssHighlight("苹果很贵", ["苹果"], "#ff5a3c", {
    start: 10,
    marks: [{ at: 0, time: 10.05 }],
  });
  assert.equal(atStart, "{\\c&H3C5AFF&}苹果{\\r}很贵");
});

test("字幕动效 pop：按词时间逐词弹入并保留关键词时间高亮", () => {
  const options = {
    width: 1080,
    height: 1920,
    fontName: "Microsoft YaHei",
    subtitleSize: 60,
    titleSize: 84,
    subtitleMarginV: 220,
    titleMarginV: 160,
    marginL: 108,
    marginR: 108,
    subtitleOutline: 3,
    titleOutline: 3,
    subtitleShadow: 2,
    titleShadow: 2,
    shadowColour: "&H66000000&",
    maxChars: MAX96,
  };
  const ass = buildAss(
    [
      {
        text: "今天买了苹果",
        start: 10,
        end: 13,
        style: "Subtitle",
        marks: [
          { at: 0, time: 10.1 },
          { at: 4, time: 12 },
        ],
        highlight: ["苹果"],
      },
    ],
    options,
    "#ff5a3c",
    "pop",
  );
  const line = ass.split("\n").find((entry) => entry.startsWith("Dialogue:")) ?? "";
  assert.equal(
    line,
    "Dialogue: 0,0:00:10.00,0:00:13.00,Subtitle,,0,0,0,," +
      "{\\alpha&HFF&\\fscx88\\fscy88\\t(100,260,\\alpha&H00&\\fscx100\\fscy100)}今天买了{\\r}" +
      "{\\alpha&HFF&\\fscx88\\fscy88\\t(2000,2160,\\alpha&H00&\\fscx100\\fscy100)}" +
      "{\\1c&HEAF1F4&\\t(2000,2140,\\1c&H3C5AFF&)}苹果{\\r}",
  );
  // 没有词时间时整句一起弹入
  const noMarks = buildAss(
    [{ text: "就这一句", start: 2, end: 4, style: "Subtitle" }],
    { ...options, maxChars: 20 },
    undefined,
    "pop",
  );
  assert.ok(noMarks.includes("{\\alpha&HFF&\\fscx88\\fscy88\\t(0,160,\\alpha&H00&\\fscx100\\fscy100)}就这一句{\\r}"));
  // 默认 off 保持原样
  const staticAss = buildAss([{ text: "就这一句", start: 2, end: 4, style: "Subtitle" }], options);
  assert.ok(staticAss.includes(",Subtitle,,0,0,0,,就这一句"));
});

test("字幕动效 pop：高亮词不在词首时按原区间切色", () => {
  const out = applyAssPop(
    "机器人累计卖了817台",
    {
      start: 1,
      marks: [
        { at: 0, time: 1 },
        { at: 5, time: 1.5 },
      ],
    },
    ["817台"],
    "#ff5a3c",
  );
  assert.ok(out.includes("卖了{\\1c&HEAF1F4&\\t(500,640,\\1c&H3C5AFF&)}817台{\\r}"), out);
});

test("字幕动效 pop：高亮词之后的普通词恢复暖白（不是无效的 {&HEAF1F4&}）", () => {
  const out = applyAssPop(
    "机器人累计卖了817台，真贵",
    {
      start: 1,
      marks: [
        { at: 0, time: 1 },
        { at: 5, time: 1.5 },
        { at: 8, time: 2 },
      ],
    },
    ["817台"],
    "#ff5a3c",
  );
  assert.ok(out.includes("17台，{\\1c&HEAF1F4&}真贵"), out);
  assert.ok(!out.includes("{&HEAF1F4&}"), out);
});

test("字幕动效 focus：按词时间逐词虚焦聚焦，关键词到点高亮不变，pop off 都不受影响", () => {
  const options = {
    width: 1080,
    height: 1920,
    fontName: "Microsoft YaHei",
    subtitleSize: 60,
    titleSize: 84,
    subtitleMarginV: 220,
    titleMarginV: 160,
    marginL: 108,
    marginR: 108,
    subtitleOutline: 3,
    titleOutline: 3,
    subtitleShadow: 2,
    titleShadow: 2,
    shadowColour: "&H66000000&",
    maxChars: MAX96,
  };
  const ass = buildAss(
    [
      {
        text: "今天买了苹果",
        start: 10,
        end: 13,
        style: "Subtitle",
        marks: [
          { at: 0, time: 10.1 },
          { at: 4, time: 12 },
        ],
        highlight: ["苹果"],
      },
    ],
    options,
    "#ff5a3c",
    "focus",
  );
  const line = ass.split("\n").find((entry) => entry.startsWith("Dialogue:")) ?? "";
  assert.equal(
    line,
    "Dialogue: 0,0:00:10.00,0:00:13.00,Subtitle,,0,0,0,," +
      `{\\alpha&HFF&\\blur6\\fscx94\\fscy94${FOCUS_AT_100}}今天买了{\\r}` +
      `{\\alpha&HFF&\\blur6\\fscx94\\fscy94${FOCUS_AT_2000}}` +
      "{\\1c&HEAF1F4&\\t(2000,2140,\\1c&H3C5AFF&)}苹果{\\r}",
  );
  // 没有词时间：整句一起从虚焦到清晰
  const noMarks = buildAss(
    [{ text: "就这一句", start: 2, end: 4, style: "Subtitle" }],
    { ...options, maxChars: 20 },
    undefined,
    "focus",
  );
  assert.ok(noMarks.includes(`{\\alpha&HFF&\\blur6\\fscx94\\fscy94${FOCUS_AT_0}}就这一句{\\r}`));
  // focus 不改变 pop 的输出，也不改变默认 off 的静态输出
  const pop = buildAss(
    [{ text: "就这一句", start: 2, end: 4, style: "Subtitle" }],
    { ...options, maxChars: 20 },
    undefined,
    "pop",
  );
  assert.ok(pop.includes("{\\alpha&HFF&\\fscx88\\fscy88\\t(0,160,\\alpha&H00&\\fscx100\\fscy100)}就这一句{\\r}"));
  // 标题样式不参与动效
  const titleAss = buildAss([{ text: "片头标题", start: 2, end: 4, style: "Title" }], options, "#ff5a3c", "focus");
  assert.ok(titleAss.includes(",Title,,0,0,0,,片头标题"));
});

test("字幕动效 focus：折行后的词块与关键词切色（高亮不在词首时也按原区间）", () => {
  const out = applyAssFocus(
    "机器人累计卖了817台",
    {
      start: 1,
      marks: [
        { at: 0, time: 1 },
        { at: 5, time: 1.5 },
      ],
    },
    ["817台"],
    "#ff5a3c",
  );
  assert.ok(out.includes("卖了{\\1c&HEAF1F4&\\t(500,640,\\1c&H3C5AFF&)}817台{\\r}"), out);
  // 高亮词之后必须带 \1c 恢复暖白，否则整句会一路留在主色里
  const trailing = applyAssFocus(
    "机器人累计卖了817台真贵",
    {
      start: 1,
      end: 3,
      marks: [
        { at: 0, time: 1 },
        { at: 5, time: 1.5 },
        { at: 8, time: 2 },
      ],
    },
    ["817台"],
    "#ff5a3c",
  );
  assert.ok(trailing.includes("17台{\\1c&HEAF1F4&}真贵"), trailing);
  assert.ok(!trailing.includes("{&HEAF1F4&}"), trailing);
  // 折行符 \N 留在词块尾，块内每个词各自带一次入场标签
  const wrapped = applyAssFocus(
    "今天买了\\N苹果",
    {
      start: 10,
      marks: [
        { at: 0, time: 10.1 },
        { at: 2, time: 11 },
        { at: 4, time: 12 },
      ],
    },
    [],
    "#ff5a3c",
  );
  assert.equal(
    wrapped,
    `{\\alpha&HFF&\\blur6\\fscx94\\fscy94${FOCUS_AT_100}}今天{\\r}` +
      `{\\alpha&HFF&\\blur6\\fscx94\\fscy94${FOCUS_AT_1000}}买了\\N{\\r}` +
      `{\\alpha&HFF&\\blur6\\fscx94\\fscy94${FOCUS_AT_2000}}苹果{\\r}`,
  );
});

test("标点不吊在行首：两行刚好排满时把上一行末字带下来", () => {
  const text = "对，财报里汽车收入可以忽略不计，两百五十万基本全是机器人的。";
  const lines = wrapAssText(escapeAssText(text), 15).split("\\N");
  assert.equal(lines.length, 2);
  assert.equal(lines[0], "对，财报里汽车收入可以忽略不");
  assert.equal(lines[1], "计，两百五十万基本全是机器人的。");
  assert.equal(lines.join(""), text);
});

test("字幕关键词过滤：只留本句出现的词，几乎盖满整句时改回不高亮", () => {
  assert.deepEqual(fitCueHighlights("今年前三季度营收249.8万美元，去年才40.7万。", ["249.8万", "不存在"]), ["249.8万"]);
  // 三个出处拼起来覆盖整句 → 整条字幕会全变橙，不如不标
  assert.deepEqual(
    fitCueHighlights("FF成立十二年，烧了四十个亿，车只交付了二十台左右。", [
      "FF成立十二年",
      "烧了四十个亿",
      "车只交付了二十台左右",
      "平均一台两亿",
    ]),
    [],
  );
  // 约占半句仍保留
  assert.deepEqual(
    fitCueHighlights("对，财报里汽车收入可以忽略不计，两百五十万基本全是机器人的。", [
      "250万",
      "两百五十万基本全是机器人的",
    ]),
    ["两百五十万基本全是机器人的"],
  );
});

test("字幕动效 rise：整条文字从遮罩下方升入，关键词只换色不重置 \\move / \\clip，标题不做动效", () => {
  const box = { width: 1080, height: 1920, subtitleSize: 60, subtitleMarginV: 220 };
  // 单行、无关键词：\\move 从下方 drop 处升到 Alignment 2 的锚点，固定矩形遮罩只露出最终那一行
  const plainRise = applyAssRise("就这一句", { start: 1 }, [], "#ff5a3c", box);
  assert.match(plainRise, /^\{\\move\(540,\d+,540,1700,0,340\)\\clip\(0,\d+,1080,\d+\)\}就这一句$/);
  const head = /\\move\(540,(\d+),540,1700,0,340\)/.exec(plainRise)!;
  assert.ok(Number(head[1]) > 1700, "起点必须在终点下方");
  // 起点位移至少一整行墨迹，保证第 0 帧整块文字都在遮罩外
  assert.ok(Number(head[1]) - 1700 >= 60 * 0.875, `drop 太小：${head[1]}`);
  const clip = /\\clip\(0,(\d+),1080,(\d+)\)/.exec(plainRise)!;
  assert.ok(Number(clip[1]) < 1700 && Number(clip[2]) > 1700, "遮罩要包住最终文字");

  // 两行时位移与遮罩都随行数变深；折行符原样保留
  const twoLines = applyAssRise("今天买了\\N苹果", { start: 1 }, [], "#ff5a3c", box);
  const clip2 = /\\clip\(0,(\d+),1080,(\d+)\)/.exec(twoLines)!;
  assert.ok(Number(clip2[1]) < Number(clip[1]), "两行要露出更高的区域");

  // 关键词到点才变主色，且不允许出现会清掉 \\move 的 \\r
  const withHl = applyAssRise(
    "今天买了苹果",
    {
      start: 10,
      marks: [
        { at: 0, time: 10.1 },
        { at: 4, time: 12 },
      ],
    },
    ["苹果"],
    "#ff5a3c",
    box,
  );
  assert.ok(withHl.includes("{\\1c&HEAF1F4&\\t(2000,2140,\\1c&H3C5AFF&)}苹果{\\1c&HEAF1F4&}"), withHl);
  assert.ok(!withHl.includes("\\r"), "rise 里不能出现 \\r，否则会把 \\move 和 \\clip 一起重置");
  // 遮罩头部只出现一次
  assert.equal(withHl.split("\\move(").length - 1, 1);
  // 标题样式不走动效
  const options = {
    width: 1080,
    height: 1920,
    fontName: "Microsoft YaHei",
    subtitleSize: 60,
    titleSize: 84,
    subtitleMarginV: 220,
    titleMarginV: 160,
    marginL: 108,
    marginR: 108,
    subtitleOutline: 3,
    titleOutline: 3,
    subtitleShadow: 2,
    titleShadow: 2,
    shadowColour: "&H66000000&",
    maxChars: 20,
  };
  const titleAss = buildAss([{ text: "片头标题", start: 2, end: 4, style: "Title" }], options, "#ff5a3c", "rise");
  assert.ok(titleAss.includes(",Title,,0,0,0,,片头标题"));
  assert.equal(SUBTITLE_RISE_MS, 340);
});

test("字幕动效 karaoke：按词时间逐词扫描填色，首词前空档用占位，末词扫到句尾，无词时间整句扫一遍", () => {
  // 词：今天(10.2) 买了(10.8) 苹果(11.4)，cue 10~13，主色 #ff5a3c
  const out = applyAssKaraoke(
    "今天买了苹果",
    {
      start: 10,
      end: 13,
      marks: [
        { at: 0, time: 10.2 },
        { at: 2, time: 10.8 },
        { at: 4, time: 11.4 },
      ],
    },
    "#ff5a3c",
  );
  assert.equal(out, "{\\1c&H3C5AFF&\\2c&HEAF1F4&}{\\k20}{\\kf60}今天{\\kf60}买了{\\kf160}苹果");
  // 没有词时间：整句在 cue 时长内一次扫完
  assert.equal(
    applyAssKaraoke("就这一句", { start: 2, end: 4 }, "#ff5a3c"),
    "{\\1c&H3C5AFF&\\2c&HEAF1F4&}{\\kf200}就这一句",
  );
  // 非法主色退回默认橙色，不产出坏标签
  assert.ok(applyAssKaraoke("就这一句", { start: 2, end: 4 }, "bad").includes("\\1c&H3C5AFF&"));
  // buildAss 里 karaoke 只作用于副标题；标题保持静态
  const options = {
    width: 1080,
    height: 1920,
    fontName: "Microsoft YaHei",
    subtitleSize: 60,
    titleSize: 84,
    subtitleMarginV: 220,
    titleMarginV: 160,
    marginL: 108,
    marginR: 108,
    subtitleOutline: 3,
    titleOutline: 3,
    subtitleShadow: 2,
    titleShadow: 2,
    shadowColour: "&H66000000&",
    maxChars: 20,
  };
  const ass = buildAss(
    [{ text: "就这一句", start: 2, end: 4, style: "Subtitle", highlight: ["这"] }],
    options,
    "#ff5a3c",
    "karaoke",
  );
  const line = ass.split("\n").find((entry) => entry.startsWith("Dialogue:")) ?? "";
  assert.ok(line.endsWith("{\\1c&H3C5AFF&\\2c&HEAF1F4&}{\\kf200}就这一句"), line);
  assert.ok(!line.includes("\\t("), "karaoke 全程是主色，不该再叠加关键词的白色→主色过渡");
});

test("formatAssTime：先取整到厘秒再进位，59.999 不会写成 0:00:60.00", () => {
  assert.equal(formatAssTime(0), "0:00:00.00");
  assert.equal(formatAssTime(-3), "0:00:00.00");
  assert.equal(formatAssTime(59.994), "0:00:59.99");
  assert.equal(formatAssTime(59.995), "0:01:00.00");
  assert.equal(formatAssTime(59.999), "0:01:00.00");
  assert.equal(formatAssTime(3599.999), "1:00:00.00");
  assert.equal(formatAssTime(3600), "1:00:00.00");
  assert.equal(formatAssTime(3723.456), "1:02:03.46");
  // 每条 Dialogue 的时间戳都必须是 h:mm:ss.cc，不能出现 60 秒
  assert.ok(!/:\d0\.\d\d,/.test(formatAssTime(119.999)), formatAssTime(119.999));
  assert.equal(formatAssTime(119.999), "0:02:00.00");
});

test("过期的累计锚点（晚于 cue.end）：动效直接落定/直接主色，不产出看不见或迟到的 \\t", () => {
  // 锚点全部漂到 cue 10–12 之后：入场的每个词都必须是终态标签，不能等 20s 才开始
  const drifted = {
    start: 10,
    end: 12,
    marks: [
      { at: 0, time: 20 },
      { at: 2, time: 21 },
    ],
  };
  const pop = applyAssPop("今天买了", drifted, [], "#ff5a3c");
  assert.ok(!pop.includes("\\t("), pop);
  assert.equal(pop, "{\\alpha&H00&\\fscx100\\fscy100}今天{\\r}{\\alpha&H00&\\fscx100\\fscy100}买了{\\r}");
  const focus = applyAssFocus("今天买了", drifted, [], "#ff5a3c");
  assert.ok(!focus.includes("\\t("), focus);
  assert.equal(
    focus,
    "{\\alpha&H00&\\blur0\\fscx100\\fscy100}今天{\\r}{\\alpha&H00&\\blur0\\fscx100\\fscy100}买了{\\r}",
  );
  const hl = applyAssHighlight("今天买了苹果", ["苹果"], "#ff5a3c", {
    start: 10,
    end: 12,
    marks: [{ at: 0, time: 20 }],
  });
  assert.equal(hl, "今天买了{\\c&H3C5AFF&}苹果{\\r}");
  // 正常锚点（cue 内）仍保留原来的动效
  const ok = applyAssPop("今天买了", { start: 10, end: 12, marks: [{ at: 0, time: 10.2 }] }, [], "#ff5a3c");
  assert.ok(ok.includes("\\t(200,360,"), ok);
});

test("karaoke 两行无词时间：每个物理行各自一个 \\kf，\\N 不占扫描时长；有词时间时空档不拉长下一词", () => {
  // 第一行 5 个正文字、第二行 4 个正文字，总时长 2s = 200cs → 111 + 89cs；\N 在标签外
  assert.equal(
    applyAssKaraoke("同样的预算\\N能出好片", { start: 5, end: 7 }, "#ff5a3c"),
    "{\\1c&H3C5AFF&\\2c&HEAF1F4&}{\\kf111}同样的预算\\N{\\kf89}能出好片",
  );
  // 标点不占权重：两行各 6 / 4 个正文字（第二行行首逗号与句末标点不计）→ 120 + 80cs
  assert.equal(
    applyAssKaraoke("今天买了苹果\\N，真的很贵", { start: 5, end: 7 }, "#ff5a3c"),
    "{\\1c&H3C5AFF&\\2c&HEAF1F4&}{\\kf120}今天买了苹果\\N{\\kf80}，真的很贵",
  );
  // \N 绝不能出现在 {\kf..} 标签内部（否则换行会占扫描时长/吞掉下一行开头）
  for (const sample of [
    applyAssKaraoke("同样的预算\\N能出好片", { start: 5, end: 7 }, "#ff5a3c"),
    applyAssKaraoke("今天买了苹果\\N，真的很贵", { start: 5, end: 7 }, "#ff5a3c"),
  ]) {
    // \N 必须在标签外：拆出每个 {...} 块，任何一个块里都不允许含 \N
    for (const block of sample.match(/\{[^}]*\}/g) ?? []) assert.ok(!block.includes("\\N"), sample);
    assert.ok(sample.includes("\\N{\\kf"), sample);
  }
  // 有词时间：首词在 +0.5s，前面空档用 \k50 占位，不把空档算进首词自己的扫描
  const out = applyAssKaraoke(
    "今天买了",
    {
      start: 10,
      end: 12,
      marks: [
        { at: 0, time: 10.5 },
        { at: 2, time: 11 },
      ],
    },
    "#ff5a3c",
  );
  assert.equal(out, "{\\1c&H3C5AFF&\\2c&HEAF1F4&}{\\k50}{\\kf50}今天{\\kf100}买了");
  // 首词锚点晚于 cue.end（过期）：直接主色，不带扫描标签
  const drifted = applyAssKaraoke(
    "今天买了",
    {
      start: 10,
      end: 12,
      marks: [
        { at: 0, time: 20 },
        { at: 2, time: 21 },
      ],
    },
    "#ff5a3c",
  );
  assert.equal(drifted, "{\\1c&H3C5AFF&\\2c&HEAF1F4&}{\\kf0}今天{\\kf0}买了");
});

test("stamp 只盖关键词本字：命中区间里的逗号/空白/折行保持静态白字，描边仍可见", () => {
  const cue = {
    start: 10,
    end: 13,
    marks: [
      { at: 0, time: 10.1 },
      { at: 2, time: 10.6 },
      { at: 4, time: 11.4 },
    ],
  };
  const fromScale = Math.round(SUBTITLE_STAMP_FROM_SCALE * 100);
  const out = applyAssStamp("苹果，香蕉", cue, ["苹果，香蕉"], "#ff5a3c");
  // 逗号不在任何动效标签内：苹果（10.1s 起，rel 100）先盖，逗号静态，香蕉（10.6s 起，rel 600）再盖
  assert.equal(
    out,
    `{\\1c&H3C5AFF&\\1a&HFF&\\fscx${fromScale}\\fscy${fromScale}\\t(100,${100 + SUBTITLE_STAMP_MS},\\1a&H00&\\fscx100\\fscy100)}苹果` +
      `{\\1c&HEAF1F4&\\1a&H00&\\fscx100\\fscy100}，` +
      `{\\1c&H3C5AFF&\\1a&HFF&\\fscx${fromScale}\\fscy${fromScale}\\t(600,${600 + SUBTITLE_STAMP_MS},\\1a&H00&\\fscx100\\fscy100)}香蕉` +
      "{\\1c&HEAF1F4&\\1a&H00&\\fscx100\\fscy100}",
  );
  assert.ok(
    out.includes("}苹果{\\1c&HEAF1F4&\\1a&H00&\\fscx100\\fscy100}，{\\1c&H3C5AFF&"),
    "逗号必须在两枚章的标签之外",
  );
  // 不用整字透明的 \alpha，只用 \1a 藏填充 → 描边与阴影不会被一起藏掉
  assert.ok(!out.includes("\\alpha"), out);
  // 跨 \N 的关键词：\N 原样静态保留，各行关键词本字分别盖章；\N 不在任何动效块内
  const wrapped = applyAssStamp("今天买了苹果\\N香蕉真贵", cue, ["苹果香蕉"], "#ff5a3c");
  assert.ok(wrapped.includes("苹果{\\1c&HEAF1F4&\\1a&H00&\\fscx100\\fscy100}\\N{\\1c&H3C5AFF&\\1a&HFF&"), wrapped);
  // 单字关键词不算命中（沿用既有 findHighlightRanges 规则：至少两个正文字），整句保持静态
  assert.equal(applyAssStamp("今天买了很多", cue, ["多"], "#ff5a3c"), "今天买了很多");
});

test("字幕动效 stamp：关键词念到时从放大 + 透明压回原尺寸显形为主色，普通文字静态，无关键词时整句不动", () => {
  const cue = {
    start: 10,
    marks: [
      { at: 0, time: 10.1 },
      { at: 4, time: 11.5 },
    ],
  };
  const out = applyAssStamp("今天买了苹果", cue, ["苹果"], "#ff5a3c");
  const fromScale = Math.round(SUBTITLE_STAMP_FROM_SCALE * 100);
  assert.equal(
    out,
    // 只藏主色填充（\1a），描边/阴影始终可见；只复位 1a / fscx / fscy，不写多余的 & 分隔符
    `今天买了{\\1c&H3C5AFF&\\1a&HFF&\\fscx${fromScale}\\fscy${fromScale}\\t(1500,${1500 + SUBTITLE_STAMP_MS},\\1a&H00&\\fscx100\\fscy100)}苹果{\\1c&HEAF1F4&\\1a&H00&\\fscx100\\fscy100}`,
  );
  assert.ok(fromScale > 100 && SUBTITLE_STAMP_MS === 180);
  // 无词时间：关键词直接以主色出现，不带放大 / 透明标签
  assert.equal(
    applyAssStamp("今天买了苹果", { start: 10 }, ["苹果"], "#ff5a3c"),
    "今天买了{\\1c&H3C5AFF&}苹果{\\1c&HEAF1F4&}",
  );
  // 关键词在句首（念到时刻 <= 40ms）：直接主色
  assert.equal(
    applyAssStamp(
      "苹果很贵",
      {
        start: 10,
        marks: [
          { at: 0, time: 10.0 },
          { at: 2, time: 11.0 },
        ],
      },
      ["苹果"],
      "#ff5a3c",
    ),
    "{\\1c&H3C5AFF&}苹果{\\1c&HEAF1F4&}很贵",
  );
  // 没有关键词：整句静态白，不产生任何标签
  assert.equal(applyAssStamp("今天买了苹果", cue, [], "#ff5a3c"), "今天买了苹果");
  // 不在句中的关键词不命中
  assert.equal(applyAssStamp("今天买了香蕉", cue, ["苹果"], "#ff5a3c"), "今天买了香蕉");
});

test("字幕暖白：Style 与内联颜色都是 #f4f1ea（&HEAF1F4&），不再出现纯白；高亮从暖白过渡到主色", () => {
  const options = {
    width: 1080,
    height: 1920,
    fontName: "Microsoft YaHei",
    subtitleSize: 60,
    titleSize: 84,
    subtitleMarginV: 220,
    titleMarginV: 160,
    marginL: 108,
    marginR: 108,
    subtitleOutline: 3,
    titleOutline: 3,
    subtitleShadow: 2,
    titleShadow: 2,
    shadowColour: "&H66000000&",
    maxChars: 20,
  };
  assert.equal(hexToAssColour("#f4f1ea"), "&HEAF1F4&");
  assert.equal(SUBTITLE_TEXT_COLOUR, "#f4f1ea");
  assert.equal(hexToAssColour(SUBTITLE_TEXT_COLOUR), "&HEAF1F4&");
  const ass = buildAss(
    [
      { text: "今天买了苹果", start: 1, end: 3, style: "Subtitle", highlight: ["苹果"], marks: [{ at: 0, time: 2 }] },
      { text: "片头", start: 0, end: 1, style: "Title" },
    ],
    options,
    "#ff5a3c",
    "off",
  );
  // Style 行：Primary / Secondary 暖白（AABBGGRR &H00EAF1F4），Outline 仍黑，主样式 Shadow=0
  const styleLine = ass.split("\n").find((entry) => entry.startsWith("Style: Subtitle,")) ?? "";
  assert.ok(
    styleLine.startsWith("Style: Subtitle,Microsoft YaHei,60,&H00EAF1F4,&H00EAF1F4,&H00000000,&H66000000&,"),
    styleLine,
  );
  assert.ok(styleLine.includes(",0,1,3,0,2,108,108,220,1"), styleLine);
  const titleLine = ass.split("\n").find((entry) => entry.startsWith("Style: Title,")) ?? "";
  assert.ok(titleLine.includes("&H00EAF1F4,&H00EAF1F4,&H00000000,&H66000000&,"), titleLine);
  // 高亮开标签从暖白出发，过渡到主色；尾标签复位为暖白
  assert.ok(ass.includes("{\\1c&HEAF1F4&\\t(1000,1140,\\1c&H3C5AFF&)}苹果{\\r}"), ass);
  // karaoke 未扫过的填充也应是暖白
  assert.ok(applyAssKaraoke("就这一句", { start: 2, end: 4 }, "#ff5a3c").startsWith("{\\1c&H3C5AFF&\\2c&HEAF1F4&}"));
  // 整个文件不再含纯白 FFFFFF/FFFFFF
  assert.ok(!/FFFFFF|&H00FFFFFF/.test(ass.replace(/Style: .*Shadow.*/g, "")), "字幕输出里不应再出现纯白");
});

test("分层柔影：ASS 在主事件之后追加低层级、只画阴影的 Dialogue，参数由 shadow 值与层权重推出", () => {
  const options = {
    width: 1080,
    height: 1920,
    fontName: "Microsoft YaHei",
    subtitleSize: 60,
    titleSize: 84,
    subtitleMarginV: 220,
    titleMarginV: 160,
    marginL: 108,
    marginR: 108,
    subtitleOutline: 3,
    titleOutline: 3,
    subtitleShadow: 2,
    titleShadow: 2.4,
    shadowColour: "&H80000000",
    maxChars: 20,
  };
  const ass = buildAss(
    [
      { text: "今天买了苹果", start: 1, end: 3, style: "Subtitle" },
      { text: "今天买了苹果", start: 1, end: 3, style: "Title" },
    ],
    options,
  );
  const lines = ass.split("\n");
  const dialogues = lines.filter((entry) => entry.startsWith("Dialogue:"));
  const shadowEvents = dialogues.filter((entry) => entry.startsWith("Dialogue: -"));
  // 2 条 cue：每条 1 主事件 + 3 层阴影事件
  assert.equal(shadowEvents.length, 2 * SUBTITLE_SHADOW_LAYERS.length);
  // 主事件永远在前，且 Shadow 样式字段为 0（由事件层叠出柔影）
  assert.ok(dialogues[0]!.startsWith("Dialogue: 0,"), dialogues[0] ?? "");
  const subStyle = lines.find((entry) => entry.startsWith("Style: SubtitleShadow,")) ?? "";
  assert.ok(
    subStyle.startsWith("Style: SubtitleShadow,Microsoft YaHei,60,&HFF000000,&HFF000000,&HFF000000,&H80000000,"),
    subStyle,
  );
  assert.ok(subStyle.includes(",0,1,3,2,2,108,108,220,1"), subStyle);
  // 三层：-1 最贴近文字（最小 blur/shad/最强不透明），层越往后越虚越淡
  const layer1 = buildAssShadowText("今天买了苹果", Math.round(255 * (1 - (1 - 0x80 / 255) * 0.3)), 2 * 0.55, 2 * 0.45);
  assert.equal(layer1, "{\\blur0.9\\shad1.1\\4c&H000000&\\4a&HD9&}今天买了苹果");
  const layer3 = buildAssShadowText("今天买了苹果", Math.round(255 * (1 - (1 - 0x80 / 255) * 0.12)), 2 * 1.6, 2 * 3.4);
  assert.equal(layer3, "{\\blur6.8\\shad3.2\\4c&H000000&\\4a&HF0&}今天买了苹果");
  const subShadows = shadowEvents.filter((entry) => entry.includes(",SubtitleShadow,"));
  assert.ok(subShadows[0]!.startsWith("Dialogue: -1,0:00:01.00,0:00:03.00,SubtitleShadow,,0,0,0,,{\\blur0.9\\shad1.1"));
  assert.ok(subShadows[0]!.includes("\\4a&HD9&}今天买了苹果"));
  assert.ok(subShadows[1]!.includes("{\\blur3\\shad2.1\\4c&H000000&\\4a&HE3&}"));
  assert.ok(subShadows[2]!.startsWith("Dialogue: -3,0:00:01.00,0:00:03.00,SubtitleShadow,,0,0,0,,{\\blur6.8\\shad3.2"));
  // 标题阴影用 TitleShadow，并按 titleShadow 值缩放
  const titleShadows = shadowEvents.filter((entry) => entry.includes(",TitleShadow,"));
  assert.equal(titleShadows.length, 3);
  assert.ok(
    titleShadows[0]!.startsWith("Dialogue: -1,") &&
      titleShadows[0]!.endsWith("{\\blur1.08\\shad1.32\\4c&H000000&\\4a&HD9&}今天买了苹果"),
  );
  // shadow 为 0 时不产生阴影事件
  const noShadow = buildAss([{ text: "今天买了苹果", start: 1, end: 3, style: "Subtitle" }], {
    ...options,
    subtitleShadow: 0,
  });
  assert.equal(noShadow.split("\n").filter((entry) => entry.startsWith("Dialogue:")).length, 1);
  // 带尾 & 的 shadowColour 同样能解析基础透明度（&H66000000& ≈ 0.6）
  const trail = buildAss([{ text: "今天买了苹果", start: 1, end: 3, style: "Subtitle" }], {
    ...options,
    shadowColour: "&H66000000&",
  });
  const firstTrail = trail.split("\n").find((entry) => entry.startsWith("Dialogue: -1,")) ?? "";
  const expectedAlpha = Math.round(255 * (1 - (1 - 0x66 / 255) * 0.3))
    .toString(16)
    .toUpperCase()
    .padStart(2, "0");
  assert.ok(firstTrail.includes(`\\4a&H${expectedAlpha}&}`), firstTrail);
});

test("阴影副本：透明度映射成 \\4a、去掉 \\r/\\blur/\\1a/\\2c、保留 \\move/\\clip/\\fscx 与 \\t 的显隐节奏", () => {
  // pop：对话进/出是 \\alpha，映射为 \\4a；\\r 被去掉，避免重置 \\shad/\\4a/\\blur
  const popText = applyAssPop(
    "今天买了苹果",
    {
      start: 10,
      end: 13,
      marks: [
        { at: 0, time: 10.1 },
        { at: 4, time: 12 },
      ],
    },
    [],
    "#ff5a3c",
  );
  const popShadow = buildAssShadowText(popText, 0xa4, 1.1, 0.9);
  assert.ok(!popShadow.includes("\\alpha"), popShadow);
  assert.ok(!popShadow.includes("\\r"), popShadow);
  assert.ok(!popShadow.includes("\\1a"), popShadow);
  // 入场 alpha FF（隐藏）→ 4a FF；\\t 里的 alpha 00（显现）→ 本层 alpha A4
  assert.ok(
    popShadow.startsWith(
      "{\\blur0.9\\shad1.1\\4c&H000000&\\4a&HA4&}{\\4a&HFF&\\fscx88\\fscy88\\t(100,260,\\4a&HA4&\\fscx100\\fscy100)}",
    ),
    popShadow,
  );
  // focus：\\blur6 与 \\t(...\\blur2.53) 都被去掉；\\t(...\\alpha) 映射到 4a；缩放保留
  const focusText = applyAssFocus(
    "今天买了苹果",
    { start: 10, end: 13, marks: [{ at: 0, time: 10.1 }] },
    [],
    "#ff5a3c",
  );
  const focusShadow = buildAssShadowText(focusText, 0xa4, 1.1, 0.9);
  assert.ok(!focusShadow.includes("\\blur6"), focusShadow);
  assert.ok(!focusShadow.includes("\\blur2.53"), focusShadow);
  assert.ok(focusShadow.includes("\\blur0.9\\shad1.1"), focusShadow);
  assert.ok(focusShadow.includes("\\t(100,198,\\4a&HA4&)"), focusShadow);
  assert.ok(focusShadow.includes("\\fscx94\\fscy94"), "缩放要保留");
  // rise：保留 \\move 与 \\clip，阴影跟着文字一起上升；\\1c 只改 RGB，填充透明不受影响
  const riseText = applyAssRise(
    "今天买了苹果",
    {
      start: 10,
      end: 13,
      marks: [
        { at: 0, time: 10.1 },
        { at: 4, time: 12 },
      ],
    },
    ["苹果"],
    "#ff5a3c",
    { width: 1080, height: 1920, subtitleSize: 60, subtitleMarginV: 220, subtitleOutline: 3, subtitleShadow: 2 },
  );
  const riseShadow = buildAssShadowText(riseText, 0xa4, 1.1, 0.9);
  assert.equal((riseShadow.match(/\\move\(/g) ?? []).length, 1, riseShadow);
  assert.equal((riseShadow.match(/\\clip\(/g) ?? []).length, 1, riseShadow);
  assert.ok(!riseShadow.includes("\\r"), riseShadow);
  // stamp：\\1a&HFF&（藏填充）去掉、\\t(...\\1a&H00&) 去掉；阴影层只由前缀 4a 决定显隐，缩放保留
  const stampText = applyAssStamp(
    "今天买了苹果",
    {
      start: 10,
      end: 13,
      marks: [
        { at: 0, time: 10.1 },
        { at: 4, time: 11.5 },
      ],
    },
    ["苹果"],
    "#ff5a3c",
  );
  const stampShadow = buildAssShadowText(stampText, 0xa4, 1.1, 0.9);
  assert.ok(!stampShadow.includes("\\1a"), stampShadow);
  assert.ok(!stampShadow.includes("\\2c"), stampShadow);
  assert.ok(stampShadow.startsWith("{\\blur0.9\\shad1.1\\4c&H000000&\\4a&HA4&}今天买了"), stampShadow);
  assert.ok(
    stampShadow.includes("{\\1c&H3C5AFF&\\fscx148\\fscy148\\t(1500,1680,\\fscx100\\fscy100)}苹果"),
    stampShadow,
  );
  // karaoke：\\2c（暖白 Secondary）被去掉，\\kf 扫描保留
  const karaokeText = applyAssKaraoke(
    "今天买了苹果",
    {
      start: 10,
      end: 12,
      marks: [
        { at: 0, time: 10.3 },
        { at: 2, time: 11 },
      ],
    },
    "#ff5a3c",
  );
  const karaokeShadow = buildAssShadowText(karaokeText, 0xa4, 1.1, 0.9);
  assert.ok(!karaokeShadow.includes("\\2c"), karaokeShadow);
  assert.equal((karaokeShadow.match(/\\kf/g) ?? []).length, 2, karaokeShadow);
});

test("每页最多一个强调词：命中多个时取最先出现的；同起点取更长；覆盖率过高仍整句不标", () => {
  assert.deepEqual(fitCueHighlights("公司今年营收增长，对比去年明显好转", ["去年明显好转", "营收增长"]), ["营收增长"]);
  assert.deepEqual(fitCueHighlights("公司今年营收增长，对比去年明显好转", ["营收", "营收增长"]), ["营收增长"]);
  // 只有一个命中时原样保留
  assert.deepEqual(fitCueHighlights("今年前三季度营收249.8万美元。", ["249.8万", "不存在"]), ["249.8万"]);
  // 输出永远不超过一个
  for (const patterns of [
    ["营收", "对比"],
    ["营收增长", "明显好转", "去年"],
    ["不存在", "营收增长"],
  ]) {
    assert.ok(fitCueHighlights("公司今年营收增长，对比去年明显好转", patterns).length <= 1, patterns.join("|"));
  }
});

test("双端暖白与柔影参数一致：remotion/src/subtitle-motion.ts 与 server 副本同值", async () => {
  const client = await import(new URL("../../../remotion/src/subtitle-motion.ts", import.meta.url).href);
  assert.equal(client.SUBTITLE_TEXT_COLOUR, SUBTITLE_TEXT_COLOUR);
  assert.deepEqual([...client.SUBTITLE_SHADOW_LAYERS], [...SUBTITLE_SHADOW_LAYERS]);
});

test("字幕动效档位：calm 更慢更轻，lively 更快更大幅度；standard 与缺省输出逐字符一致", () => {
  const options = {
    width: 1080,
    height: 1920,
    fontName: "Microsoft YaHei",
    subtitleSize: 60,
    titleSize: 84,
    subtitleMarginV: 220,
    titleMarginV: 160,
    marginL: 108,
    marginR: 108,
    subtitleOutline: 3,
    titleOutline: 3,
    subtitleShadow: 2,
    titleShadow: 2,
    shadowColour: "&H66000000&",
    maxChars: 12,
  };
  const cue = {
    text: "就这一句",
    start: 2,
    end: 4,
    style: "Subtitle" as const,
    marks: [
      { at: 0, time: 2 },
      { at: 2, time: 2.3 },
    ],
  };
  const plainPop = buildAss([cue], options, undefined, "pop");
  assert.equal(buildAss([cue], options, undefined, "pop", "standard"), plainPop);
  const calmPop = applyAssPop("就这一句", cue, [], undefined, "calm");
  const livelyPop = applyAssPop("就这一句", cue, [], undefined, "lively");
  // calm 起始缩放更接近 1（92）、时长 200ms；lively 更小（84）、时长 128ms
  assert.ok(calmPop.includes("\\fscx92\\fscy92\\t(0,200,"), calmPop);
  assert.ok(livelyPop.includes("\\fscx84\\fscy84\\t(0,128,"), livelyPop);
  assert.ok(plainPop.includes("\\fscx88\\fscy88\\t(0,160,"), plainPop);

  // focus：calm 模糊更小、时长更长；lively 模糊更大、时长更短；standard 逐字不变
  const plainFocus = assFocusEntry(300);
  assert.equal(assFocusEntry(300, "standard"), plainFocus);
  assert.ok(plainFocus.includes("\\blur6\\fscx94\\fscy94"), plainFocus);
  const calmFocus = assFocusEntry(300, "calm");
  assert.ok(calmFocus.includes("\\blur3.9\\fscx96.1\\fscy96.1"), calmFocus);
  assert.ok(calmFocus.includes("\\t(300,422,\\alpha&H00&)"), calmFocus);
  assert.ok(calmFocus.includes("\\t(563,650,\\blur0\\fscx100\\fscy100)"), calmFocus);
  const livelyFocus = assFocusEntry(300, "lively");
  assert.ok(livelyFocus.includes("\\blur7.8\\fscx92.2\\fscy92.2"), livelyFocus);
  assert.ok(livelyFocus.includes("\\t(300,378,\\alpha&H00&)"), livelyFocus);
  assert.ok(livelyFocus.includes("\\t(468,524,\\blur0\\fscx100\\fscy100)"), livelyFocus);
  assert.equal(applyAssFocus("就这一句", cue, [], undefined, "standard"), applyAssFocus("就这一句", cue, []));

  // rise：只缩时长，不缩位移（首帧仍在遮罩外）；move 末帧时间 340 / 425 / 272
  const rise = (style?: string) => applyAssRise("就这一句", cue, [], undefined, options, style);
  assert.equal(rise(), rise("standard"));
  assert.ok(rise("calm").includes(",0,425)\\clip("), rise("calm"));
  assert.ok(rise("lively").includes(",0,272)\\clip("), rise("lively"));
  const startY = /\\move\(540,(\d+),540,/.exec(rise("standard"))![1];
  assert.ok(rise("calm").includes(`\\move(540,${startY},540,`), "位移量不能被档位改掉");

  // stamp：起始放大与时长随档位；standard 不变
  const keyword = {
    text: "机器人卖了817台",
    start: 1,
    end: 3,
    style: "Subtitle" as const,
    marks: [
      { at: 0, time: 1 },
      { at: 5, time: 1.5 },
    ],
  };
  const stamp = (style?: string) => applyAssStamp("机器人卖了817台", keyword, ["817台"], "#ff5a3c", style);
  assert.equal(stamp(), stamp("standard"));
  assert.ok(stamp("calm").includes("\\fscx131\\fscy131\\t(500,725,"), stamp("calm"));
  assert.ok(stamp("lively").includes("\\fscx162\\fscy162\\t(500,644,"), stamp("lively"));

  // 与语音对齐的动效不随档位变化：karaoke 扫描 \kf 与关键词变色 \t 完全一致
  const karaokeCue = {
    text: "今天买了苹果",
    start: 1,
    end: 3,
    style: "Subtitle" as const,
    marks: [
      { at: 0, time: 1 },
      { at: 2, time: 1.4 },
    ],
  };
  const plainKaraoke = buildAss([karaokeCue], options, "#ff5a3c", "karaoke");
  assert.equal(buildAss([karaokeCue], options, "#ff5a3c", "karaoke", "standard"), plainKaraoke);
  assert.equal(buildAss([karaokeCue], options, "#ff5a3c", "karaoke", "calm"), plainKaraoke);
  assert.equal(
    buildAss([karaokeCue], options, "#ff5a3c", "karaoke", "lively"),
    plainKaraoke,
    "卡拉 OK 扫描与旁白对齐，不应随档位变化",
  );
  const hl = buildAss(
    [{ text: "机器人卖了817台", start: 1, end: 3, style: "Subtitle", highlight: ["817台"], marks: keyword.marks }],
    options,
    "#ff5a3c",
    "off",
  );
  assert.equal(
    hl,
    buildAss(
      [{ text: "机器人卖了817台", start: 1, end: 3, style: "Subtitle", highlight: ["817台"], marks: keyword.marks }],
      options,
      "#ff5a3c",
      "off",
      "lively",
    ),
  );
});
