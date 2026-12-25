import assert from "node:assert/strict";
import test from "node:test";

/** remotion/src/underline-kit.ts 是纯函数模块（不依赖 react / remotion），可直接在服务端单测 */
const kit = await import(new URL("../../../remotion/src/underline-kit.ts", import.meta.url).href);

type Mark = { at: number; time: number };
const underlineFront = kit.underlineFront as (
  marks: Mark[] | undefined,
  frame: number,
  fps: number,
  plainCount: number,
  durationInFrames: number,
) => number;
const underlineInkMix = kit.underlineInkMix as (front: number, plainOrdinalEnd: number, plainCount: number) => number;
const FALLBACK_DELAY = kit.UNDERLINE_FALLBACK_DELAY_SEC as number;
const FALLBACK_SWEEP = kit.UNDERLINE_FALLBACK_SWEEP_SEC as number;

const fps = 24;
const total = 120;

/** 7 个字：第 k 个字在 1s + k×0.15s 开口，念完在第 7 个字开口后 0.3s（约 2.2s） */
const marks: Mark[] = [
  { at: 0, time: 1.0 },
  { at: 1, time: 1.15 },
  { at: 2, time: 1.3 },
  { at: 3, time: 1.45 },
  { at: 4, time: 1.6 },
  { at: 5, time: 1.75 },
  { at: 6, time: 1.9 },
  { at: 7, time: 2.2 },
];

test("underlineFront：有锚点时按逐字时刻分段推进，起笔前为 0、收笔后为 1", () => {
  assert.equal(underlineFront(marks, 0, fps, 7, total), 0);
  assert.equal(underlineFront(marks, 20, fps, 7, total), 0, "1s 之前还没开口");
  // 第 1 个字开口那一帧（24 帧 = 1s）笔尖刚到它的起点
  assert.ok(Math.abs(underlineFront(marks, 24, fps, 7, total) - 0 / 7) < 0.01);
  // 第 2 个字开口（1.15s ≈ 帧 27.6）：笔尖走到 1/7
  const atSecond = underlineFront(marks, Math.round(1.15 * fps), fps, 7, total);
  assert.ok(Math.abs(atSecond - 1 / 7) < 0.015, "atSecond=" + atSecond);
  // 末字开口（1.9s ≈ 帧 45.6）：笔尖走到 6/7
  const atLast = underlineFront(marks, Math.round(1.9 * fps), fps, 7, total);
  assert.ok(Math.abs(atLast - 6 / 7) < 0.015, "atLast=" + atLast);
  // 收笔（2.2s ≈ 帧 52.8）之后整段 1
  assert.equal(underlineFront(marks, 54, fps, 7, total), 1);
  assert.equal(underlineFront(marks, total - 1, fps, 7, total), 1);
});

test("underlineFront：锚点之间线性、全程单调不减，不会回退", () => {
  let prev = -1;
  for (let frame = 0; frame < total; frame++) {
    const front = underlineFront(marks, frame, fps, 7, total);
    assert.ok(front >= prev - 1e-9, `frame ${frame}: ${front} < ${prev}`);
    assert.ok(front >= 0 && front <= 1);
    prev = front;
  }
});

test("underlineFront：空 / 非法 / 乱序锚点不会抛错也不会倒退", () => {
  // 没有锚点 → 匀速兜底
  const fallback = underlineFront(undefined, 30, fps, 7, total);
  assert.ok(fallback > 0 && fallback < 1);
  const messy: Mark[] = [
    { at: 5, time: 2.5 },
    { at: 1, time: NaN },
    { at: 3, time: 1.0 },
    { at: 2, time: 1.0 },
    { at: -1, time: 0.5 },
    { at: 4, time: 9 },
  ];
  let prev = -1;
  for (let frame = 0; frame < total; frame++) {
    const front = underlineFront(messy, frame, fps, 7, total);
    assert.ok(front >= prev - 1e-9, `frame ${frame}: ${front} < ${prev}`);
    assert.ok(front >= 0 && front <= 1);
    prev = front;
  }
  // 最高进度是 at=5（5/7）：乱序不会把它推到 1，也不会被后面的小值拉回去
  assert.ok(Math.abs(underlineFront(messy, total - 1, fps, 7, total) - 5 / 7) < 1e-9);
  // at 超出重点字数按 1 封顶
  const over: Mark[] = [
    { at: 0, time: 0.1 },
    { at: 99, time: 0.6 },
  ];
  assert.equal(underlineFront(over, 60, fps, 7, total), 1);
});

test("underlineFront：没有锚点时匀速划完，不晚于场景 62%，短场景自动压缩", () => {
  const start = Math.round(fps * FALLBACK_DELAY);
  const end = Math.min(start + Math.round(fps * FALLBACK_SWEEP), Math.round(total * 0.62));
  assert.equal(underlineFront(undefined, 0, fps, 7, total), 0);
  assert.equal(underlineFront(undefined, start, fps, 7, total), 0);
  // 中点大约一半：匀速，不是先快后慢
  const mid = Math.round((start + end) / 2);
  const front = underlineFront(undefined, mid, fps, 7, total);
  assert.ok(Math.abs(front - 0.5) < 0.06, "mid=" + front);
  // 到达终点帧即整段完成，之后保持
  assert.equal(underlineFront(undefined, end + 1, fps, 7, total), 1);
  assert.equal(underlineFront(undefined, total - 1, fps, 7, total), 1);
  // 短场景（1.5 秒 = 36 帧）：起笔与划完都被收进场景 62% 之内，不会切走时还没划完
  const short = 36;
  const shortEnd = Math.min(start + Math.round(fps * FALLBACK_SWEEP), Math.round(short * 0.62));
  assert.ok(shortEnd <= Math.round(short * 0.62));
  assert.equal(underlineFront(undefined, shortEnd + 1, fps, 7, short), 1);
});

test("underlineInkMix：第 k 个字从开口时开始变色、念完时全变主色", () => {
  // 7 个字：第 3 个字（ordinal=3）覆盖 front ∈ [2/7, 3/7]
  const begin = 2 / 7;
  const finish = 3 / 7;
  assert.equal(underlineInkMix(0, 3, 7), 0);
  assert.ok(Math.abs(underlineInkMix(begin, 3, 7) - 0) < 1e-9);
  assert.ok(Math.abs(underlineInkMix((begin + finish) / 2, 3, 7) - 0.5) < 1e-9);
  assert.ok(Math.abs(underlineInkMix(finish, 3, 7) - 1) < 1e-9);
  assert.equal(underlineInkMix(1, 3, 7), 1);
  // 还没轮到它：仍是墨色；已经划过的：保持主色
  assert.equal(underlineInkMix(1 / 7, 3, 7), 0);
  assert.equal(underlineInkMix(4 / 7, 3, 7), 1);
  // 边界：字数 / 序号非法返回 0，不抛错
  assert.equal(underlineInkMix(0.5, 0, 7), 0);
  assert.equal(underlineInkMix(0.5, 3, 0), 0);
});
