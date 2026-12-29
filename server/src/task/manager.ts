import fs from "node:fs";
import path from "node:path";
import {
  autoSubtitleFontSize,
  cardAccentPalette,
  cardTheme,
  loadConfig,
  visualMode,
  type AppConfig,
} from "../config.js";
import { newWorkspace } from "../paths.js";
import { persistConfirmed, runScriptStages, sentenceCount } from "../pipeline/script.js";
import { runTtsStage, transcriptFingerprint } from "../pipeline/tts.js";
import { runMaterialStage, saveMaterialManifest, searchCandidates } from "../pipeline/material.js";
import {
  cardFiles,
  cardPrefsSignature,
  cardTopicKey,
  cardTitleKey,
  ensureCardStill,
  MAX_INFO_CARDS,
  MIN_INFO_CARD_SENTENCES,
  nextAccent,
  attachIntroBackdrop,
  buildCards,
  normalizeCard,
  rewriteCardTitle,
  runCardsStage,
  generateInfoCardForParagraph,
  materialFrameDataUri,
  type InfoCardGenOptions,
} from "../pipeline/cards.js";
import { isQualityReportCurrent, runComposeStage } from "../pipeline/compose.js";
import {
  applySceneEdits,
  applySceneStructure,
  generateScenePlanForParagraph,
  generateSceneSpecForRange,
  sceneCarryFrom,
  sceneCarryForSingleScene,
  SCENE_TEMPLATES,
  type SceneEdit,
  type SceneStructureOp,
} from "../pipeline/scenes.js";
import {
  ERRORS,
  errorMessage,
  NO_MUSIC_REASON,
  reasonOf,
  STAGE_TEXT,
  TaskError,
  UNKNOWN_REASON,
  userError,
} from "../errors.js";
import { pick, type Bilingual, type Lang } from "../i18n.js";
import { logText } from "../logs.js";
import { resolveMusicFile } from "../services/bgm.js";
import { downloadMaterial } from "../services/material.js";
import { lastRenderErrorMessage } from "../services/remotion.js";
import { COMPOSE_META_FILE, QUALITY_REPORT_FILE, readQualityReport } from "../services/quality.js";
import { loadLatestTask, saveTaskState } from "./store.js";
import type {
  AudioManifest,
  CardKind,
  CardManifest,
  CardPrefs,
  CardSpec,
  GenerateOptions,
  LogLine,
  MaterialInfo,
  MaterialItem,
  ParagraphScenePlan,
  MaterialManifest,
  RawTranscript,
  PromptSource,
  RenderPatch,
  StageState,
  StageStatus,
  TaskContext,
  TaskEvent,
  TaskState,
  TaskStatus,
  Transcript,
} from "../types.js";

export const STAGE_DEFS: { id: string; label: string }[] = [
  { id: "fetch", label: "获取内容" },
  { id: "write", label: "生成剧本" },
  { id: "split", label: "拆分台词" },
  { id: "tts", label: "合成配音" },
  { id: "material", label: "匹配素材" },
  { id: "cards", label: "生成版式" },
  { id: "compose", label: "合成视频" },
];

/** 合成前是否还缺版式；阶段失败/跳过按「本次不带卡片」处理 */
export function cardsMissingForRender(state: TaskState): boolean {
  const stage = state.stages.find((entry) => entry.id === "cards");
  if (!stage || state.cards) return false;
  return stage.status === "pending" || stage.status === "running";
}

const MAX_LOGS = 300;

const STAGE_ORDER = STAGE_DEFS.map((def) => def.id);

/**
 * 信息卡和片头 / 章节卡共用同一个主色。
 * 版式阶段可能让视觉模型从色板里挑了蓝/绿等非配置主色；信息卡若固定取色板首位，
 * 同一支片里就会一半蓝卡、一半橙卡。优先跟版式清单已选定的主色，清单缺席才回退配置主色。
 */
function cardsAccentOf(state: TaskState | null): string {
  const fromCards = state?.cards?.items.find((item) => item.kind === "intro")?.accent ?? state?.cards?.items[0]?.accent;
  return fromCards || cardAccentPalette(loadConfig())[0] || "#ff5a3c";
}

/**
 * 删文件，失败时退避重试几次。
 *
 * Windows 上正被播放的 mp4 会被读取流占住句柄，rmSync 抛 EPERM。
 * 播放器往往几百毫秒内就释放，重试几次基本能过掉。
 * 返回是否真的删掉了。
 */
function removeWithRetry(file: string, attempts = 4): boolean {
  for (let i = 0; i < attempts; i++) {
    try {
      fs.rmSync(file, { force: true });
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // 不存在也算删干净了
      if (code === "ENOENT") return true;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") return false;
      if (i === attempts - 1) return false;
      // 同步退避：这一步在事件循环外，用短忙等换掉整条流水线的失败
      const until = Date.now() + 120 * (i + 1);
      while (Date.now() < until) {
        /* 等句柄释放 */
      }
    }
  }
  return false;
}

/**
 * 递归删目录，被占用的文件跳过继续删其余的。
 *
 * 目录里可能混着正在被播放的 mp4：直接 rmSync({recursive}) 一撞上就整体失败，
 * 连没被占用的文件也删不掉。这里逐个删，删不掉的重试几次，仍失败就留着。
 */
function removeDirWithRetry(dir: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const target = path.join(dir, name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(target);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      removeDirWithRetry(target);
      continue;
    }
    removeWithRetry(target);
  }
  // 空目录才删得掉；里面还有删不掉的文件就留着
  try {
    fs.rmdirSync(dir);
  } catch {
    /* 剩了删不掉的，忽略 */
  }
}

/** 仅测试用：验证占用兜底不会把删除失败变成异常 */
export const removeWithRetryForTest = removeWithRetry;

/**
 * 点「继续」时该从哪一步接。
 *
 * 只认阶段状态，不看 result / cards / material 这些「上一轮留下的产物」——
 * 用它们做判据会让重新匹配中的任务直接跳去合成，用过期的素材清单出片。
 * 阶段不存在（比如没开版式）不算待补。
 */
export function nextResumeStep(state: TaskState): "match" | "cards" | "compose" | "other" {
  const status = (id: string) => state.stages.find((stage) => stage.id === id)?.status;
  const todo = (id: string) => {
    const s = status(id);
    return s !== undefined && s !== "done" && s !== "skipped";
  };
  // 运行中的部分配音清单不是产物，否则「继续」会跳过 TTS 直接去匹配素材
  const audio = state.audio?.partial ? null : state.audio;

  if (todo("material") && state.transcript && audio) return "match";
  if (todo("cards") && state.material) return "cards";
  if (state.material && state.transcript && audio) return "compose";
  return "other";
}

type Listener = (event: TaskEvent) => void;

export interface MaterialReplacement extends MaterialInfo {
  paragraph: number;
}

class TaskManager {
  private state: TaskState | null = null;
  private controller: AbortController | null = null;
  private listeners = new Set<Listener>();
  private currentStageId: string | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  /** 当前界面语言：任务状态里的日志与文案按它定稿，见 index.ts 的 onRequest */
  private lang: Lang = "zh";

  /** 恢复旧快照会写「应用退出时中断」这类文案，得等第一个请求带来语言之后再做 */
  private restored = false;

  setLang(lang: Lang): void {
    this.lang = lang;
    if (this.restored) return;
    this.restored = true;
    this.restore();
  }

  getState(): TaskState | null {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 单任务模式：未结束时拒绝新任务 */
  start(input: string, options: GenerateOptions, force = false): TaskState {
    const current = this.state;
    if (
      !force &&
      current &&
      (current.status === "running" ||
        current.status === "awaiting_script" ||
        current.status === "awaiting_material" ||
        current.status === "awaiting_cards")
    ) {
      throw userError("busy", 409);
    }
    if (!input.trim()) throw userError("emptyInput", 400);

    const workspace = newWorkspace();
    const now = new Date().toISOString();
    this.state = {
      id: path.basename(workspace),
      input: input.trim(),
      options,
      workspace,
      status: "running",
      stages: STAGE_DEFS.map((d) => ({
        ...d,
        status: "pending" as StageStatus,
      })),
      logs: [],
      transcript: null,
      audio: null,
      material: null,
      cards: null,
      cardPrefs: null,
      result: null,
      quality: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    const controller = new AbortController();
    this.controller = controller;
    this.currentStageId = null;

    this.log(logText("taskStart", { path: workspace }));
    void this.execute(controller);
    return this.state;
  }

  /** 换新工作目录重跑剧本，未传字段沿用原值 */
  regenerate(
    patch: { input?: string; promptSource?: PromptSource; speakers?: { main?: string; guest?: string } } = {},
  ): TaskState {
    const state = this.requireState();
    const options: GenerateOptions = {
      ...state.options,
      promptSource: patch.promptSource ?? state.options.promptSource,
      speakers: {
        main: patch.speakers?.main || state.options.speakers.main,
        guest: patch.speakers?.guest || state.options.speakers.guest,
      },
    };

    const input = patch.input?.trim() || state.input;

    this.controller?.abort();
    this.controller = null;

    return this.start(input, options, true);
  }

  /** 确认剧本，进入配音 */
  confirm(raw?: RawTranscript, patch?: Partial<GenerateOptions>): TaskState {
    const state = this.requireState();
    if (state.status !== "awaiting_script") {
      throw userError("notAwaitingScript", 400);
    }

    const transcript = raw ? persistConfirmed(state.workspace, raw) : state.transcript;
    if (!transcript) throw userError("emptyTranscript", 400);

    this.currentStageId = null;
    state.runStartedAt = Date.now();
    this.clearLogsFrom(state, "tts");

    const before = state.transcript ? transcriptFingerprint(state.transcript) : "";
    if (raw && transcriptFingerprint(transcript) !== before) this.invalidateAfterScript(state);

    if (patch) {
      state.options = { ...state.options, ...patch };
      const voices = Object.values(patch.voiceMap ?? {});
      this.log(
        logText("voiceSettings", {
          engine: state.options.ttsEngine,
          voices: voices.length ? ` · ${voices.join("/")}` : "",
          speed: state.options.ttsSpeed,
        }),
        "info",
        "tts",
      );
    }

    state.transcript = transcript;
    if (raw) this.log(logText("scriptSaved"), "info", "split");
    this.log(
      logText("scriptConfirmed", { n: transcript.paragraphs.length, sent: sentenceCount(transcript) }),
      "info",
      "split",
    );

    const controller = new AbortController();
    this.controller = controller;
    this.setStatus("running");
    this.log(logText("ttsStart"), "info", "tts");
    this.emit();
    void this.executeTts(controller, transcript);
    return state;
  }

  /** 只重做配音，会中断当前一轮 */
  regenerateTts(patch?: Partial<GenerateOptions>): TaskState {
    const state = this.requireState();
    if (!state.transcript) throw userError("noTranscriptForTts", 400);

    if (patch) state.options = { ...state.options, ...patch };

    this.controller?.abort();
    this.controller = null;

    this.invalidateAfterScript(state);
    state.error = null;
    this.currentStageId = null;

    const controller = new AbortController();
    this.controller = controller;
    this.setStatus("running");
    this.log(logText("ttsRegen", { engine: state.options.ttsEngine, speed: state.options.ttsSpeed }), "info", "tts");
    this.emit();
    void this.executeTts(controller, state.transcript);
    return state;
  }

  /** 匹配素材，force 会先作废旧清单与片段；cardPrefs 是素材页选的版式参数 */
  matchMaterial(patch?: Partial<GenerateOptions>, force = false, cardPrefs?: CardPrefs): TaskState {
    const state = this.requireState();
    const retrying = state.status === "failed" || state.status === "cancelled";
    if (state.status === "running" && !force) {
      throw userError("generating", 409);
    }
    if (!force && state.status !== "awaiting_material" && !retrying) {
      throw userError("notAwaitingMaterial", 400);
    }
    if (!force && state.material) throw userError("materialDone", 400);
    if (!state.transcript || !state.audio) {
      throw userError("ttsIncomplete", 400);
    }
    if (cardPrefs && Object.keys(cardPrefs).length > 0) this.mergeCardPrefs(state, cardPrefs);

    if (force) {
      this.controller?.abort();
      this.controller = null;
      fs.rmSync(path.join(state.workspace, "_videos.json"), { force: true });
      this.removeOutput(state.workspace);
      fs.rmSync(path.join(state.workspace, "clips"), { recursive: true, force: true });
      fs.rmSync(path.join(state.workspace, "subs"), { recursive: true, force: true });
      state.material = null;
      state.cards = null;
      state.result = null;
      state.quality = null;
      state.error = null;
      for (const stage of state.stages) {
        if (stage.id === "material" || stage.id === "cards" || stage.id === "compose") {
          stage.status = "pending";
          stage.message = "";
          stage.startedAt = undefined;
          stage.endedAt = undefined;
        }
      }
    }

    if (retrying) {
      fs.rmSync(path.join(state.workspace, "_videos.json"), { force: true });
      for (const stage of state.stages) {
        if (stage.id === "material" && stage.status === "failed") {
          stage.status = "pending";
          stage.message = "";
          stage.startedAt = undefined;
          stage.endedAt = undefined;
        }
      }
      state.error = null;
    }

    // 记下重跑时刻，clearLogsFrom 用它清掉没有 stage 的历史行
    state.runStartedAt = Date.now();
    this.clearLogsFrom(state, "material");

    if (patch) {
      const before = state.options;
      state.options = { ...state.options, ...patch };
      if (state.options.width !== before.width) {
        // 显式设过且等于旧自动值的，才按新画宽换算
        const oldAuto = autoSubtitleFontSize(before.width);
        if (state.options.subtitleFontSize !== undefined && state.options.subtitleFontSize === oldAuto) {
          state.options.subtitleFontSize = autoSubtitleFontSize(state.options.width);
        }
      }
      this.log(logText("materialSource", { source: state.options.materialSource }), "info", "material");
      this.log(logText("resolution", { w: state.options.width, h: state.options.height }), "info", "material");
    }

    this.ensureCardsStage(state);

    const controller = new AbortController();
    this.controller = controller;
    this.setStatus("running");
    this.log(logText("materialStart"), "info", "material");
    this.emit();
    void this.executeMatch(controller, state.transcript, state.audio);
    return state;
  }

  /** 保存手动替换与分辨率；cardPrefs 是素材页里选的版式参数 */
  async confirmMaterial(
    items?: MaterialReplacement[],
    patch?: Partial<GenerateOptions>,
    cardPrefs?: CardPrefs,
  ): Promise<TaskState> {
    const state = this.requireState();
    if ((state.status !== "awaiting_material" && state.status !== "material_ready") || !state.material) {
      throw userError("notAwaitingMaterial", 400);
    }

    // 版式参数要在生成前落库，runCardsStage 读的是 state.cardPrefs
    if (cardPrefs && Object.keys(cardPrefs).length > 0) this.mergeCardPrefs(state, cardPrefs);

    this.controller?.abort();

    if (patch) {
      const before = state.options;
      state.options = { ...state.options, ...patch };
      if (state.options.width !== before.width || state.options.height !== before.height) {
        this.removeOutput(state.workspace);
      }
      if (state.options.width !== before.width) {
        // 显式设过且等于旧自动值的，才按新画宽换算
        const oldAuto = autoSubtitleFontSize(before.width);
        if (state.options.subtitleFontSize !== undefined && state.options.subtitleFontSize === oldAuto) {
          state.options.subtitleFontSize = autoSubtitleFontSize(state.options.width);
        }
      }
      this.log(logText("resolution", { w: state.options.width, h: state.options.height }), "info", "compose");
    }

    const controller = new AbortController();
    this.controller = controller;
    try {
      if (items?.length) await this.applyMaterialChanges(items, controller.signal);
    } catch (error) {
      if (this.controller === controller) this.controller = null;
      if (error instanceof TaskError) throw error;
      throw userError("replaceFailed", 500, { reason: reasonOf(error) });
    } finally {
      if (this.controller === controller) this.controller = null;
    }

    state.result = null;
    state.quality = null;
    // 参数没变就沿用逐段生成的卡片，避免再跑一次 AI 换掉用户刚看到的文案
    const reuseCards =
      Boolean(state.cards?.items.length) && state.cards?.prefsSignature === cardPrefsSignature(state.cardPrefs);
    if (!reuseCards) state.cards = null;
    this.emit();

    /** 确认素材时顺带生成并确认版式，失败则本次不带卡片 */
    this.ensureCardsStage(state);
    if (reuseCards && state.cards) {
      this.markStage("cards", "done", undefined, { cards: state.cards.items.length });
      this.setStatus("material_ready");
      this.log(logText("bothConfirmed"), "info", "compose");
      this.emit();
      return state;
    }
    if (state.transcript) {
      await this.buildAndConfirmCards();
      return state;
    }
    this.setStatus("material_ready");
    this.log(logText("materialConfirmed"), "info", "compose");
    this.emit();
    return state;
  }

  /** 按当前参数生成版式并确认；失败则本次不带卡片，不挡成片 */
  private async buildAndConfirmCards(): Promise<void> {
    const state = this.requireState();
    if (!state.transcript) return;

    const controller = new AbortController();
    this.controller = controller;
    const ctx = this.makeCtx(controller, "cards");
    if (!ctx) return;

    this.setStatus("running");
    this.markStage("cards", "running");
    this.log(logText("cardsStart"), "info", "cards");
    this.emit();

    try {
      const manifest = await runCardsStage(ctx, state.transcript, state.audio, state.material, state.cardPrefs);
      if (!this.state || !this.owns(controller)) return;

      state.cards = manifest;
      // 数字摘要走 counts，前端按语言拼「N 张卡 / N cards」
      this.markStage("cards", "done", undefined, { cards: manifest.items.length });
      this.setStatus("material_ready");
      this.log(
        manifest.items.length > 0
          ? logText("cardsBuilt", { n: manifest.items.length })
          : logText("cardsConfirmedEmpty"),
        "info",
        "cards",
      );
      this.log(logText("bothConfirmed"), "info", "compose");
      this.emit();
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      if (!this.owns(controller)) return;
      // 版式失败不挡成片：退回不带卡片的版本
      state.cards = null;
      this.setStatus("material_ready");
      this.markStage("cards", "skipped", STAGE_TEXT.cardsFailed);
      this.log(
        logText("cardsFailed", { reason: error instanceof Error ? error.message : String(error) }),
        "warn",
        "cards",
      );
      this.emit();
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  /** 换文案或换配色；不占用主 controller，避免打断合成 */
  async rewriteCard(id: string, mode: "text" | "accent" = "text"): Promise<TaskState> {
    const state = this.requireState();
    if (!this.canEditCards(state)) {
      throw userError("cardsNotEditable", 400);
    }
    const manifest = state.cards;
    if (!manifest || !state.transcript) throw userError("emptyCards", 400);

    const index = manifest.items.findIndex((item) => item.id === id);
    const spec = manifest.items[index];
    if (!spec) throw userError("noSuchCard", 400, { id });

    const controller = new AbortController();
    const ctx = this.makeCtx(controller, "cards");
    if (!ctx) throw userError("badState", 500);

    const cfg = loadConfig();
    const used = manifest.items
      .filter((item) => item.kind === spec.kind && item.id !== spec.id)
      .map((item) => item.title)
      .concat(spec.title);

    const next: CardSpec = { ...spec };
    let changed = false;

    if (mode === "text") {
      const title = await rewriteCardTitle(ctx, state.transcript, spec, used);
      if (title) {
        next.title = title;
        changed = true;
      }
    }

    // 没拿到新文案就换配色兜底
    if (!changed) {
      next.accent = nextAccent(spec, cfg);
      this.log(logText("accentChanged", { accent: next.accent }), "info", "cards");
    }

    delete next.videoPath;
    delete next.stillPath;
    manifest.items[index] = normalizeCard(next, cfg, state.options.width, state.options.height, state.options.fps);

    state.result = null;
    state.quality = null;
    this.removeOutput(state.workspace);
    this.reopenCards(state);
    this.log(logText("cardUpdated", { title: manifest.items[index]?.title ?? spec.title }), "info", "cards");
    this.emit();
    return state;
  }

  async cardStill(id: string): Promise<string> {
    const state = this.requireState();
    /*
     * 卡片有两个来源：
     *   state.material.items[].infoCards —— 素材页逐段指定的信息卡（以它为准；一段可有多张）
     *   state.cards.items              —— 版式阶段产出的片头/章节/片尾
     *
     * 素材卡必须优先：版式阶段可能残留同一个 id 的旧规格（比如早先那次
     * 自动生成的信息卡），旧规格没有 bgImage，取到它就会渲染成没有底图的版本。
     */
    const spec =
      state.material?.items.flatMap((item) => item.infoCards ?? []).find((card) => card.id === id) ??
      state.cards?.items.find((item) => item.id === id);
    if (!spec) throw userError("noSuchCard", 400, { id });

    /*
     * 已渲好的直接给文件，不进渲染队列。
     * 生成信息卡时就把静帧渲好了，正常路径应该全是这一支 —— 6 张同时请求也不会排队。
     */
    const { still: cached } = cardFiles(state.workspace, spec);
    if (fs.existsSync(cached) && fs.statSync(cached).size > 0) {
      spec.stillPath = cached;
      return cached;
    }

    const ctx = this.makeCtx(new AbortController(), "cards");
    if (!ctx) throw userError("badState", 500);

    const still = await ensureCardStill(ctx, spec, state.transcript?.paragraphs.length ?? 1);
    if (!still) {
      throw userError("cardStillFailed", 500, { reason: lastRenderErrorMessage() || UNKNOWN_REASON });
    }
    this.emit();
    return still;
  }

  cardVideo(id: string): string {
    const state = this.requireState();
    const spec = state.cards?.items.find((item) => item.id === id);
    if (!spec?.videoPath || !fs.existsSync(spec.videoPath)) {
      throw userError("cardNotRendered", 404);
    }
    return spec.videoPath;
  }

  /** 按当前渲染参数合成 */
  render(patch?: RenderPatch): TaskState {
    const state = this.requireState();
    if (!state.transcript || !state.audio || !state.material) {
      throw userError("nothingToCompose", 400);
    }
    if (state.status === "running") {
      throw userError("composing", 409);
    }
    if (state.status === "awaiting_cards") {
      throw userError("confirmCardsFirst", 400);
    }
    // 只有版式还没跑完才挡合成；失败/跳过时按不带卡片继续
    if (cardsMissingForRender(state)) {
      throw userError("cardsNotBuilt", 400);
    }

    const before = state.options;
    const next: GenerateOptions = { ...before };
    if (patch?.subtitleFontSize !== undefined) next.subtitleFontSize = patch.subtitleFontSize;
    if (patch?.bgmEnabled !== undefined) next.bgmEnabled = patch.bgmEnabled;
    if (patch?.bgmVolume !== undefined) next.bgmVolume = patch.bgmVolume;
    if (patch?.bgmFile !== undefined) next.bgmFile = patch.bgmFile.trim() || undefined;

    if (next.bgmEnabled === false) next.bgmFile = undefined;

    if (next.bgmFile) {
      const resolved = resolveMusicFile(next.bgmFile);
      if (!resolved.file) throw userError("badMusic", 400, { reason: resolved.reason ?? NO_MUSIC_REASON });
    }

    state.options = next;
    state.result = null;
    state.quality = null;
    this.removeOutput(state.workspace);
    state.runStartedAt = Date.now();
    this.clearLogsFrom(state, "compose");

    if ((before.subtitleFontSize ?? 0) !== (next.subtitleFontSize ?? 0)) {
      this.log(logText("subtitleResize"), "info", "compose");
    }

    this.currentStageId = null;
    const controller = new AbortController();
    this.controller = controller;
    this.setStatus("running");
    this.log(
      logText("renderStart", {
        size: next.subtitleFontSize ?? 0,
        bgm: next.bgmEnabled === false ? { zh: "关", en: "off" } : { zh: "开", en: "on" },
        file: next.bgmFile ? ` · ${path.basename(next.bgmFile)}` : "",
      }),
      "info",
      "compose",
    );
    this.emit();
    void this.executeCompose(controller);
    return state;
  }

  /**
   * 一键配置：逐段判断哪几段适合做信息卡，适合的就生成。
   *
   * 每段独立调用一次 AI：「这段讲得清楚吗」必须看这一段自己的台词。
   * 已有的信息卡默认保留，除非 overwrite。
   */
  async applyInfoCardsAuto(
    options: { overwrite?: boolean; onProgress?: (done: number, total: number, paragraph: number) => void } = {},
  ): Promise<{ applied: number[]; skipped: number[]; failed: { paragraph: number; reason: string }[] }> {
    const state = this.requireState();
    if (!state.material) throw userError("noMaterial", 400);
    if (!["awaiting_material", "material_ready", "completed"].includes(state.status)) {
      throw userError("notEditable", 400);
    }

    const paragraphs = state.material.items.map((item) => item.paragraph).sort((a, b) => a - b);
    const applied: number[] = [];
    const skipped: number[] = [];
    const failed: { paragraph: number; reason: string }[] = [];
    /*
     * overwrite 时从空表开始：旧卡正是要被覆盖的对象，留着它们会让自己判成重复。
     */
    const existingCards = options.overwrite ? [] : state.material.items.flatMap((item) => item.infoCards ?? []);
    const usedTopics: string[] = existingCards.map((card) => cardTopicKey(card)).filter((topic) => Boolean(topic));
    const usedTitles: string[] = existingCards.map((card) => cardTitleKey(card)).filter((title) => Boolean(title));

    const pending = options.overwrite
      ? paragraphs.length
      : paragraphs.filter(
          (paragraph) =>
            !(state.material?.items.find((entry) => entry.paragraph === paragraph)?.infoCards?.length ?? 0),
        ).length;
    if (pending > 0) {
      this.log(logText("infoCardBatch", { n: pending }), "info", "material");
      this.emit();
    }

    for (const [index, paragraph] of paragraphs.entries()) {
      const item = state.material.items.find((entry) => entry.paragraph === paragraph);
      if (!item) {
        skipped.push(paragraph);
        continue;
      }
      if (item.infoCards?.length && !options.overwrite) {
        skipped.push(paragraph);
        options.onProgress?.(index + 1, paragraphs.length, paragraph);
        continue;
      }
      try {
        // overwrite：按「还没配过卡」重新判定（fresh），新卡整体替换旧卡；没生成出来时旧卡原样保留
        const cards = await this.applyInfoCard(
          paragraph,
          undefined,
          usedTopics,
          usedTitles,
          undefined,
          options.overwrite === true,
        );
        if (cards.length > 0) {
          applied.push(paragraph);
          for (const card of cards) {
            // 空主题不入表：它会把后面每一段都判成重复（见 cardTopicKey 的注释）
            const topic = cardTopicKey(card);
            if (topic) usedTopics.push(topic);
            const title = cardTitleKey(card);
            if (title) usedTitles.push(title);
            // 逐段留痕：配卡要串行调好几次模型，只报总数用户会以为卡住了
            this.log(
              logText("infoCardAdded", { n: paragraph, kind: card.compositionId, title: card.title }),
              "info",
              "material",
            );
          }
        } else {
          skipped.push(paragraph);
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        failed.push({ paragraph, reason: error instanceof Error ? error.message : String(error) });
      }
      options.onProgress?.(index + 1, paragraphs.length, paragraph);
    }

    this.scheduleSave();
    return { applied, skipped, failed };
  }

  /** 全 Remotion 模式：为一段生成 2~4 个连续场景的分镜计划 */
  private paragraphSceneSentences(paragraph: number): { text: string; duration: number }[] {
    const audioParagraph = this.state?.audio?.paragraphs.find((entry) => entry.index === paragraph);
    return (audioParagraph?.dialogues ?? []).flatMap((dialogue) =>
      dialogue.files.map((file) => ({ text: file.text, duration: file.duration })),
    );
  }

  private paragraphDescription(paragraph: number): string {
    return this.state?.transcript?.paragraphs[paragraph - 1]?.description ?? "";
  }

  private async generateScenePlanFor(
    item: MaterialItem,
    paragraph: number,
    accent: string,
  ): Promise<ParagraphScenePlan | null> {
    const ctx = this.makeCtx(this.controller ?? new AbortController(), "material");
    if (!ctx) return null;

    const sentences = this.paragraphSceneSentences(paragraph);
    if (sentences.length === 0) return null;

    const description = this.paragraphDescription(paragraph);
    const cfg = loadConfig();
    const palette = cardAccentPalette(cfg);
    // 跨段衔接：前面段落的收尾场景模板与已用标题，只传这份短状态，不传前几段的完整分镜
    const carry = sceneCarryFrom(this.state?.material?.items ?? [], paragraph);
    return generateScenePlanForParagraph(
      ctx,
      paragraph,
      description,
      sentences,
      accent,
      palette,
      cardTheme(cfg),
      carry,
    );
  }

  /**
   * 给某一段生成信息卡并挂到 item 上。
   *
   * 单独抽出来是因为两条路径共用：用户手动点「加信息卡」，
   * 以及匹配素材时逐段自动配卡（后者此时 state.material 还没有正式清单，
   * 只能拿到单个 item）。返回 null 表示这段内容不适合做卡。
   *
   * 调用方负责 controller 与状态落盘。
   */
  private async generateInfoCardFor(
    item: MaterialItem,
    paragraph: number,
    total: number,
    accent: string,
    usedTopics?: string[],
    template?: string,
    usedTitles?: string[],
    options: InfoCardGenOptions = {},
  ): Promise<CardSpec[]> {
    const ctx = this.makeCtx(this.controller ?? new AbortController(), "material");
    if (!ctx) return [];

    const audio = this.state?.audio?.paragraphs.find((entry) => entry.index === paragraph);
    const durationSec = Math.max(3, audio?.duration ?? item.duration ?? 5);

    const specs = await generateInfoCardForParagraph(
      ctx,
      paragraph,
      total,
      durationSec,
      accent,
      template,
      usedTopics,
      usedTitles,
      options,
    );
    if (specs.length === 0) return [];

    // 有实拍就抽一帧当底图：素材自带运镜，信息层压在上面画面才是活的。
    // 抽不到（素材丢失等）就退化成纯设计卡，不影响成片。
    let frame: string | undefined;
    if (item.videoPath && fs.existsSync(item.videoPath)) {
      frame = (await materialFrameDataUri(item.videoPath, ctx.options.width, ctx.options.height)) ?? undefined;
    }

    item.fallback = false;
    /*
     * 顺手把静帧渲好。卡片的预览图是懒渲染的，第一次打开素材页才会现渲，
     * 一张要 6 秒上下；不提前做，用户看到的就是一排「卡片预览生成中」。
     * 这一步失败不影响卡片本身，页面仍可按需重渲，所以只记日志。
     */
    for (const spec of specs) {
      if (frame) spec.bgImage = frame;
      try {
        await ensureCardStill(ctx, spec, total);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        this.log(logText("cardPreviewFailed", { n: paragraph }), "warn", "material");
      }
    }
    return specs;
  }

  /**
   * 本段台词分句（与配音清单 / 合成阶段同一套顺序），用来判断哪些句子还没被信息卡覆盖。
   * 配音清单优先；还没有配音时退回剧本分句。
   */
  private infoCardSentenceTexts(paragraph: number): string[] {
    const audio = this.state?.audio?.paragraphs.find((entry) => entry.index === paragraph);
    const fromAudio = (audio?.dialogues ?? []).flatMap((d) => d.files.map((file) => file.text.trim())).filter(Boolean);
    if (fromAudio.length > 0) return fromAudio;
    const para = this.state?.transcript?.paragraphs[paragraph - 1];
    return (para?.dialogues ?? [])
      .flatMap((dialogue) => (Array.isArray(dialogue.contents) ? dialogue.contents : []))
      .map((text) => text.trim())
      .filter(Boolean);
  }

  /**
   * 给某一段配信息卡；template 不传则让模型读完这段台词自己挑（0–3 张）。
   *
   * - 不传 id、这段还没有卡：让模型按台词判定，出 0–3 张；
   * - 不传 id、这段已经有卡：再加一张，只从还没被覆盖的句子里挑（每段最多 MAX_INFO_CARDS 张）；
   * - 传 id：换掉那一张，沿用它的句区间（有的话）重新挑；
   * - fresh=true：一键配置的覆盖模式——当这段还没配过卡，重新判 0–3 张并整体替换旧卡；
   *   没生成出可用卡时旧卡原样保留。
   *
   * 返回本次新生成的卡（换卡时是新换上的那张，id 沿用旧 id）。
   */
  async applyInfoCard(
    paragraph: number,
    template?: string,
    usedTopics?: string[],
    usedTitles?: string[],
    id?: string,
    fresh = false,
  ): Promise<CardSpec[]> {
    const state = this.requireState();
    /*
     * 允许完成态也能改：卡片和实拍一样是「素材」，用户看到成片后想换一张卡
     * 是正常诉求，不该逼他重走整条流水线。改完把旧成片作废即可（见下方 invalidateResult）。
     */
    if (state.status !== "awaiting_material" && state.status !== "material_ready" && state.status !== "completed") {
      throw userError("notEditableState", 400);
    }
    if (!state.material) throw userError("noMaterialForParagraph", 400, { n: paragraph });

    const item = state.material.items.find((entry) => entry.paragraph === paragraph);
    if (!item) throw userError("noMaterialForParagraph", 400, { n: paragraph });

    const current = item.infoCards ?? [];
    // fresh：旧卡正是要被覆盖的对象，对生成来说当这段还没有卡；没生成出来时 current 仍然留在 item 上
    const existing = fresh ? [] : current;
    let target: CardSpec | undefined;
    if (id !== undefined) {
      target = existing.find((card) => card.id === id);
      if (!target) throw userError("noSuchCard", 400, { id });
    } else if (existing.length >= MAX_INFO_CARDS) {
      throw userError("infoCardsFull", 422);
    }
    /** 换某张卡 / 再加一张时的生成约束 */
    const options: InfoCardGenOptions = {};
    if (target) {
      if (target.fromSentence !== undefined && target.toSentence !== undefined) {
        options.within = { from: target.fromSentence, to: target.toSentence };
      }
      options.maxCards = 1;
      options.existingIds = existing.map((card) => card.id);
      // 换卡保留旧 id：新卡直接沿用，前端格子 key 与静帧地址都不用挪
      options.keepId = target.id;
    } else if (existing.length > 0) {
      /*
       * 再加一张：只从还没被覆盖的句子里挑。旧数据 / 手动加的卡可能没有句区间，
       * 那种卡保守地视为覆盖整段（不知道它讲了哪几句，就不要硬塞第二张撞上去）。
       */
      const count = this.infoCardSentenceTexts(paragraph).length;
      const covered = new Array<boolean>(count).fill(false);
      for (const card of existing) {
        if (card.fromSentence !== undefined && card.toSentence !== undefined) {
          for (let i = Math.max(0, card.fromSentence); i <= Math.min(count - 1, card.toSentence); i++)
            covered[i] = true;
        } else {
          covered.fill(true);
        }
      }
      // 至少要剩下一段连续 MIN_INFO_CARD_SENTENCES 句没被覆盖，才值得再配一张
      let run = 0;
      let hasRoom = false;
      for (let i = 0; i < count; i++) {
        if (!covered[i]) {
          run++;
          if (run >= MIN_INFO_CARD_SENTENCES) {
            hasRoom = true;
            break;
          }
        } else {
          run = 0;
        }
      }
      if (count > 0 && !hasRoom) throw userError("noFreeSentences", 422);
      options.forbidden = covered.map((flag, i) => (flag ? i : -1)).filter((i) => i >= 0);
      // 一次只再加一张：由模型从空档里挑出最合适的那一段
      options.maxCards = 1;
      options.existingIds = existing.map((card) => card.id);
    }

    const controller = new AbortController();
    this.controller = controller;
    const ctx = this.makeCtx(controller, "material");
    if (!ctx) throw userError("badState", 500);

    try {
      // 主色跟版式清单（片头/章节卡）一致，避免同一支片两种主题色
      const accent = cardsAccentOf(state);
      // 信息卡不是章节卡，total 只影响「第几页 / 共几页」这类角标，
      // 传段落总数才和成片一致（素材条目数可能因候选替换而变动）
      const total = state.transcript?.paragraphs.length ?? state.material.items.length;

      /*
       * 手动加卡不带使用列表：从其他段落兜底，避免新卡和已在屏上的主题/标题撞车。
       * 当前段里同批的卡互相也要避重：换某张卡时排除它自己，但不排除同段的兄弟卡。
       */
      const others = state.material.items
        .filter((entry) => entry.paragraph !== paragraph)
        .flatMap((entry) => entry.infoCards ?? []);
      const siblings = existing.filter((card) => card.id !== id);
      const topics = usedTopics ?? [...others, ...siblings].map((card) => cardTopicKey(card)).filter(Boolean);
      const titles = usedTitles ?? [...others, ...siblings].map((card) => cardTitleKey(card)).filter(Boolean);

      const generated = await this.generateInfoCardFor(
        item,
        paragraph,
        total,
        accent,
        topics,
        template,
        titles,
        options,
      );
      if (generated.length === 0) return [];

      if (target) {
        // 换：id 沿用旧卡（前端格子 key、静帧地址都凭它对应），其余字段用新卡的
        const replacement: CardSpec = { ...generated[0]!, id: target.id };
        item.infoCards = existing.map((card) => (card.id === target.id ? replacement : card));
        this.invalidateResult(state);
        this.scheduleSave();
        return [replacement];
      }
      item.infoCards = [...existing, ...generated];
      this.invalidateResult(state);
      this.scheduleSave();
      return generated;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw userError("cancelled", 400);
      if (error instanceof TaskError) throw error;
      throw userError("infoCardFailed", 500, { reason: reasonOf(error) });
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  /** 全 Remotion 模式：重新生成某一段的分镜计划（手动“换一批”） */
  async regenerateScenePlan(
    paragraph: number,
    options: { sceneIndex?: number; template?: string } = {},
  ): Promise<ParagraphScenePlan | null> {
    const state = this.requireState();
    if (state.status !== "awaiting_material" && state.status !== "material_ready" && state.status !== "completed") {
      throw userError("notEditableState", 400);
    }
    if (!state.material) throw userError("noMaterialForParagraph", 400, { n: paragraph });
    const item = state.material.items.find((entry) => entry.paragraph === paragraph);
    if (!item) throw userError("noMaterialForParagraph", 400, { n: paragraph });

    const template = typeof options.template === "string" ? options.template.trim() : "";
    if (template && !(SCENE_TEMPLATES as readonly string[]).includes(template)) {
      throw userError("sceneTemplateInvalid", 400, { template });
    }
    const single = options.sceneIndex !== undefined && options.sceneIndex !== null;
    const sceneIndex = single ? Number(options.sceneIndex) : undefined;
    if (single) {
      if (!sceneIndex || !Number.isInteger(sceneIndex) || sceneIndex < 0) {
        throw userError("scenePlanSceneMissing", 400);
      }
      const existing = item.scenePlan;
      if (!existing || !existing.scenes[sceneIndex]) throw userError("scenePlanSceneMissing", 400);
    }

    const controller = new AbortController();
    this.controller = controller;
    try {
      if (single && sceneIndex !== undefined) {
        const existing = item.scenePlan as ParagraphScenePlan;
        const scene = existing.scenes[sceneIndex] as ParagraphScenePlan["scenes"][number];
        const sentences = this.paragraphSceneSentences(paragraph);
        const slice = sentences
          .slice(scene.fromSentence, scene.toSentence + 1)
          .map((sentence) => ({ text: sentence.text, duration: sentence.duration }));
        const ctx = this.makeCtx(controller, "material");
        if (!ctx) throw userError("badState", 500);
        const accent = cardsAccentOf(state);
        const cfg = loadConfig();
        const palette = cardAccentPalette(cfg);
        // 单场重做：避开前一个兄弟场景的模板，已用标题合并其它段与同段其它场
        const carry = sceneCarryForSingleScene(existing, sceneIndex, sceneCarryFrom(state.material.items, paragraph));
        const spec = await generateSceneSpecForRange(
          ctx,
          paragraph,
          this.paragraphDescription(paragraph),
          slice,
          accent,
          palette,
          template || undefined,
          cardTheme(cfg),
          carry,
        );
        if (!spec) return null;
        const nextScenes = existing.scenes.map((entry, index) =>
          index === sceneIndex
            ? {
                ...entry,
                spec: {
                  ...spec,
                  id: entry.spec.id,
                  paragraph: entry.spec.paragraph ?? paragraph,
                  durationSec: 0,
                },
              }
            : entry,
        );
        item.scenePlan = { ...existing, scenes: nextScenes };
        this.invalidateResult(state);
        this.scheduleSave();
        return item.scenePlan;
      }

      const plan = await this.generateScenePlanFor(item, paragraph, cardsAccentOf(state));
      if (!plan) return null;
      item.scenePlan = plan;
      item.infoCards = undefined;
      this.invalidateResult(state);
      this.scheduleSave();
      return plan;
    } catch (error) {
      if (error instanceof TaskError) throw error;
      if (error instanceof Error && error.name === "AbortError") throw userError("cancelled", 400);
      throw userError("scenePlanFailed", 500, { reason: reasonOf(error) });
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  /** 全 Remotion 模式：手动改分镜里的展示文案（按模板支持标题 / 数据 / 对比栏 / 节点 / 步骤） */
  updateScenePlan(paragraph: number, edits: SceneEdit[]): ParagraphScenePlan {
    const state = this.requireState();
    if (state.status !== "awaiting_material" && state.status !== "material_ready" && state.status !== "completed") {
      throw userError("notEditableState", 400);
    }
    const item = state.material?.items.find((entry) => entry.paragraph === paragraph);
    if (!item) throw userError("noMaterialForParagraph", 400, { n: paragraph });
    if (!item.scenePlan) throw userError("scenePlanEmpty", 422);
    item.scenePlan = applySceneEdits(item.scenePlan, edits);
    this.invalidateResult(state);
    this.scheduleSave();
    return item.scenePlan;
  }

  /** 全 Remotion 模式：拆分 / 合并 / 删除场景，句子区间保持连续覆盖 */
  updateSceneStructure(paragraph: number, op: SceneStructureOp): ParagraphScenePlan {
    const state = this.requireState();
    if (state.status !== "awaiting_material" && state.status !== "material_ready" && state.status !== "completed") {
      throw userError("notEditableState", 400);
    }
    const item = state.material?.items.find((entry) => entry.paragraph === paragraph);
    if (!item) throw userError("noMaterialForParagraph", 400, { n: paragraph });
    if (!item.scenePlan) throw userError("scenePlanEmpty", 422);
    const next = applySceneStructure(item.scenePlan, op);
    if (next === item.scenePlan) throw userError("sceneStructureInvalid", 400);
    item.scenePlan = next;
    this.invalidateResult(state);
    this.scheduleSave();
    return item.scenePlan;
  }

  /**
   * 撤掉信息卡，回到实拍。
   * 不传 id：这一段整组撤掉（恢复纯实拍）；传 id：只删那一张，同段其他卡保留。
   */
  clearInfoCard(paragraph: number, id?: string): void {
    const state = this.requireState();
    if (state.status !== "awaiting_material" && state.status !== "material_ready" && state.status !== "completed") {
      throw userError("notEditableState", 400);
    }
    const item = state.material?.items.find((entry) => entry.paragraph === paragraph);
    if (!item) throw userError("noMaterialForParagraph", 400, { n: paragraph });
    if (id !== undefined) {
      const existing = item.infoCards ?? [];
      if (!existing.some((card) => card.id === id)) throw userError("noSuchCard", 400, { id });
      const left = existing.filter((card) => card.id !== id);
      item.infoCards = left.length > 0 ? left : undefined;
    } else {
      item.infoCards = undefined;
    }
    this.invalidateResult(state);
    this.scheduleSave();
  }

  /**
   * 卡片变了就把成片作废。
   *
   * 完成态下改卡片时，旧成片已经不代表当前配置，留着会让用户以为「改了没反应」。
   * 只删成片与标记文件，片段缓存留着 —— 指纹链会判断哪些真的需要重渲。
   */
  private invalidateResult(state: TaskState): void {
    if (!state.result) return;
    /*
     * 用 removeWithRetry 而不是裸 rmSync：用户很可能正在预览页播放这条成片，
     * 文件句柄被占着会抛 EPERM，把「换卡」这类操作整个打断。
     * 标记文件先删，这样即使 mp4 暂时删不掉也不会被当成有效成片复用。
     */
    removeWithRetry(`${state.result}.ok`);
    removeWithRetry(state.result);
    state.result = null;
    state.quality = null;
    if (state.status === "completed") state.status = "material_ready";
  }

  async searchMaterial(paragraph: number, terms?: string[]): Promise<MaterialInfo[]> {
    const state = this.requireState();
    // 完成态也允许检索，落地走 replaceMaterial
    if (
      (state.status !== "awaiting_material" && state.status !== "material_ready" && state.status !== "completed") ||
      !state.material
    ) {
      throw userError("notEditableState", 400);
    }
    const current = state.material.items.find((item) => item.paragraph === paragraph);
    if (!current) throw userError("noMaterialForParagraph", 400, { n: paragraph });

    const controller = new AbortController();
    this.controller = controller;
    const ctx = this.makeCtx(controller, "material");
    if (!ctx) throw userError("badState", 500);

    try {
      const used = new Set(state.material.items.map((item) => item.url));
      const keywords = (terms ?? []).filter((term) => term.trim().length > 0);
      return await searchCandidates(ctx, keywords.length > 0 ? keywords : current.searchTerms, used);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw userError("searchCancelled", 400);
      throw userError("searchFailed", 500, { reason: reasonOf(error) });
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  /** 只换一段实拍，就地生效；卡片与其余段落不动 */
  async replaceMaterial(paragraph: number, candidate: MaterialInfo): Promise<TaskState> {
    const state = this.requireState();
    if (
      (state.status !== "awaiting_material" && state.status !== "material_ready" && state.status !== "completed") ||
      !state.material
    ) {
      throw userError("notEditableState", 400);
    }
    if (!state.material.items.some((item) => item.paragraph === paragraph)) {
      throw userError("noMaterialForParagraph", 400, { n: paragraph });
    }
    if (typeof candidate?.url !== "string" || candidate.url.length === 0) throw userError("badMaterialUrl", 400);

    const controller = new AbortController();
    this.controller = controller;
    let changed: number[];
    try {
      changed = await this.applyMaterialChanges([{ ...candidate, paragraph }], controller.signal);
    } catch (error) {
      if (error instanceof TaskError) throw error;
      throw userError("replaceFailed", 500, { reason: reasonOf(error) });
    } finally {
      if (this.controller === controller) this.controller = null;
    }

    // 换了第一段素材，片头封面底图也要跟着换，素材页预览才不是旧画面
    if (changed.length > 0 && paragraph === 1) {
      const intro = state.cards?.items.find((spec) => spec.kind === "intro");
      if (intro) {
        await attachIntroBackdrop(intro, state.material, state.options.width, state.options.height, state.options.fps);
      }
    }

    // 没换成就别动成片：同 URL 时 applyMaterialChanges 什么都不做
    if (changed.length > 0) this.invalidateResult(state);
    this.emit();
    return state;
  }

  /** 沿用工作目录，从缺失的位置接着跑 */
  retry(): TaskState {
    const state = this.requireState();
    if (state.status !== "failed" && state.status !== "cancelled") {
      throw userError("onlyFailedCanRetry", 400);
    }

    this.controller?.abort();

    for (const stage of state.stages) {
      const abortedMidway = stage.status === "skipped" && stage.message === "已取消";
      if (stage.status === "failed" || abortedMidway) {
        stage.status = "pending";
        stage.message = "";
        stage.startedAt = undefined;
        stage.endedAt = undefined;
      }
    }

    this.currentStageId = null;
    const controller = new AbortController();
    this.controller = controller;
    this.setStatus("running");
    this.log(logText("resumeLog"));
    this.emit();

    /*
     * 从「第一个没做完的阶段」接着跑，不能只看 result / cards / material 有没有值。
     *
     * 以前写的是 `if (state.cards) executeCompose()`，可 cards 和 material 都是
     * 上一轮留下的：用户这轮正在重新匹配素材（material 停在第 2 段），点「继续」
     * 却因为 cards 非空直接跳去合成，用的是过期的素材清单。
     */
    const next = nextResumeStep(state);
    if (next === "match" && state.transcript && state.audio) {
      void this.executeMatch(controller, state.transcript, state.audio);
    } else if (next === "cards") {
      void this.executeCards(controller);
    } else if (next === "compose" && state.transcript && state.audio && state.material) {
      void this.executeCompose(controller);
    } else if (state.transcript && state.audio) {
      void this.executeMatch(controller, state.transcript, state.audio);
    } else if (state.transcript) {
      void this.executeTts(controller, state.transcript);
    } else {
      void this.execute(controller);
    }

    return state;
  }

  cancel(): TaskState {
    const state = this.requireState();
    if (
      state.status !== "running" &&
      state.status !== "awaiting_script" &&
      state.status !== "awaiting_material" &&
      state.status !== "awaiting_cards"
    ) {
      throw userError("nothingToCancel", 400);
    }

    this.controller?.abort();
    this.controller = null;

    for (const stage of state.stages) {
      if (stage.status === "running") {
        stage.status = "skipped";
        stage.message = "已取消";
        stage.endedAt = Date.now();
      }
    }

    this.clearPartialAudio();
    this.setStatus("cancelled");
    this.log(logText("cancelled"), "warn");
    this.emit();
    return state;
  }

  /** 作废配音及下游产物；缓存按文件存在与否命中，必须物理删除 */
  private invalidateAfterScript(state: TaskState): void {
    const ws = state.workspace;
    fs.rmSync(path.join(ws, "_durations.json"), { force: true });
    fs.rmSync(path.join(ws, "_videos.json"), { force: true });
    this.removeOutput(ws);
    fs.rmSync(path.join(ws, "_bgm.wav"), { force: true });
    /*
     * clips/ 里的 mp4 可能正被素材页的 <video> 播放着，句柄没释放时递归删会抛
     * EPERM 并中断整个操作。逐个文件重试，删不掉就留着 —— 素材清单和片段签名
     * 都已清空，残留文件不会被复用，只是占点磁盘。
     */
    removeDirWithRetry(path.join(ws, "clips"));
    removeDirWithRetry(path.join(ws, "subs"));
    removeDirWithRetry(path.join(ws, "cards"));

    // 逐句音频同名复用，需一并清掉
    try {
      for (const name of fs.readdirSync(ws)) {
        if (/^\d+_\d+_\d+\.(wav|mp3|words\.json)$/i.test(name)) fs.rmSync(path.join(ws, name), { force: true });
      }
    } catch {
      // 工作目录不存在，跳过
    }

    state.audio = null;
    state.material = null;
    state.cards = null;
    state.result = null;
    state.quality = null;
    state.runStartedAt = Date.now();
    this.clearLogsFrom(state, "tts");
    for (const stage of state.stages) {
      if (stage.id === "tts" || stage.id === "material" || stage.id === "cards" || stage.id === "compose") {
        stage.status = "pending";
        stage.message = "";
        stage.startedAt = undefined;
        stage.endedAt = undefined;
      }
    }
  }

  /**
   * 清掉某阶段及其下游的日志。
   *
   * 光按 stage 过滤不够：日志没有显式 stage 时会回落到 currentStageId，
   * 而它在阶段切换时被置空，于是「第 N 段就绪」这类行落了 undefined，
   * 绕过 stale 判断活下来 —— 用户点「重新生成」后旧日志仍挂在页面上。
   * 所以再按时间兜一道：早于本次开跑时刻的行一律清掉。
   */
  private clearLogsFrom(state: TaskState, stageId: string): void {
    const from = STAGE_ORDER.indexOf(stageId);
    if (from < 0) return;
    const stale = new Set(STAGE_ORDER.slice(from));
    const since = state.runStartedAt;
    state.logs = state.logs.filter((line) => {
      if (stale.has(line.stage ?? "")) return false;
      // 没有 stage 的历史行：只保留本次开跑之后写进来的
      if (!line.stage && since) return Date.parse(line.time) >= since;
      return true;
    });
  }

  /**
   * 删成片。
   *
   * Windows 上正在播放的 mp4 被读取流占着句柄，rmSync 会抛 EPERM；让它冒出来
   * 会让「继续 / 重新生成 / 确认素材」整个失败。所以重试几次，仍删不掉就留到下次
   * （指纹比对会发现参数变了，自然重合成，见 compose 的 isComposedOutput）。
   */
  private removeOutput(workspace: string): void {
    const target = path.join(workspace, "_output.mp4");
    const marker = `${target}.ok`;
    removeWithRetry(marker);
    // 标记先删：标记没了，即使文件删不掉也不会被当成有效成片复用
    if (!removeWithRetry(target)) {
      this.log(logText("oldVideoBusy"), "warn", "compose");
    }
    // 成片作废时一并清掉验收报告与合成计划，避免下次拿旧报告对不上新成片
    removeWithRetry(path.join(workspace, QUALITY_REPORT_FILE));
    removeWithRetry(path.join(workspace, COMPOSE_META_FILE));
  }

  /** 只作废被替换段落的片段 */
  private invalidateClips(state: TaskState, paragraphs: number[]): void {
    this.removeOutput(state.workspace);
    for (const paragraph of paragraphs) {
      const clip = path.join(state.workspace, "clips", `${paragraph}.mp4`);
      fs.rmSync(clip, { force: true });
      fs.rmSync(`${clip}.json`, { force: true });
      fs.rmSync(path.join(state.workspace, "subs", `${paragraph}.ass`), { force: true });
    }
  }

  /** 恢复上次快照，running 阶段视为中断并标成失败 */
  private restore(): void {
    const state = loadLatestTask();
    if (!state) return;

    // 老快照没有 cards 字段
    state.cards = state.cards ?? null;
    // 上次退出时配音没跑完，部分清单不是可用产物，清掉让「继续」重跑 TTS
    if (state.audio?.partial) state.audio = null;

    // 开关打开后，旧任务补一个版式阶段，可以在已有素材上补做
    if (state.material && !state.stages.some((stage) => stage.id === "cards")) {
      const def = STAGE_DEFS.find((entry) => entry.id === "cards");
      const at = state.stages.findIndex((stage) => stage.id === "compose");
      if (def) state.stages.splice(at < 0 ? state.stages.length : at, 0, { ...def, status: "pending" });
      if (state.status === "completed" || state.status === "material_ready") state.status = "awaiting_cards";
    }

    if (state.status === "running") {
      for (const stage of state.stages) {
        if (stage.status === "running") {
          stage.status = "failed";
          stage.message = pick(this.lang, STAGE_TEXT.appQuit);
          stage.endedAt = Date.now();
        }
      }
      state.status = "failed";
      this.recordError(state, ERRORS.interrupted);
    }

    if (state.result && !fs.existsSync(state.result)) {
      state.result = null;
      state.quality = null;
      if (state.status === "completed") state.status = "material_ready";
    }

    // 全 Remotion / 兜底项本来就没有实拍 videoPath，不能因此把整份素材清单（和分镜）作废
    const footageMissing = state.material?.items.some(
      (item) => Boolean(item.videoPath) && !fs.existsSync(item.videoPath),
    );
    if (footageMissing) {
      state.material = null;
      state.result = null;
      state.quality = null;
      state.status = state.audio ? "awaiting_material" : "failed";
      if (state.status === "failed") this.recordError(state, ERRORS.audioMissing);
    }
    // 成片还在、但验收报告与这一版成片对不上（旧任务没有报告、文件被换过）：清掉旧报告，等下次合成或读取时补跑
    if (state.result && state.quality && !isQualityReportCurrent(state.result, state.workspace)) {
      state.quality = null;
    }
    if (!state.result) state.quality = null;
    if (!state.audio && state.transcript) {
      state.status = state.status === "completed" ? "script_confirmed" : state.status;
    }

    this.state = state;
  }

  /** 攒 400ms 写一次，退出前由 flush 兜底 */
  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.state) saveTaskState(this.state);
    }, 400);
    this.saveTimer.unref();
  }

  /** 立即落盘 */
  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.state) saveTaskState(this.state);
  }

  private requireState(): TaskState {
    if (!this.state) throw userError("noTask", 400);
    return this.state;
  }

  /**
   * 流水线内部的 ctx.log 不带 stage 参数，会回落到 currentStageId。
   * 但 currentStageId 只在 markStage("running") 时赋值；阶段收尾消息常常
   * 先 markStage("done") 再 log，这时它已经不再是当前阶段，那批行就落成 undefined，
   * 重跑时清日志会漏掉它们。
   *
   * 所以给它一个默认 stage 兜底（脚本阶段有 fetch/write/split 三个子阶段，
   * 保持 undefined 让它们各自归属；只有单阶段流水线才传 stageId）。
   */
  private makeCtx(controller: AbortController, stageId?: string): TaskContext | null {
    const state = this.state;
    if (!state) return null;
    return {
      input: state.input,
      options: state.options,
      workspace: state.workspace,
      signal: controller.signal,
      // 显式 stageId 优先；否则交给 currentStageId，最后才落到兜底
      log: (text, level) => this.log(text, level, stageId),
      markStage: (id, status, message) => this.markStage(id, status, message),
    };
  }

  private async execute(controller: AbortController): Promise<void> {
    // 脚本阶段在 runScriptStages 内部按 fetch/write/split 各自 markStage，
    // 这里不固定 stage，让日志跟 currentStageId 走。
    const ctx = this.makeCtx(controller);
    if (!ctx) return;

    try {
      const transcript = await runScriptStages(ctx);
      if (!this.state || !this.owns(controller)) return;
      this.state.transcript = transcript;
      this.setStatus("awaiting_script");
      this.log(logText("scriptReady"));
      this.emit();
    } catch (error) {
      this.fail(error, controller);
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  /** 只跑 TTS */
  private async executeTts(controller: AbortController, transcript: Transcript): Promise<void> {
    const ctx = this.makeCtx(controller, "tts");
    if (!ctx) return;

    try {
      // 先挂一个空的部分清单，前端立刻知道「在跑、但还没有可试听段落」
      if (this.state && this.owns(controller)) {
        this.state.audio = {
          engine: ctx.options.ttsEngine,
          model: "",
          paragraphs: [],
          totalDuration: 0,
          fingerprint: transcriptFingerprint(transcript),
          partial: true,
        };
        this.emit();
      }

      const manifest = await runTtsStage(ctx, transcript, (partial) => {
        if (!this.state || !this.owns(controller)) return;
        this.state.audio = partial;
        this.emit();
      });
      if (!this.state || !this.owns(controller)) return;
      this.state.audio = manifest;
      this.log(logText("ttsDone", { n: manifest.paragraphs.length, sec: manifest.totalDuration.toFixed(1) }));
      this.setStatus("awaiting_material");
      this.log(logText("ttsReady"), "info", "material");
      this.emit();
    } catch (error) {
      // 部分清单只在运行中有意义，失败与取消都不留残留，重试从磁盘缓存重新拼
      this.clearPartialAudio();
      this.fail(error, controller);
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  /** 清掉运行中挂的部分配音清单；正式产物不受影响 */
  private clearPartialAudio(): void {
    const state = this.state;
    if (state?.audio?.partial) state.audio = null;
  }

  /** 匹配素材 */
  private async executeMatch(controller: AbortController, transcript: Transcript, audio: AudioManifest): Promise<void> {
    const ctx = this.makeCtx(controller, "material");
    if (!ctx) return;

    try {
      // 逐段推进：每段素材连信息卡、版式卡一起推给前端
      const autoCards = this.state?.options.autoInfoCards !== false;
      // 全 Remotion 模式里卡片就是画面本体：每段都出分镜，不出单张信息卡
      const remotionOnly = visualMode(loadConfig()) === "remotion";
      const usedTopics: string[] = [];
      const usedTitles: string[] = [];
      let carded = 0;
      let cardFailed = 0;

      // 版式并行规划，清单到手后按段号逐张挂入
      const cardCtx = this.makeCtx(controller, "cards");
      const cardsPromise: Promise<CardManifest | null> = cardCtx
        ? runCardsStage(cardCtx, transcript, audio, null, this.state?.cardPrefs).catch((error) => {
            if (!this.owns(controller)) return null;
            this.log(
              logText("cardsFailed", { reason: error instanceof Error ? error.message : String(error) }),
              "warn",
              "cards",
            );
            return null;
          })
        : Promise.resolve(null);
      let planned: CardManifest | null = null;

      if (this.state) {
        this.state.cards = {
          items: [],
          style: "",
          signature: "",
          prefsSignature: cardPrefsSignature(this.state.cardPrefs),
        };
      }

      const material = await runMaterialStage(ctx, transcript, audio, async (item) => {
        if (!this.state || !this.owns(controller)) return;

        // runMaterialStage 期间 state.material 还没赋值，先把已完成的段挂成进行中的清单
        const state = this.state;
        const partial: MaterialManifest = state.material ?? {
          source: state.options.materialSource,
          signature: "",
          items: [],
        };
        const without = partial.items.filter((entry) => entry.paragraph !== item.paragraph);
        state.material = { ...partial, items: [...without, item].sort((a, b) => a.paragraph - b.paragraph) };
        // 素材先露出来，不跟 AI 规划抢时间
        this.emit();

        if (!planned) planned = await cardsPromise;
        if (planned && state.cards) {
          let added = false;
          const append = (match: (spec: CardSpec) => boolean) => {
            const spec = planned?.items.find(match);
            if (spec && !state.cards?.items.some((existing) => existing.id === spec.id)) {
              state.cards?.items.push(spec);
              added = true;
            }
          };
          // 片头挂在第一段前面，章节卡挂在对应段落前面
          if (item.paragraph === 1) {
            // 规划卡时素材还没到位，第一段就绪后补封面底图，素材页预览与成片才一致
            const intro = planned.items.find((spec) => spec.kind === "intro");
            if (intro)
              await attachIntroBackdrop(
                intro,
                state.material,
                state.options.width,
                state.options.height,
                state.options.fps,
              );
            append((spec) => spec.kind === "intro");
          }
          append((spec) => spec.kind === "chapter" && spec.paragraph === item.paragraph);
          if (added) {
            this.log(logText("sectionCardsReady", { n: item.paragraph }), "info", "cards");
            this.emit();
          }
        }

        if (autoCards) {
          const total = transcript.paragraphs.length;
          // 版式清单已由视觉模型选好主色时跟它走，保证信息卡与片头/章节卡同色
          const accent =
            planned?.items.find((item) => item.kind === "intro")?.accent ??
            planned?.items[0]?.accent ??
            cardsAccentOf(state);
          try {
            let sceneDone = false;
            if (remotionOnly) {
              try {
                const plan = await this.generateScenePlanFor(item, item.paragraph, accent);
                if (plan) {
                  item.scenePlan = plan;
                  item.infoCards = undefined;
                  carded++;
                  sceneDone = true;
                  this.log(
                    logText("scenePlan", {
                      n: item.paragraph,
                      count: plan.scenes.length,
                      kinds: plan.scenes.map((scene) => scene.spec.compositionId).join("/"),
                    }),
                    "info",
                    "material",
                  );
                } else {
                  this.log(
                    logText("scenePlanFailed", { n: item.paragraph, reason: "no valid scenes" }),
                    "warn",
                    "material",
                  );
                }
              } catch (error) {
                if (error instanceof Error && error.name === "AbortError") throw error;
                this.log(
                  logText("scenePlanFailed", {
                    n: item.paragraph,
                    reason: error instanceof Error ? error.message : String(error),
                  }),
                  "warn",
                  "material",
                );
              }
            }
            if (!sceneDone) {
              const specs = await this.generateInfoCardFor(
                item,
                item.paragraph,
                total,
                accent,
                usedTopics,
                undefined,
                usedTitles,
              );
              if (specs.length > 0) {
                item.infoCards = specs;
                for (const spec of specs) {
                  // 同上：空主题不入表，否则后面每段都会被判成重复
                  const topic = cardTopicKey(spec);
                  if (topic) usedTopics.push(topic);
                  const title = cardTitleKey(spec);
                  if (title) usedTitles.push(title);
                  this.log(
                    logText("infoCardAdded", { n: item.paragraph, kind: spec.compositionId, title: spec.title }),
                    "info",
                    "material",
                  );
                }
                // 按段计数：一段配了多张也只算一段，摘要里的「已为 N 段生成信息卡」才对
                carded++;
              }
            }
          } catch (error) {
            if (error instanceof Error && error.name === "AbortError") throw error;
            cardFailed++;
            this.log(
              logText("infoCardFailed", {
                n: item.paragraph,
                reason: error instanceof Error ? error.message : String(error),
              }),
              "warn",
              "material",
            );
          }
        }

        this.log(logText("sectionReady", { n: item.paragraph }), "info", "material");
        this.emit();
      });

      if (!this.state || !this.owns(controller)) return;
      if (!planned) planned = await cardsPromise;
      const state = this.state;
      if (planned && state.cards) {
        // 片尾收尾；顺带补上没走到回调的卡（例如段落被跳过）
        state.cards.style = planned.style ?? "";
        state.cards.signature = planned.signature ?? "";
        state.cards.prefsSignature = planned.prefsSignature;
        for (const spec of planned.items) {
          if (!state.cards.items.some((existing) => existing.id === spec.id)) state.cards.items.push(spec);
        }
        this.markStage("cards", "done", undefined, { cards: state.cards.items.length });
        this.log(
          state.cards.items.length > 0
            ? logText("cardsBuilt", { n: state.cards.items.length })
            : logText("cardsConfirmedEmpty"),
          "info",
          "cards",
        );
      } else {
        state.cards = null;
        this.markStage("cards", "skipped", STAGE_TEXT.cardsFailed);
      }

      // markStage 内部会 emit，先赋值再标阶段
      state.material = material;
      this.setStatus("awaiting_material");
      this.markStage("material", "done", undefined, { sections: material.items.length });
      this.log(logText("materialReady", { n: material.items.length }), "info", "material");
      if (autoCards) {
        const failed = cardFailed > 0 ? { zh: `，${cardFailed} 段失败`, en: `, ${cardFailed} failed` } : "";
        this.log(
          remotionOnly
            ? carded > 0
              ? logText("scenePlanSummary", { n: carded, failed })
              : logText("scenePlanNone")
            : carded > 0
              ? logText("infoCardSummary", { n: carded, failed })
              : logText("infoCardNone"),
          "info",
          "material",
        );
      }
      this.log(logText("materialMatched"), "info", "material");
      this.emit();
    } catch (error) {
      this.fail(error, controller);
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  /** 下载选定的替换素材并写回清单，返回真正换掉的段落 */
  private async applyMaterialChanges(next: MaterialReplacement[], signal: AbortSignal): Promise<number[]> {
    const state = this.requireState();
    const manifest = state.material;
    if (!manifest) throw userError("emptyMaterial", 400);

    const byParagraph = new Map(manifest.items.map((item) => [item.paragraph, item]));
    const changed: number[] = [];

    for (const candidate of next) {
      const paragraph = Number(candidate.paragraph);
      const current = byParagraph.get(paragraph);
      if (!current || typeof candidate.url !== "string" || candidate.url.length === 0) continue;
      if (current.url === candidate.url) continue;

      const videoPath = await downloadMaterial(candidate.url, signal);
      const updated: MaterialItem = {
        id: Number(candidate.id ?? current.id),
        url: candidate.url,
        duration: Number(candidate.duration ?? current.duration),
        width: Number(candidate.width ?? current.width),
        height: Number(candidate.height ?? current.height),
        tags: candidate.tags ?? current.tags,
        views: Number(candidate.views ?? current.views),
        isAiGenerated: Boolean(candidate.isAiGenerated),
        imageUrl: candidate.imageUrl ?? current.imageUrl,
        videoPath,
        paragraph,
        searchTerms: current.searchTerms,
        source: candidate.source ?? current.source,
        license: candidate.license ?? current.license,
        sourceUrl: candidate.sourceUrl ?? current.sourceUrl,
      };
      byParagraph.set(paragraph, updated);
      changed.push(paragraph);
      this.log(logText("clipReplaced", { n: paragraph, label: updated.tags || updated.id }), "info", "material");
    }

    if (changed.length === 0) return changed;

    manifest.items = manifest.items.map((item) => byParagraph.get(item.paragraph) ?? item);
    saveMaterialManifest(state.workspace, manifest);
    this.invalidateClips(state, changed);
    this.emit();
    return changed;
  }

  private cardStagePresent(state: TaskState): boolean {
    return state.stages.some((stage) => stage.id === "cards");
  }

  /** 按 STAGE_DEFS 的顺序补进 cards 阶段，已存在则不动 */
  private ensureCardsStage(state: TaskState): void {
    if (this.cardStagePresent(state)) return;
    const def = STAGE_DEFS.find((stage) => stage.id === "cards");
    if (!def) return;
    const order = STAGE_DEFS.findIndex((stage) => stage.id === "cards");
    const before = state.stages.filter((stage) => STAGE_DEFS.findIndex((d) => d.id === stage.id) < order).length;
    state.stages.splice(before, 0, { ...def, status: "pending" });
  }

  /**
   * 已确认、已出片也允许改，改完自动回到待确认。
   *
   * awaiting_material / material_ready 必须算进来：版式已并进素材页，
   * 用户在这页就能直接对片头/章节卡点「换一个」，此时任务状态正是这两个。
   */
  private canEditCards(state: TaskState): boolean {
    if (!state.cards) return false;
    return (
      state.status === "awaiting_cards" ||
      state.status === "cards_ready" ||
      state.status === "completed" ||
      state.status === "awaiting_material" ||
      state.status === "material_ready"
    );
  }

  /** 补建缺失的卡片：只补 wanted 里的类型，规则在 cards.ts 的 buildCards 里 */
  private buildCardsFor(
    cfg: AppConfig,
    state: TaskState,
    wanted: Set<CardKind>,
    secs: Partial<Record<CardKind, number>>,
    accent: string | null,
  ): CardSpec[] {
    const transcript = state.transcript;
    if (!transcript) return [];

    const { width, height, fps } = state.options;
    const palette = cardAccentPalette(cfg);
    const color = accent ?? state.cardPrefs?.accent ?? palette[0] ?? "#ff5a3c";
    return buildCards(cfg, transcript, wanted, secs, color, width, height, fps);
  }

  /**
   * 合并版式页改的配色与时长，没传的沿用旧值。
   * 时长 0 表示这次不出这类卡，判空只能用 undefined，不能用真假值。
   */
  private mergeCardPrefs(state: TaskState, patch: CardPrefs = {}): void {
    const current = state.cardPrefs ?? {};
    const wanted = typeof patch.accent === "string" ? patch.accent.trim().toLowerCase() : "";
    const accent = wanted ? cardAccentPalette(loadConfig()).find((c) => c.toLowerCase() === wanted) : undefined;
    if (wanted && !accent) throw userError("badAccent", 400);

    const pickSec = (raw: number | undefined, fallback: number | undefined, label: Bilingual) => {
      if (raw === undefined) return fallback;
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0 || value > 15) {
        throw userError("durationRange", 400, { label });
      }
      return Math.round(value * 10) / 10;
    };

    const next: CardPrefs = {};
    const finalAccent = accent ?? current.accent;
    if (finalAccent) next.accent = finalAccent;

    const intro = pickSec(patch.introDurationSec, current.introDurationSec, { zh: "片头", en: "Intro" });
    const chapter = pickSec(patch.chapterDurationSec, current.chapterDurationSec, { zh: "章节卡", en: "Chapter card" });
    const outro = pickSec(patch.outroDurationSec, current.outroDurationSec, { zh: "片尾", en: "Outro" });
    if (intro !== undefined) next.introDurationSec = intro;
    if (chapter !== undefined) next.chapterDurationSec = chapter;
    if (outro !== undefined) next.outroDurationSec = outro;

    const filled = Object.values(next).some((value) => value !== undefined);
    state.cardPrefs = filled ? next : null;
  }

  /**
   * 版式改完后把任务拉回「待确认」，让成片作废重合成。
   *
   * 版式已并进素材页，用户在 awaiting_material / material_ready 下改卡时
   * 不该把状态改成 awaiting_cards —— 那会让 derivePhase 判成另一个页面，
   * 而且素材本身还是好的，没必要回到「等素材确认」。只在真是版式步骤时才改。
   */
  private reopenCards(state: TaskState): void {
    if (state.status === "awaiting_cards") return;
    if (state.status === "awaiting_material" || state.status === "material_ready") {
      this.log(logText("cardsChangedResume"), "warn", "cards");
      return;
    }
    this.setStatus("awaiting_cards");
    this.log(logText("cardsChangedConfirm"), "warn", "cards");
  }

  private async executeCards(controller: AbortController, resetStage = false): Promise<void> {
    const ctx = this.makeCtx(controller, "cards");
    const state = this.state;
    if (!ctx || !state?.transcript) return;

    try {
      if (resetStage) {
        for (const stage of state.stages) {
          if (stage.id === "cards") {
            stage.status = "pending";
            stage.message = "";
            stage.startedAt = undefined;
            stage.endedAt = undefined;
          }
        }
      }

      const manifest = await runCardsStage(ctx, state.transcript, state.audio, state.material, state.cardPrefs);
      if (!this.state || !this.owns(controller)) return;
      this.state.cards = manifest;
      this.setStatus("awaiting_cards");
      this.markStage("cards", "done", undefined, { cards: manifest.items.length });
      this.log(logText("cardsReady"));
      this.emit();
    } catch (error) {
      this.fail(error, controller);
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  private async executeCompose(controller: AbortController): Promise<void> {
    const ctx = this.makeCtx(controller, "compose");
    const state = this.state;
    if (!ctx || !state) return;

    const { transcript, audio, material, cards } = state;
    try {
      if (!transcript || !audio || !material) throw userError("composeIncomplete", 500);
      const output = await runComposeStage(ctx, transcript, audio, material, cards);
      if (!this.state || !this.owns(controller)) return;
      this.state.result = output;
      // 验收报告由合成阶段写盘；这里读回与这一版成片对得上的那一份（读不到 / 对不上就是 null）
      this.state.quality = isQualityReportCurrent(output, this.state.workspace)
        ? readQualityReport(this.state.workspace)
        : null;
      this.setStatus("completed");
      this.log(logText("videoDone", { path: output }));
      this.emit();
    } catch (error) {
      this.fail(error, controller);
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  /** 判断流水线是否仍属于当前任务 */
  private owns(controller: AbortController): boolean {
    return this.controller === controller;
  }

  /** 已被取代的旧流水线不再写状态 */
  private fail(error: unknown, controller?: AbortController): void {
    if (controller && this.controller !== controller) return;
    const state = this.state;
    if (!state) return;

    const aborted = error instanceof Error && error.name === "AbortError";
    const message = errorMessage(error, this.lang);

    for (const stage of state.stages) {
      if (stage.status === "running") {
        stage.status = aborted ? "skipped" : "failed";
        stage.message = aborted ? pick(this.lang, ERRORS.cancelled) : message.slice(0, 200);
        stage.endedAt = Date.now();
      }
    }

    if (aborted) {
      this.setStatus("cancelled");
      this.log(ERRORS.cancelled, "warn");
    } else {
      this.setStatus("failed", message);
      this.log(message, "error");
    }
    this.emit();
  }

  /** 写一条日志：按此刻的界面语言定稿，只留一份，切语言不追改历史 */
  private log(text: string | Bilingual, level: LogLine["level"] = "info", stage?: string): void {
    if (!this.state) return;
    this.state.logs.push({
      time: new Date().toISOString(),
      level,
      text: typeof text === "string" ? text : pick(this.lang, text),
      stage: stage ?? this.currentStageId ?? undefined,
    });
    if (this.state.logs.length > MAX_LOGS) {
      this.state.logs.splice(0, this.state.logs.length - MAX_LOGS);
    }
    this.emit();
  }

  private markStage(
    id: string,
    status: StageStatus,
    message?: string | Bilingual,
    counts?: StageState["counts"],
  ): void {
    const state = this.state;
    if (!state) return;
    const stage: StageState | undefined = state.stages.find((s) => s.id === id);
    if (!stage) return;

    stage.status = status;
    if (message !== undefined) {
      stage.message = typeof message === "string" ? message : pick(this.lang, message);
    }
    if (counts !== undefined) stage.counts = counts;
    if (status === "running") {
      stage.startedAt = Date.now();
      this.currentStageId = id;
    }
    if (status === "done" || status === "failed" || status === "skipped") stage.endedAt = Date.now();
    this.emit();
  }

  private setStatus(status: TaskStatus, error?: string): void {
    if (!this.state) return;
    this.state.status = status;
    this.state.error = error ?? null;
    this.state.updatedAt = new Date().toISOString();
  }

  /** 写失败原因：同样按此刻的界面语言定稿 */
  private recordError(state: TaskState, text: Bilingual): void {
    state.error = pick(this.lang, text);
  }

  private emit(): void {
    if (this.state) this.state.updatedAt = new Date().toISOString();
    this.scheduleSave();
    const event: TaskEvent = { type: "snapshot", state: this.state };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // 忽略单个订阅者的异常
      }
    }
  }
}

export const taskManager = new TaskManager();
