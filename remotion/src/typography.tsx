import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  annotationProgress,
  annotationTiming,
  normalizeAnnotation,
  resolveAnnotation,
  type AnnotationKind,
} from "./annotation-kit";
import { HandAnnotation } from "./annotation";
import {
  blurFocusStyle,
  buildTitleLines,
  sketchProgress,
  titleSchedule,
  type BlurFocusOptions,
  type TitleGlyph,
  type WordMotionStyle,
} from "./typography-kit";

export type { BlurFocusOptions, TitleGlyph, TextToken, TitleWordSchedule } from "./typography-kit";
export {
  blurFocusStyle,
  buildTitleLines,
  sketchProgress,
  splitTitleTokens,
  titleEntryEnd,
  titleSchedule,
  TITLE_ENTRY_WINDOW_RATIO,
} from "./typography-kit";

export type TitleLinesProps = {
  /** 已折好的行（wrapTitle 的结果）；行内逐词模糊聚焦，行间自然换行 */
  lines: string[];
  /** 当前局部帧（调用方已扣掉自身延迟） */
  frame: number;
  fps: number;
  /** 所在场景总时长（帧）：用来压缩入场节奏，保证清晰停留时间 */
  durationInFrames: number;
  /** 首个词的入场起点（帧）；缺省 0 */
  startFrame?: number;
  /** 强调文案：必须原样出现在 lines 拼成的文本里；可跨多个词 / 标点 */
  accentText?: string;
  accentColor?: string;
  options?: BlurFocusOptions;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
  /** 是否给强调文案画一条手绘感的强调线（主色，落笔后保持静止） */
  marker?: boolean;
  /**
   * 标注方式：缺省 underline（旧版手绘强调线，逐像素不变）；circle = 手绘圈注；
   * strike = 手绘删除线（把强调词划掉，表达「不是这个」）。marker 为 false 时一律不画。
   */
  /** 缺省 underline；兼容外部原始写法（如 " STRIKE "），组件入口统一 normalizeAnnotation */
  annotation?: AnnotationKind | string;
  /** 手绘抖动的稳定种子（同一场景固定值）；缺省 1 */
  annotationSeed?: number;
  /** 手绘标注的笔色（缺省与强调词同色）；删除线通常传对比色（纸上墨色 / 深底白色）才读得出「划掉」 */
  annotationColor?: string;
  /** 强调线的落笔起点（相对当前时间轴，缺省为全部题字落定前 4 帧） */
  markerStartFrame?: number;
  /**
   * 每行额外的容器样式（颜色、字重、阴影等由调用方传入；这里只管排版与动效）。
   * 用宽松的索引签名：web 工程会以根依赖的 csstype 编译同一份源码，与 remotion 子工程的
   * csstype 版本不同，直接标注 React.CSSProperties 会在那边报类型不兼容。
   */
  lineStyle?: Record<string, string | number | undefined>;
  /** 词元渲染钩子：可替换为 <mark> 等，缺省 span */
  renderWord?: (glyph: TitleGlyph, style: WordMotionStyle, key: string) => ReactNode;
};

/**
 * 旧版手绘强调线：一笔略微倾斜的粗线，按字符比例铺在强调词下方。
 * 保留这条渲染路径给缺省的 underline，保证升级前渲染过的画面逐像素不变；
 * 圈注 / 删除线需要知道强调词真实的像素外框，由 TitleLines 量出来后走 HandAnnotation。
 */
const MarkerStroke: React.FC<{
  color: string;
  progress: number;
  /** 行内首尾字符在该行的起止字符位置，用于对准词的两端 */
  from: number;
  to: number;
  /** 该行总字符数 */
  total: number;
  fontSize: number;
}> = ({ color, progress, from, to, total, fontSize }) => {
  if (progress <= 0) return null;
  const left = (from / Math.max(1, total)) * 100;
  const width = ((to - from) / Math.max(1, total)) * 100;
  const stroke = Math.max(3, Math.round(fontSize * 0.06));
  const visible = Math.max(0.001, progress);
  return (
    <svg
      aria-hidden
      viewBox="0 0 100 12"
      preserveAspectRatio="none"
      style={{
        position: "absolute",
        left: `${left}%`,
        width: `${Math.max(1.5, width + 1.6)}%`,
        bottom: `-${Math.round(fontSize * 0.1)}px`,
        height: Math.max(8, Math.round(fontSize * 0.2)) + "px",
        overflow: "visible",
        pointerEvents: "none",
        opacity: Math.min(1, progress * 2.2),
      }}
    >
      <path
        d="M 1.5 8.2 C 24 4.6, 52 6.4, 98.5 2.8"
        pathLength={1}
        fill="none"
        stroke={color}
        // 不用 vector-effect：它会让 dash 单位回到屏幕像素、pathLength=1 失效，画出来变成虚线
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray="1 1"
        strokeDashoffset={1 - visible}
        style={{ opacity: 0.92 }}
      />
    </svg>
  );
};

type MeasuredBox = { x: number; y: number; width: number; height: number };

/** 在 chars 里定位第 index 个字符（0 起，按码点计）所在的文本节点与 UTF-16 偏移；行内文本节点可能被逐词 span 拆开 */
function locateChar(
  nodes: { node: Text; start: number; end: number }[],
  index: number,
): { node: Text; offset: number; length: number } | null {
  for (const item of nodes) {
    if (index >= item.start && index < item.end) {
      const chars = Array.from(item.node.data);
      return {
        node: item.node,
        offset: chars.slice(0, index - item.start).join("").length,
        length: (chars[index - item.start] ?? "").length,
      };
    }
  }
  return null;
}

/**
 * 手绘圈注 / 删除线的测量层：用 DOM Range 量出强调词在当前行里真实占的像素外框（相对行容器左上角），
 * 再由 HandAnnotation 画在文字上方。CJK 字体度量、字距与粗体都由浏览器给出，不靠字符数估算；
 * 一次布局后框稳定，不会逐帧抖动。
 */
const LineAnnotation: React.FC<{
  lineEl: HTMLElement | null;
  accentStart: number;
  accentEnd: number;
  kind: AnnotationKind;
  progress: number;
  color: string;
  fontSize: number;
  seed: number;
}> = ({ lineEl, accentStart, accentEnd, kind, progress, color, fontSize, seed }) => {
  const [box, setBox] = useState<MeasuredBox | null>(null);
  useLayoutEffect(() => {
    if (!lineEl) return;
    const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
    const nodes: { node: Text; start: number; end: number }[] = [];
    let cursor = 0;
    let current: Node | null = walker.nextNode();
    while (current) {
      const text = current as Text;
      const length = Array.from(text.data).length;
      nodes.push({ node: text, start: cursor, end: cursor + length });
      cursor += length;
      current = walker.nextNode();
    }
    const from = locateChar(nodes, accentStart);
    const to = locateChar(nodes, Math.max(accentStart, accentEnd - 1));
    if (!from || !to) return;
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, Math.min(to.node.data.length, to.offset + to.length));
    const rect = range.getBoundingClientRect();
    const host = lineEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || host.width <= 0) return;
    const next: MeasuredBox = {
      x: rect.left - host.left,
      y: rect.top - host.top,
      width: rect.width,
      height: rect.height,
    };
    setBox((prev) =>
      prev &&
      Math.abs(prev.x - next.x) < 0.5 &&
      Math.abs(prev.y - next.y) < 0.5 &&
      Math.abs(prev.width - next.width) < 0.5 &&
      Math.abs(prev.height - next.height) < 0.5
        ? prev
        : next,
    );
  });
  if (!box) return null;
  return <HandAnnotation kind={kind} box={box} fontSize={fontSize} progress={progress} color={color} seed={seed} />;
};

/**
 * 题字组件：把 wrapTitle 折好的每一行渲染成逐词错峰的「模糊聚焦 + 上浮」。
 *
 * - 只由 frame 驱动：无 CSS transition、无随机数，并发渲染每帧一致；
 * - 每个词是 inline-block，保留词内空白，拼回去与原文逐字相同（单测保证）；
 * - 强调文案整段染主色，可选画一条手绘感强调线，线随词清晰后落笔；
 * - 全部落定后不再改 filter / transform，画面保持静止。
 */
export const TitleLines: React.FC<TitleLinesProps> = ({
  lines,
  frame,
  fps,
  durationInFrames,
  startFrame = 0,
  accentText,
  accentColor = "#ff5a3c",
  options,
  animationStyle,
  marker = false,
  annotation = "underline",
  annotationSeed = 1,
  annotationColor,
  markerStartFrame,
  lineStyle,
  renderWord,
}) => {
  // 渲染入口统一归一化：外部传入 " STRIKE " / "Circle" 等写法也按标准标注处理（非法值回落 underline）
  const kind = normalizeAnnotation(annotation);
  const glyphLines = buildTitleLines(lines, accentText ?? "");
  /*
   * 圈注只能圈住一行里的整段强调词：强调词被折行拆成两截时（长标题常见），
   * 单圈某一截会变成圈住半个词、读不出「圈的是这个重点」。这时退回旧版手绘强调线（每截各划一条，和以前一致）。
   * 删除线按行划是正常排法（折行的字被逐行划掉），所以不退回。
   */
  const accentLines = glyphLines.filter((glyphs) => glyphs.some((glyph) => glyph.accent)).length;
  const effectiveAnnotation: AnnotationKind = resolveAnnotation(kind, accentLines);
  // 非 underline 的标注（圈注 / 删除线）要量强调词的真实像素外框，每行一个行容器 ref
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [lineEls, setLineEls] = useState<(HTMLDivElement | null)[]>([]);
  useLayoutEffect(() => {
    setLineEls((prev) =>
      prev.length === lineRefs.current.length && prev.every((el, i) => el === lineRefs.current[i])
        ? prev
        : [...lineRefs.current],
    );
  });
  const wordCount = glyphLines.reduce((max, glyphs) => {
    let count = max;
    for (const glyph of glyphs) count = Math.max(count, glyph.slot + 1);
    return count;
  }, 0);
  const schedule = titleSchedule(wordCount, fps, { ...options, startFrame, durationInFrames, animationStyle });
  const rise = options?.rise ?? 22;
  const blur = options?.blur ?? 10;
  // 强调线起笔比最后一个词清晰落定略早，看起来像被念到 / 写完时才划上；
  // 落笔窗口统一由 annotationTiming 收进场景总时长：短场景里压短 / 提前，保证切走前已经画完。
  const lastEnd = schedule.reduce((max, slot) => Math.max(max, slot.delay + slot.duration), 0);
  const underlineOverride =
    markerStartFrame !== undefined
      ? markerStartFrame
      : startFrame > 0
        ? Math.max(startFrame, lastEnd - Math.round(fps * 0.18))
        : undefined;
  const underlineTiming = annotationTiming(
    "underline",
    lastEnd,
    fps,
    durationInFrames,
    underlineOverride,
    animationStyle,
  );
  const markerProgress = sketchProgress(frame, underlineTiming.start, underlineTiming.duration);
  const annotationTimingFor = (which: AnnotationKind) =>
    annotationTiming(which, lastEnd, fps, durationInFrames, markerStartFrame, animationStyle);
  const fontSize = typeof lineStyle?.fontSize === "number" ? lineStyle.fontSize : 96;

  return (
    <>
      {glyphLines.map((glyphs, lineIndex) => {
        const accentFrom = glyphs.findIndex((glyph) => glyph.accent);
        let accentTo = -1;
        if (accentFrom >= 0)
          for (let i = glyphs.length - 1; i >= 0; i--)
            if (glyphs[i]!.accent) {
              accentTo = i;
              break;
            }
        const totalChars = glyphs.reduce((sum, glyph) => sum + Array.from(glyph.text).length, 0);
        const fromChars = glyphs
          .slice(0, Math.max(0, accentFrom))
          .reduce((sum, g) => sum + Array.from(g.text).length, 0);
        const accentChars =
          accentFrom >= 0 && accentTo >= accentFrom
            ? glyphs.slice(accentFrom, accentTo + 1).reduce((sum, g) => sum + Array.from(g.text).length, 0)
            : 0;
        return (
          <div
            key={`line-${lineIndex}`}
            ref={(el) => {
              lineRefs.current[lineIndex] = el;
            }}
            style={{
              position: "relative",
              whiteSpace: "nowrap",
              ...(lineStyle as unknown as CSSProperties),
            }}
          >
            {glyphs.map((glyph, glyphIndex) => {
              const slot = schedule[Math.min(glyph.slot, Math.max(0, schedule.length - 1))] ?? {
                delay: startFrame,
                duration: 10,
              };
              // 传入基础 rise / blur，由 blurFocusStyle 按档位缩放幅度（standard 下原样使用）
              const style = blurFocusStyle(frame, slot, rise, blur, animationStyle);
              const key = `l${lineIndex}-g${glyphIndex}`;
              if (renderWord) return renderWord(glyph, style, key);
              return (
                <span key={key} style={{ ...style, ...(glyph.accent ? { color: accentColor } : null) }}>
                  {glyph.text}
                </span>
              );
            })}
            {marker && accentFrom >= 0 && accentTo >= accentFrom ? (
              effectiveAnnotation === "underline" ? (
                // 旧版手绘强调线：保持原渲染路径逐像素不变
                <MarkerStroke
                  color={accentColor}
                  progress={markerProgress}
                  from={fromChars}
                  to={fromChars + accentChars}
                  total={totalChars}
                  fontSize={fontSize}
                />
              ) : (
                // 圈注 / 删除线：等题字清楚后落笔，起点比最后一个词落定略晚；时长按标注类型取
                <LineAnnotation
                  lineEl={lineEls[lineIndex] ?? null}
                  accentStart={fromChars}
                  accentEnd={fromChars + accentChars}
                  kind={effectiveAnnotation}
                  progress={(() => {
                    const timing = annotationTimingFor(effectiveAnnotation);
                    return annotationProgress(frame, timing.start, timing.duration);
                  })()}
                  color={annotationColor ?? accentColor}
                  fontSize={fontSize}
                  seed={annotationSeed + lineIndex}
                />
              )
            ) : null}
          </div>
        );
      })}
    </>
  );
};

/**
 * 独立使用（非 wrapTitle 折行）的整句题字：内部直接走 splitTitleTokens，
 * 每个实词是 inline-block，放进任意宽度的容器都会自然折行。
 * 适合 Studio 里单独预览或新卡片直接传整句；主流程的标题卡用 TitleLines 走 wrapTitle 断行规则。
 */
export const TitleWords: React.FC<{
  text: string;
  frame: number;
  fps: number;
  durationInFrames: number;
  startFrame?: number;
  options?: BlurFocusOptions;
  accentText?: string;
  accentColor?: string;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
}> = ({
  text,
  frame,
  fps,
  durationInFrames,
  startFrame = 0,
  options,
  accentText,
  accentColor = "#ff5a3c",
  animationStyle,
}) => {
  const lines = text ? [text] : [];
  const glyphs = buildTitleLines(lines, accentText ?? "")[0] ?? [];
  const wordCount = glyphs.reduce((max, glyph) => Math.max(max, glyph.slot + 1), 0);
  const schedule = titleSchedule(wordCount, fps, { ...options, startFrame, durationInFrames, animationStyle });
  return (
    <span style={{ display: "inline" }}>
      {glyphs.map((glyph, index) => {
        const slot = schedule[Math.min(glyph.slot, Math.max(0, schedule.length - 1))] ?? {
          delay: startFrame,
          duration: 10,
        };
        const style = blurFocusStyle(frame, slot, options?.rise ?? 22, options?.blur ?? 10, animationStyle);
        return (
          <span key={`w-${index}`} style={{ ...style, ...(glyph.accent ? { color: accentColor } : null) }}>
            {glyph.text}
          </span>
        );
      })}
    </span>
  );
};
