import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./paths.js";

export interface AppConfig {
  LLM_API_KEY: string;
  LLM_API_URL: string;
  LLM_MODEL: string;
  /** 1 = 允许思考，0 = 请求关闭 */
  LLM_THINKING: string;
  DASHSCOPE_API_KEY: string;
  DASHSCOPE_BASE_URL: string;
  /** 作为 X-DashScope-WorkSpace 请求头 */
  DASHSCOPE_WORKSPACE_ID: string;
  TTS_COSYVOICE_MODEL: string;
  TTS_SEED_MODEL: string;
  TTS_SEED_RESOURCE_ID: string;
  SEED_TTS_API_KEY: string;
  DASHSCOPE_WS_URL: string;
  PIXABAY_API_KEY: string;
  PEXELS_API_KEY: string;
  FPS: string;
  TTS_SPEED: string;
  MATERIAL_MIN_DURATION: string;
  TRANSITION_DURATION: string;
  /** 0 = 不显示 */
  TITLE_DURATION: string;
  /** 台词间静音秒数 */
  SUBTITLE_INTERVAL: string;
  /** px，0 = 按画宽自动 */
  SUBTITLE_FONT_SIZE: string;
  /**
   * ass = 合并期用 libass 烧字幕（快，默认）。
   * remotion = 叠一层透明 VP9：当前实现与 ass 视觉等价、但慢约 20 倍，
   * 只在需要 ASS 表达不了的逐字动效时才值得开；remotion/ 缺席或失败会自动回退 ass。
   */
  SUBTITLE_RENDER: string;
  /** 字幕动效预设：off = 静态整句出现（默认），pop = 逐词弹入，focus = 逐词虚焦聚焦，rise = 遮罩上升，karaoke = 卡拉 OK 填色，stamp = 关键词盖章（无词时间时整句入场） */
  SUBTITLE_MOTION: string;
  /** 单页字幕最长停留秒数：超过就在标点处拆成前后两页；0 = 只看两行上限，不按时间拆 */
  SUBTITLE_MAX_PAGE_SEC: string;
  /**
   * 动效强度档：calm = 更慢更轻、standard = 与旧版一致（默认）、lively = 更快更大幅度。
   * 只管入场 / 切场自身的时长与幅度；与语音对齐的动效（卡拉 OK、关键词变色、逐字划线、上屏触发时刻）不缩放。
   */
  ANIMATION_STYLE: string;
  BGM_ENABLED: string;
  BGM_VOLUME: string;
  /** 秒数，0 = 关闭 */
  AUDIO_FADE_IN: string;
  AUDIO_FADE_OUT: string;
  VIDEO_FADE_IN: string;
  VIDEO_FADE_OUT: string;
  /** 0 = 关闭，1-10 = 缓慢推拉/平移的强度 */
  CAMERA_MOTION: string;
  /** 0 = 关闭，1-10 = 对比度/饱和/暗角/颗粒的强度 */
  COLOR_GRADE: string;
  /** fade = 统一淡入淡出，mixed = 按段落轮换转场 */
  TRANSITION_STYLE: string;
  /**
   * 外观种子，留空 = 按剧本标题自动派生。
   * 决定运镜方向与转场顺序的洗牌结果：不填则不同选题自动得到不同观感，
   * 同一条视频重跑结果一致；填固定值可以强制复用某一套观感。
   */
  VARIATION_SEED: string;
  /** 1 = 用缩略图让模型看画面选片，0 = 只按标签文本选 */
  VISION_SELECT: string;
  /** 每段镜头数 1-3，1 = 整段只用一条素材 */
  SHOTS_PER_PARAGRAPH: string;
  /**
   * 画面来源：
   *   hybrid（默认）—— 素材优先，缺素材/素材失败时用 Remotion 全屏场景兜底；
   *   remotion —— 跳过素材检索与下载，每段都用 Remotion 卡片全屏渲染成场景；
   *   material —— 素材优先，设计卡兜底。
   */
  VISUAL_MODE: string;
  /** 1 = 没检索到素材时改用设计卡，0 = 直接报错中断 */
  QUOTE_FALLBACK: string;
  /** 1 = 转场与片头加音效 */
  SFX_ENABLED: string;
  /** 音效音量，1 = 原音量 */
  SFX_VOLUME: string;
  /** 片尾秒数，0 = 不加片尾 */
  OUTRO_DURATION: string;
  OUTRO_TITLE: string;
  /** 片尾账号名，留空则不显示 */
  OUTRO_HANDLE: string;
  /** 过场卡秒数，0 = 不出，过短会被转场吃掉，建议 2 秒以上 */
  CHAPTER_DURATION: string;
  /** 卡片主色，AI 只在这个色板里挑 */
  CARD_ACCENT: string;
  /**
   * 引文类卡（原文摘录 / 金句陈述 / 兜底观点卡）的主题：
   *   dark（默认）—— 保持深色光晕，与旧版一致；
   *   paper —— 这三类卡全部用浅色纸感，其余数据 / 对比 / 时间线卡仍为深色；
   *   mixed —— 原文摘录用纸感、金句陈述保持深色，同一段里深浅交替形成版式对比。
   */
  CARD_THEME: string;
  SPEAKER_MAIN: string;
  SPEAKER_GUEST: string;
}

export const DEFAULTS: AppConfig = {
  LLM_API_KEY: "",
  LLM_API_URL: "https://api.deepseek.com",
  LLM_MODEL: "deepseek-flash",
  LLM_THINKING: "0",
  DASHSCOPE_API_KEY: "",
  DASHSCOPE_BASE_URL: "https://dashscope.aliyuncs.com/api/v1",
  DASHSCOPE_WORKSPACE_ID: "",
  TTS_COSYVOICE_MODEL: "cosyvoice-v3-flash",
  TTS_SEED_MODEL: "seed-tts-2.0-expressive",
  TTS_SEED_RESOURCE_ID: "seed-tts-2.0",
  SEED_TTS_API_KEY: "",
  DASHSCOPE_WS_URL: "",
  PIXABAY_API_KEY: "",
  PEXELS_API_KEY: "",
  FPS: "24",
  TTS_SPEED: "1.1",
  MATERIAL_MIN_DURATION: "10",
  TRANSITION_DURATION: "0.5",
  /*
   * 2.4 秒。1.6 秒下入场动画正好占满整段 —— 5 字标题的副标题要到第 34 帧
   * 才落定，第 38 帧就切走，观众一秒都没停稳。2.4 秒给出约 1 秒停留。
   */
  TITLE_DURATION: "2.4",
  SUBTITLE_INTERVAL: "0.2",
  SUBTITLE_FONT_SIZE: "0",
  SUBTITLE_RENDER: "ass",
  SUBTITLE_MOTION: "off",
  SUBTITLE_MAX_PAGE_SEC: "6",
  ANIMATION_STYLE: "standard",
  BGM_ENABLED: "1",
  BGM_VOLUME: "0.1",
  AUDIO_FADE_IN: "0.8",
  AUDIO_FADE_OUT: "1.2",
  VIDEO_FADE_IN: "0.5",
  // 默认不做结尾画面淡出：淡出会把最后一帧拉到近黑，常被当成尾帧黑屏
  VIDEO_FADE_OUT: "0",
  CAMERA_MOTION: "6",
  COLOR_GRADE: "5",
  TRANSITION_STYLE: "mixed",
  VARIATION_SEED: "",
  VISION_SELECT: "1",
  SHOTS_PER_PARAGRAPH: "2",
  VISUAL_MODE: "hybrid",
  QUOTE_FALLBACK: "1",
  SFX_ENABLED: "1",
  SFX_VOLUME: "0.2",
  OUTRO_DURATION: "0",
  OUTRO_TITLE: "关注我，下期见",
  OUTRO_HANDLE: "",
  CHAPTER_DURATION: "2",
  CARD_ACCENT: "#ff5a3c",
  CARD_THEME: "dark",
  SPEAKER_MAIN: "小简",
  SPEAKER_GUEST: "老陈",
};

const ENV_KEYS = Object.keys(DEFAULTS) as (keyof AppConfig)[];

export function configFile(): string {
  return process.env.SHORTDECK_CONFIG_FILE ?? path.join(dataDir(), "config.json");
}

function readFileConfig(): Partial<AppConfig> {
  try {
    const raw = fs.readFileSync(configFile(), "utf-8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<AppConfig> = {};
    for (const key of ENV_KEYS) {
      const v = parsed[key];
      if (typeof v === "string") out[key] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function loadConfig(): AppConfig {
  const merged: AppConfig = { ...DEFAULTS, ...readFileConfig() };
  for (const key of ENV_KEYS) {
    const v = process.env[key];
    if (v && v.trim()) merged[key] = v.trim();
  }
  return merged;
}

export function isLlmConfigured(cfg: AppConfig): boolean {
  return Boolean(cfg.LLM_API_KEY && cfg.LLM_API_URL && cfg.LLM_MODEL);
}

export interface SpeakerNames {
  main: string;
  guest: string;
}

export const SPEAKER_MAX_LEN = 8;

export function speakerNames(cfg: AppConfig = loadConfig()): SpeakerNames {
  return {
    main: normalizeSpeaker(cfg.SPEAKER_MAIN, DEFAULTS.SPEAKER_MAIN),
    guest: normalizeSpeaker(cfg.SPEAKER_GUEST, DEFAULTS.SPEAKER_GUEST),
  };
}

/** 过滤会污染整条剧本的角色名占位符 */
function isSpeakerPlaceholder(text: string): boolean {
  return !text || /^[?？]+$/.test(text) || text.startsWith("script.") || text.includes("{{SPEAKER_");
}

export function normalizeSpeaker(value: unknown, fallback: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (isSpeakerPlaceholder(text)) return fallback;
  return text.slice(0, SPEAKER_MAX_LEN);
}

export function num(value: string, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 字幕区占画宽比例 */
export const SUBTITLE_WIDTH_RATIO = 0.8;
/** 自动字号 = 字幕区宽度 ÷ 该系数（1080 宽约 64px，720 宽约 43px） */
export const SUBTITLE_FONT_SIZE_RATIO = 13.5;
/** 标题字号相对字幕的倍数 */
export const TITLE_SIZE_RATIO = 1.4;

export function autoSubtitleFontSize(width: number): number {
  return Math.round(Math.round(width * SUBTITLE_WIDTH_RATIO) / SUBTITLE_FONT_SIZE_RATIO);
}

/** 同 num()，但允许 0 */
export function numberOrZero(value: string, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** 卡片可选主色，主色之外只允许这几个，避免出现荧光色 */
const CARD_EXTRA_ACCENTS = ["#3b82f6", "#22c55e", "#eab308", "#a855f7", "#f97316"];

/** #rrggbb；配置可能被手工改成 "red"、"#f53" 这类写法 */
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function cardAccentPalette(cfg: AppConfig = loadConfig()): string[] {
  const raw = (cfg.CARD_ACCENT ?? "").trim();
  const base = HEX_COLOR.test(raw) ? raw.toLowerCase() : "#ff5a3c";
  return [base, ...CARD_EXTRA_ACCENTS.filter((color) => color !== base)];
}

export function bool(value: string, fallback: boolean): boolean {
  const v = (value ?? "").trim().toLowerCase();
  if (!v) return fallback;
  if (["0", "false", "off", "no"].includes(v)) return false;
  return ["1", "true", "on", "yes"].includes(v) || Boolean(Number(v));
}

export type VisualMode = "material" | "hybrid" | "remotion";

/** 解析画面模式；未知值按 hybrid 处理，避免旧配置或手填错值导致出片异常 */
export function visualMode(cfg: AppConfig): VisualMode {
  const raw = (cfg.VISUAL_MODE ?? "").trim().toLowerCase();
  return raw === "remotion" || raw === "material" || raw === "hybrid" ? raw : "hybrid";
}

export type SubtitleMotion = "off" | "pop" | "focus" | "rise" | "karaoke" | "stamp";

const SUBTITLE_MOTIONS: readonly SubtitleMotion[] = ["pop", "focus", "rise", "karaoke", "stamp"];

/** 解析字幕动效预设；未知值按 off（静态字幕）处理 */
export function subtitleMotion(cfg: AppConfig): SubtitleMotion {
  const raw = (cfg.SUBTITLE_MOTION ?? "").trim().toLowerCase();
  return (SUBTITLE_MOTIONS as readonly string[]).includes(raw) ? (raw as SubtitleMotion) : "off";
}

/** 单页字幕最长停留秒数；0 = 只看两行上限，空 / 非数字回落默认 6 */
export function subtitleMaxPageSec(cfg: AppConfig): number {
  const raw = (cfg.SUBTITLE_MAX_PAGE_SEC ?? "").trim();
  if (raw === "") return 6;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 15) : 6;
}

export type AnimationStyle = "calm" | "standard" | "lively";

/** 解析动效强度档；缺省 / 未知值回落 standard（与旧行为完全一致） */
export function animationStyle(cfg: AppConfig): AnimationStyle {
  const raw = (cfg.ANIMATION_STYLE ?? "").trim().toLowerCase();
  return raw === "calm" || raw === "lively" ? raw : "standard";
}

export type CardThemeMode = "dark" | "paper" | "mixed";

/**
 * 解析引文类卡的主题开关；未知值按 dark（与旧版完全一致）。
 * 这是「缺省值」：分镜草稿里显式写了 theme 的场景以草稿为准。
 */
export function cardTheme(cfg: AppConfig): CardThemeMode {
  const raw = (cfg.CARD_THEME ?? "").trim().toLowerCase();
  return raw === "paper" || raw === "mixed" ? raw : "dark";
}

export function joinApiPath(baseUrl: string, apiPath: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}/${apiPath.replace(/^\/+/, "")}`;
}
