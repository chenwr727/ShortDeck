import assert from "node:assert/strict";
import test from "node:test";

/** remotion/src/typography-kit.ts 是纯函数模块（不依赖 react / remotion），可直接在服务端单测 */
const kit = await import(new URL("../../../remotion/src/typography-kit.ts", import.meta.url).href);
const splitTitleTokens = kit.splitTitleTokens as (text: string) => { text: string; word: boolean }[];
const titleSchedule = kit.titleSchedule as (
  wordCount: number,
  fps: number,
  options: { startFrame?: number; durationInFrames: number },
) => { delay: number; duration: number }[];
const titleEntryEnd = kit.titleEntryEnd as (schedule: { delay: number; duration: number }[]) => number;
const blurFocusStyle = kit.blurFocusStyle as (
  frame: number,
  schedule: { delay: number; duration: number },
  rise: number,
  blur: number,
) => { display: string; opacity: number; filter?: string; transform?: string; willChange?: string };
const sketchProgress = kit.sketchProgress as (frame: number, startFrame: number, durationFrames: number) => number;
const buildTitleLines = kit.buildTitleLines as (
  lines: string[],
  accent?: string,
) => { text: string; slot: number; accent: boolean }[][];
const TITLE_ENTRY_WINDOW_RATIO = kit.TITLE_ENTRY_WINDOW_RATIO as number;

const SAMPLES = [
  "真正的危机不是失业",
  "AI 时代，普通人如何破局？",
  "不是失业，是能力停止增值。",
  "先做出小结果，再迭代",
  "2025：营收增长 37%！",
  "「破局」的第一件事",
  "Hello, world! 你好 world",
  "换掉重复劳动 / 放大判断 / 持续复盘",
];

test("切词不丢字：任意文案拼回去与原文逐字一致", () => {
  for (const text of SAMPLES) {
    const tokens = splitTitleTokens(text);
    assert.equal(tokens.map((token) => token.text).join(""), text, `拼回原文不一致：${text}`);
    assert.ok(tokens.length > 0, `至少一个词元：${text}`);
    // 除句首整体外，每个词元都以实词开头
    for (const token of tokens.slice(1)) assert.ok(token.word, `后续词元必须是实词开头：${JSON.stringify(tokens)}`);
  }
  assert.deepEqual(splitTitleTokens(""), []);
});

test("切词把标点 / 空白粘在相邻词上，不单独起动画", () => {
  const tokens = splitTitleTokens("不是失业，是能力停止增值。");
  assert.equal(tokens.map((token) => token.text).join(""), "不是失业，是能力停止增值。");
  // 逗号、句号不单独成元
  assert.ok(!tokens.some((token) => token.text === "，" || token.text === "。"));
  // 「不是」作为整体入场，不会拆成「不」「是」两截
  assert.ok(
    tokens.some((token) => token.text.startsWith("不是")),
    JSON.stringify(tokens),
  );
  const mixed = splitTitleTokens("AI 时代");
  assert.ok(
    mixed.some((token) => token.text.includes("AI") && token.word),
    JSON.stringify(mixed),
  );
});

test("错峰时间表：全部词最迟在场景入场窗口内收完，给清晰停留留足时间", () => {
  for (const fps of [24, 30, 60]) {
    for (const frames of [24, 48, 96, 168]) {
      for (const words of [1, 2, 5, 12, 24]) {
        const schedule = titleSchedule(words, fps, { startFrame: Math.round(fps * 0.08), durationInFrames: frames });
        assert.equal(schedule.length, words);
        const last = titleEntryEnd(schedule);
        const window = Math.floor(frames * TITLE_ENTRY_WINDOW_RATIO);
        assert.ok(
          last <= window + 1,
          `fps=${fps} frames=${frames} words=${words}: 入场结束 ${last} 超过窗口 ${window}`,
        );
        for (const slot of schedule) {
          assert.ok(slot.duration >= 1);
          assert.ok(slot.delay >= 0);
        }
        // 时间单调不减
        for (let i = 1; i < schedule.length; i++) assert.ok(schedule[i]!.delay >= schedule[i - 1]!.delay);
      }
    }
  }
  assert.deepEqual(titleSchedule(0, 24, { durationInFrames: 96 }), []);
});

test("错峰时间表：词多 / 场景短时压缩单字时长但不低于下限", () => {
  const lenient = titleSchedule(4, 24, { startFrame: 2, durationInFrames: 168 });
  // 正常场景：单字约 0.6s（24fps ≈ 14 帧），词间有正错峰
  assert.equal(lenient[0]!.duration, 14);
  assert.equal(lenient[0]!.delay, 2);
  assert.ok(lenient[1]!.delay > lenient[0]!.delay);

  const tight = titleSchedule(24, 24, { startFrame: 2, durationInFrames: 48 });
  assert.ok(
    tight.every((slot) => slot.duration >= 6),
    "再挤也要留够 6 帧清晰落定",
  );
  assert.ok(tight.every((slot) => slot.duration <= 14));
  // 极端情况不能把窗口撑破
  assert.ok(titleEntryEnd(tight) <= Math.floor(48 * TITLE_ENTRY_WINDOW_RATIO) + 1);
});

test("单词实时样式：0 → 1 单调，先显形再清模糊，落定后撤掉 filter / transform", () => {
  const slot = { delay: 10, duration: 14 };
  const rise = 22;
  const blur = 10;
  const before = blurFocusStyle(5, slot, rise, blur);
  assert.equal(before.opacity, 0);
  assert.equal(before.transform, `translateY(${(-rise).toFixed(2)}px) scale(0.9850)`);
  assert.equal(before.filter, `blur(${blur.toFixed(2)}px)`);

  let prevOpacity = -1;
  let prevRadius = Infinity;
  for (let frame = 10; frame <= 24; frame++) {
    const style = blurFocusStyle(frame, slot, rise, blur);
    assert.ok(style.opacity >= prevOpacity, "opacity 单调不减");
    prevOpacity = style.opacity;
    const radius = style.filter ? Number(/blur\(([\d.]+)px\)/.exec(style.filter)?.[1] ?? NaN) : 0;
    assert.ok(radius <= prevRadius, "模糊半径单调减小");
    prevRadius = radius;
  }
  // 进度 0.34 之前已经完全不透明
  const early = blurFocusStyle(10 + 4.76, slot, rise, blur);
  assert.equal(early.opacity, 1);

  const settled = blurFocusStyle(100, slot, rise, blur);
  assert.equal(settled.opacity, 1);
  assert.equal(settled.filter, undefined);
  assert.equal(settled.transform, undefined);
  assert.equal(settled.willChange, undefined);
  assert.equal(settled.display, "inline-block");
});

test("强调线落笔：开始前不出现，结束后完全画出", () => {
  assert.equal(sketchProgress(0, 12, 10), 0);
  assert.equal(sketchProgress(11, 12, 10), 0);
  assert.equal(sketchProgress(12, 12, 10), 0);
  const mid = sketchProgress(17, 12, 10);
  assert.ok(mid > 0.5 && mid < 1, `中段在画：${mid}`);
  assert.equal(sketchProgress(22, 12, 10), 1);
  assert.equal(sketchProgress(999, 12, 10), 1);
});

test("折行标题分块：逐行拼回与原文完全一致，强调只标在指定区间", () => {
  const cases: { lines: string[]; accent: string }[] = [
    { lines: ["真正的危机", "不是失业"], accent: "不是失业" },
    { lines: ["真正的危机", "不是失业"], accent: "" },
    { lines: ["AI 时代，", "普通人如何破局？"], accent: "破局" },
    { lines: ["先做出小结果，", "再迭代"], accent: "小结果" },
    { lines: ["Hello,", "world! 你好"], accent: "world" },
    { lines: ["没有强调词的标题"], accent: "不存在的词" },
    { lines: ["单行"], accent: "单行" },
  ];
  for (const { lines, accent } of cases) {
    const glyphLines = buildTitleLines(lines, accent);
    assert.equal(glyphLines.length, lines.length, "行数不变");
    glyphLines.forEach((glyphs, index) => {
      assert.equal(glyphs.map((glyph) => glyph.text).join(""), lines[index], `第 ${index} 行拼回一致`);
      for (const glyph of glyphs) assert.ok(glyph.text.length > 0, "不产生空块");
    });
    const full = glyphLines
      .flat()
      .map((glyph) => glyph.text)
      .join("");
    assert.equal(full, lines.join(""));
    const accentText = glyphLines
      .flat()
      .filter((glyph) => glyph.accent)
      .map((glyph) => glyph.text)
      .join("");
    if (accent && lines.join("").includes(accent)) assert.equal(accentText, accent);
    else assert.equal(accentText, "");
  }
});

test("折行标题分块：「不是失业」整段强调时跨词也跨标点，槽位按实词递增", () => {
  const glyphLines = buildTitleLines(["真正的危机，不是失业"], "不是失业");
  const glyphs = glyphLines[0]!;
  assert.equal(glyphs.map((glyph) => glyph.text).join(""), "真正的危机，不是失业");
  assert.equal(
    glyphs
      .filter((glyph) => glyph.accent)
      .map((glyph) => glyph.text)
      .join(""),
    "不是失业",
  );
  // 槽位从 0 开始、只增不减，且每个词内部同一槽位
  for (let i = 1; i < glyphs.length; i++) assert.ok(glyphs[i]!.slot >= glyphs[i - 1]!.slot);
  assert.ok(glyphs.at(-1)!.slot >= 4, "至少 5 个实词槽位");
  // 同一个实词（「危机」）不会被拆成两块
  for (const glyph of glyphs) {
    assert.ok(!["危", "机", "失", "业", "不", "是"].includes(glyph.text), `单字被拆出：${glyph.text}`);
  }
});

test("没有 Intl.Segmenter 时的回退切词：拉丁单词成组不拆、ZWJ emoji 保持完整、拼回逐字一致", () => {
  const fallback = kit.splitTitleTokensFallback as (text: string) => { text: string; word: boolean }[];
  const samples = [
    "Hello, world! 你好 world",
    "AI 时代，普通人如何破局？",
    "don't state-of-the-art 2025年",
    "一家人👨‍👩‍👧‍👦在一起 👍🏽🇨🇳",
    "不是失业，是能力停止增值。",
    "1️⃣ 第一步：先做出小结果",
  ];
  for (const text of samples) {
    const tokens = fallback(text);
    assert.equal(tokens.map((token) => token.text).join(""), text, `回退切词拼回原文不一致：${text}`);
    for (const token of tokens.slice(1)) assert.ok(token.word, `后续词元必须是实词开头：${JSON.stringify(tokens)}`);
  }
  // 连续拉丁字母 / 数字是整词，不在词中间拆成单字入场
  const latin = fallback("Hello world 2025");
  assert.deepEqual(
    latin.map((token) => token.text),
    ["Hello ", "world ", "2025"],
  );
  assert.ok(latin.every((token) => token.word));
  // ZWJ 家庭、肤色、国旗、keycap 都不会被从中间切开
  const family = fallback("一家人👨‍👩‍👧‍👦在一起");
  assert.ok(
    family.some((token) => token.text.includes("👨‍👩‍👧‍👦")),
    JSON.stringify(family),
  );
  for (const token of family)
    assert.ok(!token.text.includes("\u200d") || token.text.includes("👨‍👩‍👧‍👦"), JSON.stringify(token));
  const flags = fallback("🇨🇳很好");
  assert.equal(flags[0]!.text, "🇨🇳");
  assert.equal(flags[0]!.word, true);
  assert.equal(fallback("").length, 0);
  assert.ok(!fallback("👨‍👩‍👧‍👦").some((token) => token.text === "\u200d"), "ZWJ 不单独成词");
});

test("折行标题分块：带空格的强调短语在折行后仍精确命中，带空格的标题与普通标题切词一致", () => {
  for (const lines of [
    ["很多人以为 AI 时代最重要的是", "工具，其实真正决定差距的是判断力"],
    ["The quick brown fox", "jumps over the lazy dog"],
  ]) {
    for (const accent of ["AI 时代", "quick brown", "the lazy dog", "不存在", ""]) {
      const glyphs = buildTitleLines(lines, accent);
      assert.equal(glyphs.map((line) => line.map((glyph) => glyph.text).join("")).join(""), lines.join(""));
      const accented = glyphs
        .flat()
        .filter((glyph) => glyph.accent)
        .map((glyph) => glyph.text)
        .join("");
      assert.equal(accented, lines.join("").includes(accent) ? accent : "", `${JSON.stringify(lines)} / ${accent}`);
    }
  }
  // 强调短语就在折行缝上（跨行）时，仍能整段命中，不会因换行丢失空格
  const across = buildTitleLines(["所以真正决定差距的是", "判断力"], "是判断力");
  assert.equal(
    across
      .flat()
      .filter((glyph) => glyph.accent)
      .map((glyph) => glyph.text)
      .join(""),
    "是判断力",
  );
});

test("错峰时间表：极短场景里 42% 窗口不足 6 帧时略微放宽窗口，但绝不越过场景时长；可读时长仍 ≥ 6", () => {
  for (const kindWords of [1, 2, 3, 5]) {
    for (const total of [4, 8, 12, 19]) {
      const start = 2;
      const schedule = titleSchedule(kindWords, 24, { startFrame: start, durationInFrames: total });
      assert.equal(schedule.length, kindWords);
      for (const slot of schedule) {
        assert.ok(Number.isInteger(slot.delay) && slot.delay >= 0);
        assert.ok(Number.isInteger(slot.duration) && slot.duration >= 1);
        // 全部词在场景结束前落定（延迟 + 时长不超过总帧数）
        assert.ok(slot.delay + slot.duration <= total, `total=${total} words=${kindWords} ${JSON.stringify(slot)}`);
      }
      if (total - start >= 6) {
        assert.ok(
          schedule.every((slot) => slot.duration >= 6),
          `total=${total} words=${kindWords} ${JSON.stringify(schedule)}`,
        );
      }
    }
  }
  // 短场景确实允许略微超过 42%，但不是无限放宽
  const short = titleSchedule(2, 24, { startFrame: 2, durationInFrames: 19 });
  assert.ok(short.every((slot) => slot.duration >= 6));
  assert.ok(titleEntryEnd(short) <= 19);
  assert.ok(titleEntryEnd(short) > Math.floor(19 * TITLE_ENTRY_WINDOW_RATIO));
});
