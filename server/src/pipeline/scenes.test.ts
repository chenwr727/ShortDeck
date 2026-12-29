import assert from "node:assert/strict";
import test from "node:test";
import {
  applySceneEdits,
  applySceneStructure,
  buildParagraphScene,
  pickSceneBackdrop,
  sceneCarryFrom,
  sceneCarryPrompt,
  sceneCarryForSingleScene,
  SCENE_BACKDROP_VARIANTS,
  underlineTimes,
  validateScenePlan,
} from "./scenes.js";
import type { ParagraphScenePlan } from "../types.js";

const ACCENT = "#ff5a3c";
const PALETTE = [ACCENT, "#3b82f6"];

const SENTENCES = [
  { text: "答案在财报里。" },
  { text: "今年前三季度营收249.8万美元，涨了513.8%。" },
  { text: "几乎全部来自机器人，汽车业务可以忽略不计。" },
  { text: "十二年了，就交付二十台。" },
];

test("分镜校验：连续覆盖全部句子，按所在句子的台词做溯源", () => {
  const plan = validateScenePlan(
    [
      { from: 1, to: 1, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
      {
        from: 2,
        to: 3,
        template: "StatCard",
        title: "机器人撑起营收",
        stat: { value: "249.8万美元", caption: "前三季度营收", quote: "今年前三季度营收249.8万美元" },
      },
      {
        from: 4,
        to: 4,
        template: "FlowCard",
        title: "造车十二年",
        steps: [
          { text: "干了十二年", quote: "十二年了" },
          { text: "只交二十台", quote: "交付二十台" },
        ],
      },
    ],
    SENTENCES,
    ACCENT,
    2,
    PALETTE,
  );
  assert.ok(plan);
  assert.deepEqual(
    plan.scenes.map((scene) => [scene.fromSentence, scene.toSentence, scene.spec.compositionId]),
    [
      [0, 0, "StatementCard"],
      [1, 2, "StatCard"],
      [3, 3, "FlowCard"],
    ],
  );
});

/* ——— 跨段衔接：只带上一段收尾场景与已用标题 ——— */

function scenePlanOf(paragraph: number, scenes: { template: string; title: string }[]): ParagraphScenePlan {
  return {
    scenes: scenes.map((scene, i) => ({
      fromSentence: i,
      toSentence: i,
      spec: {
        id: `scene-${paragraph}-${i}`,
        kind: "info",
        compositionId: scene.template as never,
        paragraph,
        title: scene.title,
        label: "",
        accent: ACCENT,
        durationSec: 0,
      },
    })),
  };
}

test("跨段衔接：取上一段最后一场的模板与标题，收集其他段已用标题，不含当前段自己", () => {
  const items = [
    {
      paragraph: 1,
      scenePlan: scenePlanOf(1, [
        { template: "StatementCard", title: "先给判断" },
        { template: "CompareCard", title: "两条路" },
      ]),
    },
    { paragraph: 2 },
    { paragraph: 3, scenePlan: scenePlanOf(3, [{ template: "TimelineCard", title: "本段自己的标题" }]) },
  ];
  const carry = sceneCarryFrom(items, 3);
  // 紧邻的前一个有分镜的段是第 1 段，取它的收尾场景
  assert.deepEqual(carry.previous, { template: "CompareCard", title: "两条路" });
  // 已用标题不含当前段自己的
  assert.deepEqual(carry.usedTitles, ["先给判断", "两条路"]);

  // 第一段没有前面：不产生 previous，也不产生已用标题
  const first = sceneCarryFrom(items, 1);
  assert.equal(first.previous, undefined);
  assert.deepEqual(first.usedTitles, ["本段自己的标题"]);
  assert.equal(
    sceneCarryPrompt(first),
    "前文段落已经用过的场景标题（不要再用同名或意思几乎一样的标题）：本段自己的标题。",
  );

  // 段号乱序也按段号取最近一段
  const unordered = [items[2]!, items[0]!];
  const carry2 = sceneCarryFrom(unordered, 2);
  assert.deepEqual(carry2.previous, { template: "CompareCard", title: "两条路" });
});

test("跨段衔接提示：首段为空串；有上一场时要求第一场换模板，标题过多只展示前 20 个", () => {
  assert.equal(sceneCarryPrompt({ usedTitles: [] }), "");
  const prompt = sceneCarryPrompt({
    previous: { template: "TimelineCard" },
    usedTitles: ["一", "二", "三"],
  });
  assert.ok(prompt.includes("TimelineCard"));
  assert.ok(prompt.includes("不要再用 TimelineCard"));
  assert.ok(prompt.includes("一、二、三"));

  // 上一场没有标题时只写模板名，不带空标题
  const noTitle = sceneCarryPrompt({ previous: { template: "FlowCard" }, usedTitles: [] });
  assert.ok(noTitle.includes("用的是 FlowCard。"));
  assert.ok(!noTitle.includes("标题「"));

  // 超过 20 个标题：只列前 20 个并注明总数
  const many = Array.from({ length: 25 }, (_, i) => `标题${i + 1}`);
  const long = sceneCarryPrompt({ usedTitles: many });
  assert.ok(long.includes("标题20"));
  assert.ok(!long.includes("标题21"));
  assert.ok(long.includes("等共 25 个"));
});

test("单场重做：避开前一个兄弟场景的模板，已用标题合并其它段与同段其它场，不含被重做的那场", () => {
  const plan = scenePlanOf(2, [
    { template: "StatementCard", title: "第一场" },
    { template: "CompareCard", title: "第二场" },
    { template: "FlowCard", title: "第三场" },
  ]);
  const others = { previous: { template: "TimelineCard", title: "上一段收尾" }, usedTitles: ["别段标题"] };

  // 重做第二场（index 1）：previous 取同段前一个场景 StatementCard；标题含其它段 + 同段另外两场
  const mid = sceneCarryForSingleScene(plan, 1, others);
  assert.deepEqual(mid.previous, { template: "StatementCard", title: "第一场" });
  assert.deepEqual(mid.usedTitles, ["别段标题", "第一场", "第三场"]);
  const prompt = sceneCarryPrompt(mid);
  assert.ok(prompt.includes("不要再用 StatementCard"));
  assert.ok(!prompt.includes("第二场"), "被重做那一场的标题不该出现在已用标题里");

  // 重做第一场（index 0）：没有同段前一个场景，退回其它段的 previous（上一段收尾）
  const first = sceneCarryForSingleScene(plan, 0, others);
  assert.deepEqual(first.previous, { template: "TimelineCard", title: "上一段收尾" });
  assert.deepEqual(first.usedTitles, ["别段标题", "第二场", "第三场"]);

  // 其它段没有 previous 且是首场：没有 previous 字段
  const noPrev = sceneCarryForSingleScene(plan, 0, { usedTitles: [] });
  assert.equal(noPrev.previous, undefined);
});

test("分镜校验：失效场景的句子并入前一个场景，不漏句", () => {
  const plan = validateScenePlan(
    [
      { from: 1, to: 1, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
      // 缺 value，StatCard 校验不通过
      { from: 2, to: 2, template: "StatCard", title: "营收" },
      { from: 3, to: 4, template: "StatementCard", title: "就交付二十台", quote: "交付二十台" },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  assert.equal(plan.scenes.length, 2);
  assert.deepEqual(
    plan.scenes.map((scene) => [scene.fromSentence, scene.toSentence]),
    [
      [0, 1],
      [2, 3],
    ],
  );
});

test("分镜校验：乱序与重叠区间按顺序收拢成连续句段", () => {
  const plan = validateScenePlan(
    [
      { from: 3, to: 4, template: "StatementCard", title: "就交付二十台", quote: "交付二十台" },
      { from: 1, to: 3, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  assert.deepEqual(
    plan.scenes.map((scene) => [scene.fromSentence, scene.toSentence]),
    [
      [0, 2],
      [3, 3],
    ],
  );
});

test("分镜校验：模板不在白名单或全部校验失败时返回 null", () => {
  assert.equal(validateScenePlan([{ from: 1, to: 1, template: "EvilCard" }], SENTENCES, ACCENT, 1, PALETTE), null);
  assert.equal(
    validateScenePlan([{ from: 1, to: 1, template: "StatementCard", title: "无出处" }], SENTENCES, ACCENT, 1, PALETTE),
    null,
  );
  assert.equal(validateScenePlan([], SENTENCES, ACCENT, 1, PALETTE), null);
  assert.equal(validateScenePlan([{ from: 1, to: 1, template: "StatementCard" }], [], ACCENT, 1, PALETTE), null);
});

test("StatementCard：emphasis 必须在标题里才保留；Grounding 失败丢弃", () => {
  const good = validateScenePlan(
    [
      {
        from: 1,
        to: 1,
        template: "StatementCard",
        title: "答案在财报里",
        emphasis: "财报",
        subtitle: "核心判断",
        quote: "答案在财报里",
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(good);
  assert.equal(good.scenes[0]?.spec.emphasis, "财报");
  assert.equal(good.scenes[0]?.spec.subtitle, "核心判断");

  const badEmphasis = validateScenePlan(
    [
      {
        from: 1,
        to: 1,
        template: "StatementCard",
        title: "答案在财报里",
        emphasis: "不存在",
        quote: "答案在财报里",
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(badEmphasis);
  assert.equal(badEmphasis.scenes[0]?.spec.emphasis, undefined);
});

test("FlowCard：至少两条能指回本场景台词的步骤", () => {
  const plan = validateScenePlan(
    [
      { from: 1, to: 2, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
      {
        from: 3,
        to: 4,
        template: "FlowCard",
        title: "造车十二年",
        steps: [
          { text: "干了十二年", quote: "十二年了" },
          { text: "只交二十台", quote: "交付二十台" },
          // 出处在前一个场景覆盖的第 2 句里，不在本场景范围，应被过滤
          { text: "营收很高", quote: "营收249.8万美元" },
        ],
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  assert.equal(plan.scenes[0]?.spec.compositionId, "StatementCard");
  assert.deepEqual(
    plan.scenes[1]?.spec.beats?.map((beat) => beat.text),
    ["干了十二年", "只交二十台"],
  );

  const tooFew = validateScenePlan(
    [
      {
        from: 4,
        to: 4,
        template: "FlowCard",
        steps: [{ text: "只交二十台", quote: "交付二十台" }],
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.equal(tooFew, null);
});

test("buildParagraphScene：对比卡等主体内容第一次出现再切入，不留只有标题的空窗", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "先给判断",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
      {
        fromSentence: 1,
        toSentence: 1,
        spec: {
          id: "scene-1-1",
          kind: "info",
          compositionId: "CompareCard",
          paragraph: 1,
          title: "两条路",
          label: "",
          accent: ACCENT,
          durationSec: 0,
          compare: {
            left: { name: "左边", stance: "后说", quote: "后面那句" },
            right: { name: "右边", stance: "才关键", quote: "才关键" },
          },
        },
      },
    ],
  };
  const scenes = buildParagraphScene(
    plan,
    [
      { text: "先给判断。", start: 0.4, duration: 2 },
      {
        text: "前面铺垫很长，后面那句才关键。",
        start: 2.6,
        duration: 5,
        words: [
          { text: "前面铺垫很长，", start: 0, end: 2 },
          { text: "后面那句", start: 4, end: 4.5 },
          { text: "才关键。", start: 4.5, end: 5 },
        ],
      },
    ],
    10,
    ACCENT,
  );
  assert.equal(scenes.length, 2);
  // 第二段句首在 2.6s，但主体出处 4s 后才念到 → 场景推迟到 2.6 + 4 - 0.12 = 6.48s 切入
  assert.equal(scenes[1]?.startSec, 6.48);
  assert.equal(scenes[1]?.durationSec, 3.52);
  // 切入后两栏很快到位：左栏 0.12s，右栏 0.62s
  const compareAt = scenes[1]?.props.compareAt as { left: number; right: number } | undefined;
  assert.ok(compareAt);
  assert.ok(Math.abs(compareAt.left - 0.12) < 0.03, "left=" + compareAt.left);
  assert.ok(Math.abs(compareAt.right - 0.62) < 0.03, "right=" + compareAt.right);
  // 前一个场景延长接住空档
  assert.equal(scenes[0]?.durationSec, 6.48);
});

test("buildParagraphScene：按句首切场景，并把要点时刻换算成场景内秒数", () => {
  const plan = validateScenePlan(
    [
      { from: 1, to: 1, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
      {
        from: 2,
        to: 3,
        template: "StatCard",
        title: "机器人撑起营收",
        stat: { value: "249.8万美元", caption: "前三季度营收", quote: "今年前三季度营收249.8万美元" },
        beats: [
          { text: "涨了五倍多", quote: "涨了513.8%" },
          { text: "汽车可以忽略", quote: "汽车业务可以忽略不计" },
        ],
      },
      { from: 4, to: 4, template: "StatementCard", title: "就交付二十台", quote: "交付二十台" },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);

  const scenes = buildParagraphScene(
    plan,
    [
      { text: "答案在财报里。", start: 0.5, duration: 1.5 },
      {
        text: "今年前三季度营收249.8万美元，涨了513.8%。",
        start: 2.7,
        duration: 3.2,
        words: [
          { text: "今年前三季度营收", start: 0.1, end: 1.0 },
          { text: "249.8万美元", start: 1.0, end: 2.0 },
          { text: "涨了", start: 2.0, end: 2.2 },
          { text: "513.8%", start: 2.2, end: 3.0 },
        ],
      },
      { text: "几乎全部来自机器人，汽车业务可以忽略不计。", start: 6.1, duration: 3.0 },
      { text: "十二年了，就交付二十台。", start: 9.3, duration: 2.0 },
    ],
    12,
    ACCENT,
  );

  assert.equal(scenes.length, 3);
  // 场景 2 提前 0.12s 切入，场景 3 同理
  assert.equal(scenes[0]?.startSec, 0);
  assert.equal(scenes[1]?.startSec, 2.58);
  assert.equal(scenes[1]?.durationSec, 6.6);
  assert.equal(scenes[2]?.startSec, 9.18);
  assert.equal(scenes[2]?.durationSec, 2.82);

  // 场景内卡片不画背景，交给 ParagraphScene 统一铺
  assert.equal(scenes[0]?.props.bare, true);
  assert.equal(scenes[0]?.props.emphasis, undefined);
  assert.equal(scenes[1]?.props.bare, true);

  // 「涨了513.8%」从第二句 2.0s 处念到（句起点相对场景 0.12s）→ 场景内 2.12s
  const beats = scenes[1]?.props.beats as { text: string; at: number }[] | undefined;
  assert.ok(beats && beats.length === 2);
  assert.equal(beats[0]?.text, "涨了五倍多");
  assert.ok(Math.abs((beats[0]?.at ?? 0) - 2.12) < 0.03, `beat0=${beats[0]?.at}`);
  // 第二句没有词时间，按字序比例估算：句起点相对场景 3.52s + 3.0s × 9/19 ≈ 4.94s
  assert.equal(beats[1]?.text, "汽车可以忽略");
  assert.ok(Math.abs((beats[1]?.at ?? 0) - 4.94) < 0.03, `beat1=${beats[1]?.at}`);
  assert.equal(scenes[2]?.compositionId, "StatementCard");

  // 数据卡大数字对齐台词：value「249.8万美元」在第二句 1.0~2.0s 的词节点念完，
  // 句首相对场景 0.12s → 场景内 2.12s；场景里 startFrame=0，valueAtSec 就是场景内秒数
  assert.equal(scenes[1]?.props.valueAtSec, 2.12);
});

test("buildParagraphScene：数据卡定位不到大数字（文案与读法对不上 / 没有更早的词）时不传 valueAtSec", () => {
  const plan = validateScenePlan(
    [
      {
        from: 1,
        to: 1,
        template: "StatCard",
        title: "出口",
        stat: { value: "1030.3万辆", quote: "中国汽车出口一千零三十点三万辆" },
      },
    ],
    [{ text: "中国汽车出口一千零三十点三万辆。" }],
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  const scenes = buildParagraphScene(
    plan,
    [{ text: "中国汽车出口一千零三十点三万辆。", start: 0, duration: 3 }],
    3,
    ACCENT,
  );
  assert.equal(scenes[0]?.compositionId, "StatCard");
  assert.equal(scenes[0]?.props.valueAtSec, undefined, "定位不到就不传，组件回落旧版固定节奏");
});

test("场景背景变体：同种子稳定、相邻段尽量错开", () => {
  assert.equal(pickSceneBackdrop(7, 1), pickSceneBackdrop(7, 1));
  assert.notEqual(pickSceneBackdrop(7, 1), pickSceneBackdrop(7, 2));
  assert.ok(SCENE_BACKDROP_VARIANTS.includes(pickSceneBackdrop(0, 1)));
  assert.ok(SCENE_BACKDROP_VARIANTS.includes(pickSceneBackdrop(-3, 9)));
});

test("分镜场景按模板带入场变体：陈述聚焦、对比横滑、其余上浮", () => {
  const plan = validateScenePlan(
    [
      { from: 1, to: 1, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
      {
        from: 2,
        to: 3,
        template: "CompareCard",
        title: "对比",
        left: { name: "营收", stance: "249.8万美元", quote: "今年前三季度营收249.8万美元" },
        right: { name: "汽车", stance: "可以忽略", quote: "汽车业务可以忽略不计" },
      },
      {
        from: 4,
        to: 4,
        template: "FlowCard",
        steps: [
          { text: "干了十二年", quote: "十二年了" },
          { text: "只交二十台", quote: "交付二十台" },
        ],
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  const scenes = buildParagraphScene(
    plan,
    SENTENCES.map((sentence, i) => ({ text: sentence.text, start: i * 3, duration: 2.5 })),
    14,
    ACCENT,
  );
  assert.deepEqual(
    scenes.map((scene) => [scene.compositionId, scene.enter]),
    [
      ["StatementCard", "zoom"],
      ["CompareCard", "slide"],
      ["FlowCard", "rise"],
    ],
  );
});

test("applySceneEdits：改标题自动清理失效强调词，只允许 Statement 带眉题/强调", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "靠机器人活下来",
          subtitle: "不是行业要完",
          emphasis: "活下来",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
      {
        fromSentence: 1,
        toSentence: 1,
        spec: {
          id: "scene-1-1",
          kind: "info",
          compositionId: "StatCard",
          paragraph: 1,
          title: "营收结构",
          label: "",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  const next = applySceneEdits(plan, [
    { index: 0, title: "全靠机器人撑着", subtitle: "  真正的基本盘  ", emphasis: "机器人" },
    { index: 1, title: "前三季度营收", subtitle: "不应生效", emphasis: "营收" },
    { index: 9, title: "越界忽略" },
  ]);
  assert.equal(next.scenes[0]?.spec.title, "全靠机器人撑着");
  assert.equal(next.scenes[0]?.spec.subtitle, "真正的基本盘");
  assert.equal(next.scenes[0]?.spec.emphasis, "机器人");
  assert.equal(next.scenes[1]?.spec.title, "前三季度营收");
  assert.equal(next.scenes[1]?.spec.subtitle, undefined);
  assert.equal(next.scenes[1]?.spec.emphasis, undefined);
  // 原计划不被修改
  assert.equal(plan.scenes[0]?.spec.title, "靠机器人活下来");

  // 删掉强调词所在文字后，强调词自动清空；眉题清空则移除字段
  const cleared = applySceneEdits(next, [{ index: 0, title: "行业没有完", subtitle: "", emphasis: "机器人" }]);
  assert.equal(cleared.scenes[0]?.spec.emphasis, undefined);
  assert.equal(cleared.scenes[0]?.spec.subtitle, undefined);
});

test("applySceneEdits：新的强调词必须出现在标题中", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "十二年就二十台",
          emphasis: "二十台",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  const next = applySceneEdits(plan, [{ index: 0, emphasis: "十二年" }]);
  assert.equal(next.scenes[0]?.spec.emphasis, "十二年");
  const invalid = applySceneEdits(plan, [{ index: 0, emphasis: "找不到" }]);
  assert.equal(invalid.scenes[0]?.spec.emphasis, undefined);
});

test("applySceneEdits：覆盖数据 / 对比 / 时间线 / 步骤 / 人物等模板字段，且保留溯源 quote", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 1,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatCard",
          paragraph: 1,
          title: "营收结构",
          label: "",
          accent: ACCENT,
          durationSec: 0,
          statQuote: "今年前三季度营收249.8万美元",
          stat: {
            value: "249.8万美元",
            caption: "前三季度营收",
            note: "同比涨513.8%",
          },
          beats: [{ text: "几乎全部来自机器人", quote: "几乎全部来自机器人" }],
        },
      },
      {
        fromSentence: 2,
        toSentence: 2,
        spec: {
          id: "scene-1-1",
          kind: "info",
          compositionId: "CompareCard",
          paragraph: 1,
          title: "两条路",
          label: "",
          accent: ACCENT,
          durationSec: 0,
          compare: {
            left: { name: "机器人业务", stance: "股价跌超99%也没少跌", quote: "机器人业务也没少跌" },
            right: { name: "造车", stance: "无底洞", quote: "总比造车那个无底洞强" },
          },
        },
      },
      {
        fromSentence: 3,
        toSentence: 3,
        spec: {
          id: "scene-1-2",
          kind: "info",
          compositionId: "TimelineCard",
          paragraph: 1,
          title: "交付对比",
          label: "",
          accent: ACCENT,
          durationSec: 0,
          timeline: [
            { time: "十二年", text: "一共交付二十台左右", quote: "十二年了，就二十台" },
            { time: "现在", text: "换我也干机器人", quote: "换我我也干机器人" },
          ],
        },
      },
      {
        fromSentence: 4,
        toSentence: 5,
        spec: {
          id: "scene-1-3",
          kind: "info",
          compositionId: "FlowCard",
          paragraph: 1,
          title: "为什么",
          label: "",
          accent: ACCENT,
          durationSec: 0,
          beats: [
            { text: "融资百亿", quote: "融了很多钱" },
            { text: "量产跳票", quote: "车没造出来" },
          ],
        },
      },
    ],
  };
  const next = applySceneEdits(plan, [
    {
      index: 0,
      title: "机器人撑起营收",
      stat: { value: "249.8万美元", caption: "前三季度", note: "涨了五倍" },
      beats: [{ text: "全靠机器人" }],
    },
    {
      index: 1,
      compare: { left: { name: "机器人", stance: "跌超99%" }, right: { name: "造车", stance: "无底洞", note: "别碰" } },
    },
    {
      index: 2,
      timeline: [
        { time: "12年", text: "只交二十台" },
        { time: "现在", text: "都想干机器人" },
      ],
    },
    { index: 3, beats: [{ text: "烧光融资" }, { text: "量产跳票" }] },
  ]);
  assert.equal(next.scenes[0]?.spec.title, "机器人撑起营收");
  assert.equal(next.scenes[0]?.spec.stat?.caption, "前三季度");
  assert.equal(next.scenes[0]?.spec.stat?.note, "涨了五倍");
  assert.equal(next.scenes[0]?.spec.statQuote, "今年前三季度营收249.8万美元");
  assert.equal(next.scenes[0]?.spec.beats?.[0]?.text, "全靠机器人");
  assert.equal(next.scenes[0]?.spec.beats?.[0]?.quote, "几乎全部来自机器人");
  assert.equal(next.scenes[1]?.spec.compare?.left.name, "机器人");
  assert.equal(next.scenes[1]?.spec.compare?.left.stance, "跌超99%");
  assert.equal(next.scenes[1]?.spec.compare?.left.quote, "机器人业务也没少跌");
  assert.equal(next.scenes[1]?.spec.compare?.right.note, "别碰");
  assert.equal(next.scenes[2]?.spec.timeline?.[0]?.time, "12年");
  assert.equal(next.scenes[2]?.spec.timeline?.[0]?.text, "只交二十台");
  assert.equal(next.scenes[2]?.spec.timeline?.[0]?.quote, "十二年了，就二十台");
  assert.equal(next.scenes[3]?.spec.beats?.[0]?.text, "烧光融资");
  assert.equal(next.scenes[3]?.spec.beats?.[1]?.text, "量产跳票");
  // 原计划不被改动（深拷贝）
  assert.equal(plan.scenes[0]?.spec.stat?.caption, "前三季度营收");
  assert.equal(plan.scenes[1]?.spec.compare?.left.name, "机器人业务");
  // 空标题 / 空主数字不会把必填字段清掉；空备注可清空
  const guarded = applySceneEdits(next, [
    { index: 0, title: "   ", stat: { value: "", note: "" } },
    { index: 1, compare: { left: { name: "" } } },
  ]);
  assert.equal(guarded.scenes[0]?.spec.title, "机器人撑起营收");
  assert.equal(guarded.scenes[0]?.spec.stat?.value, "249.8万美元");
  assert.equal(guarded.scenes[0]?.spec.stat?.note, undefined);
  assert.equal(guarded.scenes[1]?.spec.compare?.left.name, "机器人");
});

test("applySceneEdits：PersonCard 可改身份与判断句", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "PersonCard",
          paragraph: 1,
          title: "贾跃亭",
          role: "FF创始人",
          line: "造车十二年",
          label: "",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  const next = applySceneEdits(plan, [{ index: 0, role: "创始人", line: "下周回国" }]);
  assert.equal(next.scenes[0]?.spec.role, "创始人");
  assert.equal(next.scenes[0]?.spec.line, "下周回国");
});

test("applySceneStructure：拆分 / 合并 / 删除都保持连续覆盖与场景 id 重排", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 2,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "第一场",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
      {
        fromSentence: 3,
        toSentence: 4,
        spec: {
          id: "scene-1-1",
          kind: "info",
          compositionId: "ListCard",
          paragraph: 1,
          title: "第二场",
          label: "",
          accent: ACCENT,
          durationSec: 0,
          beats: [{ text: "要点", quote: "台词" }],
        },
      },
      {
        fromSentence: 5,
        toSentence: 5,
        spec: {
          id: "scene-1-2",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "第三场",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };

  // 第 1 场在第 2 句（0 起下标 1）前拆成两场
  const split = applySceneStructure(plan, { action: "split", index: 0, atSentence: 1 });
  assert.deepEqual(
    split.scenes.map((scene) => [scene.fromSentence, scene.toSentence, scene.spec.id, scene.spec.title]),
    [
      [0, 0, "scene-1-0", "第一场"],
      [1, 2, "scene-1-1", "第一场"],
      [3, 4, "scene-1-2", "第二场"],
      [5, 5, "scene-1-3", "第三场"],
    ],
  );
  assert.notEqual(split.scenes[0]?.spec, split.scenes[1]?.spec);

  // 合并第 2、3 场，保留前一场 spec
  const merged = applySceneStructure(split, { action: "merge", index: 1 });
  assert.deepEqual(
    merged.scenes.map((scene) => [scene.fromSentence, scene.toSentence, scene.spec.title]),
    [
      [0, 0, "第一场"],
      [1, 4, "第一场"],
      [5, 5, "第三场"],
    ],
  );

  // 删除中间场景，句子并入前一场
  const deletedMiddle = applySceneStructure(split, { action: "delete", index: 1 });
  assert.deepEqual(
    deletedMiddle.scenes.map((scene) => [scene.fromSentence, scene.toSentence, scene.spec.title]),
    [
      [0, 2, "第一场"],
      [3, 4, "第二场"],
      [5, 5, "第三场"],
    ],
  );
  // 删除第一场，下一场从 0 句起
  const deletedFirst = applySceneStructure(split, { action: "delete", index: 0 });
  assert.deepEqual(
    deletedFirst.scenes.map((scene) => [scene.fromSentence, scene.toSentence, scene.spec.title]),
    [
      [0, 2, "第一场"],
      [3, 4, "第二场"],
      [5, 5, "第三场"],
    ],
  );
  assert.equal(deletedFirst.scenes[0]?.spec.id, "scene-1-0");
});

test("applySceneStructure：非法操作原样返回", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 1,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "唯一场景",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  assert.equal(applySceneStructure(plan, { action: "split", index: 0, atSentence: 0 }), plan);
  assert.equal(applySceneStructure(plan, { action: "split", index: 0, atSentence: 2 }), plan);
  assert.equal(applySceneStructure(plan, { action: "merge", index: 0 }), plan);
  assert.equal(applySceneStructure(plan, { action: "delete", index: 0 }), plan);
  assert.equal(applySceneStructure(plan, { action: "delete", index: 3 }), plan);
});

test("UnderlineCard：passage / emphasis 必须原样来自本场景台词，改写与跨场景的丢弃", () => {
  const plan = validateScenePlan(
    [
      { from: 1, to: 1, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
      {
        from: 2,
        to: 3,
        template: "UnderlineCard",
        title: "钱不是造车挣的",
        // 去标点后能在第 2 句找到 → 保留，取回带回标点的原文
        passage: "今年前三季度营收249.8万美元，涨了513.8%",
        // 强调词去标点后是 passage 子串 → 保留；quote 用于定位逐字时刻，不是必填
        emphasis: "涨了513.8%",
        quote: "涨了513.8%",
      },
      {
        from: 4,
        to: 4,
        template: "UnderlineCard",
        title: "就交二十台",
        // 去掉了逗号仍能对上 → 取回带逗号的原文
        passage: "十二年了就交付二十台",
        // 强调词不在摘录里 → 清掉，只显示原文不划线
        emphasis: "只交二十台",
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  const first = plan.scenes[1]?.spec;
  assert.equal(plan.scenes[1]?.spec.compositionId, "UnderlineCard");
  assert.equal(first?.passage, "今年前三季度营收249.8万美元，涨了513.8%");
  assert.equal(first?.emphasis, "涨了513.8%");
  assert.equal(first?.title, "钱不是造车挣的");
  assert.equal(first?.label, "原文");
  const second = plan.scenes[2]?.spec;
  assert.equal(second?.passage, "十二年了，就交付二十台");
  assert.equal(second?.emphasis, undefined);
});

test("UnderlineCard：改写过的句子、过短摘录、跨场景句子都校验不过", () => {
  // 把「营收」改成「收入」——不是原文
  const rewritten = validateScenePlan(
    [
      { from: 1, to: 1, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
      { from: 2, to: 3, template: "UnderlineCard", title: "改写", passage: "今年前三季度收入249.8万美元" },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  // 第 2 场校验失败，它覆盖的第 2~3 句并入前一个陈述卡，整段只剩一张陈述卡
  assert.ok(rewritten);
  assert.deepEqual(
    rewritten.scenes.map((scene) => [scene.fromSentence, scene.toSentence, scene.spec.compositionId]),
    [[0, 3, "StatementCard"]],
  );
  // 摘录里的句子出自别场（第 2 句），放在只覆盖第 4 句的场景里过不了
  const crossScene = validateScenePlan(
    [
      { from: 1, to: 3, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
      { from: 4, to: 4, template: "UnderlineCard", title: "抢别场的句子", passage: "今年前三季度营收249.8万美元" },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(crossScene);
  assert.deepEqual(
    crossScene.scenes.map((scene) => scene.spec.compositionId),
    ["StatementCard"],
  );
  // 过短的摘录（不足 8 个正文字）
  const tooShort = validateScenePlan(
    [{ from: 1, to: 2, template: "UnderlineCard", title: "太短", passage: "答案在财报里" }],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.equal(tooShort, null);
});

test("UnderlineCard：超长摘录优先在标点处截断，截断后重点词不在摘录里就清掉", () => {
  const sentences = [
    {
      text: "这不是一次普通的裁员，而是一家公司把过去十年最赚钱的部门整个交出去，换成一张还没有兑现的支票，而股东们甚至连这张支票的面额都还没看清。",
    },
  ];
  const plan = validateScenePlan(
    [
      {
        from: 1,
        to: 1,
        template: "UnderlineCard",
        title: "交出去的是什么",
        passage: sentences[0]!.text,
        // 重点在后半句，截断后不再属于摘录 → 应被清掉，而不是指向不存在的字
        emphasis: "还没兑现的支票",
        quote: "还没兑现的支票",
      },
    ],
    sentences,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  const passage = plan.scenes[0]?.spec.passage ?? "";
  // 52 个正文字以内、停在标点处、是原文前缀
  assert.ok(passage.length > 0);
  assert.ok(sentences[0]!.text.startsWith(passage));
  // 停在逗号前的完整分句：下一个原文字符就是逗号（表示截在标点断点，而不是硬切半句）
  assert.equal(sentences[0]!.text.charAt(passage.length), "，", "应停在逗号断点: " + passage);
  assert.ok(Array.from(passage.replace(/[\s，,。.！!？?；;：:、“”‘’"'（）()《》〈〉【】…—\-·~]/g, "")).length <= 52);
  assert.equal(plan.scenes[0]?.spec.emphasis, undefined);
});

test("underlineTimes：有词时间时逐字插值到真实发音区间，并钳到场景起点之后", () => {
  const sentences = [
    {
      text: "前面铺垫很长，后面那句才关键。",
      start: 2.6,
      duration: 5,
      words: [
        { text: "前面铺垫很长，", start: 0, end: 2 },
        { text: "后面那句", start: 4, end: 4.5 },
        { text: "才关键。", start: 4.5, end: 5 },
      ],
    },
  ];
  // 传入的句子时间已是「相对场景起点」（buildParagraphScene 会先减掉场景起点）。
  // 这里句子 0.12s 起，「才关键」在词里从 4.5s 念到 5s → 相对 4.62 ~ 5.12
  sentences[0]!.start = 0.12;
  const marks = underlineTimes("才关键", sentences, 6.6);
  assert.ok(marks);
  // 3 个字 + 1 条收笔 = 4 条锚点，at 依次 0..3
  assert.deepEqual(
    marks.map((mark) => mark.at),
    [0, 1, 2, 3],
  );
  const t0 = marks[0]!.time;
  const tEnd = marks[3]!.time;
  assert.ok(Math.abs(t0 - 4.62) < 0.03, "t0=" + t0);
  assert.ok(Math.abs(tEnd - 5.12) < 0.03, "tEnd=" + tEnd);
  // 中间两个字单调递增，每个字等分这个词的 0.5s
  assert.ok(Math.abs(marks[1]!.time - (4.62 + 0.5 / 3)) < 0.03, "t1=" + marks[1]!.time);
  assert.ok(Math.abs(marks[2]!.time - (4.62 + 1 / 3)) < 0.03, "t2=" + marks[2]!.time);
  // 场景在句子中途切入：句首部分落在负时间，锚点一律钳到 0，不会出现「一进场就划完」
  const early = underlineTimes("前面", [{ ...sentences[0]!, start: -3.8, duration: 0.2 }], 3.52);
  assert.ok(early);
  assert.ok(early.every((mark) => mark.time >= 0));
});

test("underlineTimes：没有词时间按字位比例估算，保证单调且收在句内的字尾", () => {
  const sentences = [{ text: "十二年了，就交付二十台。", start: 0.5, duration: 2.4 }];
  // 正文字：十二年了就交付二十台 = 10 字；「二十台」是第 8~10 字（下标 7~9）
  const marks = underlineTimes("二十台", sentences, 3);
  assert.ok(marks);
  assert.equal(marks.length, 4);
  const per = 2.4 / 10;
  assert.ok(Math.abs(marks[0]!.time - (0.5 + 7 * per)) < 0.02, "t0=" + marks[0]!.time);
  assert.ok(Math.abs(marks[3]!.time - (0.5 + 2.4)) < 0.02, "tEnd=" + marks[3]!.time);
  for (let i = 1; i < marks.length; i++) assert.ok(marks[i]!.time >= marks[i - 1]!.time);
});

test("underlineTimes：强调词不存在 / 过短返回 undefined，组件走匀速兜底", () => {
  assert.equal(underlineTimes(undefined, [{ text: "就交付二十台。", start: 0, duration: 2 }], 2), undefined);
  assert.equal(underlineTimes("俩", [{ text: "就交付二十台。", start: 0, duration: 2 }], 2), undefined);
  assert.equal(underlineTimes("不存在", [{ text: "就交付二十台。", start: 0, duration: 2 }], 2), undefined);
  assert.equal(underlineTimes("二十台", [], 2), undefined);
});

/**
 * 回归：台词里同一重点词前面先出现过，原文卡摘录的是后面那句时，
 * 旧的 underlineTimes 只取整段首次出现，划线时刻会落在前面那句上（画面一开始就划完 / 划错位置）。
 */
test("underlineTimes：同一重点词在更早的台词里出现过时，只在 passage 窗口内定位并映射回正确句 / 词时间", () => {
  const sentences = [
    { text: "营收增长很快，利润也高。", start: 0, duration: 2 },
    { text: "营收增长很快，利润却没跟上。", start: 2.5, duration: 2.4 },
  ];
  // 不带 passage（旧调用）：仍取整段首次出现，保持向后兼容
  const legacy = underlineTimes("利润", sentences, 5);
  assert.ok(legacy);
  assert.ok(legacy[0]!.time < 2, "旧行为落在第一句 t0=" + legacy[0]!.time);
  // 带 passage：摘录来自第二句 → 锚点落在第二句里的「利润」上
  const passage = "营收增长很快，利润却没跟上";
  const marks = underlineTimes("利润", sentences, 5, passage);
  assert.ok(marks);
  // 归一化摘录 12 字：「利润」下标 6；第二句正文字 12 字，2.5 + 2.4 * 6/12 = 3.7，收笔到第 8 字末 4.1
  const per = 2.4 / 12;
  assert.ok(Math.abs(marks[0]!.time - (2.5 + 6 * per)) < 0.05, "t0=" + marks[0]!.time);
  assert.ok(Math.abs(marks[2]!.time - (2.5 + 8 * per)) < 0.05, "tEnd=" + marks[2]!.time);
  assert.ok(marks.every((mark) => mark.time >= 2.5));
  // 有词时间时同样按 passage 选中的那句插值（取第二句的词时间而非第一句）
  const worded = [
    {
      text: "营收增长很快，利润也高。",
      start: 0,
      duration: 2,
      words: [
        { text: "营收增长很快，", start: 0, end: 1 },
        { text: "利润也高。", start: 1, end: 2 },
      ],
    },
    {
      text: "营收增长很快，利润却没跟上。",
      start: 2.5,
      duration: 2.4,
      words: [
        { text: "营收增长很快，", start: 0, end: 1 },
        { text: "利润却没跟上。", start: 1, end: 2.4 },
      ],
    },
  ];
  const withWords = underlineTimes("利润", worded, 5, passage);
  assert.ok(withWords);
  // 第二句「利润」词从相对 1s 开始 → 2.5 + 1 = 3.5
  assert.ok(Math.abs(withWords[0]!.time - 3.5) < 0.05, "t0=" + withWords[0]!.time);
  // passage 对不上（旧数据 / 手写）→ 退回整段首次出现，不返回 undefined
  const fallback = underlineTimes("利润", sentences, 5, "完全对不上的摘录");
  assert.ok(fallback);
  assert.ok(fallback[0]!.time < 2);
  // passage 里没有该重点词 → 退回整段首次出现（不由 passage 乱指）
  const notInPassage = underlineTimes("利润", sentences, 5, "营收增长很快却没跟上");
  assert.ok(notInPassage);
});

test("buildParagraphScene：UnderlineCard 逐字时刻按本场摘录定位——重点词在前句先出现也不抢跑", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 1,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "UnderlineCard",
          paragraph: 1,
          title: "利润没跟上",
          passage: "营收增长很快，利润却没跟上",
          emphasis: "利润",
          label: "原文",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  const scenes = buildParagraphScene(
    plan,
    [
      { text: "营收增长很快，利润也高。", start: 0, duration: 2 },
      { text: "营收增长很快，利润却没跟上。", start: 2.5, duration: 2.4 },
    ],
    5,
    ACCENT,
  );
  assert.equal(scenes.length, 1);
  assert.equal(scenes[0]?.startSec, 0);
  const at = scenes[0]?.props.underlineAt as { at: number; time: number }[] | undefined;
  assert.ok(at && at.length === 3);
  // 场景从第一句开始，但划线要等第二句念到「利润」：3.7s，而不是第一句的 0.75s 左右
  assert.ok(at[0]!.time > 3.5 && at[0]!.time < 3.9, "t0=" + at[0]!.time);
  assert.ok(at[2]!.time >= at[0]!.time);
});

/**
 * 回归：原文摘录的前 8 个字与更早一句相同（甚至重复同一句话的开头）时，
 * 旧的 8 字前缀锚点会匹配到前句、把原文卡提前切进来空等；现在用整段摘录定位。
 */
test("buildParagraphScene：UnderlineCard 切入锚点按整段摘录定位——同开头的前句不抢锚点", () => {
  const plan = (passage: string): ParagraphScenePlan => ({
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "先给判断",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
      {
        fromSentence: 1,
        toSentence: 2,
        spec: {
          id: "scene-1-1",
          kind: "info",
          compositionId: "UnderlineCard",
          paragraph: 1,
          title: "原文",
          passage,
          label: "原文",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  });
  const sentences = [
    { text: "先给判断。", start: 0, duration: 1 },
    // 第一句包含摘录的前 8 个正文字「答案在财报里利润」，但整段摘录只在第二句里
    { text: "答案在财报里，利润也高。", start: 1.2, duration: 2.4 },
    { text: "答案在财报里，利润却没跟上。", start: 4.0, duration: 2.6 },
  ];
  const passage = "答案在财报里，利润却没跟上";
  const scenes = buildParagraphScene(plan(passage), sentences, 7, ACCENT);
  const underline = scenes[1];
  assert.ok(underline);
  // 若错误锚到前句的 8 字前缀（1.2s）→ startSec ≈ 1.08；按整段摘录锚到第二句（4.0s）→ startSec = 4.0 − 0.12 = 3.88
  assert.equal(underline.startSec, 3.88);
  assert.equal(underline.props.passage, passage);
});

test("buildParagraphScene：UnderlineCard 带 passage / emphasis / 逐字时刻，入场走上浮", () => {
  const plan = validateScenePlan(
    [
      { from: 1, to: 1, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
      {
        from: 2,
        to: 4,
        template: "UnderlineCard",
        title: "交出去的十年",
        passage: "十二年了，就交付二十台",
        emphasis: "二十台",
        quote: "交付二十台",
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  const scenes = buildParagraphScene(
    plan,
    [
      { text: "答案在财报里。", start: 0, duration: 1.5 },
      { text: "今年前三季度营收249.8万美元，涨了513.8%。", start: 2, duration: 3 },
      { text: "几乎全部来自机器人，汽车业务可以忽略不计。", start: 5, duration: 2.4 },
      { text: "十二年了，就交付二十台。", start: 7.5, duration: 2.4 },
    ],
    10.5,
    ACCENT,
  );
  assert.equal(scenes.length, 2);
  assert.equal(scenes[1]?.compositionId, "UnderlineCard");
  assert.equal(scenes[1]?.enter, "rise");
  assert.equal(scenes[1]?.props.bare, true);
  assert.equal(scenes[1]?.props.passage, "十二年了，就交付二十台");
  assert.equal(scenes[1]?.props.emphasis, "二十台");
  assert.equal(scenes[1]?.props.title, "交出去的十年");
  const at = scenes[1]?.props.underlineAt as { at: number; time: number }[] | undefined;
  assert.ok(at && at.length === 4);
  // 场景在 7.38s 切入（7.5 − 0.12），第 4 句起点相对 0.12s
  assert.equal(scenes[1]?.startSec, 7.38);
  assert.ok(at[0]!.time >= 0.1 && at[0]!.time < 2.6, "t0=" + at[0]!.time);
  assert.ok(at[0]!.time <= at[3]!.time && at[3]!.time <= 2.6);
});

test("applySceneEdits：UnderlineCard 可改摘录与划线重点，重点必须落在摘录里，改标题不清强调词", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "UnderlineCard",
          paragraph: 1,
          title: "交出去的十年",
          passage: "十二年了，就交付二十台。",
          emphasis: "二十台",
          label: "原文",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  // 改标题：重点词不依赖标题，应保留
  const renamed = applySceneEdits(plan, [{ index: 0, title: "只交了二十台" }]);
  assert.equal(renamed.scenes[0]?.spec.title, "只交了二十台");
  assert.equal(renamed.scenes[0]?.spec.emphasis, "二十台");
  // 改重点词：取自摘录里的原文写法（输入不带逗号也能对回「就交付二十台」）
  const reweighted = applySceneEdits(plan, [{ index: 0, emphasis: "就交付二十台" }]);
  assert.equal(reweighted.scenes[0]?.spec.emphasis, "就交付二十台");
  // 不在摘录里 → 清空；超过 10 字 → 清空
  assert.equal(applySceneEdits(plan, [{ index: 0, emphasis: "营收" }]).scenes[0]?.spec.emphasis, undefined);
  assert.equal(
    applySceneEdits(plan, [{ index: 0, emphasis: "十二年了就交付二十台一二三四" }]).scenes[0]?.spec.emphasis,
    undefined,
  );
  // 改摘录后旧重点不再命中 → 自动清掉；与校验同一套规则：句末标点保留、只收掉半句处吊着的逗号
  const newPassage = applySceneEdits(plan, [{ index: 0, passage: "几乎全部来自机器人，汽车业务可以忽略不计。" }]);
  assert.equal(newPassage.scenes[0]?.spec.passage, "几乎全部来自机器人，汽车业务可以忽略不计。");
  assert.equal(newPassage.scenes[0]?.spec.emphasis, undefined);
  // 手工编辑同样压空白、去掉末尾吊着的逗号；过短（不足 8 个正文字）或清洗后为空时保留旧摘录
  const tidied = applySceneEdits(plan, [{ index: 0, passage: "  十二年了，   就交付二十台， " }]);
  assert.equal(tidied.scenes[0]?.spec.passage, "十二年了， 就交付二十台");
  const tooShortEdit = applySceneEdits(plan, [{ index: 0, passage: "太短" }]);
  assert.equal(tooShortEdit.scenes[0]?.spec.passage, "十二年了，就交付二十台。");
  const emptyEdit = applySceneEdits(plan, [{ index: 0, passage: "   " }]);
  assert.equal(emptyEdit.scenes[0]?.spec.passage, "十二年了，就交付二十台。");
});

test("applySceneEdits：手工改摘录与 underlineSceneSpec 用同一套截断规则（52 正文字、优先断在标点、不补省略号）", () => {
  const longSentence =
    "这不是一次普通的裁员，而是一家公司把过去十年最赚钱的部门整个交出去，换成一张还没有兑现的支票，而股东们甚至连这张支票的面额都还没看清。";
  const plan = validateScenePlan(
    [
      {
        from: 1,
        to: 1,
        template: "UnderlineCard",
        title: "交出去的是什么",
        passage: "这不是一次普通的裁员",
      },
    ],
    [{ text: longSentence }],
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  assert.equal(plan.scenes[0]?.spec.passage, "这不是一次普通的裁员");
  // 人工整段粘贴超长原文
  const edited = applySceneEdits(plan, [{ index: 0, passage: longSentence }]);
  const after = edited.scenes[0]?.spec.passage ?? "";
  assert.ok(after.length > 0);
  assert.ok(longSentence.startsWith(after));
  assert.equal(longSentence.charAt(after.length), "，", "应停在逗号断点: " + after);
  assert.ok(Array.from(after.replace(/[\s，,。.！!？?；;：:、“”‘’"'（）()《》〈〉【】…—\-·~]/g, "")).length <= 52);
  assert.ok(!after.endsWith("…"), "不补省略号");
  // 模型校验路径对同一段超长原文的截断结果完全一致（两条路径共用 fitUnderlinePassage）
  const validated = validateScenePlan(
    [
      {
        from: 1,
        to: 1,
        template: "UnderlineCard",
        title: "交出去的是什么",
        passage: longSentence,
      },
    ],
    [{ text: longSentence }],
    ACCENT,
    1,
    PALETTE,
  );
  assert.equal(validated?.scenes[0]?.spec.passage, after);
  // 再次应用同一编辑保持幂等
  assert.equal(applySceneEdits(edited, [{ index: 0, passage: longSentence }]).scenes[0]?.spec.passage, after);
});

test("纸感主题：草稿显式写 theme=paper 时只留在引文类卡上，其它模板忽略；缺省不带 theme 保持旧行为", () => {
  const raw = [
    { from: 1, to: 1, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里", theme: "paper" },
    {
      from: 2,
      to: 3,
      template: "UnderlineCard",
      title: "钱不是造车挣的",
      passage: "今年前三季度营收249.8万美元，涨了513.8%",
      emphasis: "涨了513.8%",
      quote: "涨了513.8%",
      theme: " PAPER ",
    },
    {
      from: 4,
      to: 4,
      template: "UnderlineCard",
      title: "就交二十台",
      passage: "十二年了就交付二十台",
      theme: "light",
    },
  ];
  const plan = validateScenePlan(raw, SENTENCES, ACCENT, 1, PALETTE);
  assert.ok(plan);
  assert.equal(plan.scenes[0]?.spec.theme, "paper");
  assert.equal(plan.scenes[1]?.spec.theme, "paper");
  // 非法值不写进 spec
  assert.equal(plan.scenes[2]?.spec.theme, undefined);

  // 数据卡 / 对比卡 / 时间线卡没有主题：草稿写了也不认
  const other = validateScenePlan(
    [
      {
        from: 1,
        to: 2,
        template: "StatCard",
        title: "营收暴涨",
        stat: { value: "513.8%", caption: "同比涨幅", note: "前三季度", quote: "涨了513.8%" },
        theme: "paper",
      },
      {
        from: 3,
        to: 4,
        template: "CompareCard",
        title: "造车还是机器人",
        left: { name: "造车", stance: "交付二十台", quote: "就交付二十台" },
        right: { name: "机器人", stance: "几乎全部营收", quote: "几乎全部来自机器人" },
        theme: "paper",
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(other);
  for (const scene of other.scenes) assert.equal(scene.spec.theme, undefined, scene.spec.compositionId);
});

test("纸感主题：全局 CARD_THEME 作为缺省——paper 补到两类引文卡、mixed 只补原文卡、dark 不补；显式 dark 可覆盖", () => {
  const raw = [
    { from: 1, to: 1, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
    {
      from: 2,
      to: 3,
      template: "UnderlineCard",
      title: "钱不是造车挣的",
      passage: "今年前三季度营收249.8万美元，涨了513.8%",
      quote: "涨了513.8%",
    },
    { from: 4, to: 4, template: "UnderlineCard", title: "就交二十台", passage: "十二年了就交付二十台" },
  ];
  // 缺省（不传第 6 参）= dark：与旧版一致，不带 theme 字段
  const legacy = validateScenePlan(raw, SENTENCES, ACCENT, 1, PALETTE);
  assert.ok(legacy);
  assert.ok(legacy.scenes.every((scene) => scene.spec.theme === undefined));

  const dark = validateScenePlan(raw, SENTENCES, ACCENT, 1, PALETTE, "dark");
  assert.ok(dark);
  assert.ok(dark.scenes.every((scene) => scene.spec.theme === undefined));

  const paper = validateScenePlan(raw, SENTENCES, ACCENT, 1, PALETTE, "paper");
  assert.ok(paper);
  assert.equal(paper.scenes[0]?.spec.theme, "paper");
  assert.equal(paper.scenes[1]?.spec.theme, "paper");
  assert.equal(paper.scenes[2]?.spec.theme, "paper");

  const mixed = validateScenePlan(raw, SENTENCES, ACCENT, 1, PALETTE, "mixed");
  assert.ok(mixed);
  // mixed：陈述卡保持深色，原文摘录用纸感
  assert.equal(mixed.scenes[0]?.spec.theme, undefined);
  assert.equal(mixed.scenes[1]?.spec.theme, "paper");
  assert.equal(mixed.scenes[2]?.spec.theme, "paper");

  // 草稿显式写 dark 时不被全局 paper 覆盖
  const explicit = validateScenePlan([{ ...raw[0], theme: "dark" }, raw[1]], SENTENCES, ACCENT, 1, PALETTE, "paper");
  assert.ok(explicit);
  assert.equal(explicit.scenes[0]?.spec.theme, "dark");
  assert.equal(explicit.scenes[1]?.spec.theme, "paper");
});

/**
 * 回归：旧草稿 / 旧项目里没写死 theme 的场景（validateScenePlan 在 dark 缺省下生成的 spec.theme === undefined），
 * 渲染时 buildParagraphScene 以前只看 spec.theme，切到 paper / mixed 也不生效；现在按当前全局 CARD_THEME 解析。
 */
test("buildParagraphScene：渲染期按当前 CARD_THEME 解析未写死 theme 的引文卡；显式 dark / paper 始终优先于全局", () => {
  const make = (compositionId: "StatementCard" | "UnderlineCard", theme?: string): ParagraphScenePlan => ({
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId,
          paragraph: 1,
          title: "答案在财报里",
          ...(compositionId === "UnderlineCard"
            ? { passage: "答案在财报里但利润没跟上", emphasis: "利润没跟上" }
            : { emphasis: "财报" }),
          ...(theme === undefined ? {} : { theme }),
          label: compositionId === "UnderlineCard" ? "原文" : "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  });
  const sentences = [{ text: "答案在财报里，但利润没跟上。", start: 0, duration: 3 }];
  const paperState = (plan: ParagraphScenePlan, defaultTheme?: string) => {
    const scene = buildParagraphScene(plan, sentences, 3, ACCENT, defaultTheme)[0];
    return { bare: scene?.props.bare, theme: scene?.props.theme };
  };

  // 没写死 theme（旧草稿）：
  for (const compositionId of ["StatementCard", "UnderlineCard"] as const) {
    const legacy = make(compositionId);
    // 缺省 / dark → 全深色，继续 bare 共享深色底（与旧行为一致）
    assert.deepEqual(paperState(legacy), { bare: true, theme: undefined }, `${compositionId} 缺省 dark`);
    assert.deepEqual(paperState(legacy, "dark"), { bare: true, theme: undefined }, `${compositionId} 全局 dark`);
    // 全局 paper → 两类引文卡都自带纸底
    assert.deepEqual(paperState(legacy, "paper"), { bare: false, theme: "paper" }, `${compositionId} 全局 paper`);
  }
  // 全局 mixed：只有原文卡 UnderlineCard 是纸感，陈述卡保持深色
  assert.deepEqual(paperState(make("UnderlineCard"), "mixed"), { bare: false, theme: "paper" }, "mixed → 原文卡纸感");
  assert.deepEqual(paperState(make("StatementCard"), "mixed"), { bare: true, theme: undefined }, "mixed → 陈述卡深色");
  // 大小写 / 空白容错
  assert.deepEqual(paperState(make("StatementCard"), " PAPER "), { bare: false, theme: "paper" });

  // 草稿显式 dark：全局 paper / mixed 都不能覆盖它
  assert.deepEqual(paperState(make("StatementCard", "dark"), "paper"), { bare: true, theme: undefined });
  assert.deepEqual(paperState(make("UnderlineCard", "dark"), "paper"), { bare: true, theme: undefined });
  assert.deepEqual(paperState(make("UnderlineCard", "dark"), "mixed"), { bare: true, theme: undefined });
  // 草稿显式 paper：全局 dark / mixed 都不能把它压成深色
  assert.deepEqual(paperState(make("StatementCard", "paper"), "dark"), { bare: false, theme: "paper" });
  assert.deepEqual(paperState(make("StatementCard", "paper"), "mixed"), { bare: false, theme: "paper" });
  assert.deepEqual(paperState(make("UnderlineCard", "paper"), "dark"), { bare: false, theme: "paper" });
  // 非法 spec.theme 视为没写死 → 跟随全局缺省
  assert.deepEqual(paperState(make("UnderlineCard", "neon"), "paper"), { bare: false, theme: "paper" });

  // 非引文类卡：全局 paper 也不铺纸底、不带 theme（数据卡没有纸感版式）
  const stat: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatCard",
          paragraph: 1,
          title: "营收暴涨",
          stat: { value: "513.8%", caption: "同比涨幅" },
          label: "数据",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  assert.deepEqual(paperState(stat, "paper"), { bare: true, theme: undefined });
  assert.deepEqual(paperState(stat, "mixed"), { bare: true, theme: undefined });
});

test("applySceneEdits 主题清空为「跟随默认」后，渲染期按当前全局 CARD_THEME 生效（旧项目也能改回跟随）", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "答案在财报里",
          emphasis: "财报",
          theme: "dark",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  const sentences = [{ text: "答案在财报里。", start: 0, duration: 2 }];
  // 显式 dark 时即使用户全局选了 paper 也仍是深色
  assert.equal(buildParagraphScene(plan, sentences, 2, ACCENT, "paper")[0]?.props.theme, undefined);
  // 在编辑器选「跟随默认」（空串清掉显式主题）→ 全局 paper 下渲染为纸感
  const follow = applySceneEdits(plan, [{ index: 0, theme: "" }]);
  assert.equal(follow.scenes[0]?.spec.theme, undefined);
  const paperScene = buildParagraphScene(follow, sentences, 2, ACCENT, "paper")[0];
  assert.equal(paperScene?.props.bare, false);
  assert.equal(paperScene?.props.theme, "paper");
  // 同一份跟随默认的草稿在全局 dark / mixed 下：陈述卡仍是深色
  assert.equal(buildParagraphScene(follow, sentences, 2, ACCENT, "dark")[0]?.props.theme, undefined);
  assert.equal(buildParagraphScene(follow, sentences, 2, ACCENT, "mixed")[0]?.props.theme, undefined);
});

test("buildParagraphScene：纸感场自带纸底（bare=false + theme=paper），相邻深色场仍 bare=true 透出段落深色底", () => {
  const plan = validateScenePlan(
    [
      { from: 1, to: 1, template: "StatementCard", title: "答案在财报里", quote: "答案在财报里" },
      {
        from: 2,
        to: 3,
        template: "UnderlineCard",
        title: "钱不是造车挣的",
        passage: "今年前三季度营收249.8万美元，涨了513.8%",
        emphasis: "涨了513.8%",
        quote: "涨了513.8%",
        theme: "paper",
      },
      {
        from: 4,
        to: 4,
        template: "StatementCard",
        title: "就交付二十台",
        quote: "就交付二十台",
        theme: "paper",
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  const scenes = buildParagraphScene(
    plan,
    [
      { text: "答案在财报里。", start: 0, duration: 1.5 },
      { text: "今年前三季度营收249.8万美元，涨了513.8%。", start: 2, duration: 3 },
      { text: "几乎全部来自机器人，汽车业务可以忽略不计。", start: 5, duration: 2.4 },
      { text: "十二年了，就交付二十台。", start: 7.5, duration: 2.4 },
    ],
    10.5,
    ACCENT,
  );
  assert.equal(scenes.length, 3);
  // 深色陈述：继续 bare，交给 ParagraphScene 的深色 StageBackdrop
  assert.equal(scenes[0]?.compositionId, "StatementCard");
  assert.equal(scenes[0]?.props.bare, true);
  assert.equal(scenes[0]?.props.theme, undefined);
  // 纸感原文卡：自带纸底盖住深色底
  assert.equal(scenes[1]?.compositionId, "UnderlineCard");
  assert.equal(scenes[1]?.props.bare, false);
  assert.equal(scenes[1]?.props.theme, "paper");
  assert.equal(scenes[1]?.props.passage, "今年前三季度营收249.8万美元，涨了513.8%");
  // 纸感陈述卡：同样自带纸底
  assert.equal(scenes[2]?.compositionId, "StatementCard");
  assert.equal(scenes[2]?.props.bare, false);
  assert.equal(scenes[2]?.props.theme, "paper");

  // 显式 dark 的引文卡仍走 bare 共享底，不被主题机制影响
  const darkPlan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "答案在财报里",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
          theme: "dark",
        },
      },
    ],
  };
  const darkScenes = buildParagraphScene(darkPlan, [{ text: "答案在财报里。", start: 0, duration: 2 }], 2, ACCENT);
  assert.equal(darkScenes[0]?.props.bare, true);
  assert.equal(darkScenes[0]?.props.theme, undefined);

  // 非引文类卡即便 spec 被手动塞了 theme=paper 也不会自带纸底（数据卡没有纸感版式）
  const statPlan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatCard",
          paragraph: 1,
          title: "营收暴涨",
          stat: { value: "513.8%", caption: "同比涨幅" },
          label: "数据",
          accent: ACCENT,
          durationSec: 0,
          theme: "paper",
        },
      },
    ],
  };
  const statScenes = buildParagraphScene(statPlan, [{ text: "涨了513.8%。", start: 0, duration: 2 }], 2, ACCENT);
  assert.equal(statScenes[0]?.props.bare, true);
  assert.equal(statScenes[0]?.props.theme, undefined);
});

test("applySceneEdits：引文类卡可改主题（paper / dark），空串清掉显式主题，非法值忽略；其它模板忽略", () => {
  const base: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "UnderlineCard",
          paragraph: 1,
          title: "交出去的十年",
          passage: "十二年了，就交付二十台。",
          emphasis: "二十台",
          label: "原文",
          accent: ACCENT,
          durationSec: 0,
        },
      },
      {
        fromSentence: 1,
        toSentence: 1,
        spec: {
          id: "scene-1-1",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "答案在财报里",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
      {
        fromSentence: 2,
        toSentence: 2,
        spec: {
          id: "scene-1-2",
          kind: "info",
          compositionId: "StatCard",
          paragraph: 1,
          title: "营收暴涨",
          stat: { value: "513.8%", caption: "同比涨幅" },
          label: "数据",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  const toPaper = applySceneEdits(base, [
    { index: 0, theme: "paper" },
    { index: 1, theme: " PAPER " },
    { index: 2, theme: "paper" },
  ]);
  assert.equal(toPaper.scenes[0]?.spec.theme, "paper");
  assert.equal(toPaper.scenes[1]?.spec.theme, "paper");
  // 数据卡没有主题：忽略
  assert.equal(toPaper.scenes[2]?.spec.theme, undefined);
  // 原有文案不被误改
  assert.equal(toPaper.scenes[0]?.spec.passage, "十二年了，就交付二十台。");
  assert.equal(toPaper.scenes[0]?.spec.emphasis, "二十台");

  // 非法值原样忽略，不清掉已有主题
  const kept = applySceneEdits(toPaper, [{ index: 0, theme: "light" }]);
  assert.equal(kept.scenes[0]?.spec.theme, "paper");
  const other = applySceneEdits(toPaper, [{ index: 1, theme: "blue" }]);
  assert.equal(other.scenes[1]?.spec.theme, "paper");

  // 显式改回 dark
  const toDark = applySceneEdits(toPaper, [{ index: 0, theme: "dark" }]);
  assert.equal(toDark.scenes[0]?.spec.theme, "dark");

  // 空串 = 清掉显式主题（回到缺省）
  const cleared = applySceneEdits(toPaper, [{ index: 0, theme: "" }]);
  assert.equal(cleared.scenes[0]?.spec.theme, undefined);

  // 不涉及 theme 的编辑保留原有主题
  const edited = applySceneEdits(toPaper, [{ index: 0, title: "只交了二十台" }]);
  assert.equal(edited.scenes[0]?.spec.theme, "paper");
  assert.equal(edited.scenes[0]?.spec.title, "只交了二十台");
});

test("applySceneStructure：拆分 / 合并保留纸感主题，合并取前一场的主题", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 1,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "UnderlineCard",
          paragraph: 1,
          title: "钱不是造车挣的",
          passage: "今年前三季度营收249.8万美元，涨了513.8%。",
          label: "原文",
          accent: ACCENT,
          durationSec: 0,
          theme: "paper",
        },
      },
      {
        fromSentence: 2,
        toSentence: 3,
        spec: {
          id: "scene-1-1",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "答案在财报里",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  const split = applySceneStructure(plan, { action: "split", index: 0, atSentence: 1 });
  assert.equal(split.scenes.length, 3);
  assert.equal(split.scenes[0]?.spec.theme, "paper");
  assert.equal(split.scenes[1]?.spec.theme, "paper");
  const merged = applySceneStructure(plan, { action: "merge", index: 0 });
  assert.equal(merged.scenes.length, 1);
  assert.equal(merged.scenes[0]?.spec.theme, "paper");
});

test("手绘标注：StatementCard 草稿可带 annotation=circle / strike / underline，非法值丢弃；没有 emphasis 不写标注", () => {
  const raw = [
    {
      from: 1,
      to: 1,
      template: "StatementCard",
      title: "答案在财报里",
      emphasis: "财报",
      quote: "答案在财报里",
      annotation: "circle",
    },
    {
      from: 2,
      to: 2,
      template: "StatementCard",
      title: "营收涨了五倍",
      emphasis: "五倍",
      quote: "涨了513.8%",
      annotation: " STRIKE ",
    },
    {
      from: 3,
      to: 3,
      template: "StatementCard",
      title: "几乎全部来自机器人",
      emphasis: "机器人",
      quote: "几乎全部来自机器人",
      annotation: "marker",
    },
    {
      from: 4,
      to: 4,
      template: "StatementCard",
      title: "就交付二十台",
      emphasis: "",
      quote: "就交付二十台",
      annotation: "circle",
    },
  ];
  const plan = validateScenePlan(raw, SENTENCES, ACCENT, 1, PALETTE);
  assert.ok(plan);
  assert.equal(plan.scenes.length, 4);
  assert.equal(plan.scenes[0]?.spec.annotation, "circle");
  assert.equal(plan.scenes[0]?.spec.emphasis, "财报");
  assert.equal(plan.scenes[1]?.spec.annotation, "strike");
  // 非法值忽略（不写进 spec，组件走缺省强调线）
  assert.equal(plan.scenes[2]?.spec.annotation, undefined);
  assert.equal(plan.scenes[2]?.spec.emphasis, "机器人");
  // 没有强调词：标注无处可画，不写
  assert.equal(plan.scenes[3]?.spec.emphasis, undefined);
  assert.equal(plan.scenes[3]?.spec.annotation, undefined);

  // 显式 underline 是合法值（= 缺省强调线），原样保留
  const underline = validateScenePlan(
    [
      {
        from: 1,
        to: 1,
        template: "StatementCard",
        title: "答案在财报里",
        emphasis: "财报",
        quote: "答案在财报里",
        annotation: "underline",
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.equal(underline?.scenes[0]?.spec.annotation, "underline");
});

test("手绘标注：只有 StatementCard 读 annotation，UnderlineCard / 数据卡 / 对比卡写了也忽略", () => {
  const plan = validateScenePlan(
    [
      {
        from: 1,
        to: 2,
        template: "UnderlineCard",
        title: "钱不是造车挣的",
        passage: "今年前三季度营收249.8万美元，涨了513.8%",
        emphasis: "涨了513.8%",
        quote: "涨了513.8%",
        annotation: "circle",
      },
      {
        from: 3,
        to: 3,
        template: "StatCard",
        title: "几乎全部营收",
        stat: { value: "249.8万", caption: "前三季度营收", quote: "营收249.8万美元" },
        annotation: "strike",
      },
      {
        from: 4,
        to: 4,
        template: "CompareCard",
        title: "造车还是机器人",
        left: { name: "造车", stance: "交付二十台", quote: "就交付二十台" },
        right: { name: "机器人", stance: "几乎全部营收", quote: "几乎全部来自机器人" },
        annotation: "circle",
      },
    ],
    SENTENCES,
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  for (const scene of plan.scenes) assert.equal(scene.spec.annotation, undefined, scene.spec.compositionId);
});

test("buildParagraphScene：StatementCard 的 circle / strike 进 props；缺省 / underline 不传（组件走旧强调线）", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "真正的危机不是失业",
          emphasis: "不是失业",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
          annotation: "circle",
        },
      },
      {
        fromSentence: 1,
        toSentence: 1,
        spec: {
          id: "scene-1-1",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "等环境变好再行动",
          emphasis: "等环境变好",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
          annotation: "strike",
        },
      },
      {
        fromSentence: 2,
        toSentence: 2,
        spec: {
          id: "scene-1-2",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "先让自己值钱",
          emphasis: "值钱",
          label: "一句话",
          accent: ACCENT,
          durationSec: 0,
          annotation: "underline",
        },
      },
      {
        fromSentence: 3,
        toSentence: 3,
        spec: {
          id: "scene-1-3",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "答案在财报里",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  const sentences = [
    { text: "真正的危机不是失业。", start: 0, duration: 2.4 },
    { text: "等环境变好再行动。", start: 2.4, duration: 2.4 },
    { text: "先让自己值钱。", start: 4.8, duration: 2.4 },
    { text: "答案在财报里。", start: 7.2, duration: 2.4 },
  ];
  const scenes = buildParagraphScene(plan, sentences, 9.6, ACCENT);
  assert.equal(scenes.length, 4);
  assert.equal(scenes[0]?.props.annotation, "circle");
  assert.equal(scenes[0]?.props.emphasis, "不是失业");
  assert.equal(scenes[1]?.props.annotation, "strike");
  // 缺省 / underline 都不传 annotation：组件默认 underline，旧场景输出不变
  assert.equal(scenes[2]?.props.annotation, undefined);
  assert.equal(scenes[2]?.props.emphasis, "值钱");
  assert.equal(scenes[3]?.props.annotation, undefined);
  // 手绘标注不影响纸感主题的 bare 规则
  assert.equal(scenes[0]?.props.bare, true);
});

test("buildParagraphScene：纸感 + 圈注可叠加（bare=false + theme=paper + annotation=circle）", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 1,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "真正的危机不是失业",
          emphasis: "不是失业",
          subtitle: "是能力停止增值",
          label: "核心判断",
          accent: ACCENT,
          durationSec: 0,
          theme: "paper",
          annotation: "circle",
        },
      },
    ],
  };
  const scenes = buildParagraphScene(
    plan,
    [
      { text: "真正的危机不是失业。", start: 0, duration: 1.2 },
      { text: "是能力停止增值。", start: 1.2, duration: 1.8 },
    ],
    3,
    ACCENT,
  );
  assert.equal(scenes.length, 1);
  assert.equal(scenes[0]?.props.bare, false);
  assert.equal(scenes[0]?.props.theme, "paper");
  assert.equal(scenes[0]?.props.annotation, "circle");
  assert.equal(scenes[0]?.props.emphasis, "不是失业");
});

test("applySceneEdits：StatementCard 可改 annotation（circle / strike / underline），空串清掉显式值，非法值忽略；强调词被清掉时保留用户选的标注", () => {
  const make = (): ParagraphScenePlan => ({
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "StatementCard",
          paragraph: 1,
          title: "真正的危机不是失业",
          emphasis: "不是失业",
          subtitle: "是能力停止增值",
          label: "观点",
          accent: ACCENT,
          durationSec: 0,
        },
      },
      {
        fromSentence: 1,
        toSentence: 1,
        spec: {
          id: "scene-1-1",
          kind: "info",
          compositionId: "StatCard",
          paragraph: 1,
          title: "营收暴涨",
          stat: { value: "513.8%", caption: "同比涨幅" },
          label: "数据",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  });
  const circle = applySceneEdits(make(), [{ index: 0, annotation: "circle" }]);
  assert.equal(circle.scenes[0]?.spec.annotation, "circle");
  assert.equal(circle.scenes[0]?.spec.emphasis, "不是失业");
  assert.equal(circle.scenes[0]?.spec.title, "真正的危机不是失业");
  // 大小写 / 空白容错
  const strike = applySceneEdits(circle, [{ index: 0, annotation: " STRIKE " }]);
  assert.equal(strike.scenes[0]?.spec.annotation, "strike");
  // 非法值原样忽略，不清掉已有标注
  const bogus = applySceneEdits(strike, [{ index: 0, annotation: "marker" }]);
  assert.equal(bogus.scenes[0]?.spec.annotation, "strike");
  // 显式 underline
  const under = applySceneEdits(strike, [{ index: 0, annotation: "underline" }]);
  assert.equal(under.scenes[0]?.spec.annotation, "underline");
  // 空串 = 清掉显式标注（回到缺省 underline）
  const cleared = applySceneEdits(under, [{ index: 0, annotation: "" }]);
  assert.equal(cleared.scenes[0]?.spec.annotation, undefined);
  // 其它模板忽略
  const stat = applySceneEdits(make(), [{ index: 1, annotation: "circle" }]);
  assert.equal(stat.scenes[1]?.spec.annotation, undefined);
  // 改标题让强调词不再命中 → 只清强调词；annotation 是用户选过的样式，保留下来等重新框定强调词
  const renamed = applySceneEdits(circle, [{ index: 0, title: "答案在财报里" }]);
  assert.equal(renamed.scenes[0]?.spec.emphasis, undefined);
  assert.equal(renamed.scenes[0]?.spec.annotation, "circle");
  // 改强调词为非法（不含在标题里）→ 只清强调词，标注保留
  const dropped = applySceneEdits(circle, [{ index: 0, emphasis: "能力增值" }]);
  assert.equal(dropped.scenes[0]?.spec.emphasis, undefined);
  assert.equal(dropped.scenes[0]?.spec.annotation, "circle");
  // 重新输入合法的强调词 → 之前保留的标注立即继续生效
  const restored = applySceneEdits(renamed, [{ index: 0, emphasis: "财报" }]);
  assert.equal(restored.scenes[0]?.spec.emphasis, "财报");
  assert.equal(restored.scenes[0]?.spec.annotation, "circle");
  // 只有显式空串才清掉标注（回到缺省 underline）
  assert.equal(applySceneEdits(renamed, [{ index: 0, annotation: "" }]).scenes[0]?.spec.annotation, undefined);
  // 改强调词为另一个合法词 → 保留标注
  const reweighted = applySceneEdits(circle, [{ index: 0, emphasis: "失业" }]);
  assert.equal(reweighted.scenes[0]?.spec.emphasis, "失业");
  assert.equal(reweighted.scenes[0]?.spec.annotation, "circle");
  // 渲染端在没有 emphasis 时不画标注：保留了 annotation 也不会在无强调词时冒出圈注
  const timedSentences = [{ text: "答案在财报里。", start: 0, duration: 2 }];
  const rendered = buildParagraphScene(renamed, timedSentences, 10, ACCENT);
  assert.equal(rendered[0]?.props.annotation, undefined);
  // 重新框定 emphasis 后渲染恢复圈注
  const circleBack = buildParagraphScene(
    {
      scenes: [
        {
          fromSentence: 0,
          toSentence: 0,
          spec: {
            id: "scene-x",
            kind: "info",
            compositionId: "StatementCard",
            paragraph: 1,
            title: "答案在财报里",
            emphasis: "财报",
            annotation: "circle",
            label: "观点",
            accent: ACCENT,
            durationSec: 0,
          },
        },
      ],
    },
    timedSentences,
    10,
    ACCENT,
  );
  assert.equal(circleBack[0]?.props.annotation, "circle");
  // 只改标注不影响标题 / 眉题 / 主题
  const keep = applySceneEdits(applySceneEdits(make(), [{ index: 0, theme: "paper" }]), [
    { index: 0, annotation: "strike" },
  ]);
  assert.equal(keep.scenes[0]?.spec.theme, "paper");
  assert.equal(keep.scenes[0]?.spec.subtitle, "是能力停止增值");
  assert.equal(keep.scenes[0]?.spec.annotation, "strike");
});

test("WheelCard：items 3~7 项且第一项（答案）必须原样出现在本场景台词里；改写答案 / 不足 3 项 / 重名都校验不过", () => {
  const ok = validateScenePlan(
    [
      {
        from: 1,
        to: 1,
        template: "WheelCard",
        title: "真正的危机是什么",
        items: ["答案在财报里", "失业", "年龄太大"],
        note: "不是失业",
      },
      { from: 2, to: 4, template: "StatementCard", title: "机器人撑起营收", quote: "涨了513.8%" },
    ],
    [{ text: "真正的危机不是失业。答案在财报里。" }, ...SENTENCES.slice(1)],
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(ok);
  const spec = ok.scenes[0]?.spec;
  assert.equal(spec?.compositionId, "WheelCard");
  assert.equal(spec?.title, "真正的危机是什么");
  assert.deepEqual(spec?.wheel?.items, ["答案在财报里", "失业", "年龄太大"]);
  assert.equal(spec?.wheel?.note, "不是失业");
  assert.equal(spec?.label, "一句话");

  const strictScenes = (draft: Record<string, unknown>) =>
    validateScenePlan(
      [
        { ...draft, from: 1, to: 1, template: "WheelCard" } as never,
        ...SENTENCES.slice(1).map((s, i) => ({
          from: i + 2,
          to: i + 2,
          template: "StatementCard",
          title: s.text.slice(0, 6),
          quote: s.text.replace(/[，。]/g, ""),
        })),
      ],
      SENTENCES.map((s, i) => ({ text: i === 0 ? "答案在财报里，不是失业。" : s.text })),
      ACCENT,
      1,
      PALETTE,
    )?.scenes ?? [];
  // 校验不过的 WheelCard 不会留在分镜里（该位被丢弃或换成别的模板）；能通过时第一场就是 WheelCard 且候选原样保留
  const strict = (draft: Record<string, unknown>) => {
    const first = strictScenes(draft).find((scene) => scene.fromSentence === 0);
    return first?.spec.compositionId === "WheelCard" ? first.spec : undefined;
  };
  // 答案被改写（「财报」→「报表」）→ 不在台词里 → 这张卡不成立
  assert.equal(strict({ title: "真正的危机", items: ["答案在报表里", "失业", "行业"] }), undefined);
  // 只有 2 项 → 不成立
  assert.equal(strict({ title: "真正的危机", items: ["答案在财报里", "失业"] }), undefined);
  // 去重后不足 3 项 → 不成立
  assert.equal(strict({ title: "真正的危机", items: ["答案在财报里", "失业", "失业"] }), undefined);
  // 第一项超过 8 字被截短后对不上台词 → 不成立
  assert.equal(strict({ title: "真正的危机", items: ["一二三四五六七八九", "失业", "行业"] }), undefined);
  // 没有 title → 不成立
  assert.equal(strict({ items: ["答案在财报里", "失业", "行业"] }), undefined);
  // 逗号分隔的字符串也可接受
  const fromString = strict({ title: "真正的危机", items: "答案在财报里，失业，年龄太大" });
  assert.ok(fromString);
  assert.equal(fromString.compositionId, "WheelCard");
  assert.deepEqual(fromString.wheel?.items, ["答案在财报里", "失业", "年龄太大"]);
  // 空白也算分隔符（与 remotion/src/wheel-kit.ts 的 parseWheelItems 一致）：半角 / 全角空格、换行、制表符
  for (const spaced of [
    "答案在财报里 失业 年龄太大",
    "答案在财报里\u3000失业\u3000年龄太大",
    "答案在财报里\n失业\t年龄太大",
    "答案在财报里；失业|年龄太大",
  ]) {
    const parsed = strict({ title: "真正的危机", items: spaced });
    assert.ok(parsed, `字符串应能切出 3 项: ${JSON.stringify(spaced)}`);
    assert.deepEqual(parsed.wheel?.items, ["答案在财报里", "失业", "年龄太大"], JSON.stringify(spaced));
  }
  // 数组项里带空格也按同一规则拆开（渲染侧 parseWheelItems 会把数组 join 后再按空白切，服务端提前对齐）
  const spacedArray = strict({ title: "真正的危机", items: ["答案在财报里 失业", "年龄太大"] });
  assert.ok(spacedArray);
  assert.deepEqual(spacedArray.wheel?.items, ["答案在财报里", "失业", "年龄太大"]);
  // 空白切完不足 3 项 → 不成立（不会把「答案在财报里 失业」当成两项以上硬凑）
  assert.equal(strict({ title: "真正的危机", items: "答案在财报里 失业" }), undefined);
  // 超过 7 项截到 7 项
  const seven = strict({
    title: "真正的危机",
    items: ["答案在财报里", "失业", "行业", "年龄", "学历", "运气", "人脉", "第八个", "第九个"],
  });
  assert.equal(seven?.wheel?.items.length, 7);
  // 揭晓句超长截断到 16 字
  const longNote = strict({
    title: "真正的危机",
    items: ["答案在财报里", "失业", "行业"],
    note: "一二三四五六七八九十一二三四五六七八九",
  });
  assert.equal(Array.from(longNote?.wheel?.note ?? "").length, 16);
});

test("buildParagraphScene：WheelCard 带 items / note / title，bare=true，入场走上浮", () => {
  const plan = validateScenePlan(
    [
      {
        from: 1,
        to: 1,
        template: "WheelCard",
        title: "真正的危机是什么",
        items: ["答案在财报里", "失业", "年龄太大"],
        note: "不是失业",
      },
      ...SENTENCES.slice(1).map((s, i) => ({
        from: i + 2,
        to: i + 2,
        template: "StatementCard" as const,
        title: s.text.slice(0, 6),
        quote: s.text.replace(/[，。]/g, ""),
      })),
    ],
    [{ text: "答案在财报里，不是失业。" }, ...SENTENCES.slice(1)],
    ACCENT,
    1,
    PALETTE,
  );
  assert.ok(plan);
  const scenes = buildParagraphScene(
    plan,
    [
      { text: "答案在财报里，不是失业。", start: 0, duration: 2.4 },
      { text: "今年前三季度营收249.8万美元，涨了513.8%。", start: 2.4, duration: 3 },
      { text: "几乎全部来自机器人，汽车业务可以忽略不计。", start: 5.4, duration: 2.4 },
      { text: "十二年了，就交付二十台。", start: 7.8, duration: 2.4 },
    ],
    10.2,
    ACCENT,
  );
  assert.equal(scenes[0]?.compositionId, "WheelCard");
  assert.equal(scenes[0]?.props.bare, true);
  assert.deepEqual(scenes[0]?.props.items, ["答案在财报里", "失业", "年龄太大"]);
  assert.equal(scenes[0]?.props.note, "不是失业");
  assert.equal(scenes[0]?.props.title, "真正的危机是什么");
  assert.equal(scenes[0]?.props.label, "一句话");
  assert.notEqual(scenes[0]?.enter, undefined);
});

test("applySceneEdits：WheelCard 可改候选词与揭晓句（重复 / 过短的候选被清掉，不足 3 项则保留原候选）", () => {
  const plan: ParagraphScenePlan = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info",
          compositionId: "WheelCard",
          paragraph: 1,
          title: "真正的危机是什么",
          wheel: { items: ["答案在财报里", "失业", "年龄太大"], note: "不是失业" },
          label: "一句话",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  // 改候选词：去重、去空后仍 ≥ 3 项 → 采纳
  const edited = applySceneEdits(plan, [
    { index: 0, items: ["答案在财报里", "失业", "失业", "", "学历不够", "运气不好"] },
  ]);
  assert.deepEqual(edited.scenes[0]?.spec.wheel?.items, ["答案在财报里", "失业", "学历不够", "运气不好"]);
  assert.equal(edited.scenes[0]?.spec.wheel?.note, "不是失业", "只改候选不动揭晓句");
  // 新候选不足 3 项 → 保留原候选（不把槽轮改坏）
  const tooFew = applySceneEdits(plan, [{ index: 0, items: ["答案在财报里", "失业"] }]);
  assert.deepEqual(tooFew.scenes[0]?.spec.wheel?.items, ["答案在财报里", "失业", "年龄太大"]);
  // 改揭晓句 / 空串清掉
  const noted = applySceneEdits(plan, [{ index: 0, note: "是能力停止增值" }]);
  assert.equal(noted.scenes[0]?.spec.wheel?.note, "是能力停止增值");
  assert.deepEqual(noted.scenes[0]?.spec.wheel?.items, ["答案在财报里", "失业", "年龄太大"]);
  const cleared = applySceneEdits(noted, [{ index: 0, note: "" }]);
  assert.equal(cleared.scenes[0]?.spec.wheel?.note, undefined);
  // 改标题不影响候选与揭晓句
  const renamed = applySceneEdits(plan, [{ index: 0, title: "换个问法" }]);
  assert.equal(renamed.scenes[0]?.spec.title, "换个问法");
  assert.deepEqual(renamed.scenes[0]?.spec.wheel?.items, ["答案在财报里", "失业", "年龄太大"]);
  // 原对象不被改动（深拷贝）
  assert.deepEqual(plan.scenes[0]?.spec.wheel?.items, ["答案在财报里", "失业", "年龄太大"]);
  // 字符串形式也可编辑：空白 / 全角空格 / 换行 / 逗号 / 顿号 / 分号 / 竖线都按同一规则切分
  for (const spaced of [
    "答案在财报里 失业 学历不够",
    "答案在财报里\u3000失业\u3000学历不够",
    "答案在财报里\n失业\t学历不够",
    "答案在财报里，失业、学历不够",
  ]) {
    const fromString = applySceneEdits(plan, [{ index: 0, items: spaced }]);
    assert.deepEqual(
      fromString.scenes[0]?.spec.wheel?.items,
      ["答案在财报里", "失业", "学历不够"],
      JSON.stringify(spaced),
    );
    assert.equal(fromString.scenes[0]?.spec.wheel?.note, "不是失业", "改候选不动揭晓句");
  }
  // 数组项内带空白同样拆开、去重、截到 8 字；不足 3 项保留原候选
  const arrayWithSpace = applySceneEdits(plan, [{ index: 0, items: ["答案在财报里 失业", "失业", "学历不够"] }]);
  assert.deepEqual(arrayWithSpace.scenes[0]?.spec.wheel?.items, ["答案在财报里", "失业", "学历不够"]);
  const stringTooFew = applySceneEdits(plan, [{ index: 0, items: "答案在财报里 失业" }]);
  assert.deepEqual(stringTooFew.scenes[0]?.spec.wheel?.items, ["答案在财报里", "失业", "年龄太大"]);
});

test("applySceneEdits：StatCard 可切换图表类型（line / pie / 空串回到柱状），缺数据点时忽略切换", () => {
  const base = {
    scenes: [
      {
        fromSentence: 0,
        toSentence: 0,
        spec: {
          id: "scene-1-0",
          kind: "info" as const,
          compositionId: "StatCard" as const,
          paragraph: 1,
          title: "机器人撑起营收",
          stat: {
            value: "249.8万美元",
            caption: "前三季度营收",
            bars: [
              { label: "机器人", value: 249, hint: "万" },
              { label: "汽车", value: 1, hint: "万" },
            ],
          },
          label: "数据",
          accent: ACCENT,
          durationSec: 0,
        },
      },
    ],
  };
  const line = applySceneEdits(base, [{ index: 0, stat: { chart: "line" } }]);
  assert.equal(line.scenes[0]?.spec.stat?.chart?.kind, "line");
  assert.equal(line.scenes[0]?.spec.stat?.value, "249.8万美元", "只改图表不动大数字");
  // line → pie：保留（无显式 points 时复用 bars）
  const pie = applySceneEdits(line, [{ index: 0, stat: { chart: "pie" } }]);
  assert.equal(pie.scenes[0]?.spec.stat?.chart?.kind, "pie");
  assert.equal(pie.scenes[0]?.spec.stat?.chart?.points, undefined);
  // 非法值忽略（保持 pie）
  const bogus = applySceneEdits(pie, [{ index: 0, stat: { chart: "donut" } }]);
  assert.equal(bogus.scenes[0]?.spec.stat?.chart?.kind, "pie");
  // 空串 = 回到柱状
  const back = applySceneEdits(pie, [{ index: 0, stat: { chart: "" } }]);
  assert.equal(back.scenes[0]?.spec.stat?.chart, undefined);
  assert.equal(back.scenes[0]?.spec.stat?.bars?.length, 2, "柱子一直在，切回柱状即可显示");
  // 没有足够数据点（只有 1 根有效柱）→ 切换被忽略
  const thin = JSON.parse(JSON.stringify(base)) as typeof base;
  thin.scenes[0]!.spec.stat!.bars = [
    { label: "机器人", value: 249, hint: "万" },
    { label: "汽车", value: 0, hint: "万" },
  ];
  const ignored = applySceneEdits(thin, [{ index: 0, stat: { chart: "line" } }]);
  assert.equal(ignored.scenes[0]?.spec.stat?.chart, undefined);
  // 同一根有效柱：折线仍不成立（单点没有趋势），但饼图允许单点（= 占 100% 的整圆，渲染侧支持）
  const singlePie = applySceneEdits(thin, [{ index: 0, stat: { chart: "pie" } }]);
  assert.equal(singlePie.scenes[0]?.spec.stat?.chart?.kind, "pie");
  // 显式 points 只有 1 个正数点时同理：pie 保留显式 points，line 被清掉
  const explicitSingle = JSON.parse(JSON.stringify(base)) as typeof base;
  explicitSingle.scenes[0]!.spec.stat!.bars = undefined as never;
  (explicitSingle.scenes[0]!.spec.stat as { chart?: unknown }).chart = {
    kind: "line",
    points: [{ label: "唯一", value: 100, hint: "%" }],
  };
  const lineSingle = applySceneEdits(explicitSingle, [{ index: 0, stat: { chart: "line" } }]);
  assert.equal(lineSingle.scenes[0]?.spec.stat?.chart, undefined);
  const pieSingle = applySceneEdits(explicitSingle, [{ index: 0, stat: { chart: "pie" } }]);
  assert.equal(pieSingle.scenes[0]?.spec.stat?.chart?.kind, "pie");
  assert.deepEqual(pieSingle.scenes[0]?.spec.stat?.chart?.points, [{ label: "唯一", value: 100, hint: "%" }]);
  // 一个正数点都没有：pie 也不成立
  const noPositive = JSON.parse(JSON.stringify(base)) as typeof base;
  noPositive.scenes[0]!.spec.stat!.bars = [{ label: "机器人", value: 0, hint: "万" }];
  assert.equal(
    applySceneEdits(noPositive, [{ index: 0, stat: { chart: "pie" } }]).scenes[0]?.spec.stat?.chart,
    undefined,
  );
});
