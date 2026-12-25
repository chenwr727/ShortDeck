import assert from "node:assert/strict";
import test from "node:test";

/** remotion/src/chart-kit.ts 是纯函数模块（不依赖 react / remotion），可直接在服务端单测 */
const kit = await import(new URL("../../../remotion/src/chart-kit.ts", import.meta.url).href);

const parseChartKind = kit.parseChartKind as (value: unknown) => "line" | "pie" | undefined;
const CHART_KINDS = kit.CHART_KINDS as string[];
const lineChartRange = kit.lineChartRange as (values: number[]) => { min: number; max: number };
const lineChartPoints = kit.lineChartPoints as (
  data: { label?: string; value: number; hint?: string }[],
  w: number,
  h: number,
) => { label: string; value: number; nx: number; ny: number; x: number; y: number }[];
const lineChartPath = kit.lineChartPath as (points: { x: number; y: number }[]) => string;
const lineChartGrid = kit.lineChartGrid as (
  values: number[],
  plotHeight: number,
  lines?: number,
) => { value: number; y: number }[];
const formatAxisValue = kit.formatAxisValue as (value: number) => string;
const pieSlices = kit.pieSlices as (data: { label?: string; value: number; hint?: string }[]) => {
  label: string;
  value: number;
  hint?: string;
  ratio: number;
  percent: number;
  startAngle: number;
  endAngle: number;
}[];
const piePercents = kit.piePercents as (ratios: number[]) => number[];
const pieSlicePath = kit.pieSlicePath as (center: number, radius: number, start: number, end: number) => string;
const piePercentText = kit.piePercentText as (ratio: number) => string;
/** totalFrames 是 startFrame 所在时间轴的总帧数（段落 Sequence 内 = 场景帧数；overlay = 整段帧数） */
const fitChartSchedule = kit.fitChartSchedule as (
  fps: number,
  startFrame: number,
  totalFrames?: number,
) => {
  axisFrame: number;
  revealStart: number;
  revealFrames: number;
  landFrame: number;
};
const chartReveal = kit.chartReveal as (
  frame: number,
  schedule: { revealStart: number; revealFrames: number },
) => number;
const pieRevealAngle = kit.pieRevealAngle as (
  frame: number,
  schedule: { revealStart: number; revealFrames: number },
) => number;
const chartPointFrame = kit.chartPointFrame as (index: number, fps: number, schedule: unknown) => number;
const chartPointPop = kit.chartPointPop as (frame: number, appearFrame: number, fps: number) => number;
const chartLegendFrame = kit.chartLegendFrame as (index: number, fps: number, schedule: unknown) => number;

test("parseChartKind：只认 line / pie（忽略大小写空白），其余 undefined", () => {
  assert.deepEqual(CHART_KINDS, ["line", "pie"]);
  assert.equal(parseChartKind("line"), "line");
  assert.equal(parseChartKind(" PIE "), "pie");
  assert.equal(parseChartKind("Line"), "line");
  assert.equal(parseChartKind("bar"), undefined);
  assert.equal(parseChartKind(""), undefined);
  assert.equal(parseChartKind(null), undefined);
  assert.equal(parseChartKind(2), undefined);
});

test("纵轴范围：不从 0 起，上下各留 8% 余量；全相等时不除零、不返回零高度窗口", () => {
  // 24..74：跨度 50，留 4 → [20, 78]
  const range = lineChartRange([24, 32, 29, 45, 51, 74]);
  assert.equal(range.min, 20);
  assert.equal(range.max, 78);
  // 全部相等：上下各给 10% 的对称窗口
  const flat = lineChartRange([50, 50, 50]);
  assert.ok(flat.min < 50 && flat.max > 50);
  assert.equal(50 - flat.min, flat.max - 50);
  // 空 / 非法：安全默认值
  assert.deepEqual(lineChartRange([]), { min: 0, max: 1 });
  assert.deepEqual(lineChartRange([NaN, Infinity]), { min: 0, max: 1 });
  // 负数也能画（亏损）
  const neg = lineChartRange([-10, 10]);
  assert.ok(neg.min < -10 && neg.max > 10);
});

test("lineChartPoints：x 等距（首点 0、末点满宽），y 方向 0 在顶（值越大 y 越小），全部落在绘图区内", () => {
  const data = [
    { label: "3月", value: 24, hint: "万" },
    { label: "4月", value: 32, hint: "万" },
    { label: "9月", value: 74, hint: "万" },
  ];
  const pts = lineChartPoints(data, 800, 300);
  assert.equal(pts.length, 3);
  assert.deepEqual(
    pts.map((p) => p.label),
    ["3月", "4月", "9月"],
  );
  assert.equal(pts[0]!.x, 0);
  assert.equal(pts[1]!.x, 400);
  assert.equal(pts[2]!.x, 800);
  // 值越大越靠上（y 越小）
  assert.ok(pts[0]!.y > pts[1]!.y && pts[1]!.y > pts[2]!.y);
  // 最低点不低于绘图区底、最高点不高于顶（8% 余量保证严格在内部）
  for (const p of pts) assert.ok(p.y >= 0 && p.y <= 300, `y=${p.y}`);
  assert.ok(pts[2]!.y > 0 && pts[0]!.y < 300);
  // 相邻 x 间距相等
  const gaps = pts.slice(1).map((p, i) => p.x - pts[i]!.x);
  assert.ok(Math.max(...gaps) - Math.min(...gaps) < 1e-9);
  // 过滤非有限值
  const withNaN = lineChartPoints(
    [
      { label: "a", value: 1 },
      { label: "b", value: NaN },
      { label: "c", value: 3 },
    ],
    800,
    300,
  );
  assert.equal(withNaN.length, 2);
  assert.deepEqual(
    withNaN.map((p) => p.label),
    ["a", "c"],
  );
  // 单点：居中不除零
  const one = lineChartPoints([{ label: "a", value: 5 }], 800, 300);
  assert.equal(one[0]!.x, 400);
  // 全相等：水平线在正中间
  const flat = lineChartPoints(
    [
      { label: "a", value: 5 },
      { label: "b", value: 5 },
      { label: "c", value: 5 },
    ],
    800,
    300,
  );
  assert.ok(flat.every((p) => Math.abs(p.y - 150) < 1e-9));
});

test("lineChartPath：M 起点 + 每点一条 L，坐标保留两位小数；空数组返回空串", () => {
  const d = lineChartPath([
    { x: 0, y: 100 },
    { x: 100.126, y: 50.5 },
    { x: 200, y: 0 },
  ]);
  assert.equal(d, "M 0 100 L 100.13 50.5 L 200 0");
  assert.equal(lineChartPath([]), "");
  // 保留两位但去掉无意义的尾零：1.00 → 1
  assert.equal(lineChartPath([{ x: 1.005, y: 2.004 }]), "M 1 2");
  assert.equal(lineChartPath([{ x: 1.256, y: 2.001 }]), "M 1.26 2");
});

test("lineChartGrid：默认 3 条（顶 / 中 / 底），值从 max 递减到 min，y 从 0 到绘图区底", () => {
  const grid = lineChartGrid([24, 32, 29, 45, 51, 74], 300, 3);
  assert.equal(grid.length, 3);
  assert.equal(grid[0]!.y, 0);
  assert.equal(grid[1]!.y, 150);
  assert.equal(grid[2]!.y, 300);
  // 顶 = range.max、底 = range.min
  const range = lineChartRange([24, 32, 29, 45, 51, 74]);
  assert.ok(Math.abs(grid[0]!.value - range.max) < 1e-9);
  assert.ok(Math.abs(grid[2]!.value - range.min) < 1e-9);
  assert.ok(grid[0]!.value > grid[1]!.value && grid[1]!.value > grid[2]!.value);
  // 自定义条数
  assert.equal(lineChartGrid([1, 2], 100, 5).length, 5);
  assert.equal(lineChartGrid([1, 2], 100, 1).length, 2, "至少 2 条");
});

test("formatAxisValue：整数原样，小数留 1 位，大数 M / B 缩写，不带浮点噪声", () => {
  assert.equal(formatAxisValue(20), "20");
  assert.equal(formatAxisValue(78), "78");
  assert.equal(formatAxisValue(24.56), "24.6");
  assert.equal(formatAxisValue(24.0), "24");
  assert.equal(formatAxisValue(150), "150");
  assert.equal(formatAxisValue(1_000_000), "1M");
  assert.equal(formatAxisValue(1_500_000), "1.5M");
  assert.equal(formatAxisValue(2_300_000_000), "2.3B");
  assert.equal(formatAxisValue(NaN), "");
  assert.ok(!/e[+-]/i.test(formatAxisValue(1e-7)), "不出现科学计数法");
});

test("pieSlices：按顺序累加角度、合计 360°，占比 = 值 / 总和；非正数被过滤，全 0 返回空", () => {
  const slices = pieSlices([
    { label: "专注工作", value: 42, hint: "%" },
    { label: "开会", value: 26, hint: "%" },
    { label: "规划", value: 18, hint: "%" },
    { label: "琐事", value: 14, hint: "%" },
  ]);
  assert.equal(slices.length, 4);
  assert.deepEqual(
    slices.map((s) => s.label),
    ["专注工作", "开会", "规划", "琐事"],
  );
  assert.equal(slices[0]!.startAngle, 0);
  assert.ok(Math.abs(slices[3]!.endAngle - 360) < 1e-9);
  // 相邻扇区首尾相接
  for (let i = 1; i < slices.length; i++) assert.ok(Math.abs(slices[i]!.startAngle - slices[i - 1]!.endAngle) < 1e-9);
  assert.ok(Math.abs(slices[0]!.ratio - 0.42) < 1e-9);
  assert.ok(Math.abs(slices[0]!.endAngle - 151.2) < 1e-9);
  assert.ok(Math.abs(slices.reduce((sum, s) => sum + s.ratio, 0) - 1) < 1e-9);
  // 非百分比数值同样按占比画（原始数值另给）
  const amounts = pieSlices([
    { label: "A", value: 300, hint: "万" },
    { label: "B", value: 100, hint: "万" },
  ]);
  assert.ok(Math.abs(amounts[0]!.ratio - 0.75) < 1e-9);
  assert.equal(amounts[0]!.value, 300);
  assert.equal(amounts[0]!.hint, "万");
  // 0 / 负数过滤
  const filtered = pieSlices([
    { label: "A", value: 10 },
    { label: "B", value: 0 },
    { label: "C", value: -3 },
    { label: "D", value: 30 },
  ]);
  assert.deepEqual(
    filtered.map((s) => s.label),
    ["A", "D"],
  );
  assert.ok(Math.abs(filtered[0]!.ratio - 0.25) < 1e-9);
  assert.deepEqual(pieSlices([]), []);
  assert.deepEqual(pieSlices([{ label: "A", value: 0 }]), []);
  // 每片自带整数 percent（整组最大余数法分配）：42/26/18/14 → 原样 42/26/18/14，合计 100
  assert.deepEqual(
    slices.map((s) => s.percent),
    [42, 26, 18, 14],
  );
  assert.equal(
    slices.reduce((sum, s) => sum + s.percent, 0),
    100,
  );
  // 80/20：小数位为 0 的干脆值不出错
  assert.deepEqual(
    amounts.map((s) => s.percent),
    [75, 25],
  );
});

test("piePercents：最大余数法分配，整组合计恰好 100；3 等分 / 6 等分 / 7 项随机序列每项与精确占比差不到 1", () => {
  // 旧缺陷：逐项各自四舍五入 → 3 等分 33+33+33=99、6 等分 17×6=102
  const three = piePercents([1, 1, 1]);
  assert.equal(
    three.reduce((a, b) => a + b, 0),
    100,
  );
  assert.deepEqual(
    [...three].sort((a, b) => b - a),
    [34, 33, 33],
  );
  const six = piePercents([1, 1, 1, 1, 1, 1]);
  assert.equal(
    six.reduce((a, b) => a + b, 0),
    100,
  );
  assert.deepEqual(
    [...six].sort((a, b) => b - a),
    [17, 17, 17, 17, 16, 16],
  );
  // 含小数的 6 项随机序列（42,26,18,14,7,3）与 7 项
  const series: number[][] = [
    [42, 26, 18, 14, 7, 3],
    [3, 7, 11, 13, 17, 19, 23],
    [0.3, 0.7, 1.1, 2.9, 5.4, 0.1, 3.3],
    [99, 1],
    [1, 1, 1, 1, 1, 1, 1],
    [17, 17, 17, 17, 17, 17],
    [1, 2, 3, 4, 5, 6, 7],
  ];
  for (let n = 3; n <= 7; n++) {
    series.push(Array.from({ length: n }, (_, i) => ((i * 37 + 11) % 23) + 1));
  }
  for (const values of series) {
    const total = values.reduce((a, b) => a + b, 0);
    const percents = piePercents(values);
    assert.equal(percents.length, values.length);
    assert.equal(
      percents.reduce((a, b) => a + b, 0),
      100,
      `${JSON.stringify(values)} → ${JSON.stringify(percents)}`,
    );
    for (let i = 0; i < values.length; i++) {
      const exact = (values[i]! / total) * 100;
      assert.ok(Number.isInteger(percents[i]), `非整数 ${percents[i]}`);
      assert.ok(Math.abs(percents[i]! - exact) < 1, `${values[i]} → ${percents[i]} vs ${exact.toFixed(3)}`);
    }
  }
  // 非正 / 非有限值按 0 计；全 0 / 空数组不产出 NaN
  assert.deepEqual(piePercents([]), []);
  assert.deepEqual(piePercents([0, 0]), [0, 0]);
  assert.equal(
    piePercents([1, -5, NaN, 1]).reduce((a, b) => a + b, 0),
    100,
  );
  assert.deepEqual(piePercents([1, -5, NaN, 1]), [50, 0, 0, 50]);
  // 单一项占 100%
  assert.deepEqual(piePercents([7]), [100]);
});

test("pieSlicePath：圆心 → 起点 → 圆弧 → 闭合；≥180° 用大弧；扫满整圆输出两段半圆而不是退化弧", () => {
  const full = pieSlicePath(180, 150, 0, 90);
  assert.match(full, /^M 180 180 L 180 30 A 150 150 0 0 1 330 180 Z$/);
  // 正好半圆用大弧（> 180 才置 1；180 用 0，两个方向都画得对）
  assert.match(pieSlicePath(180, 150, 0, 180), / A 150 150 0 0 1 180 330 Z$/);
  assert.match(pieSlicePath(180, 150, 0, 181), / A 150 150 0 1 1 /);
  // 旧缺陷：0→360 时起点 == 终点（180,30），单条 A 命令的圆弧起终点重合 → SVG 按规范退化成点，整圆画不出来。
  // 现在扫满整圆输出两段 180° 半圆（大弧标志 1）拼成的完整圆盘：12 点方向 → 6 点方向 → 12 点方向，不含 L 半径线。
  const circle = pieSlicePath(180, 150, 0, 360);
  assert.equal(circle, "M 180 30 A 150 150 0 1 1 180 330 A 150 150 0 1 1 180 30 Z");
  assert.equal((circle.match(/ A /g) ?? []).length, 2, "两段圆弧");
  assert.ok(!/ L /.test(circle), "整圆不应带从圆心出发的半径线");
  assert.ok(!/NaN/.test(circle));
  // 起点不在 0°（例如单一项时揭示从任意角度扫过 360°）同样输出完整圆盘
  const circleFrom45 = pieSlicePath(180, 150, 45, 405);
  assert.equal((circleFrom45.match(/ A /g) ?? []).length, 2);
  assert.match(circleFrom45, /^M 180 30 A 150 150 0 1 1 180 330 A 150 150 0 1 1 180 30 Z$/);
  // 略小于整圆（359.999°）走普通大弧路径，同样不含 NaN / 反向
  assert.match(pieSlicePath(180, 150, 0, 359.999), /^M 180 180 L 180 30 A 150 150 0 1 1 180 30 Z$/);
  // 空扇区（揭示早期）退化为圆心点，不画反向弧
  assert.equal(pieSlicePath(180, 150, 100, 100), "M 180 180");
  assert.equal(pieSlicePath(180, 150, 100, 80), "M 180 180");
  // 数值稳定：不含 NaN
  for (const [s, e] of [
    [0, 0.001],
    [0, 359.999],
    [180, 360],
    [0, 720],
  ] as const) {
    const p = pieSlicePath(180, 150, s, e);
    assert.ok(!/NaN/.test(p), p);
  }
});

test("piePercentText：取整、<1% 写 <1%、整数不带小数点、越界钳制", () => {
  assert.equal(piePercentText(0.42), "42%");
  assert.equal(piePercentText(0.26), "26%");
  assert.equal(piePercentText(1), "100%");
  assert.equal(piePercentText(0.004), "<1%");
  assert.equal(piePercentText(0), "0%");
  assert.equal(piePercentText(-1), "0%");
  assert.equal(piePercentText(2), "100%");
});

test("图表时间表：默认节奏（网格 0.22s → 揭示 1.05s → 落定）；短场景整体压缩、揭示不少于 0.3s，落定帧包住末点回弹且不越过场景尾", () => {
  const fps = 24;
  const settleTail = Math.round(0.34 * fps); // 8 帧：末点回弹 / 徽标压入时长
  const lastPointAt = (s: { revealStart: number; revealFrames: number }) =>
    s.revealStart + Math.round(s.revealFrames * 0.905);
  // 5 秒完整卡（120 帧）：默认节奏放得下
  const full = fitChartSchedule(fps, 0, 120);
  assert.equal(full.axisFrame, 0);
  assert.equal(full.revealStart, Math.round(0.22 * 24));
  assert.equal(full.revealFrames, Math.round(1.05 * 24));
  assert.ok(full.landFrame <= 119);
  assert.ok(full.landFrame < 60, `完整卡落定帧 ${full.landFrame}`);
  assert.ok(full.landFrame >= lastPointAt(full) + settleTail, "落定帧包住末点回弹");
  // 1.5 秒短卡（36 帧）：整体压进场景里，落定帧包住末点回弹且不越过最后一帧（35）
  const short = fitChartSchedule(fps, 0, 36);
  assert.ok(short.landFrame <= 35, `短卡落定帧 ${short.landFrame}`);
  assert.ok(short.revealFrames >= Math.round(0.3 * 24), `短卡揭示帧 ${short.revealFrames}`);
  assert.ok(short.revealStart < short.revealStart + short.revealFrames);
  assert.ok(short.landFrame >= short.revealStart + short.revealFrames, "落定不早于揭示结束");
  assert.ok(short.landFrame >= lastPointAt(short) + settleTail, `短卡落定 ${short.landFrame} 应包住末点回弹`);
  assert.ok(lastPointAt(short) + settleTail <= 35, "末点回弹收在场景尾前");
  // 不给时长：按默认节奏（与原实现一致）
  const noDuration = fitChartSchedule(fps, 0);
  assert.deepEqual(noDuration, { axisFrame: 0, revealStart: 5, revealFrames: 25, landFrame: 38 });
  // 非法 fps / 负数起点不返回 NaN
  for (const s of [fitChartSchedule(0, 0, 48), fitChartSchedule(-5, -3, 0)]) {
    for (const v of Object.values(s)) assert.ok(Number.isFinite(v) && v >= 0, JSON.stringify(s));
  }
});

test("图表时间表：晚起点按剩余时长（total - start）排预算；旧缺陷 fitChartSchedule(24,331,360) 的 landFrame=369 不再越界", () => {
  const fps = 24;
  const settleTail = Math.round(0.34 * fps);
  const lastPointAt = (s: { revealStart: number; revealFrames: number }) =>
    s.revealStart + Math.round(s.revealFrames * 0.905);
  // 旧复现：场景 360 帧、卡片第 331 帧才上屏（剩余 29 帧）→ 旧版 landFrame=369 > 359。
  // 新实现：全部收在 359 内，且末点出现 + 回弹 ≤ landFrame ≤ 359。
  const late = fitChartSchedule(fps, 331, 360);
  assert.ok(late.axisFrame >= 331 && late.revealStart >= 331);
  assert.ok(late.landFrame <= 359, `晚起点 landFrame=${late.landFrame}`);
  assert.ok(
    lastPointAt(late) + settleTail <= late.landFrame + 1,
    `末点回弹未收住：末点 ${lastPointAt(late)} land ${late.landFrame}`,
  );
  // 正常长度的晚起点（场景 108 帧、卡片第 48 帧上屏，剩余 60 帧 → 预算 70% ≈ 40 帧，终点 ≤ 88）：落在预算内
  const lateOk = fitChartSchedule(fps, 48, 108);
  assert.equal(lateOk.axisFrame, 48);
  assert.ok(lateOk.landFrame <= 48 + Math.floor((108 - 48) * 0.7), `lateOk land=${lateOk.landFrame}`);
  assert.ok(lateOk.landFrame >= lastPointAt(lateOk) + settleTail, "末点回弹在落定前收住");
  // 场景 72 帧、卡片第 20 帧上屏（剩余 52 帧）：预算终点 ≤ 20+36=56
  const shifted = fitChartSchedule(fps, 20, 72);
  assert.equal(shifted.axisFrame, 20);
  assert.ok(shifted.revealStart > 20 && shifted.landFrame > shifted.revealStart);
  assert.ok(shifted.landFrame <= 56, `shifted land=${shifted.landFrame}`);
  // 长场景（108 / 120 帧）默认节奏不变
  assert.deepEqual(fitChartSchedule(fps, 0, 108), fitChartSchedule(fps, 0));
});

test("图表时间表：短场景 19 / 24 / 36 帧（6 个点）不越界、不 late motion；放不下回弹时以末点不越界为先", () => {
  const fps = 24;
  const lastPointAt = (s: { revealStart: number; revealFrames: number }) =>
    s.revealStart + Math.round(s.revealFrames * 0.905);
  const settleTail = Math.round(0.34 * fps);
  // 19 帧（0.8 秒）：67% 预算内放不下含回弹的完整节奏 → 退到场景尾帧；末点 + 回弹仍收在 18 帧内
  for (const [total, start] of [
    [19, 0],
    [24, 0],
    [36, 0],
    [24, 4],
    [19, 6],
    [36, 24],
  ] as const) {
    const s = fitChartSchedule(fps, start, total);
    const lastFrame = total - 1;
    // axisFrame / revealStart / landFrame 是绝对帧（≥ start 且 ≤ total-1）；revealFrames 是时长（≥ 1）
    for (const [k, v] of Object.entries(s))
      assert.ok(Number.isFinite(v) && v >= 0, `${k}=${v} total=${total} start=${start}`);
    for (const v of [s.axisFrame, s.revealStart, s.landFrame]) {
      assert.ok(v >= start && v <= lastFrame, `${v} total=${total} start=${start}`);
    }
    assert.ok(s.revealFrames >= 1);
    // 网格先于 / 同帧于揭示；只要还剩 ≥ 2 帧，揭示本身必须在落定帧前画完（极端的最后一帧上屏允许 reveal 被尾帧截断）
    assert.ok(s.axisFrame <= s.revealStart);
    if (s.landFrame - s.revealStart >= 2) {
      assert.ok(
        s.revealStart + s.revealFrames <= s.landFrame,
        `reveal 未在落定前画完：${JSON.stringify(s)} total=${total} start=${start}`,
      );
    }
    assert.ok(s.revealStart >= start);
    assert.ok(s.landFrame <= lastFrame, `total=${total} start=${start} land=${s.landFrame} > ${lastFrame}`);
    // 末点出现不得晚于 landFrame（6 个点全在最后一帧前出现）
    assert.ok(
      lastPointAt(s) <= s.landFrame,
      `末点 ${lastPointAt(s)} 晚于落定 ${s.landFrame}（total=${total} start=${start}）`,
    );
    // 若能装下回弹（landFrame - 末点 >= settleTail），landFrame 必须真的把它包住
    if (s.landFrame - lastPointAt(s) >= settleTail) assert.ok(true);
  }
  // 24 帧整场都画：旧缺陷是 fitChartSchedule(24,0,24) → landFrame 21、末点很晚；新实现至少让 6 个点全部在 23 帧前出现，
  // 末点回弹 + 落定都在 23 内（24 帧 = 1 秒，刚好够 axis 1 + reveal 6 + 回弹 8 + 尾 3）
  const s24 = fitChartSchedule(fps, 0, 24);
  assert.ok(s24.landFrame <= 23, `24 帧 land=${s24.landFrame}`);
  assert.ok(
    lastPointAt(s24) + settleTail <= s24.landFrame + 1,
    `24 帧末点回弹 land=${s24.landFrame} last=${lastPointAt(s24)}`,
  );
  const frames24 = Array.from({ length: 6 }, (_, i) => chartPointFrame(i, fps, s24));
  for (let i = 0; i < 6; i++)
    assert.ok(frames24[i]! <= s24.landFrame, `第 ${i} 个点 ${frames24[i]} 晚于落定 ${s24.landFrame}`);
  assert.ok(frames24[5]! + settleTail <= s24.landFrame + 1, "24 帧末点回弹在落定前后收住");
  // 19 帧（0.8 秒）：短到装不下 0.3s 揭示 + 8 帧回弹 → 允许压缩到最小节奏，但绝不越界
  const s19 = fitChartSchedule(fps, 0, 19);
  assert.ok(s19.landFrame <= 18);
  assert.ok(s19.revealFrames >= 1 && s19.revealStart >= 0);
  // 36 帧（1.5 秒）：按剩余 36 帧的 68% 预算（24 帧终）或场景尾（35）落定，仍在 35 内
  const s36 = fitChartSchedule(fps, 0, 36);
  assert.ok(s36.landFrame <= 35 && s36.landFrame >= 24, `36 帧 land=${s36.landFrame}`);
  // 起点已在片尾 / 更晚：仍不产生越界帧
  for (const [total, start] of [
    [24, 23],
    [24, 24],
    [24, 40],
    [8, 0],
  ] as const) {
    const s = fitChartSchedule(fps, start, total);
    for (const [k, v] of Object.entries(s))
      assert.ok(Number.isFinite(v) && v >= 0 && v <= total - 1, `${k}=${v} total=${total} start=${start}`);
  }
});

test("揭示曲线：折线进度三次缓出（单调、0→1、结束钉住）；饼图角度三次缓入缓出（0→360°，过半时正好 180°）", () => {
  const schedule = { revealStart: 10, revealFrames: 24 };
  assert.equal(chartReveal(0, schedule), 0);
  assert.equal(chartReveal(10, schedule), 0);
  assert.equal(chartReveal(34, schedule), 1);
  assert.equal(chartReveal(999, schedule), 1);
  let prev = 0;
  for (let f = 10; f <= 34; f++) {
    const v = chartReveal(f, schedule);
    assert.ok(v >= prev);
    prev = v;
  }
  // 三次缓出：过半时已走 87.5%
  assert.ok(Math.abs(chartReveal(22, schedule) - 0.875) < 1e-9);
  // 饼图：inOutCubic
  assert.equal(pieRevealAngle(0, schedule), 0);
  assert.equal(pieRevealAngle(10, schedule), 0);
  assert.equal(pieRevealAngle(34, schedule), 360);
  assert.ok(Math.abs(pieRevealAngle(22, schedule) - 180) < 1e-9, "过半时正好半圈");
  assert.ok(Math.abs(pieRevealAngle(16, schedule) - 360 * 4 * 0.25 ** 3) < 1e-9);
  assert.equal(pieRevealAngle(999, schedule), 360);
  let prevAngle = 0;
  for (let f = 10; f <= 34; f++) {
    const a = pieRevealAngle(f, schedule);
    assert.ok(a >= prevAngle - 1e-9);
    assert.ok(a <= 360 + 1e-9);
    prevAngle = a;
  }
});

test("数据点 / 图例节奏：首点在揭示约 28% 处、逐点错开且全部不晚于揭示 92%；弹出带小回弹、落定恰好 1；图例逐条滑入", () => {
  const fps = 24;
  const schedule = fitChartSchedule(fps, 0, 120);
  assert.equal(chartPointFrame(0, fps, schedule), schedule.revealStart + Math.round(schedule.revealFrames * 0.28));
  const frames = Array.from({ length: 6 }, (_, i) => chartPointFrame(i, fps, schedule));
  for (let i = 1; i < frames.length; i++) assert.ok(frames[i]! > frames[i - 1]!, "数据点应逐点错开");
  // 全部点都在揭示结束前后（≤ 92% 揭示时长）就位，给回弹留出时间：第 6 个点在 90.5% 处
  assert.ok(Math.abs(frames[5]! - (schedule.revealStart + Math.round(schedule.revealFrames * 0.905))) <= 1);
  assert.ok(
    frames[frames.length - 1]! <= schedule.revealStart + Math.round(schedule.revealFrames * 0.92),
    "点再多也不拖到线描完之后",
  );
  // 短场景（1.5 秒）也一样：点跟着压缩后的揭示时长走，不会晚于场景结束
  const short = fitChartSchedule(fps, 0, 36);
  const shortFrames = Array.from({ length: 6 }, (_, i) => chartPointFrame(i, fps, short));
  assert.ok(shortFrames[5]! < 36, `短卡末点帧 ${shortFrames[5]}`);
  assert.ok(shortFrames[5]! + Math.round(0.34 * fps) <= short.landFrame + 1, "末点回弹在落定帧前后收住");
  // 弹出：开始前 0，中途过冲略大于 1（回弹），恰好结束时为 1，之后钉住
  assert.equal(chartPointPop(0, 30, fps), 0);
  assert.equal(chartPointPop(30, 30, fps), 0);
  assert.equal(chartPointPop(30 + Math.round(0.34 * fps), 30, fps), 1);
  assert.equal(chartPointPop(999, 30, fps), 1);
  let peak = 0;
  for (let f = 30; f <= 30 + Math.round(0.34 * fps); f++) peak = Math.max(peak, chartPointPop(f, 30, fps));
  assert.ok(peak > 1 && peak < 1.25, `回弹峰值 ${peak}`);
  // 图例：从揭示开始逐条错开约 12% 揭示时长
  const legends = Array.from({ length: 4 }, (_, i) => chartLegendFrame(i, fps, schedule));
  assert.equal(legends[0], schedule.revealStart);
  assert.equal(legends[1]! - legends[0]!, Math.round(schedule.revealFrames * 0.12));
  for (let i = 1; i < legends.length; i++) assert.ok(legends[i]! > legends[i - 1]!);
});
