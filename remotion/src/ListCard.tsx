import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import {
  BeatList,
  CardBackdrop,
  OverlayPlate,
  exitOpacity,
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
  const plateIn = springIn(frame, fps, startFrame, "float");
  const titleIn = springIn(frame, fps, startFrame);
  const ruleIn = springIn(frame, fps, startFrame, "linear");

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
            ...riseIn(titleIn, 16),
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
      />
    </>
  );

  return (
    <AbsoluteFill
      style={{
        fontFamily: FONT,
        backgroundColor: transparent ? "transparent" : undefined,
        opacity: overlay ? exitOpacity(frame, fps, exitSec) : 1,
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
          <OverlayPlate accent={accent} progress={plateIn} width={width} height={height} label={label}>
            {body}
          </OverlayPlate>
        </>
      ) : (
        <>
          <CardBackdrop accent={accent} origin="30% 26%" />
          <AbsoluteFill
            style={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "flex-start",
              padding: `${Math.round(height * 0.17)}px ${pad}px ${Math.round(height * 0.24)}px`,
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
