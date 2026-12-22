import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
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
import { wrapPhrase } from "./text";

/** 数据卡：放大的主数字配柱状对比 */
export type StatBar = {
  label: string;
  value: number;
  hint?: string;
};

/** 主数字与其配套信息，后端把这些字段摊平成一个 stat 对象 */
export type StatPayload = {
  /** 主数字，如「12%」「1.4 万亿」 */
  value: string;
  /** 数字前的说明，如「家庭财富占比」 */
  caption?: string;
  /** 数字下方的一句结论 */
  note?: string;
  /** 可选对比条：给 2-4 项，用于「A vs B」的占比 */
  bars?: StatBar[];
};

export type StatCardProps = {
  title?: string;
  stat?: StatPayload;
  /** 逐条上屏的要点：到各自的秒数才出现，替代 note */
  beats?: Beat[];
  label?: string;
  accent?: string;
  /** 底图（素材帧的 data URI）；传了就走「叠加」形态 */
  bgImage?: string;
  /** 排版：stack 数字在上柱状在下（默认），split 左右并排 */
  variant?: StatVariant;
  /** 只输出透明的信息层，不含背景，给 ffmpeg overlay 用 */
  transparent?: boolean;
  /** 透明层：整张卡在段内第几秒出现（由后端按数字出现的台词算） */
  startSec?: number;
  /** 只对透明层生效：整张卡在段内第几秒前淡出退场 */
  exitSec?: number;
  /** 不画自带背景，交给 ParagraphScene 统一铺 StageBackdrop */
  bare?: boolean;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

const MAX_BARS = 4;
const EMPTY_STAT: StatPayload = { value: "—" };

export type StatVariant = "stack" | "split";

/** 把大数字拆成「前缀 + 阿拉伯数字 + 后缀」，用于入场时数字滚动；拆不出返回 null */
function splitNumericValue(value: string): { prefix: string; target: number; decimals: number; suffix: string } | null {
  const match = /^(\D*?)(\d+(?:\.\d+)?)(.*)$/.exec(value.trim());
  if (!match) return null;
  const target = Number(match[2]);
  if (!Number.isFinite(target)) return null;
  const decimals = (match[2] ?? "").split(".")[1]?.length ?? 0;
  return { prefix: match[1] ?? "", target, decimals, suffix: match[3] ?? "" };
}

export const StatCard: React.FC<StatCardProps> = ({
  title = "",
  stat = EMPTY_STAT,
  beats,
  label = "数据",
  accent = "#ff5a3c",
  bgImage,
  variant = "stack",
  transparent = false,
  startSec = 0,
  exitSec,
  bare = false,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const overlay = Boolean(bgImage) || transparent;
  const pad = Math.round(width * (overlay ? 0.075 : 0.1));
  const split = variant === "split";

  const { value, caption = "", note = "", bars = [] } = stat;
  const list = bars.slice(0, MAX_BARS);
  const max = Math.max(...list.map((b) => Math.abs(b.value)), 1);
  /* 阿拉伯数字做位滚动（零 → 目标值）；中文数字/约数保持静态 */
  const numeric = splitNumericValue(value);

  /*
   * 板子跟着内容出现：叠加形态下有要点就从第一条要说的事开始，
   * 其余元素相对板子入场错开。
   */
  const beatStart = overlay && beats && beats.length > 0 ? plateStartFrame(fps, ...beats.map((b) => b.at)) : 0;
  /*
   * 后端定位到主数字被念出的时刻；透明层要等那一刻再整卡上屏。
   * 有 startSec 时板子只等主数字，不能再去等第一条要点 —— 要点是
   * 绝对时间，等它会把整张卡拖到第一句要点才出现。
   */
  const startFrame = overlay ? (startSec > 0 ? Math.round(startSec * fps) : beatStart) : 0;
  const captionIn = springIn(frame, fps, startFrame);
  const valueIn = springIn(frame, fps, startFrame + 4);
  const noteIn = springIn(frame, fps, startFrame + 12);
  const plateIn = springIn(frame, fps, startFrame, "float");
  // 离场：文字 / 板子先淡，压暗罩后揭；没有 exitSec 时恒为 1
  const fade = exitFades(frame, fps, exitSec);

  /* 大数字从 0 滚到目标值，与「落定」缩放同步收束 */
  const countIn = interpolate(frame, [startFrame + 4, startFrame + 28], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const displayedValue =
    numeric && countIn < 1
      ? `${numeric.prefix}${(numeric.target * countIn).toFixed(numeric.decimals)}${numeric.suffix}`
      : value;

  // 数字轻微上浮收束，读起来有「落定」的感觉
  const settle = interpolate(frame - startFrame, [4, 30], [1.06, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  /*
   * 字号按「这段字占多宽」定：汉字宽≈字号，阿拉伯数字约半字宽，
   * 折算成等效字数后收进可用宽度。
   */
  const rawSize = width * (split ? 0.16 : overlay ? 0.2 : 0.27);
  const valueWidthUnits = [...value].reduce((sum, ch) => sum + (/[\u4e00-\u9fff]/.test(ch) ? 1 : 0.58), 0);
  const plateInner = width - (overlay ? Math.round(width * 0.075) * 2 : Math.round(width * 0.1) * 2);
  // 0.86 给两侧留余量，汉字撑满整行会挤得没有呼吸
  const valueRoom = (split ? Math.round(width * 0.44) : plateInner) * 0.86;
  const fitByWidth = valueWidthUnits > 0 ? valueRoom / (valueWidthUnits * rawSize) : 1;
  /*
   * 比例值（「五分之一」「三分之一」）不是数量，按整行大字铺满会喧宾夺主，
   * 旁边的说明反而被挤到板子下部。这类值收到七成字号，读起来才像一句判断。
   * 「百分之二十」是百分比不是分数，仍然按大数字排。
   */
  const isRatio = /^(?!百分之)[零一二三四五六七八九十百千万几]+分之[零一二三四五六七八九十百千万几]+$/.test(
    value.trim(),
  );
  const ratioScale = isRatio ? 0.7 : 1;
  const valueSize = Math.round(rawSize * ratioScale * Math.min(1, Math.max(0.34, fitByWidth)));

  /*
   * 说明按标点断行。split 时左栏只有 44% 宽，CSS 按字符硬折会留下
   * 「房租、人工、客流都不 / 一样」这种孤字；按小句断成两行更整齐。
   */
  const noteSize = Math.round(width * (overlay ? 0.036 : 0.042));
  const noteRoom = split ? Math.round(width * 0.44) : overlay ? width - pad * 3 : width - pad * 2;
  const noteLines = note ? wrapPhrase(note, Math.max(6, Math.floor(noteRoom / (noteSize * 1.0)))) : [];

  /* 左半：主数字与说明；split 时与柱状并排，stack 时上下排列 */
  const headBlock = (
    <>
      {caption ? (
        <div
          style={{
            color: "rgba(245,247,255,0.55)",
            fontSize: Math.round(width * 0.032),
            letterSpacing: "0.14em",
            marginBottom: Math.round(width * 0.024),
            ...riseIn(captionIn, 12),
          }}
        >
          {caption}
        </div>
      ) : null}

      <div
        style={{
          color: accent,
          fontSize: valueSize,
          fontWeight: 800,
          lineHeight: 1,
          letterSpacing: "-0.01em",
          whiteSpace: "nowrap",
          transform: `scale(${settle.toFixed(4)})`,
          transformOrigin: "left center",
          opacity: valueIn,
        }}
      >
        {displayedValue}
      </div>

      {beats && beats.length > 0 ? (
        <BeatList
          beats={beats}
          accent={accent}
          width={width}
          size={Math.round(width * (overlay ? 0.04 : 0.046))}
          /* 可用宽度分三种：split 只占左半栏，overlay 多一层 margin，其余是内宽 */
          room={split ? Math.round(width * 0.44) : overlay ? width - pad * 3 : width - pad * 2}
          /* split 时上方是 160px 高的数字，需要更多呼吸 */
          gapTop={split ? Math.round(width * 0.05) : undefined}
        />
      ) : null}

      {note ? (
        <div
          style={{
            marginTop: Math.round(width * (beats && beats.length > 0 ? 0.022 : overlay ? 0.03 : 0.045)),
            color: "rgba(245,247,255,0.82)",
            fontSize: noteSize,
            lineHeight: 1.45,
            whiteSpace: "nowrap",
            ...riseIn(noteIn, 12),
          }}
        >
          {noteLines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      ) : null}
    </>
  );

  /* 右半：柱状对比 */
  const barsBlock =
    list.length > 0 ? (
      <div
        style={{
          marginTop: split ? 0 : Math.round(width * (overlay ? 0.05 : 0.09)),
          display: "flex",
          flexDirection: "column",
          gap: Math.round(width * (overlay ? 0.028 : 0.038)),
          // split 时柱状占右侧固定宽度，左侧数字才有空间
          ...(split ? { flex: 1, minWidth: 0 } : {}),
        }}
      >
        {list.map((bar, i) => {
          const grow = springIn(frame, fps, startFrame + 16 + i * 5, "linear");
          const ratio = Math.abs(bar.value) / max;
          // 高亮最高的一项；并列最高的会一起亮，正好画出「没再涨」
          const peak = Math.abs(bar.value) === max;
          const color = peak ? accent : "rgba(255,255,255,0.25)";

          return (
            <div key={`${bar.label}-${i}`}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "baseline",
                  marginBottom: Math.round(width * 0.014),
                  opacity: grow,
                  transform: `translateY(${snapPx((1 - grow) * 8)}px)`,
                }}
              >
                <span
                  style={{
                    color: "rgba(245,247,255,0.75)",
                    // split 时右栏更窄，字号收小并禁止字符级硬折，避免「…扒 / 鸡」
                    fontSize: Math.round(width * (split ? 0.03 : 0.033)),
                    whiteSpace: "nowrap",
                  }}
                >
                  {bar.label}
                </span>
                <span
                  style={{
                    color: peak ? accent : "rgba(245,247,255,0.5)",
                    fontSize: Math.round(width * 0.032),
                    fontWeight: 600,
                  }}
                >
                  {/* 数值 + 单位一起显示；不硬补 %，数据卡不一定是占比 */}
                  {`${bar.value}${bar.hint ?? ""}`}
                </span>
              </div>
              <div
                style={{
                  height: Math.max(6, Math.round(width * 0.014)),
                  width: "100%",
                  backgroundColor: "rgba(255,255,255,0.07)",
                  borderRadius: 99,
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    height: "100%",
                    width: `${(ratio * grow * 100).toFixed(2)}%`,
                    backgroundColor: color,
                    borderRadius: 99,
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    ) : null;

  const body = (
    <>
      {title ? (
        <div
          style={{
            color: "#f5f7ff",
            fontSize: Math.round(width * (overlay ? 0.044 : 0.05)),
            fontWeight: 700,
            marginBottom: Math.round(width * (overlay ? 0.045 : 0.075)),
            ...riseIn(captionIn, 16),
          }}
        >
          {title}
        </div>
      ) : null}

      {split ? (
        /* 左右并排：数字在左、柱状在右 */
        <div style={{ display: "flex", alignItems: "center", gap: Math.round(width * 0.06) }}>
          <div style={{ flexShrink: 0, maxWidth: Math.round(width * 0.44) }}>{headBlock}</div>
          {barsBlock}
        </div>
      ) : (
        <>
          {headBlock}
          {barsBlock}
        </>
      )}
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
          <OverlayPlate accent={accent} progress={plateIn} exit={fade} width={width} height={height} label={label}>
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
              justifyContent: "flex-start",
              padding: `${Math.round(height * 0.2)}px ${pad}px ${Math.round(height * 0.26)}px`,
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
            opacity: captionIn,
          }}
        >
          {label}
        </div>
      )}
    </AbsoluteFill>
  );
};
