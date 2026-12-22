import assert from "node:assert/strict";
import { test } from "node:test";
import { clipProps } from "./remotion.js";

const base = {
  compositionId: "CompareCard",
  title: "快节奏抓人还是割韭菜",
  width: 1080,
  height: 1920,
  fps: 24,
  durationSec: 18.9,
  output: "x.webm",
};

const LEFT = { name: "短剧节奏", stance: "三秒反转十秒爽点", quote: "三秒一个反转" };
const RIGHT = { name: "用户质疑", stance: "把人当韭菜割", quote: "这不是把人当韭菜割吗" };

/**
 * 回归：上游 infoCardProps 把 compare 摊平成 left / right 之后，
 * clipProps 仍只认嵌套的 compare，条件永远不成立 ——
 * 两栏被整段吞掉，成片里对比卡只剩标题和一条分隔线，
 * 而数据一路都在，光看任务状态和日志完全看不出问题。
 */
test("平铺的 left/right 必须转发给组件", () => {
  const props = clipProps({ ...base, left: LEFT, right: RIGHT }, 454);
  assert.deepEqual(props.left, LEFT);
  assert.deepEqual(props.right, RIGHT);
});

test("老调用方传嵌套 compare 时照旧摊平", () => {
  const props = clipProps({ ...base, compare: { left: LEFT, right: RIGHT } }, 454);
  assert.deepEqual(props.left, LEFT);
  assert.deepEqual(props.right, RIGHT);
});

test("平铺字段优先于嵌套，两者同时给时不打架", () => {
  const other = { name: "别的", stance: "别的立场" };
  const props = clipProps({ ...base, left: LEFT, right: RIGHT, compare: { left: other, right: other } }, 454);
  assert.deepEqual(props.left, LEFT);
  assert.deepEqual(props.right, RIGHT);
});

test("两栏都没有时不产出 left/right，组件走自己的兜底", () => {
  const props = clipProps({ ...base }, 454);
  assert.equal(props.left, undefined);
  assert.equal(props.right, undefined);
});

/**
 * 回归：一段可以叠多张信息卡，每张按自己的窗口上屏、退场。
 * 这两个字段在 clipProps 里被吞掉的话，透明层会整段常驻、第二张从第 0 帧就抢着出来。
 */
test("透明层的上屏 / 退场时刻必须转发给组件", () => {
  const props = clipProps({ ...base, transparent: true, startSec: 7.25, exitSec: 12.5 }, 454);
  assert.equal(props.startSec, 7.25);
  assert.equal(props.exitSec, 12.5);
  assert.equal(props.transparent, true);
});

test("没给窗口时不产出 startSec / exitSec，组件按自己的默认值整段播放", () => {
  const props = clipProps({ ...base, transparent: true }, 454);
  assert.equal(props.startSec, undefined);
  assert.equal(props.exitSec, undefined);
  // 0 / 负数不是合法窗口，不转发（组件端 0 等同于段首、exitSec 缺省表示不退场）
  const zero = clipProps({ ...base, transparent: true, startSec: 0, exitSec: 0 }, 454);
  assert.equal(zero.startSec, undefined);
  assert.equal(zero.exitSec, undefined);
});
