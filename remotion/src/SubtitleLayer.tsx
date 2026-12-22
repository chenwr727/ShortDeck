import { AbsoluteFill, Easing, Sequence, interpolate, useCurrentFrame, useVideoConfig } from "remotion";

/**
 * 一条已折好的字幕。
 * lines 由后端用 libass 的折行规则算好后传进来，这里不再重排，
 * 否则两套折行算法永远对不齐。
 */
export type SubtitleLayerCue = {
  lines: string[];
  start: number;
  end: number;
  style: "Subtitle" | "Title";
  /** 与卡片要点联动的待高亮关键词 */
  highlight?: string[];
};

export type SubtitleLayerProps = {
  cues: SubtitleLayerCue[];
  /** 卡片联动高亮主色（#rrggbb） */
  accent?: string;
  /** 字幕动效：off / pop（整条 cue 弹入） */
  motion?: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  /** 与 ASS 同名参数一一对应，单位都是脚本像素 */
  fontName: string;
  subtitleSize: number;
  titleSize: number;
  subtitleMarginV: number;
  titleMarginV: number;
  marginL: number;
  marginR: number;
  subtitleOutline: number;
  titleOutline: number;
  subtitleShadow: number;
  titleShadow: number;
  shadowColour: string;
};

/**
 * 背景必须透明，AbsoluteFill 默认是黑底，不改会盖住整条视频。
 * 样式一律写成内联对象字面量：显式标注 React.CSSProperties 会在 web 端编译时
 * 撞上根目录与 remotion/ 两套 csstype 版本（columnRuleStyle 不兼容）。
 */
const CLEAR = { backgroundColor: "transparent" } as const;

/**
 * libass 与 CSS 的 Fontsize 语义不同：ASS 的 72 号字，汉字墨迹只有 54px 宽（0.750 倍），
 * CSS 的 72px 则接近全角 72px。实测该比例在 40~128 号区间恒定，故直接线性换算。
 * 不换算的话整片字幕会宽出约 1.33 倍，直接溢出画面。
 */
const ASS_FONT_SCALE = 0.75;

/**
 * 行距基于 ASS 原始字号：libass 的基线步进约等于字号本身（实测两行块高 126px / 72 ≈ 1.75，
 * 减去单行墨迹后每行步进 ≈ 0.875 em）。这里把步进换算成相对 CSS 字号的倍数。
 */
const ASS_LINE_STEP_EM = 1.17;

type CueStyle = {
  /** 已换算成 CSS 像素的字号 */
  fontSize: number;
  /** 行高，相对 fontSize 的倍数 */
  lineHeight: number;
  outline: number;
  shadow: number;
};

function styleOf(cue: SubtitleLayerCue, p: SubtitleLayerProps): CueStyle {
  const size = cue.style === "Title" ? p.titleSize : p.subtitleSize;
  const scaled = size * ASS_FONT_SCALE;
  const common = { fontSize: scaled, lineHeight: (size * ASS_LINE_STEP_EM) / scaled };
  return cue.style === "Title"
    ? { ...common, outline: p.titleOutline, shadow: p.titleShadow }
    : { ...common, outline: p.subtitleOutline, shadow: p.subtitleShadow };
}

/**
 * 用 8 向 text-shadow 还原 ASS 的 Outline/Shadow。
 * 不能用 -webkit-text-stroke：它是居中描边，3px 会把 72px 字的细笔画从两侧各吃掉 3px，
 * 实测白色填充只剩 RGB 78。libass 的 Outline 是向字形外侧扩张的，所以这里用外扩阴影。
 */
function textStyle(s: CueStyle, fontName: string) {
  const stroke = Math.max(0, s.outline);
  const shadow = Math.max(0, s.shadow);
  const layers: string[] = [];

  if (stroke > 0) {
    // 主方向 + 对角，凑出近似圆形的外扩
    const dirs = [
      [0, -1],
      [0, 1],
      [-1, 0],
      [1, 0],
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const;
    const diag = stroke * 0.707;
    for (const [dx, dy] of dirs) {
      const r = dx !== 0 && dy !== 0 ? diag : stroke;
      layers.push(`${(dx * r).toFixed(2)}px ${(dy * r).toFixed(2)}px 0 #000000`);
    }
  }

  // ASS 的 Shadow 是整体右下的实心投影
  if (shadow > 0) layers.push(`${shadow}px ${shadow}px 0 rgba(0, 0, 0, 0.5)`);

  return {
    fontFamily: `"${fontName}", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif`,
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    fontWeight: 400,
    letterSpacing: "0.5px",
    color: "#ffffff",
    whiteSpace: "pre",
    textShadow: layers.length > 0 ? layers.join(", ") : "none",
  };
}

/** 与服务端 subtitle.ts 的 MARK_SKIP 一致：标点空白不参与关键词匹配 */
const HIGHLIGHT_SKIP = /[\s，,。.！!？?；;：:、“”‘’"'（）()《》〈〉【】…—\-·~\\]/;

/** 逐行算出关键词命中区间（忽略标点空白，允许跨行命中） */
function highlightRangesByLine(lines: string[], patterns: string[]): { start: number; end: number }[][] {
  const charsByLine = lines.map((line) => Array.from(line));
  const positions: { line: number; col: number }[] = [];
  let normalized = "";
  charsByLine.forEach((chars, line) => {
    chars.forEach((ch, col) => {
      if (HIGHLIGHT_SKIP.test(ch)) return;
      normalized += ch;
      positions.push({ line, col });
    });
  });

  const ranges = charsByLine.map(() => [] as { start: number; end: number }[]);
  for (const pattern of patterns) {
    const needle = Array.from(pattern)
      .filter((ch) => !HIGHLIGHT_SKIP.test(ch))
      .join("");
    if (needle.length < 2) continue;
    let from = 0;
    while (from <= normalized.length - needle.length) {
      const at = normalized.indexOf(needle, from);
      if (at < 0) break;
      const first = positions[at];
      const after = positions[at + needle.length - 1];
      if (first && after) {
        for (let line = first.line; line <= after.line; line++) {
          const start = line === first.line ? first.col : 0;
          const end = line === after.line ? after.col + 1 : charsByLine[line]!.length;
          if (end > start) ranges[line]!.push({ start, end });
        }
      }
      from = at + needle.length;
    }
  }

  return ranges.map((list) => {
    list.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: { start: number; end: number }[] = [];
    for (const range of list) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
      else merged.push({ ...range });
    }
    return merged;
  });
}

const Cue: React.FC<{ cue: SubtitleLayerCue; props: SubtitleLayerProps }> = ({ cue, props: p }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = styleOf(cue, p);
  const title = cue.style === "Title";
  const highlightAccent = !title && cue.highlight && cue.highlight.length > 0 ? p.accent : undefined;
  const rangesByLine = highlightAccent ? highlightRangesByLine(cue.lines, cue.highlight ?? []) : null;
  const pop = p.motion === "pop";
  const popIn = pop
    ? interpolate(frame, [0, Math.max(1, Math.round(0.16 * fps))], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.out(Easing.cubic),
      })
    : 1;

  // Alignment 2 = 底边居中，MarginV 是文字块底边到画面底边的距离
  // Alignment 5 = 顶边居中，MarginV 换成到顶边的距离
  const position = title ? { top: p.titleMarginV, bottom: undefined } : { bottom: p.subtitleMarginV, top: undefined };

  // 横向只用 MarginL/R 限制换行区宽度，文字块本身按整幅画面居中；
  // 若把 left/right 直接设成边距，文字会整体偏移，实测偏了 109px
  const available = p.width - p.marginL - p.marginR;

  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        width: p.width,
        display: "flex",
        justifyContent: "center",
        alignItems: title ? "flex-start" : "flex-end",
        ...position,
        ...(pop
          ? {
              opacity: popIn,
              transform: `scale(${(0.92 + 0.08 * popIn).toFixed(4)})`,
              transformOrigin: title ? "center top" : "center bottom",
            }
          : {}),
      }}
    >
      <div style={{ width: available, textAlign: "center", ...textStyle(s, p.fontName) }}>
        {cue.lines.map((line, i) => {
          const ranges = rangesByLine?.[i];
          if (!highlightAccent || !ranges || ranges.length === 0) return <div key={i}>{line}</div>;
          const chars = Array.from(line);
          const segments: { text: string; hl: boolean }[] = [];
          let cursor = 0;
          for (const range of ranges) {
            const start = Math.max(cursor, Math.min(chars.length, range.start));
            const end = Math.max(start, Math.min(chars.length, range.end));
            if (start > cursor) segments.push({ text: chars.slice(cursor, start).join(""), hl: false });
            if (end > start) segments.push({ text: chars.slice(start, end).join(""), hl: true });
            cursor = end;
          }
          if (cursor < chars.length) segments.push({ text: chars.slice(cursor).join(""), hl: false });
          return (
            <div key={i}>
              {segments.map((segment, j) =>
                segment.hl ? (
                  <span key={j} style={{ color: highlightAccent }}>
                    {segment.text}
                  </span>
                ) : (
                  <span key={j}>{segment.text}</span>
                ),
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/**
 * 整片字幕叠一层透明视频，合流时用 overlay 贴到成片上。
 * 每条 cue 独立成 Sequence，时间轴与 ASS 的 Dialogue 行等价。
 */
export const SubtitleLayer: React.FC<SubtitleLayerProps> = (p) => {
  const { fps } = useVideoConfig();

  return (
    <AbsoluteFill style={CLEAR}>
      {p.cues.map((cue, index) => {
        const from = Math.max(0, Math.round(cue.start * fps));
        const to = Math.max(from + 1, Math.round(cue.end * fps));
        if (from >= p.durationInFrames) return null;
        return (
          <Sequence key={index} from={from} durationInFrames={Math.min(to - from, p.durationInFrames - from)}>
            <Cue cue={cue} props={p} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
