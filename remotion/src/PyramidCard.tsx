import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { CardBackdrop, OverlayPlate, exitFades, plateStartFrame, riseIn, snapPx, springIn } from "./card-kit";
import { motionProfile } from "./motion-profile";
import { DIAGRAM_FONT, diagramStartFrames, withAlpha, wrapLabel, type DiagramNode } from "./diagram-common";

/**
 * 金字塔卡：PPT SmartArt「金字塔」——3~4 层从塔尖到底座逐层变宽。
 * 模型按「从顶到底」给节点（最抽象 / 最高的结论在顶，最具体的底座在下）。
 * 适合层级 / 需求层次 / 结构占比这类「底座托着上层」的表达。
 *
 * 版式：居中的等腰梯形金字塔，顶层最窄、底层最宽；每层内部放层级名，
 * 说明放在该层左右两侧的对应位置（放不下就省说明，层级名优先）。
 * 动画：从顶层往下逐层展开（clip-path 高度 / 宽度由 0 到目标），配主色柔光。
 */
export type PyramidCardProps = {
  title?: string;
  /** 3~4 层，顺序从塔尖到塔底（模型给顺序即视觉顺序） */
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

const MAX_LEVELS = 4;

export const PyramidCard: React.FC<PyramidCardProps> = ({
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
  const n = Math.max(1, levels.length);
  const startAt = overlay && startSec > 0 ? Math.round(startSec * fps) : 0;
  const starts = diagramStartFrames(levels.length, diagramAt, fps, startAt, durationInFrames);
  const beatStart = overlay && levels.length > 0 ? plateStartFrame(fps, ...starts.map((f) => f / fps)) : 0;
  const startFrame = overlay ? (startSec > 0 ? startAt : beatStart) : 0;

  const plateIn = springIn(frame, fps, startFrame, "float", animationStyle);
  const titleIn = springIn(frame, fps, startFrame, "spring", animationStyle);
  const ruleIn = springIn(frame, fps, startFrame, "linear", animationStyle);
  const fade = exitFades(frame, fps, exitSec);

  const titleSize = Math.round(width * (overlay ? 0.046 : 0.054));
  const stagger = (frames: number) => (profile.style === "standard" ? frames : Math.round(frames * profile.stagger));

  // 金字塔几何：底宽 0.62W，顶宽 0.2W，逐层线性变宽；层高按层数缩放
  const baseW = Math.round(width * (overlay ? 0.62 : 0.68));
  const topW = Math.round(width * (overlay ? 0.2 : 0.22));
  /** 最顶层上沿的宽度：只有下一层的一半左右，视觉上收成塔尖 */
  const tipW = Math.round(topW * 0.42);
  const rowH = Math.round(height * (overlay ? 0.09 : 0.085) * (n >= 4 ? 0.86 : 1));
  const gapY = Math.round(width * 0.012);
  const layerWidth = (i: number) => Math.round(topW + ((baseW - topW) * (i + 1)) / n);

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
          alignItems: "center",
        }}
      >
        {levels.map((level, i) => {
          const w = layerWidth(i);
          const appear = springIn(frame, fps, starts[i] ?? startFrame + stagger(i * 8), "spring", animationStyle);
          const isTop = i === 0;
          const isBottom = i === n - 1;
          const labelSize = Math.round(width * (overlay ? 0.03 : 0.034) * (i >= n - 1 ? 0.92 : 1));
          const innerW = Math.max(40, w - Math.round(width * 0.05));
          const labelMax = Math.max(2, Math.floor(innerW / (labelSize * 1.02)));
          const labelLines = wrapLabel(level.label, labelMax);
          // 统一用梯形：上宽下窄（顶层最窄，越往下越宽）——每层画成「上窄下宽」，相邻层对齐
          return (
            <div
              key={`${level.label}-${i}`}
              style={{
                position: "relative",
                width: baseW,
                height: rowH,
                marginTop: i === 0 ? 0 : gapY,
                opacity: appear,
              }}
            >
              {/* 梯形层体 */}
              <div
                style={{
                  position: "absolute",
                  left: "50%",
                  top: 0,
                  width: Math.max(8, w * appear),
                  height: "100%",
                  marginLeft: -Math.max(8, w * appear) / 2,
                  background: isBottom
                    ? `linear-gradient(180deg, ${withAlpha(accent, 0.88)} 0%, ${accent} 100%)`
                    : isTop
                      ? `linear-gradient(180deg, ${withAlpha(accent, 0.55)} 0%, ${withAlpha(accent, 0.8)} 100%)`
                      : `linear-gradient(180deg, ${withAlpha(accent, 0.72)} 0%, ${withAlpha(accent, 0.9)} 100%)`,
                  // 上沿比下沿窄：上面的层宽度更小，形成塔尖效果
                  /*
                   * 上沿比下沿窄：这一层的顶宽 = 上一层的宽度（塔尖层用更窄的顶宽），
                   * 用 clip-path 把矩形切出「上窄下宽」的梯形，相邻层叠起来就是金字塔。
                   */
                  clipPath: (() => {
                    const wTop = i === 0 ? tipW : layerWidth(i - 1);
                    const topRatio = Math.min(50, Math.max(0, Math.round((1 - wTop / w) * 50)));
                    return `polygon(${topRatio}% 0, ${100 - topRatio}% 0, 100% 100%, 0 100%)`;
                  })(),
                  boxShadow: `0 0 ${Math.round(width * 0.03 * appear)}px ${withAlpha(accent, 0.5 * appear)}`,
                }}
              />
              <div
                style={{
                  position: "relative",
                  width: "100%",
                  height: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: Math.round(width * 0.012),
                  transform: `translateY(${snapPx((1 - appear) * 8)}px)`,
                }}
              >
                {labelLines.slice(0, 2).map((line, li) => (
                  <div
                    key={li}
                    style={{
                      color: "#ffffff",
                      fontSize: labelSize,
                      fontWeight: 700,
                      lineHeight: 1.15,
                      whiteSpace: "nowrap",
                      textShadow: "0 1px 2px rgba(0,0,0,0.35)",
                    }}
                  >
                    {line}
                  </div>
                ))}
                {level.text && w > Math.round(width * 0.34) ? (
                  <div
                    style={{
                      color: "rgba(255,255,255,0.86)",
                      fontSize: Math.round(labelSize * 0.84),
                      fontWeight: 500,
                      whiteSpace: "nowrap",
                      marginLeft: Math.round(width * 0.012),
                    }}
                  >
                    {level.text}
                  </div>
                ) : null}
              </div>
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
