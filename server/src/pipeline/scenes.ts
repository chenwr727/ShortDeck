import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir } from "../paths.js";
import { logText } from "../logs.js";
import { chat, extractJsonObject } from "../services/llm.js";
import { applyPromptVars, loadScenePrompt } from "../services/prompts.js";
import { lastRenderErrorMessage, renderParagraphScene } from "../services/remotion.js";
import {
  cardTitleKey,
  cleanCardText,
  compareTimes,
  draftInfoToSpec,
  resolveBeats,
  resolveQuote,
  statValueEndSec,
  timelineTimes,
} from "./cards.js";
import type { BeatSentence } from "./cards.js";
import type {
  AudioWordTiming,
  CardBeat,
  CardComposition,
  CardSpec,
  ParagraphScenePlan,
  ScenePlanScene,
  TaskContext,
} from "../types.js";

/** 分镜可用模板：复用现有全屏卡片 + 两个场景专用模板 */
export const SCENE_TEMPLATES = [
  "StatementCard",
  "UnderlineCard",
  "WheelCard",
  "StatCard",
  "CompareCard",
  "TimelineCard",
  "FlowCard",
  "PersonCard",
  "ListCard",
] as const;
export type SceneTemplate = (typeof SCENE_TEMPLATES)[number];
const SCENE_TEMPLATE_SET = new Set<string>(SCENE_TEMPLATES);

const MAX_STATEMENT_TITLE = 18;
const MAX_STATEMENT_SUBTITLE = 14;
const MAX_STATEMENT_EMPHASIS = 8;
const MAX_UNDERLINE_TITLE = 12;
/** 原文摘录最长 52 个正文字（不含标点）：再长 1080×1920 上字号就得缩到看不清 */
const MAX_UNDERLINE_PASSAGE = 52;
const MIN_UNDERLINE_PASSAGE = 8;
/** 划线重点最长 10 个正文字：要能一口气划完，不把整段都标成重点 */
const MAX_UNDERLINE_EMPHASIS = 10;
const MAX_FLOW_STEPS = 4;
const MAX_FLOW_TEXT = 12;
/** 槽轮文字：候选 3~7 项，第一项是答案（必须原样出现在本场景台词里）；每个候选最多 8 个字 */
const MAX_WHEEL_ITEMS = 7;
const MIN_WHEEL_ITEMS = 3;
const MAX_WHEEL_ITEM_LENGTH = 8;
/** 揭晓句：落定后补一句答案（可空，≤ 16 字） */
const MAX_WHEEL_NOTE = 16;
const MAX_SCENES = 4;
/** 场景比第一句提前这么久出现，让画面先于声音落位 */
export const SCENE_ENTER_LEAD_SEC = 0.12;
const MIN_SCENE_SEC = 0.8;
/**
 * 历史常量：早期场景交叉淡入时长；与 remotion/src/ParagraphScene.tsx 的 SCENE_OVERLAP_SEC 保持一致。
 * v6 起场景改为「先退场、下一场再入场」不再重叠，保留导出只为兼容旧引用。
 */
export const SCENE_OVERLAP_SEC = 0.35;
/**
 * 场景渲染行为变化时 +1，让旧的分镜视频缓存失效。
 * v2：对比 / 时间线 / 流程卡按主体内容首次出现时刻切镜，并修正晚切时句内词时间被截断的问题。
 * v3：背景构图变体与场景入场变体。
 * v4：背景与镜头改静止构图，去掉逐帧推近/漂移/旋转，场景只做短促淡入上浮。
 * v5：首场列表/流程首条要点提前落位；全屏对比卡两栏一起到位。
 * v6：场景切换不再重叠交叉淡入，改为先淡出到背景再淡入下一场，避免文字重影。
 * v7：要点 / 流程步骤先撑开行高再淡入文字，不再裁出半截字。
 * v8：切场接通 enter（陈述 zoom / 对比 slide / 其余 rise），不再所有场都只做 6px 上浮；
 *     陈述卡题字改为逐词模糊聚焦 + 上浮 + 强调线，旧的分镜视频必须重渲。
 * v9：分镜里的数据卡柱子改为逐根生长 + 数值滚动（按场景时长压缩节奏），旧场景视频必须重渲。
 * v10：数据卡柱子上限 4→6 根（5~6 根紧凑行距），旧的分镜场景视频必须重渲。
 * v11：新增原文划线卡 UnderlineCard（衬线原文 + 重点短语逐字划线），旧的分镜场景视频必须重渲。
 * v12：引文类卡支持浅色纸感主题（theme=paper 自带纸底，段落里与深色卡深浅交替），旧场景视频必须重渲。
 * v13：陈述卡强调词的手绘标注新增 circle（圈注）/ strike（删除线），旧分镜场景视频必须重渲。
 * v14：新增槽轮文字场景 WheelCard（候选词绕 3D 圆环减速落定到答案），旧分镜视频必须重渲。
 * v15：数据卡大数字滚动按台词念完的时刻对齐（valueAtSec）；时间线卡未点亮项提亮、对比卡长机构名自适应，旧分镜视频必须重渲。
 */
export const SCENE_RENDER_VERSION = 15;

/** 纸感主题的卡片自己铺纸底（覆盖段落共享的深色背景），所以这几类场景不能是 bare */
const THEMED_SCENES = new Set<string>(["StatementCard", "UnderlineCard"]);

/** 解析单张场景卡片的主题：草稿写了 dark/paper 以草稿为准，否则跟随全局 CARD_THEME 的缺省 */
function sceneThemeOf(draft: unknown, compositionId: string, defaultTheme?: string): string | undefined {
  const raw = typeof draft === "string" ? draft.trim().toLowerCase() : "";
  if (raw === "paper" || raw === "dark") return raw;
  const mode = typeof defaultTheme === "string" ? defaultTheme.trim().toLowerCase() : "";
  if (mode === "paper") return THEMED_SCENES.has(compositionId) ? "paper" : undefined;
  if (mode === "mixed") return compositionId === "UnderlineCard" ? "paper" : undefined;
  return undefined;
}

/** 模型草稿字段：沿用信息卡字段名，额外支持 Statement / Flow 的字段 */
interface SceneDraft {
  template?: unknown;
  from?: unknown;
  to?: unknown;
  title?: string;
  subtitle?: string;
  emphasis?: string;
  /** UnderlineCard：原文摘录与划线重点 */
  passage?: string;
  /** 主题：paper 浅色纸感（只对 StatementCard / UnderlineCard 生效），缺省跟随全局 CARD_THEME */
  theme?: unknown;
  /** StatementCard：强调词的手绘标注 underline（缺省）/ circle / strike */
  annotation?: unknown;
  quote?: string;
  lineQuote?: string;
  line?: string;
  role?: string;
  avatar?: string;
  left?: { name?: string; stance?: string; note?: string; quote?: string };
  right?: { name?: string; stance?: string; note?: string; quote?: string };
  timeline?: { time?: string; text?: string; quote?: string }[];
  beats?: { text?: string; quote?: string }[];
  steps?: { text?: string; quote?: string }[];
  stat?: {
    value?: unknown;
    caption?: string;
    note?: string;
    quote?: string;
    bars?: { label?: string; value?: unknown; hint?: string }[];
  };
  caption?: string;
  bars?: { label?: string; value?: unknown; hint?: string }[];
  /** WheelCard：候选词（第一项是答案）+ 落定后的揭晓句 */
  items?: unknown;
  note?: string;
}

export interface SceneSentenceInput {
  text: string;
  duration?: number;
}

export interface SceneTimelineSentence {
  text: string;
  start: number;
  duration: number;
  words?: AudioWordTiming[];
}

function normalize(value: string): string {
  return value.replace(/[\s，,。.！!？?；;：:、“”‘’"'（）()《》〈〉【】…—\-·~]/g, "");
}

function citedBy(quote: string | undefined, ground: string): boolean {
  const needle = normalize(quote ?? "");
  return needle.length >= 3 && normalize(ground).includes(needle);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

interface SceneValidateContext {
  accent: string;
  paragraph: number;
  palette: string[];
  /** 本段分镜的缺省主题模式（来自全局 CARD_THEME）；缺省 / dark 表示不额外指定 */
  defaultTheme?: string;
}

/** 只给受支持的引文类卡把主题写进 spec；其它模板即便草稿写了 theme 也忽略 */
function themeField(draft: SceneDraft, ctx: SceneValidateContext): { theme?: string } {
  const compositionId = draft.template as string;
  if (!THEMED_SCENES.has(compositionId)) return {};
  const theme = sceneThemeOf(draft.theme, compositionId, ctx.defaultTheme);
  return theme ? { theme } : {};
}

function statementSceneSpec(draft: SceneDraft, ctx: SceneValidateContext, ground: string): CardSpec | null {
  const title = cleanCardText(draft.title, MAX_STATEMENT_TITLE);
  if (!title) return null;
  if (ground && !citedBy(draft.quote ?? draft.lineQuote, ground)) return null;

  let emphasis = typeof draft.emphasis === "string" ? draft.emphasis.trim() : "";
  if (emphasis) {
    const length = Array.from(emphasis).length;
    if (length < 2 || length > MAX_STATEMENT_EMPHASIS || !title.includes(emphasis)) emphasis = "";
  }
  const subtitle = cleanCardText(draft.subtitle, MAX_STATEMENT_SUBTITLE);
  const annotation = typeof draft.annotation === "string" ? draft.annotation.trim().toLowerCase() : "";

  return {
    id: "",
    kind: "info",
    compositionId: "StatementCard",
    paragraph: ctx.paragraph,
    title,
    subtitle: subtitle || undefined,
    emphasis: emphasis || undefined,
    ...(emphasis && (annotation === "circle" || annotation === "strike" || annotation === "underline")
      ? { annotation }
      : {}),
    ...themeField(draft, ctx),
    label: "观点",
    accent: ctx.accent,
    durationSec: 0,
  };
}

function flowSceneSpec(draft: SceneDraft, ctx: SceneValidateContext, ground: string): CardSpec | null {
  const raw = Array.isArray(draft.steps) ? draft.steps : Array.isArray(draft.beats) ? draft.beats : [];
  const seen = new Set<string>();
  const steps: CardBeat[] = [];
  for (const entry of raw) {
    if (steps.length >= MAX_FLOW_STEPS) break;
    if (!entry || typeof entry !== "object") continue;
    const text = cleanCardText(entry.text, MAX_FLOW_TEXT);
    const quote = typeof entry.quote === "string" ? entry.quote.trim() : "";
    if (!text || seen.has(text)) continue;
    if (ground && !citedBy(quote, ground)) continue;
    if (!ground && normalize(quote).length < 2) continue;
    seen.add(text);
    steps.push({ text, quote });
  }
  if (steps.length < 2) return null;
  const title = cleanCardText(draft.title, 14);

  return {
    id: "",
    kind: "info",
    compositionId: "FlowCard",
    paragraph: ctx.paragraph,
    title,
    label: "",
    accent: ctx.accent,
    durationSec: 0,
    beats: steps,
  };
}

/**
 * 在拼接台词（原文，带标点）里定位一段引用，返回原始字符下标区间 [start, end)。
 * 比较时两边都去标点空白，所以模型摘录时漏 / 多一个逗号仍能对上，但取回来的永远是有标点的原文。
 */
function groundedSpan(raw: string, quote: string): { start: number; end: number } | null {
  const needle = normalize(quote);
  if (needle.length < 2) return null;
  const rawChars = Array.from(raw);
  const map: number[] = [];
  let plain = "";
  rawChars.forEach((char, index) => {
    if (normalize(char)) {
      plain += char;
      map.push(index);
    }
  });
  const at = plain.indexOf(needle);
  if (at < 0) return null;
  return { start: map[at]!, end: map[at + needle.length - 1]! + 1 };
}

/** 去掉末尾的逗号 / 分号 / 顿号：摘录停在半句处时不留一个吊着的标点；句号叹号问号保留 */
function trimExcerptTail(text: string): string {
  return text.replace(/[\s，,；;：:、]+$/u, "").trim();
}

/**
 * 摘录的长度与收尾规则（校验与手工编辑共用一份）：
 * - 句末标点（。！？）保留，它们本来就在原文里；只去掉吊在半句处的逗号 / 分号 / 顿号；
 * - 超过 52 个正文字时，优先在最后一个标点处截断（至少让标点落在上限的 55% 之后），
 *   没有标点才硬截；不足 8 个正文字则画面放不下有效内容，返回 null。
 * 返回 null 表示这段摘录不该被采用（调用方保留旧值 / 丢弃该场）。
 */
function fitUnderlinePassage(raw: string): string | null {
  let excerpt = trimExcerptTail(typeof raw === "string" ? raw.trim() : "");
  if (!excerpt) return null;
  let plainCount = normalize(excerpt).length;
  if (plainCount > MAX_UNDERLINE_PASSAGE) {
    const chars = Array.from(excerpt);
    let count = 0;
    let cut = chars.length;
    for (let i = 0; i < chars.length; i++) {
      if (normalize(chars[i] as string)) count += 1;
      if (count > MAX_UNDERLINE_PASSAGE) {
        cut = i;
        break;
      }
    }
    const head = chars.slice(0, cut).join("");
    const punctuation = Math.max(...["。", "！", "？", "，", "；", "、"].map((mark) => head.lastIndexOf(mark)));
    const trimmed = punctuation >= Math.floor(head.length * 0.55) ? head.slice(0, punctuation + 1) : head;
    excerpt = trimExcerptTail(trimmed);
    plainCount = normalize(excerpt).length;
  }
  return plainCount >= MIN_UNDERLINE_PASSAGE ? excerpt : null;
}

/**
 * 原文划线卡校验：
 * - passage 必须是本场景台词里原样摘出的一段（去标点比对，取回带标点的原文），改写的句子不要；
 * - 超长时优先在标点处截断，保证画面放得下；截断后重点词若不在摘录里就清掉；
 * - emphasis 必须是摘录里的子串（去标点比对），取回摘录里的原文写法；无效就只显示原文不划线。
 */
function underlineSceneSpec(draft: SceneDraft, ctx: SceneValidateContext, ground: string): CardSpec | null {
  const rawPassage = typeof draft.passage === "string" ? draft.passage.trim() : "";
  if (!rawPassage) return null;
  if (ground) {
    const span = groundedSpan(ground, rawPassage);
    if (!span) return null;
    // 取回带标点的原文后，长度截断 / 收尾与手工编辑走同一份规则（fitUnderlinePassage）
    const excerpt = fitUnderlinePassage(Array.from(ground).slice(span.start, span.end).join(""));
    if (!excerpt) return null;
    let emphasis = "";
    const wanted = typeof draft.emphasis === "string" ? normalize(draft.emphasis) : "";
    if (wanted.length >= 2 && wanted.length <= MAX_UNDERLINE_EMPHASIS) {
      const emphasisSpan = groundedSpan(excerpt, draft.emphasis ?? "");
      if (emphasisSpan) emphasis = Array.from(excerpt).slice(emphasisSpan.start, emphasisSpan.end).join("");
    }
    const title = cleanCardText(draft.title, MAX_UNDERLINE_TITLE);
    return {
      id: "",
      kind: "info",
      compositionId: "UnderlineCard",
      paragraph: ctx.paragraph,
      title,
      passage: excerpt,
      emphasis: emphasis || undefined,
      ...themeField(draft, ctx),
      label: "原文",
      accent: ctx.accent,
      durationSec: 0,
    };
  }
  return null;
}

/**
 * 槽轮文字校验：
 * - items 3~7 项，每项 1~8 个字，第一项是转到的「答案」；答案去标点后必须能在本场景台词里找到（防模型凭空编答案），
 *   陪跑的候选不要求出现在台词里（它们只是被否定的干扰项，字幕里没念也正常）；
 * - items 也可以写成字符串，按换行 / 空白 / 逗号 / 顿号 / 分号 / 竖线分隔（与渲染侧 wheel-kit.parseWheelItems 同一套分隔符）；
 * - note 可空，给了就压到 16 字。
 */
const WHEEL_ITEM_SEPARATOR = /[\s,，、;；|]+/;

/**
 * 候选词清洗（草稿校验与手工编辑共用）：数组项或字符串都按同一组分隔符拆开，再清洗 / 去重 / 截到 7 项。
 * 与 remotion/src/wheel-kit.ts 的 parseWheelItems 对齐：空白也算分隔符（中文候选词内部没有空格），
 * 全角空格 \u3000 同样被 \s 覆盖；数组与字符串走到渲染侧本来就会被拼接后拆分，这里提前拆成同一结果。
 */
function parseWheelItems(raw: unknown): string[] {
  const joined = Array.isArray(raw)
    ? raw.filter((entry): entry is string => typeof entry === "string").join("\n")
    : typeof raw === "string"
      ? raw
      : "";
  const seen = new Set<string>();
  const items: string[] = [];
  for (const entry of joined.split(WHEEL_ITEM_SEPARATOR)) {
    const text = cleanCardText(entry, MAX_WHEEL_ITEM_LENGTH);
    if (!text || seen.has(normalize(text))) continue;
    seen.add(normalize(text));
    items.push(text);
    if (items.length >= MAX_WHEEL_ITEMS) break;
  }
  return items;
}

function wheelSceneSpec(draft: SceneDraft, ctx: SceneValidateContext, ground: string): CardSpec | null {
  const items = parseWheelItems(draft.items);
  if (items.length < MIN_WHEEL_ITEMS) return null;
  const answer = items[0]!;
  // 答案必须有台词出处：去标点后是 ground 的子串（ground 已去标点）
  if (ground && normalize(answer).length < 2) return null;
  if (ground && !normalize(ground).includes(normalize(answer))) return null;
  const title = cleanCardText(draft.title, MAX_STATEMENT_TITLE);
  if (!title) return null;
  const note = cleanCardText(draft.note, MAX_WHEEL_NOTE);
  return {
    id: "",
    kind: "info",
    compositionId: "WheelCard",
    paragraph: ctx.paragraph,
    title,
    wheel: { items, ...(note ? { note } : {}) },
    label: "一句话",
    accent: ctx.accent,
    durationSec: 0,
  };
}

/** 单个场景草稿校验：复用信息卡校验；Statement / Flow / Wheel 走独立规则 */
function validateSceneDraft(draft: SceneDraft, ctx: SceneValidateContext, ground: string): CardSpec | null {
  const template = draft.template as SceneTemplate;
  if (template === "StatementCard") return statementSceneSpec(draft, ctx, ground);
  if (template === "UnderlineCard") return underlineSceneSpec(draft, ctx, ground);
  if (template === "WheelCard") return wheelSceneSpec(draft, ctx, ground);
  if (template === "FlowCard") return flowSceneSpec(draft, ctx, ground);
  return draftInfoToSpec(
    draft as Parameters<typeof draftInfoToSpec>[0],
    ctx.accent,
    1,
    ctx.paragraph,
    ctx.palette,
    ground,
  );
}

/**
 * 校验并规整分镜：把模型给的 from/to 归一成从第 1 句到最后一句的连续区间，
 * 逐个场景按「它覆盖的那几句台词」做溯源校验；校验失败的场景把区间并入相邻场景，
 * 保证最终场景仍然无缝覆盖整段台词。
 */
export function validateScenePlan(
  rawScenes: unknown,
  sentences: SceneSentenceInput[],
  accent: string,
  paragraph: number,
  palette: string[],
  /** 本段分镜的缺省主题（全局 CARD_THEME）：paper / mixed 时给没显式写 theme 的引文类场景补上；缺省 dark */
  defaultTheme?: string,
): ParagraphScenePlan | null {
  if (!Array.isArray(rawScenes) || sentences.length === 0) return null;
  const count = sentences.length;

  const candidates: { draft: SceneDraft; from: number; to: number }[] = [];
  for (const raw of rawScenes) {
    if (!raw || typeof raw !== "object") continue;
    const draft = raw as SceneDraft;
    if (typeof draft.template !== "string" || !SCENE_TEMPLATE_SET.has(draft.template)) continue;
    const fromRaw = Number(draft.from ?? 1);
    const toRaw = Number(draft.to ?? draft.from ?? 1);
    const from = Math.min(count, Math.max(1, Math.round(Number.isFinite(fromRaw) ? fromRaw : 1)));
    const to = Math.min(count, Math.max(from, Math.round(Number.isFinite(toRaw) ? toRaw : from)));
    candidates.push({ draft, from, to });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.from - b.from || a.to - b.to);

  // 1) 按句号区间排成连续覆盖 1..count，最多 4 个场景
  const ranges: { draft: SceneDraft; from: number; to: number }[] = [];
  let cursor = 1;
  for (const candidate of candidates) {
    if (ranges.length >= MAX_SCENES) break;
    if (candidate.to < cursor) continue;
    const from = Math.max(candidate.from, cursor);
    if (from > cursor && ranges.length > 0) {
      ranges[ranges.length - 1]!.to = from - 1;
    }
    const effectiveFrom = ranges.length === 0 ? 1 : from;
    const to = Math.min(count, Math.max(effectiveFrom, candidate.to));
    ranges.push({ draft: candidate.draft, from: effectiveFrom, to });
    cursor = to + 1;
    if (cursor > count) break;
  }
  if (ranges.length === 0) return null;
  ranges[ranges.length - 1]!.to = count;

  // 2) 逐场景校验：出处必须落在它覆盖的句子里
  const ctx: SceneValidateContext = {
    accent,
    paragraph,
    palette: palette.length > 0 ? palette : [accent],
    defaultTheme,
  };
  const scenes: ScenePlanScene[] = [];
  for (const range of ranges) {
    const slice = sentences.slice(range.from - 1, range.to);
    const ground = slice.map((item) => item.text).join("");
    const template = range.draft.template as SceneTemplate;
    const spec = validateSceneDraft(range.draft, ctx, ground);
    if (!spec) continue;
    scenes.push({
      fromSentence: range.from - 1,
      toSentence: range.to - 1,
      spec: {
        ...spec,
        id: `scene-${paragraph}-${scenes.length}`,
        compositionId: template as CardComposition,
        durationSec: 0,
      },
    });
  }
  if (scenes.length === 0) return null;

  // 3) 剔除失效场景后重新收口：首场景从句子 0 起，空档并入前一个场景，末场景到句尾
  for (let i = 0; i < scenes.length; i++) {
    const current = scenes[i]!;
    if (i === 0) {
      current.fromSentence = 0;
    } else {
      const prev = scenes[i - 1]!;
      if (prev.toSentence < current.fromSentence - 1) prev.toSentence = current.fromSentence - 1;
      if (current.fromSentence <= prev.toSentence) current.fromSentence = prev.toSentence + 1;
      if (current.toSentence < current.fromSentence) current.toSentence = current.fromSentence;
    }
  }
  const last = scenes[scenes.length - 1]!;
  if (last.toSentence < count - 1) last.toSentence = count - 1;

  return { scenes };
}

function sceneRangeFor(count: number): string {
  if (count <= 1) return "1";
  if (count <= 2) return "2";
  if (count <= 5) return "2~3";
  return "3~4";
}

function sentencesPrompt(sentences: SceneSentenceInput[]): string {
  return sentences.map((sentence, index) => `[句${index + 1}] ${sentence.text}`).join("\n");
}

/**
 * 跨段分镜的衔接状态：只带「上一段收尾场景」和「已用过的标题」，
 * 不把前几段的完整场景塞给模型（那只会让 prompt 随段数线性变长）。
 */
export interface SceneCarryContext {
  /** 紧邻当前生成内容之前的场景：本次生成的第一个场景要避开它的模板 */
  previous?: { template: string; title?: string };
  /** 其它已生成场景用过的标题，用来避免跨段重名 */
  usedTitles: string[];
}

/** 从已生成的分镜里收集跨段衔接状态；当前段自己不算「前面」 */
export function sceneCarryFrom(
  items: { paragraph: number; scenePlan?: ParagraphScenePlan }[],
  paragraph: number,
): SceneCarryContext {
  const titles: string[] = [];
  let previous: SceneCarryContext["previous"];
  let previousParagraph = 0;
  for (const item of items) {
    if (item.paragraph === paragraph || !item.scenePlan) continue;
    const scenes = item.scenePlan.scenes;
    for (const scene of scenes) {
      const title = cardTitleKey(scene.spec);
      if (title) titles.push(title);
    }
    const last = scenes[scenes.length - 1];
    if (last && item.paragraph < paragraph && item.paragraph > previousParagraph) {
      previousParagraph = item.paragraph;
      const title = (last.spec.title ?? "").trim();
      previous = { template: last.spec.compositionId, ...(title ? { title } : {}) };
    }
  }
  return { ...(previous ? { previous } : {}), usedTitles: [...new Set(titles)] };
}

/** 把跨段衔接状态拼成提示词里的那一段；没有要避的东西时返回空串 */
export function sceneCarryPrompt(carry: SceneCarryContext): string {
  const lines: string[] = [];
  if (carry.previous) {
    const used = carry.previous.title
      ? `${carry.previous.template}（标题「${carry.previous.title}」）`
      : carry.previous.template;
    lines.push(
      `跨段衔接（必须遵守）：紧邻的前一个场景用的是 ${used}。本次生成的第一个场景不要再用 ${carry.previous.template}，换一种模板开场；段内仍按「相邻场景尽量不要选同一种模板」来排。`,
    );
  }
  if (carry.usedTitles.length > 0) {
    const shown = carry.usedTitles.slice(0, 20);
    const more = carry.usedTitles.length > shown.length ? ` 等共 ${carry.usedTitles.length} 个` : "";
    lines.push(`前文段落已经用过的场景标题（不要再用同名或意思几乎一样的标题）：${shown.join("、")}${more}。`);
  }
  return lines.join("\n");
}

/**
 * 单场重做时的衔接状态：前一个兄弟场景当 previous；已用标题合并其它段落与同段其它场景（不含被重做的这一场）。
 */
export function sceneCarryForSingleScene(
  plan: ParagraphScenePlan,
  index: number,
  fromOthers: SceneCarryContext,
): SceneCarryContext {
  const siblingTitles = plan.scenes
    .filter((_, i) => i !== index)
    .map((scene) => cardTitleKey(scene.spec))
    .filter(Boolean);
  const prev = index > 0 ? plan.scenes[index - 1] : undefined;
  const previous = prev
    ? {
        template: prev.spec.compositionId,
        ...(prev.spec.title?.trim() ? { title: prev.spec.title.trim() } : {}),
      }
    : fromOthers.previous;
  return {
    ...(previous ? { previous } : {}),
    usedTitles: [...new Set([...fromOthers.usedTitles, ...siblingTitles])],
  };
}

/** 调模型把一段台词拆成 2~4 个分镜场景；失败或全部校验不过返回 null */
export async function generateScenePlanForParagraph(
  ctx: TaskContext,
  paragraph: number,
  description: string,
  sentences: SceneSentenceInput[],
  accent: string,
  palette: string[],
  /** 全局 CARD_THEME 解析后的缺省主题；不传按 dark */
  defaultTheme?: string,
  /** 跨段衔接状态：上一段收尾场景与已用标题；不传就不注入 */
  carry?: SceneCarryContext,
): Promise<ParagraphScenePlan | null> {
  if (sentences.length === 0) return null;
  const prompts = loadScenePrompt();
  const body = sentences.map((sentence) => sentence.text).join("");
  const prompt = applyPromptVars(prompts.user, {
    CONTENT: description || body,
    BODY: body,
    SENTENCES: sentencesPrompt(sentences),
    SENTENCE_COUNT: String(sentences.length),
    SCENE_RANGE: sceneRangeFor(sentences.length),
    DURATION: sentences.reduce((sum, sentence) => sum + (sentence.duration ?? 0), 0).toFixed(1),
    CARRY_CONTEXT: sceneCarryPrompt(carry ?? { usedTitles: [] }),
  });

  const text = await chat(prompts.system, prompt, { json: true, temperature: 0.6, signal: ctx.signal });
  const json = extractJsonObject(text);
  if (!json) return null;

  let parsed: { scenes?: unknown };
  try {
    parsed = JSON.parse(json) as { scenes?: unknown };
  } catch {
    return null;
  }
  return validateScenePlan(parsed.scenes, sentences, accent, paragraph, palette, defaultTheme);
}

export type SceneEnter = "rise" | "slide" | "zoom";

export interface ResolvedScene {
  compositionId: string;
  startSec: number;
  durationSec: number;
  enter: SceneEnter;
  props: Record<string, unknown>;
}

export const SCENE_BACKDROP_VARIANTS = ["aurora", "grid", "rings", "beam"] as const;
export type SceneBackdropVariant = (typeof SCENE_BACKDROP_VARIANTS)[number];

/** 按外观种子 + 段号轮换背景构图，同一任务稳定可复现、相邻段不撞底 */
export function pickSceneBackdrop(seed: number, paragraph: number): SceneBackdropVariant {
  const index = Math.abs(Math.floor(seed) + Math.max(1, Math.floor(paragraph)) * 3) % SCENE_BACKDROP_VARIANTS.length;
  return SCENE_BACKDROP_VARIANTS[index]!;
}

/** 不同模板用不同的入场方式：陈述卡聚焦、对比卡横滑、其余上浮 */
function sceneEnterFor(compositionId: string): SceneEnter {
  if (compositionId === "StatementCard") return "zoom";
  if (compositionId === "CompareCard" || compositionId === "CompareCardStacked") return "slide";
  return "rise";
}

function localizeSentences(sentences: SceneTimelineSentence[], startAbs: number): BeatSentence[] {
  return sentences.map((sentence) => ({
    text: sentence.text,
    // 场景可能推迟到某一句中途才切入，句首相对场景起点就是负数；不能在这里截成 0，
    // 否则句内词时间（2.0s 等）会被整体算晚
    start: round3(sentence.start - startAbs),
    duration: sentence.duration,
    ...(sentence.words && sentence.words.length > 0 ? { words: sentence.words } : {}),
  }));
}

/** 把场景的要点按句内词时间换算成场景内秒数；定位失败时给一个均匀铺开的退路 */
function localBeats(beats: CardBeat[] | undefined, sentences: BeatSentence[], durationSec: number) {
  if (!beats || beats.length === 0) return undefined;
  const resolved = resolveBeats(beats, sentences, durationSec);
  if (resolved && resolved.length > 0) {
    return resolved.map((beat) => ({ ...beat, at: Math.max(0, beat.at) }));
  }
  const step = Math.max(0.6, Math.min(1.6, (durationSec * 0.45) / Math.max(1, beats.length)));
  return beats.map((beat, index) => ({
    text: beat.text,
    at: round2(Math.min(Math.max(0.2, durationSec - 0.4), 0.25 + index * step)),
  }));
}

/**
 * 原文划线卡的重点短语逐字时刻：返回每个字「开始被念到」的秒数（相对场景起点），
 * 外加最后一个字念完的时刻（作为锚点收住颜色与笔尖）。
 *
 * - 有 TTS 词时间：按词内字位插值，字与字之间落在真实发音区间内；
 * - 没有词时间：按字位在句内比例插值，和 resolveQuote 的退路一致；
 * - 都不在台词里（理论上校验已拦）返回 undefined，组件退回匀速划完。
 * 句首时间可能为负（场景切在句子中途），统一钳到 0。
 */
export function underlineTimes(
  emphasis: string | undefined,
  sentences: BeatSentence[],
  durationSec: number,
  /** 本场原文摘录：同一重点词在台词里出现多次时，只在摘录所在的位置逐字划线 */
  passage?: string,
): { at: number; time: number }[] | undefined {
  const needle = normalize(emphasis ?? "");
  if (needle.length < 2 || sentences.length === 0) return undefined;

  const parts: { start: number; duration: number; plain: string; words?: AudioWordTiming[] }[] = sentences.map(
    (sentence) => ({
      start: sentence.start,
      duration: sentence.duration ?? 0,
      plain: normalize(sentence.text),
      words: sentence.words && sentence.words.length > 0 ? sentence.words : undefined,
    }),
  );
  const joined = parts.map((part) => part.plain).join("");
  /*
   * 优先在原文摘录（passage）的窗口里定位重点词，再映射回整段分句的字位；
   * 台词里同一词前面先出现过也不受影响。摘录对不上（手工数据 / 无 passage）时退回整段首次出现。
   */
  let at = -1;
  const window = normalize(passage ?? "");
  if (window) {
    const inPassage = window.indexOf(needle);
    const passageStart = joined.indexOf(window);
    if (inPassage >= 0 && passageStart >= 0) at = passageStart + inPassage;
  }
  if (at < 0) at = joined.indexOf(needle);
  if (at < 0) return undefined;

  /** 正文字位在整个分句串里的偏移 → 该字「开口」或「念完」的秒数（相对场景起点，已钳到 0） */
  const timeOfChar = (offset: number, edge: "start" | "end"): number => {
    let base = 0;
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index]!;
      const length = part.plain.length;
      if (offset < base + length) {
        const local = offset - base;
        if (part.words) {
          let cursor = 0;
          for (const word of part.words) {
            const norm = normalize(word.text);
            if (!norm) continue;
            if (local < cursor + norm.length) {
              // 词内按字位线性推进：起点在词起点，念完在词尾
              const within = (local - cursor + (edge === "end" ? 1 : 0)) / norm.length;
              const span = Math.max(0, word.end - word.start);
              return Math.max(0, part.start + Math.max(0, word.start) + span * Math.min(1, within));
            }
            cursor += norm.length;
          }
        }
        if (edge === "end" && local + 1 >= length && part.duration > 0) {
          // 本句最后一个正文字：收在句尾
          return Math.max(0, part.start + part.duration);
        }
        const per = part.duration > 0 ? part.duration / Math.max(1, length) : 0.2;
        const within = local + (edge === "end" ? 1 : 0);
        const bounded = part.duration > 0 ? Math.min(part.duration, within * per) : within * per;
        return Math.max(0, part.start + bounded);
      }
      base += length;
    }
    return Math.max(0, durationSec);
  };

  const marks: { at: number; time: number }[] = [];
  for (let k = 0; k < needle.length; k++) marks.push({ at: k, time: round2(timeOfChar(at + k, "start")) });
  // 末字念完的收笔时刻
  marks.push({ at: needle.length, time: round2(timeOfChar(at + needle.length - 1, "end")) });
  // 时间单调不减：TTS 词时间偶有重叠时，后一个字不能比前一个字更早亮
  for (let i = 1; i < marks.length; i++) {
    const prev = marks[i - 1] as { at: number; time: number };
    const current = marks[i] as { at: number; time: number };
    if (current.time < prev.time) current.time = prev.time;
  }
  return marks;
}

/**
 * 场景主体内容第一次出现的时刻（相对本场景第一句起点）。
 *
 * 对比 / 时间线 / 流程卡的主体是分时内容而不是标题：如果场景卡在第一句起点切进来，
 * 而第一句要到末尾才念到出处，观众会盯着一个只有标题的空场景好几秒。
 * 返回 undefined 表示标题/主视觉在场景开头就成立，按句首切即可。
 */
function contentAnchorOffset(spec: CardSpec, slice: SceneTimelineSentence[], rawStart: number): number | undefined {
  if (slice.length === 0) return undefined;
  const local = localizeSentences(slice, rawStart);
  if (spec.compositionId === "CompareCard" || spec.compositionId === "CompareCardStacked") {
    const times = compareTimes(spec.compare, local, 0);
    if (!times) return undefined;
    return Math.max(0, Math.min(times.left, times.right));
  }
  if (spec.compositionId === "TimelineCard") {
    const values = (timelineTimes(spec.timeline, local, 0) ?? []).filter(
      (at): at is number => at !== null && Number.isFinite(at),
    );
    return values.length > 0 ? Math.max(0, Math.min(...values)) : undefined;
  }
  if (spec.compositionId === "FlowCard") {
    const beats = resolveBeats(spec.beats, local, 0);
    const values = (beats ?? []).map((beat) => beat.at).filter((at) => Number.isFinite(at));
    return values.length > 0 ? Math.max(0, Math.min(...values)) : undefined;
  }
  if (spec.compositionId === "UnderlineCard" && spec.passage) {
    // 原文卡：等旁白开始念这段原文再切进来（没有 title 可看，提前切只会挂一个「原文」标签）
    const passage = normalize(spec.passage);
    if (passage.length >= 2) {
      /*
       * 用整段摘录定位，而不是固定前 8 个字：同一句话 / 同样开头在更早的台词里
       * 先出现时，短前缀会把锚点算到前面那句上，场景提前切进来空等。
       * 整段仍可能跨多句，逐句归一化后拼起来找；找不到再退回前缀，保持旧数据可用。
       */
      const localJoined = local.map((sentence) => normalize(sentence.text)).join("");
      const whole = localJoined.indexOf(passage);
      if (whole >= 0) {
        let base = 0;
        for (const sentence of local) {
          const length = normalize(sentence.text).length;
          if (whole < base + length) {
            const duration = sentence.duration ?? 0;
            return Math.max(0, sentence.start + (duration * (whole - base)) / Math.max(1, length));
          }
          base += length;
        }
      }
      const prefix = passage.slice(0, 8);
      const at = resolveQuote(prefix, local);
      if (at !== null) return Math.max(0, at);
    }
  }
  return undefined;
}

/**
 * 把校验过的分镜计划与真实分句时间对齐，产出 ParagraphScene 可直接渲染的场景列表。
 * 场景边界按「下一场第一句台词的起点 − 提前量」切；对比 / 时间线 / 流程卡
 * 推迟到主体内容第一次被念到时再切，上一场自然延长接住空档，保证不出现只有标题的空窗。
 */
export function buildParagraphScene(
  plan: ParagraphScenePlan,
  sentences: SceneTimelineSentence[],
  paragraphDuration: number,
  accent: string,
  /** 全局 CARD_THEME 缺省：草稿没写死 theme 的场景在这里按当前设置解析；缺省 / dark 即全深色 */
  defaultTheme?: string,
): ResolvedScene[] {
  const rawScenes = (plan.scenes ?? []).filter((scene) => scene && scene.spec);
  if (rawScenes.length === 0 || sentences.length === 0 || !(paragraphDuration > 0)) return [];

  const starts: number[] = [0];
  for (let i = 1; i < rawScenes.length; i++) {
    const scene = rawScenes[i]!;
    const from = Math.max(0, Math.min(sentences.length - 1, scene.fromSentence));
    const to = Math.max(from, Math.min(sentences.length - 1, scene.toSentence));
    const firstStart = sentences[from]!.start;
    const anchor = contentAnchorOffset(scene.spec, sentences.slice(from, to + 1), firstStart) ?? 0;
    const desired = Math.max(0, firstStart + anchor - SCENE_ENTER_LEAD_SEC);
    const prev = starts[i - 1] ?? 0;
    const lower = prev + MIN_SCENE_SEC;
    const upper = Math.max(lower, paragraphDuration - 0.6);
    starts.push(Math.min(upper, Math.max(lower, desired)));
  }

  const resolved: ResolvedScene[] = [];
  for (let i = 0; i < rawScenes.length; i++) {
    const scene = rawScenes[i]!;
    const startSec = starts[i]!;
    if (startSec >= paragraphDuration - 0.15) continue;
    const endSec = i + 1 < rawScenes.length ? (starts[i + 1] ?? paragraphDuration) : paragraphDuration;
    const durationSec = Math.max(0.2, endSec - startSec);
    const spec = scene.spec;
    const from = Math.max(0, Math.min(sentences.length - 1, scene.fromSentence));
    const to = Math.max(from, Math.min(sentences.length - 1, scene.toSentence));
    const localSentences = localizeSentences(sentences.slice(from, to + 1), startSec);
    let beats = localBeats(spec.beats, localSentences, durationSec);
    /*
     * 段落第一场没有「上一场」可以垫时长，如果列表 / 流程的第一条要等到两三秒后才出现，
     * 开头就只剩一个标题挂在空屏上。第一条要点提前到入场后落位，后续条仍跟着台词走。
     */
    if (
      i === 0 &&
      beats &&
      beats.length > 0 &&
      (spec.compositionId === "ListCard" || spec.compositionId === "FlowCard") &&
      beats[0]!.at > 0.8
    ) {
      const firstAt = 0.35;
      beats = beats.map((beat, beatIndex) => {
        if (beatIndex === 0) return { ...beat, at: firstAt };
        if (beatIndex === 1 && beat.at < firstAt + 0.4) return { ...beat, at: firstAt + 0.4 };
        return beat;
      });
    }

    const props: Record<string, unknown> = {
      title: spec.title ?? "",
      label: spec.label ?? "",
      accent: spec.accent || accent,
      bare: true,
    };
    /*
     * 纸感主题的引文类卡：这一场自己铺浅色纸底盖住段落共享的深色背景，
     * 所以不能是 bare；相邻的其它场景仍是 bare，继续透出深色光晕，深浅在同一段里交替。
     */
    // 渲染期按当前全局 CARD_THEME 再解析一次：旧草稿里没写死 theme 的场景也要跟着设置走，
    // 写死的 dark / paper 仍然优先；非引文类卡永远 bare（不铺纸底）。
    const resolvedTheme = sceneThemeOf(spec.theme, spec.compositionId, defaultTheme);
    if (resolvedTheme === "paper" && THEMED_SCENES.has(spec.compositionId)) {
      props.bare = false;
      props.theme = "paper";
    }
    if (spec.subtitle) props.subtitle = spec.subtitle;

    switch (spec.compositionId) {
      case "StatementCard":
        if (spec.emphasis) props.emphasis = spec.emphasis;
        // 手绘标注：缺省 underline（组件默认，不传）；只有显式圈注 / 删除线才传
        if (spec.emphasis && (spec.annotation === "circle" || spec.annotation === "strike")) {
          props.annotation = spec.annotation;
        }
        break;
      case "UnderlineCard": {
        if (spec.passage) props.passage = spec.passage;
        if (spec.title) props.title = spec.title;
        if (spec.emphasis) {
          props.emphasis = spec.emphasis;
          const at = underlineTimes(spec.emphasis, localSentences, durationSec, spec.passage);
          if (at) props.underlineAt = at;
        }
        break;
      }
      case "FlowCard":
        if (beats) props.beats = beats;
        break;
      case "ListCard":
        if (beats) props.beats = beats;
        break;
      case "PersonCard":
      case "PersonCardHero":
        if (spec.avatar !== undefined) props.avatar = spec.avatar;
        if (spec.role !== undefined) props.role = spec.role;
        if (spec.line !== undefined) props.line = spec.line;
        if (spec.compositionId === "PersonCardHero") props.variant = "hero";
        if (beats) props.beats = beats;
        break;
      case "StatCard":
        if (spec.stat) props.stat = spec.stat;
        if (beats) props.beats = beats;
        /*
         * 大数字滚动落点对齐台词：localSentences 已换算成场景内秒数（startFrame = 0），
         * 所以 valueAtSec 直接用定位结果，不再减 startSec。定位不到就不传，组件走旧版节奏。
         */
        {
          const valueAt = statValueEndSec(spec, localSentences);
          if (valueAt !== undefined) props.valueAtSec = Math.max(0, valueAt);
        }
        break;
      case "WheelCard": {
        if (spec.wheel?.items?.length) {
          props.items = spec.wheel.items;
          if (spec.wheel.note) props.note = spec.wheel.note;
        }
        break;
      }
      case "CompareCard":
      case "CompareCardStacked": {
        if (spec.compare) {
          props.left = spec.compare.left;
          props.right = spec.compare.right;
        }
        if (spec.rightAccent) props.rightAccent = spec.rightAccent;
        if (spec.compositionId === "CompareCardStacked") props.variant = "stacked";
        const compareAt = compareTimes(spec.compare, localSentences, durationSec);
        if (compareAt) {
          // 全屏场景里两栏是同一屏的主体：最迟 0.9s 内左栏到位、0.5s 内右栏跟上，
          // 不让右栏等台词等上好几秒、半透明地挂在画面里
          const left = Math.min(Math.max(0, compareAt.left), 0.9);
          const right = Math.max(left + 0.25, Math.min(compareAt.right, left + 0.5));
          props.compareAt = { left, right };
        }
        break;
      }
      case "TimelineCard": {
        if (spec.timeline) props.timeline = spec.timeline;
        const timelineAt = timelineTimes(spec.timeline, localSentences, 0);
        if (timelineAt) props.timelineAt = timelineAt.map((at) => (at === null ? null : Math.max(0, at)));
        break;
      }
      default:
        break;
    }

    resolved.push({
      compositionId: spec.compositionId,
      startSec: round3(startSec),
      durationSec: round3(durationSec),
      enter: sceneEnterFor(spec.compositionId),
      props,
    });
  }
  return resolved;
}

export interface ScenePlanSource {
  paragraph: number;
  duration: number;
  sentences: SceneTimelineSentence[];
}

/** 生成（或复用）一段的分镜视频；返回文件与解析后的场景，失败返回 null */
export async function ensureParagraphSceneVideo(
  ctx: TaskContext,
  source: ScenePlanSource,
  plan: ParagraphScenePlan,
  accent: string,
  options: { seed?: number; backdrop?: SceneBackdropVariant; defaultTheme?: string; animationStyle?: string } = {},
): Promise<{ file: string; scenes: ResolvedScene[]; backdrop: SceneBackdropVariant } | null> {
  // 解析后的场景里已带生效主题（props.theme / bare），所以同一份缓存 hash 已经区分了主题；
  // 把当前缺省模式也写进 payload，切换 CARD_THEME 必定换文件、不会复用旧设置的片段。
  const scenes = buildParagraphScene(plan, source.sentences, source.duration, accent, options.defaultTheme);
  if (scenes.length === 0) return null;
  const backdrop = options.backdrop ?? pickSceneBackdrop(options.seed ?? 0, source.paragraph);

  const payload = JSON.stringify({
    version: SCENE_RENDER_VERSION,
    accent,
    width: ctx.options.width,
    height: ctx.options.height,
    fps: ctx.options.fps,
    duration: Number(source.duration.toFixed(3)),
    backdrop,
    defaultTheme: (options.defaultTheme ?? "").trim().toLowerCase(),
    // 动效强度档：场景内卡片入场与切场节奏随档位变化，必须换文件、不能命中旧档位片段；
    // standard 不写字段，保持旧任务的 payload 与缓存文件不变
    ...((options.animationStyle ?? "standard").trim().toLowerCase() !== "standard"
      ? { animationStyle: (options.animationStyle ?? "standard").trim().toLowerCase() }
      : {}),
    scenes,
  });
  const hash = createHash("md5").update(payload).digest("hex").slice(0, 12);
  const dir = path.join(ctx.workspace, "scenes");
  const file = path.join(dir, `paragraph-${source.paragraph}-${hash}.mp4`);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return { file, scenes, backdrop };

  ensureDir(dir);
  const ok = await renderParagraphScene({
    scenes,
    accent,
    backdropVariant: backdrop,
    animationStyle: options.animationStyle,
    width: ctx.options.width,
    height: ctx.options.height,
    fps: ctx.options.fps,
    durationSec: source.duration,
    output: file,
    signal: ctx.signal,
  });
  if (!ok) {
    ctx.log(
      logText("sceneRenderFailed", { n: source.paragraph, reason: lastRenderErrorMessage() || "unknown" }),
      "warn",
    );
    return null;
  }
  return { file, scenes, backdrop };
}

export interface SceneStatEdit {
  value?: string;
  caption?: string;
  note?: string;
  /** 图表："" = 回头画柱状（清掉显式 chart）；"line" 折线图 / "pie" 饼图；其它值忽略 */
  chart?: string;
}

export interface SceneCompareSideEdit {
  name?: string;
  stance?: string;
  note?: string;
}

export interface SceneCompareEdit {
  left?: SceneCompareSideEdit;
  right?: SceneCompareSideEdit;
}

export interface SceneTimelineEdit {
  time?: string;
  text?: string;
}

export interface SceneTextEdit {
  text?: string;
}

export interface SceneEdit {
  /** 段内第几个场景，0 起 */
  index: number;
  title?: string;
  subtitle?: string;
  emphasis?: string;
  /** UnderlineCard：原文摘录 */
  passage?: string;
  /** 主题：只接受 dark / paper，且只对 StatementCard / UnderlineCard 生效；其它值忽略 */
  theme?: string;
  /** StatementCard：强调词的手绘标注 underline / circle / strike；其它模板忽略，非法值忽略 */
  annotation?: string;
  /** WheelCard：新的候选词（第一项是答案，3~7 项）；可传数组或字符串（按空白 / 逗号 / 顿号 / 分号 / 竖线 / 换行切） */
  items?: string[] | string;
  /** WheelCard：落定后的揭晓句；空串清掉 */
  note?: string;
  stat?: SceneStatEdit;
  compare?: SceneCompareEdit;
  timeline?: SceneTimelineEdit[];
  /** FlowCard 的步骤 / ListCard 的要点 / PersonCard 的补充条 / StatCard 的要点，按原顺序改文字 */
  beats?: SceneTextEdit[];
  role?: string;
  line?: string;
}

function cloneSpec(spec: CardSpec): CardSpec {
  return JSON.parse(JSON.stringify(spec)) as CardSpec;
}

function editBeatTexts(beats: CardBeat[] | undefined, edits: SceneTextEdit[] | undefined): void {
  if (!beats || !Array.isArray(edits)) return;
  beats.forEach((beat, index) => {
    const edit = edits[index];
    if (!edit || typeof edit.text !== "string") return;
    const cleaned = cleanCardText(edit.text, 14);
    if (cleaned) beat.text = cleaned;
  });
}

function editCompareSide(
  target: { name: string; stance: string; note?: string; quote?: string } | undefined,
  edit: SceneCompareSideEdit | undefined,
): void {
  if (!target || !edit || typeof edit !== "object") return;
  if (typeof edit.name === "string") {
    const name = cleanCardText(edit.name, 8);
    if (name) target.name = name;
  }
  if (typeof edit.stance === "string") {
    const stance = cleanCardText(edit.stance, 24);
    if (stance) target.stance = stance;
  }
  if (typeof edit.note === "string") {
    target.note = cleanCardText(edit.note, 22) || undefined;
  }
}

/**
 * 手动改分镜文案（只改展示字段，不动句子区间和溯源字段）：
 * 按模板分别清理长度与必填项；Statement 的强调词必须落在标题里，改标题后旧强调词不再命中会自动清掉。
 */
export function applySceneEdits(plan: ParagraphScenePlan, edits: SceneEdit[]): ParagraphScenePlan {
  const scenes = plan.scenes.map((scene) => ({ ...scene, spec: cloneSpec(scene.spec) }));
  for (const edit of edits) {
    if (!edit || !Number.isInteger(edit.index) || edit.index < 0 || edit.index >= scenes.length) continue;
    const spec = scenes[edit.index]!.spec;
    const composition = spec.compositionId;
    const statement = composition === "StatementCard";
    const underline = composition === "UnderlineCard";
    if (typeof edit.theme === "string") {
      // 只有受支持的引文类卡能改主题：空串 = 清掉显式主题，回到「跟随全局 CARD_THEME」；非法取值原样忽略
      if (statement || underline) {
        const raw = edit.theme.trim().toLowerCase();
        if (!raw) delete spec.theme;
        else if (raw === "dark" || raw === "paper") spec.theme = raw;
      }
    }
    if (typeof edit.title === "string") {
      const titleMax = underline
        ? MAX_UNDERLINE_TITLE
        : statement || composition === "PersonCard" || composition === "PersonCardHero"
          ? 18
          : 14;
      const title = cleanCardText(edit.title, titleMax);
      if (title) {
        spec.title = title;
        if (!underline && spec.emphasis && !title.includes(spec.emphasis)) {
          spec.emphasis = undefined;
          // 强调词不再命中标题只清 emphasis；annotation 是用户选过的标注样式，保留下来，
          // 等重新框定命中标题的强调词后继续生效（渲染端在无 emphasis 时本就不画标注）。
        }
      }
    }

    if (statement) {
      if (typeof edit.annotation === "string") {
        const raw = edit.annotation.trim().toLowerCase();
        // 空串 = 清掉显式标注（回到缺省 underline）
        if (!raw) delete spec.annotation;
        else if (raw === "underline" || raw === "circle" || raw === "strike") {
          // 合法取值原样记下；渲染时只有 emphasis 命中标题才会画，缺省 underline 不写也等价
          spec.annotation = raw;
        }
      }
      if (typeof edit.subtitle === "string") {
        spec.subtitle = cleanCardText(edit.subtitle, MAX_STATEMENT_SUBTITLE) || undefined;
      }
      if (typeof edit.emphasis === "string") {
        const emphasis = edit.emphasis.trim();
        const length = Array.from(emphasis).length;
        spec.emphasis =
          emphasis && length >= 2 && length <= MAX_STATEMENT_EMPHASIS && (spec.title ?? "").includes(emphasis)
            ? emphasis
            : undefined;
        // 强调词无效 / 被清掉时同样保留 annotation（见标题分支说明），只让渲染端暂时不画。
      }
    }

    if (composition === "WheelCard") {
      if (Array.isArray(edit.items) || typeof edit.items === "string") {
        // 与草稿校验 / 渲染侧 parseWheelItems 同一套切分与清洗规则
        const items = parseWheelItems(edit.items);
        // 新候选数量合法才采纳；答案（第一项）与其它字段保持
        if (items.length >= MIN_WHEEL_ITEMS && spec.wheel) spec.wheel = { ...spec.wheel, items };
      }
      if (typeof edit.note === "string") {
        const note = cleanCardText(edit.note, MAX_WHEEL_NOTE);
        if (spec.wheel) {
          if (note) spec.wheel = { ...spec.wheel, note };
          else {
            // 清掉揭晓句但保留候选
            spec.wheel = { items: spec.wheel.items };
          }
        }
      }
    }

    if (underline) {
      if (typeof edit.passage === "string") {
        /*
         * 手工编辑与 underlineSceneSpec 校验同一套摘录清洗：压空白 → 保留句末标点 / 去掉吊着的逗号 →
         * 按正文字数（标点不占）在标点处截断，不补省略号、不硬切在半个字上。
         * 清洗后为空或不足 8 个正文字时保留旧摘录（与重点词无效时保留旧值一致）。
         */
        const nextPassage = fitUnderlinePassage(edit.passage.replace(/\s+/g, " "));
        if (nextPassage) spec.passage = nextPassage;
      }
      if (typeof edit.emphasis === "string") {
        const next = edit.emphasis.trim();
        const length = normalize(next).length;
        // 与校验同一规则：去标点比对，取回摘录里的原文写法（带标点）
        const span =
          next && length >= 2 && length <= MAX_UNDERLINE_EMPHASIS ? groundedSpan(spec.passage ?? "", next) : null;
        spec.emphasis = span
          ? Array.from(spec.passage ?? "")
              .slice(span.start, span.end)
              .join("")
          : undefined;
      } else if (spec.emphasis && !groundedSpan(spec.passage ?? "", spec.emphasis)) {
        spec.emphasis = undefined;
      }
    }

    if (composition === "StatCard" && spec.stat && edit.stat && typeof edit.stat === "object") {
      if (typeof edit.stat.value === "string") {
        const value = cleanCardText(edit.stat.value, 10);
        if (value) spec.stat.value = value;
      }
      if (typeof edit.stat.caption === "string") {
        spec.stat.caption = cleanCardText(edit.stat.caption, 22);
      }
      if (typeof edit.stat.note === "string") {
        spec.stat.note = cleanCardText(edit.stat.note, 22) || undefined;
      }
      if (typeof edit.stat.chart === "string") {
        const raw = edit.stat.chart.trim().toLowerCase();
        // 空串 = 清掉显式图表（回到柱状）；饼图 ≥1 个正数点即可（单点 = 占 100% 的整圆，渲染侧支持），
        // 折线至少 2 个正数点（单点没有趋势可画）；点数不够就清掉（与校验 / 渲染口径一致）
        if (!raw) delete spec.stat.chart;
        else if (raw === "line" || raw === "pie") {
          const points = spec.stat.chart?.points ?? spec.stat.bars ?? [];
          const minPoints = raw === "pie" ? 1 : 2;
          const usable = points.filter((p) => p && Number.isFinite(p.value) && p.value > 0).length >= minPoints;
          if (usable)
            spec.stat.chart = { kind: raw, ...(spec.stat.chart?.points ? { points: spec.stat.chart.points } : {}) };
          else delete spec.stat.chart;
        }
      }
    }

    if ((composition === "CompareCard" || composition === "CompareCardStacked") && spec.compare && edit.compare) {
      editCompareSide(spec.compare.left, edit.compare.left);
      editCompareSide(spec.compare.right, edit.compare.right);
    }

    if (composition === "TimelineCard" && Array.isArray(edit.timeline) && spec.timeline) {
      spec.timeline = spec.timeline.map((node, index) => {
        const item = edit.timeline?.[index];
        if (!node || !item || typeof item !== "object") return node;
        const next = { ...node };
        if (typeof item.time === "string") {
          const time = cleanCardText(item.time, 10);
          if (time) next.time = time;
        }
        if (typeof item.text === "string") {
          const text = cleanCardText(item.text, 16);
          if (text) next.text = text;
        }
        return next;
      });
    }

    editBeatTexts(spec.beats, edit.beats);

    if ((composition === "PersonCard" || composition === "PersonCardHero") && edit) {
      if (typeof edit.role === "string") {
        const role = cleanCardText(edit.role, 22);
        if (role) spec.role = role;
      }
      if (typeof edit.line === "string") {
        const line = cleanCardText(edit.line, 24);
        if (line) spec.line = line;
      }
    }
  }
  return { ...plan, scenes };
}

export type SceneStructureOp =
  | { action: "split"; index: number; atSentence: number }
  | { action: "merge"; index: number }
  | { action: "delete"; index: number };

function reindexScenes(paragraph: number, scenes: ScenePlanScene[]): ScenePlanScene[] {
  return scenes.map((scene, index) => ({
    ...scene,
    spec: { ...cloneSpec(scene.spec), id: `scene-${paragraph}-${index}` },
  }));
}

/**
 * 调整分镜结构：拆分 / 与下一场合并 / 删除（句子并入相邻场景）。
 * 操作后句子区间保持连续覆盖，场景 id 重新编号；不合法的操作原样返回（调用方据此报错）。
 */
export function applySceneStructure(plan: ParagraphScenePlan, op: SceneStructureOp): ParagraphScenePlan {
  if (!op || !Number.isInteger(op.index) || op.index < 0 || op.index >= plan.scenes.length) return plan;
  const paragraph = plan.scenes[0]?.spec.paragraph ?? 1;
  const scenes = plan.scenes.map((scene) => ({ ...scene, spec: cloneSpec(scene.spec) }));

  if (op.action === "split") {
    const scene = scenes[op.index];
    if (!scene) return plan;
    const at = Math.round(Number(op.atSentence));
    if (!Number.isFinite(at) || at <= scene.fromSentence || at > scene.toSentence) return plan;
    const left: ScenePlanScene = { ...scene, toSentence: at - 1, spec: cloneSpec(scene.spec) };
    const right: ScenePlanScene = { ...scene, fromSentence: at, spec: cloneSpec(scene.spec) };
    scenes.splice(op.index, 1, left, right);
    return { scenes: reindexScenes(paragraph, scenes) };
  }

  if (op.action === "merge") {
    const current = scenes[op.index];
    const next = scenes[op.index + 1];
    if (!current || !next) return plan;
    const merged: ScenePlanScene = {
      ...current,
      toSentence: Math.max(current.toSentence, next.toSentence),
      spec: cloneSpec(current.spec),
    };
    scenes.splice(op.index, 2, merged);
    return { scenes: reindexScenes(paragraph, scenes) };
  }

  if (op.action === "delete") {
    if (scenes.length <= 1) return plan;
    const removed = scenes[op.index];
    if (!removed) return plan;
    if (op.index > 0) {
      const prev = scenes[op.index - 1] as ScenePlanScene;
      prev.toSentence = Math.max(prev.toSentence, removed.toSentence);
    } else {
      const next = scenes[1] as ScenePlanScene;
      next.fromSentence = 0;
    }
    scenes.splice(op.index, 1);
    return { scenes: reindexScenes(paragraph, scenes) };
  }

  return plan;
}

/** 只重生成一个场景：把它覆盖的几句台词单独交给模型，保留原句子区间与场景 id */
export async function generateSceneSpecForRange(
  ctx: TaskContext,
  paragraph: number,
  description: string,
  sentences: SceneSentenceInput[],
  accent: string,
  palette: string[],
  template?: string,
  /** 全局 CARD_THEME 解析后的缺省主题；不传按 dark */
  defaultTheme?: string,
  /** 跨段衔接状态；重做整段分镜时传入，重做单个场景可不传 */
  carry?: SceneCarryContext,
): Promise<CardSpec | null> {
  if (sentences.length === 0) return null;
  const prompts = loadScenePrompt();
  const body = sentences.map((sentence) => sentence.text).join("");
  const fixed = template
    ? `\n硬性要求：只输出 1 个场景，template 必须是 ${template}，覆盖第 1 到第 ${sentences.length} 句。`
    : "";
  /*
   * 指定模板时模板是硬性要求，不能再要求「第一场避开上一场的模板」：
   * 两者冲突时以指定的模板为准，仍保留已用标题的避重。
   */
  const effectiveCarry = template && carry?.previous?.template === template ? { ...carry, previous: undefined } : carry;
  const prompt =
    applyPromptVars(prompts.user, {
      CONTENT: description || body,
      BODY: body,
      SENTENCES: sentencesPrompt(sentences),
      SENTENCE_COUNT: String(sentences.length),
      SCENE_RANGE: "1",
      DURATION: sentences.reduce((sum, sentence) => sum + (sentence.duration ?? 0), 0).toFixed(1),
      CARRY_CONTEXT: sceneCarryPrompt(effectiveCarry ?? { usedTitles: [] }),
    }) + fixed;

  const text = await chat(prompts.system, prompt, { json: true, temperature: 0.6, signal: ctx.signal });
  const json = extractJsonObject(text);
  if (!json) return null;
  let parsed: { scenes?: unknown };
  try {
    parsed = JSON.parse(json) as { scenes?: unknown };
  } catch {
    return null;
  }
  const plan = validateScenePlan(parsed.scenes, sentences, accent, paragraph, palette, defaultTheme);
  if (!plan) return null;
  if (template) return plan.scenes.find((scene) => scene.spec.compositionId === template)?.spec ?? null;
  return plan.scenes[0]?.spec ?? null;
}
