import assert from "node:assert/strict";
import { test } from "node:test";
import { cardClipProps, clipProps, quoteThemeOf } from "./remotion.js";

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

/**
 * 紧凑叠层：同段多张信息卡时第 2 张起走紧凑版式，标记必须一路到 Remotion，
 * 否则后端算了 compact、组件仍是满带居中版，观感一点不变。
 */
/**
 * 图示卡（漏斗 / 金字塔 / 循环 / 矩阵）：diagram 节点列表必须一路到 Remotion，
 * 否则后端算出了节点、组件拿到的永远是空图。
 */
test("图示卡 diagram 转发：clipProps 与 cardClipProps 都原样转发节点，缺省不产出字段", () => {
  const diagram = [
    { label: "询盘", text: "121家", quote: "询盘" },
    { label: "问过", text: "51家", quote: "问过" },
    { label: "接单", text: "28家", quote: "接单" },
  ];
  const props = cardClipProps({ ...base, compositionId: "FunnelCard", diagram }, 240);
  assert.deepEqual(props.diagram, diagram);
  const viaClip = clipProps({ ...base, compositionId: "FunnelCard", diagram }, 240);
  assert.deepEqual(viaClip.diagram, diagram);
  const plain = clipProps({ ...base, compositionId: "FunnelCard" }, 240);
  assert.equal("diagram" in plain, false);
  // 显式 undefined 也不产出（不把空字段写进 props）
  const undef = clipProps({ ...base, compositionId: "FunnelCard", diagram: undefined }, 240);
  assert.equal("diagram" in undef, false);
});

test("紧凑信息层 compact 转发：cardClipProps 原样转发 clipProps，缺省 / false 不产出字段", () => {
  /*
   * SpecCardOptions 原本就没有 transparent（透明层由 renderCardLayer 在调用 clipProps 时合并），
   * 所以这里只核对 compact 这一条转发链路，不要顺带要求 cardClipProps 产出透明标记。
   */
  const compact = cardClipProps({ ...base, compositionId: "StatCard", compact: true }, 240);
  assert.equal(compact.compact, true);
  // 透明层入口单独传 transparent + compact 时两个标记都要在
  const layer = clipProps({ ...base, compositionId: "StatCard", transparent: true, compact: true }, 240);
  assert.equal(layer.compact, true);
  assert.equal(layer.transparent, true);
  const plain = cardClipProps({ ...base, compositionId: "StatCard" }, 240);
  assert.equal("compact" in plain, false);
  const falsey = clipProps({ ...base, compact: false }, 240);
  assert.equal("compact" in falsey, false);
  // 缺省与旧版逐字段一致：不传 compact 的 props 与旧版没有多出任何键
  const legacy = clipProps({ ...base, transparent: true }, 240);
  assert.equal("compact" in legacy, false);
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

/**
 * 纸感主题：主题标记必须原样转发给组件，否则流程里选了 paper 也还是画成深色；
 * 没指定 / 空串时不产出 theme，组件按缺省 dark 走原来的深色光晕。
 */
test("引文类卡的 theme 转发：paper 原样带给组件，缺省 / 空串不产出", () => {
  const paper = clipProps({ ...base, compositionId: "UnderlineCard", theme: "paper" }, 240);
  assert.equal(paper.theme, "paper");
  const dark = clipProps({ ...base, compositionId: "StatementCard", theme: "dark" }, 240);
  assert.equal(dark.theme, "dark");
  for (const theme of [undefined, ""]) {
    const props = clipProps({ ...base, compositionId: "StatementCard", theme }, 240);
    assert.equal(props.theme, undefined);
  }
});

/** 手绘标注：annotation 必须转发给 StatementCard，否则编辑器里选了圈注 / 删除线，成片还是只有强调线 */
test("引文类卡的 annotation 转发：circle / strike / underline 原样带给组件，缺省不产出", () => {
  const circle = clipProps({ ...base, compositionId: "StatementCard", annotation: "circle" }, 240);
  assert.equal(circle.annotation, "circle");
  const strike = clipProps({ ...base, compositionId: "StatementCard", annotation: "strike" }, 240);
  assert.equal(strike.annotation, "strike");
  const underline = clipProps({ ...base, compositionId: "StatementCard", annotation: "underline" }, 240);
  assert.equal(underline.annotation, "underline");
  const none = clipProps({ ...base, compositionId: "StatementCard" }, 240);
  assert.equal(none.annotation, undefined);
});

/** 数据卡图表：stat 整个对象透传给组件（含 chart），折线 / 饼图的选择才能到 StatCard */
test("数据卡 stat.chart 转发：line / pie 与 points 原样带给 StatCard，缺省不产出", () => {
  const chart = {
    kind: "line",
    points: [
      { label: "3月", value: 24, hint: "万" },
      { label: "4月", value: 32, hint: "万" },
    ],
  };
  const withChart = clipProps({ ...base, compositionId: "StatCard", stat: { value: "74万", chart } }, 240);
  assert.deepEqual((withChart.stat as { chart?: unknown } | undefined)?.chart, chart);
  // 缺省 chart 的旧数据卡：stat 仍是原样三字段，不凭空多出 chart（旧柱状渲染路径不变）
  const plain = clipProps(
    { ...base, compositionId: "StatCard", stat: { value: "32%", bars: [{ label: "A", value: 1 }] } },
    240,
  );
  const stat = plain.stat as { value?: string; chart?: unknown } | undefined;
  assert.equal(stat?.value, "32%");
  assert.equal(stat?.chart, undefined);
});

/**
 * 回归：renderCard 曾漏转发 hook，片头视频（TitleCard / TitleHero）拿不到第二拍，
 * 而 renderCardStill 走 clipProps 直通、预览却是正常的 —— 成片与静帧不一致。
 * 这里覆盖 renderCard 真正使用的 specClipOptions → clipProps 链路。
 */
test("片头钩子 hook 转发：renderCard 链路把 hook=true 带给 TitleHero，非片头不产出 hook", () => {
  const hero = cardClipProps(
    {
      ...base,
      compositionId: "TitleHero",
      title: "鸡没动，钱变了",
      subtitle: "同一只鸡，两个柜台",
      label: "",
      hook: true,
    },
    240,
  );
  assert.equal(hero.hook, true);
  assert.equal(hero.compositionId, "TitleHero");
  // 非片头卡（没传 hook）最终 props 里不能出现 hook 字段，旧模板输出不变
  const plain = cardClipProps({ ...base, compositionId: "StatementCard", title: "答案在财报里" }, 240);
  assert.equal("hook" in plain, false);
  const introWithoutHook = cardClipProps({ ...base, compositionId: "TitleCard", title: "片头" }, 240);
  assert.equal("hook" in introWithoutHook, false);
});

/** 兜底观点卡只有两档观感：paper 走浅色纸感；dark / mixed / 缺省一律深色。mixed 不是直通给组件的主题值。 */
test("兜底观点卡主题解析：只有 paper 是纸感，mixed / dark / 缺省 / 空都归一为 dark", () => {
  assert.equal(quoteThemeOf("paper"), "paper");
  assert.equal(quoteThemeOf(" PAPER "), "paper");
  assert.equal(quoteThemeOf("mixed"), "dark");
  assert.equal(quoteThemeOf("dark"), "dark");
  assert.equal(quoteThemeOf(""), "dark");
  assert.equal(quoteThemeOf(undefined), "dark");
});

/** 动效档位：不只进成片，还要一路转到 Remotion 组件的 props 里，否则切档后画面不变 */
test("动效档位 animationStyle：renderCard 链路转发给组件，缺省不产出该字段", () => {
  const vivid = cardClipProps(
    { ...base, compositionId: "StatementCard", title: "真正的问题", animationStyle: "lively" },
    240,
  );
  assert.equal(vivid.animationStyle, "lively");
  const plain = cardClipProps({ ...base, compositionId: "StatementCard", title: "真正的问题" }, 240);
  assert.equal("animationStyle" in plain, false);
  // 片头 / 片尾 / 兜底观点卡同样走 ClipOptions 直通
  const intro = clipProps(
    { ...base, compositionId: "TitleCard", title: "片头", label: "", animationStyle: "calm" },
    240,
  );
  assert.equal(intro.animationStyle, "calm");
  const quote = clipProps(
    { ...base, compositionId: "QuoteCard", title: "观点", quote: "观点", theme: "dark", animationStyle: "lively" },
    240,
  );
  assert.equal(quote.animationStyle, "lively");
});

/**
 * 数据卡大数字对齐台词：valueAtSec 必须从 SpecCardOptions 一路转发到 Remotion 组件，
 * 否则后端算出了「数字念完的时刻」也到不了 StatCard，滚动还是固定 24 帧的旧节奏。
 */
test("数据卡大数字对齐时刻 valueAtSec 转发：renderCard 链路原样带给 StatCard，缺省 / 非法值不产出", () => {
  const aligned = cardClipProps(
    { ...base, compositionId: "StatCard", stat: { value: "28家" }, valueAtSec: 4.475 },
    240,
  );
  assert.equal(aligned.valueAtSec, 4.475);
  // 0 是合法时刻（段落分镜里数字一开始就念完），要保留；负数 / NaN 不是合法窗口，不转发
  assert.equal(clipProps({ ...base, compositionId: "StatCard", valueAtSec: 0 }, 240).valueAtSec, 0);
  for (const bad of [undefined, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const props = clipProps({ ...base, compositionId: "StatCard", valueAtSec: bad }, 240);
    assert.equal("valueAtSec" in props, false, `非法 valueAtSec=${String(bad)} 不应产出字段`);
  }
  // 非数据卡（没传）同样不产出该字段，旧模板输出不变
  const plain = cardClipProps({ ...base, compositionId: "StatementCard", title: "真正的问题" }, 240);
  assert.equal("valueAtSec" in plain, false);
});
