import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { CardBackdrop, OverlayPlate, exitFades, plateStartFrame, riseIn, snapPx, springIn } from "./card-kit";
import { motionProfile } from "./motion-profile";
import { DIAGRAM_FONT, diagramStartFrames, withAlpha, wrapLabel, type DiagramNode } from "./diagram-common";

/**
 * 四象限矩阵卡：PPT SmartArt「矩阵」——2×2 四格，用于按两个维度分类 / 归因。
 * 模型按「左上、右上、左下、右下」的顺序给 4 个节点（每格 label 是格名，text 是说明）。
 *
 * 版式：一个圆角方阵，两条十字分割线把画布分成四个象限（左上带主色高亮，默认第一格
 * 是模型认为最该先看的格）。每格左上角有编号圆点，格名用粗体，说明用细一档的字。
 * 动画：四格按 diagramAt（或固定节奏）依次亮起，各自带主色柔光边框脉冲一下再落定。
 */
export type MatrixCardProps = {
  title?: string;
  /** 固定 4 格，顺序：左上 → 右上 → 左下 → 右下 */
  diagram?: DiagramNode[];
  diagramAt?: (number | null)[];
  label?: string;
  accent?: string;
  bgImage?: string;
  transparent?: boolean;
  exitSec?: number;
  startSec?: number;
  bare?: boolean;
  animationStyle?: string;
  compact?: boolean;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

const CELLS = 4;

export const MatrixCard: React.FC<MatrixCardProps> = ({
  title = "",
  diagram = [],
  diagramAt,
  label = "",
  accent = "#ff5a3c",
  bgImage,
  transparent = false,
  exitSec,
  startSec = 0,
  bare = false,
  animationStyle,
  compact = false,
  width,
  height,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const overlay = Boolean(bgImage) || transparent;
  const profile = motionProfile(animationStyle);

  const cells = diagram.slice(0, CELLS);
  const startAt = overlay && startSec > 0 ? Math.round(startSec * fps) : 0;
  const starts = diagramStartFrames(cells.length, diagramAt, fps, startAt, durationInFrames);
  const beatStart = overlay && cells.length > 0 ? plateStartFrame(fps, ...starts.map((f) => f / fps)) : 0;
  const startFrame = overlay ? (startSec > 0 ? startAt : beatStart) : 0;

  const plateIn = springIn(frame, fps, startFrame, "float", animationStyle);
  const titleIn = springIn(frame, fps, startFrame, "spring", animationStyle);
  const ruleIn = springIn(frame, fps, startFrame, "linear", animationStyle);
  const fade = exitFades(frame, fps, exitSec);

  const titleSize = Math.round(width * (overlay ? 0.044 : 0.052));
  const stagger = (frames: number) => (profile.style === "standard" ? frames : Math.round(frames * profile.stagger));

  const gap = Math.round(width * 0.018);
  const cellW = Math.round((width - Math.round(width * 0.075) * 3 - gap) / 2);
  const cellH = Math.round(cellW * (overlay ? 0.74 : 0.7));
  const cellLabel = Math.round(width * (overlay ? 0.034 : 0.038));
  const cellText = Math.round(cellLabel * 0.8);

  const body = (
    <>
      {title ? (
        <div
          style={{
            color: "#f5f7ff",
            fontSize: titleSize,
            fontWeight: 700,
            lineHeight: 1.25,
            ...riseIn(titleIn, 16, animationStyle),
          }}
        >
          {title}
        </div>
      ) : null}
      <div
        style={{
          marginTop: Math.round(width * 0.024),
          height: Math.max(3, Math.round(width * 0.005)),
          width: Math.round(width * 0.1) * ruleIn,
          borderRadius: 99,
          backgroundColor: accent,
          opacity: ruleIn,
        }}
      />
      <div
        style={{
          marginTop: Math.round(width * 0.045),
          display: "flex",
          flexDirection: "column",
          gap,
          width: cellW * 2 + gap,
        }}
      >
        {[0, 1].map((row) => (
          <div key={row} style={{ display: "flex", gap }}>
            {[0, 1].map((col) => {
              const index = row * 2 + col;
              const cell = cells[index];
              const appear = springIn(
                frame,
                fps,
                starts[index] ?? startFrame + stagger(index * 8),
                "spring",
                animationStyle,
              );
              const isLead = index === 0;
              return (
                <div
                  key={index}
                  style={{
                    position: "relative",
                    width: cellW,
                    height: cellH,
                    borderRadius: Math.round(width * 0.03),
                    background: isLead
                      ? `linear-gradient(150deg, ${withAlpha(accent, 0.3)} 0%, ${withAlpha(accent, 0.12)} 100%)`
                      : `linear-gradient(150deg, ${withAlpha(accent, 0.1)} 0%, rgba(10,15,26,0.72) 100%)`,
                    border: `${Math.max(1, Math.round(width * 0.0022))}px solid ${withAlpha(accent, isLead ? 0.8 : 0.35)}`,
                    boxShadow: `0 0 ${Math.round(width * 0.03 * appear)}px ${withAlpha(accent, 0.5 * appear)}`,
                    padding: Math.round(width * 0.032),
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "center",
                    opacity: appear,
                    transform: `translateY(${snapPx((1 - appear) * 14)}px)`,
                  }}
                >
                  {cell ? (
                    <>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: Math.round(width * 0.012),
                          marginBottom: Math.round(width * 0.014),
                        }}
                      >
                        <div
                          style={{
                            width: Math.round(cellLabel * 0.84),
                            height: Math.round(cellLabel * 0.84),
                            borderRadius: "50%",
                            background: isLead ? accent : withAlpha(accent, 0.72),
                            color: "#ffffff",
                            fontSize: Math.round(cellLabel * 0.6),
                            fontWeight: 800,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          {index + 1}
                        </div>
                        {wrapLabel(
                          cell.label,
                          Math.max(2, Math.floor((cellW - Math.round(width * 0.11)) / (cellLabel * 1.02))),
                        )
                          .slice(0, 1)
                          .map((line, li) => (
                            <div
                              key={li}
                              style={{
                                color: "#f5f7ff",
                                fontSize: cellLabel,
                                fontWeight: 700,
                                lineHeight: 1.15,
                                whiteSpace: "nowrap",
                              }}
                            >
                              {line}
                            </div>
                          ))}
                      </div>
                      {cell.text
                        ? wrapLabel(
                            cell.text,
                            Math.max(2, Math.floor((cellW - Math.round(width * 0.064)) / (cellText * 1.02))),
                          )
                            .slice(0, 3)
                            .map((line, li) => (
                              <div
                                key={li}
                                style={{
                                  color: "rgba(245,247,255,0.82)",
                                  fontSize: cellText,
                                  fontWeight: 400,
                                  lineHeight: 1.3,
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {line}
                              </div>
                            ))
                        : null}
                    </>
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );

  return (
    <AbsoluteFill
      style={{ fontFamily: DIAGRAM_FONT, backgroundColor: transparent || bare ? "transparent" : undefined }}
    >
      {overlay ? (
        <>
          {bgImage && !transparent ? (
            <AbsoluteFill
              style={{
                backgroundImage: `url(${bgImage})`,
                backgroundSize: "cover",
                backgroundPosition: "center",
              }}
            />
          ) : null}
          <OverlayPlate
            accent={accent}
            progress={plateIn}
            exit={fade}
            width={width}
            height={height}
            label={label}
            animationStyle={animationStyle}
            compact={compact}
          >
            {body}
          </OverlayPlate>
        </>
      ) : (
        <>
          {bare ? null : <CardBackdrop accent={accent} origin="22% 30%" watermark={title} />}
          <AbsoluteFill
            style={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              padding: `${Math.round(height * 0.16)}px ${Math.round(width * 0.1)}px ${Math.round(height * 0.22)}px`,
            }}
          >
            {body}
          </AbsoluteFill>
          {label ? (
            <div
              style={{
                position: "absolute",
                left: Math.round(width * 0.1),
                bottom: Math.round(height * 0.12),
                color: "rgba(255,255,255,0.45)",
                fontSize: Math.round(width * 0.026),
                letterSpacing: "0.24em",
                opacity: ruleIn,
              }}
            >
              {label}
            </div>
          ) : null}
        </>
      )}
    </AbsoluteFill>
  );
};
