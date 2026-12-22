import assert from "node:assert/strict";
import test from "node:test";
import {
  applyAssHighlight,
  applyAssPop,
  buildAss,
  buildCueMarks,
  charsPerLine,
  escapeAssText,
  findHighlightRanges,
  fitCueHighlights,
  hexToAssColour,
  MAX_SUBTITLE_LINES,
  markPlainText,
  splitLongCue,
  wrapAssText,
  wrapLines,
} from "./subtitle.js";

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
  assert.equal(out, "今天买了{\\1c&HFFFFFF&\\t(2000,2140,\\1c&H3C5AFF&)}苹果{\\r}");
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
      "{\\1c&HFFFFFF&\\t(2000,2140,\\1c&H3C5AFF&)}苹果{\\r}",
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
  assert.ok(out.includes("卖了{\\1c&HFFFFFF&\\t(500,640,\\1c&H3C5AFF&)}817台{\\r}"), out);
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
