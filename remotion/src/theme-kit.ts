/*
 * 卡片主题（深色光晕 / 浅色纸感）的纯函数：不依赖 remotion / react，
 * 服务端单测可以直接 import，视图层（PaperBackdrop / 三张引文类卡）只读这里的 token。
 *
 * 约定：
 * - 缺省 / 未知值一律回落深色（dark），旧卡片逐像素不变；
 * - 纸感只给「原文 / 引文 / 金句」类卡（StatementCard / UnderlineCard / 兜底 QuoteCard），
 *   其余数据卡 / 对比卡 / 时间线卡保持深色，深浅同框才有版式对比。
 */

/** 单张卡实际渲染的主题 */
export type CardTheme = "dark" | "paper";

/** 全局 CARD_THEME 的三种取值：全深色 / 引文类全纸感 / 深色与纸感混排 */
export type CardThemeMode = "dark" | "paper" | "mixed";

export const CARD_THEME_MODES: readonly CardThemeMode[] = ["dark", "paper", "mixed"];

/** 支持「自带主题」的卡片：原文摘录、金句陈述 */
export const THEMED_CARD_COMPOSITIONS = ["StatementCard", "UnderlineCard"] as const;

/** 解析单张卡的主题标记；空值 / 非法值返回 undefined（含义：没指定，跟随全局） */
export function parseCardTheme(value: unknown): CardTheme | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim().toLowerCase();
  return raw === "dark" || raw === "paper" ? raw : undefined;
}

/** 解析全局 CARD_THEME；未知值按 dark（与旧版完全一致） */
export function parseCardThemeMode(value: unknown): CardThemeMode {
  if (typeof value !== "string") return "dark";
  const raw = value.trim().toLowerCase();
  return raw === "paper" || raw === "mixed" ? raw : "dark";
}

/**
 * 全局开关决定的缺省主题（仅在卡片自己没有显式指定 theme 时生效）：
 * - dark：全部深色，和旧版一致；
 * - paper：原文摘录和陈述金句都用纸感；
 * - mixed：原文摘录用纸感、陈述金句保持深色，同一段里深浅交替。
 */
export function defaultSceneTheme(mode: CardThemeMode, compositionId: string): CardTheme | undefined {
  if (mode === "paper") {
    return (THEMED_CARD_COMPOSITIONS as readonly string[]).includes(compositionId) ? "paper" : undefined;
  }
  if (mode === "mixed") return compositionId === "UnderlineCard" ? "paper" : undefined;
  return undefined;
}

/**
 * 兜底观点卡（QuoteCard）不是分镜场景：只有 paper 模式用纸感；
 * mixed 下兜底卡保持深色（与文档一致：mixed = 原文摘录用纸感、陈述与兜底卡保持深色），dark 下不变。
 */
export function defaultQuoteTheme(mode: CardThemeMode): CardTheme | undefined {
  return mode === "paper" ? "paper" : undefined;
}

// ———————————————————————————————— 颜色工具 ————————————————————————————————

const HEX6 = /^#[0-9a-f]{6}$/i;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 把 #rrggbb 解析成 0..255 的三通道；非法返回 null */
export function parseHex(hex: string): [number, number, number] | null {
  if (!HEX6.test(hex)) return null;
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function toHex(channels: [number, number, number]): string {
  return `#${channels
    .map((c) =>
      Math.round(clamp01(c / 255) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** sRGB 线性混合：t=0 取 a，t=1 取 b */
export function mixColor(a: string, b: string, t: number): string {
  const ca = parseHex(a) ?? [255, 90, 60];
  const cb = parseHex(b) ?? [0, 0, 0];
  const k = clamp01(t);
  return toHex([ca[0] + (cb[0] - ca[0]) * k, ca[1] + (cb[1] - ca[1]) * k, ca[2] + (cb[2] - ca[2]) * k]);
}

/** WCAG 相对亮度 */
export function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x 对比度（1..21），用于单测断言纸感文字仍达标 */
export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

// ———————————————————————————————— 纸感 token ————————————————————————————————

/** 纸底渐变的三个停靠色：左上最亮、右下最深（模拟纸张受光与泛黄） */
export const PAPER_TOP = "#fbf6ec";
export const PAPER_BASE = "#f3ebd9";
export const PAPER_BOTTOM = "#e8dcc2";
/**
 * 纸感底纹（PaperBackdrop）的叠层参数：全部是静态 CSS，与 paper-backdrop.tsx 共用同一组常量。
 * 这些叠层会真实地压暗纸底——主色暖调径向渐变、信纸横线、SVG 颗粒（soft-light）、淡水印、暖棕暗角。
 * 对比度不能只按纯色 PAPER_BOTTOM 算，必须按它们叠完之后的「最暗有效底色」算（见 paperWorstCaseBackground）。
 */
export const PAPER_BACKDROP = {
  /** 左上受光处的暖调落影（主色） */
  tintTop: 0.05,
  /** 右下暖调落影（主色，最暗处取中心满不透明度） */
  tintBottom: 0.03,
  /** 信纸横线的不透明度（颜色取 inkSoft） */
  rule: 0.07,
  /** 淡水印的不透明度（颜色取 ink） */
  watermark: 0.015,
  /** 暖棕暗角不透明度（颜色 #70542c）；暗角铺满边缘、中心最淡，最坏点按满不透明度算 */
  vignette: 0.06,
  /** 颗粒叠层的整体不透明度（SVG feTurbulence 灰度噪声，soft-light 混合；最坏点取噪声最黑的 0） */
  grain: 0.12,
  /** 纸感下划线 / 划线的绘制不透明度（UnderlineCard 与 HandAnnotation 实际用的值） */
  strokeAlpha: 0.9,
  /** 暗角色 */
  vignetteRgb: [112, 84, 44] as readonly [number, number, number],
  /** 颗粒最坏点的噪声灰度（soft-light 压暗最多的一侧） */
  grainWorst: 0,
} as const;

/** 纸上的墨色：正文近黑棕、副文字中等棕灰（都满足对最坏有效底色 ≥ 4.5） */
export const PAPER_INK = "#1f1a14";
export const PAPER_INK_SOFT = "#564a3c";
/** 纸感下的目标对比度：主色 / 副文字都按 4.6 起步，给混色取整与叠层留一点余量（WCAG AA 要求 4.5） */
export const PAPER_AA_TARGET = 4.6;

export interface PaperPalette {
  /** 纸底代表色（不透明铺底用） */
  base: string;
  /** 渐变三档 */
  top: string;
  bottom: string;
  /** 正文墨色 */
  ink: string;
  /** 眉题 / 标签 / 副标题 */
  inkSoft: string;
  /** 主色在纸上加深后的值：强调词、划线、引号、小方块、分割条都用它 */
  accent: string;
  /** 横线纸的细横线 / 分割线的淡墨 */
  rule: string;
  /** 正文阴影（纸上只留极淡的暖影，不要黑色重影） */
  shadow: string;
  /** 左侧页边线 */
  marginLine: string;
}

/** 深棕墨：给主色加深时往这里混，比混纯黑更贴合纸感 */
export const PAPER_DEEP = "#2a1a10";

/** #rrggbb / [r,g,b] 统一成 0..255 通道 */
function channels(color: string | readonly [number, number, number]): [number, number, number] {
  if (typeof color === "string") return parseHex(color) ?? [0, 0, 0];
  return [color[0], color[1], color[2]];
}

/** 把半透明前景 fg（alpha 0..1）叠到不透明底色 bg 上 */
function over(
  fg: readonly [number, number, number],
  alpha: number,
  bg: [number, number, number],
): [number, number, number] {
  const a = clamp01(alpha);
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
}

/** CSS soft-light 混合公式（W3C Compositing and Blending Level 1），b / s 为 0..1 的 sRGB 通道值 */
function softLight(b: number, s: number): number {
  if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
  const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
  return b + (2 * s - 1) * (d - b);
}

/** 按 PaperBackdrop 的实际叠层顺序，把纸底最暗处（右下角）逐层合成，返回最暗有效底色 */
export function paperWorstCaseBackground(accentHex: string = PAPER_DEEP): string {
  const tint = channels(accentHex);
  let c = channels(PAPER_BOTTOM);
  c = over(tint, PAPER_BACKDROP.tintBottom, c);
  c = over(channels(PAPER_INK_SOFT), PAPER_BACKDROP.rule, c);
  const grain = PAPER_BACKDROP.grainWorst;
  c = c.map(
    (value) =>
      255 * ((1 - PAPER_BACKDROP.grain) * (value / 255) + PAPER_BACKDROP.grain * softLight(value / 255, grain)),
  ) as [number, number, number];
  c = over(channels(PAPER_INK), PAPER_BACKDROP.watermark, c);
  c = over(PAPER_BACKDROP.vignetteRgb, PAPER_BACKDROP.vignette, c);
  return toHex(c);
}

/** 纸底最亮处（左上角，受光 + 淡主色落影）的有效底色：用来验证对比度在整张纸上都达标 */
export function paperBestCaseBackground(accentHex: string = PAPER_DEEP): string {
  const tint = channels(accentHex);
  let c = channels(PAPER_TOP);
  c = over(tint, PAPER_BACKDROP.tintTop, c);
  c = over(channels(PAPER_INK_SOFT), PAPER_BACKDROP.rule, c);
  const grain = PAPER_BACKDROP.grainWorst;
  c = c.map(
    (value) =>
      255 * ((1 - PAPER_BACKDROP.grain) * (value / 255) + PAPER_BACKDROP.grain * softLight(value / 255, grain)),
  ) as [number, number, number];
  c = over(channels(PAPER_INK), PAPER_BACKDROP.watermark, c);
  c = over(PAPER_BACKDROP.vignetteRgb, PAPER_BACKDROP.vignette, c);
  return toHex(c);
}

/**
 * 对比度参考底色：默认主色下纸底叠完所有落影后的最暗有效底色（不是纯色 PAPER_BOTTOM）。
 * 保留这个导出的名字给调用方 / 测试做参考；实际主色校准请用 paperWorstCaseBackground(纸上主色)。
 */
export const PAPER_CONTRAST_REF = paperWorstCaseBackground("#74291b");

/**
 * 主色在纸上的有效对比度：文字按不透明色、下划线 / 划线按实际绘制不透明度（strokeAlpha）叠在最坏有效底色上。
 * 不够就继续往深棕墨里混——所以加深量由「主色自身作为暖调落影时压暗的底色」决定（不动点迭代）。
 */
function paperStrokeContrast(ink: string, background: string): number {
  const bg = channels(background);
  const painted = over(channels(ink), PAPER_BACKDROP.strokeAlpha, bg);
  return contrastRatio(toHex(painted), background);
}

/**
 * 把主色「按到纸上」：先看原色对最坏有效底色（PAPER_BOTTOM + 主色暖调落影 + 横线 + 颗粒 + 水印 + 暗角）
 * 够不够 4.5:1（同时要求按实际划线不透明度绘制时也 ≥ 4.5:1），不够就逐步往深棕墨里混，直到达标为止。
 * 红 #ff5a3c → 砖红、黄 #eab308 → 深赭、蓝 #3b82f6 → 靛蓝，色相仍认得出是原来那支主色。
 * 显式传入 background 时按该纯色底（不叠加任何落影）计算，便于测试 / 定制底。
 */
export function accentOnPaper(accent: string, background?: string): string {
  const raw = HEX6.test(accent) ? accent.toLowerCase() : "#ff5a3c";
  const steps = 64;
  const contrastOf = (candidate: string): number => {
    const bg = background ?? paperWorstCaseBackground(candidate);
    const painted = paperStrokeContrast(candidate, bg);
    return background ? contrastRatio(candidate, bg) : painted;
  };
  if (contrastOf(raw) >= PAPER_AA_TARGET) return raw;
  for (let step = 1; step <= steps; step++) {
    const mixed = mixColor(raw, PAPER_DEEP, step / steps);
    if (contrastOf(mixed) >= PAPER_AA_TARGET) return mixed;
  }
  return PAPER_DEEP;
}

/** 纸感调色板：给定主色得到一整套纸上 token */
export function paperPalette(accent: string = "#ff5a3c"): PaperPalette {
  const inkAccent = accentOnPaper(accent);
  return {
    base: PAPER_BASE,
    top: PAPER_TOP,
    bottom: PAPER_BOTTOM,
    ink: PAPER_INK,
    inkSoft: PAPER_INK_SOFT,
    accent: inkAccent,
    rule: rgbaFromHex(PAPER_INK_SOFT, PAPER_BACKDROP.rule),
    shadow: "rgba(74, 54, 26, 0.13)",
    marginLine: rgbaFromHex(inkAccent, 0.34),
  };
}

/** #rrggbb + alpha → rgba(...) 字符串 */
export function rgbaFromHex(hex: string, alpha: number): string {
  const rgb = parseHex(hex) ?? [0, 0, 0];
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Number(clamp01(alpha).toFixed(3))})`;
}

/**
 * 静态纸纹（内联 SVG feTurbulence 的 data URI）：只做极淡的颗粒与纤维感。
 * 完全静态、不随帧变化；tile 固定尺寸，所有卡片共用同一块纹理。
 */
export const PAPER_GRAIN_URI =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    [
      "<svg xmlns='http://www.w3.org/2000/svg' width='260' height='260'>",
      "<filter id='g' x='0' y='0' width='100%' height='100%'>",
      "<feTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' seed='17' stitchTiles='stitch'/>",
      "<feColorMatrix type='saturate' values='0'/>",
      "</filter>",
      "<rect width='260' height='260' filter='url(#g)'/>",
      "</svg>",
    ].join(""),
  );
