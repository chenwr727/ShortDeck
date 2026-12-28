import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { StageBackdrop } from "./card-kit";
import { fadeSpring } from "./card-kit";
import { wrapTitle } from "./text";
import { paperPalette, type CardTheme } from "./theme-kit";
import { TitleLines } from "./typography";

export type QuoteCardProps = {
  quote: string;
  label?: string;
  accent?: string;
  /** 主题：缺省 / dark 保持深色光晕；paper = 浅色纸感（由全局 CARD_THEME 的 paper / mixed 触发） */
  theme?: CardTheme;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
};

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

/**
 * 没有合适实拍素材时的兜底画面：一句核心观点 + 排版，不用错配的空镜。
 * 题字按词错峰「模糊聚焦 + 上浮」入场，取代原先整行一起淡入。
 */
export const QuoteCard: React.FC<QuoteCardProps> = ({
  quote,
  label = "观点",
  accent = "#ff5a3c",
  theme = "dark",
  animationStyle,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, durationInFrames } = useVideoConfig();
  const paper = theme === "paper";
  const palette = paper ? paperPalette(accent) : null;
  /** 纸上用加深过的主色画引号与分割条，深色主题保持原色 */
  const accentColor = palette ? palette.accent : accent;

  const fontSize = Math.round(width * 0.078);
  const available = width * 0.78;
  const lines = wrapTitle(quote, Math.max(6, Math.floor(available / (fontSize * 1.05))));
  const quoteSize = fontSize * (lines.length >= 4 ? 0.76 : lines.length === 3 ? 0.86 : 1);
  const lineHeight = 1.42;
  const quoteHeight = lines.length * quoteSize * lineHeight;

  const markIn = fadeSpring(frame, fps, 2, 20, animationStyle);
  const labelIn = fadeSpring(frame, fps, 8, 16, animationStyle);
  const lineGrow = fadeSpring(frame, fps, 8 + lines.length * 4, 18, animationStyle);

  return (
    <AbsoluteFill style={{ backgroundColor: paper ? paperPalette(accent).base : "#080b12", fontFamily: FONT }}>
      <StageBackdrop accent={accent} origin="26% 24%" watermark={quote} theme={theme} />

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center",
          padding: `0 ${Math.round(width * 0.11)}px`,
        }}
      >
        <div style={{ width: "100%", display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
          <div
            style={{
              fontFamily: 'Georgia, "Times New Roman", serif',
              fontSize: Math.round(width * 0.16),
              lineHeight: 0.8,
              color: accentColor,
              opacity: markIn * 0.9,
              transform: `scale(${0.8 + markIn * 0.2})`,
              transformOrigin: "left bottom",
              marginBottom: Math.round(width * 0.014),
            }}
          >
            &ldquo;
          </div>

          <div style={{ height: quoteHeight }}>
            <TitleLines
              lines={lines}
              frame={frame}
              fps={fps}
              durationInFrames={durationInFrames}
              startFrame={Math.round(fps * 0.08)}
              options={{ rise: Math.round(quoteSize * 0.22), blur: Math.max(8, Math.round(quoteSize * 0.08)) }}
              animationStyle={animationStyle}
              lineStyle={{
                color: palette ? palette.ink : "#f5f7ff",
                fontSize: quoteSize,
                fontWeight: 600,
                lineHeight,
                letterSpacing: "0.01em",
              }}
            />
          </div>

          <div
            style={{
              height: Math.max(3, Math.round(width * 0.005)),
              width: Math.round(width * 0.12) * lineGrow,
              backgroundColor: accentColor,
              marginTop: Math.round(width * 0.05),
              borderRadius: 99,
            }}
          />

          <div
            style={{
              marginTop: Math.round(width * 0.03),
              color: palette ? palette.inkSoft : "rgba(255,255,255,0.5)",
              fontSize: Math.round(width * 0.026),
              letterSpacing: "0.24em",
              opacity: labelIn,
            }}
          >
            {label}
          </div>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
