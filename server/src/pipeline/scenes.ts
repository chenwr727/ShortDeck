import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir } from "../paths.js";
import { logText } from "../logs.js";
import { chat, extractJsonObject } from "../services/llm.js";
import { applyPromptVars, loadScenePrompt } from "../services/prompts.js";
import { lastRenderErrorMessage, renderParagraphScene } from "../services/remotion.js";
import { cleanCardText, compareTimes, draftInfoToSpec, resolveBeats, timelineTimes } from "./cards.js";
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
const MAX_FLOW_STEPS = 4;
const MAX_FLOW_TEXT = 12;
const MAX_SCENES = 4;
/** 场景比第一句提前这么久出现，让画面先于声音落位 */
export const SCENE_ENTER_LEAD_SEC = 0.12;
const MIN_SCENE_SEC = 0.8;
/** 场景交叉淡入时长；与 remotion/src/ParagraphScene.tsx 的 SCENE_OVERLAP_SEC 保持一致 */
export const SCENE_OVERLAP_SEC = 0.35;
/**
 * 场景渲染行为变化时 +1，让旧的分镜视频缓存失效。
 * v2：对比 / 时间线 / 流程卡按主体内容首次出现时刻切镜，并修正晚切时句内词时间被截断的问题。
 * v3：背景构图变体与场景入场变体。
 * v4：背景与镜头改静止构图，去掉逐帧推近/漂移/旋转，场景只做短促淡入上浮。
 * v5：首场列表/流程首条要点提前落位；全屏对比卡两栏一起到位。
 * v6：场景切换不再重叠交叉淡入，改为先淡出到背景再淡入下一场，避免文字重影。
 * v7：要点 / 流程步骤先撑开行高再淡入文字，不再裁出半截字。
 */
export const SCENE_RENDER_VERSION = 7;

/** 模型草稿字段：沿用信息卡字段名，额外支持 Statement / Flow 的字段 */
interface SceneDraft {
  template?: unknown;
  from?: unknown;
  to?: unknown;
  title?: string;
  subtitle?: string;
  emphasis?: string;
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

  return {
    id: "",
    kind: "info",
    compositionId: "StatementCard",
    paragraph: ctx.paragraph,
    title,
    subtitle: subtitle || undefined,
    emphasis: emphasis || undefined,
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

/** 单个场景草稿校验：复用信息卡校验；Statement / Flow 走独立规则 */
function validateSceneDraft(draft: SceneDraft, ctx: SceneValidateContext, ground: string): CardSpec | null {
  const template = draft.template as SceneTemplate;
  if (template === "StatementCard") return statementSceneSpec(draft, ctx, ground);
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
  const ctx: SceneValidateContext = { accent, paragraph, palette: palette.length > 0 ? palette : [accent] };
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

/** 调模型把一段台词拆成 2~4 个分镜场景；失败或全部校验不过返回 null */
export async function generateScenePlanForParagraph(
  ctx: TaskContext,
  paragraph: number,
  description: string,
  sentences: SceneSentenceInput[],
  accent: string,
  palette: string[],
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
  return validateScenePlan(parsed.scenes, sentences, accent, paragraph, palette);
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
    if (spec.subtitle) props.subtitle = spec.subtitle;

    switch (spec.compositionId) {
      case "StatementCard":
        if (spec.emphasis) props.emphasis = spec.emphasis;
        break;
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
        break;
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
  options: { seed?: number; backdrop?: SceneBackdropVariant } = {},
): Promise<{ file: string; scenes: ResolvedScene[]; backdrop: SceneBackdropVariant } | null> {
  const scenes = buildParagraphScene(plan, source.sentences, source.duration, accent);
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
    if (typeof edit.title === "string") {
      const titleMax = statement || composition === "PersonCard" || composition === "PersonCardHero" ? 18 : 14;
      const title = cleanCardText(edit.title, titleMax);
      if (title) {
        spec.title = title;
        if (spec.emphasis && !title.includes(spec.emphasis)) spec.emphasis = undefined;
      }
    }

    if (statement) {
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
): Promise<CardSpec | null> {
  if (sentences.length === 0) return null;
  const prompts = loadScenePrompt();
  const body = sentences.map((sentence) => sentence.text).join("");
  const fixed = template
    ? `\n硬性要求：只输出 1 个场景，template 必须是 ${template}，覆盖第 1 到第 ${sentences.length} 句。`
    : "";
  const prompt =
    applyPromptVars(prompts.user, {
      CONTENT: description || body,
      BODY: body,
      SENTENCES: sentencesPrompt(sentences),
      SENTENCE_COUNT: String(sentences.length),
      SCENE_RANGE: "1",
      DURATION: sentences.reduce((sum, sentence) => sum + (sentence.duration ?? 0), 0).toFixed(1),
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
  const plan = validateScenePlan(parsed.scenes, sentences, accent, paragraph, palette);
  if (!plan) return null;
  if (template) return plan.scenes.find((scene) => scene.spec.compositionId === template)?.spec ?? null;
  return plan.scenes[0]?.spec ?? null;
}
