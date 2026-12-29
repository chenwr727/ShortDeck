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
import { motionProfile } from "./motion-profile";
import { wrapPhrase } from "./text";
import {
  STAT_BAR_FIRST_DELAY_SEC,
  fitStatBarSchedules,
  formatBarCount,
  peakGlowRadius,
  statBarState,
  statValueWindow,
} from "./stat-motion-kit";
import { CHART_MAX_POINTS, type ChartKind } from "./chart-kit";
import { StatChart } from "./stat-charts";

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
  /** 可选对比条：给 2-6 项，用于「A vs B」的占比；超过 6 根只画前 6 根 */
  bars?: StatBar[];
  /**
   * 可选图表：把同一组数字画成折线图（"line"，看趋势）或饼图（"pie"，看构成）。
   * 有图表时不再画柱子；数据点优先取 chart.points，其次复用 bars。
   * 点数：折线至少 2 项（1 个点没有趋势可言）；饼图 1~6 项都算有效（只有一项时是占满 100% 的整圆）。
   */
  chart?: {
    kind: ChartKind;
    /** 折线图按顺序给（时间序列）；饼图给构成项。缺省复用 bars */
    points?: StatBar[];
  };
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
  /**
   * 旁白把这个大数字念完的时刻（秒），与 frame 同一时间基准（透明层 / 整卡是段内绝对秒数，
   * 段落分镜里是场景内秒数）。传了就让数字滚动落在这一刻前 1 帧；缺省沿用旧版固定 24 帧节奏。
   */
  valueAtSec?: number;
  /** 只对透明层生效：整张卡在段内第几秒前淡出退场 */
  exitSec?: number;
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

/** 与后端 cards.ts 的 STAT_MAX_BARS 保持一致：5 根明细 + 1 根「其他」 */
const MAX_BARS = 6;
/** 超过 4 根时收紧行距让 6 根也放得进叠加板子的可用带，4 根及以下的观感不变 */
const DENSE_BAR_COUNT = 4;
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
  animationStyle,
  compact = false,
  valueAtSec,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();
  const overlay = Boolean(bgImage) || transparent;
  const pad = Math.round(width * (overlay ? 0.075 : 0.1));
  const splitVariant = variant === "split";

  const { value, caption = "", note = "", bars = [] } = stat;
  /*
   * 图表模式：有 chart 且点数够就画图表，柱子让位（不再两条图表叠在同一屏）。
   * 折线要 ≥ 2 个正数点（1 个点没有趋势）；饼图 ≥ 1 个就够（单一项 = 占 100% 的整圆，旧条件把它误判成没数据）。
   */
  const chartKind = stat.chart?.kind === "line" || stat.chart?.kind === "pie" ? stat.chart.kind : undefined;
  const chartSource = (stat.chart?.points ?? bars).filter((p) => p && Number.isFinite(p.value) && p.value > 0);
  const chartPoints = chartKind ? chartSource.slice(0, CHART_MAX_POINTS) : [];
  const chartMinPoints = chartKind === "pie" ? 1 : 2;
  const chartActive = Boolean(chartKind) && chartPoints.length >= chartMinPoints;
  /* 横排变体遇到图表时改走上下排列：右栏只剩约三成宽，折线 / 饼图塞进去字会小到看不见，柱子照旧横排 */
  const split = splitVariant && !chartActive;
  const list = chartActive ? [] : bars.slice(0, MAX_BARS);
  /** 密集排布（5~6 根）时压缩标签行与柱子之间的间距、略收字号 */
  const dense = list.length > DENSE_BAR_COUNT;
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
  /*
   * 柱子逐根生长的时间表：完整卡片按默认节奏（大数字落定后 1.25 秒起第一根）；
   * 段落分镜里的同款卡可能只有一两秒，按「剩余时长」(durationInFrames - startFrame) 压缩，
   * 保证切场前已经填满落定、且最后一帧不越过场景尾。
   * 必须放在 startFrame 之后：overlay 且 startSec 为 0 时起点来自 beatStart。
   * 这里的 durationInFrames 在段落分镜的 `<Sequence>` 内是场景总帧数（startFrame=0），
   * 在叠加 / 透明层里是整段帧数（startFrame 是卡片上屏的绝对帧）——两种情形都传它本身。
   */
  const profile = motionProfile(animationStyle);
  const stagger = (frames: number) => (profile.style === "standard" ? frames : Math.round(frames * profile.stagger));
  /*
   * 大数字的滚动窗口：默认 start+4 ~ start+28；后端定位到「这个数字被念完」的时刻后，
   * 落点对到那一刻前 1 帧（滚动最长仍是 24 帧）。非数字文案（「七成」「约数」）不参与对齐。
   */
  const valueWindow = statValueWindow(startFrame, fps, numeric ? valueAtSec : undefined, durationInFrames);
  /*
   * 按台词对齐时，柱子（以及图表）等大数字真正落定后再起：数字没出现之前柱子先动，
   * 观众会先看到一屏空板。提前量仍沿用默认的 1.25 秒，对齐后整体后移。
   */
  const contentStart = valueWindow.aligned
    ? Math.max(startFrame, valueWindow.endFrame + 2 - Math.round(STAT_BAR_FIRST_DELAY_SEC * fps))
    : startFrame;
  const barSchedules = fitStatBarSchedules(list.length, fps, contentStart, durationInFrames, animationStyle);
  const captionIn = springIn(frame, fps, startFrame, "spring", animationStyle);
  const valueIn = springIn(
    frame,
    fps,
    valueWindow.aligned ? valueWindow.startFrame : startFrame + stagger(4),
    "spring",
    animationStyle,
  );
  const noteIn = springIn(frame, fps, startFrame + stagger(12), "spring", animationStyle);
  const plateIn = springIn(frame, fps, startFrame, "float", animationStyle);
  // 离场：文字 / 板子先淡，压暗罩后揭；没有 exitSec 时恒为 1
  const fade = exitFades(frame, fps, exitSec);

  /* 大数字从 0 滚到目标值，与「落定」缩放同步收束 */
  const countIn = interpolate(frame, [valueWindow.startFrame, valueWindow.endFrame], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const displayedValue =
    numeric && countIn < 1
      ? `${numeric.prefix}${(numeric.target * countIn).toFixed(numeric.decimals)}${numeric.suffix}`
      : value;

  // 数字轻微上浮收束，读起来有「落定」的感觉
  // 落定缩放终值 1、初值 1.06：只缩「偏离终态」的幅度；standard 下与旧值完全一致
  const settleFrom = profile.style === "standard" ? 1.06 : 1 + 0.06 * profile.amplitude;
  // 滚动起点到落点 + 2 帧内收完缩放；缺省窗口（start+4..start+28）下与旧版 [4, 30] 逐帧一致
  const settle =
    numeric && valueWindow.aligned
      ? interpolate(
          frame - valueWindow.startFrame,
          [0, valueWindow.endFrame - valueWindow.startFrame + 2],
          [settleFrom, 1],
          {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          },
        )
      : interpolate(frame - startFrame, [4, 30], [settleFrom, 1], {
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
            ...riseIn(captionIn, 12, animationStyle),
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
          // 等宽数字：滚动时每位宽度不跳，落定瞬间不左右抖
          fontVariantNumeric: "tabular-nums",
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
          animationStyle={animationStyle}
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
            ...riseIn(noteIn, 12, animationStyle),
          }}
        >
          {noteLines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      ) : null}
    </>
  );

  /* 右半：柱状对比；选了图表则同一位置换成折线图 / 饼图 */
  const barsBlock =
    chartActive && chartKind ? (
      <div
        style={{
          marginTop: Math.round(width * (overlay ? 0.055 : 0.085)),
          display: "flex",
          alignItems: "center",
        }}
      >
        <StatChart
          kind={chartKind}
          points={chartPoints}
          accent={accent}
          width={width}
          startFrame={contentStart}
          durationInFrames={durationInFrames}
          compact={Boolean(beats && beats.length > 0)}
          animationStyle={animationStyle}
        />
      </div>
    ) : list.length > 0 ? (
      <div
        style={{
          marginTop: split ? 0 : Math.round(width * (overlay ? 0.05 : 0.09) * (dense ? 0.6 : 1)),
          display: "flex",
          flexDirection: "column",
          gap: Math.round(width * (overlay ? 0.028 : 0.038) * (dense ? 0.5 : 1)),
          // split 时柱状占右侧固定宽度，左侧数字才有空间
          ...(split ? { flex: 1, minWidth: 0 } : {}),
        }}
      >
        {list.map((bar, i) => {
          // 大数字落定后柱子逐根出现：标签先浮入，条从 0 填到目标长度，数值同步滚动
          const schedule = barSchedules[i]!;
          const state = statBarState(frame, schedule, fps);
          const grow = state.appear;
          const ratio = Math.abs(bar.value) / max;
          // 高亮最高的一项；并列最高的会一起亮，正好画出「没再涨」
          const peak = Math.abs(bar.value) === max;
          const color = peak ? accent : "rgba(255,255,255,0.25)";
          const glow = peak ? peakGlowRadius(state.fill, width) : 0;

          return (
            <div key={`${bar.label}-${i}`}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "baseline",
                  marginBottom: Math.round(width * (dense ? 0.008 : 0.014)),
                  opacity: grow,
                  transform: `translateY(${snapPx((1 - grow) * 8)}px)`,
                }}
              >
                <span
                  style={{
                    color: "rgba(245,247,255,0.75)",
                    // split 时右栏更窄，字号收小并禁止字符级硬折，避免「…扒 / 鸡」
                    fontSize: Math.round(width * (split ? 0.03 : 0.033) * (dense ? 0.9 : 1)),
                    whiteSpace: "nowrap",
                  }}
                >
                  {bar.label}
                </span>
                <span
                  style={{
                    color: peak ? accent : "rgba(245,247,255,0.5)",
                    fontSize: Math.round(width * 0.032 * (dense ? 0.92 : 1)),
                    fontWeight: 600,
                    // 等宽数字：滚动时整行宽度不抖
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {/* 数值 + 单位一起显示；不硬补 %，数据卡不一定是占比 */}
                  {`${formatBarCount(bar.value, state.fill)}${bar.hint ?? ""}`}
                </span>
              </div>
              <div
                style={{
                  height: Math.max(6, Math.round(width * 0.014)),
                  width: "100%",
                  backgroundColor: "rgba(255,255,255,0.07)",
                  borderRadius: 99,
                  // 峰值条填充时带一圈主色柔光（落在轨道外侧，不被裁掉）；非峰值条没有
                  boxShadow:
                    glow > 0 ? `0 0 ${glow}px ${Math.max(1, Math.round(glow * 0.25))}px ${accent}55` : undefined,
                }}
              >
                <div
                  style={{
                    height: "100%",
                    width: `${(ratio * state.fill * 100).toFixed(2)}%`,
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
            ...riseIn(captionIn, 16, animationStyle),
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
        /* 上下排列；选了图表时「横排」变体也走这里（见 split 的定义） */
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
