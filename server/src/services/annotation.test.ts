import assert from "node:assert/strict";
import test from "node:test";

/** remotion/src/annotation-kit.ts 是纯函数模块（不依赖 react / remotion），可直接在服务端单测 */
const kit = await import(new URL("../../../remotion/src/annotation-kit.ts", import.meta.url).href);

const parseAnnotation = kit.parseAnnotation as (value: unknown) => "underline" | "circle" | "strike" | undefined;
const normalizeAnnotation = kit.normalizeAnnotation as (value: unknown) => "underline" | "circle" | "strike";
const resolveAnnotation = kit.resolveAnnotation as (
  kind: "underline" | "circle" | "strike",
  accentLineCount: number,
) => "underline" | "circle" | "strike";
const annotationDrawFrames = kit.annotationDrawFrames as (kind: string, fps: number) => number;
const annotationProgress = kit.annotationProgress as (frame: number, start: number, duration: number) => number;
const annotationStartFrame = kit.annotationStartFrame as (
  kind: string,
  lastEnd: number,
  fps: number,
  override?: number,
) => number;
const annotationStrokeWidth = kit.annotationStrokeWidth as (kind: string, fontSize: number) => number;
const annotationPadding = kit.annotationPadding as (kind: string, fontSize: number) => { padX: number; padY: number };
const handCirclePath = kit.handCirclePath as (w: number, h: number, stroke: number, seed?: number) => string;
const handStrikePath = kit.handStrikePath as (w: number, h: number, stroke: number, seed?: number) => string;
const DRAW_SEC = kit.ANNOTATION_DRAW_SEC as Record<"underline" | "circle" | "strike", number>;
const KINDS = kit.ANNOTATION_KINDS as ("underline" | "circle" | "strike")[];

/** 从 "M x y C x1 y1, x2 y2, x y ..." 里解析出所有锚点与控制点，返回坐标对 */
function parsePoints(d: string): { x: number; y: number }[] {
  const nums = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  const pts: { x: number; y: number }[] = [];
  // 起点 M x y + 每组 C 是 6 个数：全部都是路径上的点（锚点或控制点）
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i]!, y: nums[i + 1]! });
  return pts;
}

test("parseAnnotation / normalizeAnnotation：只认 underline / circle / strike（忽略大小写与空白），其余回落 underline", () => {
  assert.deepEqual(KINDS, ["underline", "circle", "strike"]);
  assert.equal(parseAnnotation("circle"), "circle");
  assert.equal(parseAnnotation(" STRIKE "), "strike");
  assert.equal(parseAnnotation("Underline"), "underline");
  assert.equal(parseAnnotation(""), undefined);
  assert.equal(parseAnnotation("marker"), undefined);
  assert.equal(parseAnnotation("circles"), undefined);
  assert.equal(parseAnnotation(undefined), undefined);
  assert.equal(parseAnnotation(null), undefined);
  assert.equal(parseAnnotation(1), undefined);
  assert.equal(parseAnnotation({ kind: "circle" }), undefined);
  // 缺省一律 underline：旧版行为
  assert.equal(normalizeAnnotation(undefined), "underline");
  assert.equal(normalizeAnnotation("bogus"), "underline");
  assert.equal(normalizeAnnotation("strike"), "strike");
});

test("落笔时长：圈注最慢、删除线最快、强调线沿用旧值 0.42s；帧数随 fps 换算且不低于 6 帧", () => {
  assert.equal(DRAW_SEC.underline, 0.42);
  assert.ok(DRAW_SEC.circle > DRAW_SEC.underline);
  assert.ok(DRAW_SEC.strike < DRAW_SEC.underline);
  for (const fps of [24, 30, 60]) {
    for (const kind of KINDS) {
      const frames = annotationDrawFrames(kind, fps);
      assert.ok(Number.isInteger(frames) && frames >= 6, `${kind}@${fps}`);
      assert.ok(Math.abs(frames / fps - DRAW_SEC[kind]!) <= 1 / fps + 1e-9, `${kind}@${fps}: ${frames}`);
    }
  }
  // 强调线在 24fps 下与旧版 Math.round(24 * 0.42) = 10 帧一致
  assert.equal(annotationDrawFrames("underline", 24), Math.max(6, Math.round(24 * 0.42)));
  assert.equal(annotationDrawFrames("underline", 24), 10);
  // 非法 fps 兜底成 24，不返回 NaN / 0
  assert.equal(annotationDrawFrames("circle", 0), annotationDrawFrames("circle", 24));
  assert.equal(annotationDrawFrames("circle", NaN), annotationDrawFrames("circle", 24));
  assert.ok(annotationDrawFrames("circle", -5) >= 6);
});

test("落笔进度：开始前恒 0、结束时恰好 1、中段单调递增且为三次缓出（先快后慢），越界钳制", () => {
  for (const kind of KINDS) {
    const duration = annotationDrawFrames(kind, 24);
    assert.equal(annotationProgress(0, 10, duration), 0);
    assert.equal(annotationProgress(9, 10, duration), 0);
    assert.equal(annotationProgress(10, 10, duration), 0);
    assert.equal(annotationProgress(10 + duration, 10, duration), 1);
    assert.equal(annotationProgress(999, 10, duration), 1);
    let prev = 0;
    for (let f = 10; f <= 10 + duration; f++) {
      const value = annotationProgress(f, 10, duration);
      assert.ok(value >= prev, `${kind} f=${f} 不单调`);
      assert.ok(value >= 0 && value <= 1);
      prev = value;
    }
    // 三次缓出：进度过半的时刻应已走过 87.5%（1 - 0.5^3）的路程
    assert.ok(Math.abs(annotationProgress(10 + duration / 2, 10, duration) - 0.875) < 1e-9, kind);
  }
  // 时长非法（0 / 负）不除零，仍当作 1 帧走完
  assert.equal(annotationProgress(5, 5, 0), 0);
  assert.equal(annotationProgress(6, 5, 0), 1);
  assert.equal(annotationProgress(6, 5, -3), 1);
});

test("落笔起点：强调线比最后落定早 0.18s（旧节奏），圈注晚 0.04s、删除线早 0.04s；显式起点优先，不早于 0", () => {
  const fps = 24;
  const lastEnd = 40;
  assert.equal(annotationStartFrame("underline", lastEnd, fps), 40 - Math.round(24 * 0.18));
  assert.equal(annotationStartFrame("circle", lastEnd, fps), 40 + Math.round(24 * 0.04));
  assert.equal(annotationStartFrame("strike", lastEnd, fps), 40 - Math.round(24 * 0.04));
  // 圈注等字完全清楚再动笔，不早于删除线，更不早于强调线
  assert.ok(annotationStartFrame("circle", lastEnd, fps) >= lastEnd);
  assert.ok(annotationStartFrame("strike", lastEnd, fps) >= annotationStartFrame("underline", lastEnd, fps));
  // 显式起点原样采用（编辑器 / 测试可钉死）
  assert.equal(annotationStartFrame("circle", lastEnd, fps, 12), 12);
  assert.equal(annotationStartFrame("underline", lastEnd, fps, 0), 0);
  // 场景很短时钳到 0
  assert.equal(annotationStartFrame("underline", 2, fps), 0);
  assert.equal(annotationStartFrame("strike", 0, fps), 0);
});

test("笔触与外扩：删除线最粗、圈注居中、强调线沿用旧值；只有圈注 / 删除线外扩留白", () => {
  const size = 100;
  assert.equal(annotationStrokeWidth("underline", size), Math.max(3, Math.round(size * 0.06)));
  assert.ok(annotationStrokeWidth("strike", size) > annotationStrokeWidth("circle", size));
  assert.ok(annotationStrokeWidth("circle", size) > annotationStrokeWidth("underline", size));
  // 字号再小也有下限，不会细到发丝
  assert.ok(annotationStrokeWidth("underline", 10) >= 3);
  assert.ok(annotationStrokeWidth("circle", 10) >= 4);
  assert.ok(annotationStrokeWidth("strike", 10) >= 4);
  // 圈注横竖都外扩；删除线只横向出锋；强调线不外扩（贴词下方）
  const circle = annotationPadding("circle", size);
  assert.ok(circle.padX > 0 && circle.padY > 0);
  const strike = annotationPadding("strike", size);
  assert.ok(strike.padX > 0 && strike.padY === 0);
  assert.deepEqual(annotationPadding("underline", size), { padX: 0, padY: 0 });
  // 非法字号按 96 处理，不返回 NaN
  for (const kind of KINDS) {
    assert.ok(Number.isFinite(annotationStrokeWidth(kind, NaN)));
    const pad = annotationPadding(kind, NaN);
    assert.ok(Number.isFinite(pad.padX) && Number.isFinite(pad.padY));
  }
});

test("手绘圈注路径：同一 seed 完全确定、不同 seed 抖动不同；起止是平滑三次贝塞尔，所有点落在画布内", () => {
  const width = 520;
  const height = 190;
  const stroke = 14;
  const d = handCirclePath(width, height, stroke, 3);
  assert.match(
    d,
    /^M -?\d+(\.\d+)? -?\d+(\.\d+)?( C -?\d+(\.\d+)? -?\d+(\.\d+)?, -?\d+(\.\d+)? -?\d+(\.\d+)?, -?\d+(\.\d+)? -?\d+(\.\d+)?){30}$/,
  );
  // 同一 seed 两次生成逐字符相同（并发 / 重渲一致）
  assert.equal(handCirclePath(width, height, stroke, 3), d);
  assert.notEqual(handCirclePath(width, height, stroke, 4), d);
  assert.equal(handCirclePath(width, height, stroke), handCirclePath(width, height, stroke, 1));

  const pts = parsePoints(d);
  assert.equal(pts.length, 1 + 30 * 3);
  // 控制点可能略微越界（贝塞尔凸包性质会拉出一点），锚点必须严格在画布内，且控制点不越出超过笔触半径
  for (const p of pts) {
    assert.ok(p.x >= -0.01 && p.x <= width + 0.01, `x=${p.x} 越界`);
    assert.ok(p.y >= -0.01 && p.y <= height + 0.01, `y=${p.y} 越界`);
  }
  // 圈注是把整行词包起来：横向跨度与纵向跨度都接近画布（留出约半个笔触的安全边）
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  assert.ok(Math.max(...xs) - Math.min(...xs) > width * 0.86, "横向没圈住");
  assert.ok(Math.max(...ys) - Math.min(...ys) > height * 0.78, "纵向没圈住");
  // 首尾不闭合：起点与终点不是同一点（收笔略过冲，回到左上方偏外）
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  assert.ok(
    Math.hypot(first.x - last.x, first.y - last.y) > Math.min(width, height) * 0.1,
    "首尾重合，看不出手写起收笔",
  );
  // 起点在左半侧（-0.72π 起笔）
  assert.ok(first.x < width * 0.5);
});

test("手绘删除线路径：一笔从左到右、右端略高，纵向压在字行中部；确定、落在画布内、不抖成锯齿", () => {
  const width = 480;
  const height = 150;
  const stroke = 15;
  const d = handStrikePath(width, height, stroke, 5);
  assert.match(
    d,
    /^M -?\d+(\.\d+)? -?\d+(\.\d+)?( C -?\d+(\.\d+)? -?\d+(\.\d+)?, -?\d+(\.\d+)? -?\d+(\.\d+)?, -?\d+(\.\d+)? -?\d+(\.\d+)?){16}$/,
  );
  assert.equal(handStrikePath(width, height, stroke, 5), d);
  assert.notEqual(handStrikePath(width, height, stroke, 6), d);

  const pts = parsePoints(d);
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  // 从左到右：x 单调不减
  for (let i = 1; i < pts.length; i++) assert.ok(pts[i]!.x >= pts[i - 1]!.x - 1e-9, "删除线不是从左往右一笔");
  // 右端略高（y 更小）
  assert.ok(last.y < first.y, `应右端略高：${first.y} → ${last.y}`);
  // 整条线压在字行中部：锚点都在画布高度的 30%~75% 之内，不会划到字顶或字脚
  for (const p of pts) {
    assert.ok(p.y > height * 0.25 && p.y < height * 0.8, `y=${p.y} 偏离字行中部`);
  }
  // 抖动幅度可控：相邻锚点的纵向落差不超过行高的 12%
  const anchors = pts.filter((_, i) => i === 0 || (i - 0) % 3 === 0);
  for (let i = 1; i < anchors.length; i++) {
    assert.ok(Math.abs(anchors[i]!.y - anchors[i - 1]!.y) < height * 0.12 + 1e-9, "删除线抖成锯齿");
  }
  // 全部点（含控制点）在画布内
  for (const p of pts) {
    assert.ok(p.x >= -0.01 && p.x <= width + 0.01, `x=${p.x} 越界`);
    assert.ok(p.y >= -0.01 && p.y <= height + 0.01, `y=${p.y} 越界`);
  }
});

test("手绘路径边界：极小画布 / 极小笔触也不返回 NaN，仍生成合法路径；宽而扁的强调框不会被压扁成直线", () => {
  for (const [w, h, s] of [
    [12, 12, 1],
    [40, 20, 6],
    [1200, 360, 40],
    [200, 60, 8],
  ] as const) {
    for (const d of [handCirclePath(w, h, s, 2), handStrikePath(w, h, s, 2)]) {
      assert.ok(d.startsWith("M "), d.slice(0, 20));
      assert.ok(!/NaN|Infinity|undefined/.test(d), d.slice(0, 80));
      for (const p of parsePoints(d)) {
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
      }
    }
  }
  // 强调词的框：宽约 4~6 字、高约一行。圈注应是横向拉长的椭圆而不是正圆
  const wide = parsePoints(handCirclePath(520, 150, 12, 1));
  const xs = wide.map((p) => p.x);
  const ys = wide.map((p) => p.y);
  assert.ok(Math.max(...xs) - Math.min(...xs) > (Math.max(...ys) - Math.min(...ys)) * 2);
});

test("跨行退回：圈注遇到强调词被折成两行时退回旧版强调线（单圈半截词读不对）；删除线 / 强调线不退回", () => {
  assert.equal(resolveAnnotation("circle", 1), "circle");
  assert.equal(resolveAnnotation("circle", 0), "circle");
  assert.equal(resolveAnnotation("circle", 2), "underline");
  assert.equal(resolveAnnotation("circle", 3), "underline");
  // 删除线逐行划掉是自然排法，跨行保留
  assert.equal(resolveAnnotation("strike", 1), "strike");
  assert.equal(resolveAnnotation("strike", 2), "strike");
  assert.equal(resolveAnnotation("underline", 1), "underline");
  assert.equal(resolveAnnotation("underline", 2), "underline");
  // 负数 / 非法行数按单行处理，不抛出
  assert.equal(resolveAnnotation("circle", -1), "circle");
  assert.equal(resolveAnnotation("circle", NaN), "circle");
});

test("annotationTiming：正常场景与旧节奏一致；短场景（4 / 12 / 19 帧）落笔一定在场景结束前完成", () => {
  const annotationTiming = kit.annotationTiming as (
    kind: string,
    lastEnd: number,
    fps: number,
    durationInFrames: number,
    override?: number,
  ) => { start: number; duration: number };
  for (const kind of KINDS) {
    // 正常 120 帧场景：起笔时刻与完整时长原样保留
    const normal = annotationTiming(kind, 40, 24, 120);
    assert.equal(normal.start, annotationStartFrame(kind, 40, 24));
    assert.equal(normal.duration, annotationDrawFrames(kind, 24));
    // 显式起点优先，与旧行为一致
    const pinned = annotationTiming(kind, 40, 24, 120, 12);
    assert.deepEqual(pinned, { start: 12, duration: annotationDrawFrames(kind, 24) });
    // 极短场景：不管 lastEnd 多大 / 是否显式给了越界起点，都收进 [0, durationInFrames) 且落笔完成
    for (const total of [4, 12, 19]) {
      for (const lastEnd of [0, 2, 5, 14, 40]) {
        for (const override of [undefined, 0, 3, 50]) {
          const timing = annotationTiming(kind, lastEnd, 24, total, override);
          assert.ok(
            Number.isInteger(timing.start) && timing.start >= 0,
            `${kind}/${total}/${lastEnd}/${override} ${JSON.stringify(timing)}`,
          );
          assert.ok(
            Number.isInteger(timing.duration) && timing.duration >= 1,
            `${kind}/${total}/${lastEnd}/${override} ${JSON.stringify(timing)}`,
          );
          assert.ok(
            timing.start + timing.duration <= total,
            `${kind}/${total}/${lastEnd}/${override} 越界 ${JSON.stringify(timing)}`,
          );
          // 落笔在场景结束帧（total）之前收完：之后保持 1 静止，不会切走时还只画了一半
          assert.equal(annotationProgress(timing.start + timing.duration, timing.start, timing.duration), 1);
          assert.ok(
            annotationProgress(total - 1, timing.start, timing.duration) > 0.5,
            `${kind}/${total}/${lastEnd}/${override}`,
          );
          // 绘制期间进度严格从 0 走到 1（没有 0 帧时长）
          assert.equal(annotationProgress(timing.start, timing.start, timing.duration), 0);
        }
      }
    }
  }
  // 4 帧场景：落笔被压到 ≤ 4 帧，不会等 6 帧后切走还没出现
  const tiny = annotationTiming("circle", 5, 24, 4);
  assert.ok(tiny.start + tiny.duration <= 4);
  // 19 帧场景且剩余时间够：能保住 ≥ 6 帧的单次落笔时长（必要时提前起笔）
  const short = annotationTiming("underline", 14, 24, 19);
  assert.ok(short.duration >= 6, JSON.stringify(short));
  assert.ok(short.start + short.duration <= 19, JSON.stringify(short));
  // 非法 / 非正总时长不抛错，至少给出可执行的一帧
  for (const bad of [0, -10, NaN]) {
    const timing = annotationTiming("underline", 10, 24, bad);
    assert.ok(timing.duration >= 1 && timing.start >= 0);
  }
});
