import { AbsoluteFill, Sequence, useCurrentFrame, useVideoConfig } from "remotion";
import {
  groupSubtitleLines,
  highlightedSubtitleColour,
  karaokeFill,
  karaokeTimeline,
  mixHex,
  SUBTITLE_ASS_FONT_SCALE,
  SUBTITLE_RISE_LINE_EM,
  SUBTITLE_TEXT_COLOUR,
  subtitleShadowCss,
  subtitleRiseGeometry,
  subtitleRiseLayout,
  subtitleRiseProgress,
  subtitleStampStyle,
  subtitleWordStyle,
} from "./subtitle-motion";
import type { SubtitleMark } from "./subtitle-motion";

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
  /** 词级时间锚点（去标点正文字位 → 绝对秒数）；只在有词时间的字幕上出现 */
  marks?: SubtitleMark[];
};

export type SubtitleLayerProps = {
  cues: SubtitleLayerCue[];
  /** 卡片联动高亮主色（#rrggbb） */
  accent?: string;
  /** 字幕动效：off / pop（逐词弹入）/ focus（逐词虚焦聚焦）/ rise（遮罩上升）/ karaoke（卡拉 OK 填色）/ stamp（关键词盖章）；与 ASS 路径同名同义 */
  motion?: string;
  /** 动效强度档：calm / standard / lively；缺省 standard（与旧版逐帧一致） */
  animationStyle?: string;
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
const ASS_FONT_SCALE = SUBTITLE_ASS_FONT_SCALE;

/**
 * 行距基于 ASS 原始字号：libass 的基线步进约等于字号本身（实测两行块高 126px / 72 ≈ 1.75，
 * 减去单行墨迹后每行步进 ≈ 0.875 em）。这里把步进换算成相对 CSS 字号的倍数。
 */
const ASS_LINE_STEP_EM = SUBTITLE_RISE_LINE_EM;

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
 * 用 8 向 text-shadow 还原 ASS 的 Outline，再按分层参数生成带模糊的柔影（与 ASS 的低层级阴影事件同值）。
 * 不能用 -webkit-text-stroke：它是居中描边，3px 会把 72px 字的细笔画从两侧各吃掉 3px，
 * 实测填充只剩 RGB 78。libass 的 Outline 是向字形外侧扩张的，所以这里用外扩阴影。
 */
function textStyle(s: CueStyle, fontName: string, shadowColour: string) {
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

  // 分层柔影：偏移与外扩描边都是右下方向，模糊半径随 shadow 值缩放
  if (shadow > 0) layers.push(...subtitleShadowCss(shadow, shadowColour));

  return {
    fontFamily: `"${fontName}", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif`,
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    fontWeight: 400,
    letterSpacing: "0.5px",
    color: SUBTITLE_TEXT_COLOUR,
    whiteSpace: "pre",
    textShadow: layers.length > 0 ? layers.join(", ") : "none",
  };
}

const Cue: React.FC<{ cue: SubtitleLayerCue; props: SubtitleLayerProps }> = ({ cue, props: p }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = styleOf(cue, p);
  const title = cue.style === "Title";
  const highlightAccent = !title && cue.highlight && cue.highlight.length > 0 ? p.accent : undefined;
  // 动效与 ASS 路径一样只作用于正文（字幕）样式；标题样式保持静态
  const motion = title ? "off" : (p.motion ?? "off");
  // 词时间不只在动效时有用：关键词到点才变主色也靠它（与 ASS 的 applyAssHighlight 一致）
  const marks = cue.marks && cue.marks.length > 0 ? cue.marks : undefined;
  const hasHighlight = Boolean(highlightAccent && cue.highlight && cue.highlight.length > 0);
  // stamp 只盖关键词本字（标点静态），其余动效保留「标点跟随前一个词」的高亮；bounds 把过期词锚点夹回落定
  const groupedLines = groupSubtitleLines(
    cue.lines,
    marks,
    hasHighlight ? cue.highlight : undefined,
    { start: cue.start, end: cue.end },
    motion === "stamp",
  );
  const frameRelMs = (frame / Math.max(1, fps)) * 1000;
  const animated =
    motion === "pop" || motion === "focus" || motion === "rise" || motion === "karaoke" || motion === "stamp";
  // karaoke：所有词最终都会扫成主色，所以整句都用主色（无需再分关键词）
  const karaokeAccent = motion === "karaoke" && highlightAccent ? highlightAccent : undefined;
  const karaokeSpans = motion === "karaoke" ? karaokeTimeline(groupedLines, cue.start, cue.end) : null;
  /*
   * stamp：一个关键词短语可能被词时间拆成几段（如「817台」拆成「817」和「台」），
   * 整枚印章必须同一刻盖下（ASS 路径也是整个命中区间一起缩放），所以同一行里连续的命中文段
   * 共用第一段的起点时刻。
   */
  const stampOnsets: (number | undefined)[][][] = groupedLines.map((line) => {
    let runOnset: number | undefined;
    return line.map((group) =>
      group.tones.map((tone) => {
        if (!tone.hl) {
          runOnset = undefined;
          return undefined;
        }
        const own = tone.hlStart !== undefined ? tone.hlStart - cue.start : undefined;
        if (runOnset === undefined) runOnset = own;
        return runOnset;
      }),
    );
  });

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
      }}
    >
      <div style={{ width: available, textAlign: "center", ...textStyle(s, p.fontName, p.shadowColour) }}>
        {(() => {
          // 无动效、无高亮：保持原样直接输出整行文本
          if (!animated && !hasHighlight) {
            return cue.lines.map((line, i) => <div key={i}>{line}</div>);
          }
          if (motion === "rise") {
            /*
             * rise：整块文字从遮罩下方升入。只有一层 translateY，且在遮罩内部的整块文字上；
             * 遮罩本身固定不动（之前外层和内层各 translate 一次，位移翻倍、遮罩也跟着走，等于没裁）。
             * 几何与 ASS 的 \move/\clip 同式（subtitleRiseGeometry，单位脚本 px），这里乘 0.75 换成 CSS px。
             */
            const progress = subtitleRiseProgress(frame, fps, p.animationStyle);
            const geo = subtitleRiseGeometry(
              cue.lines.length,
              p.subtitleSize,
              Math.max(0, s.outline),
              Math.max(0, s.shadow),
            );
            const css = SUBTITLE_ASS_FONT_SCALE;
            const shift = geo.drop * css * (1 - progress);
            // 遮罩上下余量：上 = 落定块顶之上 0.25em + 描边；下 = 0.35em + 描边 + 阴影 + 取整余量
            const padTop = (geo.clipTopOffset - geo.lines * SUBTITLE_RISE_LINE_EM * geo.size) * css;
            const padBottom = geo.clipBottomOffset * css;
            const layout = subtitleRiseLayout(cue.lines.length, shift, s.fontSize * s.lineHeight, padTop, padBottom);
            const lines = cue.lines.map((line, i) => <div key={i}>{line}</div>);
            return (
              <div style={layout.mask}>
                <div style={layout.settled ? undefined : layout.inner}>{lines}</div>
              </div>
            );
          }
          return groupedLines.map((groups, i) => (
            <div key={i}>
              {groups.map((group, j) => {
                // 没有词时间时整行共用一个起点（相对 cue 起点 0s），与 ASS 的整句入场一致
                const relStartSec = group.start !== undefined ? group.start - cue.start : 0;
                const wordStyle = subtitleWordStyle(motion, frame, relStartSec, fps, p.animationStyle);
                return (
                  <span key={j} style={wordStyle ?? undefined}>
                    {group.tones.map((tone, k) => {
                      if (karaokeAccent) {
                        // karaoke：按该词的扫描区间把暖白线性填成主色；扫过的字由 fill === 1 直接给主色
                        const span = karaokeSpans?.[i]?.[j] ?? { from: cue.start, to: cue.end };
                        const fill = karaokeFill(frame, fps, span.from - cue.start, span.to - cue.start);
                        return (
                          <span
                            key={k}
                            style={
                              fill >= 1
                                ? { color: karaokeAccent }
                                : { color: mixHex(SUBTITLE_TEXT_COLOUR, karaokeAccent, fill) }
                            }
                          >
                            {tone.text}
                          </span>
                        );
                      }
                      if (motion === "stamp" && tone.hl && highlightAccent) {
                        // stamp：关键词盖章——念到前不可见，念到后从放大压回原尺寸显形为主色（同一关键词短语共用起点）
                        const hlRelSec = stampOnsets[i]?.[j]?.[k];
                        return (
                          <span
                            key={k}
                            style={{
                              ...subtitleStampStyle(frame, hlRelSec, fps, p.animationStyle),
                              color: highlightAccent,
                            }}
                          >
                            {tone.text}
                          </span>
                        );
                      }
                      if (!tone.hl || !highlightAccent) return <span key={k}>{tone.text}</span>;
                      const hlRelMs = tone.hlStart !== undefined ? (tone.hlStart - cue.start) * 1000 : undefined;
                      const colour = highlightedSubtitleColour(highlightAccent, frameRelMs, hlRelMs);
                      return (
                        <span key={k} style={{ color: colour }}>
                          {tone.text}
                        </span>
                      );
                    })}
                  </span>
                );
              })}
            </div>
          ));
        })()}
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
