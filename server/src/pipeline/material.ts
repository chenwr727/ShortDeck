import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bool, loadConfig, num, numberOrZero, visualMode } from "../config.js";
import { chat, extractJsonArray, extractJsonObject } from "../services/llm.js";
import {
  MATERIAL_PROVIDERS,
  contentWordsOf,
  downloadMaterial,
  isUnusableBackdrop,
  searchMaterials,
  shortenTerms,
} from "../services/material.js";
import { loadSearchTermsPrompt, loadVideoSelectPrompt, loadVisionSelectPrompt } from "../services/prompts.js";
import type {
  AudioManifest,
  GenerateOptions,
  MaterialInfo,
  MaterialItem,
  MaterialManifest,
  MaterialProvider,
  MaterialSource,
  TaskContext,
  Transcript,
} from "../types.js";
import { userError } from "../errors.js";
import { stageText } from "../errors.js";
import { logText } from "../logs.js";
import { normalizeMaterialCards } from "../task/store.js";

const TERMS_FILE = "_terms.json";
const VIDEOS_FILE = "_videos.json";
const MAX_PAGE = 3;
/** 候选过多会干扰选片模型 */
const MAX_CANDIDATES = 60;
const MIN_CANDIDATES = 30;
const REQUEST_INTERVAL = 400;
/** 一次视觉选片最多看几张缩略图：越多越准，也越贵 */
const VISION_MAX_IMAGES = 12;
/** 新素材少于这个数就放宽到已用过的候选，避免越往后越没得选 */
const MIN_FRESH_CANDIDATES = 6;

/**
 * 单段最多尝试下载几个候选。
 *
 * 以前下载失败后会用空 used 再挑一次，全失败时会在同一批候选里无限循环：
 * 换一个失败、再换回来，任务卡十几分钟也不退出。全部失败就退设计卡。
 */
const MAX_DOWNLOAD_ATTEMPTS = 8;
/** 一个检索词至少带来这么多新候选才算有收获 */
const MIN_GAIN_PER_TERM = 3;

const SINGLE_SOURCES: MaterialProvider[] = MATERIAL_PROVIDERS.map((provider) => provider.id);

/** `both` 是两个图库合并，`all` 是全部可用来源；单个来源只返回它自己（前提是它可用） */
const SOURCE_GROUPS: Partial<Record<MaterialSource, MaterialProvider[]>> = {
  both: ["pixabay", "pexels"],
  all: SINGLE_SOURCES,
};

/** 选中的来源里真正可用的那些：有密钥，或本身免密钥（NASA） */
export function materialSourcesFor(
  source: MaterialSource,
  hasKey: (source: MaterialProvider) => boolean,
): MaterialProvider[] {
  const group = SOURCE_GROUPS[source] ?? [source as MaterialProvider];
  return SINGLE_SOURCES.filter((candidate) => group.includes(candidate) && hasKey(candidate));
}

function sourceLabel(source: MaterialProvider): string {
  if (source === "pexels") return "Pexels";
  if (source === "nasa") return "NASA";
  return "Pixabay";
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("已取消", "AbortError"));
      },
      { once: true },
    );
  });
}

/** 收集 id → 检索词，缺的段由调用方补问 */
function parseTermsMap(answer: string): Map<number, string[]> {
  const out = new Map<number, string[]>();

  const collect = (rows: unknown[]): void => {
    rows.forEach((row, index) => {
      const item = row as Record<string, unknown> | null;
      if (!item || typeof item !== "object") return;
      const raw = item.search_terms ?? item.terms ?? item.keywords;
      if (!Array.isArray(raw)) return;
      const terms = raw.map((t) => String(t).trim()).filter(Boolean);
      if (terms.length === 0) return;

      const id = Number(item.id);
      const key = Number.isFinite(id) && id > 0 ? id : index + 1;
      if ((out.get(key)?.length ?? 0) >= 5) return;
      out.set(key, terms);
    });
  };

  const arrayText = extractJsonArray(answer);
  if (arrayText) {
    try {
      const list = JSON.parse(arrayText) as unknown;
      if (Array.isArray(list)) collect(list);
    } catch {
      // 再试对象包裹的形式
    }
  }

  const objectText = extractJsonObject(answer);
  if (objectText) {
    try {
      const data = JSON.parse(objectText) as Record<string, unknown>;
      if (Array.isArray(data.search_terms ?? data.terms)) collect([data]);
      for (const key of ["search_terms", "data", "results", "items", "paragraphs"]) {
        const value = data[key];
        if (Array.isArray(value) && value.some((row) => row && typeof row === "object")) collect(value);
      }
    } catch {
      // 解析失败视为没拿到
    }
  }

  return out;
}

/** 兜底：从台词取几个短语 */
function fallbackTerms(content: string): string[] {
  const phrases = content
    .replace(/[A-Za-z0-9]+/g, " ")
    .split(/[，。！？；：、\s\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2)
    .sort((a, b) => b.length - a.length)
    .slice(0, 5);
  return phrases.length > 0 ? phrases : [content.slice(0, 12) || "video"];
}

/** 每段生成 5 个检索词，落盘 _terms.json；画幅和时长必须告诉模型，竖屏任务要让 `vertical` 进词 */
async function generateTerms(ctx: TaskContext, transcript: Transcript, audio?: AudioManifest): Promise<string[][]> {
  const file = path.join(ctx.workspace, TERMS_FILE);
  const prompt = loadSearchTermsPrompt();
  // 检索词带提示词指纹：规则改了之后旧的 _terms.json 必须作废重生成
  const promptStamp = termsPromptStamp();
  if (fs.existsSync(file)) {
    try {
      const cached = JSON.parse(fs.readFileSync(file, "utf-8")) as { prompt?: string; terms?: string[][] } | string[][];
      if (!Array.isArray(cached) && cached.prompt === promptStamp && Array.isArray(cached.terms)) {
        ctx.log(logText("reuseTerms"));
        return cached.terms;
      }
    } catch {
      // 坏文件按过期处理
    }
    ctx.log(logText("termsPromptUpdated"), "warn");
  }

  const portrait = ctx.options.height > ctx.options.width;
  const payload = transcript.paragraphs.map((paragraph, index) => ({
    id: index + 1,
    content: paragraph.dialogues.map((d) => `${d.speaker}：${d.contents.join("")}`).join("\n"),
    // 这段配音多长：词要能让模型判断「一条素材够不够铺满」
    seconds: Math.round((audio?.paragraphs[index]?.duration ?? 0) * 10) / 10,
  }));

  /** 画幅上下文的开场白，拼在提示词前面 */
  const frameBrief = portrait
    ? [
        "本次成片是【竖屏 9:16】。",
        "图库检索时 `vertical`（或 vertical video）是画幅筛选词，不是普通关键词 —— 把它放进检索词能显著提高竖屏命中率，",
        "所以每个检索词都应以 `vertical` 开头，后面再接具体画面主体。",
        "例如：`vertical press conference`、`vertical stock chart`、`vertical businessman`。",
      ].join("\n")
    : [
        "本次成片是【横屏 16:9】。",
        "图库横屏素材本来就是多数，不需要额外加画幅词，直接写具体画面即可。",
        "例如：`press conference`、`stock chart close up`、`businessman walking`。",
      ].join("\n");

  const fullPrompt = `${frameBrief}\n\n${prompt}`;

  const collected = new Map<number, string[]>();

  // 整批问一次会漏段：json_object 模式会截断长数组，所以直接让模型输出裸数组再自己抽 JSON
  const covered = () => payload.filter((item) => (collected.get(item.id)?.length ?? 0) >= 5).length;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (covered() >= Math.ceil(payload.length * 0.5)) break;
    const answer = await chat(fullPrompt, JSON.stringify(payload), {
      signal: ctx.signal,
      temperature: attempt === 1 ? 0.6 : 0.3,
      maxTokens: 4096,
    });
    for (const [id, terms] of parseTermsMap(answer)) {
      if ((collected.get(id)?.length ?? 0) < 5) collected.set(id, terms);
    }
    const done = covered();
    if (done < payload.length) {
      ctx.log(
        logText("termsPartial", {
          done,
          total: payload.length,
          action:
            attempt < 3
              ? { zh: "整批重试", en: "retrying the whole batch" }
              : { zh: "改为逐段补问", en: "asking section by section" },
        }),
        "warn",
      );
    }
  }

  // 缺的段逐段补问
  const missing = payload.filter((item) => (collected.get(item.id)?.length ?? 0) < 5);
  for (const item of missing) {
    if (ctx.signal.aborted) throw new DOMException("已取消", "AbortError");
    const answer = await chat(fullPrompt, JSON.stringify([item]), {
      signal: ctx.signal,
      temperature: 0.6,
      maxTokens: 4096,
    });
    // 单段提问时 id 可能是 1，也可能是真实段号
    const parsed = parseTermsMap(answer);
    const found = parsed.get(1) ?? parsed.get(item.id);
    if (found) collected.set(item.id, found);
  }

  const terms = payload.map((item) => {
    const got = collected.get(item.id);
    if (got && got.length > 0) return fitOrientation(got.slice(0, 5), portrait);
    ctx.log(logText("noEnglishTerms", { n: item.id }), "warn");
    return fallbackTerms(item.content);
  });

  fs.writeFileSync(file, JSON.stringify({ prompt: promptStamp, terms }, null, 2), "utf-8");
  const sample = terms[0]?.[0] ?? "";
  ctx.log(logText("termsReady", { n: terms.length, k: terms[0]?.length ?? 0, sample }));
  return terms;
}

/** 兜底纠正画幅词与词长：横屏最多留 4 个词，竖屏固定 `vertical` + 2 个实义词 */
export function fitOrientation(terms: string[], portrait: boolean): string[] {
  return terms.map((term) => {
    const words = term
      .toLowerCase()
      .replace(/\bvertical\b/gi, " ")
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) return term;

    if (!portrait) {
      // 横屏：去掉 vertical，最多留 4 个词
      return words.slice(0, 4).join(" ");
    }

    // 竖屏：vertical + 最多 2 个实义词 = 3 个单词；提示词要求中心词在前、修饰在后
    return ["vertical", ...words.slice(0, 2)].join(" ");
  });
}

interface SelectOutcome {
  item: MaterialInfo | null;
  /** 视觉选片**永久**不可用（模型不支持图片输入）；只有这种情况才该关掉后续所有段的看图 */
  visionUnsupported: boolean;
}

/** 判断视觉选片失败是不是「这个模型根本看不了图」 */
export function isVisionUnsupported(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return [
    "does not support image",
    "image input",
    "vision",
    "multimodal",
    "invalid content type",
    "image_url",
    "unsupported media",
  ].some((needle) => message.includes(needle));
}

/** 旧 _videos.json 与 Pexels（无标签）都没有 relevance，按贴合处理 */
function relevanceOf(item: MaterialInfo): number {
  return item.relevance ?? 2;
}

/** 去掉零相关素材，全被滤掉时退回原列表 */
function relevantOnly(list: MaterialInfo[]): MaterialInfo[] {
  const kept = list.filter((c) => relevanceOf(c) > 0);
  return kept.length > 0 ? kept : list;
}

/**
 * 每段实际能切出几个镜头：镜头数不能超过句数。
 * 合成阶段按句子边界切镜，句子不够时多下载的素材根本用不上。
 */
export function effectiveShots(shots: number, sentenceCount: number): number {
  return Math.max(1, Math.min(Math.floor(shots) || 1, Math.floor(sentenceCount) || 1));
}

/**
 * 单个镜头的目标时长（秒）。
 *
 * 多镜头段落里，一条素材只需要铺满自己那一镜，不再要求覆盖整段配音；
 * 选片门槛、循环判断、给选片模型的目标时长都按它算。
 * 单镜头时整段就是 1 镜，等价于原来的整段时长。
 */
export function shotTargetSeconds(audioLength: number, shots: number, sentenceCount: number): number {
  if (!(audioLength > 0)) return 0;
  return audioLength / effectiveShots(shots, sentenceCount);
}

/** 排给视觉模型的候选顺序：相关性最重，其次画幅、时长、真实拍摄 */
function visionScore(item: MaterialInfo, targetRatio: number, shotSeconds: number): number {
  const ratio = item.height > 0 ? item.width / item.height : 0;
  let score = relevanceOf(item) * 4;
  if (ratio > 0 && Math.abs(ratio - targetRatio) / targetRatio <= 0.2) score += 3;
  if (item.duration >= shotSeconds) score += 2;
  if (!item.isAiGenerated) score += 1;
  return score;
}

/** 按模型给的顺序取第一个时长够的，否则退而取第一个可用画面 */
function takeFromOrdered(ordered: MaterialInfo[], ids: unknown[], shotSeconds: number): MaterialInfo | null {
  let fallback: MaterialInfo | null = null;
  for (const raw of ids) {
    const item = ordered[Number(raw) - 1];
    if (!item) continue;
    if (item.duration >= shotSeconds) return item;
    fallback ??= item;
  }
  return fallback;
}

/** 看缩略图选片；Pexels 不返回 tags，纯文本选片等于盲选。图片顺序与候选 id 一一对应 */
async function visionSelect(
  ctx: TaskContext,
  content: string,
  candidates: MaterialInfo[],
  shotSeconds: number,
): Promise<MaterialInfo | null> {
  const usable = candidates.filter((c) => Boolean(c.imageUrl));
  if (usable.length < 3) return null;

  const targetRatio = ctx.options.width / ctx.options.height;
  // 有贴合的候选时，不把看图的额度浪费在跑题素材上；连贴切的都不够 3 张才退一档
  const exact = tierOf(usable, 2);
  const pool = exact.length >= 3 ? exact : relevantOnly(usable);
  const ordered = [...pool]
    .sort((a, b) => visionScore(b, targetRatio, shotSeconds) - visionScore(a, targetRatio, shotSeconds))
    .slice(0, VISION_MAX_IMAGES);

  const payload = {
    content,
    // 每镜需要铺满的秒数：整段会切成多个镜头，每个镜头单独选素材
    target_duration: Number(shotSeconds.toFixed(1)),
    candidates: ordered.map((item, index) => ({
      id: index + 1,
      orientation: item.width >= item.height ? "横屏" : "竖屏",
      duration: item.duration,
      tags: item.tags.slice(0, 80),
    })),
  };

  const answer = await chat(loadVisionSelectPrompt(), JSON.stringify(payload), {
    json: true,
    signal: ctx.signal,
    temperature: 0.2,
    images: ordered.map((item) => item.imageUrl),
    timeoutMs: 240_000,
    // 模型不支持图片时重试没有意义，直接降级到标签选片
    retries: 0,
  });

  const json = extractJsonObject(answer);
  if (!json) throw userError("visionSelectShape", 500);

  const data = JSON.parse(json) as { selected_ids?: unknown };
  const ids = Array.isArray(data.selected_ids) ? data.selected_ids : [];
  const picked = takeFromOrdered(ordered, ids, shotSeconds);
  if (!picked) return null;

  ctx.log(
    logText("visionPicked", {
      n: ordered.length,
      label: picked.tags || picked.id,
      sec: picked.duration,
      w: picked.width,
      h: picked.height,
    }),
  );
  return picked;
}

/** 让模型挑选语义最贴合的候选：先看图，看图不可用时退回标签文本；`visionUnsupported` 只表示模型不支持图片 */
async function aiSelect(
  ctx: TaskContext,
  content: string,
  candidates: MaterialInfo[],
  shotSeconds: number,
  allowVision: boolean,
): Promise<SelectOutcome> {
  if (candidates.length === 0) return { item: null, visionUnsupported: false };

  if (allowVision) {
    try {
      const picked = await visionSelect(ctx, content, candidates, shotSeconds);
      if (picked) return { item: picked, visionUnsupported: false };
      ctx.log(logText("visionNoPick"), "warn");
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      const unsupported = isVisionUnsupported(error);
      const reason = error instanceof Error ? error.message : String(error);
      ctx.log(unsupported ? logText("visionUnsupported", { reason }) : logText("visionFailed", { reason }), "warn");
      return { item: null, visionUnsupported: unsupported };
    }
  }

  try {
    const prompt = loadVideoSelectPrompt();
    const targetRatio = ctx.options.width / ctx.options.height;
    const payload = {
      content,
      // 每镜需要铺满的秒数，口径与视觉选片一致
      target_duration: Number(shotSeconds.toFixed(1)),
      candidates: candidates.map((c, index) => ({
        id: index + 1,
        tags: c.tags.slice(0, 120),
        duration: c.duration,
        views: c.views,
        is_ai_generated: c.isAiGenerated,
        orientation: Math.abs(c.width / c.height - targetRatio) / targetRatio <= 0.35 ? "竖屏" : "横屏",
        // 0 表示标签与检索词完全不沾边，多为图库的模糊匹配结果
        relevance: relevanceOf(c),
      })),
    };
    const answer = await chat(prompt, JSON.stringify(payload), { json: true, signal: ctx.signal, temperature: 0.3 });
    const json = extractJsonObject(answer);
    if (!json) return { item: null, visionUnsupported: false };

    const data = JSON.parse(json) as { selected_ids?: unknown };
    const ids = Array.isArray(data.selected_ids) ? data.selected_ids : [];
    const picked = takeFromOrdered(candidates, ids, shotSeconds);
    if (picked) return { item: picked, visionUnsupported: false };
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    ctx.log(logText("aiSelectFailed", { reason: error instanceof Error ? error.message : String(error) }), "warn");
  }
  return { item: null, visionUnsupported: false };
}

/** 选中的素材与它是否需要循环铺满；导出供单测覆盖选片口径 */
export interface PickedMaterial {
  item: MaterialInfo;
  /** 素材短于配音，合成时循环铺满 */
  loop: boolean;
}

interface TieredPick {
  picked: PickedMaterial;
  /** 命中时用的是哪一档：2 贴切，1 只蒙对通用词 */
  floor: number;
}

/** 优先够长且最短的，否则取最长的。`audioLength` 是要铺满的秒数：多镜头时传单镜头的目标时长 */
export function pickForSegment(
  candidates: MaterialInfo[],
  audioLength: number,
  used: Set<string>,
): PickedMaterial | null {
  const fresh = candidates.filter((c) => !used.has(c.url));
  if (fresh.length === 0) return null;

  const enough = strongestOnly(fresh.filter((c) => c.duration >= audioLength));
  if (enough.length > 0) {
    return { item: enough.reduce((best, current) => (current.duration < best.duration ? current : best)), loop: false };
  }

  // 都不够长时退而求其次：命中强度最高的那批里取最长的
  const longest = strongestOnly(fresh).reduce((best, current) => (current.duration > best.duration ? current : best));
  return { item: longest, loop: true };
}

/** 只留命中强度最高的那批；强度相同就都留着，交给时长去挑 */
function strongestOnly(list: MaterialInfo[]): MaterialInfo[] {
  if (list.length === 0) return [];
  // 没 hits 的是 Pexels：它没有标签命中分，不能拿去和有标签的 Pixabay 比
  const scored = list.filter((c) => c.hits !== undefined);
  if (scored.length === 0) return list;
  const top = Math.max(...scored.map((c) => c.hits ?? 0));
  return list.filter((c) => c.hits === undefined || c.hits === top);
}

/** 先按贴合度分两档挑（2 分优先，1 分次之），零相关一律不用；挑不到返回 null 让上层退回设计卡 */
function chooseMaterial(
  preferred: MaterialInfo[],
  fallback: MaterialInfo[],
  audioLength: number,
  used: Set<string>,
): TieredPick | null {
  for (const floor of [2, 1]) {
    const picked =
      pickForSegment(tierOf(preferred, floor), audioLength, used) ??
      pickForSegment(tierOf(fallback, floor), audioLength, used);
    if (picked) return { picked, floor };
  }
  return null;
}

/** 按贴合度下限取候选档位 */
function tierOf(list: MaterialInfo[], floor: number): MaterialInfo[] {
  return list.filter((c) => relevanceOf(c) >= floor);
}

/** 排除已用过的素材 */
function fromAiPick(item: MaterialInfo, audioLength: number, used: Set<string>): PickedMaterial | null {
  if (used.has(item.url)) return null;
  return { item, loop: item.duration < audioLength };
}

/** 画幅与成片接近，避免大幅裁切 */
function isAspectClose(item: MaterialInfo, width: number, height: number): boolean {
  const target = width / height;
  const ratio = item.width / item.height;
  return Math.abs(ratio - target) / target <= 0.35;
}

/** 检索词提示词指纹：改了 material.json 里的规则，旧素材清单必须作废 */
function termsPromptStamp(): string {
  return createHash("sha1").update(loadSearchTermsPrompt()).digest("hex").slice(0, 12);
}

/**
 * 相关性判定规则的版本号；改 `relevanceOf` 的判定口径时手动加一，
 * 否则旧分数会被当成有效缓存复用。
 *
 * v9：同形异义词（auto plant / 植物 plant）加语境校验。
 */
const RELEVANCE_RULE_VERSION = 9;

/**
 * 选片时长口径的版本号：从「整段配音」改成「单个镜头」后，
 * 旧清单里按整段挑出来的素材不一定适配切镜后的每镜时长，必须重新匹配。
 */
const SHOT_PICK_RULE_VERSION = 1;

/** 来源、画幅、时长门槛、选片方式、镜头数、检索词与相关性规则任一变化都要重新匹配 */
function materialSignature(
  options: GenerateOptions,
  minDuration: number,
  vision: boolean,
  shots: number,
  termsStamp: string,
  visual: string,
): string {
  return JSON.stringify([
    options.materialSource,
    options.width,
    options.height,
    minDuration,
    vision,
    RELEVANCE_RULE_VERSION,
    SHOT_PICK_RULE_VERSION,
    shots,
    termsStamp,
    visual,
  ]);
}

/** 没素材的占位项，合成阶段会换成设计卡 */
function fallbackItem(paragraph: number, searchTerms: string[]): MaterialItem {
  return {
    id: 0,
    url: "",
    duration: 0,
    width: 0,
    height: 0,
    tags: "",
    views: 0,
    isAiGenerated: false,
    imageUrl: "",
    videoPath: "",
    paragraph,
    searchTerms,
    fallback: true,
  };
}

/** 素材清单落盘 */
export function saveMaterialManifest(workspace: string, manifest: MaterialManifest): void {
  fs.writeFileSync(path.join(workspace, VIDEOS_FILE), JSON.stringify(manifest, null, 2), "utf-8");
}

/** 按检索词抓候选素材 */
export async function searchCandidates(
  ctx: TaskContext,
  terms: string[],
  used: Set<string> = new Set(),
): Promise<MaterialInfo[]> {
  const cfg = loadConfig();
  const requiresKey = (source: MaterialProvider) =>
    MATERIAL_PROVIDERS.find((provider) => provider.id === source)?.requiresKey ?? true;
  const keyOf = (source: MaterialProvider) =>
    source === "pexels" ? cfg.PEXELS_API_KEY : source === "pixabay" ? cfg.PIXABAY_API_KEY : "";
  const hasKey = (source: MaterialProvider) => !requiresKey(source) || Boolean(keyOf(source));
  const sources = materialSourcesFor(ctx.options.materialSource, hasKey);
  if (sources.length === 0) {
    const selected = SOURCE_GROUPS[ctx.options.materialSource] ?? [ctx.options.materialSource as MaterialProvider];
    const missing = SINGLE_SOURCES.filter((source) => selected.includes(source) && requiresKey(source));
    const key = missing.map((source) => (source === "pexels" ? "PEXELS_API_KEY" : "PIXABAY_API_KEY")).join(" / ");
    throw userError("noStockKey", 500, { key });
  }
  // 多源组合里没配密钥的图库只提示一句，其余来源照常检索
  const selectedGroup = SOURCE_GROUPS[ctx.options.materialSource];
  if (selectedGroup) {
    for (const missing of selectedGroup.filter((source) => !sources.includes(source))) {
      ctx.log(logText("sourceSkipped", { source: sourceLabel(missing) }), "warn");
    }
  }

  const candidates: MaterialInfo[] = [];
  const seen = new Set<string>();
  const requested = new Set<string>();
  /** 当不了底而被扔掉的条数，收尾时写进日志让用户知道过滤确实在工作 */
  let blocked = 0;

  /** 返回本次真正新增的候选数，用来判断这次检索有没有收获 */
  const fetchPage = async (term: string, page: number, only?: MaterialProvider): Promise<number> => {
    const querySources = only ? [only] : sources;
    // 补源时只查新源，别把已经查过的 Pixabay 再打一遍
    const key = `${querySources.join(",")}#${term}#${page}`;
    if (requested.has(key)) return 0;
    requested.add(key);

    const found = (
      await Promise.all(
        querySources.map(async (source) => {
          try {
            return await searchMaterials(source, term, {
              apiKey: keyOf(source),
              width: ctx.options.width,
              height: ctx.options.height,
              minDuration: num(cfg.MATERIAL_MIN_DURATION, 10),
              page,
            });
          } catch (error) {
            if (ctx.signal.aborted) throw error;
            // 单源任务仍按原来的方式失败；双源时一个挂了还有另一个
            if (sources.length === 1) throw error;
            const reason = error instanceof Error ? error.message : String(error);
            ctx.log(logText("sourceFailed", { source: sourceLabel(source), reason }), "warn");
            return [];
          }
        }),
      )
    ).flat();

    const before = candidates.length;
    for (const item of found) {
      if (seen.has(item.url) || used.has(item.url)) continue;
      seen.add(item.url);
      // 当不了底的画面在这里就扔，不让它进候选池
      if (isUnusableBackdrop(item.tags)) {
        blocked++;
        continue;
      }
      candidates.push(item);
    }
    return candidates.length - before;
  };

  /** 没有贴切结果时用更短的两词短语重搜，判据是「有没有 2 分候选」而不是「有没有结果」 */
  const searchTerm = async (term: string): Promise<void> => {
    const before = candidates.length;
    await fetchPage(term, 1);
    const got = candidates.slice(before);
    // Pexels 无标签，relevance 默认 2；它不能证明「这个词已经搜准了」
    if (got.some((c) => Boolean(c.tags) && relevanceOf(c) === 2)) return;

    for (const short of shortenTerms(term)) {
      ctx.log(logText("termFallback", { term, short }), "warn");
      if ((await fetchPage(short, 1)) === 0) continue;

      // 有收获时清掉这批低分候选，别让猫和壁炉挤占候选池
      const weak = new Set(got.filter((c) => relevanceOf(c) < 2).map((c) => c.url));
      for (let i = candidates.length - 1; i >= 0; i--) {
        if (weak.has(candidates[i]!.url)) candidates.splice(i, 1);
      }
      return;
    }
  };

  // 截断前按贴合度重排，别让后搜到的贴切素材被前一批挤掉
  const take = (): MaterialInfo[] => {
    if (blocked > 0) ctx.log(logText("unusableSkipped", { n: blocked }), "warn");
    return [...candidates].sort((a, b) => relevanceOf(b) - relevanceOf(a)).slice(0, MAX_CANDIDATES);
  };

  // 逐个词搜，连续两个词没带来新候选就说明这组词到头了
  let barren = 0;
  for (const term of terms) {
    if (ctx.signal.aborted) throw new DOMException("已取消", "AbortError");
    if (candidates.length >= MAX_CANDIDATES) return take();

    const before = candidates.length;
    await searchTerm(term);
    const gained = candidates.length - before;

    barren = gained < MIN_GAIN_PER_TERM ? barren + 1 : 0;
    if (barren >= 2) {
      ctx.log(logText("noNewCandidates", { n: candidates.length }), "warn");
      break;
    }

    await sleep(REQUEST_INTERVAL, ctx.signal);
  }

  // 单源候选不足时补另一个图库：43 秒段落只有 3 个候选时，模型没得选。
  // 只补需要密钥的图库，且显式选了 NASA 时不自动混入其它来源 —— 用户选它是为了公共领域素材。
  if (
    !SOURCE_GROUPS[ctx.options.materialSource] &&
    ctx.options.materialSource !== "nasa" &&
    candidates.length < MIN_CANDIDATES
  ) {
    const other = SINGLE_SOURCES.find((source) => source !== "nasa" && !sources.includes(source) && hasKey(source));
    if (other) {
      sources.push(other);
      ctx.log(logText("sourceSupplement", { n: candidates.length, source: sourceLabel(other) }), "info");
      for (const term of terms) {
        if (ctx.signal.aborted) throw new DOMException("已取消", "AbortError");
        if ((await fetchPage(term, 1, other)) > 0) await sleep(REQUEST_INTERVAL, ctx.signal);
      }
    }
  }

  // 第二轮：数量不足时翻页补足
  for (let page = 2; page <= MAX_PAGE && candidates.length < MIN_CANDIDATES; page++) {
    for (const term of terms) {
      if (ctx.signal.aborted) throw new DOMException("已取消", "AbortError");
      if (candidates.length >= MAX_CANDIDATES) break;
      if ((await fetchPage(term, page)) > 0) await sleep(REQUEST_INTERVAL, ctx.signal);
    }
  }

  return take();
}

/** 匹配素材，阶段收尾由调用方负责；`onItem` 在每段下载完成后立刻回调，回调异常不会中断匹配 */
export async function runMaterialStage(
  ctx: TaskContext,
  transcript: Transcript,
  audio: AudioManifest,
  onItem?: (item: MaterialItem, done: number, total: number) => void | Promise<void>,
): Promise<MaterialManifest> {
  const source = ctx.options.materialSource;
  const cfg = loadConfig();
  const mode = visualMode(cfg);
  /** 每段画面数，0/1 都按单镜头处理 */
  const shotsPerParagraph = Math.min(3, Math.max(1, Math.floor(numberOrZero(cfg.SHOTS_PER_PARAGRAPH, 2)) || 1));
  /** 没素材时是否改用设计卡，关掉则维持原来的中断行为 */
  const quoteFallback = bool(cfg.QUOTE_FALLBACK, true);
  const signature = materialSignature(
    ctx.options,
    num(cfg.MATERIAL_MIN_DURATION, 10),
    bool(cfg.VISION_SELECT, true),
    shotsPerParagraph,
    termsPromptStamp(),
    mode,
  );
  const manifestFile = path.join(ctx.workspace, VIDEOS_FILE);
  if (fs.existsSync(manifestFile)) {
    const cached = JSON.parse(fs.readFileSync(manifestFile, "utf-8")) as MaterialManifest;
    if (cached.signature === signature && Array.isArray(cached.items) && cached.items.length > 0) {
      ctx.log(logText("reuseMaterial"));
      return normalizeMaterialCards(cached);
    }
    ctx.log(logText("signatureChanged", { source }), "warn");
    fs.rmSync(manifestFile, { force: true });
  }

  ctx.markStage("material", "running");
  const used = new Set<string>();
  const items: MaterialItem[] = [];
  // 模型不支持图片输入时只失败一次，后续段落不再重试
  let allowVision = bool(cfg.VISION_SELECT, true);

  /** 上报一段的成果；通知失败不算匹配失败 */
  const report = async (item: MaterialItem): Promise<void> => {
    if (!onItem) return;
    try {
      await onItem(item, items.length, transcript.paragraphs.length);
    } catch {
      // 进度通知与素材无关，吞掉
    }
  };

  /*
   * 全 Remotion 模式：不检索、不下载任何素材，每段出一个占位项；
   * 合成阶段会用该段的信息卡整屏渲染（没有卡时退回 QuoteCard 全屏场景）。
   * 这一步只写清单，所以很快，且不需要 Pexels / Pixabay 密钥。
   */
  if (mode === "remotion") {
    ctx.log(logText("visualRemotionSkipMaterial"));
    for (let pi = 0; pi < transcript.paragraphs.length; pi++) {
      if (!transcript.paragraphs[pi]) continue;
      const item = fallbackItem(pi + 1, []);
      items.push(item);
      await report(item);
    }
    const manifest: MaterialManifest = { source, signature, items };
    saveMaterialManifest(ctx.workspace, manifest);
    return manifest;
  }

  const terms = await generateTerms(ctx, transcript, audio);

  /** 贴切素材不够、退到只蒙对通用词的候选时报一笔，方便回看检索词 */
  const warnLoose = (paragraph: number, pool: MaterialInfo[]): void => {
    const exact = pool.filter((c) => relevanceOf(c) >= 2).length;
    ctx.log(logText("loosePick", { n: paragraph, exact }), "warn");
  };

  for (let pi = 0; pi < transcript.paragraphs.length; pi++) {
    const paragraph = transcript.paragraphs[pi];
    if (!paragraph) continue;

    const paragraphTerms = terms[pi] ?? [];
    const audioParagraph = audio.paragraphs[pi];
    const audioLength = audioParagraph?.duration ?? 0;
    // 合成阶段按句子边界切镜，一句都没剩就切不出多镜头
    const sentenceCount =
      audioParagraph?.dialogues.reduce((n, dialogue) => n + dialogue.files.length, 0) ||
      paragraph.dialogues.reduce((n, dialogue) => n + dialogue.contents.length, 0);
    /** 单镜头需要铺满的时长：选片门槛、循环判断与模型提示都按它，不再按整段配音 */
    const shotSeconds = shotTargetSeconds(audioLength, shotsPerParagraph, sentenceCount);
    /** 实际能切出的镜头数：多下载的素材合成阶段用不上 */
    const shotsWanted = effectiveShots(shotsPerParagraph, sentenceCount);
    ctx.markStage("material", "running", stageText("progress", { i: pi + 1, total: transcript.paragraphs.length }));
    ctx.log(logText("matchStart", { n: pi + 1, sec: audioLength.toFixed(1), terms: paragraphTerms.join(" / ") }));

    const candidates = await searchCandidates(ctx, paragraphTerms);

    if (candidates.length === 0) {
      if (quoteFallback) {
        ctx.log(logText("noCandidatesForSection", { n: pi + 1 }), "warn");
        const placeholder = fallbackItem(pi + 1, paragraphTerms);
        items.push(placeholder);
        await report(placeholder);
        continue;
      }
      throw userError("noCandidate", 500, { n: pi + 1 });
    }

    // 已用过的素材尽量避开，但后面段落不能因此没得选，否则越往后画面越差
    const fresh = candidates.filter((c) => !used.has(c.url));
    const pool = fresh.length >= MIN_FRESH_CANDIDATES ? fresh : candidates;
    if (fresh.length < MIN_FRESH_CANDIDATES) {
      ctx.log(logText("fewCandidates", { n: pi + 1, fresh: fresh.length, total: candidates.length }), "warn");
    }

    const content = paragraph.dialogues.map((d) => `${d.speaker}：${d.contents.join("")}`).join("\n");
    const preferred = pool.filter((c) => isAspectClose(c, ctx.options.width, ctx.options.height));

    // 次档素材照用，完全跑题才出设计卡。
    // 检索词里连一个内容词都不剩时（如只有「vertical film production」），
    // 标签侧的 relevanceOf 对谁都返回 1，这个分判不了内容，不能当作可用素材。
    // 无标签素材（Pexels）的 2 分代表「交给选片模型」，不受影响。
    const tagJudged = pool.some((c) => Boolean(c.tags));
    const relevanceTrustworthy = !tagJudged || paragraphTerms.some((term) => contentWordsOf(term).length > 0);
    // 只对带标签的候选不信任；Pexels 没标签，relevance 2 本来就是「交给选片模型」
    const hasUsable = pool.some((c) => relevanceOf(c) >= 1 && (c.tags ? relevanceTrustworthy : true));
    if (!hasUsable && quoteFallback) {
      ctx.log(logText("noExactForSection", { n: pi + 1 }), "warn");
      const placeholder = fallbackItem(pi + 1, paragraphTerms);
      items.push(placeholder);
      await report(placeholder);
      continue;
    }

    // 视觉选片优先；只有「模型不支持图片」才把后续段落的看图关掉
    const selection = await aiSelect(ctx, content, pool, shotSeconds, allowVision);
    if (selection.visionUnsupported) allowVision = false;
    let picked: PickedMaterial | null = selection.item ? fromAiPick(selection.item, shotSeconds, used) : null;
    // 选片模型可能挑中跑题画面：只有 1 分时先用规则档位找贴切的，实在没有才认它的选择
    if (picked && relevanceOf(picked.item) < 2) {
      const better = chooseMaterial(preferred, pool, shotSeconds, used);
      // 规则档位现在可能是 1 分：只要比 AI 选的更贴切就顶替，别让 0 分片段混过去
      if (better && better.floor > relevanceOf(picked.item)) picked = better.picked;
      else if (better) warnLoose(pi + 1, pool);
    } else if (!picked) {
      const first = chooseMaterial(preferred, pool, shotSeconds, used);
      picked = first?.picked ?? null;
      if (first && first.floor < 2) warnLoose(pi + 1, pool);
    }
    // 全都用过时允许复用，画面重复好过中断流程
    picked ??= chooseMaterial(preferred, pool, shotSeconds, new Set())?.picked ?? null;
    if (!picked) {
      if (quoteFallback) {
        ctx.log(logText("noPickForSection", { n: pi + 1 }), "warn");
        const placeholder = fallbackItem(pi + 1, paragraphTerms);
        items.push(placeholder);
        await report(placeholder);
        continue;
      }
      throw userError("noClip", 500, { n: pi + 1 });
    }

    // 下载失败则顺延到下一个候选；同一段最多试 MAX_DOWNLOAD_ATTEMPTS 个，不能无限循环
    let videoPath: string | null = null;
    let failedCount = 0;
    const attempted = new Set<string>();
    while (picked && attempted.size < MAX_DOWNLOAD_ATTEMPTS) {
      // 候选池可能被重排过；同一个 URL 不重复试
      if (attempted.has(picked.item.url)) break;
      attempted.add(picked.item.url);

      if (picked.loop) {
        ctx.log(
          logText("loopFill", {
            n: pi + 1,
            need: shotSeconds.toFixed(1),
            have: picked.item.duration,
          }),
          "warn",
        );
      }
      try {
        videoPath = await downloadMaterial(picked.item.url, ctx.signal);
        break;
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        failedCount++;
        used.add(picked.item.url);
        ctx.log(
          logText("downloadRetry", {
            n: pi + 1,
            reason: error instanceof Error ? error.message : String(error),
          }),
          "warn",
        );
        // 只从没试过的候选里再挑；全试完就退设计卡，避免在失败候选之间打转
        picked = chooseMaterial(preferred, pool, shotSeconds, attempted)?.picked ?? null;
      }
    }

    if (!picked || !videoPath) {
      if (quoteFallback) {
        ctx.log(logText("downloadAllFailed", { n: pi + 1, tried: failedCount }), "warn");
        const placeholder = fallbackItem(pi + 1, paragraphTerms);
        items.push(placeholder);
        await report(placeholder);
        continue;
      }
      throw userError("downloadAllFailed", 500, { n: pi + 1, tried: failedCount });
    }

    const item = picked.item;
    used.add(item.url);
    ctx.log(
      logText("clipChosen", {
        n: pi + 1,
        label: item.tags || item.id,
        sec: item.duration,
        w: item.width,
        h: item.height,
      }),
    );

    // 段内补充镜头只认贴切档（2 分），宁可不补也不要跑题画面
    const shots: MaterialInfo[] = [];
    for (let k = 1; k < shotsWanted; k++) {
      const excluded = new Set([item.url, ...shots.map((s) => s.url)]);
      const extra = chooseMaterial(
        tierOf(
          preferred.filter((c) => !excluded.has(c.url)),
          2,
        ),
        tierOf(
          pool.filter((c) => !excluded.has(c.url)),
          2,
        ),
        Math.max(1, shotSeconds),
        used,
      )?.picked;
      if (!extra) break;

      try {
        const shotPath = await downloadMaterial(extra.item.url, ctx.signal);
        shots.push({ ...extra.item, videoPath: shotPath });
        used.add(extra.item.url);
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        // 补充画面下载失败不阻塞主流程
        break;
      }
    }

    const finished: MaterialItem = {
      ...item,
      videoPath,
      paragraph: pi + 1,
      searchTerms: paragraphTerms,
      shots: shots.length > 0 ? shots : undefined,
    };
    items.push(finished);
    if (shots.length > 0) {
      ctx.log(logText("shotCount", { n: pi + 1, shots: shots.length + 1 }));
    }
    // 这一段素材落地了，立刻让上层露出来，不必等整条跑完
    await report(finished);
  }

  const manifest: MaterialManifest = { source, signature, items };
  saveMaterialManifest(ctx.workspace, manifest);
  return manifest;
}
