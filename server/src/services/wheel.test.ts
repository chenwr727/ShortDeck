import assert from "node:assert/strict";
import test from "node:test";

/** remotion/src/wheel-kit.ts 是纯函数模块（不依赖 react / remotion），可直接在服务端单测 */
const kit = await import(new URL("../../../remotion/src/wheel-kit.ts", import.meta.url).href);

const WHEEL_SPRING = kit.WHEEL_SPRING as { mass: number; damping: number; stiffness: number };
const WHEEL_DURATION_RATIO = kit.WHEEL_DURATION_RATIO as number;
const NATURAL_REST = kit.WHEEL_NATURAL_REST_SEC as number;
const parseWheelItems = kit.parseWheelItems as (raw: unknown, max?: number) => string[];
const wheelStepAngle = kit.wheelStepAngle as (count: number) => number;
const wheelSpringProgress = kit.wheelSpringProgress as (frame: number, fps: number, duration: number) => number;
const wheelRotation = kit.wheelRotation as (frame: number, fps: number, duration: number) => number;
const wheelItemPose = kit.wheelItemPose as (
  index: number,
  count: number,
  rotation: number,
  radius: number,
) => { wheelIndex: number; angle: number; rotateX: number; z: number; y: number };
const wheelItemOpacity = kit.wheelItemOpacity as (index: number, progress: number) => number;
const wheelHighlight = kit.wheelHighlight as (progress: number) => number;
const wheelItemColor = kit.wheelItemColor as (accent: string, highlight: number) => string;
const wheelLandFrame = kit.wheelLandFrame as (durationInFrames: number) => number;
const wheelNaturalFrames = kit.wheelNaturalFrames as (fps: number, threshold?: number) => number;
const wheelFontSize = kit.wheelFontSize as (items: string[], available: number, base: number) => number;

test("槽轮常量照搬官方 Spinning Text Wheel：mass 10 / damping 200 / stiffness 200、0.75 时长比、过阻尼", () => {
  assert.deepEqual(WHEEL_SPRING, { mass: 10, damping: 200, stiffness: 200 });
  assert.equal(WHEEL_DURATION_RATIO, 0.75);
  // 过阻尼：c² > 4mk，弹簧不会来回摆（所以「不回弹、落定后静止」）
  assert.ok(WHEEL_SPRING.damping ** 2 > 4 * WHEEL_SPRING.mass * WHEEL_SPRING.stiffness);
  assert.ok(NATURAL_REST > 0.5 && NATURAL_REST < 60, `自然静止时间秒：${NATURAL_REST}`);
});

test("parseWheelItems：换行 / 逗号 / 顿号 / 空格都能切，去空去重截长；不足 3 项返回空", () => {
  assert.deepEqual(parseWheelItems("能力停止增值\n失业\n行业不景气\n年龄太大"), [
    "能力停止增值",
    "失业",
    "行业不景气",
    "年龄太大",
  ]);
  assert.deepEqual(parseWheelItems("能力停止增值，失业、行业不景气；年龄太大"), [
    "能力停止增值",
    "失业",
    "行业不景气",
    "年龄太大",
  ]);
  assert.deepEqual(parseWheelItems("能力停止增值|失业|行业不景气"), ["能力停止增值", "失业", "行业不景气"]);
  assert.deepEqual(parseWheelItems(["能力停止增值", "失业", "行业不景气"]), ["能力停止增值", "失业", "行业不景气"]);
  // 去重：重复项不会占多个槽位
  assert.deepEqual(parseWheelItems("失业\n失业\n年龄太大\n行业不景气"), ["失业", "年龄太大", "行业不景气"]);
  assert.deepEqual(parseWheelItems("  失业 ,  年龄太大  , 行业不景气 "), ["失业", "年龄太大", "行业不景气"]);
  // 纯空格分隔（中文候选词内没有空格）：旧实现只按换行 / 逗号 / 顿号切，整句会变成一个超长项、不足 3 项直接判空
  assert.deepEqual(parseWheelItems("失业 年龄太大 行业不景气"), ["失业", "年龄太大", "行业不景气"]);
  assert.deepEqual(
    parseWheelItems("失业　年龄太大　行业不景气"),
    ["失业", "年龄太大", "行业不景气"],
    "全角空格同样作分隔",
  );
  assert.deepEqual(
    parseWheelItems("失业   年龄太大\t行业不景气"),
    ["失业", "年龄太大", "行业不景气"],
    "连续空白 / Tab 合并",
  );
  assert.deepEqual(
    parseWheelItems("失业  年龄太大  行业不景气  失业"),
    ["失业", "年龄太大", "行业不景气"],
    "空格分隔后仍去重",
  );
  assert.deepEqual(
    parseWheelItems("  失业\n年龄太大\r\n行业不景气  "),
    ["失业", "年龄太大", "行业不景气"],
    "CRLF 与首尾空白",
  );
  // 混用分隔符 + 空格
  assert.deepEqual(parseWheelItems("失业, 年龄太大，行业不景气、能力停止增值"), [
    "失业",
    "年龄太大",
    "行业不景气",
    "能力停止增值",
  ]);
  // 不足 3 项 / 非字符串 → 空
  assert.deepEqual(parseWheelItems("失业\n年龄太大"), []);
  assert.deepEqual(parseWheelItems(""), []);
  assert.deepEqual(parseWheelItems(undefined), []);
  assert.deepEqual(parseWheelItems(42), []);
  // 超过上限截到 max
  assert.deepEqual(parseWheelItems("a,b,c,d,e,f,g,h,i", 7), ["a", "b", "c", "d", "e", "f", "g"]);
  // 单项超长截到 16 个字符
  const long = parseWheelItems("一二三四五六七八九十一二三四五六七八九\n失业\n年龄太大");
  assert.equal(Array.from(long[0]!).length, 16);
});

test("槽轮进度：frame=0 为 0，随帧单调递增，结束时停在静止阈值内 ≈1（不回弹）；超过 duration 后钉在 1；rotation 从 1 走到 0", () => {
  const fps = 24;
  const duration = 80;
  const at = (f: number) => wheelSpringProgress(f, fps, duration);
  assert.equal(at(0), 0);
  let prev = 0;
  for (let f = 1; f <= duration; f++) {
    const v = at(f);
    assert.ok(v >= prev - 1e-12, `f=${f} 后退：${prev} → ${v}`);
    assert.ok(v <= 1 + 1e-9, `f=${f} 超过 1：${v}`);
    prev = v;
  }
  // 结束帧已经到静止阈值（1 - 1e-4 以内；Remotion spring 的 durationRestThreshold: 0.0001 让它收在 0.9999 而不是严格的 1）
  assert.ok(at(duration) >= 1 - 1e-4 - 1e-12, `结束帧进度：${at(duration)}`);
  assert.ok(at(duration) < 1, `duration 帧应停在静止阈值内（≈0.99991）而不是恰好 1：${at(duration)}`);
  // 超过 duration 后 Remotion 的 spring 直接返回 to=1，这里同样钉在 1 不再变化（落定后静止）
  assert.equal(at(duration + 1), 1);
  assert.equal(at(duration + 40), 1);
  // 前半段走得快（先快后慢的减速）
  const quarter = at(duration * 0.25);
  const threeQuarter = at(duration * 0.75);
  assert.ok(quarter > 0.4, `1/4 时应已走过不少：${quarter}`);
  assert.ok(threeQuarter > quarter);
  // 单调而不是「来回摆」：中间任意两点不回撤（过阻尼）
  for (let f = 0; f < duration; f += 3) assert.ok(at(f + 3) >= at(f) - 1e-12);
  // rotation 从 1 → 0：落定帧停在阈值内（< 1e-4 圈 ≈ 0.036°），下一帧起恰好 0
  assert.equal(wheelRotation(0, fps, duration), 1);
  assert.ok(wheelRotation(duration, fps, duration) < 1e-4);
  assert.equal(wheelRotation(duration + 1, fps, duration), 0);
  // 非法 fps / 时长不抛、不返回 NaN
  for (const bad of [0, -1, NaN]) {
    assert.ok(Number.isFinite(wheelSpringProgress(10, bad, duration)));
    assert.ok(Number.isFinite(wheelSpringProgress(10, fps, bad)));
  }
});

test("槽轮进度与 Remotion spring 逐帧一致：同参数（mass 10 / damping 200 / stiffness 200、durationRestThreshold 1e-4）下各 fps × 各 duration 最大差 < 1e-3", async () => {
  const { spring, measureSpring } = await import("remotion");
  const config = { mass: 10, damping: 200, stiffness: 200 };
  // 自然帧数（measureSpring）与本地离散积分一致：24→64、30→79、60→158、12→42、25→66
  for (const [fps, expected] of [
    [24, 64],
    [30, 79],
    [60, 158],
    [12, 42],
    [25, 66],
  ] as const) {
    assert.equal(measureSpring({ fps, config, threshold: 0.0001 }), expected, `measureSpring(${fps})`);
    assert.equal(wheelNaturalFrames(fps), expected, `wheelNaturalFrames(${fps})`);
  }
  assert.ok(Math.abs(NATURAL_REST - 64 / 24) < 1e-12, `NATURAL_REST=${NATURAL_REST}`);
  // 逐帧对照：fps 24/30/60 × duration 9..108 × frame 0..duration+5。
  // frame === duration 时两边都停在自然帧坐标上的 0.99990…（不是严格的 1）；frame > duration 两边都直接返回 to=1。
  let maxDiff = 0;
  let worst = "";
  for (const fps of [24, 30, 60]) {
    for (const duration of [9, 18, 24, 27, 32, 36, 54, 72, 80, 81, 108]) {
      for (let frame = 0; frame <= duration + 5; frame++) {
        const expected = spring({ frame, fps, config, durationInFrames: duration, durationRestThreshold: 0.0001 });
        const actual = wheelSpringProgress(frame, fps, duration);
        const diff = Math.abs(expected - actual);
        if (diff > maxDiff) {
          maxDiff = diff;
          worst = `fps=${fps} duration=${duration} frame=${frame} expected=${expected} actual=${actual}`;
        }
        assert.ok(diff < 1e-9, `与 Remotion spring 不一致：${worst}`);
      }
    }
  }
  // 实测该矩阵（24/30/60fps）最大差为 0（浮点逐位相等）；更广的 fps 12 / 25 × duration 2..150 也只差 3e-16 量级
  assert.ok(maxDiff < 1e-12, `最大差 ${maxDiff}（${worst}）`);
  // 帧率无关的连续解析解（旧实现）会与 Remotion 差到 0.28 量级——这里明确守住「不是连续解」：
  // 同样压进 48 帧时，24fps 与 60fps 在同一帧号的进度虽然接近（都被归一到同一 duration），但并不相等（离散步长依赖帧率）
  const p24 = wheelSpringProgress(8, 24, 48);
  const p60 = wheelSpringProgress(8, 60, 48);
  assert.ok(p24 > p60 + 1e-3, `24fps 与 60fps 在同一帧应有可测差异：${p24} vs ${p60}`);
  // 旧连续解析实现在 24fps 第 20 帧（duration 80）只有约 0.52 量级、后来才缓慢爬升；离散积分与 Remotion 一致：
  // 20/80 处已到 0.79+（前段快、后段慢）
  assert.ok(wheelSpringProgress(20, 24, 80) > 0.75);
  assert.ok(wheelSpringProgress(20, 24, 80) < 0.85);
  // 典型场景（WheelCard：duration = round(场景帧数 × 0.75)）在落定帧 = duration 时的值：静止阈值内、高亮已满
  for (const scene of [72, 96, 108, 120, 144]) {
    const d = Math.max(1, Math.round(scene * 0.75));
    const expected = spring({
      frame: wheelLandFrame(scene),
      fps: 24,
      config,
      durationInFrames: d,
      durationRestThreshold: 0.0001,
    });
    const actual = wheelSpringProgress(wheelLandFrame(scene), 24, d);
    assert.ok(Math.abs(expected - actual) < 1e-12, `场景 ${scene} 落定帧 expected=${expected} actual=${actual}`);
    assert.ok(actual >= 1 - 1e-4);
    assert.equal(wheelHighlight(actual), 1, "落定帧高亮满格");
    assert.equal(wheelItemOpacity(0, actual), 1, "落定帧选中项不透明度满格");
    // 落定帧停在静止阈值内（偏差 < 1e-4 圈 ≈ 0.03°），下一帧起恰好归零
    assert.ok(wheelRotation(wheelLandFrame(scene), 24, d) < 1e-4, "落定帧旋转已在静止阈值内");
    assert.equal(wheelRotation(wheelLandFrame(scene) + 1, 24, d), 0, "下一帧恰为 0");
  }
  // 高亮随进度单调上升，不会因阈值提前点亮又回落：0.88 前为 0，进入静止阈值（≥ 1-1e-4）时恰为 1
  let prevH = -1;
  for (let f = 0; f <= 81; f++) {
    const h = wheelHighlight(wheelSpringProgress(f, 24, 81));
    assert.ok(h >= prevH - 1e-12, `高亮后退 f=${f}`);
    prevH = h;
  }
  assert.equal(wheelHighlight(0.9999), 1, "进入静止阈值即满亮");
  assert.ok(wheelHighlight(0.9998) < 1);
});

test("槽轮姿态：答案项（index 0）落定时正对观众（z 最大、y 最小、不翻转）；各候选绕水平轴等距排布", () => {
  const count = 4;
  const radius = 150;
  const landed = wheelRotation(80, 24, 80);
  // 落定：index 0 在正前方
  const first = wheelItemPose(0, count, landed, radius);
  // 弹簧停在静止阈值 1e-4 处（不追到严格的 1），答案项离正前方不到 0.1px，肉眼即正中
  assert.ok(Math.abs(first.z - radius) < 0.15, `答案项 z=${first.z}`);
  assert.ok(Math.abs(first.y) < 0.15, `答案项 y=${first.y}`);
  assert.ok(Math.abs(first.rotateX) < 0.05, `答案项 rotateX=${first.rotateX}`);
  // 其余项按 1/count 圈等距分布，z / y 落在圆上
  for (let i = 0; i < count; i++) {
    const pose = wheelItemPose(i, count, landed, radius);
    assert.ok(
      Math.abs(Math.hypot(pose.z, pose.y) - radius) < 0.15,
      `第 ${i} 项不在圆上：${Math.hypot(pose.z, pose.y)}`,
    );
    assert.ok(Math.abs(pose.rotateX - i * (360 / count)) < 0.05);
  }
  // 相邻两项夹角 2π/count
  assert.ok(Math.abs(wheelStepAngle(count) - Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(wheelStepAngle(7) - (Math.PI * 2) / 7) < 1e-12);
  // 起点（rotation=1）：整圈之前，第 0 项同样在正前方（多转一整圈回到原位）；转到半圈（rotation=0.5）时才背对观众
  const start = wheelItemPose(0, count, 1, radius);
  assert.ok(Math.abs(Math.hypot(start.z, start.y) - radius) < 1e-9, "起点仍在圆上");
  assert.ok(Math.abs(start.z - radius) < 1e-9, `起点 z=${start.z}（整圈前与落定同相位）`);
  const half = wheelItemPose(0, count, 0.5, radius);
  assert.ok(Math.abs(half.z + radius) < 1e-9 && Math.abs(half.y) < 1e-9, `半圈时 z=${half.z}`);
  // 一整圈里每个候选都扫过整个圆周：rotation 从 1 到 0 时第 0 项的 y 范围覆盖 [-radius, radius]
  const ys = Array.from({ length: 41 }, (_, k) => wheelItemPose(0, count, 1 - k / 40, radius).y);
  assert.ok(Math.min(...ys) <= -radius + 1e-9 && Math.max(...ys) >= radius - 1e-9);
  // 同一个 index / 同一个 rotation 两次结果完全一致（确定性，并发渲染每帧一致）
  assert.deepEqual(wheelItemPose(2, 5, 0.37, 120), wheelItemPose(2, 5, 0.37, 120));
});

test("槽轮高亮：选中项在进度 0.88→1 时从 0.28 升到 1，其余恒 0.28；highlight 0→1", () => {
  for (const p of [0, 0.3, 0.6, 0.88]) {
    assert.equal(wheelItemOpacity(0, p), 0.28);
    assert.equal(wheelHighlight(p), 0);
  }
  assert.equal(wheelItemOpacity(0, 1), 1);
  assert.equal(wheelHighlight(1), 1);
  // 中段线性上升
  const mid = wheelItemOpacity(0, 0.94);
  assert.ok(mid > 0.28 && mid < 1);
  assert.ok(Math.abs(mid - 0.64) < 1e-9);
  assert.ok(Math.abs(wheelHighlight(0.94) - 0.5) < 1e-9);
  // 非选中项无论进度如何都是 0.28
  for (const p of [0, 0.5, 0.9, 1]) {
    assert.equal(wheelItemOpacity(1, p), 0.28);
    assert.equal(wheelItemOpacity(5, p), 0.28);
  }
  // 越界钳制
  assert.equal(wheelItemOpacity(0, 2), 1);
  assert.equal(wheelItemOpacity(0, -1), 0.28);
  assert.equal(wheelHighlight(0.5), 0);
  assert.equal(wheelHighlight(1.5), 1);
});

test("落定帧与字号：落定帧 = 时长 × 0.75（留 25% 清晰停留）；字号按最长候选收进可用宽度且不低于基准的 0.42", () => {
  assert.equal(wheelLandFrame(108), Math.round(108 * 0.75));
  assert.equal(wheelLandFrame(72), 54);
  assert.ok(wheelLandFrame(4) >= 1);
  // 短词用基准字号
  assert.equal(wheelFontSize(["失业", "风口", "年龄"], 900, 128), 128);
  // 长词（6 字）自动缩小：可用宽度 900 → 900 / (6*1.04) ≈ 144 上限仍是基准 128；更长的 9 字才会缩
  assert.ok(wheelFontSize(["能力停止增值", "失业"], 300, 128) < 128);
  assert.ok(wheelFontSize(["能力停止增值", "失业"], 300, 128) >= Math.round(128 * 0.42));
  // 空列表不除零
  assert.ok(Number.isFinite(wheelFontSize([], 900, 128)));
});

test("选中项字色：高亮 0 为灰白、1 为主色，中间线性混色；非法主色回退默认主色", () => {
  assert.equal(wheelItemColor("#ff5a3c", 0), "rgb(214, 216, 224)");
  assert.equal(wheelItemColor("#ff5a3c", 1), "rgb(255, 90, 60)");
  assert.equal(wheelItemColor("#3b82f6", 1), "rgb(59, 130, 246)");
  // 半程：灰白 → 主色 的中点
  assert.equal(
    wheelItemColor("#ff5a3c", 0.5),
    `rgb(${Math.round((214 + 255) / 2)}, ${Math.round((216 + 90) / 2)}, ${Math.round((224 + 60) / 2)})`,
  );
  // 越界钳制
  assert.equal(wheelItemColor("#ff5a3c", -1), wheelItemColor("#ff5a3c", 0));
  assert.equal(wheelItemColor("#ff5a3c", 2), wheelItemColor("#ff5a3c", 1));
  // 非法色值回退默认主色
  assert.equal(wheelItemColor("red", 1), "rgb(255, 90, 60)");
  assert.equal(wheelItemColor("#zzzzzz", 1), "rgb(255, 90, 60)");
});
