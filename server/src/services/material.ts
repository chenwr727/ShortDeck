import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { cacheDir, ensureDir } from "../paths.js";
import { probeVideo } from "./probe.js";
import type { MaterialInfo, MaterialSource, Relevance } from "../types.js";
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
function pickRendition<T extends { width: number; height: number }>(files: T[], query: MaterialQuery): T | null {
  const targetRatio = query.width / query.height;
  const floor = minCroppedHeight(query.height);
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
    });
  }
  return items;
}

export function searchMaterials(
  source: Exclude<MaterialSource, "both">,
  term: string,
  query: MaterialQuery,
): Promise<MaterialInfo[]> {
  if (source === "pexels") return searchPexels(term, query);
  return searchPixabay(term, query);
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
