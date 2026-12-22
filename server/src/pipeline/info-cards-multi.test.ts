import assert from "node:assert/strict";
import test from "node:test";
import type { CardSpec, MaterialManifest } from "../types.js";
import { normalizeMaterialCards } from "../task/store.js";
import {
  CARD_MIN_WINDOW_SEC,
  CARD_WINDOW_GAP_SEC,
  MAX_INFO_CARDS,
  cardStartSec,
  planInfoCardWindows,
  validateInfoCardsDraft,
  type BeatSentence,
} from "./cards.js";

/**
 * 一段实拍上按台词换多张信息卡：纯函数部分。
 * 句子与时间取真实工作区 20261221-145314 的第一段（4 句，13.296 秒）。
 */
const LINES = [
  "贾跃亭造车12年，烧了40个亿，突然说不造了。",
  "突然？FF 91定价30.9万美元，到现在才交付20台左右。",
  "20台？12年？",
  "对，平均一年不到两台。",
];
const sentences: BeatSentence[] = [];
{
  let t = 0;
  for (const [text, duration] of [
    [LINES[0]!, 3.672],
    [LINES[1]!, 5.856],
    [LINES[2]!, 1.704],
    [LINES[3]!, 2.064],
  ] as [string, number][]) {
    sentences.push({ text, start: t, duration });
    t += duration;
  }
}
const DURATION = 13.296;
const ACCENT = "#ff5a3c";
const round2 = (value: number) => Math.round(value * 100) / 100;

/** 数据卡：大数字与要点都出自第 1–2 句 */
const stat12 = (from = 1, to = 2) => ({
  from,
  to,
  template: "StatCard",
  title: "造车十二年",
  stat: { value: "20台", caption: "FF 91 交付量", note: "定价三十多万美元", quote: "到现在才交付20台左右" },
  beats: [
    { text: "烧了四十个亿", quote: "烧了40个亿" },
    { text: "才交付二十台", quote: "到现在才交付20台" },
  ],
});

/** 清单卡：两条要点出自第 1–2 句 */
const list12 = (from = 1, to = 2, title = "两个扎心的数字") => ({
  from,
  to,
  template: "ListCard",
  title,
  beats: [
    { text: "烧了四十个亿", quote: "烧了40个亿" },
    { text: "才交付二十台", quote: "到现在才交付20台" },
  ],
});

/** 清单卡：两条要点只出自第 3–4 句（第 3 句太短，两条都摘第 4 句） */
const list34 = (from = 3, to = 4, title = "平均一年不到两台") => ({
  from,
  to,
  template: "ListCard",
  title,
  beats: [
    { text: "对，确实如此", quote: "对平均一年" },
    { text: "一年不到两台", quote: "平均一年不到两台" },
  ],
});

const validate = (raw: unknown, options: Parameters<typeof validateInfoCardsDraft>[6] = {}) =>
  validateInfoCardsDraft(
    raw,
    LINES.map((text) => ({ text })),
    ACCENT,
    DURATION,
    1,
    [],
    options,
  );

test("合法区间：两张卡各自转换，from/to 折成 0 起的 fromSentence/toSentence", () => {
  const { cards, dropped } = validate([stat12(), list34()]);
  assert.deepEqual(dropped, []);
  assert.deepEqual(
    cards.map((c) => [c.compositionId, c.fromSentence, c.toSentence]),
    [
      ["StatCard", 0, 1],
      ["ListCard", 2, 3],
    ],
  );
  // 内容来自各自区间的草稿：大数字卡带 stat，清单卡带两条要点
  assert.equal(cards[0]!.stat?.value, "20台");
  assert.equal(cards[1]!.beats?.length, 2);
});

test("至少连续两句才成卡：单句区间丢弃；四句的段落里 1–2 与 3–4 紧邻都保留", () => {
  assert.equal(validate([list12(1, 1)]).cards.length, 0);
  assert.equal(validate([{ ...list12(), from: 3, to: 3 }]).cards.length, 0);
  assert.equal(validate([list12(1, 2)]).cards.length, 1);
  assert.equal(validate([list12(1, 2), [{ ...list12(3, 4) }][0]]).cards.length, 1);
  // 3–4 用只出自这两句的草稿才成立
  assert.equal(validate([list12(1, 2), list34()]).cards.length, 2);
});

test("整段只有一句时退让：仍可配一张卡（不能因为「至少两句」把单句段落全禁掉）", () => {
  const only = { text: "对，平均一年不到两台。" };
  const draft = {
    from: 1,
    to: 1,
    template: "ListCard",
    title: "平均一年不到两台",
    beats: [
      { text: "对，确实如此", quote: "对平均一年" },
      { text: "一年不到两台", quote: "平均一年不到两台" },
    ],
  };
  const { cards } = validateInfoCardsDraft([draft], [only], ACCENT, 4, 1, []);
  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.fromSentence, 0);
  assert.equal(cards[0]!.toSentence, 0);
  // 两句的段落里单句区间仍不成立
  const two = [only, only];
  assert.equal(validateInfoCardsDraft([draft], two, ACCENT, 8, 1, []).cards.length, 0);
  assert.equal(validateInfoCardsDraft([{ ...draft, to: 2 }], two, ACCENT, 8, 1, []).cards.length, 1);
});

test("空档成立：6 句的段落里 1–2 与 5–6 各成一张，中间两句只放实拍", () => {
  const six = [
    "第一句铺垫。",
    "第二句给了一个数字：三成。",
    "第三句只是过渡。",
    "第四句继续铺垫。",
    "第五句讲了原因。",
    "第六句说清了后果。",
  ];
  const raw = [
    {
      from: 1,
      to: 2,
      template: "StatCard",
      title: "占比",
      stat: { value: "三成", caption: "市场份额", note: "比去年高", quote: "第二句给了一个数字：三成" },
    },
    {
      from: 5,
      to: 6,
      template: "ListCard",
      title: "原因与后果",
      beats: [
        { text: "讲的什么原因", quote: "第五句讲了原因" },
        { text: "说清了后果", quote: "第六句说清了后果" },
      ],
    },
  ];
  const { cards } = validateInfoCardsDraft(
    raw,
    six.map((text) => ({ text })),
    ACCENT,
    20,
    2,
    [],
  );
  assert.deepEqual(
    cards.map((c) => [c.fromSentence, c.toSentence]),
    [
      [0, 1],
      [4, 5],
    ],
  );
});

test("最多三张：给四张只收前三张", () => {
  const six = ["甲一甲一", "甲二甲二", "乙一乙一", "乙二乙二", "丙一丙一", "丙二丙二"];
  const raw = [1, 3, 5].map((from) => ({
    from,
    to: from + 1,
    template: "ListCard",
    title: `主题${from}`,
    beats: [
      { text: `第一点${from}`, quote: from === 1 ? "甲一甲一" : from === 3 ? "乙一乙一" : "丙一丙一" },
      { text: `第二点${from}`, quote: from === 1 ? "甲二甲二" : from === 3 ? "乙二乙二" : "丙二丙二" },
    ],
  }));
  // 第四张是 1–2 的重复区间（重叠），换成 13 句段落里合法的第四张更有说服力：见下
  assert.equal(
    validateInfoCardsDraft(
      [...raw, ...raw],
      six.map((text) => ({ text })),
      ACCENT,
      20,
      1,
      [],
    ).cards.length,
    MAX_INFO_CARDS,
  );
  // 8 句、四张互不重叠：只收前三张
  const eight = ["一甲一甲", "一乙一乙", "二甲二甲", "二乙二乙", "三甲三甲", "三乙三乙", "四甲四甲", "四乙四乙"];
  const four = [1, 3, 5, 7].map((from, i) => ({
    from,
    to: from + 1,
    template: "ListCard",
    title: `主题${i + 1}`,
    beats: [
      { text: `第一点${i + 1}`, quote: eight[from - 1] },
      { text: `第二点${i + 1}`, quote: eight[from] },
    ],
  }));
  const got = validateInfoCardsDraft(
    four,
    eight.map((text) => ({ text })),
    ACCENT,
    30,
    1,
    [],
  );
  assert.deepEqual(
    got.cards.map((c) => [c.fromSentence, c.toSentence]),
    [
      [0, 1],
      [2, 3],
      [4, 5],
    ],
  );
});

test("区间不合法一律丢弃：越界、小数、倒序、缺字段、非数字", () => {
  const bad = [
    { ...list12(), from: 0 },
    { ...list12(), from: 3, to: 5 }, // to > 句数
    { ...list12(), from: 1.5, to: 3 },
    { ...list12(), from: 3, to: 2 },
    { ...list12(), from: "1", to: "2" },
    { template: "ListCard", title: "没区间", beats: list12().beats }, // 旧格式顶层卡
    null,
    "x",
  ];
  assert.equal(validate(bad).cards.length, 0);
});

test("区间重叠：后一张丢弃，前一张保留；挨着但不重叠都保留", () => {
  // 1–3 与 2–4 重叠：第一张占住 1–3，第二张的 2–4 与之相交被丢
  const { cards } = validate([list12(1, 3), stat12(2, 4)]);
  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.compositionId, "ListCard");
  assert.deepEqual([cards[0]!.fromSentence, cards[0]!.toSentence], [0, 2]);
  // 1–2 与 3–4 不重叠
  assert.equal(validate([list12(1, 2), list34()]).cards.length, 2);
});

test("字段不全或模板不合法：不占区间，后面的卡照常成立", () => {
  const { cards, dropped } = validate([
    { ...list12(), template: "BogusCard" },
    { ...stat12(), stat: undefined }, // 数据卡没有大数字
    list12(),
  ]);
  assert.equal(cards.length, 1);
  assert.deepEqual(dropped, ["StatCard"]);
  assert.equal(cards[0]!.compositionId, "ListCard");
});

test("出处只认本卡覆盖的句子：引了别的句子的台词，卡就不成立", () => {
  // 要点二出自第 4 句，放在 1–2 上摘不到 → 只剩一条要点 → 整张丢弃
  const cross = {
    from: 1,
    to: 2,
    template: "ListCard",
    title: "两个扎心的数字",
    beats: [
      { text: "烧了四十个亿", quote: "烧了40个亿" },
      { text: "一年不到两台", quote: "平均一年不到两台" },
    ],
  };
  const { cards, dropped } = validate([cross]);
  assert.equal(cards.length, 0);
  assert.deepEqual(dropped, ["ListCard"]);
  // 同一张卡覆盖到第 4 句就成立
  assert.equal(validate([{ ...cross, to: 4 }]).cards.length, 1);
  // StatCard 的 stat.quote 落在区间外同样不成立：把 quote 指到第 4 句而区间仍是 1–2
  const statOutside = { ...stat12(), stat: { ...stat12().stat, quote: "平均一年不到两台" } };
  assert.equal(validate([statOutside]).cards.length, 0);
  // 覆盖到第 4 句就成立
  assert.equal(validate([{ ...statOutside, to: 4 }]).cards.length, 1);
});

test("固定模板：忽略草稿自带的 template，并且最多只出一张", () => {
  const a = list12(1, 2, "主题甲");
  const b = list34(3, 4, "主题乙");
  // 草稿里写的是 ListCard，固定成 StatCard 后字段不匹配 → 丢弃
  assert.equal(validate([a, b], { fixedTemplate: "StatCard" }).cards.length, 0);
  // 固定成 ListCard：两张都合法，但固定模板只允许一张
  const { cards } = validate([a, b], { fixedTemplate: "ListCard" });
  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.fromSentence, 0);
  // 不固定时两张都在
  assert.equal(validate([a, b]).cards.length, 2);
});

test("已被占用的句子不能覆盖：再加一张只能落在空档里", () => {
  // 已有卡占了第 1–2 句（下标 0、1）
  const options = { forbidden: [0, 1], maxCards: 1 };
  assert.equal(validate([list12()], options).cards.length, 0);
  const ok = validate([list34()], options);
  assert.equal(ok.cards.length, 1);
  assert.equal(ok.cards[0]!.fromSentence, 2);
  // 跨过被占句的区间也不行：2–3 包含下标 1
  const cross = {
    from: 2,
    to: 3,
    template: "ListCard",
    title: "跨过被占句",
    beats: [
      { text: "才交付二十台", quote: "到现在才交付20台" },
      { text: "多少台多少年", quote: "20台12年" },
    ],
  };
  assert.equal(validate([cross], { forbidden: [0, 1] }).cards.length, 0);
  // 去掉禁用后同一张卡成立（证明失败只因为被占句）
  assert.equal(validate([cross]).cards.length, 1);
  // maxCards: 1 —— 即使空档（这里是 1–2）里给了一张、available 里还有更靠后的合法卡，也只取第一张成立的
  const capped = validate([list12(), list34()], { maxCards: 1 });
  assert.equal(capped.cards.length, 1);
  assert.equal(capped.cards[0]!.fromSentence, 0);
  // 被占句的卡在检查上限前就被跳过，不占名额：第一张违规、第二张合法仍能出
  const skipped = validate([list34(), list12()], { forbidden: [2, 3], maxCards: 1 });
  assert.equal(skipped.cards.length, 1);
  assert.equal(skipped.cards[0]!.fromSentence, 0);
});

test("id 唯一且合法：同段同模板不同区间不撞；与已有 id 撞时加序号", () => {
  const first = validate([list12(), list34()]);
  assert.equal(first.cards.length, 2);
  const ids = first.cards.map((c) => c.id);
  assert.notEqual(ids[0], ids[1]);
  for (const id of ids) assert.match(id, /^[a-z0-9-]+$/i);
  // 换卡：新卡沿用旧卡的句区间，生成结果要避开旧卡还在用的 id
  const again = validate([list12()], { existingIds: [ids[0]!] });
  assert.equal(again.cards.length, 1);
  assert.notEqual(again.cards[0]!.id, ids[0]);
  assert.match(again.cards[0]!.id, /-2$/);
});

test("换卡保留旧 id：keepId 只给第一张成立的卡，后面的卡照常另起 id", () => {
  // 换一张卡：生成的卡沿用旧 id（即使从旧区间推出的默认 id 和它不同）
  const oldId = "info-1-1-2-ListCard-2";
  const { cards } = validate([list12()], { existingIds: [oldId], keepId: oldId });
  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.id, oldId);
  // 换后旧卡的句区间没变：新卡仍按旧区间校验出处
  assert.equal(cards[0]!.fromSentence, 0);
  assert.equal(cards[0]!.toSentence, 1);
  // 同一批里第一张成立后才轮到第二张：keepId 已被占用，第二张不能再拿它
  const two = validate([list12(), list34()], { existingIds: [oldId], keepId: oldId, maxCards: 3 });
  assert.equal(two.cards.length, 2);
  assert.equal(two.cards[0]!.id, oldId);
  assert.notEqual(two.cards[1]!.id, oldId);
  assert.match(two.cards[1]!.id, /^info-1-3-4-ListCard$/);
  // 第一张没成立（字段不全被丢）时 keepId 留给下一张成立的卡
  const skipped = validate([{ ...list12(), beats: [] }, list12(3, 4, "区间不对")], { keepId: oldId });
  assert.equal(skipped.cards.length, 0);
  const later = validate([{ ...list12(), beats: [] }, list12(1, 2)], { keepId: oldId });
  assert.equal(later.cards.length, 1);
  assert.equal(later.cards[0]!.id, oldId);
});

test("草稿是空数组 / 非数组 / 没有句子：不给卡", () => {
  assert.equal(validate([]).cards.length, 0);
  assert.equal(validate(null).cards.length, 0);
  assert.equal(validate({ cards: [] }).cards.length, 0);
  assert.equal(validateInfoCardsDraft([list12()], [], ACCENT, 10, 1, []).cards.length, 0);
});

// ───────────────────────── 出场窗口 ─────────────────────────

const cardOf = (patch: Partial<CardSpec>): CardSpec => ({
  id: "info-1-1-2-StatCard",
  kind: "info",
  compositionId: "StatCard",
  title: "造车十二年",
  label: "",
  accent: ACCENT,
  durationSec: DURATION,
  ...patch,
});

test("单张且没有句区间：完全沿用旧算法（段首上屏、留到段尾）", () => {
  const windows = planInfoCardWindows([cardOf({})], sentences, DURATION);
  assert.deepEqual(windows, [{ startSec: 0, limitSec: round2(DURATION) }]);
  // 旧 StatCard 等到旁白念到大数字才上屏，上限仍是段尾
  const stat = cardOf({ stat: { value: "20台" }, statQuote: "到现在才交付20台左右" });
  const expected = cardStartSec(stat, sentences, DURATION);
  assert.ok(expected > 3.672, "大数字在第 2 句中间，应晚于第 2 句起点");
  const [w] = planInfoCardWindows([stat], sentences, DURATION);
  assert.equal(w?.startSec, round2(expected));
  assert.equal(w?.limitSec, round2(DURATION));
});

test("两张卡：第一张在第二张上屏前留出间隔就收完，第二张留到段尾", () => {
  const first = cardOf({ fromSentence: 0, toSentence: 1, stat: { value: "20台" }, statQuote: "到现在才交付20台左右" });
  const second = cardOf({
    id: "info-1-3-4-ListCard",
    compositionId: "ListCard",
    title: "平均一年不到两台",
    fromSentence: 2,
    toSentence: 3,
    stat: undefined,
    statQuote: undefined,
  });
  const windows = planInfoCardWindows([first, second], sentences, DURATION);
  assert.equal(windows.length, 2);
  // 第一张等旁白念到大数字；第二张从第 3 句（9.528 秒）起
  const firstStart = round2(cardStartSec(first, sentences, DURATION));
  assert.equal(windows[0]!.startSec, firstStart);
  assert.equal(windows[1]!.startSec, 9.53);
  // 非末卡上限 = 下一张上屏前 GAP
  assert.equal(windows[0]!.limitSec, round2(9.53 - CARD_WINDOW_GAP_SEC));
  // 末卡到段尾
  assert.equal(windows[1]!.limitSec, round2(DURATION));
  // 第一张窗口至少够板子入场 + 两段退场
  assert.ok(windows[0]!.limitSec - windows[0]!.startSec >= CARD_MIN_WINDOW_SEC - 0.011);
  // 同一帧不会两张都在屏上
  assert.ok(windows[0]!.limitSec < windows[1]!.startSec);
});

test("句区间首句起点决定想起时刻：后一张想上屏太早会被前一张顶开", () => {
  const first = cardOf({ fromSentence: 0, toSentence: 1, stat: undefined });
  const second = cardOf({ id: "info-2", compositionId: "ListCard", fromSentence: 2, toSentence: 3 });
  const spaced = planInfoCardWindows([first, second], sentences, DURATION);
  assert.equal(spaced[0]!.startSec, 0);
  assert.equal(spaced[1]!.startSec, 9.53);

  // 人造一个很紧的段：第二张的区间首句在 1.2 秒，距第一张上屏不够 CHAIN 间距
  const tight: BeatSentence[] = [
    { text: LINES[0]!, start: 0, duration: 0.6 },
    { text: LINES[1]!, start: 0.6, duration: 0.6 },
    { text: LINES[2]!, start: 1.2, duration: 0.6 },
    { text: LINES[3]!, start: 1.8, duration: 1.0 },
  ];
  const windows = planInfoCardWindows([first, second], tight, 2.8);
  assert.equal(windows.length, 2);
  const spacing = CARD_MIN_WINDOW_SEC + CARD_WINDOW_GAP_SEC;
  assert.ok(windows[1]!.startSec >= spacing - 1e-9, "第二张不早于第一张上屏后 1.2 + 0.25 秒");
  assert.ok(windows[1]!.startSec - windows[1]!.startSec === 0);
  assert.ok(windows[0]!.limitSec - windows[0]!.startSec >= CARD_MIN_WINDOW_SEC - 0.021, "第一张仍有最短窗口");
});

test("段尾放不下：三张卡整体前挪，末张在段尾前 CARD_MIN_WINDOW_SEC 上屏", () => {
  const cards = [0, 1, 2].map((i) =>
    cardOf({
      id: `info-${i}`,
      fromSentence: i,
      toSentence: i + 1,
      compositionId: "ListCard",
      stat: undefined,
    }),
  );
  // 三张的句区间首句分别 0、3.672、9.528；段长只给 6 秒 → 后面的必须前挪
  const windows = planInfoCardWindows(cards, sentences, 6);
  assert.equal(windows.length, 3);
  const spacing = CARD_MIN_WINDOW_SEC + CARD_WINDOW_GAP_SEC;
  assert.equal(windows[0]!.startSec, 0);
  for (let i = 1; i < 3; i++) {
    assert.ok(
      windows[i]!.startSec >= round2(windows[i - 1]!.startSec + spacing) - 0.011,
      `第 ${i + 1} 张不能挤到前一张`,
    );
  }
  const last = windows[2]!;
  assert.equal(last.startSec, round2(6 - CARD_MIN_WINDOW_SEC));
  assert.equal(last.limitSec, 6);
  for (let i = 0; i < 2; i++) {
    assert.equal(windows[i]!.limitSec, round2(windows[i + 1]!.startSec - CARD_WINDOW_GAP_SEC));
    assert.ok(windows[i]!.limitSec - windows[i]!.startSec >= CARD_MIN_WINDOW_SEC - 0.011);
  }
});

test("极短段放不下多张：均分，张与张之间仍有间隔，末张到段尾", () => {
  const cards = [0, 1, 2].map((i) =>
    cardOf({ id: `info-${i}`, fromSentence: i, toSentence: i + 1, compositionId: "ListCard" }),
  );
  const windows = planInfoCardWindows(cards, sentences, 2.4);
  assert.equal(windows.length, 3);
  assert.equal(windows[0]!.startSec, 0);
  assert.equal(windows[2]!.limitSec, 2.4);
  for (let i = 1; i < 3; i++) {
    assert.ok(
      windows[i]!.startSec - windows[i - 1]!.limitSec >= CARD_WINDOW_GAP_SEC - 0.02,
      "均分也不能重叠，要留 GAP",
    );
  }
});

test("出场窗口边界：空列表 / 非正时长返回空数组；越界的 fromSentence 不当崩", () => {
  assert.deepEqual(planInfoCardWindows([], sentences, DURATION), []);
  assert.deepEqual(planInfoCardWindows([cardOf({ fromSentence: 0, toSentence: 1 })], sentences, 0), []);
  assert.equal(planInfoCardWindows([cardOf({ fromSentence: 0, toSentence: 1 })], [], DURATION).length, 1);
  const long = planInfoCardWindows([cardOf({ fromSentence: 99, toSentence: 100 })], sentences, DURATION);
  assert.equal(long.length, 1);
  assert.ok(long[0]!.startSec >= 0 && long[0]!.startSec <= DURATION);
});

test("单张但带句区间（手动选定模板）：不再走旧算法，区间首句之前不抢跑", () => {
  // 单张 ListCard 没有内容时机，旧算法会从段首上屏；带区间后应等区间首句（第 3 句 9.528 秒）
  const card = cardOf({
    compositionId: "ListCard",
    stat: undefined,
    statQuote: undefined,
    fromSentence: 2,
    toSentence: 3,
  });
  const [w] = planInfoCardWindows([card], sentences, DURATION);
  assert.equal(w?.startSec, 9.53);
  assert.equal(w?.limitSec, round2(DURATION));
});

// ───────────────────────── 旧数据归一 ─────────────────────────

test("旧清单：每段一张 infoCard 折成单元素 infoCards，旧字段去掉", () => {
  const old = {
    source: "pexels",
    items: [
      { id: 1, paragraph: 1, searchTerms: [], infoCard: cardOf({}) },
      { id: 2, paragraph: 2, searchTerms: [] },
      {
        id: 3,
        paragraph: 3,
        searchTerms: [],
        infoCard: cardOf({}),
        infoCards: [cardOf({ id: "a" }), cardOf({ id: "b" })],
      },
    ],
  } as unknown as MaterialManifest;
  const next = normalizeMaterialCards(old);
  assert.notEqual(next, old);
  const [one, two, three] = next.items as unknown as {
    paragraph: number;
    infoCard?: unknown;
    infoCards?: CardSpec[];
  }[];
  assert.equal(one!.infoCards?.length, 1);
  assert.equal(one!.infoCards![0]!.compositionId, "StatCard");
  assert.equal("infoCard" in one!, false);
  // 没有旧字段的段原样保留
  assert.equal(two!.infoCards, undefined);
  // 已经是新格式（非空数组）的段以新字段为准，不被旧字段覆盖
  assert.deepEqual(
    three!.infoCards?.map((c) => c.id),
    ["a", "b"],
  );
  assert.equal("infoCard" in three!, false);
  // 入参不被改动
  assert.ok((old.items[0] as unknown as { infoCard?: unknown }).infoCard);
});

test("旧清单边界：没有 infoCard 字段的清单原样返回同一对象；空 items 不崩", () => {
  const manifest = {
    source: "pexels",
    items: [{ id: 1, paragraph: 1, searchTerms: [] }],
  } as unknown as MaterialManifest;
  assert.equal(normalizeMaterialCards(manifest), manifest);
  const empty = { source: "pexels", items: [] } as unknown as MaterialManifest;
  assert.equal(normalizeMaterialCards(empty), empty);
});
