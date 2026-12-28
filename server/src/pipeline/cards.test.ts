import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, type AppConfig } from "../config.js";
import type { AudioManifest, CardSpec, Transcript } from "../types.js";
import {
  buildCards,
  cardDefaults,
  cardFingerprint,
  cardPlan,
  cardPrefsSignature,
  chapterParagraphs,
  introDurationFor,
  introSubtitle,
  MIN_CHAPTER_PARAGRAPH_SEC,
  MIN_INTRO_HOLD_SEC,
  normalizeCard,
  softenGrowthClaim,
  MAX_CHAPTER_CARDS,
} from "./cards.js";

const cfg = (patch: Record<string, string>): AppConfig => patch as unknown as AppConfig;

/** 只关心每段时长，章节卡判断用 */
const audioOfDurations = (durations: number[]): AudioManifest => ({
  engine: "edge",
  model: "test",
  totalDuration: durations.reduce((sum, d) => sum + d, 0),
  paragraphs: durations.map((duration, index) => ({ index: index + 1, duration, dialogues: [] })),
});

/** 只关心段数，标题取段号，便于断言 */
const transcriptOf = (count: number): Transcript => ({
  title: "测试标题",
  paragraphs: Array.from({ length: count }, (_, index) => ({
    description: `第 ${index + 1} 段描述`,
    dialogues: [{ speaker: "甲", contents: [`第 ${index + 1} 段首句`], contentsTts: [`第 ${index + 1} 段首句`] }],
  })),
});

test("补建只产出请求的类型，时长用传入的绝对秒数", () => {
  const items = buildCards(cfg({}), transcriptOf(4), ["intro"], { intro: 1.5 }, "#ff5a3c", 1080, 1920, 24);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "intro");
  assert.equal(items[0]?.durationSec, 1.5);
  assert.equal(items[0]?.title, "测试标题");
  // 片头标题与视频标题重复时，副标题退回首句短句
  assert.equal(items[0]?.subtitle, "第 1 段首句");
});

test("片头副标题用视频标题补足钩子，标题重复时退回首句", () => {
  const transcript = {
    title: "同一只鸡，两个柜台",
    paragraphs: [
      {
        description: "开场",
        dialogues: [{ speaker: "甲", contents: ["上个月我在大润发，熟食档口排了十几个人。"], contentsTts: [] }],
      },
    ],
  } as unknown as Transcript;

  assert.equal(introSubtitle(transcript, "鸡没动钱变了"), "同一只鸡，两个柜台");
  assert.equal(introSubtitle(transcript, "同一只鸡，两个柜台"), "上个月我在大润发");
});

test("标题里的翻倍表述和原文数据不一致时降级", () => {
  // 62.4% 不是翻倍，卡面不能写翻倍/翻番
  assert.equal(softenGrowthClaim("出口翻倍打脸", "同比增长62.4%"), "出口大增打脸");
  assert.equal(softenGrowthClaim("汽车出口翻番", "同比增长62.4%"), "汽车出口大增");
  // 原文确实支持翻倍时保留
  assert.equal(softenGrowthClaim("销量翻倍", "同比增长120%"), "销量翻倍");
  assert.equal(softenGrowthClaim("销量翻番", "原文就说销量翻番"), "销量翻番");
  // 没有增长表述的标题不动
  assert.equal(softenGrowthClaim("汽车出口", "同比增长62.4%"), "汽车出口");
});

test("片头副标题进卡片指纹，改副标题必须重渲", () => {
  const base = {
    id: "intro",
    kind: "intro" as const,
    compositionId: "TitleHero" as const,
    title: "鸡没动钱变了",
    subtitle: "同一只鸡，两个柜台",
    label: "",
    accent: "#ff5a3c",
    durationSec: 2,
  };
  assert.notEqual(
    cardFingerprint(base, 1080, 1920, 24),
    cardFingerprint({ ...base, subtitle: "换一个副标题" }, 1080, 1920, 24),
  );
});

test("补建章节卡从第 2 段开始，不出第 1 段", () => {
  const items = buildCards(cfg({}), transcriptOf(3), ["chapter"], { chapter: 2 }, "#ff5a3c", 1080, 1920, 24);
  assert.deepEqual(
    items.map((item) => item.id),
    ["chapter-2", "chapter-3"],
  );
  assert.equal(items[0]?.title, "第 2 段首句");
});

test("补建章节卡不超过上限，段数很少时只有 1 段也不出", () => {
  const many = buildCards(cfg({}), transcriptOf(20), ["chapter"], { chapter: 2 }, "#ff5a3c", 1080, 1920, 24);
  assert.equal(many.length, MAX_CHAPTER_CARDS);

  const single = buildCards(cfg({}), transcriptOf(1), ["chapter"], { chapter: 2 }, "#ff5a3c", 1080, 1920, 24);
  assert.equal(single.length, 0);
});

test("补建片尾时用配置里的文案与账号", () => {
  const items = buildCards(
    cfg({ OUTRO_TITLE: "记得三连", OUTRO_HANDLE: "@某某" }),
    transcriptOf(3),
    ["outro"],
    { outro: 3 },
    "#ff5a3c",
    1080,
    1920,
    24,
  );
  assert.equal(items[0]?.title, "记得三连");
  assert.equal(items[0]?.handle, "@某某");
  assert.equal(items[0]?.durationSec, 3);
});

test("wanted 为空时不补任何卡", () => {
  assert.equal(buildCards(cfg({}), transcriptOf(5), [], {}, "#ff5a3c", 1080, 1920, 24).length, 0);
});

test("按配置里的时长出片头与章节卡", () => {
  const plan = cardPlan(cfg({ TITLE_DURATION: "1.6", CHAPTER_DURATION: "2" }), 6);
  assert.deepEqual(plan, { introSec: 1.6, chapterSec: 2, outroSec: 0 });
});

/**
 * 回归：以前默认模式下 TITLE_DURATION 的 0 会被默认 1.6 顶掉，
 * 用户填 0 却照样出片头，提示文案与实际行为正好相反。
 */
test("片头时长填 0 就是不出片头", () => {
  const plan = cardPlan(cfg({ TITLE_DURATION: "0", CHAPTER_DURATION: "2" }), 6);
  assert.equal(plan.introSec, 0);
});

test("片头时长没配时按 0 处理，不偷偷补默认值", () => {
  const plan = cardPlan(cfg({}), 6);
  assert.equal(plan.introSec, 0);
});

/**
 * 回归：以前默认模式把章节时长写死 2 秒，用户填的值被忽略。
 */
test("默认模式下过场卡时长按配置走", () => {
  const plan = cardPlan(cfg({ TITLE_DURATION: "1.6", CHAPTER_DURATION: "3" }), 6);
  assert.equal(plan.chapterSec, 3);
});

test("默认模式下过场卡时长填 0 就不出章节卡", () => {
  const plan = cardPlan(cfg({ TITLE_DURATION: "1.6", CHAPTER_DURATION: "0" }), 6);
  assert.equal(plan.chapterSec, 0);
  assert.equal(plan.introSec, 1.6);
});

/**
 * 版式页现在能直接改三类时长，覆盖必须是「绝对取值」语义：
 * 0 表示这次关掉，不能因为配置里开着就又被填回来。
 */
test("任务级覆盖优先于配置，且 0 能关掉配置里开着的卡", () => {
  const base = cfg({ TITLE_DURATION: "2", CHAPTER_DURATION: "2.5", OUTRO_DURATION: "3" });

  const off = cardPlan(base, 6, { introDurationSec: 0, outroDurationSec: 0 });
  assert.equal(off.introSec, 0);
  assert.equal(off.outroSec, 0);

  const changed = cardPlan(base, 6, { introDurationSec: 1, chapterDurationSec: 4, outroDurationSec: 5 });
  assert.equal(changed.introSec, 1);
  assert.equal(changed.chapterSec, 4);
  assert.equal(changed.outroSec, 5);
});

test("覆盖为 0 时不会凭空造出配置里没开的卡", () => {
  // 配置里三类都没开，覆盖成 0 依旧是 0，而不是回落到配置的兜底值
  const plan = cardPlan(cfg({}), 6, { introDurationSec: 0, chapterDurationSec: 0 });
  assert.equal(plan.introSec, 0);
  assert.equal(plan.chapterSec, 0);
});

test("只用片头时长覆盖时，另两类仍跟随配置", () => {
  const plan = cardPlan(cfg({ CHAPTER_DURATION: "2.5" }), 6, { introDurationSec: 1.2 });
  assert.equal(plan.introSec, 1.2);
  assert.equal(plan.chapterSec, 2.5);
});

test("只配片头时长时另两类为 0", () => {
  const plan = cardPlan(cfg({ TITLE_DURATION: "2", CHAPTER_DURATION: "0" }), 6);
  assert.deepEqual(plan, { introSec: 2, chapterSec: 0, outroSec: 0 });
});

test("只配章节时长但段落不足时不出章节", () => {
  const plan = cardPlan(cfg({ CHAPTER_DURATION: "2" }), 1);
  assert.deepEqual(plan, { introSec: 0, chapterSec: 0, outroSec: 0 });
});

test("只配片尾时长时照常生成", () => {
  const plan = cardPlan(cfg({ CHAPTER_DURATION: "0", OUTRO_DURATION: "3" }), 6);
  assert.deepEqual(plan, { introSec: 0, chapterSec: 0, outroSec: 3 });
});

test("片头 + 章节卡 + 片尾都配了时长时按配置走", () => {
  const plan = cardPlan(cfg({ TITLE_DURATION: "2", CHAPTER_DURATION: "2", OUTRO_DURATION: "3" }), 4);
  assert.deepEqual(plan, { introSec: 2, chapterSec: 2, outroSec: 3 });
});

test("手动选了章节时长就以它为准", () => {
  const plan = cardPlan(cfg({ TITLE_DURATION: "1.6", CHAPTER_DURATION: "2" }), 6, { chapterDurationSec: 3 });
  assert.equal(plan.chapterSec, 3);
  assert.equal(plan.introSec, 1.6);
});

/**
 * 版式页能直接改时长后，显式给非 0 就是「这次我要这类卡」：
 * 配置里没配章节卡，用户把章节卡从 0 填成 3，卡就应该出现。
 */
test("显式给出的章节时长会把配置里没配的章节卡打开", () => {
  const plan = cardPlan(cfg({ TITLE_DURATION: "2", CHAPTER_DURATION: "0" }), 6, { chapterDurationSec: 3 });
  assert.equal(plan.chapterSec, 3);
  assert.equal(plan.introSec, 2);
});

test("段落只有一段时，再显式给时长也出不了章节卡", () => {
  const plan = cardPlan(cfg({}), 1, { chapterDurationSec: 3 });
  assert.equal(plan.chapterSec, 0);
});

/**
 * 版式页显示的「当前配置」和真正出片必须同源，
 * 否则页面写着 2s、成片却是 3s，用户只会觉得设置不生效。
 */
test("版式页用的 cardDefaults 与实际出片一致", () => {
  const cases: Record<string, string>[] = [
    {},
    { TITLE_DURATION: "2", CHAPTER_DURATION: "3" },
    { TITLE_DURATION: "1.6", CHAPTER_DURATION: "2.5", OUTRO_DURATION: "3" },
    { OUTRO_DURATION: "4" },
  ];

  for (const patch of cases) {
    const defaults = cardDefaults(cfg(patch));
    // 段落足够多时，章节卡不会被砍掉，两者应当逐项相等
    const plan = cardPlan(cfg(patch), MAX_CHAPTER_CARDS + 1);
    assert.equal(plan.introSec, defaults.introSec, `片头不一致：${JSON.stringify(patch)}`);
    assert.equal(plan.chapterSec, defaults.chapterSec, `章节不一致：${JSON.stringify(patch)}`);
    assert.equal(plan.outroSec, defaults.outroSec, `片尾不一致：${JSON.stringify(patch)}`);
  }
});

test("段落太少时只砍章节卡，片头片尾照旧", () => {
  const patch = { TITLE_DURATION: "1.6", OUTRO_DURATION: "3" };
  const plan = cardPlan(cfg(patch), 1);
  assert.equal(plan.chapterSec, 0);
  assert.equal(plan.introSec, 1.6);
  assert.equal(plan.outroSec, 3);
});

/**
 * 默认配置就应产出片头 + 章节卡，只在设置页改时长即可调。
 */
test("默认配置下开箱就有片头与章节卡", () => {
  const plan = cardPlan(DEFAULTS, 6);
  // 2.4 秒：1.6 秒下片头入场动画正好占满整段，一秒都没停稳
  assert.deepEqual(plan, { introSec: 2.4, chapterSec: 2, outroSec: 0 });
});

test("版式参数指纹随时长与配色变化", () => {
  const base = cardPrefsSignature(null);
  assert.equal(cardPrefsSignature({}), base);
  assert.equal(cardPrefsSignature(undefined), base);
  assert.equal(cardPrefsSignature({ introDurationSec: 1.6 }), cardPrefsSignature({ introDurationSec: 1.6 }));
  assert.notEqual(cardPrefsSignature({ chapterDurationSec: 2 }), cardPrefsSignature({ chapterDurationSec: 3 }));
  assert.notEqual(cardPrefsSignature({ accent: "#3b82f6" }), base);
});

/**
 * 回归：片头和正文之间走转场，片头尾部已经在淡出。
 * TITLE_DURATION 填得比转场 + 展示还短时，片头只剩一次淡出；开启时要把时长补够。
 */
test("片头时长下限：开启时至少留出转场 + 最短完整展示", () => {
  const withTransition = (sec: number) => introDurationFor(cfg({ TRANSITION_DURATION: "0.5" }), sec);
  assert.equal(withTransition(1), 1.5);
  assert.equal(withTransition(1.6), 1.6);
  assert.equal(withTransition(2.4), 2.4);
  assert.equal(withTransition(0), 0);

  assert.equal(introDurationFor(cfg({ TRANSITION_DURATION: "0" }), 0.4), MIN_INTRO_HOLD_SEC);
  assert.equal(introDurationFor(cfg({}), 0.4), MIN_INTRO_HOLD_SEC);

  const plan = cardPlan(cfg({ TITLE_DURATION: "0.8", TRANSITION_DURATION: "0.5", CHAPTER_DURATION: "2" }), 6);
  assert.equal(plan.introSec, 1.5);
  // 版式页显示的默认值与实际出片同源
  assert.equal(cardDefaults(cfg({ TITLE_DURATION: "0.8", TRANSITION_DURATION: "0.5" })).introSec, 1.5);
});

test("片头时长下限不影响「0 = 不出片头」，手动覆盖同样受下限约束", () => {
  const off = cardPlan(cfg({ TITLE_DURATION: "2.4", TRANSITION_DURATION: "0.5" }), 6, { introDurationSec: 0 });
  assert.equal(off.introSec, 0);

  const short = cardPlan(cfg({ TITLE_DURATION: "0", TRANSITION_DURATION: "0.5" }), 6, { introDurationSec: 0.5 });
  assert.equal(short.introSec, 1.5);
});

/**
 * 章节卡跳过短段落：7、8 秒的段落插一张 2 秒过场卡再加转场，
 * 正文被切掉三分之一；这类段落直接接在后面更顺。
 */
test("章节卡只插在够长的段落前（>=10 秒），且总数不超过上限", () => {
  assert.equal(MIN_CHAPTER_PARAGRAPH_SEC, 10);
  // 样片结构：P1 21.6s / P2 33.7s / P3 7.1s → 只给第 2 段插章节卡
  assert.deepEqual(chapterParagraphs(audioOfDurations([21.6, 33.7, 7.1]), 3), [2]);

  // 第 1 段本来就不插；10 秒恰好够格，9.9 秒不够
  assert.deepEqual(chapterParagraphs(audioOfDurations([18, 35.7, 7.1, 10, 9.9, 12]), 6), [2, 4, 6]);

  // 时长未知（音频清单缺失）时不拦，保持旧行为
  assert.deepEqual(chapterParagraphs(null, 4), [2, 3, 4]);

  // 上限仍是 MAX_CHAPTER_CARDS
  const many = audioOfDurations(Array.from({ length: 12 }, () => 15));
  assert.deepEqual(chapterParagraphs(many, 12), [2, 3, 4, 5, 6, 7]);
  assert.equal(chapterParagraphs(many, 12).length, MAX_CHAPTER_CARDS);
});

test("纸感主题：卡片指纹把 theme 算进去（换主题必须重渲），normalizeCard 只留 dark / paper", () => {
  const base: CardSpec = {
    id: "card-1",
    kind: "info",
    compositionId: "UnderlineCard",
    title: "交出去的十年",
    passage: "十二年了，就交付二十台。",
    emphasis: "二十台",
    label: "原文",
    accent: "#ff5a3c",
    durationSec: 4,
  };
  const fp = (spec: CardSpec) => cardFingerprint(spec, 1080, 1920, 24);
  const dark = fp({ ...base, theme: "dark" });
  const paper = fp({ ...base, theme: "paper" });
  assert.notEqual(dark, paper);
  // 没有 theme 字段与显式 dark 的指纹一致（缺省 = 深色，旧缓存只要版本号没升就是同一张卡）
  assert.equal(fp(base), fp({ ...base, theme: "dark" }));

  // normalizeCard：paper 保留；非法值被清掉；没有 theme 时不会凭空多出字段
  const normalized = normalizeCard({ ...base, theme: " PAPER " }, DEFAULTS, 1080, 1920, 24);
  assert.equal(normalized.theme, "paper");
  assert.equal(normalized.fingerprint, fp({ ...base, theme: "paper" }));
  const bogus = normalizeCard({ ...base, theme: "light" }, DEFAULTS, 1080, 1920, 24);
  assert.equal(bogus.theme, undefined);
  assert.equal("theme" in bogus, false);
  assert.equal(bogus.fingerprint, fp(base));
  const plain = normalizeCard(base, DEFAULTS, 1080, 1920, 24);
  assert.equal("theme" in plain, false);
});

test("手绘标注：卡片指纹把 circle / strike 算进去，缺省与 underline 指纹一致；normalizeCard 只留三种合法值", () => {
  const base: CardSpec = {
    id: "card-1",
    kind: "info",
    compositionId: "StatementCard",
    title: "真正的危机不是失业",
    emphasis: "不是失业",
    subtitle: "是能力停止增值",
    label: "观点",
    accent: "#ff5a3c",
    durationSec: 4,
  };
  const fp = (spec: CardSpec) => cardFingerprint(spec, 1080, 1920, 24);
  // 缺省 / underline 都是旧版强调线，指纹一致；circle / strike 换画面必须换指纹
  assert.equal(fp(base), fp({ ...base, annotation: "underline" }));
  assert.notEqual(fp(base), fp({ ...base, annotation: "circle" }));
  assert.notEqual(fp(base), fp({ ...base, annotation: "strike" }));
  assert.notEqual(fp({ ...base, annotation: "circle" }), fp({ ...base, annotation: "strike" }));

  const normalized = normalizeCard({ ...base, annotation: " CIRCLE " }, DEFAULTS, 1080, 1920, 24);
  assert.equal(normalized.annotation, "circle");
  assert.equal(normalized.fingerprint, fp({ ...base, annotation: "circle" }));
  const underline = normalizeCard({ ...base, annotation: "underline" }, DEFAULTS, 1080, 1920, 24);
  assert.equal(underline.annotation, "underline");
  assert.equal(underline.fingerprint, fp(base));
  const bogus = normalizeCard({ ...base, annotation: "marker" }, DEFAULTS, 1080, 1920, 24);
  assert.equal(bogus.annotation, undefined);
  assert.equal("annotation" in bogus, false);
  const plain = normalizeCard(base, DEFAULTS, 1080, 1920, 24);
  assert.equal("annotation" in plain, false);
});

test("动效档位：非 standard 档位进卡片指纹，缺省 / standard 指纹与旧版一致；normalizeCard 写入全局档位", () => {
  const base: CardSpec = {
    id: "card-1",
    kind: "info",
    compositionId: "StatementCard",
    title: "真正的危机不是失业",
    subtitle: "是能力停止增值",
    label: "观点",
    accent: "#ff5a3c",
    durationSec: 4,
  };
  const fp = (spec: CardSpec) => cardFingerprint(spec, 1080, 1920, 24);
  // standard（缺省）与旧版完全一致；calm / lively 换观感，指纹必须不同
  assert.equal(fp(base), fp({ ...base, animationStyle: "standard" }));
  assert.notEqual(fp(base), fp({ ...base, animationStyle: "calm" }));
  assert.notEqual(fp(base), fp({ ...base, animationStyle: "lively" }));
  assert.notEqual(fp({ ...base, animationStyle: "calm" }), fp({ ...base, animationStyle: "lively" }));

  // 缺省全局 standard：normalizeCard 写入 standard，指纹仍与旧版一致
  const standard = normalizeCard(base, DEFAULTS, 1080, 1920, 24);
  assert.equal(standard.animationStyle, "standard");
  assert.equal(standard.fingerprint, fp(base));
  // 全局切到 lively：normalizeCard 写入 lively，指纹随之变化，旧缓存不复用
  const lively = normalizeCard(base, { ...DEFAULTS, ANIMATION_STYLE: "lively" }, 1080, 1920, 24);
  assert.equal(lively.animationStyle, "lively");
  assert.equal(lively.fingerprint, fp({ ...base, animationStyle: "lively" }));
  assert.notEqual(lively.fingerprint, standard.fingerprint);
  // 非法值回落 standard
  const bogus = normalizeCard(base, { ...DEFAULTS, ANIMATION_STYLE: "warp" }, 1080, 1920, 24);
  assert.equal(bogus.animationStyle, "standard");
});
