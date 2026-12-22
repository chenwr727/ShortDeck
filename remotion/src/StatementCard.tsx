import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { StageBackdrop, riseIn, springIn } from "./card-kit";
import { wrapTitle } from "./text";

export type StatementCardProps = {
  /** 大字陈述 / 金句，一行到三行 */
  title: string;
  /** 眉题 / 补充说明 */
  subtitle?: string;
  /** 标题里要突出显示的一段文字（主色） */
  emphasis?: string;
  label?: string;
  accent?: string;
  /** 不画自带背景，交给 ParagraphScene 统一铺 StageBackdrop */
  bare?: boolean;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

/** 全屏观点 / 金句场景：大字标题逐行上浮，强调词用主色，适合替代空镜与实拍 */
export const StatementCard: React.FC<StatementCardProps> = ({
  title,
  subtitle = "",
  emphasis = "",
  label = "观点",
  accent = "#ff5a3c",
  bare = false,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();

  const fontSize = Math.round(width * 0.092);
  const available = width * 0.78;
  const lines = wrapTitle(title, Math.max(6, Math.floor(available / (fontSize * 1.02))));
  const titleSize = fontSize * (lines.length >= 4 ? 0.74 : lines.length === 3 ? 0.84 : 1);
  const lineHeight = 1.36;
  const titleHeight = lines.length * titleSize * lineHeight;

  const labelIn = springIn(frame, fps, 0, "linear");
  const ruleIn = springIn(frame, fps, 4 + lines.length * 4, "linear");
  const subtitleIn = springIn(frame, fps, 8 + lines.length * 4, "linear");

  const renderLine = (line: string) => {
    if (!emphasis) return line;
    const at = line.indexOf(emphasis);
    if (at < 0) return line;
    return (
      <>
        {line.slice(0, at)}
        <span style={{ color: accent }}>{emphasis}</span>
        {line.slice(at + emphasis.length)}
      </>
    );
  };

  return (
    <AbsoluteFill
      style={{
        backgroundColor: bare ? "transparent" : "#080b12",
        fontFamily: FONT,
      }}
    >
      {bare ? null : <StageBackdrop accent={accent} origin="26% 24%" watermark={title} />}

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
                  backgroundColor: accent,
                  borderRadius: 2,
                }}
              />
              <span
                style={{
                  color: "rgba(245,247,255,0.62)",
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
            {lines.map((line, index) => {
              const enter = springIn(frame, fps, 2 + index * 4, "float");
              return (
                <div
                  key={`${line}-${index}`}
                  style={{
                    color: "#ffffff",
                    fontSize: titleSize,
                    fontWeight: 800,
                    lineHeight,
                    letterSpacing: "-0.02em",
                    whiteSpace: "nowrap",
                    textShadow: `0 ${Math.round(width * 0.008)}px ${Math.round(width * 0.035)}px rgba(0,0,0,0.5)`,
                    ...riseIn(enter, 26),
                  }}
                >
                  {renderLine(line)}
                </div>
              );
            })}
          </div>

          <div
            style={{
              marginTop: Math.round(width * 0.038),
              height: Math.max(3, Math.round(width * 0.006)),
              width: Math.round(width * 0.14) * ruleIn,
              backgroundColor: accent,
              borderRadius: 99,
              opacity: ruleIn,
            }}
          />

          {subtitle ? (
            <div
              style={{
                marginTop: Math.round(width * 0.034),
                color: "rgba(245,247,255,0.68)",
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
