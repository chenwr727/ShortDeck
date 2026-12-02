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
