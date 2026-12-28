import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { type Beat, StageBackdrop, beatReveal, riseIn, snapPx, springIn } from "./card-kit";
import { wrapPhrase } from "./text";

export type FlowCardProps = {
  title?: string;
  /** 因果 / 步骤链：按 at 秒逐条出现，最多 4 条 */
  beats?: Beat[];
  label?: string;
  accent?: string;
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
const MAX_STEPS = 4;

/** 竖向因果 / 步骤链：编号节点逐条展开，中间用主色连线与箭头串起来 */
export const FlowCard: React.FC<FlowCardProps> = ({
  title = "",
  beats = [],
  label = "",
  accent = "#ff5a3c",
  bare = false,
  animationStyle,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const steps = beats.slice(0, MAX_STEPS);

  const pad = Math.round(width * 0.09);
  const size = Math.round(width * 0.048);
  const lineHeight = 1.32;
  const badge = Math.round(size * 1.3);
  const gap = Math.round(width * 0.03);
  const rowRoom = width - pad * 2 - badge - gap;
  const perLine = Math.max(6, Math.floor(rowRoom / (size * 1.02)));

  const titleIn = springIn(frame, fps, 0, "linear", animationStyle);
  const titleSize = Math.round(width * 0.056);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: bare ? "transparent" : "#080b12",
        fontFamily: FONT,
      }}
    >
      {bare ? null : <StageBackdrop accent={accent} origin="24% 26%" watermark={title} />}

      <AbsoluteFill
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: `${Math.round(height * 0.12)}px ${pad}px ${Math.round(height * 0.22)}px`,
        }}
      >
        {title ? (
          <div
            style={{
              color: "#f5f7ff",
              fontSize: titleSize,
              fontWeight: 800,
              letterSpacing: "-0.01em",
              marginBottom: Math.round(width * 0.065),
              ...riseIn(titleIn, 16, animationStyle),
            }}
          >
            {title}
          </div>
        ) : null}

        <div style={{ display: "flex", flexDirection: "column", alignItems: "stretch" }}>
          {steps.map((step, index) => {
            const { open, text } = beatReveal(frame, fps, step.at, "float", animationStyle);
            const lines = wrapPhrase(step.text, perLine);
            const textHeight = Math.ceil(lines.length * size * lineHeight);
            const rowHeight = Math.max(badge, textHeight) + Math.round(size * 0.26);
            const connector = index === 0 ? 0 : Math.round(size * 0.85);
            const blockHeight = connector + rowHeight;
            return (
              <div
                key={`${step.text}-${index}`}
                style={{ height: snapPx(blockHeight * open), overflow: open >= 1 ? "visible" : "hidden" }}
              >
                {index > 0 ? (
                  <div
                    style={{
                      height: connector,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      width: badge,
                    }}
                  >
                    <div
                      style={{
                        flex: 1,
                        width: 2,
                        background: `linear-gradient(to bottom, ${accent}44, ${accent})`,
                      }}
                    />
                    <svg
                      width={Math.round(badge * 0.42)}
                      height={Math.round(badge * 0.3)}
                      viewBox="0 0 12 8"
                      style={{ display: "block" }}
                    >
                      <path
                        d="M1 1l5 5 5-5"
                        fill="none"
                        stroke={accent}
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </div>
                ) : null}
                <div
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap,
                    paddingTop: Math.round(size * 0.13),
                    paddingBottom: Math.round(size * 0.13),
                    opacity: text,
                    transform: `translate(${snapPx((1 - text) * -6)}px, ${snapPx((1 - text) * 10)}px)`,
                  }}
                >
                  <div
                    style={{
                      width: badge,
                      height: badge,
                      borderRadius: "50%",
                      border: `${Math.max(2, Math.round(width * 0.0022))}px solid ${accent}`,
                      backgroundColor: `${accent}1c`,
                      color: accent,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: Math.round(size * 0.64),
                      fontWeight: 700,
                      flexShrink: 0,
                      lineHeight: 1,
                    }}
                  >
                    {index + 1}
                  </div>
                  <div style={{ flex: 1, minWidth: 0, paddingTop: Math.round((badge - size * lineHeight) / 2) }}>
                    {lines.map((line, lineIndex) => (
                      <div
                        key={lineIndex}
                        style={{
                          color: "rgba(245,247,255,0.95)",
                          fontSize: size,
                          fontWeight: 600,
                          lineHeight,
                          letterSpacing: "-0.01em",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {line}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {label ? (
          <div
            style={{
              marginTop: Math.round(width * 0.06),
              color: "rgba(255,255,255,0.45)",
              fontSize: Math.round(width * 0.026),
              letterSpacing: "0.24em",
              opacity: titleIn,
            }}
          >
            {label}
          </div>
        ) : null}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
