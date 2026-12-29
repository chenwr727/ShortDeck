import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { CardBackdrop, OverlayPlate, exitFades, plateStartFrame, riseIn, snapPx, springIn } from "./card-kit";
import { motionProfile } from "./motion-profile";
import { DIAGRAM_FONT, diagramStartFrames, withAlpha, wrapLabel, type DiagramNode } from "./diagram-common";

/**
 * 转化漏斗卡：PPT 里最常见的 SmartArt「漏斗」——3~5 级从上往下逐层收窄，
 * 每一级是这一段（或者这个筛选环节）留下来的量。适合「询盘 121 家 → 问过 51 家 →
 * 接单 28 家」这种层层筛掉的结构。
 *
 * 版式：居中的梯形漏斗。每一级是「上沿宽、下沿窄」的等腰梯形（用 CSS clip-path），
 * 宽度按层级线性收窄（第 i 级的底宽 = 下一级的顶宽，视觉上连成一体）。阶段名放在
 * 梯形内部（第一级最宽，后面字号随宽度收缩）；说明 / 数量若放不下就移到该级右侧的
 * 小注（带同色圆点），不硬塞在窄梯形里。
 *
 * 动画：梯形逐级展开（宽 / 高由 0 到目标），节点按 diagramAt 或固定节奏点亮；
 * 最后一级落定时加一圈主色柔光，强调「转化落点」。
 */
export type FunnelCardProps = {
  title?: string;
  /** 3~5 级，顺序即从上到下的漏斗层级 */
  diagram?: DiagramNode[];
  /** 每一级的点亮秒数（相对本卡上屏）；null / 缺省按固定节奏铺开 */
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

const MAX_LEVELS = 5;

export const FunnelCard: React.FC<FunnelCardProps> = ({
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

  const levels = diagram.slice(0, MAX_LEVELS);
  const startAt = overlay && startSec > 0 ? Math.round(startSec * fps) : 0;
  const starts = diagramStartFrames(levels.length, diagramAt, fps, startAt, durationInFrames);
  const beatStart = overlay && levels.length > 0 ? plateStartFrame(fps, ...starts.map((f) => f / fps)) : 0;
  const startFrame = overlay ? (startSec > 0 ? startAt : beatStart) : 0;
  const plateIn = springIn(frame, fps, startFrame, "float", animationStyle);
  const titleIn = springIn(frame, fps, startFrame, "spring", animationStyle);
  const ruleIn = springIn(frame, fps, startFrame, "linear", animationStyle);
  const fade = exitFades(frame, fps, exitSec);

  const titleSize = Math.round(width * (overlay ? 0.046 : 0.054));

  // 漏斗几何：顶宽按画幅宽 0.66，逐级线性收窄到最下一级的 0.26；级高随级数缩放
  const funnelTop = Math.round(width * (overlay ? 0.6 : 0.68));
  const funnelBottom = Math.round(width * (overlay ? 0.22 : 0.26));
  const n = Math.max(1, levels.length);
  const gapY = Math.round(width * 0.006);
  const rowH = Math.round(height * (overlay ? 0.085 : 0.08) * (n >= 5 ? 0.82 : 1));
  const levelWidth = (i: number): { top: number; bottom: number } => {
    if (n <= 1) return { top: funnelTop, bottom: Math.round((funnelTop + funnelBottom) / 2) };
    /* 每级的上沿 = 上一级的下沿（首级用 funnelTop），下沿再窄一档 —— 叠起来才是一个连续的漏斗 */
    const step = (funnelTop - funnelBottom) / n;
    const topW = funnelTop - step * i;
    const bottomW = i === n - 1 ? funnelBottom : funnelTop - step * (i + 1);
    return { top: Math.round(topW), bottom: Math.round(bottomW) };
  };
  const stagger = (frames: number) => (profile.style === "standard" ? frames : Math.round(frames * profile.stagger));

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

      {/* 漏斗主体 */}
      <div
        style={{
          marginTop: Math.round(width * 0.045),
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
        }}
      >
        {levels.map((level, i) => {
          const w = levelWidth(i);
          const appear = springIn(frame, fps, starts[i] ?? startFrame + stagger(i * 8), "spring", animationStyle);
          const isLast = i === n - 1;
          // 点亮时带一圈主色柔光（最后一级最亮），强调「筛到这里」的落点
          const glow = isLast ? Math.max(0, appear - 0.6) / 0.4 : appear * 0.35;
          const labelSize = Math.round(width * (overlay ? 0.03 : 0.034) * (i >= n - 2 ? 0.88 : 1));
          const innerW = Math.min(w.top, w.bottom) - Math.round(width * 0.05);
          const labelMax = Math.max(2, Math.floor(innerW / (labelSize * 1.02)));
          const labelLines = wrapLabel(level.label, labelMax);
          // 梯形：上窄下宽 = 下沿收窄；用 clip-path 画等腰梯形
          const inset = Math.max(0, Math.round((w.top - w.bottom) / 2));
          return (
            <div
              key={`${level.label}-${i}`}
              style={{
                position: "relative",
                width: "100%",
                height: rowH,
                marginTop: i === 0 ? 0 : gapY,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                opacity: appear,
              }}
            >
              {/* 梯形本体 */}
              <div
                style={{
                  position: "absolute",
                  left: "50%",
                  top: 0,
                  height: "100%",
                  width: Math.max(8, w.top * appear),
                  marginLeft: -Math.max(8, w.top * appear) / 2,
                  background: isLast
                    ? `linear-gradient(135deg, ${accent} 0%, ${withAlpha(accent, 0.72)} 100%)`
                    : `linear-gradient(135deg, ${withAlpha(accent, 0.85)} 0%, ${withAlpha(accent, 0.45)} 100%)`,
                  /* 上沿宽 w.top，下沿收窄到 w.bottom：用 clip-path 把下角向内切掉 inset */
                  clipPath: `polygon(0 0, 100% 0, ${100 - (inset / Math.max(1, w.top)) * 100}% 100%, ${(inset / Math.max(1, w.top)) * 100}% 100%)`,
                  borderRadius: Math.round(width * 0.012),
                  boxShadow: `0 0 ${Math.round(width * 0.03 * glow)}px ${withAlpha(accent, 0.7 * glow)}`,
                }}
              />
              {/* 级内文字：阶段名（自动折行，最多两行），说明 / 数量放梯形下方一行小字 */}
              <div
                style={{
                  position: "relative",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: Math.round(width * 0.006),
                  paddingTop: 0,
                  transform: `translateY(${snapPx((1 - appear) * 10)}px)`,
                }}
              >
                {labelLines.slice(0, 2).map((line, li) => (
                  <div
                    key={li}
                    style={{
                      color: isLast ? "#ffffff" : "#fff7f2",
                      fontSize: labelSize,
                      fontWeight: 700,
                      lineHeight: 1.15,
                      letterSpacing: "0.02em",
                      whiteSpace: "nowrap",
                      textShadow: `0 1px 2px rgba(0,0,0,0.35)`,
                    }}
                  >
                    {line}
                  </div>
                ))}
                {level.text ? (
                  <div
                    style={{
                      color: isLast ? "rgba(255,255,255,0.92)" : "rgba(255,255,255,0.8)",
                      fontSize: Math.round(labelSize * 0.82),
                      fontWeight: 500,
                      lineHeight: 1.2,
                      whiteSpace: "nowrap",
                      opacity: 0.4 + appear * 0.6,
                    }}
                  >
                    {level.text}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
        {/* 底部出口：一条主色向下箭头，暗示「往下漏」的流向 */}
        <div
          style={{
            marginTop: Math.round(width * 0.012),
            width: Math.round(width * 0.03),
            height: Math.round(width * 0.03),
            borderRight: `${Math.max(2, Math.round(width * 0.005))}px solid ${accent}`,
            borderBottom: `${Math.max(2, Math.round(width * 0.005))}px solid ${accent}`,
            transform: "rotate(45deg)",
            opacity: plateIn * 0.8,
          }}
        />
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
