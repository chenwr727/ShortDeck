import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { normalizeAnnotation, type AnnotationKind } from "./annotation-kit";
import { StageBackdrop, riseIn, springIn } from "./card-kit";
import { wrapTitle } from "./text";
import { paperPalette, type CardTheme } from "./theme-kit";
import { TitleLines } from "./typography";
import { buildTitleLines } from "./typography-kit";
import { motionProfile } from "./motion-profile";

export type StatementCardProps = {
  /** 大字陈述 / 金句，一行到三行 */
  title: string;
  /** 眉题 / 补充说明 */
  subtitle?: string;
  /** 标题里要突出显示的一段文字（主色） */
  emphasis?: string;
  label?: string;
  accent?: string;
  /** 主题：缺省 / dark 保持深色光晕；paper = 浅色纸感（暖米白纸张 + 墨色题字 + 加深后的主色强调词） */
  theme?: CardTheme;
  /**
   * 强调词的手绘标注：缺省 underline（旧版手绘强调线）/ circle（手绘圈注）/ strike（手绘删除线，划掉被否定的说法）。
   * 只有标题里真的有强调词（emphasis 命中 title）时才画。
   */
  /** 缺省 underline；兼容外部直接传入的大小写 / 空白写法（如 " STRIKE "），组件内统一归一化 */
  annotation?: AnnotationKind | string;
  /** 手绘抖动的稳定种子；缺省 1，同一场景内固定 */
  annotationSeed?: number;
  /** 不画自带背景，交给 ParagraphScene 统一铺 StageBackdrop */
  bare?: boolean;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

/**
 * 全屏观点 / 金句场景：大字标题按词错峰「模糊聚焦 + 上浮」入场，强调词整段主色并带一条手绘感强调线；
 * 眉题先落位，标题清晰后强调线与副标题再补上，全部落定后保持静止。
 */
export const StatementCard: React.FC<StatementCardProps> = ({
  title,
  subtitle = "",
  emphasis = "",
  label = "观点",
  accent = "#ff5a3c",
  theme = "dark",
  annotation = "underline",
  annotationSeed = 1,
  bare = false,
  animationStyle,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();
  // 归一化只看语义：后续选笔色、传给 TitleLines 都用标准值，避免 "STRIKE" 被当成强调线却染成主色
  const annotationKind: AnnotationKind = normalizeAnnotation(annotation);
  const paper = theme === "paper";
  const palette = paper ? paperPalette(accent) : null;
  /** 纸上用加深过的主色画强调词与强调线，深色主题保持原色 */
  const accentColor = palette ? palette.accent : accent;
  /**
   * 手绘标注的笔色：强调词本身已经是主色（纸上还是加深后的主色），同色的删除线压在字上几乎看不出来。
   * 圈注只包在字外，沿用主色；删除线要「划掉」字，换成对比色——纸上用墨色（与题字同色，像真的被笔划掉），
   * 深色底用近白色（压得住主色字，读起来是明确的否定）。
   */
  const annotationInk = annotationKind === "strike" ? (palette ? palette.ink : "rgba(248,250,255,0.94)") : accentColor;

  const fontSize = Math.round(width * 0.092);
  const available = width * 0.78;
  const lines = wrapTitle(title, Math.max(6, Math.floor(available / (fontSize * 1.02))));
  const titleSize = fontSize * (lines.length >= 4 ? 0.74 : lines.length === 3 ? 0.84 : 1);
  const lineHeight = 1.36;
  const titleHeight = lines.length * titleSize * lineHeight;

  // emphasis 必须在实际折行后的标题里命中（与 TitleLines 用同一套 buildTitleLines）才染色 / 画线；
  // 直接看折行结果，带空格、跨词的重点短语不会因为原文与渲染文本的差异而漏掉，落空的 emphasis 也不会白画线
  const accentHit =
    Boolean(emphasis) && buildTitleLines(lines, emphasis).some((glyphs) => glyphs.some((glyph) => glyph.accent));
  const accentText = accentHit ? emphasis : undefined;
  // 档位：错峰缩放（4 帧 / 行的行错峰与固定延迟）；standard 下 delay 与旧值逐帧一致
  const profile = motionProfile(animationStyle);
  const stagger = profile.style === "standard" ? 4 : Math.round(4 * profile.stagger);
  const labelIn = springIn(frame, fps, 0, "linear", animationStyle);
  const ruleIn = springIn(
    frame,
    fps,
    profile.style === "standard" ? 4 + lines.length * 4 : stagger + lines.length * stagger,
    "linear",
    animationStyle,
  );
  const subtitleIn = springIn(frame, fps, Math.round(fps * 0.8), "linear", animationStyle);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: bare ? "transparent" : paper ? paperPalette(accent).base : "#080b12",
        fontFamily: FONT,
      }}
    >
      {bare ? null : <StageBackdrop accent={accent} origin="26% 24%" watermark={title} theme={theme} />}

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center",
          padding: `${Math.round(height * 0.1)}px ${Math.round(width * 0.11)}px ${Math.round(height * 0.2)}px`,
        }}
      >
        <div style={{ width: "100%", display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
          {label ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: Math.round(width * 0.018),
                marginBottom: Math.round(width * 0.04),
                ...riseIn(labelIn, 10),
              }}
            >
              <div
                style={{
                  width: Math.round(width * 0.018),
                  height: Math.round(width * 0.018),
                  backgroundColor: accentColor,
                  borderRadius: 2,
                }}
              />
              <span
                style={{
                  color: palette ? palette.inkSoft : "rgba(245,247,255,0.62)",
                  fontSize: Math.round(width * 0.028),
                  letterSpacing: "0.22em",
                  fontWeight: 500,
                }}
              >
                {label}
              </span>
            </div>
          ) : null}

          <div style={{ height: titleHeight }}>
            <TitleLines
              lines={lines}
              frame={frame}
              fps={fps}
              durationInFrames={durationInFrames}
              startFrame={Math.round(fps * 0.08)}
              accentText={accentText}
              accentColor={accentColor}
              marker={Boolean(accentText)}
              annotation={annotationKind}
              annotationSeed={annotationSeed}
              annotationColor={annotationInk}
              options={{ rise: Math.round(titleSize * 0.2), blur: Math.max(8, Math.round(titleSize * 0.075)) }}
              animationStyle={animationStyle}
              lineStyle={{
                color: palette ? palette.ink : "#ffffff",
                fontSize: titleSize,
                fontWeight: 800,
                lineHeight,
                letterSpacing: "-0.02em",
                textShadow: palette
                  ? `0 ${Math.round(width * 0.004)}px ${Math.round(width * 0.016)}px ${palette.shadow}`
                  : `0 ${Math.round(width * 0.008)}px ${Math.round(width * 0.035)}px rgba(0,0,0,0.5)`,
              }}
            />
          </div>

          <div
            style={{
              marginTop: Math.round(width * 0.038),
              height: Math.max(3, Math.round(width * 0.006)),
              width: Math.round(width * 0.14) * ruleIn,
              backgroundColor: accentColor,
              borderRadius: 99,
              opacity: ruleIn,
            }}
          />

          {subtitle ? (
            <div
              style={{
                marginTop: Math.round(width * 0.034),
                color: palette ? palette.inkSoft : "rgba(245,247,255,0.68)",
                fontSize: Math.round(width * 0.04),
                lineHeight: 1.45,
                whiteSpace: "nowrap",
                ...riseIn(subtitleIn, 14),
              }}
            >
              {subtitle}
            </div>
          ) : null}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
