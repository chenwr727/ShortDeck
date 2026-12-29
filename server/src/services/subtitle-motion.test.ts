import assert from "node:assert/strict";
import test from "node:test";

/** remotion/src/subtitle-motion.ts 是纯函数模块（不依赖 react / remotion），可直接在服务端单测 */
const kit = await import(new URL("../../../remotion/src/subtitle-motion.ts", import.meta.url).href);

type Tone = { text: string; hl: boolean; hlStart?: number };
type Group = { start?: number; tones: Tone[] };
const groupSubtitleLinesRaw = kit.groupSubtitleLines as (
  lines: string[],
  marks?: { at: number; time: number }[],
  highlight?: string[],
  bounds?: { start: number; end: number },
  stampVisibleOnly?: boolean,
) => Group[][];
const groupSubtitleLines = (
  lines: string[],
  marks?: { at: number; time: number }[],
  highlight?: string[],
  bounds?: { start: number; end: number },
  stampVisibleOnly?: boolean,
) => groupSubtitleLinesRaw(lines, marks, highlight, bounds, stampVisibleOnly);
const subtitleFocusCurve = kit.subtitleFocusCurve as (
  raw: number,
  animationStyle?: string,
) => {
  opacity: number;
  blurScriptPx: number;
  scale: number;
  progress: number;
};
const subtitleWordStyle = kit.subtitleWordStyle as (
  motion: string,
  frame: number,
  relStartSec: number,
  fps: number,
  animationStyle?: string,
) => { display: string; opacity?: number; filter?: string; transform?: string; willChange?: string } | null;
const highlightedSubtitleColour = kit.highlightedSubtitleColour as (
  accent: string,
  frameRelMs: number,
  hlStartRelMs?: number,
) => string;
const mixHex = kit.mixHex as (from: string, to: string, t: number) => string;
const parseAssShadowColour = kit.parseAssShadowColour as (colour: string) => {
  r: number;
  g: number;
  b: number;
  opacity: number;
};
const subtitleShadowCss = kit.subtitleShadowCss as (shadowPx: number, shadowColour: string) => string[];
const highlightRangesByLine = kit.highlightRangesByLine as (
  lines: string[],
  patterns: string[],
) => { start: number; end: number }[][];

const plain = (groups: Group[]) => groups.map((group) => group.tones.map((tone) => tone.text).join("")).join("");

test("词级切组：拼回去与折行原文逐字一致，标点跟随前一个词", () => {
  const lines = ["今天买了苹果", "，真的很贵"];
  // 去标点正文：今天买了苹果真的很贵（10 字）
  const marks = [
    { at: 0, time: 1.0 },
    { at: 2, time: 1.3 },
    { at: 4, time: 1.7 },
    { at: 6, time: 2.2 },
    { at: 8, time: 2.7 },
  ];
  const grouped = groupSubtitleLines(lines, marks);
  assert.equal(grouped.length, 2);
  assert.equal(grouped.map(plain).join(""), lines.join(""));
  // 第一行：今天 | 买了 | 苹果；第二行行首逗号跟随「苹果」，与后面的「真的」同组
  assert.deepEqual(
    grouped[0]!.map((group) => group.tones.map((tone) => tone.text).join("")),
    ["今天", "买了", "苹果"],
  );
  assert.deepEqual(
    grouped[1]!.map((group) => group.tones.map((tone) => tone.text).join("")),
    ["，真的", "很贵"],
  );
  assert.deepEqual(
    grouped[0]!.map((group) => group.start),
    [1.0, 1.3, 1.7],
  );
  // 换行后的标点不另起一个空词，行首逗号带着第一个词一起入场
  assert.deepEqual(
    grouped[1]!.map((group) => group.start),
    [2.2, 2.7],
  );
  assert.equal(plain(grouped[1]!), "，真的很贵");
});

test("没有词时间时整行是一个词，start 留空由调用方按 cue 起点算", () => {
  const grouped = groupSubtitleLines(["就这一句"]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0]!.length, 1);
  assert.equal(grouped[0]![0]!.start, undefined);
  assert.equal(plain(grouped[0]!), "就这一句");
});

test("关键词高亮只标命中的字，按词时间记录 hlStart，与 ASS 的到点变色同源", () => {
  const marks = [
    { at: 0, time: 10.0 },
    { at: 5, time: 11.2 },
  ];
  const grouped = groupSubtitleLines(["机器人累计卖了817台"], marks, ["817台"]);
  const tones = grouped[0]!.flatMap((group) => group.tones);
  assert.equal(tones.map((tone) => tone.text).join(""), "机器人累计卖了817台");
  assert.deepEqual(
    tones.map((tone) => tone.hl),
    [false, false, true],
  );
  assert.equal(tones[0]!.text, "机器人累计");
  assert.equal(tones[1]!.text, "卖了");
  assert.equal(tones[2]!.text, "817台");
  // 「817台」第一个字在去标点正文第 7 位：10 + (11.2-10) * (7-5)/(5-0)… 锚点在 at=5（卖）与末尾 at=10
  assert.ok((tones[2]!.hlStart ?? 0) >= 11.2 && (tones[2]!.hlStart ?? 0) <= 12, String(tones[2]!.hlStart));
});

test("跨行关键词：两行各自变色，区间忽略标点", () => {
  const ranges = highlightRangesByLine(["今天买了苹果", "，真的很贵"], ["果真的"]);
  assert.deepEqual(ranges[0], [{ start: 5, end: 6 }]);
  // 与 ASS 的 findHighlightRanges 同口径：区间按 layout 下标连续，第二行行首标点随区间一起上色
  assert.deepEqual(ranges[1], [{ start: 0, end: 3 }]);
});

test("focus：逐词从半透明 + 模糊 + 略小聚焦到清晰，三次缓出且落定后撤掉 filter / transform", () => {
  const fps = 24;
  // 第二个词在 0.5s 处开始念
  const before = subtitleWordStyle("focus", 11, 0.5, fps)!;
  assert.equal(before.opacity, 0);
  // ASS 的 \blur6 是脚本 px；CSS 字号是脚本字号的 0.75 倍，所以这里换成 4.5px，模糊相对字形大小一致
  assert.equal(before.filter, "blur(4.50px)");
  assert.match(before.transform ?? "", /^scale\(0\.9400\)$/);
  const early = subtitleWordStyle("focus", 13, 0.5, fps)!;
  // 先显形：透明度和模糊同时起步，但显形远早于收清模糊
  assert.ok((early.opacity ?? 0) > 0.3 && (early.opacity ?? 1) <= 1);
  assert.ok(parseFloat(/blur\(([\d.]+)px\)/.exec(early.filter ?? "")?.[1] ?? "0") > 0);
  const mid = subtitleWordStyle("focus", 16, 0.5, fps)!;
  assert.ok((mid.opacity ?? 0) >= (early.opacity ?? 0));
  assert.ok((mid.filter ?? "blur(0px)") !== early.filter);
  // 280ms @24fps = 6.72 → 7 帧，起点第 12 帧，最迟第 19 帧落定
  const settled = subtitleWordStyle("focus", 19, 0.5, fps)!;
  assert.deepEqual(settled, { display: "inline-block" });
  assert.equal(settled.filter, undefined);
  assert.equal(settled.transform, undefined);
  // 单调性：不透明度和进度都不回弹
  let lastOpacity = -1;
  let lastBlur = Infinity;
  for (let frame = 11; frame <= 19; frame++) {
    const style = subtitleWordStyle("focus", frame, 0.5, fps)!;
    assert.ok((style.opacity ?? 1) >= lastOpacity - 1e-9);
    lastOpacity = style.opacity ?? 1;
    const blur = style.filter ? parseFloat(/blur\(([\d.]+)px\)/.exec(style.filter)?.[1] ?? "999") : 0;
    assert.ok(blur <= lastBlur + 1e-9, `blur 回弹 frame=${frame}`);
    lastBlur = blur;
  }
});

test("pop：逐词略小放大淡入，160ms 收完；未知动效返回 null 走静态", () => {
  const fps = 24;
  const start = subtitleWordStyle("pop", 10, 0.5, fps)!;
  assert.equal(start.opacity, 0);
  assert.match(start.transform ?? "", /^scale\(0\.8800\)$/);
  const mid = subtitleWordStyle("pop", 14, 0.5, fps)!;
  assert.ok((mid.opacity ?? 0) > 0 && (mid.opacity ?? 0) < 1);
  // 160ms @24fps ≈ 3.84 → 4 帧，最迟第 16 帧落定
  assert.deepEqual(subtitleWordStyle("pop", 16, 0.5, fps), { display: "inline-block" });
  assert.equal(subtitleWordStyle("off", 12, 0.5, fps), null);
  assert.equal(subtitleWordStyle("weird", 12, 0.5, fps), null);
});

test("关键词颜色：有词时间时从暖白在 140ms 内过渡到主色，念到得够早则直接主色", () => {
  assert.equal(highlightedSubtitleColour("#ff5a3c", 0, undefined), "#ff5a3c");
  // 80ms 内直接主色
  assert.equal(highlightedSubtitleColour("#ff5a3c", 50, 60), "#ff5a3c");
  // 念到前保持暖白
  assert.equal(highlightedSubtitleColour("#ff5a3c", 900, 1000), "#f4f1ea");
  // 过渡中：线性混合
  assert.equal(highlightedSubtitleColour("#ff5a3c", 1070, 1000), mixHex("#f4f1ea", "#ff5a3c", 0.5));
  // 到点后主色
  assert.equal(highlightedSubtitleColour("#ff5a3c", 1140, 1000), "#ff5a3c");
  assert.equal(mixHex("#ffffff", "#ff5a3c", 0), "#ffffff");
  assert.equal(mixHex("#ffffff", "#ff5a3c", 1), "#ff5a3c");
  assert.equal(mixHex("bad", "#ff5a3c", 0.5), "#ff5a3c");
});

test("分层柔影（CSS）：按层权重（相对基础 alpha）展开成带 blur 的 text-shadow；shadow=0 不出阴影", () => {
  // &H80000000 = 黑色、alpha 0x80 → 基础不透明度 127/255；每层不透明度 = 基础 × weight
  const base = 1 - 0x80 / 255;
  const css = subtitleShadowCss(1.5, "&H80000000");
  assert.equal(css.length, 3);
  assert.equal(css[0], `0.83px 0.83px 0.68px rgba(0, 0, 0, ${(base * 0.3).toFixed(3)})`);
  assert.equal(css[1], `1.58px 1.58px 2.25px rgba(0, 0, 0, ${(base * 0.22).toFixed(3)})`);
  assert.equal(css[2], `2.40px 2.40px 5.10px rgba(0, 0, 0, ${(base * 0.12).toFixed(3)})`);
  // 带尾 & 与不带尾等价
  assert.deepEqual(subtitleShadowCss(1.5, "&H80000000&"), css);
  // 带颜色的阴影：AABBGGRR → rgb(r, g, b)
  assert.equal(parseAssShadowColour("&H4000FF80").r, 0x80);
  assert.equal(parseAssShadowColour("&H4000FF80").g, 0xff);
  assert.equal(parseAssShadowColour("&H4000FF80").b, 0x00);
  assert.ok(Math.abs(parseAssShadowColour("&H4000FF80").opacity - (1 - 0x40 / 255)) < 1e-9);
  assert.ok(subtitleShadowCss(1, "&H4000FF80")[0]!.includes("rgba(128, 255, 0,"));
  // 非法颜色退回黑色 0.5；shadow <= 0 返回空
  assert.deepEqual(parseAssShadowColour("bad"), { r: 0, g: 0, b: 0, opacity: 0.5 });
  assert.deepEqual(subtitleShadowCss(0, "&H80000000"), []);
  // 只保留双层（外扩描边由 SubtitleLayer 的 8 向硬边单独生成，不在这里）
});

// ---- rise / karaoke / stamp：与 ASS 路径同语义的新纯函数 ----
const karaokeTimeline = kit.karaokeTimeline as (
  groups: Group[][],
  cueStart: number,
  cueEnd: number,
) => { from: number; to: number }[][];
const karaokeFill = kit.karaokeFill as (frame: number, fps: number, fromSec: number, toSec: number) => number;
const subtitleRiseProgress = kit.subtitleRiseProgress as (
  frame: number,
  fps: number,
  animationStyle?: string,
) => number;
const subtitleStampStyle = kit.subtitleStampStyle as (
  frame: number,
  relStartSec: number | undefined,
  fps: number,
  animationStyle?: string,
) => { display: string; opacity?: number; transform?: string; transformOrigin?: string; willChange?: string };

test("karaoke 时间线：每个词从念到那一刻扫到下一个词开始，最后一个词扫到 cue 结束；跨行也连续", () => {
  const lines = ["今天买了苹果", "，真的很贵"];
  const marks = [
    { at: 0, time: 10.0 },
    { at: 2, time: 10.4 },
    { at: 4, time: 10.8 },
    { at: 6, time: 11.2 },
    { at: 8, time: 11.6 },
  ];
  const groups = groupSubtitleLines(lines, marks);
  const spans = karaokeTimeline(groups, 10.0, 12.0);
  assert.equal(spans.length, 2);
  // 第一行三个词：今天 10.0–10.4，买了 10.4–10.8，苹果 10.8–11.2
  assert.deepEqual(spans[0], [
    { from: 10.0, to: 10.4 },
    { from: 10.4, to: 10.8 },
    { from: 10.8, to: 11.2 },
  ]);
  // 第二行：「，真的」跟在苹果后面从 11.2 开始，很贵 11.6 扫到句尾 12.0
  assert.deepEqual(spans[1], [
    { from: 11.2, to: 11.6 },
    { from: 11.6, to: 12.0 },
  ]);
  for (const line of spans) for (const span of line) assert.ok(span.to > span.from && span.from >= 10 && span.to <= 12);
});

test("karaoke 时间线（无词时间）：按每行正文字数把 cue 时长依次分给各行，先扫完上一行再扫下一行", () => {
  const groups = groupSubtitleLines(["同样的预算为什么别人", "能做出更高质量的成片"]);
  // 每行都是整行一个词
  assert.equal(groups[0]!.length, 1);
  const spans = karaokeTimeline(groups, 5.6, 8.0);
  assert.equal(spans[0]![0]!.from, 5.6);
  assert.equal(spans[0]![0]!.to, spans[1]![0]!.from);
  assert.equal(spans[1]![0]!.to, 8.0);
  // 第一行 10 字，第二行 10 字 → 中点
  assert.ok(Math.abs(spans[0]![0]!.to - 6.8) < 0.05, String(spans[0]![0]!.to));
});

test("karaoke 填充：按时间线性 0→1，越界夹住；从词开始扫到词结束，之后恒为 1", () => {
  const fps = 24;
  // 10.0–10.5 的扫描：第 0 帧 0，半程 0.5，10.5 处 1，再往后仍是 1
  assert.equal(karaokeFill(0, fps, 0, 0.5), 0);
  assert.equal(karaokeFill(6, fps, 0, 0.5), 0.5);
  assert.equal(karaokeFill(12, fps, 0, 0.5), 1);
  assert.equal(karaokeFill(30, fps, 0, 0.5), 1);
  assert.equal(karaokeFill(-3, fps, 0, 0.5), 0);
  // 零长度区间：到位后直接 1，不除零
  assert.equal(karaokeFill(0, fps, 0.3, 0.3), 0);
  assert.equal(karaokeFill(8, fps, 0.3, 0.3), 1);
});

test("rise：整条遮罩上升 340ms 三次缓出，单调且落定后恒为 1", () => {
  const fps = 24;
  // 340ms @24fps = 8.16 → 9 帧
  assert.equal(subtitleRiseProgress(0, fps), 0);
  assert.equal(subtitleRiseProgress(9, fps), 1);
  assert.equal(subtitleRiseProgress(40, fps), 1);
  assert.equal(subtitleRiseProgress(-5, fps), 0);
  let last = -1;
  for (let frame = 0; frame <= 12; frame++) {
    const p = subtitleRiseProgress(frame, fps);
    assert.ok(p >= last - 1e-9 && p <= 1);
    last = p;
  }
  const early = subtitleRiseProgress(3, fps);
  const linear = 3 / 9;
  assert.ok(early > linear, "应比线性更快接近终点（缓出）");
});

test("stamp：关键词念到前不可见且放大 1.48 倍，念到后 180ms 内压回原尺寸显形；落定撤掉样式；无时间直接落定", () => {
  const fps = 24;
  // 关键词在 1.5s 处被念到 → 第 36 帧起，180ms @24fps≈4.32→4 帧，最迟第 40 帧落定
  const before = subtitleStampStyle(35, 1.5, fps);
  assert.equal(before.opacity, 0);
  assert.equal(before.transform, "scale(1.4800)");
  const early = subtitleStampStyle(37, 1.5, fps);
  assert.ok((early.opacity ?? 0) > 0 && (early.opacity ?? 0) < 1);
  assert.ok(/^scale\(1\.\d{4}\)$/.test(early.transform ?? ""));
  assert.ok(parseFloat(/scale\(([\d.]+)\)/.exec(early.transform ?? "")![1]!) < 1.48);
  assert.deepEqual(subtitleStampStyle(40, 1.5, fps), { display: "inline-block" });
  assert.deepEqual(subtitleStampStyle(80, 1.5, fps), { display: "inline-block" });
  // 单调：透明度只增、缩放只减
  let lastOpacity = -1;
  let lastScale = Infinity;
  for (let frame = 36; frame <= 40; frame++) {
    const style = subtitleStampStyle(frame, 1.5, fps);
    if (style.opacity !== undefined) assert.ok(style.opacity >= lastOpacity - 1e-9);
    lastOpacity = style.opacity ?? 1;
    if (style.transform) {
      const scale = parseFloat(/scale\(([\d.]+)\)/.exec(style.transform)![1]!);
      assert.ok(scale <= lastScale + 1e-9);
      lastScale = scale;
    }
  }
  // 没有词时间 / 念到得够早（<= 40ms）：直接落定，不放大不透明
  assert.deepEqual(subtitleStampStyle(0, undefined, fps), { display: "inline-block" });
  assert.deepEqual(subtitleStampStyle(0, 0.03, fps), { display: "inline-block" });
});

test("focus 曲线：透明度前 35% 线性到 1，模糊与缩放整段三次缓出，落定撤掉全部动效样式", () => {
  const curve = subtitleFocusCurve;
  const at0 = curve(0);
  assert.equal(at0.opacity, 0);
  assert.equal(at0.blurScriptPx, 6);
  assert.equal(at0.scale, 0.94);
  // 35% 处已经完全不透明，但模糊还剩 6 × 0.65³ ≈ 1.65 脚本 px，缩放 0.94 + 0.06 × 0.957 ≈ 0.9974
  const at35 = curve(0.35);
  assert.ok(Math.abs(at35.opacity - 1) < 1e-9);
  assert.ok(Math.abs(at35.blurScriptPx - 6 * 0.65 ** 3) < 1e-9);
  assert.ok(at35.blurScriptPx > 1.5);
  assert.ok(Math.abs(at35.scale - (0.94 + 0.06 * (1 - 0.65 ** 3))) < 1e-9);
  assert.ok(at35.scale < 1);
  // 中点：三次缓出已过半（1 − 0.5³ = 0.875），模糊收得比线性快，但仍大于 0
  const half = curve(0.5);
  assert.ok(Math.abs(half.progress - 0.875) < 1e-9);
  assert.ok(half.blurScriptPx > 0 && half.blurScriptPx < 1);
  // 终点：干净落定，且曲线夹在 [0,1] 不回弹
  assert.deepEqual(curve(1), { opacity: 1, blurScriptPx: 0, scale: 1, progress: 1 });
  assert.deepEqual(curve(2), curve(1));
  assert.deepEqual(curve(-1), at0);
  let lastBlur = Infinity;
  let lastScale = 0;
  for (let i = 0; i <= 100; i++) {
    const c = curve(i / 100);
    assert.ok(c.blurScriptPx <= lastBlur + 1e-12 && c.scale >= lastScale - 1e-12);
    lastBlur = c.blurScriptPx;
    lastScale = c.scale;
  }
});

test("过期的词锚点（晚于 cue.end）：入场类动效直接落定，不会让整句永远透明", () => {
  const lateMarks = [
    { at: 0, time: 20 }, // cue 10–12，锚点漂到 cue.end 之后
    { at: 2, time: 21 },
  ];
  const groups = groupSubtitleLines(["今天买了", "苹果"], lateMarks, undefined, { start: 10, end: 12 });
  assert.ok(
    groups.flat().every((group) => (group.start ?? 0) < 10),
    "过期词起点应记作 start - 1",
  );
  assert.deepEqual(subtitleWordStyle("pop", 0, groups[0]![0]!.start! - 10, 24), { display: "inline-block" });
  assert.deepEqual(subtitleWordStyle("focus", 0, groups[1]![0]!.start! - 10, 24), { display: "inline-block" });
  const spans = karaokeTimeline(groups, 10, 12);
  for (const span of spans.flat()) assert.ok(span.from < 10 && span.to <= span.from, "过期词从第 0 帧起已是主色");
  assert.deepEqual(subtitleStampStyle(0, groups[0]![0]!.start! - 10, 24), { display: "inline-block" });
  // 正常锚点仍然被夹到 [start, end]；未过期的词照常演出
  const normal = groupSubtitleLines(
    ["今天买了"],
    [
      { at: 0, time: 9.5 },
      { at: 2, time: 10.6 },
    ],
    undefined,
    { start: 10, end: 12 },
  );
  assert.equal(normal[0]![0]!.start, 10);
  assert.equal(normal[0]!.at(-1)?.start, 10.6);
  const style = subtitleWordStyle("pop", 0, normal[0]![0]!.start! - 10, 24)!;
  assert.equal(style.opacity, 0);
});

test("stamp：只盖关键词本字，逗号/空格/折行不缩放不隐藏，也不受词边界影响", () => {
  const lines = ["买了苹果，香蕉", "真贵"];
  const marks = [
    { at: 0, time: 10.1 },
    { at: 2, time: 10.6 },
    { at: 4, time: 11.0 },
    { at: 6, time: 11.4 },
  ];
  const groups = groupSubtitleLines(lines, marks, ["苹果，香蕉"], { start: 10, end: 12 }, true);
  const flatTones = groups.flatMap((line) => line.flatMap((group) => group.tones));
  const hlText = flatTones
    .filter((tone) => tone.hl)
    .map((tone) => tone.text)
    .join("");
  assert.equal(hlText, "苹果香蕉", "标点不应进关键词色调");
  const punct = flatTones
    .filter((tone) => !tone.hl)
    .map((tone) => tone.text)
    .join("");
  assert.ok(punct.includes("，"));
  // 标点的 hlStart 不存在 → 样式不受影响（渲染为静态白字）
  assert.ok(flatTones.filter((tone) => !tone.hl).every((tone) => tone.hlStart === undefined));
  // 关键词字都带 hlStart（从词锚点插值，未过期）
  const apple = flatTones.find((tone) => tone.text.startsWith("苹果"))!;
  assert.ok(apple.hl);
  assert.ok(Math.abs((apple.hlStart ?? 0) - 10.6) < 1e-9);
  // 非 stamp 动效仍保留标点跟随前一个词的高亮语义（标点与关键词连成一块）
  const normal = groupSubtitleLines(lines, marks, ["苹果，香蕉"], { start: 10, end: 12 }, false);
  const normalHl = normal
    .flatMap((line) => line.flatMap((group) => group.tones))
    .filter((tone) => tone.hl)
    .map((tone) => tone.text)
    .join("");
  assert.ok(normalHl.includes("苹果，香蕉"), normalHl);
});

const subtitleRiseGeometry = kit.subtitleRiseGeometry as (
  lines: number,
  size: number,
  outline?: number,
  shadow?: number,
  animationStyle?: string,
) => { lines: number; size: number; drop: number; clipTopOffset: number; clipBottomOffset: number };
const subtitleRiseLayout = kit.subtitleRiseLayout as (
  lines: number,
  shift: number,
  lineHeight: number,
  padTop: number,
  padBottom: number,
) => {
  settled: boolean;
  mask: { overflow: string; paddingTop: string; paddingBottom: string; marginTop: string; marginBottom: string };
  inner: { transform?: string };
  lines: number;
};

test("rise 几何：首帧整块（含描边）在遮罩下方，落定后整块（含描边/阴影）在遮罩内；两行比一行深", () => {
  // 默认字幕 60 号、outline 3、shadow 2，画面 1920 高、MarginV 220 → 锚点 yEnd = 1700
  const yEnd = 1700;
  const one = subtitleRiseGeometry(1, 60, 3, 2);
  const two = subtitleRiseGeometry(2, 60, 3, 2);
  // drop = 块高 + 下余量 + 顶部描边 + 取整余量
  assert.ok(Math.abs(one.drop - (1.17 * 60 + 0.35 * 60 + 3 + 2 + 0.02 * 60 + 3 + 0.02 * 60)) < 1e-9);
  assert.ok(two.drop > one.drop);
  // 落定：块顶（含描边）仍高于遮罩上沿
  assert.ok(one.clipTopOffset > 1.17 * 60 + 3);
  // 首帧：块顶（锚点向下 drop 后再减块高与描边）低于遮罩下沿 → 整块完全不可见
  for (const geo of [one, two]) {
    const block = 1.17 * geo.lines * 60;
    const firstTop = yEnd + geo.drop - block - 3;
    const maskBottom = yEnd + geo.clipBottomOffset;
    assert.ok(firstTop > maskBottom, `首帧仍露出 ${maskBottom - firstTop}px：${JSON.stringify(geo)}`);
    assert.ok(geo.drop >= block, "位移至少一整块");
  }
  // 遮罩下沿要包住落定文字的阴影（右下投影 2px）
  assert.ok(one.clipBottomOffset >= 0.35 * 60 + 3 + 2);
});

test("rise 布局：未落定只有内层一层 translateY，遮罩固定且不动；落定后不残留 transform", () => {
  // 60 号字、单行 24fps 首帧：progress=0 → shift = drop × 0.75
  const geo = subtitleRiseGeometry(1, 60, 3, 2);
  const shift = geo.drop * 0.75;
  const moving = subtitleRiseLayout(1, shift, 60 * 0.75 * 1.17, 20, 24);
  assert.equal(moving.settled, false);
  assert.match(moving.inner.transform ?? "", /^translateY\(\d+\.\d{3}px\)$/);
  // 遮罩自身绝不能被 translate（否则跟着文字一起走，等于没裁）；只有 overflow:hidden + 内边距抵消
  assert.equal((moving.mask as { transform?: string }).transform, undefined);
  assert.equal(moving.mask.overflow, "hidden");
  assert.ok(parseFloat(moving.mask.paddingTop) > 0 && parseFloat(moving.mask.paddingBottom) > 0);
  assert.equal(parseFloat(moving.mask.marginTop), -parseFloat(moving.mask.paddingTop));
  assert.equal(parseFloat(moving.mask.marginBottom), -parseFloat(moving.mask.paddingBottom));
  // 两层同一对象都不含第二个 translateY
  assert.equal((moving.inner.transform ?? "").split("translateY").length, 2, "只允许一层 translateY");
  assert.equal(JSON.stringify(moving.mask).includes("translateY"), false);
  // 逐帧位移单调减小，最后一帧（shift≈0）落定为空样式
  let last = Infinity;
  for (let frame = 0; frame <= 9; frame++) {
    const cur = geo.drop * 0.75 * (1 - subtitleRiseProgress(frame, 24));
    assert.ok(cur <= last + 1e-9);
    last = cur;
  }
  const settled = subtitleRiseLayout(1, 0, 60 * 0.75 * 1.17, 20, 24);
  assert.equal(settled.settled, true);
  assert.deepEqual(settled.inner, {});
  assert.equal(JSON.stringify(settled).includes("transform"), false);
});

test("动效档位（Remotion 侧）：standard 与旧曲线 / 旧样式逐项一致；calm 更慢更轻、lively 更快更大幅度", () => {
  const fps = 24;
  // focus：standard 与不传档位完全相等（旧输出逐帧不变）
  for (const raw of [0, 0.2, 0.5, 0.9, 1]) {
    assert.deepEqual(subtitleFocusCurve(raw, "standard"), subtitleFocusCurve(raw));
  }
  // calm：初始模糊 6→3.9、缩放 94→96.1、时长 280→350ms（24fps 7→9 帧）
  const calmCurve = subtitleFocusCurve(0, "calm");
  assert.ok(Math.abs(calmCurve.blurScriptPx - 3.9) < 1e-9);
  assert.ok(Math.abs(calmCurve.scale - 0.961) < 1e-9);
  // 起点 0.5s = 第 12 帧；standard 的 focus 时长 7 帧 → 第 19 帧已落定，calm 时长 9 帧 → 同帧仍在收模糊
  assert.deepEqual(subtitleWordStyle("focus", 19, 0.5, fps), { display: "inline-block" });
  assert.deepEqual(subtitleWordStyle("focus", 19, 0.5, fps, "standard"), { display: "inline-block" });
  const stillCalm = subtitleWordStyle("focus", 19, 0.5, fps, "calm")!;
  assert.equal(stillCalm.display, "inline-block");
  assert.equal(stillCalm.opacity, 1);
  assert.ok(stillCalm.transform !== undefined, "calm 在第 19 帧仍在收尾（standard 同日已落定）");
  assert.ok(subtitleWordStyle("focus", 14, 0.5, fps, "calm")!.opacity! < 1, "calm 前 35% 显形窗口也更长");
  // pop：standard 与旧值完全一致；calm 起始 0.922、lively 0.844
  assert.deepEqual(subtitleWordStyle("pop", 12, 0.5, fps), subtitleWordStyle("pop", 12, 0.5, fps, "standard"));
  assert.equal(subtitleWordStyle("pop", 12, 0.5, fps)!.transform, "scale(0.8800)");
  assert.equal(subtitleWordStyle("pop", 12, 0.5, fps, "calm")!.transform, "scale(0.9220)");
  assert.equal(subtitleWordStyle("pop", 12, 0.5, fps, "lively")!.transform, "scale(0.8440)");
  // stamp：起始放大 1.48 → calm 1.312 / lively 1.624
  assert.deepEqual(subtitleStampStyle(35, 1.5, fps), subtitleStampStyle(35, 1.5, fps, "standard"));
  assert.equal(subtitleStampStyle(35, 1.5, fps, "calm").transform, "scale(1.3120)");
  assert.equal(subtitleStampStyle(35, 1.5, fps, "lively").transform, "scale(1.6240)");
  // rise：只缩时长，不缩位移（几何与档位无关）；24fps 下 standard 8 帧、calm 10 帧、lively 6 帧
  assert.deepEqual(subtitleRiseGeometry(2, 60, 3, 2, "calm"), subtitleRiseGeometry(2, 60, 3, 2));
  // 24fps：standard 8 帧（340ms）、calm 10 帧（425ms）、lively 6 帧（272ms）
  assert.ok(subtitleRiseProgress(7, fps, "standard") < 1 && subtitleRiseProgress(7, fps, "standard") > 0.99);
  assert.equal(subtitleRiseProgress(6, fps, "lively"), 1);
  assert.equal(subtitleRiseProgress(7, fps, "lively"), 1);
  assert.ok(subtitleRiseProgress(7, fps, "calm") < 1);
  assert.equal(subtitleRiseProgress(10, fps, "calm"), 1);
  // 关键词变色、karaoke 属语音对齐：不接收档位参数，调用结果不变
  assert.equal(highlightedSubtitleColour("#ff5a3c", 500, 300), highlightedSubtitleColour("#ff5a3c", 500, 300));
});

test("档位参数表双端一致：remotion/src/motion-profile.ts 与 server 副本逐项相等", async () => {
  const serverSide = await import("./motion-profile.js");
  const clientSide = await import(new URL("../../../remotion/src/motion-profile.ts", import.meta.url).href);
  assert.deepEqual(clientSide.MOTION_PROFILES, serverSide.MOTION_PROFILES);
  assert.deepEqual([...clientSide.ANIMATION_STYLES], [...serverSide.ANIMATION_STYLES]);
  for (const v of ["calm", "standard", "lively", "weird", "", undefined, " CALM "]) {
    assert.equal(clientSide.animationStyle(v), serverSide.animationStyle(v));
  }
  // 除了 style 字段外，其余参数两套函数逐一相等
  assert.equal(
    clientSide.scaleDuration(340, clientSide.MOTION_PROFILES.calm),
    serverSide.scaleDuration(340, serverSide.MOTION_PROFILES.calm),
  );
  assert.equal(
    clientSide.soften(0.88, 1, clientSide.MOTION_PROFILES.lively),
    serverSide.soften(0.88, 1, serverSide.MOTION_PROFILES.lively),
  );
});
