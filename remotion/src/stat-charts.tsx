import { useCurrentFrame, useVideoConfig } from "remotion";
import {
  chartLegendFrame,
  chartPointFrame,
  chartPointPop,
  chartReveal,
  fitChartSchedule,
  formatAxisValue,
  lineChartGrid,
  lineChartPath,
  lineChartPoints,
  pieRevealAngle,
  pieSlicePath,
  pieSlices,
  type ChartSchedule,
  type StatChartPoint,
} from "./chart-kit";
import { motionProfile } from "./motion-profile";

export type StatChartProps = {
  kind: "line" | "pie";
  points: StatChartPoint[];
  accent: string;
  /** 当前数据卡宽度（1080 基准，按比例缩放所有尺寸） */
  width: number;
  /** 本轮图表的时间基准：数据卡上屏帧（整屏数据卡恒为 0） */
  startFrame: number;
  /**
   * 时间轴总帧数：段落分镜的 `<Sequence>` 内是场景总帧数，叠加卡片里是整段总帧数。
   * 时间表只用「剩余时长」= durationInFrames - startFrame（正常场景的前 68%）排节奏。
   */
  durationInFrames: number;
  /** 顶部是否还有要点行（有的话绘图区略矮，给文字留位置） */
  compact?: boolean;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
};

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

/** #rrggbb → rgba()；非法色值回退成主色 #ff5a3c */
function withAlpha(color: string, alpha: number): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color.trim());
  const hex = match ? match[1]! : "ff5a3c";
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Number(Math.min(1, Math.max(0, alpha)).toFixed(3))})`;
}

/** 饼图配色：主色 + 依次变淡的主色（同一色相的深浅梯度，比灰阶更有设计感也更能看出主次） */
function sliceColor(accent: string, index: number): string {
  const alphas = [1, 0.64, 0.44, 0.31, 0.22, 0.15];
  return withAlpha(accent, alphas[Math.min(index, alphas.length - 1)] ?? 0.15);
}

/** 所有点共用的单位（hint）：全部一致且非空才作为坐标 / 徽标单位，否则不拼单位 */
function commonUnit(points: StatChartPoint[]): string {
  const units = [...new Set(points.map((p) => (p.hint ?? "").trim()).filter(Boolean))];
  return units.length === 1 ? units[0]! : "";
}

function easeOut(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return 1 - Math.pow(1 - t, 3);
}

/** 数据点数量估算文本宽度（无 DOM 测量：数字 / 字母约 0.58 字宽，汉字 1 字宽） */
function textUnits(text: string): number {
  return [...text].reduce((sum, ch) => sum + (/[\u4e00-\u9fff]/.test(ch) ? 1 : 0.58), 0);
}

/**
 * 数据卡的图表区：折线图（默认）或饼图。全部由帧驱动，落定后静止。
 * - 折线图：网格 → 折线沿路径描出（pathLength=1 的 dashoffset）→ 数据点依次弹出 → 最新值徽标压在末尾；
 *   纵轴不从 0 起，上下留 8% 余量，趋势才看得出来。
 * - 饼图：底圆淡入后扇形按 0→360° 顺时针扫出 → 右侧图例逐条滑入（占比 + 原始数值）。
 */
export const StatChart: React.FC<StatChartProps> = ({
  kind,
  points,
  accent,
  width,
  startFrame,
  durationInFrames,
  compact,
  animationStyle,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const u = width / 1080;
  const schedule: ChartSchedule = fitChartSchedule(fps, startFrame, durationInFrames, animationStyle);
  const axisIn = easeOut((frame - schedule.axisFrame) / Math.max(1, Math.round(0.22 * fps)));
  const reveal = chartReveal(frame, schedule);

  if (kind === "pie")
    return (
      <PieChartBlock
        points={points}
        accent={accent}
        u={u}
        frame={frame}
        fps={fps}
        schedule={schedule}
        axisIn={axisIn}
        animationStyle={animationStyle}
      />
    );
  return (
    <LineChartBlock
      points={points}
      accent={accent}
      u={u}
      frame={frame}
      fps={fps}
      schedule={schedule}
      axisIn={axisIn}
      reveal={reveal}
      compact={compact}
      animationStyle={animationStyle}
    />
  );
};

const LineChartBlock: React.FC<{
  points: StatChartPoint[];
  accent: string;
  u: number;
  frame: number;
  fps: number;
  schedule: ChartSchedule;
  axisIn: number;
  reveal: number;
  compact?: boolean;
  animationStyle?: string;
}> = ({ points, accent, u, frame, fps, schedule, axisIn, reveal, compact, animationStyle }) => {
  const innerW = 864 * u;
  const leftAxis = 92 * u;
  const rightPad = 30 * u;
  const topPad = 72 * u;
  const plotW = innerW - leftAxis - rightPad;
  const plotH = (compact ? 215 : 292) * u;
  const totalH = topPad + plotH + 54 * u;
  const unit = commonUnit(points);
  const data = points.map((p) => ({ label: p.label, value: p.value, hint: p.hint }));
  const placed = lineChartPoints(data, plotW, plotH).map((p) => ({
    ...p,
    x: p.x + leftAxis,
    y: p.y + topPad,
  }));
  const d = lineChartPath(placed);
  const grid = lineChartGrid(
    data.map((p) => p.value),
    plotH,
    3,
  );
  const last = placed[placed.length - 1]!;
  const lastAppear = chartPointFrame(placed.length - 1, fps, schedule);
  const lastPop = chartPointPop(frame, lastAppear, fps, animationStyle);
  const badgeText = `${last.value}${unit}`;
  const badgeW = (textUnits(badgeText) * 40 + 46) * u;
  // 徽标以末点为中心；贴到右边界时往左收，别被画布裁掉
  const badgeX = Math.min(last.x, leftAxis + plotW - badgeW / 2 + 4 * u);
  const lineWidth = Math.max(6, 10 * u);
  const dot = 11 * u;
  // 有统一单位时刻度统一带上单位（「78万 / 49万 / 20万」），否则用缩写格式；避免「1.2M万元」这种混搭
  const axisText = (v: number) => (unit ? String(Number(v.toFixed(1))) : formatAxisValue(v));

  return (
    <div style={{ position: "relative", width: innerW, fontFamily: FONT, fontVariantNumeric: "tabular-nums" }}>
      <svg
        width={innerW}
        height={totalH}
        viewBox={`0 0 ${innerW} ${totalH}`}
        style={{ overflow: "visible", display: "block" }}
      >
        {/* 网格与纵轴刻度 */}
        <g opacity={axisIn}>
          {grid.map((g, i) => {
            const y = topPad + g.y;
            const base = i === grid.length - 1;
            return (
              <g key={`g${i}`}>
                <line
                  x1={leftAxis}
                  x2={innerW - rightPad}
                  y1={y}
                  y2={y}
                  stroke={base ? "rgba(255,255,255,0.2)" : "rgba(255,255,255,0.09)"}
                  strokeWidth={base ? 2 : 1.5}
                  strokeDasharray={base ? undefined : `${8 * u} ${10 * u}`}
                />
                <text
                  x={leftAxis - 18 * u}
                  y={y + 8 * u}
                  textAnchor="end"
                  fill="rgba(245,247,255,0.45)"
                  fontSize={24 * u}
                  fontWeight={600}
                >
                  {`${axisText(g.value)}${unit}`}
                </text>
              </g>
            );
          })}
        </g>

        {/* 折线：先一条半透明主色柔光垫底，再画清晰的粗线；都用 pathLength=1 的 dashoffset 描出 */}
        {reveal > 0.001 ? (
          <g>
            <path
              d={d}
              fill="none"
              stroke={accent}
              strokeOpacity={0.2}
              strokeWidth={lineWidth * 3.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={1}
              strokeDasharray="1 1"
              strokeDashoffset={1 - reveal}
            />
            <path
              d={d}
              fill="none"
              stroke={accent}
              strokeWidth={lineWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={1}
              strokeDasharray="1 1"
              strokeDashoffset={1 - reveal}
            />
          </g>
        ) : null}

        {/* 数据点：到各自时刻从 0 弹出（带一点回弹），白芯 + 主色粗描边 */}
        {placed.map((p, i) => {
          const pop = chartPointPop(frame, chartPointFrame(i, fps, schedule), fps, animationStyle);
          if (pop <= 0) return null;
          const peak = i === placed.length - 1;
          return (
            <g key={`p${i}`}>
              {peak ? <circle cx={p.x} cy={p.y} r={dot * 2.4 * pop} fill={withAlpha(accent, 0.18)} /> : null}
              <circle
                cx={p.x}
                cy={p.y}
                r={dot * pop}
                fill="#ffffff"
                stroke={accent}
                strokeWidth={Math.max(2, 7.5 * u)}
              />
            </g>
          );
        })}

        {/* 横轴标签：直接写在每个点正下方 */}
        <g opacity={axisIn}>
          {placed.map((p, i) => (
            <text
              key={`x${i}`}
              x={p.x}
              y={topPad + plotH + 38 * u}
              textAnchor="middle"
              fill={i === placed.length - 1 ? "rgba(245,247,255,0.85)" : "rgba(245,247,255,0.58)"}
              fontSize={26 * u}
              fontWeight={i === placed.length - 1 ? 700 : 600}
            >
              {p.label}
            </text>
          ))}
        </g>
      </svg>

      {/* 最新值徽标：最后一个数据点弹出时从底部压入，落在点上方 */}
      {lastPop > 0 ? (
        <div
          style={{
            position: "absolute",
            left: badgeX,
            top: last.y,
            transform: `translate(-50%, -142%) scale(${lastPop.toFixed(4)})`,
            transformOrigin: "bottom center",
            backgroundColor: accent,
            color: "#190c07",
            borderRadius: 14 * u,
            padding: `${13 * u}px ${23 * u}px`,
            fontSize: 40 * u,
            fontWeight: 800,
            lineHeight: 1,
            whiteSpace: "nowrap",
            fontVariantNumeric: "tabular-nums",
            boxShadow: `0 ${8 * u}px ${26 * u}px ${withAlpha(accent, 0.42)}`,
            opacity: Math.min(1, lastPop * 1.6),
          }}
        >
          {badgeText}
        </div>
      ) : null}
    </div>
  );
};

const PieChartBlock: React.FC<{
  points: StatChartPoint[];
  accent: string;
  u: number;
  frame: number;
  fps: number;
  schedule: ChartSchedule;
  axisIn: number;
  animationStyle?: string;
}> = ({ points, accent, u, frame, fps, schedule, axisIn, animationStyle }) => {
  const size = 368 * u;
  const center = 180;
  const radius = 154;
  // 百分比按整组用最大余数法分配（sum 恰好 100），不再逐项各自四舍五入导致 3 项 99 / 6 项 102
  const slices = pieSlices(points.map((p) => ({ label: p.label, value: p.value, hint: p.hint })));
  const revealAngle = pieRevealAngle(frame, schedule);
  const total = slices.reduce((sum, s) => sum + s.value, 0);
  const unit = commonUnit(points);
  // 数值本身就是百分比（单位 % 且合计约 100）时，占比与原始值相同，不必重复写一遍
  const rawIsPercent = unit === "%" && Math.abs(total - 100) < 0.6;
  const profile = motionProfile(animationStyle);
  const legendFrames =
    profile.style === "standard"
      ? Math.max(1, Math.round(0.26 * fps))
      : Math.max(1, Math.round(0.26 * fps * profile.time));
  const legendIn = easeOut((frame - schedule.revealStart) / legendFrames);

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 30 * u,
        width: 864 * u,
        fontFamily: FONT,
        fontVariantNumeric: "tabular-nums",
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 360 360"
        style={{ flex: "0 0 auto", overflow: "visible", display: "block" }}
      >
        <circle cx={center} cy={center} r={radius} fill="rgba(255,255,255,0.055)" opacity={axisIn} />
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="rgba(255,255,255,0.08)"
          strokeWidth={2}
          opacity={axisIn}
        />
        {slices.map((slice, i) => {
          const end = Math.min(slice.endAngle, revealAngle);
          // 整圆（单一片占 100%）时 start==end，不能用 end <= start + 0.001 判空——按已扫过的角度判断；
          // 其余扇区扫过角 ≤ 0.001° 的揭示早期不画（避免反向弧）
          if (end - slice.startAngle <= 0.001) return null;
          return (
            <path
              key={`s${i}`}
              d={pieSlicePath(center, radius, slice.startAngle, end)}
              fill={sliceColor(accent, i)}
              stroke="rgba(9,12,20,0.6)"
              strokeWidth={3}
              strokeLinejoin="round"
            />
          );
        })}
      </svg>

      <div
        style={{
          flex: 1,
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          gap: 8 * u,
          justifyContent: "center",
          opacity: legendIn,
        }}
      >
        {slices.map((slice, i) => {
          const appear = chartLegendFrame(i, fps, schedule);
          const pop = easeOut((frame - appear) / Math.max(1, Math.round(0.26 * fps)));
          const color = sliceColor(accent, i);
          return (
            <div
              key={`l${i}`}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12 * u,
                padding: `${9 * u}px ${15 * u}px`,
                borderRadius: 14 * u,
                backgroundColor: "rgba(255,255,255,0.055)",
                border: "1px solid rgba(255,255,255,0.07)",
                opacity: pop,
                transform: `translateX(${((1 - pop) * 22 * u).toFixed(2)}px)`,
              }}
            >
              <div
                style={{ width: 16 * u, height: 16 * u, borderRadius: 99, backgroundColor: color, flex: "0 0 auto" }}
              />
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  color: "rgba(245,247,255,0.92)",
                  fontSize: 29 * u,
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                }}
              >
                {slice.label}
              </div>
              {!rawIsPercent ? (
                <div
                  style={{ color: "rgba(245,247,255,0.5)", fontSize: 21 * u, fontWeight: 600, whiteSpace: "nowrap" }}
                >
                  {`${slice.value}${slice.hint ?? ""}`}
                </div>
              ) : null}
              <div
                style={{
                  color: "#f5f7ff",
                  fontSize: 32 * u,
                  fontWeight: 800,
                  whiteSpace: "nowrap",
                  minWidth: 76 * u,
                  textAlign: "right",
                }}
              >
                {`${slice.percent}%`}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
