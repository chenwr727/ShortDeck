import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  animationStyle,
  autoSubtitleFontSize,
  bool,
  cardTheme,
  loadConfig,
  num,
  numberOrZero,
  SUBTITLE_WIDTH_RATIO,
  subtitleMaxPageSec,
  subtitleMotion,
  TITLE_SIZE_RATIO,
  type AppConfig,
  type AnimationStyle,
} from "../config.js";
import { ensureDir } from "../paths.js";
import { seedFrom, shuffledIndex } from "./variation.js";
import { prepareBgm } from "../services/bgm.js";
import { FINAL_COLOR_RULE, runFfmpeg, TV_BT709_FILTER, TV_BT709_TAGS } from "../services/ffmpeg.js";
import { ensurePoster } from "../services/poster.js";
import { ensureSfx } from "../services/sfx.js";
import {
  lastRenderErrorMessage,
  quoteThemeOf,
  renderChapter,
  renderIntro,
  renderOutro,
  renderQuote,
  renderSubtitleLayer,
} from "../services/remotion.js";
import {
  attachIntroBackdrop,
  cardFingerprint,
  cardHighlightPatterns,
  dialogueText,
  ensureCardLayer,
  ensureCardVideo,
  fillChapterNumbers,
  introDurationFor,
  introSubtitle,
  normalizeCard,
  planInfoCardWindows,
  softenGrowthClaim,
  transcriptText,
} from "./cards.js";
import { ensureParagraphSceneVideo, SCENE_RENDER_VERSION } from "./scenes.js";
import { checkRenderContract, type ContractReport } from "./selfcheck.js";
import { transcriptFingerprint } from "./tts.js";
import { probeVideo } from "../services/probe.js";
import {
  analyzeOutput,
  COMPOSE_META_FILE,
  readComposeMeta,
  readQualityReport,
  writeQualityReport,
  type ComposeMeta,
  type QualityContext,
} from "../services/quality.js";
import {
  buildAss,
  buildCueMarks,
  charsPerLine,
  fitCueHighlights,
  layoutCueText,
  splitLongCue,
  type SubtitleCue,
} from "../services/subtitle.js";
import type {
  AudioManifest,
  AudioWordTiming,
  CardComposition,
  CardManifest,
  CardSpec,
  GenerateOptions,
  MaterialManifest,
  TaskContext,
  Transcript,
  QualityReport,
} from "../types.js";
import { stageText, userError } from "../errors.js";
import { logText } from "../logs.js";

/** 其他平台由 libass 回退 */
const SUBTITLE_FONT = "Microsoft YaHei";
/**
 * 字幕底边落在 0.75H，下方留 0.25H 安全区。
 * 配合卡片板底 0.62H，双行字幕顶边 0.66H，与角标仍有 24px 间隔。
 */
const SUBTITLE_POSITION_RATIO = 0.75;
const SUBTITLE_STROKE_RATIO = 1 / 32;
const TITLE_STROKE_RATIO = 1 / 20;
const MIN_STROKE = 1;
/** 阴影相对描边的比例：64px 字号下描边 2px、阴影 1.5px */
const SUBTITLE_SHADOW_RATIO = 0.75;
/** AABBGGRR */
const SHADOW_COLOUR = "&H80000000";
const BGM_VOLUME = 0.1;
/** 配音统一增益，给 BGM 叠加留余量 */
const VOICE_GAIN_DB = 4;
/** 峰值上限，避免与 BGM 叠加时削波 */
const VOICE_LIMIT = 0.89;
const CLIP_CRF = "18";
const CLIP_PRESET = "veryfast";
const CLIP_SIG_SUFFIX = ".json";
/** 运镜预放大倍数，缩回目标尺寸后才有推近余量，同时避免抖动露出边缘 */
const MOTION_PAD = 1.15;
/** 转场强度上限，超出的部分 ffmpeg 会吃穿片段 */
const MAX_MOTION_LEVEL = 10;
/** 段内镜头之间叠化的上限（秒）：只做柔化，不能变成拖沓的转场 */
const SHOT_XFADE_MAX = 0.3;
/** 短素材循环时接缝叠化的上限（秒） */
const LOOP_XFADE_MAX = 0.4;
/** 素材至少这么长才值得做叠化循环，更短的叠完几乎全是过渡 */
const LOOP_XFADE_MIN_CLIP = 0.8;
/** 循环叠化最多铺几遍：再短就该换素材，不在滤镜里硬撑 */
const LOOP_XFADE_MAX_PASSES = 12;
/** 切出来短于这个时长的镜头不单独成镜（一闪而过） */
const MIN_SHOT_SEC = 0.4;
/** 段内切镜与循环叠化的口径版本：规则变了要进片段签名，旧缓存才会重渲 */
const SHOT_STITCH_RULE = 1;
/** mixed 模式按顺序轮换，第 1 个转场仍是柔和的淡入淡出 */
const XFADE_MIXED = [
  "fade",
  "smoothleft",
  "slideup",
  "circleopen",
  "dissolve",
  "wipeleft",
  "zoomin",
  "slideleft",
] as const;

/**
 * 卡片与正片之间的转场：经由黑场，不用普通淡入淡出。
 *
 * 普通 fade 是两张画面同时半透明叠加，卡片上那行白字会正好印在实拍人脸上，
 * 中间那 0.5 秒谁也读不清（章节卡尤其明显：一边是人脸特写，一边是「04 骑虎难下局」）。
 * fadeblack 是各自淡到黑再淡出来，同一时刻只有一个画面，字不会和素材糊在一起；
 * 卡片本身就是深色底，过一下黑场也看不出接缝。
 */
const CARD_XFADE = "fadeblack";

type TransitionMode = "fade" | "mixed";

interface RenderOptions {
  bgmVolume: number;
  bgmFadeIn: number;
  bgmFadeOut: number;
  videoFadeIn: number;
  videoFadeOut: number;
}

/** 叠信息层时给素材的补偿提亮，抵消信息层自身的压暗 */
const DARK_CLIP_LIFT = 0.06;

/** 画面观感参数，改动会写进片段签名 */
interface LookOptions {
  /** 0 = 不做运镜 */
  motion: number;
  /** 0 = 不调色 */
  grade: number;
}

/**
 * 有片头卡时不做开场黑场淡入。
 *
 * 片头卡本身就是封面，`fade=t=in` 会让平台抓到的首帧变成纯黑；
 * 片尾淡出不受影响。
 */
export function applyCoverFadeIn(render: RenderOptions, hasIntro: boolean): RenderOptions {
  return hasIntro ? { ...render, videoFadeIn: 0 } : render;
}

/** 任务参数 > 配置项 > 内置默认 */
function renderOptions(cfg: AppConfig, options: GenerateOptions): RenderOptions {
  return {
    bgmVolume: options.bgmVolume ?? numberOrZero(cfg.BGM_VOLUME, BGM_VOLUME),
    bgmFadeIn: numberOrZero(cfg.AUDIO_FADE_IN, 0),
    bgmFadeOut: numberOrZero(cfg.AUDIO_FADE_OUT, 0),
    videoFadeIn: numberOrZero(cfg.VIDEO_FADE_IN, 0),
    videoFadeOut: numberOrZero(cfg.VIDEO_FADE_OUT, 0),
  };
}

/** 配置里的观感强度，越界按上限收敛 */
function lookOptions(cfg: AppConfig): LookOptions {
  return {
    motion: Math.min(MAX_MOTION_LEVEL, numberOrZero(cfg.CAMERA_MOTION, 0)),
    grade: Math.min(MAX_MOTION_LEVEL, numberOrZero(cfg.COLOR_GRADE, 0)),
  };
}

function transitionMode(cfg: AppConfig): TransitionMode {
  return (cfg.TRANSITION_STYLE ?? "").trim().toLowerCase() === "mixed" ? "mixed" : "fade";
}

/**
 * 这条视频的外观种子。
 *
 * 默认由剧本标题派生：不同选题得到不同的运镜/转场序列，
 * 同一条视频重跑结果完全一致（缓存仍然有效）。
 * 标题相同但想换一套观感时，在配置里设 VARIATION_SEED 覆盖。
 */
function variationSeed(cfg: AppConfig, transcript: Transcript): number {
  const manual = (cfg.VARIATION_SEED ?? "").trim();
  if (manual) return seedFrom(manual);
  return seedFrom(`${transcript.title}|${transcript.paragraphs.length}`);
}

/**
 * 把「观感强度 + 种子」压成片段签名用的短串。
 *
 * 种子必须进去：运镜方向由「种子洗牌 + 段落序号」决定，
 * 换种子就换方向，不重渲会命中上一条视频的片段缓存。
 */
function lookKey(look: LookOptions, seed: number): string {
  return `motion:${look.motion};grade:${look.grade}${seed ? `;seed:${seed}` : ""}`;
}

/**
 * 运镜：zoompan 的 x/y 逐帧求值，比 scale 的时变表达式稳。
 * 输入先预放大 MOTION_PAD 倍，所以 zoom=1 时仍是原构图。
 * on 最大到 frames-1，缩放值永远落在 [1, maxZoom) 内，不必额外 clamp。
 */
function motionChain(
  plan: ParagraphPlan,
  width: number,
  height: number,
  fps: number,
  level: number,
  seed: number,
): string | null {
  if (level <= 0) return null;

  const frames = Math.max(1, Math.round(plan.duration * fps));
  const maxZoom = 1 + 0.012 * level;
  const rate = (maxZoom - 1) / frames;
  const tail = `d=1:s=${width}x${height}:fps=${fps}`;
  const centerX = "iw/2-(iw/zoom/2)";
  const centerY = "ih/2-(ih/zoom/2)";

  // 按种子洗牌后取用：同一段保持稳定（缓存有效），不同视频的序列不同
  const pick = shuffledIndex(plan.index, 4, seed);
  switch (pick) {
    case 1:
      return `zoompan=z='1+${rate.toFixed(6)}*on':x='${centerX}':y='${centerY}':${tail}`;
    case 2:
      return `zoompan=z='${maxZoom.toFixed(3)}-${rate.toFixed(6)}*on':x='${centerX}':y='${centerY}':${tail}`;
    case 3:
      return `zoompan=z='${maxZoom.toFixed(3)}':x='(iw-iw/zoom)*on/${frames}':y='${centerY}':${tail}`;
    default:
      return `zoompan=z='${maxZoom.toFixed(3)}':x='${centerX}':y='(ih-ih/zoom)*(1-on/${frames})':${tail}`;
  }
}

/** 在素材链末尾补一段提亮，供叠信息层时抵消压暗 */
function liftDark(chain: string[], brightness: number): string[] {
  if (brightness <= 0) return chain;
  return [...chain, `eq=brightness=${brightness.toFixed(3)}:gamma=0.95`];
}

/**
 * 统一调色的色彩部分：对比度 / 饱和 / gamma。
 * 只作用于素材链（运镜之后、信息层之前）：信息卡自带配色，不能被素材的调色一起拉动。
 */
export function gradeColourChain(level: number): string[] {
  if (level <= 0) return [];
  return [`eq=contrast=${(1 + 0.008 * level).toFixed(3)}:saturation=${(1 + 0.02 * level).toFixed(3)}:gamma=1.010`];
}

/**
 * 统一调色的纹理部分：暗角 + 颗粒。
 * 有透明信息层时必须等 overlay 合层之后再作用，让卡片跟着一起进暗角、吃颗粒，真正坐进画面；
 * 没有信息层时仍接在色彩后面，滤镜顺序与旧版一致。
 */
export function gradeTextureChain(level: number): string[] {
  if (level <= 0) return [];
  const chain: string[] = [];
  if (level >= 4) chain.push(`vignette=angle=PI/${(8 - level * 0.2).toFixed(1)}`);
  if (level >= 6) chain.push("noise=alls=3:allf=t");
  return chain;
}

/**
 * 信息层叠加 + 纹理定稿：先按顺序把透明信息层盖在素材上，再把暗角 / 颗粒盖在整幅画面（含信息层）之上。
 * 纯函数，便于单测锁住「纹理必须在 overlay 之后」的先后顺序。
 */
export function overlayTextureGraph(input: {
  /** 素材链（含运镜与色彩校正）的输出标签 */
  sourceLabel: string;
  /** 第一路信息层输入在 ffmpeg 输入列表里的下标 */
  overlayIndex: number;
  overlayCount: number;
  /** 暗角 / 颗粒滤镜链；为空表示不加 */
  texture: string[];
}): { filters: string[]; label: string } {
  const { sourceLabel, overlayIndex, overlayCount, texture } = input;
  const filters: string[] = [];
  let label = sourceLabel;
  for (let k = 0; k < overlayCount; k++) {
    const out = `vol${k}`;
    filters.push(`[${overlayIndex + k}:v]format=yuva420p[olraw${k}]`);
    filters.push(`[${label}][olraw${k}]overlay=0:0:format=auto[${out}]`);
    label = out;
  }
  if (texture.length > 0) {
    filters.push(`[${label}]${texture.join(",")}[vtex]`);
    label = "vtex";
  }
  return { filters, label };
}

/** mixed 模式下按种子洗牌轮换转场，fade 模式保持单一淡入淡出 */
function xfadeStyle(mode: TransitionMode, index: number, seed: number): string {
  if (mode !== "mixed") return "fade";
  return XFADE_MIXED[shuffledIndex(index, XFADE_MIXED.length, seed)] ?? "fade";
}

/** 0 表示自动 */
function subtitleFontSize(cfg: AppConfig, options: GenerateOptions): number {
  const size = options.subtitleFontSize ?? numberOrZero(cfg.SUBTITLE_FONT_SIZE, 0);
  return size > 0 ? size : autoSubtitleFontSize(options.width);
}

/** 淡入淡出最多占时长 1/3 */
function clampFade(value: number, durationSec: number): number {
  if (value <= 0) return 0;
  return Math.min(value, Math.max(0.1, durationSec / 3));
}

/** 开场淡入：烧字幕前做，避免字幕跟着开头一起被压暗 */
function videoFadeInChain(o: RenderOptions, durationSec: number): string[] {
  const fadeIn = clampFade(o.videoFadeIn, durationSec);
  return fadeIn > 0 ? [`fade=t=in:st=0:d=${fadeIn.toFixed(3)}`] : [];
}

/** 结尾淡出：烧字幕后再做，字幕跟着画面一起淡出，不会挂在黑场上 */
function videoFadeOutChain(o: RenderOptions, durationSec: number): string[] {
  const fadeOut = clampFade(o.videoFadeOut, durationSec);
  if (fadeOut <= 0) return [];
  const start = Math.max(0, durationSec - fadeOut);
  return [`fade=t=out:st=${start.toFixed(3)}:d=${fadeOut.toFixed(3)}`];
}

/** 只作用于音乐轨 */
function bgmChain(o: RenderOptions, durationSec: number): string {
  const chain = [`volume=${o.bgmVolume.toFixed(3)}`];
  const fadeIn = clampFade(o.bgmFadeIn, durationSec);
  const fadeOut = clampFade(o.bgmFadeOut, durationSec);
  if (fadeIn > 0) chain.push(`afade=t=in:st=0:d=${fadeIn.toFixed(3)}`);
  if (fadeOut > 0) {
    const start = Math.max(0, durationSec - fadeOut);
    chain.push(`afade=t=out:st=${start.toFixed(3)}:d=${fadeOut.toFixed(3)}`);
  }
  return chain.join(",");
}

interface Sentence {
  file: string;
  text: string;
  start: number;
  /** TTS 这一句的时长；信息卡按 quote 做句内插值用 */
  duration: number;
  /** TTS 词级时间戳：字幕切分与卡片上屏时刻优先按真实词时间定位 */
  words?: AudioWordTiming[];
}

interface ParagraphPlan {
  index: number;
  sentences: Sentence[];
  cues: SubtitleCue[];
  duration: number;
  /** 转场用的首尾静音留白 */
  padLead: number;
  padTail: number;
}

interface TimelineOptions {
  titleDuration: number;
  interval: number;
  padLead: number;
  padTail: number;
  /**
   * 首段前面还排着一张卡（片头或第 1 段的章节卡）。
   * 首段本身没有前置留白，但卡片是靠 xfade 压上来的，
   * 不垫 padLead 的话首句配音和字幕会在卡片还没退场时就冒出来。
   */
  leadCard?: boolean;
  /** 末段后面还排着一张卡（片尾），同理需要尾部留白 */
  tailCard?: boolean;
  /**
   * 末段尾巴留白（秒）：结尾淡出会吃进最后一段，留出同长的尾巴，
   * 淡出从最后一句念完才开始，不会压在落点上。没有片尾卡时才给。
   */
  tailHold?: number;
}

/** 排时间轴：首句前插标题，句间留间隔，转场时垫首尾留白 */
export function planParagraphs(transcript: Transcript, audio: AudioManifest, o: TimelineOptions): ParagraphPlan[] {
  const plans: ParagraphPlan[] = [];

  for (let pi = 0; pi < transcript.paragraphs.length; pi++) {
    const paragraph = transcript.paragraphs[pi];
    if (!paragraph) continue;

    const audioParagraph = audio.paragraphs.find((p) => p.index === pi + 1);
    const sentences: Sentence[] = [];
    const cues: SubtitleCue[] = [];
    let cursor = 0;

    for (let di = 0; di < paragraph.dialogues.length; di++) {
      const files = audioParagraph?.dialogues[di]?.files ?? [];

      for (let si = 0; si < files.length; si++) {
        const info = files[si];
        if (!info) continue;

        if (pi === 0 && di === 0 && si === 0) {
          const title = transcript.title.trim();
          if (title && o.titleDuration > 0) {
            cues.push({ text: title, start: cursor, end: cursor + o.titleDuration, style: "Title" });
            cursor += o.titleDuration;
          }
        } else {
          cursor += o.interval;
        }

        const start = cursor;
        sentences.push({
          file: info.file,
          text: info.text,
          start,
          duration: info.duration,
          ...(info.words && info.words.length > 0 ? { words: info.words } : {}),
        });
        const marks =
          info.words && info.words.length > 0 ? buildCueMarks(info.text, info.words, start, info.duration) : undefined;
        cues.push({
          text: info.text,
          start,
          end: start + info.duration,
          style: "Subtitle",
          ...(marks ? { marks } : {}),
        });
        cursor = start + info.duration;
      }
    }

    if (sentences.length > 0) {
      plans.push({ index: pi + 1, sentences, cues, duration: cursor, padLead: 0, padTail: 0 });
    }
  }

  // 首段不垫片头、末段不垫片尾；但外面还挂着卡片时，它同样要靠留白让出转场窗口
  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i];
    if (!plan) continue;
    plan.padLead = i === 0 ? (o.leadCard ? o.padLead : 0) : o.padLead;
    plan.padTail = i === plans.length - 1 ? (o.tailCard ? o.padTail : 0) + Math.max(0, o.tailHold ?? 0) : o.padTail;
    if (plan.padLead === 0 && plan.padTail === 0) continue;

    for (const sentence of plan.sentences) sentence.start += plan.padLead;
    for (const cue of plan.cues) {
      cue.start += plan.padLead;
      cue.end += plan.padLead;
    }
    plan.duration += plan.padLead + plan.padTail;
  }

  return plans;
}

/**
 * 段内切镜：在时间上等分，再把每个目标切点吸附到最近的句首，
 * 换镜头与换话题对齐，总时长保持不变。
 *
 * 以前按「句数」等分（第 i 刀落在第 round(i×句数/n) 句），
 * 句子有长有短时画面会被压到某一句上；按时间等分就不会。
 */
export function shotDurations(plan: ParagraphPlan, count: number): number[] {
  const n = Math.min(Math.max(1, Math.floor(count)), plan.sentences.length);
  if (n <= 1) return [plan.duration];

  // 切点只能是句首。从最后一个目标往前挑：先占住靠后的目标，
  // 前面的目标还有机会落在别的句首上；正序挑在短句集中在开头时会提前把切点用掉。
  const starts = plan.sentences.slice(1).map((sentence) => sentence.start);
  const picks: (number | undefined)[] = [];
  let upper = plan.duration - MIN_SHOT_SEC;
  for (let i = n - 1; i >= 1; i--) {
    const target = (i * plan.duration) / n;
    let best: number | null = null;
    let gap = Infinity;
    for (const start of starts) {
      if (typeof start !== "number") continue;
      // 太靠前的切点会让第一镜一闪而过；靠后的切点不能吃掉后一镜的最短时长
      if (start <= MIN_SHOT_SEC || start > upper) continue;
      const distance = Math.abs(start - target);
      if (distance < gap) {
        gap = distance;
        best = start;
      }
    }
    if (best !== null) {
      picks[i - 1] = best;
      upper = best - MIN_SHOT_SEC;
    }
  }
  const cuts = picks.filter((cut): cut is number => typeof cut === "number");
  if (cuts.length === 0) return [plan.duration];

  const durations: number[] = [];
  let prev = 0;
  for (const cut of cuts) {
    durations.push(cut - prev);
    prev = cut;
  }
  durations.push(plan.duration - prev);

  return durations.filter((duration) => duration > 0.05);
}

/** 段内镜头之间的叠化时长；有镜头太短就不叠，宁可硬切也不让画面一直在过渡 */
export function shotFadeFor(durations: number[]): number {
  if (durations.length <= 1) return 0;
  const shortest = Math.min(...durations);
  // 短于 0.6 秒的镜头本身一闪而过，再叠化就只剩模糊
  if (shortest < 0.6) return 0;
  return Math.min(SHOT_XFADE_MAX, shortest / 3);
}

export interface LoopPasses {
  /** 每一遍取用的时长（整帧对齐） */
  pass: number;
  /** 接缝叠化时长 */
  fade: number;
  /** 相邻两遍的起点间隔 = pass − fade */
  period: number;
  /** 共铺几遍 */
  passes: number;
}

/**
 * 短素材铺满 need 秒时的循环方案。
 *
 * 原来靠 `-stream_loop -1` 硬回到第 0 帧，接缝处画面瞬跳（固定机位素材尤其明显）。
 * 这里把素材取整到帧、多遍铺开，两遍之间用 fade 秒叠化：
 * 总长 = passes × pass − (passes − 1) × fade，取够 need 再裁齐。
 * 返回 null 表示不用叠化：素材够长，或者太短 / 要铺太多遍（交给原来的硬循环兜底）。
 */
export function loopPasses(clip: number, need: number, fps: number): LoopPasses | null {
  if (!(clip > 0) || !(need > 0) || !(fps > 0)) return null;
  // 差不到一帧不算不够长，没必要为它多铺一遍
  if (need <= clip + 1 / fps) return null;
  const pass = Math.floor(clip * fps) / fps;
  if (pass < LOOP_XFADE_MIN_CLIP) return null;
  const fade = Math.min(LOOP_XFADE_MAX, pass / 3);
  const period = pass - fade;
  if (period <= 0.1) return null;
  const passes = Math.ceil((need - fade) / period);
  if (passes < 2 || passes > LOOP_XFADE_MAX_PASSES) return null;
  return { pass, fade, period, passes };
}

/** 每个镜头需要喂进去的素材长度：叠化会吃掉重叠部分，前 n-1 镜各多留一份 fade 总长才不变 */
function shotInputDurations(durations: number[], fade: number): number[] {
  return durations.map((duration, i) => (fade > 0 && i < durations.length - 1 ? duration + fade : duration));
}

export interface ShotGraphInput {
  /** 每个镜头在成片里占的时长（秒） */
  durations: number[];
  /** 每个镜头素材的实际时长（秒）；0 = 探测失败，按原来的硬循环处理 */
  clipSeconds: number[];
  /** 逐镜头的统一预处理：缩放、裁剪、帧率、必要时提亮 */
  baseChain: string[];
  fps: number;
  /** 整段时长，用来把叠化链的尾巴裁齐 */
  totalDuration: number;
}

/**
 * 段内镜头的滤镜图，产出 `[vcat]`：
 * - 短素材：多遍铺开、接缝叠化，不再硬跳回第 0 帧；
 * - 多镜头：镜头之间短暂叠化，总时长与原硬切完全一致；
 * - 太短或要铺太多遍的素材退回原来的硬循环 / 硬切。
 */
export function shotGraph(input: ShotGraphInput): string[] {
  const { durations, clipSeconds, baseChain, fps, totalDuration } = input;
  const count = durations.length;
  const filters: string[] = [];
  if (count === 0) return filters;
  const fade = shotFadeFor(durations);
  const needed = shotInputDurations(durations, fade);
  /** 每个镜头处理完成后可用流的标签 */
  const labels: string[] = [];

  for (let i = 0; i < count; i++) {
    const want = needed[i] ?? durations[i] ?? 0;
    const label = `s${i}`;
    labels.push(label);
    const clip = clipSeconds[i] ?? 0;
    const plan = loopPasses(clip, want, fps);
    // setpts 归零：后续按 0 起算裁剪，输入带非零起始时间戳也不会裁空
    const head = `[${i}:v]${[...baseChain, "setpts=PTS-STARTPTS"].join(",")}`;
    if (plan) {
      const branches = Array.from({ length: plan.passes }, (_, k) => `[lp${i}_${k}]`);
      filters.push(`${head},split=${plan.passes}${branches.join("")}`);

      // 每一遍只取素材开头 pass 秒：始终在素材第一遍内，不经过文件循环的接缝
      for (let k = 0; k < plan.passes; k++) {
        filters.push(
          `[lp${i}_${k}]trim=duration=${plan.pass.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB[p${i}_${k}]`,
        );
      }
      let prev = `p${i}_0`;
      for (let k = 1; k < plan.passes; k++) {
        const out = `lx${i}_${k}`;
        const offset = (plan.period * k).toFixed(3);
        filters.push(
          `[${prev}][p${i}_${k}]xfade=transition=fade:duration=${plan.fade.toFixed(3)}:offset=${offset}[${out}]`,
        );
        prev = out;
      }
      // tpad 兜底：探测值和实际帧数难免差一两帧，缺的用末帧补，再裁到该镜头的长度
      filters.push(
        `[${prev}]tpad=stop_mode=clone:stop_duration=0.5,trim=duration=${want.toFixed(3)},setpts=PTS-STARTPTS[${label}]`,
      );
    } else {
      // 素材够长或太短不值得叠化：-stream_loop -1 保证不断，裁到该镜头的长度
      filters.push(`${head},trim=duration=${want.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB[${label}]`);
    }
  }

  let prev = labels[0] as string;
  if (count > 1) {
    if (fade > 0) {
      // 叠化从原切点开始、持续 fade 秒；前 n-1 个镜头已各自多留了 fade 秒，总长仍等于原时长
      let elapsed = needed[0] ?? 0;
      for (let k = 1; k < count; k++) {
        const offset = Math.max(0, elapsed - fade);
        const out = `sx${k}`;
        filters.push(
          `[${prev}][${labels[k]}]xfade=transition=fade:duration=${fade.toFixed(3)}:offset=${offset.toFixed(3)}[${out}]`,
        );
        prev = out;
        elapsed = elapsed + (needed[k] ?? 0) - fade;
      }
      filters.push(
        `[${prev}]tpad=stop_mode=clone:stop_duration=0.5,trim=duration=${totalDuration.toFixed(3)},setpts=PTS-STARTPTS[vcat]`,
      );
    } else {
      filters.push(`${labels.map((label) => `[${label}]`).join("")}concat=n=${count}:v=1:a=0[vcat]`);
    }
  } else {
    // 单镜头也统一走 vcat，后面的运镜 / 调色只认这一个入口
    filters.push(`[${prev}]null[vcat]`);
  }
  return filters;
}

/** 过场卡标题：取本段第一句，截到 14 字 */
function chapterTitle(plan: ParagraphPlan): string {
  const first = plan.cues.find((cue) => cue.style === "Subtitle")?.text ?? plan.sentences[0]?.text ?? "";

  return Array.from(first.trim())
    .slice(0, 14)
    .join("")
    .replace(/[，,。.；;：:！!？?、]+$/, "");
}

/** 兜底设计卡上的那句话：取本段最长的一句，截到 30 字 */
function pickQuoteText(plan: ParagraphPlan): string {
  const texts = plan.cues
    .filter((cue) => cue.style === "Subtitle")
    .map((cue) => cue.text.trim())
    .filter((text) => Array.from(text).length >= 6);

  const best = texts.sort((a, b) => Array.from(b).length - Array.from(a).length)[0] ?? plan.sentences[0]?.text ?? "";

  return Array.from(best)
    .slice(0, 30)
    .join("")
    .replace(/[，,。.；;：:！!？?、]+$/, "");
}

/** Remotion 也不可用时的最后兜底：一段带颗粒的深色渐变，保证仍能出片 */
async function makePlaceholder(
  ctx: TaskContext,
  width: number,
  height: number,
  fps: number,
  output: string,
): Promise<string> {
  try {
    await runFfmpeg(
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `gradients=s=${width}x${height}:c0=0x101828:c1=0x080b12:x0=0:y0=0:x1=${width}:y1=${height}:duration=2:rate=${fps}`,
        "-vf",
        "noise=alls=6:allf=t",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "22",
        "-pix_fmt",
        "yuv420p",
        "-t",
        "2",
        output,
      ],
      { signal: ctx.signal },
    );
  } catch {
    await runFfmpeg(
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `color=c=0x0d1220:s=${width}x${height}:r=${fps}:d=2`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "22",
        "-pix_fmt",
        "yuv420p",
        output,
      ],
      { signal: ctx.signal },
    );
  }

  return output;
}

/** 时长以产物为准，配置值和实际帧数可能差一帧 */
async function clipSeconds(file: string, fallback: number): Promise<number> {
  try {
    const info = await probeVideo(file);
    return info.duration > 0 ? info.duration : fallback;
  } catch {
    return fallback;
  }
}

/** 设计卡：优先 Remotion 排版，失败退回纯色底，保证这一段的时长和音轨照常 */
async function renderFallbackCard(
  ctx: TaskContext,
  plan: ParagraphPlan,
  clipsDir: string,
  fps: number,
  accent: string,
  /** 全局 CARD_THEME：只有 paper 走浅色纸感；dark / mixed（以及缺省）都走深色 */
  theme?: string,
  /** 全局 ANIMATION_STYLE；缺省 standard */
  style: AnimationStyle = "standard",
): Promise<string> {
  const quoteText = pickQuoteText(plan);
  // v2 换用 StageBackdrop 背景；v3 观点卡题字改为逐词模糊聚焦 + 上浮；
  // v4 引文类卡支持浅色纸感主题（paper 用单独的文件名，不和旧的深色片段串缓存）。
  // 文件名与实际渲染 props 用同一份解析结果：mixed 只是全局「混排」模式，兜底观点卡仍是深色。
  // 动效档位也进文件名：非 standard 的档位单独存一份，改回 standard 还能命中旧片段；
  // 且文件名必须带档位，否则切档后会直接命中旧档位的 mp4（renderQuote 根本不会被调用）。
  const quoteTheme = quoteThemeOf(theme);
  const anim = style;
  const suffix = anim === "standard" ? "" : `-${anim}`;
  const quoteFile = path.join(
    clipsDir,
    `${plan.index}.${quoteTheme === "paper" ? "quote-v4-paper" : "quote-v3"}${suffix}.mp4`,
  );

  if (fs.existsSync(quoteFile) && fs.statSync(quoteFile).size > 0) return quoteFile;

  const ok = await renderQuote({
    quote: quoteText,
    accent,
    theme: quoteTheme,
    animationStyle: anim,
    width: ctx.options.width,
    height: ctx.options.height,
    fps,
    durationSec: plan.duration,
    output: quoteFile,
    signal: ctx.signal,
  });

  if (ok) {
    ctx.log(logText("designCardUsed", { n: plan.index, quote: quoteText }));
    return quoteFile;
  }

  const placeholder = path.join(clipsDir, `${plan.index}.placeholder.mp4`);
  ctx.log(logText("designCardFailed", { n: plan.index }), "warn");
  return makePlaceholder(ctx, ctx.options.width, ctx.options.height, fps, placeholder);
}

function assOptions(width: number, height: number, fontSize: number) {
  const subtitleWidth = Math.round(width * SUBTITLE_WIDTH_RATIO);
  const sideMargin = Math.round((width - subtitleWidth) / 2);
  const subtitleSize = fontSize > 0 ? Math.round(fontSize) : autoSubtitleFontSize(width);
  const titleSize = Math.round(subtitleSize * TITLE_SIZE_RATIO);
  const stroke = Math.max(MIN_STROKE, Math.round(subtitleSize * SUBTITLE_STROKE_RATIO * 10) / 10);
  const titleStroke = Math.max(stroke, Math.round(titleSize * TITLE_STROKE_RATIO * 10) / 10);
  return {
    width,
    height,
    fontName: SUBTITLE_FONT,
    subtitleSize,
    titleSize,
    subtitleMarginV: Math.round(height - height * SUBTITLE_POSITION_RATIO),
    titleMarginV: 0,
    marginL: sideMargin,
    marginR: sideMargin,
    subtitleOutline: stroke,
    titleOutline: titleStroke,
    subtitleShadow: Math.round(stroke * SUBTITLE_SHADOW_RATIO * 10) / 10,
    titleShadow: Math.round(titleStroke * 0.66 * 10) / 10,
    shadowColour: SHADOW_COLOUR,
    maxChars: charsPerLine(subtitleWidth, subtitleSize),
  };
}

/**
 * 只看画面要素：素材、画幅、运镜调色、时间轴。
 * 字幕不在这里——它在合并阶段才烧上去，改字号或文案不必重渲素材。
 */
export function clipSignature(
  plan: ParagraphPlan,
  materialPath: string | string[],
  width: number,
  height: number,
  fps: number,
  look = "",
  /** 段内拼接规则版本：切镜 / 循环叠化规则变了，旧片段必须重渲 */
  stitch = SHOT_STITCH_RULE,
): string {
  // 单素材时保持与旧签名一致的格式，多镜头按顺序拼接
  const material = (Array.isArray(materialPath) ? materialPath : [materialPath])
    .map((file) => {
      try {
        const stat = fs.statSync(file);
        return `${path.basename(file)}:${stat.size}:${stat.mtimeMs}`;
      } catch {
        return path.basename(file);
      }
    })
    .join("|");

  return JSON.stringify({
    material,
    width,
    height,
    fps,
    look,
    stitch,
    duration: Number(plan.duration.toFixed(3)),
    sentences: plan.sentences.map((s) => [s.file, Number(s.start.toFixed(3))]),
  });
}

async function renderParagraph(
  ctx: TaskContext,
  plan: ParagraphPlan,
  materialPaths: string[],
  clipsDir: string,
  onProgress: (ratio: number) => void,
  /** 整段就是一张信息卡（没有素材）：它已是最终画面，不该再被运镜推拉 */
  isCard = false,
  /**
   * 透明信息层（VP9 alpha）：按上屏顺序叠在素材上，素材的运镜保持不变。
   * 同一段可以有多层（按台词换多张信息卡）；每层自带不可见的窗口外帧，直接链式 overlay 即可。
   */
  overlayLayers: string[] = [],
  /** 外观种子：决定运镜方向，不同视频洗牌结果不同 */
  seed = 0,
): Promise<string> {
  const cfg = loadConfig();
  const fps = ctx.options.fps > 0 ? ctx.options.fps : num(cfg.FPS, 24);
  const { width, height } = ctx.options;
  const look = lookOptions(cfg);
  // 卡片不叠加运镜和调色：静态设计图被 zoompan 每秒重采样并放大 1.15 倍再裁回，
  // 文字边缘会持续「蠕动」，观感就是抖
  const effective = isCard ? { ...look, motion: 0, grade: 0 } : look;

  const clipFile = path.join(clipsDir, `${plan.index}.mp4`);
  const sigFile = path.join(clipsDir, `${plan.index}.mp4${CLIP_SIG_SUFFIX}`);
  const signature = clipSignature(plan, materialPaths, width, height, fps, lookKey(effective, seed));
  // 叠了信息层的片段，签名还要带上图层：换了卡片内容必须重渲
  // liftv2：带 lift 的初版因返回值被丢弃实际没提亮，旧缓存要作废重渲一次
  // texafter：暗角 / 颗粒移到信息层合层之后，旧的带层片段按老顺序渲染过，必须重渲一次
  const fullSignature = overlayLayers.length
    ? `${signature}|layer:${overlayLayers.map((layer) => path.basename(layer)).join("+")}|liftv2:${DARK_CLIP_LIFT}|texafter:1`
    : signature;

  if (fs.existsSync(clipFile) && fs.statSync(clipFile).size > 0) {
    let cached = "";
    try {
      cached = fs.readFileSync(sigFile, "utf-8");
    } catch {
      // 无签名视为不匹配
    }
    if (cached === fullSignature) {
      ctx.log(logText("reuseClip", { file: path.basename(clipFile) }));
      return clipFile;
    }
    ctx.log(logText("clipStale", { n: plan.index }));
    fs.rmSync(clipFile, { force: true });
  }

  // 段内多镜头：按句子边界切时长，每个素材占一段
  const durations = shotDurations(plan, materialPaths.length);
  const shots = materialPaths.slice(0, durations.length);
  // 每个镜头的素材实际有多长：短素材铺满时要靠它决定是否做接缝叠化
  const clipSeconds = isCard
    ? []
    : await Promise.all(
        shots.map((shot) =>
          probeVideo(shot).then(
            (probe) => probe.duration,
            () => 0,
          ),
        ),
      );

  const args: string[] = [];
  for (const shot of shots) args.push("-stream_loop", "-1", "-i", shot);
  for (const sentence of plan.sentences) {
    args.push("-i", path.join(ctx.workspace, sentence.file));
  }
  // 信息层放最后：透明层必须显式用 libvpx-vp9 解码，否则 alpha 平面丢失
  for (const layer of overlayLayers) args.push("-c:v", "libvpx-vp9", "-i", layer);

  // 运镜需要推近余量：先放大到 1.15 倍再缩回目标尺寸，避免推近时露出边缘
  const scaledWidth = effective.motion > 0 ? Math.round((width * MOTION_PAD) / 2) * 2 : width;
  const scaledHeight = effective.motion > 0 ? Math.round((height * MOTION_PAD) / 2) * 2 : height;
  // 信息层的压暗会叠在素材上：素材偏暗时先提亮，否则整段几乎变黑屏
  let baseChain = [
    `scale=${scaledWidth}:${scaledHeight}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${scaledWidth}:${scaledHeight}`,
    "setsar=1",
    `fps=${fps}`,
  ];
  if (overlayLayers.length) baseChain = liftDark(baseChain, DARK_CLIP_LIFT);

  // 运镜与色彩校正作用于整段（拼接之后），保证跨镜头连续
  const colourChain = gradeColourChain(effective.grade);
  const textureChain = gradeTextureChain(effective.grade);
  // 有信息层时暗角 / 颗粒延后到 overlay 之后（见 overlayTextureGraph），让卡片跟着一起进暗角、吃颗粒；
  // 没有信息层时留在素材链里，滤镜顺序与旧版一致
  const textureAfterOverlay = overlayLayers.length > 0 && textureChain.length > 0;
  const postChain: string[] = [];
  const motion = motionChain(plan, width, height, fps, effective.motion, seed);
  if (motion) {
    postChain.push(motion);
    // zoompan 会重算像素比，后续叠加字幕层依赖 SAR
    postChain.push("setsar=1");
  }
  postChain.push(...colourChain);
  if (!textureAfterOverlay) postChain.push(...textureChain);

  const filters: string[] = [];
  // 单镜头且不需要接缝叠化：保持原来的直通链路，画面逐帧与旧版一致
  const simpleSingle = shots.length === 1 && loopPasses(clipSeconds[0] ?? 0, plan.duration, fps) === null;
  if (simpleSingle) {
    filters.push(`[0:v]${[...baseChain, ...postChain].join(",")}[v]`);
  } else {
    filters.push(
      ...shotGraph({
        durations,
        clipSeconds,
        baseChain,
        fps,
        totalDuration: plan.duration,
      }),
    );
    filters.push(`[vcat]${postChain.length > 0 ? postChain.join(",") : "null"}[v]`);
  }

  /*
   * 信息层叠加：素材照常走完缩放/运镜/色彩校正，再把透明的信息层盖上去。
   *
   * 这样底图是真正的素材视频（带运镜），而不是抽出来的一帧静图 ——
   * 之前把素材压成静帧再让 Remotion 渲染，等于主动丢弃了动态画面。
   * 索引 = 素材数 + 句子数：overlay 放在所有输入的最后。
   * 暗角 / 颗粒在 overlay 之后才加（texafter）：卡片跟素材一起进暗角、吃颗粒，不再像一张贴上去的干净贴纸。
   */
  let videoOut = "v";
  if (overlayLayers.length) {
    const overlayIndex = shots.length + plan.sentences.length;
    const graph = overlayTextureGraph({
      sourceLabel: "v",
      overlayIndex,
      overlayCount: overlayLayers.length,
      texture: textureAfterOverlay ? textureChain : [],
    });
    filters.push(...graph.filters);
    videoOut = graph.label;
  }

  const audioLabels: string[] = [];
  plan.sentences.forEach((sentence, index) => {
    const delayMs = Math.round(sentence.start * 1000);
    filters.push(
      `[${index + shots.length}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${delayMs}|${delayMs}[a${index}]`,
    );
    audioLabels.push(`[a${index}]`);
  });

  if (audioLabels.length === 1) {
    filters.push(`${audioLabels[0]}anull[a]`);
  } else {
    filters.push(`${audioLabels.join("")}amix=inputs=${audioLabels.length}:duration=longest:normalize=0[a0]`);
    filters.push("[a0]anull[a]");
  }

  // 配音统一增益并限峰
  filters.push(`[a]volume=${VOICE_GAIN_DB}dB,alimiter=limit=${VOICE_LIMIT}:level=disabled[ag]`);

  // 补齐尾部留白，避免音轨短于画面导致 acrossfade 错位
  filters.push(`[ag]apad=whole_dur=${plan.duration.toFixed(3)}[apad]`);

  args.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    `[${videoOut}]`,
    "-map",
    "[apad]",
    "-t",
    plan.duration.toFixed(3),
    "-r",
    String(fps),
    "-c:v",
    "libx264",
    "-preset",
    CLIP_PRESET,
    "-crf",
    CLIP_CRF,
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "44100",
    "-ac",
    "2",
    clipFile,
  );

  await runFfmpeg(args, {
    cwd: ctx.workspace,
    signal: ctx.signal,
    totalMs: plan.duration * 1000,
    onProgress,
  });

  // 成功后才写签名，失败或被取消的片段不当作缓存
  fs.writeFileSync(sigFile, fullSignature, "utf-8");
  return clipFile;
}

interface SfxFiles {
  whoosh: string | null;
  impact: string | null;
  /** 0-1，乘到音效本身音量上 */
  volume: number;
}

/** ass = libass 直接烧在视频上；webm = 带 alpha 的 VP9 层，overlay 上去 */
interface SubsLayer {
  file: string;
  kind: "ass" | "webm";
}

interface MergeOptions {
  ctx: TaskContext;
  clips: string[];
  /** 0 表示直接拼接 */
  transition: number;
  /** fade = 统一淡入淡出，mixed = 逐段轮换 */
  transitionMode: TransitionMode;
  /** 每个转场对应的风格；缺省时按 transitionMode 轮换 */
  transitionStyles?: string[];
  /** 外观种子：决定转场顺序的洗牌结果 */
  seed?: number;
  output: string;
  encode: string[];
  bgm: string | null;
  sfx: SfxFiles | null;
  totalDurationMs: number;
  render: RenderOptions;
  /**
   * 拿到各片段在成片里的起点（秒）后生成整片字幕层；null = 本次不叠字幕。
   * 异步是因为 Remotion 那条路径要真的渲一段视频出来。
   */
  buildSubs?: (starts: number[]) => Promise<SubsLayer | null> | SubsLayer | null;
}

/**
 * 把字幕层挂到当前视频流上。
 * webm 是透明层，必须显式指定 libvpx-vp9 解码——ffmpeg 原生 vp9 解码器不输出 alpha 平面，
 * overlay 上去会得到一块黑底。
 */
function attachSubs(
  filters: string[],
  videoLabel: string,
  subs: SubsLayer,
  inputIndex: number,
): { label: string; usedInput: boolean } {
  if (subs.kind === "ass") {
    filters.push(`[${videoLabel}]ass=${subs.file}[vs]`);
    return { label: "vs", usedInput: false };
  }

  filters.push(`[${inputIndex}:v]format=yuva420p[subraw]`, `[${videoLabel}][subraw]overlay=0:0:format=auto[vs]`);
  return { label: "vs", usedInput: true };
}

/** 转场串联时每个片段的起点：前一片段结束再吃掉重叠部分 */
function transitionStarts(durations: number[], fade: number): number[] {
  const starts: number[] = [];
  let at = 0;
  for (let i = 0; i < durations.length; i++) {
    starts.push(at);
    at += (durations[i] ?? 0) - fade;
  }
  return starts;
}

/** 音效轨统一成主音轨的采样格式，才能跟配音一起 amix */
function sfxChain(delayMs: number, volume: number): string {
  return `aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${delayMs}|${delayMs},volume=${volume.toFixed(3)}`;
}

/** 探测片段时长，失败时按均值兜底 */
async function clipDurations(ctx: TaskContext, clips: string[], totalDurationMs: number): Promise<number[]> {
  try {
    const probes = await Promise.all(clips.map((clip) => probeVideo(clip)));
    return probes.map((probe) => probe.duration);
  } catch {
    const average = totalDurationMs / 1000 / clips.length;
    ctx.log(logText("probeFailedAvg"), "warn");
    return clips.map(() => average);
  }
}

/** xfade / acrossfade 带转场串联 */
async function mergeWithTransitions(options: MergeOptions): Promise<void> {
  const {
    ctx,
    clips,
    transition,
    transitionMode: mode,
    transitionStyles,
    seed = 0,
    output,
    encode,
    bgm,
    sfx,
    totalDurationMs,
    render,
  } = options;

  const durations = await clipDurations(ctx, clips, totalDurationMs);

  const shortest = Math.min(...durations);
  const fade = Math.max(0.1, Math.min(transition, shortest / 2));
  if (fade < transition) {
    ctx.log(logText("transitionClamped", { t: transition, short: shortest.toFixed(2), fade: fade.toFixed(2) }), "warn");
  }

  const filters: string[] = [];

  // xfade 要求两条流时间基一致
  for (let i = 0; i < clips.length; i++) {
    filters.push(`[${i}:v]settb=AVTB,setpts=PTS-STARTPTS[v${i}]`);
  }

  let videoLabel = "v0";
  let elapsed = durations[0] ?? 0;
  const transitionOffsets: number[] = [];
  for (let k = 1; k < clips.length; k++) {
    const offset = Math.max(0, elapsed - fade);
    transitionOffsets.push(offset);
    const style = transitionStyles?.[k - 1] ?? xfadeStyle(mode, k, seed);
    filters.push(
      `[${videoLabel}][v${k}]xfade=transition=${style}:duration=${fade.toFixed(3)}:offset=${offset.toFixed(3)}[vx${k}]`,
    );
    videoLabel = `vx${k}`;
    elapsed = elapsed + (durations[k] ?? 0) - fade;
  }

  let audioLabel = "";
  for (let k = 1; k < clips.length; k++) {
    const previous = k === 1 ? "[0:a]" : `[a${k - 1}]`;
    filters.push(`${previous}[${k}:a]acrossfade=d=${fade.toFixed(3)}:c1=tri:c2=tri[a${k}]`);
    audioLabel = `a${k}`;
  }

  // 转场会吃掉重叠部分
  const outputSec = Math.max(0.1, durations.reduce((sum, d) => sum + d, 0) - (clips.length - 1) * fade);

  const args: string[] = [];
  for (const clip of clips) args.push("-i", clip);

  const fadeInChain = videoFadeInChain(render, outputSec);
  if (fadeInChain.length > 0) {
    filters.push(`[${videoLabel}]${fadeInChain.join(",")}[vf]`);
    videoLabel = "vf";
  }

  // 字幕放在调色与开场淡入之后，否则会被暗角、颗粒和淡入一起吃掉
  let nextInput = clips.length;
  const subs = await options.buildSubs?.(transitionStarts(durations, fade));
  if (subs) {
    const attached = attachSubs(filters, videoLabel, subs, nextInput);
    videoLabel = attached.label;
    if (attached.usedInput) {
      args.push("-c:v", "libvpx-vp9", "-i", subs.file);
      nextInput++;
    }
  }

  // 结尾淡出放在字幕之后：字幕跟着画面一起淡出，不会留在黑场上
  const fadeOutChain = videoFadeOutChain(render, outputSec);
  if (fadeOutChain.length > 0) {
    filters.push(`[${videoLabel}]${fadeOutChain.join(",")}[vout]`);
    videoLabel = "vout";
  }

  // 最后一步统一色彩：把混在一起的 pc / tv 输入真正转成 tv 范围的 yuv420p，标签在 encode 里显式写
  filters.push(`[${videoLabel}]${TV_BT709_FILTER}[vcolor]`);
  videoLabel = "vcolor";

  const mixLabels: string[] = audioLabel ? [audioLabel] : [];

  if (bgm) {
    args.push("-stream_loop", "-1", "-i", bgm);
    filters.push(`[${nextInput}:a]${bgmChain(render, outputSec)}[b]`);
    nextInput++;
    mixLabels.push("b");
  }

  // 音效：片头一个落点，每个转场中点一个呼应
  if (sfx) {
    const points: { file: string; at: number }[] = [];
    if (sfx.impact) points.push({ file: sfx.impact, at: 0.05 });
    if (sfx.whoosh) {
      for (const offset of transitionOffsets) points.push({ file: sfx.whoosh, at: offset + fade / 2 });
    }

    points.forEach((point, index) => {
      args.push("-i", point.file);
      filters.push(`[${nextInput}:a]${sfxChain(Math.max(0, Math.round(point.at * 1000)), sfx.volume)}[fx${index}]`);
      nextInput++;
      mixLabels.push(`fx${index}`);
    });
  }

  if (mixLabels.length > 1) {
    filters.push(
      `${mixLabels.map((label) => `[${label}]`).join("")}amix=inputs=${mixLabels.length}:duration=first:normalize=0,alimiter=limit=0.95:level=disabled[aout]`,
    );
    audioLabel = "aout";
  }

  args.push("-filter_complex", filters.join(";"), "-map", `[${videoLabel}]`, "-map", `[${audioLabel}]`, ...encode);
  if (bgm) args.push("-shortest");
  args.push(output);

  await runFfmpeg(args, { cwd: ctx.workspace, signal: ctx.signal, totalMs: outputSec * 1000 });
}

/** concat 拼接，无需后处理时直接流拷贝 */
async function mergeByConcat(options: MergeOptions): Promise<void> {
  const { ctx, clips, output, encode, bgm, sfx, totalDurationMs, render } = options;

  const listFile = path.join(ctx.workspace, "listfile.txt");
  fs.writeFileSync(listFile, `${clips.map((clip) => `file '${clip.replace(/'/g, "'\\''")}'`).join("\n")}\n`, "utf-8");

  // 有字幕层时不能再走流拷贝，必须重编码一遍
  const needFilter =
    Boolean(bgm) ||
    Boolean(sfx?.impact) ||
    render.videoFadeIn > 0 ||
    render.videoFadeOut > 0 ||
    Boolean(options.buildSubs);
  if (!needFilter) {
    await runFfmpeg(["-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", "-movflags", "+faststart", output], {
      cwd: ctx.workspace,
      signal: ctx.signal,
      totalMs: totalDurationMs,
    });
    return;
  }

  const durations = await clipDurations(ctx, clips, totalDurationMs);
  const outputSec = Math.max(
    0.1,
    durations.reduce((sum, d) => sum + d, 0),
  );
  const fadeInChain = videoFadeInChain(render, outputSec);

  const args: string[] = ["-f", "concat", "-safe", "0", "-i", listFile];
  const filters: string[] = [`[0:v]${fadeInChain.length > 0 ? fadeInChain.join(",") : "null"}[v]`];
  let videoLabel = "v";

  // 无转场时片段首尾相接，起点就是前面时长累加
  let nextInput = 1;
  const subs = await options.buildSubs?.(transitionStarts(durations, 0));
  if (subs) {
    const attached = attachSubs(filters, videoLabel, subs, nextInput);
    videoLabel = attached.label;
    if (attached.usedInput) {
      args.push("-c:v", "libvpx-vp9", "-i", subs.file);
      nextInput++;
    }
  }

  // 结尾淡出放在字幕之后：字幕跟着画面一起淡出，不会留在黑场上
  const fadeOutChain = videoFadeOutChain(render, outputSec);
  if (fadeOutChain.length > 0) {
    filters.push(`[${videoLabel}]${fadeOutChain.join(",")}[vout]`);
    videoLabel = "vout";
  }

  // 最后一步统一色彩，与有转场的路径一致
  filters.push(`[${videoLabel}]${TV_BT709_FILTER}[vcolor]`);
  videoLabel = "vcolor";

  // 无转场时只在片头加一个落点音效
  const audioMix: string[] = ["0:a"];

  if (bgm) {
    args.push("-stream_loop", "-1", "-i", bgm);
    filters.push(`[${nextInput}:a]${bgmChain(render, outputSec)}[b]`);
    nextInput++;
    audioMix.push("b");
  }

  if (sfx?.impact) {
    args.push("-i", sfx.impact);
    filters.push(`[${nextInput}:a]${sfxChain(50, sfx.volume)}[fx0]`);
    audioMix.push("fx0");
  }

  let audioMap = "0:a";
  if (audioMix.length > 1) {
    filters.push(
      `${audioMix.map((label) => `[${label}]`).join("")}amix=inputs=${audioMix.length}:duration=first:normalize=0,alimiter=limit=0.95:level=disabled[a]`,
    );
    audioMap = "[a]";
  }

  args.push("-filter_complex", filters.join(";"), "-map", `[${videoLabel}]`, "-map", audioMap, ...encode);
  if (bgm) args.push("-shortest");
  args.push(output);

  await runFfmpeg(args, { cwd: ctx.workspace, signal: ctx.signal, totalMs: totalDurationMs });
}

/** 成片旁边写一份「完成标记」：只有正常合完才算数，中途被杀的残留文件不能复用 */
export function outputMarker(output: string): string {
  return `${output}.ok`;
}

/** 成片文件戳：大小 + mtime 毫秒；验收报告里也记这一份，用于判断报告是否对应这一版成片 */
export function outputStamp(output: string): string {
  const stat = fs.statSync(output);
  return `${stat.size}:${Math.round(stat.mtimeMs)}`;
}

/** 读出完成标记里记录的成片指纹（旧格式只有戳时返回 undefined） */
function markedFingerprint(output: string): string | undefined {
  try {
    const text = fs.readFileSync(outputMarker(output), "utf-8").trim();
    const [fingerprint, stamp] = text.split("\n");
    return stamp === undefined ? undefined : fingerprint;
  } catch {
    return undefined;
  }
}

/**
 * 把合成阶段的计划（分辨率、帧率、期望时长、转场、缺卡/兜底计数）写到工作区，
 * 成片验收在缓存复用路径上也能按同一份计划重放判定。
 */
function writeComposeMeta(workspace: string, meta: ComposeMeta): void {
  fs.writeFileSync(path.join(workspace, COMPOSE_META_FILE), JSON.stringify(meta, null, 2), "utf-8");
}

/**
 * 跑成片验收并落盘报告。
 *
 * 验收失败或不通过都不影响成片本身：`_output.mp4` 已经写完，报告只是如实记录。
 * 只有取消信号会让它抛出（由上层按取消处理）。
 */
async function runOutputQuality(
  ctx: TaskContext,
  output: string,
  workspace: string,
  ctxInput: QualityContext,
  opts: { signal?: AbortSignal } = {},
): Promise<QualityReport> {
  const signal = opts.signal ?? ctx.signal;
  ctx.log(logText("qualityStart"));
  let report: QualityReport;
  try {
    report = await analyzeOutput(output, ctxInput, { signal });
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    ctx.log(logText("qualityError", { reason }), "warn");
    report = {
      checkedAt: new Date().toISOString(),
      status: "fail",
      checks: [{ id: "probe", status: "fail", detail: `成片验收出错：${reason}` }],
      counts: { pass: 0, warn: 0, fail: 1 },
    };
  }
  // 报告写盘失败不影响成片生成
  writeQualityReport(workspace, report);
  const summary = report.checks.filter((c) => c.status !== "pass").map((c) => `${c.id}: ${c.detail}`);
  ctx.log(
    logText("qualitySummary", {
      status:
        report.status === "pass"
          ? logText("qualityPassed")
          : report.status === "warn"
            ? logText("qualityWarnings")
            : logText("qualityFailed"),
      pass: report.counts.pass,
      warn: report.counts.warn,
      fail: report.counts.fail,
    }),
    report.status === "pass" ? "info" : report.status === "warn" ? "warn" : "error",
  );
  for (const check of report.checks) {
    if (check.status === "pass") continue;
    ctx.log(
      check.status === "warn"
        ? logText("qualityItemWarn", { id: check.id, detail: check.detail })
        : logText("qualityItemFail", { id: check.id, detail: check.detail }),
      check.status === "warn" ? "warn" : "error",
    );
  }
  if (summary.length === 0) ctx.log(logText("qualityItemPass", { id: "all", detail: "全部验收项通过" }));
  return report;
}

/** 验收报告是否仍然对得上这一版成片：文件在、指纹与文件戳都一致 */
export function isQualityReportCurrent(output: string, workspace: string, fingerprint?: string): boolean {
  try {
    if (!fs.existsSync(output)) return false;
    const report = readQualityReport(workspace);
    if (!report) return false;
    if (outputStamp(output) !== report.outputStamp) return false;
    const marked = markedFingerprint(output);
    if (fingerprint !== undefined && marked !== undefined && marked !== fingerprint) return false;
    if (fingerprint !== undefined && report.fingerprint !== undefined && report.fingerprint !== fingerprint) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 渲染前契约自检：对账台词/配音/素材/卡片区间/分镜覆盖/文字溢出。
 *
 * error（阻断项）直接终止合成并说明原因，不浪费后续渲染；warning 只记日志提醒，不拦。
 * 通过时返回报告，调用方可留作调试。
 */
export const CONTRACT_REPORT_FILE = "_contract-report.json";

export function enforceRenderContract(
  ctx: TaskContext,
  transcript: Transcript,
  audio: AudioManifest,
  material: MaterialManifest,
  cards: CardManifest | null | undefined,
): ContractReport {
  ctx.log(logText("contractStart"));
  const report = checkRenderContract({
    transcript,
    audio,
    material,
    cards,
    width: ctx.options.width,
    height: ctx.options.height,
  });
  // 报告落盘只用于事后排查，写不进去不影响合成
  try {
    fs.writeFileSync(
      path.join(ctx.workspace, CONTRACT_REPORT_FILE),
      JSON.stringify({ checkedAt: new Date().toISOString(), ...report }, null, 2),
      "utf-8",
    );
  } catch {
    // 忽略
  }
  for (const issue of report.issues) {
    ctx.log(
      issue.level === "error"
        ? logText("contractItemError", { code: issue.code, detail: issue.message })
        : logText("contractItemWarn", { code: issue.code, detail: issue.message }),
      issue.level === "error" ? "error" : "warn",
    );
  }
  if (!report.ok) {
    ctx.log(logText("contractBlocked", { errors: report.counts.error, warnings: report.counts.warning }), "error");
    const detail = report.errors
      .slice(0, 3)
      .map((issue) => issue.message)
      .join("；");
    throw userError("renderContractFailed", 500, { errors: report.counts.error, detail });
  }
  ctx.log(logText("contractPassed", { errors: report.counts.error, warnings: report.counts.warning }));
  return report;
}

/** 验收上下文：计划时长来自排好的时间轴 + 片头片尾章节卡，缺卡/兜底计数与是否有版式卡由合成过程传入 */
function buildQualityContext(
  ctx: TaskContext,
  fps: number,
  fingerprint: string,
  output: string,
  planned: { expectedDurationSec: number; transitionSec: number },
  counts: { missingCards: number; fallbackSections: number; cardsExpected?: boolean },
): QualityContext {
  return {
    width: ctx.options.width,
    height: ctx.options.height,
    fps,
    expectedDurationSec: planned.expectedDurationSec,
    transitionSec: planned.transitionSec,
    missingCards: counts.missingCards,
    ...(counts.cardsExpected !== undefined ? { cardsExpected: counts.cardsExpected } : {}),
    fallbackSections: counts.fallbackSections,
    fingerprint,
    outputStamp: outputStamp(output),
  };
}

/**
 * 素材段上的信息卡也进指纹：换卡、改文案都要重合成。
 *
 * 但 bgImage 要排除 —— 它是素材抽帧的数据 URI（几十 KB），只喂「预览静帧」；
 * 真正进成片的是活的素材，透明信息层不带底图。把它算进来会让指纹随抽帧抖动。
 * 键名排序后再拼，避免同一份 spec 因字段顺序不同算出两个指纹。
 */
/**
 * 信息卡在指纹里的表示：只收「决定画面」的字段。
 *
 * 排除三类：
 *   bgImage / bgSource / videoPath / stillPath —— 渲染产物与底图，不是输入。
 *   bgImage 是 200KB+ 的 data URI；两个路径带工作区绝对路径，
 *   换工作区（另存、迁移）就会让指纹变，画面其实一模一样。
 * 真正代表画面的是 fingerprint（参数指纹），它已经在这里面。
 * 键名排序后再拼，避免同一份 spec 因字段顺序不同算出两个指纹。
 */
export function infoCardKey(spec: CardSpec | undefined): string {
  if (!spec) return "";
  const derived = new Set(["bgImage", "bgSource", "videoPath", "stillPath"]);
  const entries = Object.entries(spec)
    .filter(([key]) => !derived.has(key))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(entries);
}

/**
 * 同段多张信息卡的版式轮换：第 2 张起（index 奇数）不只缩成紧凑叠层，还把同一套数据的
 * 另一种排法用上 —— 统计卡改横排（数字在左、柱状在右，`StatCardSplit`），对比卡改上下叠
 * （`CompareCardStacked`），让连续两张卡不像复制粘贴。
 *
 * 只换 compositionId（同一组件、同一套字段，只是 variant 不同），`variant` 由 `VARIANT_NAME`
 * 从 compositionId 推导，所以字段转发链不用改。已有显式变体（比如模型自己选了 StatCardSplit）
 * 不再动；单卡段落原样返回。返回新数组，不就地改传入的 spec。
 */
export function rotateOverlayLayouts(cards: CardSpec[], width?: number, height?: number, fps?: number): CardSpec[] {
  if (cards.length <= 1) return cards;
  return cards.map((card, index) => {
    if (index % 2 === 0) return { ...card, compact: false };
    const alternate: Partial<Record<CardComposition, CardComposition>> = {
      StatCard: "StatCardSplit",
      CompareCard: "CompareCardStacked",
    };
    const next = alternate[card.compositionId];
    const rotated: CardSpec = { ...card, compact: true, ...(next ? { compositionId: next } : {}) };
    /*
     * 换了 compositionId，画面就变了：必须重算 spec.fingerprint，否则图层文件名与
     * 成片指纹里的卡片指纹仍是轮换前算的（会把横排卡的指纹记成竖排那套，语义错乱）。
     */
    if (next && width && height && fps) rotated.fingerprint = cardFingerprint(rotated, width, height, fps);
    return rotated;
  });
}

/**
 * 成片指纹：把「影响成片的一切输入」压成一个短串。
 *
 * 以前只比对文件大小与 mtime，等于只认「文件还是那个文件」，
 * 却不认「参数还是那套参数」——改了转场、字幕字号、静音间隔、画幅之后，
 * 旧成片照样命中缓存，用户会看到「改了没反应」，还以为是功能坏了。
 *
 * 这里刻意只收真正会写进画面的项：
 * - 字幕文案走 transcriptFingerprint（改错别字必须重合成）
 * - cfg 里与合成无关的（API Key、模型名）一律不收，否则改密钥也会白跑一遍
 */
export function composeFingerprint(
  ctx: TaskContext,
  transcript: Transcript,
  audio: AudioManifest,
  material: MaterialManifest,
  cards: CardManifest | null | undefined,
  cfg: AppConfig,
  fps: number,
): string {
  const options = ctx.options;
  const payload = {
    // 文案与配音
    transcript: transcriptFingerprint(transcript),
    audio: [audio.engine, audio.model, Number(audio.totalDuration.toFixed(3))],
    sentences: audio.paragraphs.flatMap((p) =>
      p.dialogues.flatMap((d) => d.files.map((f) => `${f.file}:${f.duration.toFixed(3)}`)),
    ),
    // 画幅与帧率进片段签名，但成片也直接受它们影响
    frame: `${options.width}x${options.height}@${fps}`,
    // 素材：段落、镜头、兜底标记。缓存文件本身用路径+sig，改动会换文件
    material: material.items.map((item) => [
      item.paragraph,
      item.videoPath ?? "",
      item.fallback ? "fallback" : "real",
      (item.shots ?? []).map((shot) => shot.videoPath ?? "").join(","),
      (item.infoCards ?? []).map((card) => infoCardKey(card)).join("|"),
      item.scenePlan ? JSON.stringify(item.scenePlan) : "",
    ]),
    // 版式：卡片清单和每张卡的指纹，换卡必然重合成
    cards: (cards?.items ?? []).map((spec) => [spec.id, spec.kind, spec.fingerprint ?? "", spec.durationSec]),
    // 合并期参数：这些只在最后一步生效，片段缓存命中也不会更新
    render: {
      transition: numberOrZero(cfg.TRANSITION_DURATION, 0),
      transitionStyle: transitionMode(cfg),
      subtitleInterval: numberOrZero(cfg.SUBTITLE_INTERVAL, 0),
      subtitleFontSize: options.subtitleFontSize ?? numberOrZero(cfg.SUBTITLE_FONT_SIZE, 0),
      subtitleRender: (cfg.SUBTITLE_RENDER ?? "").trim().toLowerCase(),
      subtitleMotion: subtitleMotion(cfg),
      subtitleMaxPageSec: subtitleMaxPageSec(cfg),
      // 动效强度档：改档后整片重合成（片段 / 卡片 / 段落场景各自另有档位进指纹）；
      // standard 不写字段，保证旧成片指纹与缓存完全不变
      ...(animationStyle(cfg) !== "standard" ? { animationStyle: animationStyle(cfg) } : {}),
      titleDuration: numberOrZero(cfg.TITLE_DURATION, 0),
      motion: Math.min(MAX_MOTION_LEVEL, numberOrZero(cfg.CAMERA_MOTION, 0)),
      grade: Math.min(MAX_MOTION_LEVEL, numberOrZero(cfg.COLOR_GRADE, 0)),
      // 信息层上屏时机：Lv5 把 CompareCard 延到左栏主角第一次被提到
      // 3：Lv7 要点不再提前占位（数据卡不留空窗），旧成片要重合成
      // 4：Lv8 信息层按最后一条内容退场淡出，不再整段常驻
      // 5：Lv9 数据卡不再把上屏前早已讲过的要点夹到上屏时刻；退场分两段（板子先淡、压暗罩后揭）
      // 6：Lv10 同一段可按台词换多张信息卡，每张按句区间排窗口、各自退场
      // 7：Lv11 数据卡柱子逐根生长 + 数值滚动，旧的信息层图层与成片必须重渲 / 重合成
      // 8：Lv12 数据卡柱子上限扩到 6 根，旧的信息层图层与成片必须重渲 / 重合成
      // 9：Lv13 数据卡可选折线图 / 饼图（stat.chart），且信息层内也没新的图表形态，旧图层与成片必须重渲 / 重合成
      // 10：Lv14 数据卡大数字按台词念完时刻落定（valueAtSec）；时间线卡未点亮项提亮、对比卡长机构名先缩字号，旧图层与成片必须重渲 / 重合成
      infoLayer: 10,
      // 段落分镜渲染规则版本：换场景模板/转场后旧成片必须重合成
      sceneLayer: SCENE_RENDER_VERSION,
      // 段内拼接规则（叠化切镜、循环接缝叠化）：改了之后旧成片必须重合成
      stitch: SHOT_STITCH_RULE,
      // 调色纹理顺序：1 = 暗角 / 颗粒移到透明信息层合层之后（带层片段另由 fullSignature 的 texafter 重渲）
      gradeTexture: 1,
      // 引文类卡主题：深色 / 纸感 / 混排换档后旧成片（兜底观点卡与整段换场）必须重合成
      cardTheme: cardTheme(cfg),
      // 首帧封面规则：有片头时不走 fade-in、片头第 0 帧就带标题
      cover: 1,
      // 字幕断行 / 长 cue 拆分 / 卡片关键词高亮（词时间到点变色）规则版本：换规则后旧成片必须重合成
      // 8：Remotion 字幕层也按同一套词时间做逐词动效（pop 改为逐词）与关键词到点变色；新增 focus 预设
      // 9：新增 rise（遮罩上升）/ karaoke（卡拉 OK 填色）/ stamp（关键词盖章）三种字幕动效
      // 10：rise 改为单层位移 + 固定遮罩；focus 改为先显形后收模糊（CSS 初始模糊按 0.75 折算）；过期词锚点直接落定；stamp 不再缩放标点；karaoke 无词时间按行分摊
      // 11：字幕默认色改暖白 #f4f1ea、阴影改为分层柔影（ASS 为只画阴影的叠层事件）、每条字幕最多一个强调词
      // 12：pop / focus 高亮词之后的普通词恢复用 \1c 标签（曾误写 {&HEAF1F4&} 导致整句留主色）
      // ANIMATION_STYLE 的档位不在这里升版：standard 输出逐帧不变，非 standard 由上面的 animationStyle 字段区分
      subtitleLayout: 12,
      // 片头/片尾卡与正片之间走黑场（和章节卡一致），避免文字叠在下一段画面上
      introXfade: CARD_XFADE,
      // 种子决定运镜方向与转场顺序，换了必须重合成
      variationSeed: variationSeed(cfg, transcript),
      bgm: options.bgmEnabled ?? bool(cfg.BGM_ENABLED, true),
      bgmVolume: options.bgmVolume ?? numberOrZero(cfg.BGM_VOLUME, BGM_VOLUME),
      bgmFile: (options.bgmFile ?? "").trim(),
      bgmFade: [numberOrZero(cfg.AUDIO_FADE_IN, 0), numberOrZero(cfg.AUDIO_FADE_OUT, 0)],
      videoFade: [numberOrZero(cfg.VIDEO_FADE_IN, 0), numberOrZero(cfg.VIDEO_FADE_OUT, 0)],
      // 结尾规则：2 = 字幕跟着结尾淡出，末段垫等长尾巴（不压落点）
      ending: 2,
      sfx: bool(cfg.SFX_ENABLED, true) ? numberOrZero(cfg.SFX_VOLUME, 0.2) : "off",
      // 片头/片尾/章节：时长决定出不出，任一改动都要重合成
      intro: numberOrZero(cfg.TITLE_DURATION, 0),
      outro: [(cfg.OUTRO_TITLE ?? "").trim(), (cfg.OUTRO_HANDLE ?? "").trim(), numberOrZero(cfg.OUTRO_DURATION, 0)],
      chapter: numberOrZero(cfg.CHAPTER_DURATION, 2),
      // 卡片与正片之间的转场风格：换风格要重合成，否则旧成片会一直沿用
      cardXfade: CARD_XFADE,
      // 成片色彩：统一转 tv 范围 / bt709 并显式写标签，旧成片要按新规则重编码
      finalColor: FINAL_COLOR_RULE,
    },
  };
  return crypto.createHash("sha1").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

/**
 * 标记格式：`<指纹>\n<大小:时间戳>`。
 * 指纹对不上说明参数变了；戳对不上说明文件被改过或没写完，两种情况都不能复用。
 */
export function isComposedOutput(output: string, fingerprint?: string): boolean {
  try {
    if (!fs.existsSync(output) || fs.statSync(output).size === 0) return false;
    const marker = outputMarker(output);
    if (!fs.existsSync(marker)) return false;
    const text = fs.readFileSync(marker, "utf-8").trim();
    const [markedFingerprint, stamp] = text.split("\n");
    if (stamp === undefined) {
      // 老格式（只有戳）：当参数已变，让它重合成一次，之后就走新格式
      return fingerprint === undefined;
    }
    if (fingerprint !== undefined && markedFingerprint !== fingerprint) return false;
    return stamp.trim() === outputStamp(output);
  } catch {
    return false;
  }
}

/** 一段台词拼成纯文本：标题里的增长表述要和原文对账 */
function paragraphBody(transcript: Transcript, paragraph: number): string {
  const para = transcript.paragraphs[paragraph - 1];
  return (para?.dialogues ?? []).map(dialogueText).join(" ");
}

/** 分段渲染 → 合并 → 混入 BGM */
export async function runComposeStage(
  ctx: TaskContext,
  transcript: Transcript,
  audio: AudioManifest,
  material: MaterialManifest,
  cards?: CardManifest | null,
): Promise<string> {
  const output = path.join(ctx.workspace, "_output.mp4");
  const marker = outputMarker(output);

  const cfg = loadConfig();
  const fps = ctx.options.fps > 0 ? ctx.options.fps : num(cfg.FPS, 24);
  // 重算信息卡指纹，让渲染器修复后的旧缓存失效
  for (const item of material.items) {
    if (item.infoCards?.length) {
      // 旧卡标题里的翻倍表述也按原文降级，重渲时一并纠正
      const body = paragraphBody(transcript, item.paragraph);
      item.infoCards = item.infoCards.map((card) =>
        normalizeCard(
          { ...card, title: softenGrowthClaim(card.title, body) },
          cfg,
          ctx.options.width,
          ctx.options.height,
          fps,
        ),
      );
      /*
       * 同段多张信息卡时让版式错落：第 1 张不变（满带居中玻璃板），第 2 张起用紧凑版式
       * ——板子缩到约 0.8 倍并顶到画面上方、压暗罩调轻，让实拍主体透出来；单卡段落保持原样。
       * 第 2 张起还会换用同一套数据的另一种排法（统计卡横排 / 对比卡上下叠，见
       * rotateOverlayLayouts）。这些字段进 infoCardKey → 成片指纹，换版式会自动重合成。
       */
      item.infoCards = rotateOverlayLayouts(item.infoCards, ctx.options.width, ctx.options.height, fps);
    }
  }
  if (cards) {
    for (const spec of cards.items) {
      if (spec.kind === "intro") {
        // 片头标题也要按整篇台词校验「翻倍」，否则封面仍可能夸大数字
        spec.title = softenGrowthClaim(spec.title, transcriptText(transcript));
        // 旧清单没有副标题：补一条并让指纹跟着变，片头才会按新封面重渲
        if (!spec.subtitle) spec.subtitle = introSubtitle(transcript, spec.title);
        // 封面底图要在算成片指纹之前定下来，否则换了素材指纹对不上会反复重渲
        await attachIntroBackdrop(spec, material, ctx.options.width, ctx.options.height, fps);
      }
      if (spec.kind === "chapter" && spec.paragraph) {
        spec.title = softenGrowthClaim(spec.title, paragraphBody(transcript, spec.paragraph));
      }
      // 渲染规则变了（CARD_RENDER_VERSION）也要重算，否则旧任务会一直复用旧卡片视频
      Object.assign(spec, normalizeCard(spec, cfg, ctx.options.width, ctx.options.height, fps));
    }
  }
  // 旧清单没有章节序号，合成前补齐，否则会退回「段号当序号」的老编号
  if (cards) fillChapterNumbers(cards.items, ctx.options.width, ctx.options.height, fps);
  // 观感种子：决定运镜方向与转场顺序，让连续几条视频不撞脸
  const seed = variationSeed(cfg, transcript);
  // 参数一变，旧成片就不再是「这次的成片」，必须重合成
  const fingerprint = composeFingerprint(ctx, transcript, audio, material, cards, cfg, fps);

  if (isComposedOutput(output, fingerprint)) {
    ctx.log(logText("reuseOutput"));
    // 缓存命中也保证有对得上这一版成片的验收报告：旧任务没有报告、或报告与文件戳不符时补跑一次
    if (!isQualityReportCurrent(output, ctx.workspace, fingerprint)) {
      const meta = readComposeMeta(ctx.workspace, fingerprint);
      const reusedCtx: QualityContext = meta
        ? {
            width: meta.width,
            height: meta.height,
            fps: meta.fps,
            ...(meta.expectedDurationSec !== undefined ? { expectedDurationSec: meta.expectedDurationSec } : {}),
            ...(meta.transitionSec !== undefined ? { transitionSec: meta.transitionSec } : {}),
            ...(meta.missingCards !== undefined ? { missingCards: meta.missingCards } : {}),
            ...(meta.cardsExpected !== undefined ? { cardsExpected: meta.cardsExpected } : {}),
            ...(meta.fallbackSections !== undefined ? { fallbackSections: meta.fallbackSections } : {}),
            fingerprint,
            outputStamp: outputStamp(output),
          }
        : {
            width: ctx.options.width,
            height: ctx.options.height,
            fps,
            fingerprint,
            outputStamp: outputStamp(output),
          };
      await runOutputQuality(ctx, output, ctx.workspace, reusedCtx, { signal: ctx.signal });
    }
    ctx.markStage("compose", "skipped", stageText("cached"));
    return output;
  }
  if (fs.existsSync(output) && fs.statSync(output).size > 0) {
    // 分两种原因，方便用户判断是「上次没跑完」还是「改了参数」
    ctx.log(fs.existsSync(marker) ? logText("outputStale") : logText("outputPartial"), "warn");
    fs.rmSync(output, { force: true });
  }
  fs.rmSync(marker, { force: true });

  ctx.markStage("compose", "running");
  enforceRenderContract(ctx, transcript, audio, material, cards);
  const clipsDir = ensureDir(path.join(ctx.workspace, "clips"));
  const subsDir = ensureDir(path.join(ctx.workspace, "subs"));

  const transition = numberOrZero(cfg.TRANSITION_DURATION, 0);
  const mode = transitionMode(cfg);
  const look = lookOptions(cfg);
  if (look.motion > 0 || look.grade > 0) {
    ctx.log(
      logText("lookBoost", {
        motion: look.motion > 0 ? { zh: `${look.motion} 级`, en: `level ${look.motion}` } : { zh: "关", en: "off" },
        grade: look.grade > 0 ? { zh: `${look.grade} 级`, en: `level ${look.grade}` } : { zh: "关", en: "off" },
      }),
    );
  }
  let titleDuration = introDurationFor(cfg, numberOrZero(cfg.TITLE_DURATION, 0));
  let introClip: string | null = null;
  let outroClip: string | null = null;
  /** 实际产物时长，BGM 与总时长都按它算 */
  let introSec = 0;
  let outroActualSec = 0;
  /** 已确认的版式卡渲染失败数：成片会缺这些卡，末尾要明确告诉用户 */
  let missingCards = 0;
  /** 没有可用实拍素材、用设计卡/分镜兜底的段落数 */
  let fallbackSections = 0;

  // 清单里已定好片头/章节/片尾，这里只负责渲染与拼接
  const cardChapters = new Map<number, CardSpec>();
  for (const item of cards?.items ?? []) {
    if (item.paragraph !== undefined && item.kind === "chapter") cardChapters.set(item.paragraph, item);
  }
  const cardTotal = transcript.paragraphs.length;
  /** 字幕联动高亮用卡片主色：优先版式卡主色，其次信息卡主色，最后默认橙红 */
  const highlightAccent =
    cards?.items.find((item) => item.accent)?.accent ??
    material.items.flatMap((item) => item.infoCards ?? []).find((card) => card.accent)?.accent ??
    "#ff5a3c";

  if (cards) {
    const introSpec = cards.items.find((item) => item.kind === "intro");
    if (introSpec) {
      ctx.markStage("compose", "running", stageText("renderIntro"));
      const file = await ensureCardVideo(ctx, introSpec, cardTotal);
      if (file) {
        introClip = file;
        introSec = await clipSeconds(file, introSpec.durationSec);
        // 片头占了标题的时长，ASS 就不再画标题，避免重复
        titleDuration = 0;
        ctx.log(logText("introTitle", { title: introSpec.title }));
      } else {
        missingCards++;
        ctx.log(logText("introCardFailed"), "error");
      }
    }

    const outroSpec = cards.items.find((item) => item.kind === "outro");
    if (outroSpec) {
      ctx.markStage("compose", "running", stageText("renderOutro"));
      const file = await ensureCardVideo(ctx, outroSpec, cardTotal);
      if (file) {
        outroClip = file;
        outroActualSec = await clipSeconds(file, outroSpec.durationSec);
        ctx.log(logText("outroTitle", { title: outroSpec.title }));
      } else {
        missingCards++;
        ctx.log(logText("outroCardFailed"), "error");
      }
    }
  } else {
    // 没开版式阶段时片头时长直接决定是否渲染，失败保留字幕标题
    if (titleDuration > 0) {
      // v2：片头改为首帧即封面，旧的 intro.mp4 不能复用
      const introFile = path.join(ctx.workspace, "intro-v2.mp4");
      if (fs.existsSync(introFile) && fs.statSync(introFile).size > 0) {
        introClip = introFile;
        ctx.log(logText("reuseRemotionIntro"));
      } else {
        ctx.markStage("compose", "running", stageText("renderIntro"));
        const ok = await renderIntro({
          title: transcript.title,
          width: ctx.options.width,
          height: ctx.options.height,
          fps,
          durationSec: titleDuration,
          output: introFile,
          signal: ctx.signal,
        });
        if (ok) {
          introClip = introFile;
          ctx.log(logText("remotionIntroUsed"));
        } else {
          ctx.log(logText("remotionIntroUnavailable"), "warn");
        }
      }
      if (introClip) {
        introSec = titleDuration;
        titleDuration = 0;
      }
    }

    // Remotion 片尾：纯增量，失败就不加，不影响正文
    const outroSec = numberOrZero(cfg.OUTRO_DURATION, 0);
    if (outroSec > 0) {
      const outroFile = path.join(ctx.workspace, "outro.mp4");
      if (fs.existsSync(outroFile) && fs.statSync(outroFile).size > 0) {
        outroClip = outroFile;
        ctx.log(logText("reuseRemotionOutro"));
      } else {
        ctx.markStage("compose", "running", stageText("renderOutro"));
        const ok = await renderOutro({
          title: (cfg.OUTRO_TITLE ?? "").trim() || "关注我，下期见",
          handle: (cfg.OUTRO_HANDLE ?? "").trim() || undefined,
          width: ctx.options.width,
          height: ctx.options.height,
          fps,
          durationSec: outroSec,
          output: outroFile,
          signal: ctx.signal,
        });
        if (ok) {
          outroClip = outroFile;
          ctx.log(logText("remotionOutroUsed"));
        } else {
          ctx.log(logText("remotionOutroUnavailable"), "warn");
        }
      }
      if (outroClip) outroActualSec = outroSec;
    }
  }

  const timeline = {
    titleDuration,
    interval: numberOrZero(cfg.SUBTITLE_INTERVAL, 0),
  };

  /*
   * 结尾淡出会吃进画面末尾；没有片尾卡时在末段后面垫一段等长的尾巴，
   * 让淡出从最后一句念完、字幕落下之后才开始，不压在落点上。
   */
  const endHold = outroClip ? 0 : numberOrZero(cfg.VIDEO_FADE_OUT, 0);

  // 多段且有转场时才补首尾留白
  const bare = planParagraphs(transcript, audio, { ...timeline, padLead: 0, padTail: 0, tailHold: endHold });
  if (bare.length === 0) throw userError("noComposeParagraphs", 500);

  const withTransition = bare.length >= 2 && transition > 0;
  const pad = withTransition ? transition : 0;
  // 片头/片尾挂着时，首末段的转场窗口和中间段一样需要让出来
  const plans =
    pad > 0
      ? planParagraphs(transcript, audio, {
          ...timeline,
          padLead: pad,
          padTail: pad,
          leadCard: Boolean(introClip),
          tailCard: Boolean(outroClip),
          tailHold: endHold,
        })
      : bare;

  const contentMs = plans.reduce((sum, p) => sum + p.duration * 1000, 0);

  // 段落过场卡：纯增量插入，后续片段整体右移，不需要改时间轴模型
  const chapterSec = Math.max(0, numberOrZero(cfg.CHAPTER_DURATION, 2));
  const useChapters = !cards && chapterSec > 0 && plans.length > 1;
  let chapterCount = 0;
  let chapterMs = 0;
  /** 上一段是不是卡片：卡片前后都走黑场，正片之间保持原来的轮换转场 */
  let afterCard = Boolean(introClip);

  const clips: string[] = [];
  const transitionStyles: string[] = [];
  /** 与 clips 一一对应：段落给字幕，卡片给 null（卡片自带大字，不能再叠一遍） */
  const cueSets: (SubtitleCue[] | null)[] = [];

  /** 片段入列时顺带记下它与前一片段之间的转场风格 */
  const addClip = (file: string, style?: string, cues: SubtitleCue[] | null = null): void => {
    if (clips.length > 0) transitionStyles.push(style ?? xfadeStyle(mode, clips.length, seed));
    clips.push(file);
    cueSets.push(cues);
  };

  if (introClip) addClip(introClip);

  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i];
    if (!plan) continue;

    const materialItem = material.items.find((item) => item.paragraph === plan.index) ?? material.items[i];
    if (!materialItem) throw userError("composeMissingClip", 500, { n: plan.index });

    const materialPaths: string[] = [];
    /*
     * 这一段的画面可能是实拍，也可能叠了一层信息。
     *
     * 有素材时不替换画面：素材照常渲染（保留运镜），信息层做成透明 VP9 叠上去。
     * 只有素材缺失时才退化成「纯卡片整段替代」——那种情况卡片自己就是最终画面。
     */
    const infoSpecs = materialItem.infoCards ?? [];
    /** 成功叠到实拍上的信息层（按上屏顺序） */
    const overlayLayers: string[] = [];
    let cardAsWhole = false;
    /** 用到的分镜场景 spec（给字幕关键词联动高亮用） */
    let sceneSpecs: CardSpec[] = [];

    if (infoSpecs.length > 0) {
      const hasMaterial =
        !materialItem.fallback && Boolean(materialItem.videoPath) && fs.existsSync(materialItem.videoPath ?? "");
      ctx.markStage("compose", "running", stageText("infoLayer", { i: i + 1 }));
      /*
       * 信息层要跟着旁白逐条上屏：把本段的分句时间交给它，
       * 卡片上的要点各自算出「第几秒出现」。分句时间本来就为字幕算过，直接用。
       */
      const sentences = plan.sentences.map((sentence) => ({
        text: sentence.text,
        start: sentence.start,
        duration: sentence.duration,
        ...(sentence.words && sentence.words.length > 0 ? { words: sentence.words } : {}),
      }));

      if (hasMaterial) {
        /*
         * 叠层：素材当底，信息层透明覆盖。同一段可以有多张卡，按台词先后各占一个窗口：
         * planInfoCardWindows 排好每张的上屏时刻与最晚收场时刻，中间允许只留实拍。
         * 某一层渲染失败只少这一张，其余照常叠；全部失败才记 infoLayerMissing。
         */
        const windows = planInfoCardWindows(infoSpecs, sentences, plan.duration);
        for (let k = 0; k < infoSpecs.length; k++) {
          const infoSpec = infoSpecs[k]!;
          const layerPath = await ensureCardLayer(ctx, infoSpec, cardTotal, plan.duration, sentences, windows[k]);
          if (layerPath) {
            overlayLayers.push(layerPath);
            ctx.log(
              logText("infoLayerOverlay", {
                n: plan.index,
                title: infoSpec.title,
                kind: infoSpec.compositionId,
              }),
            );
          } else {
            missingCards++;
            ctx.log(logText("infoLayerMissing", { n: plan.index }), "warn");
          }
        }
      } else {
        // 没有可用素材：整段用第一张卡顶上（卡片自带背景）；后面几张无处可叠，只能放弃
        const infoSpec = infoSpecs[0]!;
        const file = await ensureCardVideo(ctx, infoSpec, cardTotal, plan.duration, sentences);
        if (file) {
          materialPaths.push(file);
          cardAsWhole = true;
          fallbackSections++;
          ctx.log(logText("infoCardReplaces", { n: plan.index, title: infoSpec.title }));
        } else {
          missingCards++;
          ctx.log(logText("infoCardFallback", { n: plan.index }), "warn");
        }
      }
    }

    // 全 Remotion 分镜：没有可用素材时，用本段的分镜场景整屏渲染成一段视频
    const scenePlan = materialItem.scenePlan;
    const hasUsableMaterial =
      !materialItem.fallback && Boolean(materialItem.videoPath) && fs.existsSync(materialItem.videoPath ?? "");
    if (!hasUsableMaterial && materialPaths.length === 0 && scenePlan && scenePlan.scenes.length > 0) {
      ctx.markStage("compose", "running", stageText("infoLayer", { i: i + 1 }));
      const built = await ensureParagraphSceneVideo(
        ctx,
        {
          paragraph: plan.index,
          duration: plan.duration,
          sentences: plan.sentences.map((sentence) => ({
            text: sentence.text,
            start: sentence.start,
            duration: sentence.duration,
            ...(sentence.words && sentence.words.length > 0 ? { words: sentence.words } : {}),
          })),
        },
        scenePlan,
        highlightAccent,
        // 旧草稿里没写死 theme 的场景，渲染时按当前全局 CARD_THEME 解析
        { seed, defaultTheme: cardTheme(cfg), animationStyle: animationStyle(cfg) },
      );
      if (built) {
        materialPaths.push(built.file);
        cardAsWhole = true;
        fallbackSections++;
        sceneSpecs = scenePlan.scenes.map((scene) => scene.spec);
        ctx.log(logText("sceneVideoUsed", { n: plan.index, count: built.scenes.length }));
      } else {
        ctx.log(logText("sceneVideoMissing", { n: plan.index }), "warn");
      }
    }

    // 没有整段卡片/场景时才挑素材：有素材就正常渲染，没素材就出设计卡兜底
    if (materialPaths.length === 0) {
      if (materialItem.fallback || !materialItem.videoPath || !fs.existsSync(materialItem.videoPath)) {
        fallbackSections++;
        materialPaths.push(
          await renderFallbackCard(ctx, plan, clipsDir, fps, highlightAccent, cardTheme(cfg), animationStyle(cfg)),
        );
      } else {
        materialPaths.push(
          materialItem.videoPath,
          ...(materialItem.shots ?? []).map((shot) => shot.videoPath).filter((file) => fs.existsSync(file)),
        );
      }
    }

    // 过场卡插在本段之前，后续片段整体右移即可，音频与字幕都在各自片段内部
    if (cards) {
      const chapterSpec = cardChapters.get(plan.index);
      if (chapterSpec) {
        ctx.markStage("compose", "running", stageText("chapterTransition", { i: i + 1 }));
        const file = await ensureCardVideo(ctx, chapterSpec, cardTotal);
        if (file) {
          addClip(file, CARD_XFADE);
          afterCard = true;
          chapterCount++;
          chapterMs += (await clipSeconds(file, chapterSpec.durationSec)) * 1000;
        } else {
          missingCards++;
          ctx.log(logText("chapterMissing", { n: i + 1, title: chapterSpec.title }), "error");
        }
      }
    } else if (useChapters && i > 0) {
      const chapterFile = path.join(clipsDir, `chapter-${i}.mp4`);
      let ok = fs.existsSync(chapterFile) && fs.statSync(chapterFile).size > 0;

      if (!ok) {
        ctx.markStage("compose", "running", stageText("chapterTransition", { i: i + 1 }));
        ok = await renderChapter({
          title: chapterTitle(plan),
          index: i + 1,
          total: plans.length,
          width: ctx.options.width,
          height: ctx.options.height,
          fps,
          durationSec: chapterSec,
          output: chapterFile,
          signal: ctx.signal,
        });
      }

      if (ok) {
        addClip(chapterFile, CARD_XFADE);
        afterCard = true;
        chapterCount++;
        chapterMs += chapterSec * 1000;
      } else {
        ctx.log(logText("chapterSkipped", { n: i + 1 }), "warn");
      }
    }

    ctx.markStage("compose", "running", stageText("progress", { i: plan.index, total: plans.length }));
    ctx.log(
      logText("sectionCompose", {
        n: plan.index,
        sec: plan.duration.toFixed(1),
        lines: plan.sentences.length,
        shots:
          materialPaths.length > 1
            ? { zh: `，${materialPaths.length} 个镜头`, en: `, ${materialPaths.length} shots` }
            : "",
      }),
    );

    let lastPercent = -1;
    const clip = await renderParagraph(
      ctx,
      plan,
      materialPaths,
      clipsDir,
      (ratio) => {
        const percent = Math.floor((ratio * 100) / 10) * 10;
        if (percent !== lastPercent) {
          lastPercent = percent;
          ctx.markStage(
            "compose",
            "running",
            stageText("progressPercent", { i: plan.index, total: plans.length, percent }),
          );
        }
      },
      cardAsWhole,
      overlayLayers,
      seed,
    );
    // 本段有信息卡 / 分镜场景时，把画面要点对应的台词关键词标在字幕上，旁白念到时联动高亮
    const highlightSpecs = infoSpecs.length > 0 ? infoSpecs : sceneSpecs;
    const highlightPatterns = [...new Set(highlightSpecs.flatMap((spec) => cardHighlightPatterns(spec)))];
    const cues =
      highlightPatterns.length > 0
        ? plan.cues.map((cue) => (cue.style === "Subtitle" ? { ...cue, highlight: highlightPatterns } : cue))
        : plan.cues;
    addClip(clip, afterCard ? CARD_XFADE : undefined, cues);
    afterCard = false;
  }

  if (outroClip) addClip(outroClip, CARD_XFADE);

  const totalDurationMs = contentMs + introSec * 1000 + outroActualSec * 1000 + chapterMs;

  if (chapterCount > 0) {
    ctx.log(
      cards
        ? logText("chapterInsertedCards", { n: chapterCount, sec: (chapterMs / 1000).toFixed(1) })
        : logText("chapterInsertedPlain", { n: chapterCount, sec: chapterSec }),
    );
  }

  ctx.markStage("compose", "running", stageText("merging"));

  // 字幕整片一次性烧上去：片段本身是纯画面，改字号或文案只需重走这一步
  const subsFile = path.join(subsDir, "all.ass");
  const layerFile = path.join(subsDir, "layer.webm");
  const fontSize = subtitleFontSize(cfg, ctx.options);
  const style = assOptions(ctx.options.width, ctx.options.height, fontSize);
  const wantRemotion = (cfg.SUBTITLE_RENDER ?? "").trim().toLowerCase() === "remotion";
  const motion = subtitleMotion(cfg);
  const animStyle = animationStyle(cfg);

  const buildSubs = async (starts: number[]): Promise<SubsLayer | null> => {
    const merged: SubtitleCue[] = [];
    cueSets.forEach((cues, i) => {
      if (!cues) return;
      const offset = starts[i] ?? 0;
      for (const cue of cues) {
        merged.push({
          ...cue,
          start: cue.start + offset,
          end: cue.end + offset,
          ...(cue.marks
            ? {
                marks: cue.marks.map((mark) => ({ at: mark.at, time: Math.round((mark.time + offset) * 1000) / 1000 })),
              }
            : {}),
        });
      }
    });
    if (merged.length === 0) return null;

    // 太长的字幕先切成多条：一条折出四五行会压住信息板
    const split = merged.flatMap((cue) => splitLongCue(cue, style.maxChars, subtitleMaxPageSec(cfg)));
    // 关键词只在真实出现时高亮，每页最多一个强调词；几乎盖满整句的整句改回暖白
    const cues = split.map((cue) => {
      if (cue.style !== "Subtitle" || !cue.highlight || cue.highlight.length === 0) return cue;
      const fitted = fitCueHighlights(cue.text, cue.highlight);
      return fitted.length === 0 ? { ...cue, highlight: undefined } : { ...cue, highlight: fitted };
    });

    if (wantRemotion) {
      // 折行交给后端算，两条路径的断行结果才会逐字一致
      // 词时间锚点也要带上：Remotion 层靠它做逐词动效和关键词到点高亮（与 ASS 同一套 marks）
      const remotionCues = cues.map((cue) => ({
        lines: layoutCueText(cue.text, style).split("\\N"),
        start: cue.start,
        end: cue.end,
        style: cue.style,
        ...(cue.highlight && cue.highlight.length > 0 ? { highlight: cue.highlight } : {}),
        ...(cue.marks && cue.marks.length > 0 ? { marks: cue.marks } : {}),
      }));
      const ok = await renderSubtitleLayer({
        cues: remotionCues,
        fps,
        durationSec: totalDurationMs / 1000,
        output: layerFile,
        signal: ctx.signal,
        accent: highlightAccent,
        motion,
        animationStyle: animStyle,
        ...style,
      });
      if (ok) return { file: layerFile, kind: "webm" };
      ctx.log(logText("remotionSubtitleUnavailable", { reason: lastRenderErrorMessage() }), "warn");
    }

    fs.writeFileSync(subsFile, buildAss(cues, style, highlightAccent, motion, animStyle), "utf-8");
    return { file: "subs/all.ass", kind: "ass" };
  };

  const render = applyCoverFadeIn(renderOptions(cfg, ctx.options), Boolean(introClip));
  if (introClip && numberOrZero(cfg.VIDEO_FADE_IN, 0) > 0) {
    ctx.log(logText("introFadeSkipped"));
  }
  const withTransitions = clips.length >= 2 && withTransition;

  const musicRef = (ctx.options.bgmFile ?? "").trim();
  const bgmEnabled = ctx.options.bgmEnabled ?? bool(cfg.BGM_ENABLED, true);
  let bgm: string | null = null;
  let bgmCustom = false;
  if (bgmEnabled) {
    const prepared = await prepareBgm({
      output: path.join(ctx.workspace, "_bgm.wav"),
      durationSec: totalDurationMs / 1000,
      ref: musicRef,
    });
    bgm = prepared.plan?.file ?? null;
    bgmCustom = Boolean(prepared.plan?.custom);
    if (prepared.reason) ctx.log(prepared.reason, "warn");
    if (!bgm) ctx.log(logText("bgmFailed"), "warn");
  } else {
    ctx.log(logText("bgmOff"));
  }

  // 音效与 BGM 独立：关掉 BGM 也可以保留转场音效
  let sfx: SfxFiles | null = null;
  if (bool(cfg.SFX_ENABLED, true)) {
    const [whoosh, impact] = await Promise.all([ensureSfx("whoosh"), ensureSfx("impact")]);
    if (whoosh || impact) {
      sfx = { whoosh, impact, volume: Math.min(1, numberOrZero(cfg.SFX_VOLUME, 0.2)) };
    } else {
      ctx.log(logText("sfxFailed"), "warn");
    }
  }

  ctx.log(
    logText("mergeSummary", {
      n: clips.length,
      bgm: bgm
        ? {
            zh: ` 并混入${bgmCustom ? "自定义" : "程序合成"} BGM`,
            en: ` with ${bgmCustom ? "custom" : "generated"} BGM`,
          }
        : "",
      transition: withTransitions
        ? {
            zh: `，转场 ${transition}s（${mode === "mixed" ? "轮换" : "淡入淡出"}）`,
            en: `, ${transition}s transitions (${mode === "mixed" ? "alternating" : "crossfade"})`,
          }
        : "",
      sfx: sfx ? { zh: "，已加转场音效", en: ", transition sound effects added" } : "",
    }),
  );

  const encode = [
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    ...TV_BT709_TAGS,
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "44100",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
  ];

  const mergeOptions: MergeOptions = {
    ctx,
    clips,
    buildSubs,
    transition,
    transitionMode: mode,
    transitionStyles,
    seed,
    output,
    encode,
    bgm,
    sfx,
    totalDurationMs,
    render,
  };
  if (withTransitions) await mergeWithTransitions(mergeOptions);
  else await mergeByConcat(mergeOptions);

  if (missingCards > 0) {
    ctx.log(logText("missingCards", { n: missingCards }), "error");
  }
  // 合完才写完成标记：指纹 + 文件戳，下次复用前两样都要对得上
  fs.writeFileSync(marker, `${fingerprint}\n${outputStamp(output)}`, "utf-8");

  // 计划元数据：缓存复用时靠它还原期望时长与业务告警计数，不必重跑合成
  const plannedDurationSec = Math.round(totalDurationMs / 100) / 10;
  const meta: ComposeMeta = {
    fingerprint,
    width: ctx.options.width,
    height: ctx.options.height,
    fps,
    expectedDurationSec: plannedDurationSec,
    transitionSec: withTransitions ? transition : 0,
    missingCards,
    cardsExpected: Boolean(cards?.items.length),
    fallbackSections,
  };
  try {
    writeComposeMeta(ctx.workspace, meta);
  } catch {
    // 元数据写不下只影响下次缓存复用的验收，不影响本次成片
  }

  /*
   * 成片验收：对最终交付物做一次真实探测（容器/分辨率/帧率/音视频流/时长漂移/黑场/音量/长静音），
   * 结果写 _quality-report.json 供界面展示与事后复查；报告不通过也不删除成片。
   */
  await runOutputQuality(
    ctx,
    output,
    ctx.workspace,
    buildQualityContext(
      ctx,
      fps,
      fingerprint,
      output,
      { expectedDurationSec: plannedDurationSec, transitionSec: withTransitions ? transition : 0 },
      { missingCards, fallbackSections, cardsExpected: Boolean(cards?.items.length) },
    ),
  );

  /*
   * 顺手抽一帧当封面。成片开头是 fade-in 的黑场，播放器首屏没有 poster 就是一块黑；
   * 放在这里做，预览页打开时图已经在磁盘上，不必等一次 ffmpeg。
   * 失败不影响成片本身，接口里还会再试一次。
   */
  await ensurePoster(output);

  const missingNote = missingCards > 0 ? ` / 缺 ${missingCards} 张版式卡` : "";
  ctx.markStage("compose", "done", `${clips.length} 段 / ${(totalDurationMs / 1000).toFixed(1)}s${missingNote}`, {
    sections: clips.length,
    seconds: Number((totalDurationMs / 1000).toFixed(1)),
    // 缺卡提示也要结构化，否则前端按 counts 现拼时会把这段丢掉
    ...(missingCards > 0 ? { missingCards } : {}),
  });
  return output;
}
