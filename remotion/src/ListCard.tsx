import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import {
  BeatList,
  CardBackdrop,
  OverlayPlate,
  exitFades,
  plateStartFrame,
  riseIn,
  snapPx,
  springIn,
  type Beat,
} from "./card-kit";

/**
 * 要点清单卡：一段话讲了两三条并列的原因 / 做法 / 理由，没有明确人物、
 * 对立面、数字或时间先后时用它。标题 + 2~3 条跟着旁白逐条出现的要点。
 */
export type ListCardProps = {
  /** 这一页的主题，如「为什么留不住人」 */
  title?: string;
  /** 逐条上屏的要点：到各自的秒数才出现 */
  beats?: Beat[];
  label?: string;
  accent?: string;
  /** 底图（素材帧的 data URI）；传了就走「叠加」形态 */
  bgImage?: string;
  /** 只输出透明的信息层，不含背景，给 ffmpeg overlay 用 */
  transparent?: boolean;
  /** 只对透明层生效：整张卡在段内第几秒前淡出退场 */
  exitSec?: number;
  /** 只对透明层生效：整张卡在段内第几秒出现（0 表示段首）；beats 的 at 相对这一刻 */
  startSec?: number;
  /** 不画自带背景，交给 ParagraphScene 统一铺 StageBackdrop */
  bare?: boolean;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
  /** 紧凑叠层：整块板缩到约 0.8 倍并顶到上方，压暗罩调轻 */
  compact?: boolean;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

export const ListCard: React.FC<ListCardProps> = ({
  title = "",
  beats = [],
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
  const { fps } = useVideoConfig();
  const overlay = Boolean(bgImage) || transparent;
  const pad = Math.round(width * (overlay ? 0.075 : 0.1));

  /*
   * 叠加形态：板子跟着第一条要点浮起，但不晚于 PLATE_LATEST —— 标题先到，
   * 要点到点再展开，不会出现「有标题没内容」的半空板（同 CompareCard）。
   */
  const startFrame = overlay && beats.length > 0 ? plateStartFrame(fps, ...beats.map((beat) => beat.at)) : 0;
  /*
   * 透明层整段播放：一段里可能先后叠几张卡，startSec 是这张卡轮到上屏的段内秒数。
   * 入场全部延后 startAt；beats 的 at 是相对 startSec 的秒数，BeatList 整体平移。
   * 负帧下 spring 取 0，板子与文字在轮到之前完全不可见。
   */
  const startAt = overlay && startSec > 0 ? Math.round(startSec * fps) : 0;
  const plateIn = springIn(frame, fps, startAt + startFrame, "float", animationStyle);
  const titleIn = springIn(frame, fps, startAt + startFrame, "spring", animationStyle);
  const ruleIn = springIn(frame, fps, startAt + startFrame, "linear", animationStyle);
  // 离场：文字 / 板子先淡，压暗罩后揭；没有 exitSec 时恒为 1
  const fade = exitFades(frame, fps, exitSec);

  const titleSize = Math.round(width * (overlay ? 0.046 : 0.054));
  const bodyWidth = overlay ? width - pad * 3 : width - pad * 2;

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
      <BeatList
        beats={beats}
        accent={accent}
        width={width}
        size={Math.round(width * (overlay ? 0.042 : 0.048))}
        room={bodyWidth}
        gapTop={Math.round(width * (overlay ? 0.042 : 0.06))}
        delaySec={startAt / fps}
        animationStyle={animationStyle}
      />
    </>
  );

  return (
    <AbsoluteFill
      style={{
        fontFamily: FONT,
        backgroundColor: transparent || bare ? "transparent" : undefined,
      }}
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
          {bare ? null : <CardBackdrop accent={accent} origin="30% 26%" watermark={title} />}
          <AbsoluteFill
            style={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              padding: `${Math.round(height * 0.14)}px ${pad}px ${Math.round(height * 0.28)}px`,
            }}
          >
            {body}
          </AbsoluteFill>
          {label ? (
            <div
              style={{
                position: "absolute",
                left: pad,
                bottom: Math.round(height * 0.12),
                color: "rgba(255,255,255,0.45)",
                fontSize: Math.round(width * 0.026),
                letterSpacing: "0.24em",
                opacity: ruleIn,
                transform: `translateY(${snapPx((1 - ruleIn) * 10)}px)`,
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
