import assert from "node:assert/strict";
import test from "node:test";

/** remotion/src/theme-kit.ts 是纯函数模块（不依赖 react / remotion），可直接在服务端单测 */
const kit = await import(new URL("../../../remotion/src/theme-kit.ts", import.meta.url).href);

const parseCardTheme = kit.parseCardTheme as (value: unknown) => "dark" | "paper" | undefined;
const parseCardThemeMode = kit.parseCardThemeMode as (value: unknown) => "dark" | "paper" | "mixed";
const defaultSceneTheme = kit.defaultSceneTheme as (mode: string, compositionId: string) => string | undefined;
const defaultQuoteTheme = kit.defaultQuoteTheme as (mode: string) => string | undefined;
const accentOnPaper = kit.accentOnPaper as (accent: string, background?: string) => string;
const paperPalette = kit.paperPalette as (accent?: string) => {
  base: string;
  top: string;
  bottom: string;
  ink: string;
  inkSoft: string;
  accent: string;
  rule: string;
  shadow: string;
  marginLine: string;
};
const contrastRatio = kit.contrastRatio as (foreground: string, background: string) => number;
const mixColor = kit.mixColor as (a: string, b: string, t: number) => string;
const PAPER_CONTRAST_REF = kit.PAPER_CONTRAST_REF as string;
const PAPER_INK = kit.PAPER_INK as string;
const PAPER_INK_SOFT = kit.PAPER_INK_SOFT as string;
const PAPER_TOP = kit.PAPER_TOP as string;
const PAPER_BOTTOM = kit.PAPER_BOTTOM as string;
const PAPER_GRAIN_URI = kit.PAPER_GRAIN_URI as string;

/** 把 #rrggbb 前景按 alpha 叠到 #rrggbb 不透明底上（验证划线实际绘制效果） */
function overlay(foreground: string, alpha: number, background: string): string {
  const rgb = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) as number);
  const fg = rgb(foreground);
  const bg = rgb(background);
  return (
    "#" +
    fg
      .map((value, index) => Math.round(value * alpha + bg[index]! * (1 - alpha)))
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("")
  );
}

/** 服务端 CARD_ACCENT 默认色 + 可选色板：纸上强调色对最暗纸底都要够 4.5:1 */
const PALETTE = ["#ff5a3c", "#3b82f6", "#22c55e", "#eab308", "#a855f7", "#f97316"];

test("parseCardTheme：只认 dark / paper（忽略大小写与空白），其余返回 undefined 表示跟随缺省", () => {
  assert.equal(parseCardTheme("paper"), "paper");
  assert.equal(parseCardTheme(" PAPER "), "paper");
  assert.equal(parseCardTheme("Dark"), "dark");
  assert.equal(parseCardTheme(""), undefined);
  assert.equal(parseCardTheme("light"), undefined);
  assert.equal(parseCardTheme("paperish"), undefined);
  assert.equal(parseCardTheme(undefined), undefined);
  assert.equal(parseCardTheme(null), undefined);
  assert.equal(parseCardTheme(1), undefined);
  assert.equal(parseCardTheme({ theme: "paper" }), undefined);
});

test("parseCardThemeMode / 缺省主题：dark 全深色，paper 引文类全纸感，mixed 只给原文摘录；未知值回退 dark", () => {
  assert.equal(parseCardThemeMode("dark"), "dark");
  assert.equal(parseCardThemeMode("paper"), "paper");
  assert.equal(parseCardThemeMode(" MIXED "), "mixed");
  assert.equal(parseCardThemeMode(""), "dark");
  assert.equal(parseCardThemeMode("light"), "dark");
  assert.equal(parseCardThemeMode(undefined), "dark");

  // dark：所有模板都不额外指定主题（老行为，逐像素不变）
  for (const id of ["StatementCard", "UnderlineCard", "StatCard", "CompareCard", "QuoteCard"]) {
    assert.equal(defaultSceneTheme("dark", id), undefined, id);
  }
  // paper：只有原文摘录与金句陈述用纸感，数据 / 对比 / 时间线仍深色
  assert.equal(defaultSceneTheme("paper", "StatementCard"), "paper");
  assert.equal(defaultSceneTheme("paper", "UnderlineCard"), "paper");
  for (const id of ["StatCard", "CompareCard", "CompareCardStacked", "TimelineCard", "FlowCard", "PersonCard"]) {
    assert.equal(defaultSceneTheme("paper", id), undefined, id);
  }
  // mixed：原文摘录用纸感、金句陈述保持深色，同一段里深浅交替
  assert.equal(defaultSceneTheme("mixed", "UnderlineCard"), "paper");
  assert.equal(defaultSceneTheme("mixed", "StatementCard"), undefined);
  assert.equal(defaultSceneTheme("mixed", "StatCard"), undefined);

  // 兜底观点卡：只有 paper 用纸感；mixed 下原文摘录才用纸感，兜底卡保持深色；dark 不变
  assert.equal(defaultQuoteTheme("dark"), undefined);
  assert.equal(defaultQuoteTheme("paper"), "paper");
  assert.equal(defaultQuoteTheme("mixed"), undefined);
});

test("contrastRatio：按 WCAG 公式计算，黑白为 21，同色为 1", () => {
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 0.01);
  assert.ok(Math.abs(contrastRatio("#ffffff", "#000000") - 21) < 0.01);
  assert.equal(contrastRatio("#777777", "#777777"), 1);
  // 参数顺序无关
  assert.ok(Math.abs(contrastRatio("#1f1a14", "#f3ebd9") - contrastRatio("#f3ebd9", "#1f1a14")) < 1e-9);
  // 非法颜色按黑处理，不抛错
  assert.equal(contrastRatio("red", "#000000"), 1);
});

test("accentOnPaper：整组色板在纸上都加深到对最暗纸底 ≥ 4.5:1，色相仍认得出（偏暗偏暖，不是直接变黑）", () => {
  for (const accent of PALETTE) {
    const ink = accentOnPaper(accent);
    assert.match(ink, /^#[0-9a-f]{6}$/, accent);
    // 按叠完主色落影 / 横线 / 颗粒 / 水印 / 暗角后的最坏有效底色算，不是拿纯色 PAPER_BOTTOM 充数
    const worst = kit.paperWorstCaseBackground(ink);
    const ratio = contrastRatio(ink, worst);
    assert.ok(ratio >= 4.5, `${accent} → ${ink} ratio=${ratio.toFixed(2)} on ${worst}`);
    // 原色（未经纸上加深）在最坏有效底色上确实不够 4.5，说明加深不是多余的
    assert.ok(contrastRatio(accent, kit.paperWorstCaseBackground(accent)) < 4.5, `${accent} raw`);
    // 加深后必须比原色暗（对纸有利），且不能退化成纯黑
    assert.ok(
      (kit.relativeLuminance as (hex: string) => number)(ink) <
        (kit.relativeLuminance as (hex: string) => number)(accent),
    );
    assert.notEqual(ink, "#000000");
  }
  // 已经是深色、本来就达标的颜色原样保留
  assert.equal(accentOnPaper("#1f1a14"), "#1f1a14");
  // 主色越亮，压得越深：黄比红需要更多墨
  assert.notEqual(accentOnPaper("#eab308"), "#eab308");
  assert.notEqual(accentOnPaper("#ff5a3c"), "#ff5a3c");
  // 非法主色回退到默认红再加深，不抛错
  assert.equal(accentOnPaper("red"), accentOnPaper("#ff5a3c"));
  assert.match(accentOnPaper("red"), /^#[0-9a-f]{6}$/);
});

test("paperPalette：正文 / 副文字 / 强调色在纸底最暗一档都满足 WCAG AA（≥ 4.5），纸底本身是浅色", () => {
  for (const accent of PALETTE) {
    const paper = paperPalette(accent);
    // 对比度用「实际叠层后的最坏有效底色」：右下角最暗处，且主色落影会随加深后的主色变化
    const worst = kit.paperWorstCaseBackground(paper.accent);
    const best = kit.paperBestCaseBackground(paper.accent);
    assert.match(worst, /^#[0-9a-f]{6}$/);
    assert.match(best, /^#[0-9a-f]{6}$/);
    // 正文墨色对最坏有效底色仍 ≥ 8:1（AAA 要求 7）；旧阈值 12 是拿纯色底算的
    assert.ok(contrastRatio(paper.ink, worst) >= 8, `${accent} ink worst ${worst}`);
    assert.ok(contrastRatio(paper.inkSoft, worst) >= 4.5, `${accent} inkSoft worst ${worst}`);
    assert.ok(contrastRatio(paper.accent, worst) >= 4.5, `${accent} accent worst ${worst}`);
    // 下划线 / 删划线按实际绘制不透明度叠在纸上的有效色也要 ≥ 4.5（PAPER_BACKDROP.strokeAlpha）
    const painted = overlay(paper.accent, kit.PAPER_BACKDROP.strokeAlpha, worst);
    assert.ok(contrastRatio(painted, worst) >= 4.5, `${accent} stroke ${painted} on ${worst}`);
    // 对最亮的纸顶同样达标（只会更容易）
    assert.ok(contrastRatio(paper.ink, best) > contrastRatio(paper.ink, worst));
    assert.ok(contrastRatio(paper.inkSoft, best) >= 4.5);
    assert.ok(contrastRatio(paper.accent, best) >= 4.5);
    // 纸底三档都必须是浅色：相对亮度 > 0.6
    for (const tone of [paper.top, paper.base, paper.bottom]) {
      assert.ok((kit.relativeLuminance as (hex: string) => number)(tone) > 0.6, `${accent} ${tone}`);
    }
    // 顶部比底部亮（受光在左上）
    assert.ok(
      (kit.relativeLuminance as (hex: string) => number)(paper.top) >
        (kit.relativeLuminance as (hex: string) => number)(paper.bottom),
    );
    // 细线 / 阴影 / 页边线是带透明度的色串，不是写死的深色重影
    assert.match(paper.rule, /^rgba\(/);
    assert.match(paper.shadow, /^rgba\(/);
    assert.match(paper.marginLine, /^rgba\(/);
  }
  // 默认参数与显式主色等价；墨色常量一致
  assert.deepEqual(paperPalette(), paperPalette("#ff5a3c"));
  assert.equal(paperPalette().ink, PAPER_INK);
  assert.equal(paperPalette().inkSoft, PAPER_INK_SOFT);
  assert.equal(PAPER_INK, "#1f1a14");
});

test("mixColor：线性混合端点精确，越界钳制，非法色有兜底；纸感逐字变色的起点比终点暗", () => {
  assert.equal(mixColor("#000000", "#ffffff", 0), "#000000");
  assert.equal(mixColor("#000000", "#ffffff", 1), "#ffffff");
  assert.equal(mixColor("#000000", "#ffffff", 0.5), "#808080");
  assert.equal(mixColor("#000000", "#ffffff", -2), "#000000");
  assert.equal(mixColor("#000000", "#ffffff", 5), "#ffffff");
  // 纸感下划线：起笔前字是墨色、落笔后是加深主色；中间态比两端都浅不了多少，不会出现透明/空字
  const paper = paperPalette("#ff5a3c");
  const start = mixColor(paper.ink, paper.accent, 0);
  const mid = mixColor(paper.ink, paper.accent, 0.5);
  const end = mixColor(paper.ink, paper.accent, 1);
  assert.equal(start, PAPER_INK);
  assert.equal(end, paper.accent);
  assert.notEqual(mid, start);
  assert.notEqual(mid, end);
  // 逐字变色的每一档对纸底都保持可读（≥ 4.5）
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const worst = kit.paperWorstCaseBackground(paper.accent);
    assert.ok(contrastRatio(mixColor(paper.ink, paper.accent, t), worst) >= 4.5, `t=${t}`);
  }
});

test("纸底最坏有效底色：叠层确实比纯色底更暗；所有实际绘制不透明度都来自同一组 PAPER_BACKDROP 常量", () => {
  const worst = kit.paperWorstCaseBackground("#702f1e");
  assert.notEqual(worst, PAPER_BOTTOM);
  // 叠层只会压暗不会提亮，且仍是浅色纸底（相对亮度 > 0.4）
  assert.ok(
    (kit.relativeLuminance as (hex: string) => number)(worst) <
      (kit.relativeLuminance as (hex: string) => number)(PAPER_BOTTOM),
  );
  assert.ok((kit.relativeLuminance as (hex: string) => number)(worst) > 0.4);
  assert.equal(kit.PAPER_CONTRAST_REF, worst);
  // 深浅墨色对最坏底都达标：正文 ≥ 8（AAA 为 7），副文字 ≥ 4.5
  assert.ok(contrastRatio(PAPER_INK, worst) >= 8);
  assert.ok(contrastRatio(PAPER_INK_SOFT, worst) >= 4.5);
  // 划线的绘制不透明度与组件实际使用的一致（防止只改测试不改实现 / 反过来）
  assert.equal(kit.PAPER_BACKDROP.strokeAlpha, 0.9);
  // 对比度工具本身没有被改弱：标准黑白仍为 21
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 0.01);
});

test("PAPER_GRAIN_URI：静态内联 SVG 噪声，data URI 自包含、不引用外部资源或脚本", () => {
  assert.ok(PAPER_GRAIN_URI.startsWith("data:image/svg+xml;utf8,"));
  assert.ok(PAPER_GRAIN_URI.includes("feTurbulence"));
  assert.ok(PAPER_GRAIN_URI.includes("fractalNoise"));
  // 无网络字体 / 外链 / 脚本：渲染进程离线也能画出纸纹
  assert.ok(!/https?:\/\//i.test(PAPER_GRAIN_URI.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, "")));
  assert.ok(!/<script/i.test(PAPER_GRAIN_URI));
  assert.ok(
    !/url\(/i.test(decodeURIComponent(PAPER_GRAIN_URI).replace("filter='url(#g)'", "").replace('filter="url(#g)"', "")),
  );
});
