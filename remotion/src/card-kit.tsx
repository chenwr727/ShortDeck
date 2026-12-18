import { useLayoutEffect, useRef, useState } from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { wrapPhrase } from "./text";

/** 信息层共用的视觉与动画原语 */

/** 把接近 0 或 1 的值吸附到边界 */
const settle = (v: number, eps = 5e-4): number => (v > 1 - eps ? 1 : v < eps ? 0 : v);

/** 位移吸附到整像素 */
export const snapPx = (v: number): number => Math.round(v);

export type SpringStyle = "spring" | "float" | "linear";

/** 带延迟的入场进度：spring 回弹明显，float 更软，linear 不回弹 */
export function springIn(frame: number, fps: number, delay = 0, style: SpringStyle = "spring"): number {
  const config =
    style === "linear"
      ? { damping: 200, stiffness: 100, mass: 1 }
      : style === "float"
        ? { damping: 15, stiffness: 60, mass: 1.2 }
        : { damping: 8, stiffness: 100, mass: 0.9 };
  return settle(spring({ frame: frame - delay, fps, config }));
}

/** 元素沿 Y 轴上浮入场，位移取整；不标注返回类型，避免两处 csstype 冲突 */
export function riseIn(progress: number, distance = 40) {
  return {
    opacity: progress,
    transform: `translateY(${snapPx((1 - progress) * distance)}px)`,
  };
}

/** 从稍小尺寸弹出；不标注返回类型，理由同 riseIn */
export function popIn(progress: number, from = 0.7) {
  return {
    opacity: progress,
    transform: `scale(${(from + progress * (1 - from)).toFixed(4)})`,
  };
}

/** 离场淡出时长（秒），与 server/src/pipeline/cards.ts 的 CARD_EXIT_FADE_SEC 保持一致 */
export const EXIT_FADE_SEC = 0.4;

/**
 * 透明信息层的离场淡出：到 exitSec 前的最后 0.4 秒整层淡到透明。
 * frame 必须是段内原始帧（CompareCard 扣除 startAt 前的 rawFrame），缺省 exitSec 时恒为 1。
 */
export function exitOpacity(frame: number, fps: number, exitSec?: number): number {
  if (!exitSec || exitSec <= 0) return 1;
  const end = Math.round(exitSec * fps);
  const start = Math.max(0, end - Math.round(EXIT_FADE_SEC * fps));
  return interpolate(frame, [start, end], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
}

export type CardBackdropProps = {
  accent: string;
  /** 光晕中心位置，默认左上 */
  origin?: string;
};

/** 纯色卡片的基底：素材缺席时的完整背景 */
export const CardBackdrop: React.FC<CardBackdropProps> = ({ accent, origin = "24% 22%" }) => {
  const frame = useCurrentFrame();
  const { width, height, durationInFrames } = useVideoConfig();

  const scale = interpolate(frame, [0, durationInFrames], [1, 1.02], { extrapolateRight: "clamp" });
  const glow = interpolate(frame, [0, durationInFrames], [0.3, 0.8], { extrapolateRight: "clamp" });

  return (
    <AbsoluteFill style={{ backgroundColor: "#080b12", transform: `scale(${scale})` }}>
      <AbsoluteFill style={{ background: "linear-gradient(150deg, #0a0f1a 0%, #141c2e 50%, #080b12 100%)" }} />
      <AbsoluteFill
        style={{ background: `radial-gradient(circle at ${origin}, ${accent}30 0%, transparent 54%)`, opacity: glow }}
      />
      <AbsoluteFill
        style={{
          opacity: 0.05,
          backgroundImage: "linear-gradient(rgba(255,255,255,0.55) 1px, transparent 1px)",
          backgroundSize: `100% ${Math.round(height * 0.06)}px`,
        }}
      />
      <AbsoluteFill
        style={{ boxShadow: `inset 0 0 ${Math.round(width * 0.3)}px ${Math.round(width * 0.12)}px rgba(0,0,0,0.82)` }}
      />
    </AbsoluteFill>
  );
};

/** 叠加形态纵向排版：板子在字幕带以上垂直居中，并有最小高度保底 */
export const PLATE_BOTTOM_RATIO = 0.38;
/** 板子最小高度占屏高的比例；只给极短卡保底，正常卡由内容加内边距撑开 */
export const PLATE_MIN_HEIGHT_RATIO = 0.28;

/** 叠在实拍素材上的信息层基座：下半部一块半透明玻璃板，素材继续可见 */
export type OverlayPlateProps = {
  accent: string;
  /** 入场进度：整块板随它浮起 */
  progress: number;
  width: number;
  height: number;
  /** 板子下沿外侧的角标，与板子同组，跟着板子走 */
  label?: string;
  children: React.ReactNode;
};

export const OverlayPlate: React.FC<OverlayPlateProps> = ({ accent, progress, width, height, label, children }) => {
  const pad = Math.round(width * 0.075);
  // 字幕带以上的可用区域，板子在这块里垂直居中
  const bandBottom = Math.round(height * PLATE_BOTTOM_RATIO);
  const available = height - bandBottom - Math.round(width * 0.03);
  const groupRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);

  /*
   * 内容拉满时（标题 + 说明 + 大数字 + 要点 + note + 四根柱子）板子会高过可用带，
   * 被 flex 压扁后文字溢出到画面顶部和字幕区。量一次实际高度，整体等比缩小。
   * transform 不改变布局高度，所以量出来的值稳定，不会来回抖。
   */
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const needed = group.offsetHeight;
    if (needed <= 0) return;
    const next = needed > available ? Math.max(0.7, available / needed) : 1;
    setFit((current) => (Math.abs(current - next) > 0.005 ? next : current));
  });

  return (
    <AbsoluteFill style={{ alignItems: "stretch" }}>
      {/* 自上而下压暗，到板子上沿附近加深 */}
      <AbsoluteFill
        style={{
          background: "linear-gradient(to bottom, rgba(0,0,0,0) 26%, rgba(4,7,12,0.5) 44%, rgba(4,7,12,0.86) 100%)",
          // 压暗的进度跟随板子入场
          opacity: progress,
        }}
      />
      {/* 均匀暗罩：压住底图里的大块高饱和色 */}
      <AbsoluteFill
        style={{
          background: "rgba(4,7,12,0.28)",
          opacity: progress,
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
          justifyContent: "center",
          padding: `0 ${Math.round(pad * 0.5)}px`,
        }}
      >
        <div
          ref={groupRef}
          style={{
            // 不参与 flex 压缩：高度先按内容自然撑开，再由上面的 fit 缩放收进带内
            flexShrink: 0,
            transform: fit < 1 ? `scale(${fit.toFixed(4)})` : undefined,
            transformOrigin: "center center",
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
              opacity: progress,
              transform: `translateY(${snapPx((1 - progress) * 56)}px)`,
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
                opacity: progress,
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
};

/**
 * 跟着旁白逐条出现的要点。
 *
 * 未到时间的行以前只改 opacity、行位一直占着 —— 数据卡先打出大数字、
 * 要点却要十几秒后才念到时，卡片中间就空出一大块。现在未出现的行
 * 高度收成 0，到点再随 spring 展开、浮入；板子跟着内容长，不留空窗。
 */
export const BeatList: React.FC<BeatListProps> = ({ beats, accent, width, size, room, gapTop }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const dot = Math.max(6, Math.round(size * 0.32));
  const gap = Math.round(size * 0.5);

  // 文本按小句折行：可用宽度 = 行宽减去圆点与间距
  const textRoom = Math.max(size * 6, (room ?? width * 0.8) - dot - gap);
  const perLine = Math.max(6, Math.floor(textRoom / size));
  const lineHeight = 1.35;

  return (
    <div style={{ marginTop: gapTop ?? Math.round(width * 0.028) }}>
      {beats.map((beat, i) => {
        const progress = springIn(frame, fps, Math.max(0, Math.round(beat.at * fps)));
        const rowIn = Math.min(1, Math.max(0, progress));
        const lines = wrapPhrase(beat.text, perLine);
        // +1px 防亚像素行高把最后一行下沿裁掉
        const rowHeight = Math.ceil(lines.length * size * lineHeight) + 1;
        const gapBefore = i === 0 ? 0 : Math.round(size * 0.44);
        return (
          <div
            key={`${beat.text}-${i}`}
            style={{
              height: snapPx(rowHeight * rowIn),
              marginTop: snapPx(gapBefore * rowIn),
              overflow: "hidden",
            }}
          >
            <div
              style={{
                display: "flex",
                // 圆点钉在它引领的第一行上：圆点自身 marginTop 偏移半行高
                alignItems: "flex-start",
                gap,
                opacity: progress,
                transform: `translateY(${snapPx((1 - progress) * 18)}px)`,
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
