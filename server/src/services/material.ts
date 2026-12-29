import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { cacheDir, ensureDir } from "../paths.js";
import { probeVideo } from "./probe.js";
import type { MaterialInfo, MaterialProvider, Relevance } from "../types.js";
import { userError } from "../errors.js";

export interface MaterialQuery {
  apiKey: string;
  width: number;
  height: number;
  minDuration: number;
  page: number;
}

/** 标签要和英文检索词做词面比对，必须拿英文标签 */
const PIXABAY_LANG = "en";
const PIXABAY_VIDEO_TYPE = "all";
const PEXELS_LOCALE = "zh-CN";
/** 素材缓存上限（MB），超出按最久未用淘汰 */
const CACHE_MAX_MB = Number(process.env.SHORTDECK_CACHE_MAX_MB) || 2048;

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", ...headers },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw userError("stockApiFailed", 500, { status: res.status, url: url.split("?")[0] ?? "" });
  }
  return res.json();
}

interface PixabayVideo {
  url: string;
  width: number;
  height: number;
  thumbnail?: string;
}

interface PixabayHit {
  id: number;
  duration: number;
  tags?: string;
  views?: number;
  isAiGenerated?: boolean;
  videos?: Record<string, PixabayVideo>;
}

/** 合成是 scale + crop，按裁后高度评估素材 */
function croppedHeight(width: number, height: number, targetRatio: number): number {
  if (width <= 0 || height <= 0) return 0;
  return width / height > targetRatio ? height : width / targetRatio;
}

/** 裁后高度下限：最多放大 1.5 倍 */
function minCroppedHeight(targetHeight: number): number {
  return Math.max(480, Math.round(targetHeight / 1.5));
}

/** 优先选裁后达标且最小的档位 */
function pickRendition<T extends { width: number; height: number }>(
  files: T[],
  query: MaterialQuery,
  floorOverride?: number,
): T | null {
  const targetRatio = query.width / query.height;
  const floor = floorOverride ?? minCroppedHeight(query.height);
  let enough: T | null = null;
  let enoughHeight = Number.POSITIVE_INFINITY;
  let best: T | null = null;
  let bestHeight = 0;

  for (const file of files) {
    const height = croppedHeight(file.width, file.height, targetRatio);
    if (height < floor) continue;
    if (height >= query.height) {
      if (height < enoughHeight) {
        enoughHeight = height;
        enough = file;
      }
    } else if (height > bestHeight) {
      bestHeight = height;
      best = file;
    }
  }

  return enough ?? best;
}

/** 检索词里的功能词，判断相关性时忽略 */
const STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "of",
  "in",
  "on",
  "at",
  "to",
  "for",
  "with",
  "and",
  "or",
  "close",
  "up",
  "view",
  "shot",
  "video",
  "footage",
  "background",
  "loop",
]);

/** 单独命中不足以判定相关的场景词；载体词另见 CARRIER_WORDS */
const WEAK_WORDS = new Set([
  "room",
  "rack",
  "closeup",
  "scene",
  "place",
  "area",
  "space",
  "indoor",
  "outdoor",
  "day",
  "night",
  "light",
  "dark",
  "modern",
  "abstract",
  "technology",
  "business",
  "social",
  "media",
  "ai",
  "generated",
  "design",
  "concept",
]);

/** 标签切成词，逗号内的多词标签额外拼成整词（`smart phone` → `smartphone`） */
export function tagWordsOf(tags: string): string[] {
  const words: string[] = [];
  for (const phrase of tags.toLowerCase().split(/[,，、]+/)) {
    const parts = phrase
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    words.push(...parts);
    if (parts.length >= 2) words.push(parts.join(""));
  }
  return words;
}

/** 检索词只按空格切，去掉功能词 */
function keyWordsOf(term: string): string[] {
  return term
    .toLowerCase()
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && !STOPWORDS.has(s));
}

/** 画幅词：只决定素材是竖是横，判断贴合度时必须剔掉 */
const ORIENTATION_WORDS = new Set(["vertical", "horizontal", "portrait", "landscape", "square"]);

/** 载体词：说的是画面载体而非画面内容，既不算贴合命中也不算内容词 */
const CARRIER_WORDS = new Set([
  "phone",
  "smartphone",
  "mobilephone",
  "mobile",
  "cellphone",
  "screen",
  "app",
  "application",
  "internet",
  "online",
  "camera",
  "device",
  "video",
  "footage",
  "film",
  "production",
  "documentary",
  "clapperboard",
]);

/** 检索词里的内容词：去掉功能词、画幅词与载体词；为空说明这个词判不了内容 */
export function contentWordsOf(term: string): string[] {
  return keyWordsOf(term).filter((w) => !ORIENTATION_WORDS.has(w) && !CARRIER_WORDS.has(w));
}

/** 标签侧的同形异义词，不能当作单数形式来匹配 */
const FALSE_PLURAL = new Set(["shorts"]);

/** 不能当底的画面标签：命中直接判 0 分，清单必须窄且具体 */
const UNUSABLE_TAGS = new Set([
  "greenscreen",
  "chromakey",
  "fireworks",
  "firework",
  "explosion",
  "mockup",
  "infographic",
  "diagram",
]);

/** 同时命中即判死的相邻词对，用于识别绿幕素材 */
const UNUSABLE_PAIRS: [string, string][] = [["green", "screen"]];

/** 这段素材的实际画面能不能当底；无标签（Pexels）一律放行 */
export function isUnusableBackdrop(tags: string): boolean {
  const words = tagWordsOf(tags);
  if (words.length === 0) return false;
  // 走 sameWord 而不是精确相等：Pixabay 标签是 `fireworks`，清单里写 `firework`
  if (words.some((w) => [...UNUSABLE_TAGS].some((u) => sameWord(w, u)))) return true;

  const set = new Set(words);
  return UNUSABLE_PAIRS.some(([a, b]) => set.has(a) && set.has(b));
}

/** 只认常见词形变化，用子串会让 ai 命中 chair、car 命中 carpet */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (FALSE_PLURAL.has(a) || FALSE_PLURAL.has(b)) return false;
  const [long, short] = a.length >= b.length ? [a, b] : [b, a];
  return long.slice(0, short.length) === short && /^(s|es|ing|ed)$/.test(long.slice(short.length));
}

/**
 * 同形异义词：检索词里带了明确语境时，标签也必须落在同一语境才算命中。
 *
 * 「auto plant」里的 plant 是工厂，但野燕麦、水草这类标签也会写 plant；
 * 以前只要求一个强词命中，结果讲汽车资本的段落搜到了水边植物。
 */
const AMBIGUOUS_WORDS: Record<string, string[]> = {
  plant: ["auto", "automobile", "car", "vehicle", "truck", "factory", "assembly", "manufacturing", "industrial"],
};

/** 参与匹配的内容词；歧义词要看标签里有没有同一语境 */
function relevantKeysOf(tagWords: string[], term: string): string[] {
  const termWords = contentWordsOf(term);
  return termWords.filter((key) => {
    const context = AMBIGUOUS_WORDS[key];
    if (!context) return true;

    // 检索词自己没给语境（例如只说 plant），仍按普通词匹配
    const hasContext = termWords.some((word) => word !== key && context.some((c) => sameWord(word, c)));
    if (!hasContext) return true;

    return tagWords.some((tag) => context.some((c) => sameWord(tag, c)));
  });
}

/** 贴合度：2 命中实义内容词，1 只命中通用词，0 跑题 */
export function relevanceOf(tags: string, term: string): Relevance {
  // 没有标签（Pexels）就不判，交给选片模型
  const tagWords = tagWordsOf(tags);
  if (tagWords.length === 0) return 2;

  // 绿幕、烟花、图表这类当不了底的画面，贴不贴合都不该进候选
  if (isUnusableBackdrop(tags)) return 0;

  // 检索词剔完画幅词与载体词后什么都不剩，只能判次档
  if (contentWordsOf(term).length === 0) return 1;

  // 歧义词被语境过滤光（如 auto plant 遇上植物标签）是跑题，不是「词太泛」
  const keys = relevantKeysOf(tagWords, term);
  if (keys.length === 0) return 0;

  const hitKeys = keys.filter((key) => tagWords.some((t) => sameWord(t, key)));
  if (hitKeys.length === 0) return 0;

  // 至少要两个强词命中才算贴合，通用词不计入
  const strongHits = hitKeys.filter((k) => !WEAK_WORDS.has(k));
  return strongHits.length >= 2 ? 2 : 1;
}

/** 命中强度：命中的强词数（通用词不计），只在同档位内排序用 */
export function relevanceScore(tags: string, term: string): number {
  const tagWords = tagWordsOf(tags);
  if (tagWords.length === 0) return 0;
  return relevantKeysOf(tagWords, term).filter((key) => !WEAK_WORDS.has(key) && tagWords.some((t) => sameWord(t, key)))
    .length;
}

/** 画幅筛选词：Pixabay 用它筛竖屏，缩短检索词时必须保留 */
const ORIENTATION_WORD = "vertical";

/** 长检索词降级成两个词备选，末尾的优先，且保留画幅词 */
export function shortenTerms(term: string): string[] {
  const all = keyWordsOf(term);
  const portrait = all.includes(ORIENTATION_WORD);
  const words = portrait ? all.filter((w) => w !== ORIENTATION_WORD) : all;
  if (words.length <= 2) return [];

  const withOrientation = (phrase: string) => (portrait ? `${ORIENTATION_WORD} ${phrase}` : phrase);
  const head = withOrientation(words.slice(0, 2).join(" "));
  const tail = withOrientation(words.slice(-2).join(" "));
  return head === tail ? [head] : [tail, head];
}

async function searchPixabay(term: string, query: MaterialQuery): Promise<MaterialInfo[]> {
  // 不传 min_width/min_height，否则会误杀可裁切的横屏素材
  const params = new URLSearchParams({
    key: query.apiKey,
    q: term,
    lang: PIXABAY_LANG,
    video_type: PIXABAY_VIDEO_TYPE,
    safesearch: "true",
    page: String(query.page),
    per_page: "20",
  });

  const data = (await getJson(`https://pixabay.com/api/videos/?${params.toString()}`)) as { hits?: PixabayHit[] };
  const items: MaterialInfo[] = [];

  for (const hit of data.hits ?? []) {
    if (!hit.videos || hit.duration < query.minDuration) continue;

    const best: PixabayVideo | null = pickRendition(Object.values(hit.videos), query);
    if (!best) continue;

    items.push({
      id: hit.id,
      url: best.url,
      duration: hit.duration,
      width: best.width,
      height: best.height,
      tags: hit.tags ?? "",
      views: Number(hit.views ?? 0),
      isAiGenerated: Boolean(hit.isAiGenerated),
      imageUrl: best.thumbnail ?? "",
      videoPath: "",
      source: "pixabay",
      license: "Pixabay Content License",
      sourceUrl: `https://pixabay.com/videos/id-${hit.id}/`,
      relevance: relevanceOf(hit.tags ?? "", term),
      hits: relevanceScore(hit.tags ?? "", term),
    });
  }

  // 跑题素材不丢，由调用方按 relevance 统一排序
  return items;
}

interface PexelsFile {
  link: string;
  width: number;
  height: number;
}

interface PexelsVideo {
  id: number;
  duration: number;
  width: number;
  height: number;
  image?: string;
  is_ai_generated?: boolean;
  video_files?: PexelsFile[];
}

function orientationOf(width: number, height: number): string {
  if (height > width) return "portrait";
  if (width > height) return "landscape";
  return "square";
}

async function searchPexels(term: string, query: MaterialQuery): Promise<MaterialInfo[]> {
  const params = new URLSearchParams({
    query: term,
    orientation: orientationOf(query.width, query.height),
    page: String(query.page),
    per_page: "20",
  });
  if (PEXELS_LOCALE) params.set("locale", PEXELS_LOCALE);

  const data = (await getJson(`https://api.pexels.com/videos/search?${params.toString()}`, {
    Authorization: query.apiKey,
  })) as { videos?: PexelsVideo[] };

  const items: MaterialInfo[] = [];

  for (const video of data.videos ?? []) {
    if (video.duration < query.minDuration) continue;

    // 服务端已按 orientation 过滤，这里按裁后像素把关
    const best = pickRendition(video.video_files ?? [], query);
    if (!best) continue;

    items.push({
      id: video.id,
      url: best.link,
      duration: video.duration,
      width: best.width,
      height: best.height,
      tags: "",
      views: 0,
      isAiGenerated: Boolean(video.is_ai_generated),
      imageUrl: video.image ?? "",
      videoPath: "",
      source: "pexels",
      license: "Pexels License",
      sourceUrl: `https://www.pexels.com/video/${video.id}/`,
    });
  }
  return items;
}

/* ------------------------------------------------------------------ *
 * NASA Image and Video Library（免密钥）
 *
 * 接口没有时长与分辨率，时长/原生尺寸要从每条目的 metadata.json 取，
 * 可用清晰度档位在 collection.json 里。两处都是逐条目请求，所以要限并发。
 *
 * 画质取舍：NASA 以横屏为主，唯一的 1080p 档位（large，最长边 1920）
 * 裁成 9:16 后高度正好 1080。原有「裁后高度 ≥ 成片高度 / 1.5」的下限
 * 在 1080×1920 成片下是 1280，会把 NASA 的 1080p 档全部筛掉，只剩
 * 动辄上百 MB 的 4K orig，故 NASA 把下限放宽到 1080：
 * 1080p 横屏裁竖屏需要放大约 1.78 倍，换来可用的候选量。
 * 因此 NASA 在 720×1280 成片下走 large 档，在 1080×1920 下也是 large
 * 优先，只有 large 裁后不达标时才用体积受控的 orig。
 * ------------------------------------------------------------------ */

const NASA_SEARCH_URL = "https://images-api.nasa.gov/search";
const NASA_PAGE_SIZE = 20;
/** 逐条目取元数据的并发数：太大容易被 NASA 限流 */
const NASA_FETCH_CONCURRENCY = 6;
/** 只要短片段：超过这个时长的原片体积大、内容也多是完整节目 */
const NASA_MAX_DURATION = 240;
/** orig 档体积上限（字节）：超过就只考虑 large，避免下载几百 MB 甚至数 GB */
export const NASA_ORIG_MAX_BYTES = 200 * 1024 * 1024;
/** NASA 适配器允许的最低裁后高度 */
const NASA_MAX_CROPPED_FLOOR = 1080;
const NASA_LICENSE = "NASA Media Usage Guidelines";

/** 并发受限的 map：保留输入顺序，单条失败记 null 不影响其它 */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index] as T);
    }
  };
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () => worker());
  await Promise.all(workers);
  return out;
}

/** NASA 的检索词：去掉 `vertical` 这类画幅词，它是图库筛选词，NASA 只做全文匹配 */
export function nasaSearchTerm(term: string): string {
  return term
    .replace(/\b(vertical|horizontal|portrait|landscape|square)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 解析 `QuickTime:Duration`（H:MM:SS 或 M:SS）为秒 */
export function parseNasaDuration(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
  const text = String(value ?? "")
    .trim()
    .replace(/\s*s$/i, "");
  if (!text) return 0;
  const parts = text.split(":").map((part) => Number(part));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
  if (parts.length === 1) return parts[0]!;
  return 0;
}

/** 解析 `Composite:ImageSize`（"1920x1080"）等尺寸字段 */
export function parseNasaImageSize(value: unknown): { width: number; height: number } {
  const matched = /^(\d+)\s*x\s*(\d+)$/i.exec(String(value ?? "").trim());
  if (!matched) return { width: 0, height: 0 };
  return { width: Number(matched[1]), height: Number(matched[2]) };
}

/** orig 文件体积：MediaDataSize 优先，没有就退到 File:FileSize 文本 */
export function parseNasaBytes(meta: Record<string, unknown>): number {
  const media = Number(meta["QuickTime:MediaDataSize"]);
  if (Number.isFinite(media) && media > 0) return media;
  const text = String(meta["File:FileSize"] ?? "");
  const matched = /([\d.]+)\s*(B|KB|KiB|MB|MiB|GB|GiB)/i.exec(text);
  if (!matched) return 0;
  const unit = matched[2]!.toLowerCase();
  const scale: Record<string, number> = {
    b: 1,
    kb: 1e3,
    kib: 1024,
    mb: 1e6,
    mib: 1024 * 1024,
    gb: 1e9,
    gib: 1024 * 1024 * 1024,
  };
  return Number(matched[1]) * (scale[unit] ?? 1);
}

/** 把带空格的 NASA 资源地址转成可请求的形式 */
function nasaUrl(raw: string): string {
  const https = raw.replace(/^http:\/\//i, "https://");
  try {
    return new URL(https).href;
  } catch {
    return https;
  }
}

export interface NasaRendition {
  /** large：≤1920×1080 转码档；orig：原始上传文件 */
  tag: "large" | "orig";
  url: string;
  width: number;
  height: number;
}

/** 从 metadata.json 取原生尺寸，从 collection.json 取实际文件地址，拼出可选档位 */
export function nasaRenditions(files: string[], meta: Record<string, unknown>): NasaRendition[] {
  let native = parseNasaImageSize(meta["Composite:ImageSize"]);
  if (!native.width || !native.height) {
    native = {
      width: Number(meta["QuickTime:ImageWidth"]) || 0,
      height: Number(meta["QuickTime:ImageHeight"]) || 0,
    };
  }
  if (!native.width || !native.height) return [];

  const byTag = new Map<string, string>();
  for (const raw of files) {
    if (typeof raw !== "string" || !/\.mp4$/i.test(raw)) continue;
    const matched = /~([a-z0-9]+)\.mp4$/i.exec(raw);
    const tag = matched?.[1]?.toLowerCase();
    if (tag && !byTag.has(tag)) byTag.set(tag, raw);
  }

  const out: NasaRendition[] = [];
  const large = byTag.get("large");
  if (large) {
    // large 档按最长边 1920×1080 等比缩小，不放大
    const scale = Math.min(1, 1920 / native.width, 1080 / native.height);
    out.push({
      tag: "large",
      url: nasaUrl(large),
      width: Math.floor(native.width * scale),
      height: Math.floor(native.height * scale),
    });
  }

  const orig = byTag.get("orig");
  const bytes = parseNasaBytes(meta);
  if (orig && bytes > 0 && bytes <= NASA_ORIG_MAX_BYTES) {
    out.push({ tag: "orig", url: nasaUrl(orig), width: native.width, height: native.height });
  }
  return out;
}

/**
 * NASA 的档位选择：在裁后达标（下限放宽到 1080）的档位里挑裁后高度最小的。
 * 因为 large 档（≤1080 高）一定比 orig 小，也就天然优先 large，省流量。
 */
export function pickNasaRendition<T extends { width: number; height: number }>(
  renditions: T[],
  query: Pick<MaterialQuery, "width" | "height">,
): T | null {
  const targetRatio = query.width / query.height;
  const floor = Math.min(minCroppedHeight(query.height), NASA_MAX_CROPPED_FLOOR);
  let best: T | null = null;
  let bestHeight = Number.POSITIVE_INFINITY;
  for (const rendition of renditions) {
    const height = croppedHeight(rendition.width, rendition.height, targetRatio);
    if (height < floor) continue;
    if (height < bestHeight) {
      bestHeight = height;
      best = rendition;
    }
  }
  return best;
}

/** 标签 = 标题 + 关键词 + 简介，供贴合度打分与看图选片 */
export function nasaTags(data: Record<string, unknown>): string {
  const parts: string[] = [];
  const title = String(data.title ?? "").trim();
  if (title) parts.push(title);
  if (Array.isArray(data.keywords)) {
    for (const keyword of data.keywords) {
      const text = String(keyword ?? "").trim();
      if (text) parts.push(text);
    }
  }
  const description = String(data.description ?? "").trim();
  if (description) parts.push(description.slice(0, 240));
  return [...new Set(parts)].join(", ");
}

/** NASA 没有数字 id：用 FNV-1a 取稳定正整数，只用于界面兜底展示 */
export function nasaNumericId(nasaId: string): number {
  let hash = 0x811c9dc5;
  for (const char of nasaId) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

interface NasaItem {
  href?: string;
  data?: Array<Record<string, unknown>>;
  links?: Array<{ href?: string; render?: string }>;
}

interface NasaSearchResponse {
  collection?: { items?: NasaItem[] };
}

/** 从 links 里挑缩略图：优先 large（800×450），其次 medium / small / thumb */
function nasaThumbnail(links: NasaItem["links"]): string {
  const images = (links ?? []).filter((link) => typeof link?.href === "string" && link.render !== "video");
  const order = ["large", "medium", "small", "thumb"];
  for (const size of order) {
    const found = images.find((link) => new RegExp(`~${size}\\.jpe?g$`, "i").test(link.href ?? ""));
    if (found?.href) return nasaUrl(found.href);
  }
  const first = images.find((link) => /\.jpe?g$/i.test(link.href ?? ""));
  return first?.href ? nasaUrl(first.href) : "";
}

async function searchNasa(term: string, query: MaterialQuery): Promise<MaterialInfo[]> {
  const q = nasaSearchTerm(term);
  if (!q) return [];

  const params = new URLSearchParams({
    q,
    media_type: "video",
    page_size: String(NASA_PAGE_SIZE),
    page: String(query.page),
  });
  const data = (await getJson(`${NASA_SEARCH_URL}?${params.toString()}`)) as NasaSearchResponse;
  const raw = data.collection?.items ?? [];

  const mapped = await mapLimit(raw, NASA_FETCH_CONCURRENCY, async (item): Promise<MaterialInfo | null> => {
    const info = item.data?.[0];
    const nasaId = String(info?.nasa_id ?? "").trim();
    const href = typeof item.href === "string" ? item.href : "";
    if (!info || !nasaId || !href) return null;

    try {
      const metaUrl = href.replace(/collection\.json$/i, "metadata.json");
      const meta = (await getJson(nasaUrl(metaUrl))) as Record<string, unknown>;
      const duration = parseNasaDuration(meta["QuickTime:Duration"] ?? meta["QuickTime:MediaDuration"]);
      if (!(duration >= query.minDuration) || duration > NASA_MAX_DURATION) return null;

      const files = (await getJson(nasaUrl(href))) as unknown;
      if (!Array.isArray(files)) return null;
      const renditions = nasaRenditions(files as string[], meta);
      const best = pickNasaRendition(renditions, query);
      if (!best) return null;

      const tags = nasaTags(info);
      return {
        id: nasaNumericId(nasaId),
        url: best.url,
        duration,
        width: best.width,
        height: best.height,
        tags,
        views: 0,
        isAiGenerated: false,
        imageUrl: nasaThumbnail(item.links),
        videoPath: "",
        source: "nasa",
        license: NASA_LICENSE,
        sourceUrl: `https://images.nasa.gov/details/${encodeURIComponent(nasaId)}`,
        relevance: relevanceOf(tags, term),
        hits: relevanceScore(tags, term),
      };
    } catch {
      // 单条的元数据 / 文件清单拿不到就跳过，不拖垮整次检索
      return null;
    }
  });
  return mapped.filter((item): item is MaterialInfo => item !== null);
}

export interface MaterialProviderAdapter {
  id: MaterialProvider;
  /** 是否需要 API Key；NASA 免密钥 */
  requiresKey: boolean;
  search(term: string, query: MaterialQuery): Promise<MaterialInfo[]>;
}

/** 素材来源适配器注册表：新增来源只需在这里追加并实现 search */
export const MATERIAL_PROVIDERS: MaterialProviderAdapter[] = [
  { id: "pixabay", requiresKey: true, search: searchPixabay },
  { id: "pexels", requiresKey: true, search: searchPexels },
  { id: "nasa", requiresKey: false, search: searchNasa },
];

export function searchMaterials(source: MaterialProvider, term: string, query: MaterialQuery): Promise<MaterialInfo[]> {
  const adapter = MATERIAL_PROVIDERS.find((item) => item.id === source);
  if (!adapter) return Promise.reject(new Error(`未知的素材来源：${String(source)}`));
  return adapter.search(term, query);
}

/** 超出上限时按 mtime 淘汰，跳过刚下载的文件 */
function pruneCache(keep: string): void {
  try {
    const dir = path.join(cacheDir(), "videos");
    const files = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".mp4"))
      .map((name) => {
        const file = path.join(dir, name);
        const stat = fs.statSync(file);
        return { file, size: stat.size, mtime: stat.mtimeMs };
      })
      .sort((a, b) => a.mtime - b.mtime);

    let total = files.reduce((sum, f) => sum + f.size, 0);
    for (const f of files) {
      if (total <= CACHE_MAX_MB * 1024 * 1024) break;
      if (f.file === keep) continue;
      fs.rmSync(f.file, { force: true });
      total -= f.size;
    }
  } catch {
    // 缓存目录不可用时跳过
  }
}

/** 连上后多久没有数据算挂起 */
const DEFAULT_IDLE_TIMEOUT_MS = 15_000;
/**
 * 整段下载最长耗时。
 *
 * Pexels 的 1080×1920 竖屏文件常有几十 MB，国内网络 90s 经常传不完；
 * 放宽到 180s，仍由下面的 idle 看门狗兜住真正卡死的连接。
 */
const DEFAULT_TOTAL_TIMEOUT_MS = 180_000;

export interface DownloadMaterialOptions {
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
}

/** 下载到 cache/videos，按 URL 哈希命名，已存在则复用 */
export async function downloadMaterial(
  url: string,
  signal: AbortSignal,
  options: DownloadMaterialOptions = {},
): Promise<string> {
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const totalTimeoutMs = options.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS;
  const dir = ensureDir(path.join(cacheDir(), "videos"));
  const key = url.split("?")[0] ?? url;
  const hash = createHash("md5").update(key).digest("hex");
  const file = path.join(dir, `vid-${hash}.mp4`);

  if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    try {
      await probeVideo(file);
      return file;
    } catch {
      fs.rmSync(file, { force: true });
    }
  }

  const temp = `${file}.part`;
  const controller = new AbortController();
  const stopOnCancel = () => controller.abort();
  signal.addEventListener("abort", stopOnCancel, { once: true });

  // 两条独立看门狗：连上后长时间没数据 → idle；传得太慢、整体超时 → total
  let idleTimer: NodeJS.Timeout | undefined;
  let reason: "idle" | "total" | null = null;
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      reason = "idle";
      controller.abort();
    }, idleTimeoutMs);
  };

  resetIdle();
  const totalTimer = setTimeout(() => {
    reason = "total";
    controller.abort();
  }, totalTimeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok || !res.body) throw userError("clipDownloadFailed", 500, { status: res.status });

    const expected = Number(res.headers.get("content-length")) || 0;
    const stream = Readable.fromWeb(res.body as unknown as WebReadableStream);
    stream.on("data", resetIdle);
    await pipeline(stream, fs.createWriteStream(temp));

    // chunked 响应没有长度；有长度时先对账，截断文件不值得再交给 ffprobe
    const got = fs.statSync(temp).size;
    if (expected > 0 && got < expected) {
      throw new Error(`下载不完整：${got}/${expected} 字节`);
    }

    await probeVideo(temp).catch((e: unknown) => {
      fs.rmSync(temp, { force: true });
      throw e;
    });
    fs.renameSync(temp, file);
    pruneCache(file);
    return file;
  } catch (error) {
    fs.rmSync(temp, { force: true });
    const keyHead = key.slice(0, 80);
    if (reason === "idle") {
      throw userError("clipDownloadTimeout", 500, { sec: idleTimeoutMs / 1000, key: keyHead }, error);
    }
    if (reason === "total") {
      throw userError("clipDownloadTotalTimeout", 500, { sec: totalTimeoutMs / 1000, key: keyHead }, error);
    }
    throw error;
  } finally {
    clearTimeout(totalTimer);
    if (idleTimer) clearTimeout(idleTimer);
    signal.removeEventListener("abort", stopOnCancel);
  }
}
