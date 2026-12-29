import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { CardBackdrop, OverlayPlate, exitFades, plateStartFrame, riseIn, springIn } from "./card-kit";
import { motionProfile } from "./motion-profile";
import { DIAGRAM_FONT, diagramStartFrames, withAlpha, wrapLabel, type DiagramNode } from "./diagram-common";

/**
 * 循环图卡：PPT SmartArt「循环」——3~4 个环节围成一圈，首尾相接，
 * 表达闭环 / 反复发生的过程（「降价 → 抢量 → 断货 → 再涨价」）。
 *
 * 版式：中心一个主色圆环（中心写主题词的缩写 / 小图标），四周按顺时针放节点：
 * 3 个 = 上、右下、左下；4 个 = 上、右、下、左。节点是带编号的圆角胶囊，节点之间
 * 用弧线 / 弯箭头串起来，暗示「回到起点，再来一轮」。
 * 动画：节点按 diagramAt（或固定节奏）顺时针逐个弹出，弧线随进度描出。
 */
export type CycleCardProps = {
  title?: string;
  /** 3~4 个环节，顺序即顺时针顺序 */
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

const MAX_ITEMS = 4;

/** 循环图中心到底座的半径：占画幅宽的比例 */
function ringGeometry(count: number) {
  // 节点在圆周上的角度（度）：从正上方开始，顺时针排列
  // 3 节点：-90, 30, 150；4 节点：-90, 0, 90, 180
  const start = -90;
  const step = 360 / Math.max(1, count);
  return Array.from({ length: count }, (_, i) => start + step * i);
}

export const CycleCard: React.FC<CycleCardProps> = ({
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

  const items = diagram.slice(0, MAX_ITEMS);
  const n = Math.max(1, items.length);
  const startAt = overlay && startSec > 0 ? Math.round(startSec * fps) : 0;
  const starts = diagramStartFrames(items.length, diagramAt, fps, startAt, durationInFrames);
  const beatStart = overlay && items.length > 0 ? plateStartFrame(fps, ...starts.map((f) => f / fps)) : 0;
  const startFrame = overlay ? (startSec > 0 ? startAt : beatStart) : 0;

  const plateIn = springIn(frame, fps, startFrame, "float", animationStyle);
  const titleIn = springIn(frame, fps, startFrame, "spring", animationStyle);
  const ruleIn = springIn(frame, fps, startFrame, "linear", animationStyle);
  const fade = exitFades(frame, fps, exitSec);

  const titleSize = Math.round(width * (overlay ? 0.044 : 0.052));
  const stagger = (frames: number) => (profile.style === "standard" ? frames : Math.round(frames * profile.stagger));

  // 循环图的方形画布：按画幅宽取一圈
  const ringSize = Math.round(width * (overlay ? 0.7 : 0.72));
  const radius = Math.round(ringSize * 0.34);
  const centerX = Math.round(width * 0.5);
  const centerY = Math.round(ringSize * 0.5);
  const angles = ringGeometry(n);
  const nodePadX = Math.round(width * 0.024);
  const nodePadY = Math.round(width * 0.014);
  const labelSize = Math.round(width * (overlay ? 0.028 : 0.032));
  const textSize = Math.round(labelSize * 0.82);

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
          position: "relative",
          width: "100%",
          height: ringSize + Math.round(width * 0.07),
          marginTop: Math.round(width * 0.03),
        }}
      >
        {/* 环线：主色圆环（淡），表达「闭环」 */}
        <svg
          width="100%"
          height={ringSize}
          viewBox={`0 0 ${width} ${ringSize}`}
          style={{ position: "absolute", inset: 0 }}
        >
          <circle
            cx={centerX}
            cy={centerY}
            r={radius}
            fill="none"
            stroke={accent}
            strokeWidth={Math.max(2, Math.round(width * 0.004))}
            strokeOpacity={0.55 * plateIn}
            strokeDasharray={`${Math.PI * 2 * radius}`}
            strokeDashoffset={0}
          />
          {/* 顺时针方向的小箭头：放在相邻节点之间的弧线上 */}
          {angles.map((deg, i) => {
            const next = angles[(i + 1) % angles.length]!;
            const mid = (deg + (next < deg ? next + 360 : next)) / 2;
            const rad = (mid * Math.PI) / 180;
            const x = centerX + radius * Math.cos(rad);
            const y = centerY + radius * Math.sin(rad);
            const appear = springIn(frame, fps, starts[i] ?? startFrame + stagger(i * 8), "spring", animationStyle);
            // 箭头沿圆周切线方向
            return (
              <g
                key={i}
                transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(mid + 90).toFixed(1)})`}
                opacity={appear * 0.85}
              >
                <path
                  d={`M ${-Math.round(width * 0.014)} ${-Math.round(width * 0.012)} L ${Math.round(width * 0.012)} 0 L ${-Math.round(width * 0.014)} ${Math.round(width * 0.012)}`}
                  fill="none"
                  stroke={accent}
                  strokeWidth={Math.max(2, Math.round(width * 0.0045))}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            );
          })}
        </svg>

        {/* 中心：主题圆盘 */}
        <div
          style={{
            position: "absolute",
            left: centerX - Math.round(ringSize * 0.19),
            top: centerY - Math.round(ringSize * 0.19),
            width: Math.round(ringSize * 0.38),
            height: Math.round(ringSize * 0.38),
            borderRadius: "50%",
            background: `radial-gradient(circle at 35% 30%, ${withAlpha(accent, 0.55)} 0%, ${withAlpha(accent, 0.35)} 60%, ${withAlpha(accent, 0.18)} 100%)`,
            border: `${Math.max(1, Math.round(width * 0.003))}px solid ${withAlpha(accent, 0.7)}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            opacity: plateIn,
          }}
        >
          <div
            style={{
              textAlign: "center",
              color: "#fff7f2",
              fontSize: Math.round(labelSize * 0.95),
              fontWeight: 700,
              lineHeight: 1.15,
              padding: `0 ${Math.round(width * 0.012)}px`,
            }}
          >
            {wrapLabel(title || "循环", 4)
              .slice(0, 2)
              .map((line, i) => (
                <div key={i} style={{ whiteSpace: "nowrap" }}>
                  {line}
                </div>
              ))}
          </div>
        </div>

        {/* 各环节节点：按角度放在圆周上 */}
        {items.map((item, i) => {
          const deg = angles[i]!;
          const rad = (deg * Math.PI) / 180;
          const cx = centerX + radius * Math.cos(rad);
          const cy = centerY + radius * Math.sin(rad);
          const appear = springIn(frame, fps, starts[i] ?? startFrame + stagger(i * 8), "spring", animationStyle);
          const labelLines = wrapLabel(
            item.label,
            Math.max(2, Math.floor((ringSize * 0.36) / (labelSize * 1.02))),
          ).slice(0, 2);
          return (
            <div
              key={`${item.label}-${i}`}
              style={{
                position: "absolute",
                left: cx,
                top: cy,
                transform: `translate(-50%, -50%) scale(${(0.7 + 0.3 * appear).toFixed(3)}) translateY(${(1 - appear) * 8}px)`,
                opacity: appear,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                maxWidth: Math.round(ringSize * 0.4),
                padding: `${nodePadY}px ${nodePadX}px`,
                borderRadius: Math.round(width * 0.02),
                background: `linear-gradient(160deg, ${withAlpha(accent, 0.22)} 0%, rgba(10,15,26,0.82) 100%)`,
                border: `${Math.max(1, Math.round(width * 0.0022))}px solid ${withAlpha(accent, 0.55)}`,
                boxShadow: `0 ${Math.round(width * 0.01)}px ${Math.round(width * 0.03)}px rgba(0,0,0,0.45)`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: Math.round(width * 0.008) }}>
                <div
                  style={{
                    width: Math.round(labelSize * 0.92),
                    height: Math.round(labelSize * 0.92),
                    borderRadius: "50%",
                    background: accent,
                    color: "#ffffff",
                    fontSize: Math.round(labelSize * 0.66),
                    fontWeight: 800,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  {i + 1}
                </div>
                {labelLines.map((line, li) => (
                  <div
                    key={li}
                    style={{
                      color: "#f5f7ff",
                      fontSize: labelSize,
                      fontWeight: 700,
                      lineHeight: 1.15,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {line}
                  </div>
                ))}
              </div>
              {item.text ? (
                <div
                  style={{
                    marginTop: Math.round(width * 0.006),
                    color: "rgba(245,247,255,0.78)",
                    fontSize: textSize,
                    fontWeight: 400,
                    lineHeight: 1.2,
                    textAlign: "center",
                    maxWidth: ringSize * 0.36,
                  }}
                >
                  {item.text}
                </div>
              ) : null}
            </div>
          );
        })}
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
