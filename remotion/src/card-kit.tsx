import { useLayoutEffect, useRef, useState } from "react";
import { AbsoluteFill, Easing, interpolate, measureSpring, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { PaperBackdrop } from "./paper-backdrop";
import { motionProfile, scaleDuration, scaleOffset, soften } from "./motion-profile";
import { wrapPhrase } from "./text";
import type { CardTheme } from "./theme-kit";

/** 信息层共用的视觉与动画原语 */

/** 把接近 0 或 1 的值吸附到边界 */
const settle = (v: number, eps = 5e-4): number => (v > 1 - eps ? 1 : v < eps ? 0 : v);

/** 位移吸附到整像素 */
export const snapPx = (v: number): number => Math.round(v);

export type SpringStyle = "spring" | "float" | "linear";

/** 带延迟的入场进度：spring 回弹明显，float 更软，linear 不回弹 */
export function springIn(
  frame: number,
  fps: number,
  delay = 0,
  style: SpringStyle = "spring",
  animationStyle?: string,
): number {
  const config =
    style === "linear"
      ? { damping: 200, stiffness: 100, mass: 1 }
      : style === "float"
        ? { damping: 15, stiffness: 60, mass: 1.2 }
        : { damping: 8, stiffness: 100, mass: 0.9 };
  const profile = motionProfile(animationStyle);
  // 标准档保持与旧版完全相同的调用与参数，逐帧一致
  if (profile.style === "standard") return settle(spring({ frame: frame - delay, fps, config }));
  // 档位：阻尼按 damping 倍率缩放（calm 回弹更小、lively 回弹更明显），
  // 再把自然时长按 time 倍率拉伸 / 压缩（Remotion 的 durationInFrames 会把自然弹簧等比映射进该时长）
  const tuned = { ...config, damping: config.damping * profile.damping };
  const natural = measureSpring({ fps, config: tuned });
  const durationInFrames = Math.max(2, Math.round(natural * profile.time));
  return settle(spring({ frame: frame - delay, fps, config: tuned, durationInFrames }));
}

/** 元素沿 Y 轴上浮入场，位移取整；不标注返回类型，避免两处 csstype 冲突 */
export function riseIn(progress: number, distance = 40, animationStyle?: string) {
  // 幅度按档位缩放：calm 位移更小、lively 更大；standard 下 distance 原样不变
  const from = scaleOffset(distance, motionProfile(animationStyle));
  return {
    opacity: progress,
    transform: `translateY(${snapPx((1 - progress) * from)}px)`,
  };
}

/** 从稍小尺寸弹出；不标注返回类型，理由同 riseIn */
export function popIn(progress: number, from = 0.7, animationStyle?: string) {
  const profile = motionProfile(animationStyle);
  const start = profile.amplitude === 1 ? from : soften(from, 1, profile);
  return {
    opacity: progress,
    transform: `scale(${(profile.amplitude === 1 ? from + progress * (1 - from) : start + progress * (1 - start)).toFixed(4)})`,
  };
}

/**
 * 片头 / 片尾那类「重阻尼淡入」：damping 200 几乎不回弹，durationInFrames 决定时长。
 * 档位缩放时长与阻尼；标准档与旧写法的 spring 调用完全一致。
 */
export function fadeSpring(
  frame: number,
  fps: number,
  delay: number,
  durationInFrames: number,
  animationStyle?: string,
  stiffness?: number,
): number {
  const profile = motionProfile(animationStyle);
  const config = stiffness === undefined ? { damping: 200 } : { damping: 200, stiffness };
  if (profile.style === "standard") return spring({ frame: frame - delay, fps, config, durationInFrames });
  const tuned = { ...config, damping: 200 * profile.damping };
  return spring({
    frame: frame - delay,
    fps,
    config: tuned,
    durationInFrames: Math.max(1, Math.round(durationInFrames * profile.time)),
  });
}

/**
 * 离场收场总时长（秒），与 server/src/pipeline/cards.ts 的 CARD_EXIT_FADE_SEC 保持一致。
 * 收场分两段：先让文字 / 玻璃板淡出（前 EXIT_PLATE_SEC），压暗罩按兵不动；
 * 板子走后，再用剩下的时间把暗罩缓缓揭开，画面亮回实拍。
 * 两段错开，文字就不会以半透明状态叠在正在变亮的画面上（整层一起淡会有一瞬发灰的双重曝光）。
 */
export const EXIT_FADE_SEC = 0.55;
/** 收场前段：文字与玻璃板淡出所占时长（秒） */
export const EXIT_PLATE_SEC = 0.25;

/** 离场分两段的透明度系数：plate 管文字 / 玻璃板 / 角标，mask 管压暗罩 */
export type ExitFades = { plate: number; mask: number };

/**
 * 透明信息层的离场进度：到 exitSec 时全部收完（plate 与 mask 都到 0）。
 * frame 必须是段内原始帧（CompareCard 扣除 startAt 前的 rawFrame），缺省 exitSec 时恒为 1。
 */
export function exitFades(frame: number, fps: number, exitSec?: number): ExitFades {
  if (!exitSec || exitSec <= 0) return { plate: 1, mask: 1 };
  const end = Math.round(exitSec * fps);
  const start = Math.max(0, end - Math.round(EXIT_FADE_SEC * fps));
  if (frame >= end) return { plate: 0, mask: 0 };
  if (frame <= start) return { plate: 1, mask: 1 };
  const progress = (frame - start) / (end - start);
  // 前段占比：文字 / 板子在这段里线性淡出；暗罩从这段结束才开始动
  const plateShare = EXIT_PLATE_SEC / EXIT_FADE_SEC;
  const plate = Math.min(1, Math.max(0, 1 - progress / plateShare));
  const lift = Math.min(1, Math.max(0, (progress - plateShare) / (1 - plateShare)));
  // 遮罩：板子走后从 1 缓到 0（余弦缓入缓出），末尾不会突然一亮
  const mask = Math.min(1, Math.max(0, 0.5 + 0.5 * Math.cos(Math.PI * lift)));
  return { plate, mask };
}

/** 全屏动态背景的几种构图变体：同一套 CSS 基底，换几何元素与节奏，避免多条片撞脸 */
export type StageBackdropVariant = "aurora" | "grid" | "rings" | "beam";

export type StageBackdropProps = {
  accent: string;
  /** 主光晕中心位置；缺省按主色派生一个稳定位置 */
  origin?: string;
  /** 可选水印字/词：取首字放大压暗在右下角，给画面一点纵深 */
  watermark?: string;
  /** 背景构图变体，默认 aurora（光晕 + 圆环）；段落分镜由后端按种子轮换 */
  variant?: StageBackdropVariant;
  /**
   * 卡片主题：缺省 / dark = 原来的深色光晕（逐像素不变）；
   * paper = 浅色纸感底（只给原文 / 引文 / 金句类卡用），此时 variant / origin 不参与。
   */
  theme?: CardTheme;
};

/** 由主色派生一个稳定的小整数，同色板不同主色 / 不同视频细节略有差别 */
function stageSeed(accent: string): number {
  let hash = 0;
  for (const ch of accent.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash;
}

/**
 * 全屏场景底图（Stage）：
 * 素材缺席 / 全 Remotion 模式下，所有全屏卡片共用这一层静态图文背景——
 * 深色基底 + 两团主色光晕 + 描边几何 + 网格与点阵 + 斜向光带 + 暗角。
 * 全部用 CSS 渐变和静态 transform 实现，不依赖素材；刻意不再做逐帧缩放/漂移/旋转，
 * 避免长时间观看时镜头一直在晃动、细线在 24fps 下爬行。

 */
export const StageBackdrop: React.FC<StageBackdropProps> = ({
  accent,
  origin,
  watermark,
  variant = "aurora",
  theme = "dark",
}) => {
  const { width, height } = useVideoConfig();
  // 纸感走独立底图；深色分支保持原有代码路径不变
  if (theme === "paper") return <PaperBackdrop accent={accent} watermark={watermark} />;
  const seed = stageSeed(accent);
  const look = {
    aurora: { grid: 0.05, dots: 0.16, ring: 1, sweep: 0.7, beam: 0, scanner: 0, secondGlow: 0.75 },
    grid: { grid: 0.11, dots: 0.07, ring: 0.3, sweep: 0.35, beam: 0.2, scanner: 0.55, secondGlow: 0.6 },
    rings: { grid: 0.018, dots: 0.2, ring: 1.3, sweep: 0.3, beam: 0.12, scanner: 0, secondGlow: 0.55 },
    beam: { grid: 0.035, dots: 0.1, ring: 0.18, sweep: 1.05, beam: 0.6, scanner: 0, secondGlow: 0.9 },
  }[variant];

  const glowOrigin = origin ?? `${24 + (seed % 9)}% ${20 + ((seed >> 4) % 9)}%`;
  const gridW = Math.round(width * 0.125);
  const gridH = Math.round(height * 0.075);
  const dotSize = Math.max(1.5, width * 0.0018);
  const mark = watermark ? (Array.from(watermark.trim())[0] ?? "") : "";
  const mask = "linear-gradient(155deg, transparent 18%, rgba(0,0,0,0.9) 62%, transparent 96%)";

  return (
    <AbsoluteFill style={{ backgroundColor: "#070a12", overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          background: "linear-gradient(155deg, #070b14 0%, #101a2e 46%, #060910 100%)",
        }}
      />
      {/* 主色光晕：固定在版面里，不做漂移 */}
      <AbsoluteFill
        style={{
          background: `radial-gradient(ellipse 95% 68% at ${glowOrigin}, ${accent}45 0%, ${accent}16 38%, transparent 72%)`,
          opacity: 0.84,
        }}
      />
      {/* 右下冷色副光，和主色拉开层次 */}
      <AbsoluteFill
        style={{
          background: `radial-gradient(ellipse 80% 58% at 84% 82%, ${accent}20 0%, rgba(70,120,255,0.14) 44%, transparent 72%)`,
          opacity: look.secondGlow,
        }}
      />
      {/* 描边几何：grid 用技术制图方框，其余沿用圆环；beam 只留一条很淡的弧 */}
      {variant === "grid" ? (
        <>
          <div
            style={{
              position: "absolute",
              width: Math.round(width * 0.86),
              height: Math.round(width * 0.86),
              border: `${Math.max(1, Math.round(width * 0.002))}px solid ${accent}22`,
              left: Math.round(width * 0.36),
              top: Math.round(height * 0.05),
              transform: "rotate(8deg)",
              transformOrigin: "center center",
            }}
          />
          <div
            style={{
              position: "absolute",
              width: Math.round(width * 0.52),
              height: Math.round(width * 0.52),
              border: `${Math.max(1, Math.round(width * 0.0015))}px solid rgba(255,255,255,0.08)`,
              left: Math.round(width * 0.04),
              top: Math.round(height * 0.5),
              transform: "rotate(-5deg)",
            }}
          />
        </>
      ) : (
        <>
          <div
            style={{
              position: "absolute",
              width: Math.round(width * 0.86),
              height: Math.round(width * 0.86),
              borderRadius: "50%",
              border: `${Math.max(1, Math.round(width * 0.002))}px solid ${accent}18`,
              left: Math.round(width * 0.44),
              top: Math.round(height * 0.02),
              transform: "rotate(4deg)",
              transformOrigin: "center center",
              opacity: Math.min(1, look.ring),
            }}
          />
          <div
            style={{
              position: "absolute",
              width: Math.round(width * 0.46),
              height: Math.round(width * 0.46),
              borderRadius: "50%",
              border: `${Math.max(1, Math.round(width * 0.0015))}px solid rgba(255,255,255,0.06)`,
              left: Math.round(width * 0.08),
              top: Math.round(height * 0.56),
              transform: "rotate(-4deg)",
              opacity: Math.min(1, look.ring),
            }}
          />
          {variant === "rings" ? (
            <div
              style={{
                position: "absolute",
                width: Math.round(width * 1.18),
                height: Math.round(width * 1.18),
                borderRadius: "50%",
                border: `${Math.max(1, Math.round(width * 0.0012))}px dashed ${accent}2e`,
                left: Math.round(width * 0.16),
                top: Math.round(height * 0.14),
                transform: "rotate(-3deg)",
              }}
            />
          ) : null}
        </>
      )}
      {/* 网格：固定铺底，不做逐帧位移（细线移动在 24fps 下会爬行） */}
      <AbsoluteFill
        style={{
          opacity: look.grid,
          backgroundImage:
            "linear-gradient(rgba(255,255,255,0.55) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.35) 1px, transparent 1px)",
          backgroundSize: `${gridW}px ${gridH}px`,
        }}
      />
      {/* 点阵：只铺一块渐变区域，避免糊满屏 */}
      <AbsoluteFill
        style={{
          opacity: look.dots,
          backgroundImage: `radial-gradient(${accent}cc ${(dotSize * 0.55).toFixed(2)}px, transparent ${dotSize.toFixed(2)}px)`,
          backgroundSize: `${Math.round(width * 0.055)}px ${Math.round(width * 0.055)}px`,
          WebkitMaskImage: mask,
          maskImage: mask,
        }}
      />
      {/* 斜向光带：固定位置，不扫动 */}
      <div
        style={{
          position: "absolute",
          top: "-30%",
          bottom: "-30%",
          left: variant === "beam" ? "4%" : "34%",
          width: Math.round(width * 0.34),
          background: `linear-gradient(105deg, transparent 0%, ${accent}10 50%, transparent 100%)`,
          transform: "rotate(16deg)",
          opacity: look.sweep,
        }}
      />
      {variant === "beam" ? (
        <div
          style={{
            position: "absolute",
            top: "-35%",
            bottom: "-35%",
            left: "50%",
            width: Math.round(width * 0.26),
            background: `linear-gradient(74deg, transparent 0%, rgba(255,255,255,0.06) 46%, ${accent}14 52%, transparent 100%)`,
            transform: "rotate(-18deg)",
            opacity: look.beam,
          }}
        />
      ) : null}
      {variant === "grid" ? (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: "38%",
            height: Math.max(1, Math.round(width * 0.0018)),
            background: `linear-gradient(90deg, transparent, ${accent}66, transparent)`,
            opacity: look.scanner,
          }}
        />
      ) : null}
      {mark ? (
        <div
          style={{
            position: "absolute",
            right: -Math.round(width * 0.08),
            bottom: -Math.round(width * 0.02),
            fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
            fontSize: Math.round(width * 0.66),
            fontWeight: 900,
            lineHeight: 1,
            color: "rgba(255,255,255,0.026)",
            letterSpacing: "-0.04em",
          }}
        >
          {mark}
        </div>
      ) : null}
      {/* 暗角 */}
      <AbsoluteFill
        style={{
          boxShadow: `inset 0 0 ${Math.round(width * 0.32)}px ${Math.round(width * 0.12)}px rgba(0,0,0,0.84)`,
        }}
      />
    </AbsoluteFill>
  );
};

export type CardBackdropProps = StageBackdropProps;

/** 全屏卡片基底统一走 StageBackdrop；保留旧名字给已有调用方 */
export const CardBackdrop: React.FC<CardBackdropProps> = (props) => <StageBackdrop {...props} />;

/** 叠加形态纵向排版：板子在字幕带以上垂直居中，并有最小高度保底 */
export const PLATE_BOTTOM_RATIO = 0.38;
/** 板子最小高度占屏高的比例；只给极短卡保底，正常卡由内容加内边距撑开 */
export const PLATE_MIN_HEIGHT_RATIO = 0.28;

/** 叠在实拍素材上的信息层基座：下半部一块半透明玻璃板，素材继续可见 */
export type OverlayPlateProps = {
  accent: string;
  /** 入场进度：整块板随它浮起 */
  progress: number;
  /** 离场两段系数；缺省表示不离场（留到段尾） */
  exit?: ExitFades;
  width: number;
  height: number;
  /** 板子下沿外侧的角标，与板子同组，跟着板子走 */
  label?: string;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
  /**
   * 紧凑叠层：整块板等比缩到约 0.8 倍并顶到画面上方（避开人物主体与字幕），
   * 同时把压暗罩调轻，让实拍透出来。缺省 false = 原来的满带居中版式。
   */
  compact?: boolean;
  children: React.ReactNode;
};

export const OverlayPlate: React.FC<OverlayPlateProps> = ({
  accent,
  progress,
  exit,
  width,
  height,
  label,
  animationStyle,
  compact = false,
  children,
}) => {
  const pad = Math.round(width * 0.075);
  const exitPlate = exit?.plate ?? 1;
  const exitMask = exit?.mask ?? 1;
  // 板子上滑的位移按幅度档缩放（向上偏移量，终值 0）；standard 下仍是 56px
  const plateLift = scaleOffset(56, motionProfile(animationStyle));
  /*
   * 字幕带以上的可用区域，板子在这块里垂直居中。
   * 紧凑模式：可用带只留到画面上部，板子按 0.8 缩放后顶到顶部锚点（见下方 group 变换）。
   */
  const bandBottom = Math.round(height * (compact ? 0.3 : PLATE_BOTTOM_RATIO));
  const available = height - bandBottom - Math.round(width * 0.03);
  const groupRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  /** 紧凑版式的固定缩放：版式元素尺寸不变，整体缩到约 0.8 倍，留出画面中下部给实拍 */
  const COMPACT_SCALE = 0.8;

  /*
   * 内容拉满时（标题 + 说明 + 大数字 + 要点 + note + 六根柱子）板子会高过可用带，
   * 被 flex 压扁后文字溢出到画面顶部和字幕区。量一次实际高度，整体等比缩小。
   * transform 不改变布局高度，所以量出来的值稳定，不会来回抖。
   */
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const needed = group.offsetHeight;
    if (needed <= 0) return;
    const natural = needed > available ? Math.max(0.7, available / needed) : 1;
    const next = compact ? Math.min(natural, COMPACT_SCALE) : natural;
    setFit((current) => (Math.abs(current - next) > 0.005 ? next : current));
  });

  return (
    <AbsoluteFill style={{ alignItems: "stretch" }}>
      {/* 自上而下压暗，到板子上沿附近加深 */}
      <AbsoluteFill
        style={{
          background: compact
            ? "linear-gradient(to bottom, rgba(0,0,0,0) 22%, rgba(4,7,12,0.28) 40%, rgba(4,7,12,0.62) 100%)"
            : "linear-gradient(to bottom, rgba(0,0,0,0) 26%, rgba(4,7,12,0.5) 44%, rgba(4,7,12,0.86) 100%)",
          // 压暗的进度跟随板子入场；离场时由 exitMask 单独控制，比板子晚走
          opacity: progress * exitMask,
        }}
      />
      {/* 均匀暗罩：压住底图里的大块高饱和色 */}
      <AbsoluteFill
        style={{
          background: compact ? "rgba(4,7,12,0.14)" : "rgba(4,7,12,0.28)",
          opacity: progress * exitMask,
        }}
      />
      {/* 内容区：字幕带以上，板子与角标作为一组垂直居中 */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: bandBottom,
          display: "flex",
          flexDirection: "column",
          justifyContent: compact ? "flex-start" : "center",
          padding: compact
            ? `${Math.round(height * 0.075)}px ${Math.round(pad * 0.5)}px 0`
            : `0 ${Math.round(pad * 0.5)}px`,
        }}
      >
        <div
          ref={groupRef}
          style={{
            // 不参与 flex 压缩：高度先按内容自然撑开，再由上面的 fit 缩放收进带内
            flexShrink: 0,
            transform: fit < 1 ? `scale(${fit.toFixed(4)})` : undefined,
            transformOrigin: compact ? "center top" : "center center",
          }}
        >
          <div
            style={{
              position: "relative",
              minHeight: Math.round(height * PLATE_MIN_HEIGHT_RATIO),
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              padding: `${Math.round(width * 0.075)}px ${pad}px`,
              borderRadius: Math.round(width * 0.04),
              // 半透明玻璃板 + 背景模糊：底图仍可见，文字靠暗度兜底
              background: "linear-gradient(160deg, rgba(10,15,26,0.62) 0%, rgba(7,10,16,0.74) 100%)",
              backdropFilter: "blur(14px)",
              WebkitBackdropFilter: "blur(14px)",
              border: `${Math.max(1, Math.round(width * 0.0022))}px solid ${accent}55`,
              boxShadow: `0 ${Math.round(width * 0.02)}px ${Math.round(width * 0.06)}px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.06)`,
              opacity: progress * exitPlate,
              transform: `translateY(${snapPx((1 - progress) * plateLift)}px)`,
              willChange: "transform, opacity",
            }}
          >
            {children}
          </div>
          {label ? (
            <div
              style={{
                marginTop: Math.round(width * 0.03),
                paddingLeft: Math.round(pad * 0.5),
                color: "rgba(255,255,255,0.45)",
                fontSize: Math.round(width * 0.026),
                letterSpacing: "0.24em",
                opacity: progress * exitPlate,
              }}
            >
              {label}
            </div>
          ) : null}
        </div>
      </div>
    </AbsoluteFill>
  );
};

/** 版式卡共用的一条要点：文案 + 它该出现的秒数（相对本段） */
export type Beat = { text: string; at: number };

/** 板子入场相对最早一条内容提前的秒数 */
const PLATE_LEAD = 0.25;

/** 板子最晚的入场秒数 */
export const PLATE_LATEST = 2.2;

/** 要点行从空到完整行高展开的时长（秒） */
const BEAT_OPEN_SEC = 0.16;

/**
 * 要点行的入场进度：先把行高撑开，等行高到位后再让文字浮入。
 * 文字未到位前高度还在裁切，提前显字会把笔画拦腰切出半截残影。
 */
export function beatReveal(
  frame: number,
  fps: number,
  at: number,
  style: SpringStyle = "spring",
  animationStyle?: string,
): { open: number; text: number } {
  const delay = Math.max(0, Math.round(at * fps));
  // 触发时刻（at）与旁白对齐，不缩放；只缩放「撑开行高」自身的时长
  const profile = motionProfile(animationStyle);
  const openFrames =
    profile.style === "standard"
      ? Math.max(1, Math.round(BEAT_OPEN_SEC * fps))
      : scaleDuration(Math.round(BEAT_OPEN_SEC * fps), profile);
  const open = interpolate(frame, [delay, delay + openFrames], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const text = springIn(frame, fps, delay + openFrames - 1, style, animationStyle);
  return { open, text };
}

export function plateStartFrame(fps: number, ...seconds: number[]): number {
  const list = seconds.filter((s) => Number.isFinite(s) && s >= 0);
  const first = list.length > 0 ? Math.min(...list) : 0;
  return Math.max(0, Math.round((Math.min(first, PLATE_LATEST) - PLATE_LEAD) * fps));
}

export type BeatListProps = {
  beats: Beat[];
  accent: string;
  /** 用来推算圆点与行距，传画幅宽 */
  width: number;
  size: number;
  /** 这一行文本可用的水平宽度（含圆点与间距）；不传按画幅宽 0.8 估 */
  room?: number;
  /** 与上方内容的间距；不传按画幅宽的 0.028 */
  gapTop?: number;
  /**
   * 整张卡在透明层里的延后秒数（相对图层起点）。
   * 一段多张卡时，后面的卡要等轮到它才上屏：beats 里的 at 是相对本卡上屏时刻的秒数，
   * 这里把整条时间轴往后平移。负帧下 spring / interpolate 都取 0，不会提前露字。
   */
  delaySec?: number;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
};

/**
 * 跟着旁白逐条出现的要点。
 *
 * 未到时间的行以前只改 opacity、行位一直占着 —— 数据卡先打出大数字、
 * 要点却要十几秒后才念到时，卡片中间就空出一大块。现在未出现的行
 * 高度收成 0，到点再随 spring 展开、浮入；板子跟着内容长，不留空窗。
 */
export const BeatList: React.FC<BeatListProps> = ({
  beats,
  accent,
  width,
  size,
  room,
  gapTop,
  delaySec = 0,
  animationStyle,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const textLift = scaleOffset(18, motionProfile(animationStyle));
  const shift = Math.max(0, Math.round(delaySec * fps));
  const dot = Math.max(6, Math.round(size * 0.32));
  const gap = Math.round(size * 0.5);

  // 文本按小句折行：可用宽度 = 行宽减去圆点与间距
  const textRoom = Math.max(size * 6, (room ?? width * 0.8) - dot - gap);
  const perLine = Math.max(6, Math.floor(textRoom / size));
  const lineHeight = 1.35;

  return (
    <div style={{ marginTop: gapTop ?? Math.round(width * 0.028) }}>
      {beats.map((beat, i) => {
        const { open, text } = beatReveal(frame - shift, fps, beat.at, "spring", animationStyle);
        const lines = wrapPhrase(beat.text, perLine);
        // +1px 防亚像素行高把最后一行下沿裁掉
        const rowHeight = Math.ceil(lines.length * size * lineHeight) + 1;
        const gapBefore = i === 0 ? 0 : Math.round(size * 0.44);
        return (
          <div
            key={`${beat.text}-${i}`}
            style={{
              height: snapPx(rowHeight * open),
              marginTop: snapPx(gapBefore * open),
              overflow: open >= 1 ? "visible" : "hidden",
            }}
          >
            <div
              style={{
                display: "flex",
                // 圆点钉在它引领的第一行上：圆点自身 marginTop 偏移半行高
                alignItems: "flex-start",
                gap,
                opacity: text,
                transform: `translateY(${snapPx((1 - text) * textLift)}px)`,
              }}
            >
              {/* 半行高 − 半个点高：让点心落在第一行的字心上 */}
              <div
                style={{
                  width: dot,
                  height: dot,
                  borderRadius: 99,
                  backgroundColor: accent,
                  flexShrink: 0,
                  marginTop: Math.round((size * lineHeight - dot) / 2),
                }}
              />
              <div
                style={{
                  color: "rgba(245,247,255,0.94)",
                  fontSize: size,
                  fontWeight: 500,
                  lineHeight,
                }}
              >
                {lines.map((line, li) => (
                  <div key={`${line}-${li}`} style={{ whiteSpace: "nowrap" }}>
                    {line}
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};

/** 主色分隔线，信息卡统一用它收尾 */ export const AccentRule: React.FC<{
  accent: string;
  width: number;
  grow: number;
  height?: number;
}> = ({ accent, width, grow, height = 4 }) => (
  <div
    style={{
      height: Math.max(3, height),
      width: width * grow,
      backgroundColor: accent,
      borderRadius: 99,
    }}
  />
);
