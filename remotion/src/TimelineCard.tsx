import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { CardBackdrop, OverlayPlate, exitFades, riseIn, snapPx, springIn } from "./card-kit";
import { wrapPhrase } from "./text";

/**
 * 事件时间线卡。
 *
 * 新闻评论常见的「先是…然后…最后…」结构，用一句话说不清，用时间线一眼就懂。
 * 节点按顺序点亮，和配音节奏一致。
 */
export type TimelineItem = {
  time: string;
  text: string;
  /** 台词出处，仅用于后端算时间；渲染时看 timelineAt */
  quote?: string;
};

export type TimelineCardProps = {
  /** 顶部标题 */
  title?: string;
  /** 2-4 个节点，多了排不下也没必要 */
  timeline?: TimelineItem[];
  /** 每个节点各自的点亮秒数；null/缺省时按固定节奏铺开 */
  timelineAt?: (number | null)[];
  label?: string;
  accent?: string;
  /** 底图（素材帧的 data URI）；传了就走「叠加」形态 */
  bgImage?: string;
  /** 只输出透明的信息层，不含背景，给 ffmpeg overlay 用 */
  transparent?: boolean;
  /** 只对透明层生效：整张卡在段内第几秒前淡出退场 */
  exitSec?: number;
  /** 只对透明层生效：整张卡在段内第几秒出现（0 表示段首）；timelineAt 为相对 startSec 的秒数 */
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

const MAX_ITEMS = 4;

export const TimelineCard: React.FC<TimelineCardProps> = ({
  title = "",
  timeline = [],
  timelineAt,
  label = "时间线",
  accent = "#ff5a3c",
  bgImage,
  transparent = false,
  exitSec,
  startSec = 0,
  bare = false,
  animationStyle,
  compact = false,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();
  const overlay = Boolean(bgImage) || transparent;
  const pad = Math.round(width * (overlay ? 0.075 : 0.1));

  const list = timeline.slice(0, MAX_ITEMS);
  /*
   * 透明层整段播放：一段里可能先后叠几张卡，startSec 是这张卡轮到上屏的段内秒数。
   * 固定节奏只在「轮到之后」剩下的时长里铺开，免得节点还没亮卡就该退场了。
   */
  const startAt = overlay && startSec > 0 ? Math.round(startSec * fps) : 0;

  // 节点在前半段逐个点亮，后半段整条时间线都能读
  const usableFrames = Math.max(24, durationInFrames - startAt);
  const step = Math.max(6, Math.floor((usableFrames * 0.45 - 10) / Math.max(1, list.length - 1)));
  /*
   * 有 quote 时间的节点按台词亮；没定位到的节点不能退回固定节奏后抢在
   * 前面的节点之前亮 —— 从上一节点往后补，保证时间线始终是单向的。
   * 一个节点都没定位到时，才整体退回固定节奏。
   */
  const timed = timelineAt?.some((at) => at !== null && at !== undefined) ?? false;
  const fillGap = Math.max(6, Math.round(step * 0.5));
  let lastStart = 0;
  const startFrames = list.map((_, i) => {
    if (!timed) return startAt + 10 + i * step;
    const at = timelineAt?.[i];
    if (at !== null && at !== undefined) {
      lastStart = Math.max(lastStart, startAt + Math.round(at * fps));
      return lastStart;
    }
    lastStart = lastStart === 0 ? startAt + 10 : lastStart + fillGap;
    return lastStart;
  });

  /*
   * 时间线卡不必延后：节点从第 10 帧起就逐个点亮，板子一开始就有内容，
   * 不存在「空板挂着等旁白」的问题。
   */
  const titleIn = springIn(frame, fps, startAt, "spring", animationStyle);
  const plateIn = springIn(frame, fps, startAt, "float", animationStyle);
  // 离场：文字 / 板子先淡，压暗罩后揭；没有 exitSec 时恒为 1
  const fade = exitFades(frame, fps, exitSec);

  // 节点多时收紧字号与行距，否则四节点会顶出玻璃板
  const dense = list.length >= 4;
  const timeSize = Math.round(width * (overlay ? 0.03 : 0.034));
  const textSize = Math.round(width * (overlay ? (dense ? 0.034 : 0.038) : 0.044));
  const dotSize = Math.round(width * 0.018);
  const railX = Math.round(width * 0.006);
  const contentPadLeft = Math.round(width * 0.075);
  const gapY = Math.round(width * (overlay ? (dense ? 0.042 : 0.05) : 0.075));
  const timeColWidth = Math.round(width * 0.15);
  const colGap = Math.round(width * 0.045);

  /*
   * 文案栏的可用宽度，按断行字数反推。
   *
   * 时间列是 minWidth + 固定间距，剩下的才轮到文案；不先算宽度就交给
   * wrapPhrase，等于让它对着一个不知道多宽的容器猜。
   * 0.96 是留给标点悬挂和末字避让的余量。
   */
  const textRoom = Math.round((width - pad * 2 - contentPadLeft - timeColWidth - colGap) * 0.96);
  const textPerLine = Math.max(6, Math.floor(textRoom / textSize));

  const body = (
    <>
      {title ? (
        <div
          style={{
            color: "#f5f7ff",
            fontSize: Math.round(width * (overlay ? 0.044 : 0.05)),
            fontWeight: 700,
            marginBottom: Math.round(width * (overlay ? 0.045 : 0.075)),
            ...riseIn(titleIn, 16, animationStyle),
          }}
        >
          {title}
        </div>
      ) : null}

      <div style={{ position: "relative", paddingLeft: contentPadLeft }}>
        {/* 纵向导轨：暗轨打底，节点亮起时圆点覆盖其上 */}
        <div
          style={{
            position: "absolute",
            left: railX - Math.max(1, width * 0.0017),
            top: Math.round(textSize * 0.2),
            bottom: Math.round(textSize * 0.2),
            width: Math.max(2, Math.round(width * 0.0035)),
            backgroundColor: "rgba(255,255,255,0.1)",
            borderRadius: 99,
          }}
        />

        {list.map((item, i) => {
          const start = startFrames[i] ?? 10 + i * step;
          const appear = springIn(frame, fps, start, "spring", animationStyle);
          const active = appear > 0.02;
          // 圆点额外做一次「点亮」放大，强化事件发生的瞬间
          const dotScale = 0.7 + appear * 0.3;

          return (
            <div
              key={`${item.time}-${i}`}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: Math.round(width * 0.045),
                marginBottom: i === list.length - 1 ? 0 : gapY,
                position: "relative",
              }}
            >
              <div
                style={{
                  position: "absolute",
                  left: railX - contentPadLeft - dotSize / 2,
                  top: Math.round((timeSize * 1.2) / 2 - dotSize / 2),
                  width: dotSize,
                  height: dotSize,
                  borderRadius: "50%",
                  backgroundColor: active ? accent : "rgba(255,255,255,0.18)",
                  boxShadow: active ? `0 0 ${Math.round(dotSize * 1.1)}px ${accent}aa` : "none",
                  transform: `scale(${dotScale.toFixed(4)})`,
                }}
              />

              <div style={{ flexShrink: 0, minWidth: Math.round(width * 0.15) }}>
                <div
                  style={{
                    // 未点亮也要读得清：保留主色强调「到哪了」，但不把未到的节点压到看不见
                    color: active ? accent : "rgba(255,255,255,0.6)",
                    fontSize: timeSize,
                    fontWeight: 600,
                    letterSpacing: "0.06em",
                  }}
                >
                  {item.time}
                </div>
              </div>

              <div
                style={{
                  color: active ? "#f5f7ff" : "rgba(245,247,255,0.55)",
                  fontSize: textSize,
                  fontWeight: 500,
                  lineHeight: dense ? 1.34 : 1.42,
                  opacity: 0.72 + appear * 0.28,
                  transform: `translateX(${snapPx((1 - appear) * 12)}px)`,
                }}
              >
                {/*
                  显式逐行渲染，不用容器自动换行。
                  自动换行按字符断，中文会从词中间切开（「靠买 / 量换用户」），
                  wrapPhrase 顺着逗号断，每行都是一个完整的小句。
                */}
                {wrapPhrase(item.text, textPerLine).map((line, li) => (
                  <div key={`${line}-${li}`} style={{ whiteSpace: "nowrap" }}>
                    {line}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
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
          {/* transparent 优先于 bgImage：透明层不能自带底图，否则会盖掉素材 */}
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
          {bare ? null : <CardBackdrop accent={accent} origin="20% 70%" watermark={title} />}
          <AbsoluteFill
            style={{
              display: "flex",
              flexDirection: "column",
              /*
               * 垂直居中，不固定上边距。
               *
               * 早先 justifyContent:flex-start + paddingTop 0.2H：4 个节点时内容
               * 只有 700px 左右，挤在上半屏，下面空掉近四成画面，看着像没排完。
               * 居中的话节点多少都能落在视觉重心上；paddingBottom 留大一点，
               * 是为了不压到底部那个「时间线」角标。
               */
              justifyContent: "center",
              padding: `${Math.round(height * 0.16)}px ${pad}px ${Math.round(height * 0.22)}px`,
            }}
          >
            {body}
          </AbsoluteFill>
        </>
      )}

      {/* 叠加形态下角标由 OverlayPlate 一起排，这里只管纯设计卡 */}
      {overlay || !label ? null : (
        <div
          style={{
            position: "absolute",
            left: pad,
            bottom: Math.round(height * 0.12),
            color: "rgba(255,255,255,0.45)",
            fontSize: Math.round(width * 0.026),
            letterSpacing: "0.24em",
            opacity: interpolate(titleIn, [0, 1], [0, 1]),
          }}
        >
          {label}
        </div>
      )}
    </AbsoluteFill>
  );
};
