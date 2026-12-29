import assert from "node:assert/strict";
import test from "node:test";

/** remotion/src/hook-kit.ts 是纯函数模块（不依赖 react / remotion），可直接在服务端单测 */
const kit = await import(new URL("../../../remotion/src/hook-kit.ts", import.meta.url).href);

type Range = { start: number; end: number; text: string; kind: string };
type Parts = { before: string; hook: string; after: string; kind: string; hasHook: boolean };
type Beat = { startFrame: number; durationFrames: number };
const findHookPhrase = kit.findHookPhrase as (text: string) => Range | null;
const splitHook = kit.splitHook as (text: string) => Parts;
const hookBeat = kit.hookBeat as (fps: number, durationInFrames: number) => Beat;
const hookProgress = kit.hookProgress as (frame: number, beat: Beat) => number;
const hookTextColour = kit.hookTextColour as (progress: number, accent: string, baseAlpha?: number) => string;
const hookScale = kit.hookScale as (frame: number, beat: Beat, animationStyle?: string) => number;
const hookPunch = kit.hookPunch as (frame: number, beat: Beat) => number;

test("钩子短语：优先抓数字 + 单位（百分比 / 年份 / 数量），下标与原文一致", () => {
  const samples = ["2027年这道坎你过得去吗", "出口增长62.4%的背后", "机器人累计卖了817台", "同一只鸡，两个柜台"];
  const expected = ["2027年", "62.4%", "817台", "两个柜台"];
  samples.forEach((text, index) => {
    const range = findHookPhrase(text);
    assert.ok(range, text);
    assert.equal(range!.text, expected[index]);
    assert.equal(range!.kind, "number");
    assert.equal(Array.from(text).slice(range!.start, range!.end).join(""), range!.text);
  });
});

test("钩子短语：没有数字时取转折后的短分句；单句或太长宁可不加", () => {
  const contrast = findHookPhrase("鸡没动，钱变了");
  assert.equal(contrast?.kind, "clause");
  assert.equal(contrast?.text, "钱变了");
  // 三个分句取最后一个够短的
  assert.equal(findHookPhrase("先算成本，再算损耗，最后才发现钱变了")?.text, "最后才发现钱变了");
  // 单句即使含否定词也不加钩子（整句点亮等于没点亮）
  assert.equal(findHookPhrase("没有钩子的普通副标题"), null);
  // 分句都太长：返回 null，副标题保持静态
  assert.equal(findHookPhrase("这一句话特别特别长而且完全没有能抓眼球的数字，另一句同样特别长同样没有数字"), null);
  // 超过 14 字且无数字：返回 null，副标题保持静态
  assert.equal(findHookPhrase("这一句话特别特别长而且完全没有任何能够抓住眼球的数字"), null);
  // 空串 / 单字
  assert.equal(findHookPhrase(""), null);
  assert.equal(findHookPhrase("啊"), null);
});

test("副标题切三段：拼回去与原文逐字一致，没有钩子时整句都是 before", () => {
  const text = "2027年这道坎你过得去吗";
  const parts = splitHook(text);
  assert.equal(parts.before + parts.hook + parts.after, text);
  assert.equal(parts.hook, "2027年");
  assert.equal(parts.before, "");
  assert.equal(parts.after, "这道坎你过得去吗");
  // 中间命中：前后两段都保留
  const mid = splitHook("同一天里，两个柜台都在涨价");
  assert.equal(mid.before + mid.hook + mid.after, "同一天里，两个柜台都在涨价");
  assert.equal(mid.kind, "number");
  assert.equal(mid.hasHook, true);
  // 无钩子：整句留在 before，避免改布局
  const none = splitHook("没有钩子的普通副标题");
  assert.equal(none.hasHook, false);
  assert.equal(none.before, "没有钩子的普通副标题");
  assert.equal(none.hook, "");
  assert.equal(none.after, "");
});

test("钩子第二拍：第 0 帧进度为 0（封面不变），前 55% 内走完，之后保持 1 不回弹", () => {
  for (const fps of [24, 30]) {
    for (const total of [24, 48, 60, 120]) {
      const beat = hookBeat(fps, total);
      assert.ok(beat.startFrame >= 2, `startFrame=${beat.startFrame}`);
      assert.ok(beat.durationFrames >= 2);
      assert.ok(
        beat.startFrame + beat.durationFrames <= Math.round(total * 0.55),
        `beat 超出窗口 fps=${fps} total=${total}`,
      );
      assert.equal(hookProgress(0, beat), 0);
      let last = -1;
      for (let frame = 0; frame < total; frame++) {
        const p = hookProgress(frame, beat);
        assert.ok(p >= last - 1e-9, "进度回弹");
        assert.ok(p >= 0 && p <= 1);
        last = p;
      }
      assert.equal(hookProgress(beat.startFrame + beat.durationFrames, beat), 1);
      assert.equal(hookProgress(total - 1, beat), 1);
    }
  }
  // 超短片也给出可执行的节奏，不出现 0 帧时长
  const tiny = hookBeat(24, 6);
  assert.ok(tiny.durationFrames >= 2);
});

test("钩子文字颜色：起点就是原来的半透明白，终点是主色，非法主色退回白色", () => {
  assert.equal(hookTextColour(0, "#ff5a3c"), "rgba(255, 255, 255, 0.86)");
  assert.equal(hookTextColour(1, "#ff5a3c"), "rgb(255, 90, 60)");
  assert.equal(hookTextColour(0, "bad"), "rgba(255, 255, 255, 0.86)");
  const mid = hookTextColour(0.5, "#ff5a3c");
  assert.match(mid, /^rgba\(\d+, \d+, \d+, [\d.]+\)$/);
  const alpha = Number(/, ([\d.]+)\)$/.exec(hookTextColour(0.5, "#ff5a3c", 0.84))?.[1]);
  assert.ok(alpha > 0.84 && alpha < 1);
  // 进度越界被夹住
  assert.equal(hookTextColour(-1, "#ff5a3c"), "rgba(255, 255, 255, 0.86)");
  assert.equal(hookTextColour(9, "#ff5a3c"), "rgb(255, 90, 60)");
});

test("中文数量词：带上数量级（一个亿 / 三千万），不吞副词「都」，不把「一个不小心」当数量", () => {
  const exact: [string, string | null][] = [
    ["先赚一个亿", "一个亿"],
    ["两个柜台都在涨价", "两个柜台"],
    ["同一天里，两个柜台都在涨价", "两个柜台"],
    ["一个不小心", null],
    ["一个不小心，就亏了十万", "十万"],
    ["一个不小心亏了100块", "100块"],
    ["三千万台机器", "三千万台机器"],
    ["十个亿的生意", "十个亿"],
    ["三十万", "三十万"],
    ["十分重要", null],
    ["十分便宜", null],
    ["两个都涨价了", null],
    ["机器人累计卖了817台", "817台"],
    ["同一天里，同一只鸡，两个柜台", "两个柜台"],
    ["3万个用户", "3万个"],
  ];
  for (const [input, expected] of exact) {
    const found = findHookPhrase(input);
    assert.equal(found?.text ?? null, expected, input);
    if (found) {
      // 切出来的区间与原文逐字对齐，splitHook 拼回去必须是原文
      const chars = Array.from(input);
      assert.equal(chars.slice(found.start, found.end).join(""), found.text, input);
      assert.equal(found.kind, "number", input);
      const parts = splitHook(input);
      assert.equal(parts.before + parts.hook + parts.after, input, input);
      assert.equal(parts.hook, found.text, input);
      assert.equal(parts.before, chars.slice(0, found.start).join(""), input);
      assert.equal(parts.after, chars.slice(found.end).join(""), input);
    }
  }
});

test("成对引号整体进出：返回的钩子不会只带开引号不带闭引号，单句仍然不加钩子", () => {
  // 纯句号单句：没有可点的钩子
  assert.equal(findHookPhrase("我做不到。"), null);
  assert.equal(findHookPhrase("“我做不到。”"), null);
  // 带引号的多分句：返回的片段引号成对，或整段都不含引号
  for (const input of [
    "“我做不到。”然后走了",
    "他说：“我做不到。”",
    "“先赚一个亿”，这才是目标",
    "然后他说“我做不到”，走了",
  ]) {
    const found = findHookPhrase(input);
    if (found) {
      const opens = (found.text.match(/[“‘「『（(《]/g) ?? []).length;
      const closes = (found.text.match(/[”’」』）)》]/g) ?? []).length;
      assert.equal(opens, closes, `${input} → ${found.text} 引号不成对`);
      // 返回文本不能以孤立的闭引号 / 开引号开头结尾
      assert.ok(!/^[”’」』）)》]/.test(found.text), `${input} → ${found.text}`);
      const parts = splitHook(input);
      assert.equal(parts.before + parts.hook + parts.after, input, input);
    }
  }
  assert.equal(findHookPhrase("“我做不到。”然后走了")?.text, "然后走了");
  assert.equal(findHookPhrase("“先赚一个亿”，这才是目标")?.text, "一个亿");
});

test("钩子下划线分块：逐字拼回钩子原文；CJK 逐字成块、拉丁单词整块、完整 emoji 不被拆开、空白权重为 0", () => {
  const hookChunks = kit.hookChunks as (hook: string) => { text: string; weight: number }[];
  const cases = ["一个亿", "两个柜台", "817台", "AI 时代", "“我做不到”", "👨‍👩‍👧‍👦 了不起", "don't stop", "👍🏽🇨🇳", "50%"];
  for (const hook of cases) {
    const chunks = hookChunks(hook);
    assert.equal(chunks.map((chunk) => chunk.text).join(""), hook, hook);
    assert.ok(chunks.length > 0, hook);
    for (const chunk of chunks) {
      if (chunk.text.trim().length === 0) assert.equal(chunk.weight, 0, `空白块权重为 0：${JSON.stringify(chunk)}`);
      else assert.ok(chunk.weight > 0, `可见块权重为正：${JSON.stringify(chunk)}`);
    }
  }
  // 中文逐字，英文整词（不会在单词中间折行 / 下划线断成半截）
  assert.deepEqual(
    hookChunks("两个柜台").map((c) => c.text),
    ["两", "个", "柜", "台"],
  );
  assert.deepEqual(
    hookChunks("AI 时代").map((c) => c.text),
    ["AI", " ", "时", "代"],
  );
  assert.deepEqual(
    hookChunks("AI 时代")
      .filter((c) => c.weight > 0)
      .map((c) => c.weight),
    [2, 1, 1],
  );
  // ZWJ 家庭、肤色 + 国旗都保持整块，权重 1
  const family = hookChunks("👨‍👩‍👧‍👦 了不起");
  assert.equal(family[0]!.text, "👨‍👩‍👧‍👦");
  assert.equal(family[0]!.weight, 1);
  assert.ok(!family.some((c) => c.text === "\u200d"));
  assert.deepEqual(
    hookChunks("👍🏽🇨🇳").map((c) => c.text),
    ["👍🏽", "🇨🇳"],
  );
  assert.deepEqual(
    hookChunks("👍🏽🇨🇳").map((c) => c.weight),
    [1, 1],
  );
  assert.deepEqual(hookChunks(""), []);
});

/**
 * 回归：模型生成的副标题常用空格分两拍（没有逗号），如「每种一本 匿名买空出版社」。
 * 旧实现只按标点切小句，这种句子整句算一个小句 → 钩子落空、片头第二拍完全不演。
 */
test("空格也是小句分隔：带空格的副标题也能挑出后一拍钩子，数字优先不受影响", () => {
  const spaced = findHookPhrase("每种一本 匿名买空出版社");
  assert.ok(spaced, "空格分隔的副标题必须能识别出钩子");
  assert.equal(spaced!.text, "匿名买空出版社");
  assert.equal(spaced!.kind, "clause");
  const counterpart = findHookPhrase("鸡没动 钱变了");
  assert.equal(counterpart?.text, "钱变了");
  // 数字仍然优先于后一拍分句
  assert.equal(findHookPhrase("每种一本 196家出版社")?.text, "196家");
  // 全角空格同样算分隔
  assert.equal(findHookPhrase("每种一本　匿名买空出版社")?.text, "匿名买空出版社");
});

test("钩子一击：起拍冲到峰值后回落钉在 1；峰值按动效档缩放；拍子开始前与结束都恒为 1", () => {
  const beat = hookBeat(24, 58);
  // 起拍前（含第 0 帧）恒为 1：封面与旧版一致
  for (let f = 0; f <= beat.startFrame; f++) {
    assert.equal(hookScale(f, beat), 1, `frame ${f} 不应缩放`);
    assert.equal(hookPunch(f, beat), 0);
  }
  let peak = 1;
  let last = 1;
  let wentUp = false;
  for (let f = beat.startFrame; f <= beat.startFrame + beat.durationFrames; f++) {
    const s = hookScale(f, beat);
    assert.ok(s >= 1 - 1e-9, "缩放不能小于 1");
    peak = Math.max(peak, s);
    if (s > 1 + 1e-6) wentUp = true;
    // 峰值在前段：过了整拍 40% 之后必须单调回落，不回弹
    if (f > beat.startFrame + beat.durationFrames * 0.4) assert.ok(s <= last + 1e-6, "回落阶段回弹");
    last = s;
  }
  assert.ok(wentUp, "起拍必须放大");
  assert.ok(peak > 1.08 && peak < 1.2, `standard 峰值应在 1.08~1.2，实为 ${peak}`);
  assert.equal(hookScale(beat.startFrame + beat.durationFrames, beat), 1);
  // 峰值持续不是 1 帧：峰值 70% 以上的帧数至少 2 帧（1080p 手机上看得出来）
  const near = [];
  for (let f = beat.startFrame; f <= beat.startFrame + beat.durationFrames; f++) {
    if (hookScale(f, beat) >= 1 + (peak - 1) * 0.7) near.push(f);
  }
  assert.ok(near.length >= 2, `峰值持续帧数应 >= 2，实为 ${near.length}`);
  // 档位：lively 峰值 > standard > calm
  const peakOf = (style: string) => {
    let m = 1;
    for (let f = beat.startFrame; f <= beat.startFrame + beat.durationFrames; f++)
      m = Math.max(m, hookScale(f, beat, style));
    return m;
  };
  assert.ok(peakOf("lively") > peakOf("standard") && peakOf("standard") > peakOf("calm"));
  assert.equal(hookScale(beat.startFrame + beat.durationFrames * 2, beat), 1, "拍子结束后恒为 1");
  assert.equal(hookPunch(beat.startFrame + beat.durationFrames, beat), 1);
});
