import assert from "node:assert/strict";
import test from "node:test";
import {
  applySceneEdits,
  applySceneStructure,
  buildParagraphScene,
  pickSceneBackdrop,
  SCENE_BACKDROP_VARIANTS,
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
