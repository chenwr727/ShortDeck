import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  applyInfoCard,
  cardStillUrl,
  clearInfoCard,
  materialPreviewUrl,
  regenerateScenePlan,
  replaceMaterial,
  rewriteCard,
  saveScenePlan,
  saveSceneStructure,
  type SceneEditPayload,
  type SceneStructurePayload,
  searchMaterial,
} from "../api";
import { useT } from "../i18n";
import { MATERIAL_STAGE_IDS } from "../phases";
import type { CardPrefs, CardSpec, MaterialInfo, MaterialItem, MaterialManifest, Meta, TaskState } from "../types";
import { Dropdown } from "./Dropdown";
import { ScenePlanTile } from "./ScenePlanTile";
import { ConfigSection, Panel } from "./Panel";
import { LogPanel, StageList } from "./StageList";
import { stepLayout, type StepStage } from "./stepLayout";
import type { RenderFormState } from "./stepTypes";

interface MaterialStepProps {
  task: TaskState;
  busy: boolean;
  error: string;
  /** 手动换过的素材，放在上层以免切步骤丢失 */
  picked: Record<number, MaterialInfo>;
  onPickedChange: (next: Record<number, MaterialInfo>) => void;
  onConfirm: (items: (MaterialInfo & { paragraph: number })[]) => void;
  /** force 表示已匹配过也重来 */
  onMatch: (force?: boolean) => void;
  onRetry: () => void;
  onCancel: () => void;
  onBack: () => void;
  /** 已完成任务回看时，从这里进成片预览 */
  onNext: () => void;
  meta: Meta | null;
  form: RenderFormState;
  onFormChange: (patch: Partial<RenderFormState>) => void;
  /** 换信息卡这类操作直接返回新状态，用它刷新页面数据 */
  onStateChange: (state: TaskState) => void;
  /** 页面内有写任务状态的请求在跑时上报 true，上层据此锁住步骤条与「新建一条」 */
  onLockChange?: (locked: boolean) => void;
  /** 启用版式阶段时，确认按钮指向「成片预览」 */
  nextLabel?: string;
  /** 版式参数：与素材一起确认，确认时一并落库 */
  cardPrefs?: CardPrefs;
  onCardPrefsChange?: (patch: Partial<CardPrefs>) => void;
  /** 版式清单，用来回显每类卡当前时长 */
  cards?: TaskState["cards"];
  cardDefaults?: Meta["cardDefaults"];
}

/**
 * 信息卡静帧。
 *
 * 静帧是懒生成的：第一次请求时后端才现渲染，一张要 6 秒上下。
 * 这里失败重试 4 次、每次等待递增 —— 后端是排队渲染的，立刻重试只会
 * 挤在同一条队伍前面一路空转。正常情况生成信息卡时后端已把静帧渲好，
 * 这里是命中文件，重试只是给「换卡后 / 渲染失败过」兜底。
 */
const STILL_RETRIES = 4;

function CardStill({ id, fingerprint }: { id: string; fingerprint?: string }) {
  const t = useT();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  /** 重试用尽后等用户点一下再试，避免一直显示占位没法救 */
  const [reload, setReload] = useState(0);

  useEffect(() => {
    setAttempt(0);
    setFailed(false);
  }, [id, fingerprint]);

  if (failed) {
    return (
      <button
        className="material-video card-still-empty"
        type="button"
        onClick={() => {
          setFailed(false);
          setAttempt(0);
          // 换一个查询串，让浏览器重新发请求而不是复用失败结果
          setReload((prev) => prev + 1);
        }}
      >
        {t("material.previewRetry")}
      </button>
    );
  }

  const bust = attempt > 0 || reload > 0 ? `${fingerprint ? "&" : "?"}r=${attempt + reload}` : "";

  return (
    <img
      className="material-video"
      src={`${cardStillUrl(id, fingerprint)}${bust}`}
      alt=""
      onError={() => {
        if (attempt < STILL_RETRIES) {
          // 递增等待：后端是排队渲染的，立刻重试只会挤在同一条队伍前面
          const wait = 1500 * (attempt + 1);
          setTimeout(() => setAttempt((prev) => prev + 1), wait);
        } else {
          setFailed(true);
        }
      }}
    />
  );
}

/**
 * 信息卡（叠在某段素材上的那一层）单独占一格。
 *
 * 早先塞在段落格内部，导致那一格比同行的片头/章节卡高出一大截，
 * 3 列网格的高低差全乱。拆成独立格子后每格高度只由自己的内容决定。
 */
function InfoCardTile({
  spec,
  paragraph,
  locked,
  cardBusy,
  count,
  onToInfoCard,
  onDropInfoCard,
}: {
  spec: CardSpec;
  paragraph: number;
  locked: boolean;
  /** 正在忙的段号、动作与目标卡：只有被点的那一个按钮显示进度，别的保持原文案 */
  cardBusy: { paragraph: number; action: "apply" | "clear"; id?: string } | null;
  /** 这一段一共几张卡（超过 1 张时角标标出第几张） */
  count: number;
  onToInfoCard: (paragraph: number, template?: string, id?: string) => Promise<void>;
  onDropInfoCard: (paragraph: number, id?: string) => Promise<void>;
}) {
  const t = useT();
  // 同一段可能有好几张卡：只有点中的那张显示进度。整段清空（不带 id）时每张都算在处理中
  const mine = cardBusy?.paragraph === paragraph && (!cardBusy.id || cardBusy.id === spec.id);
  const here = mine ? cardBusy!.action : null;
  const range =
    spec.fromSentence !== undefined && spec.toSentence !== undefined
      ? t("material.cardRange", { from: spec.fromSentence + 1, to: spec.toSentence + 1 })
      : "";

  return (
    <div className="timeline-tile is-infocard">
      <CardStill id={spec.id} fingerprint={spec.fingerprint} />
      <div className="material-info">
        <div className="material-title">
          <span className="material-title-text">{t("material.cardLabel")}</span>
          <span className="pill info">{spec.compositionId}</span>
          {count > 1 && range ? <span className="pill">{range}</span> : null}
        </div>
        <div className="material-tags">{spec.title}</div>
        <div className="material-meta">
          {count > 1 && range
            ? t("material.cardMetaRange", { n: paragraph, range, sec: Math.round(spec.durationSec) })
            : t("material.overlayMeta", { n: paragraph, sec: Math.round(spec.durationSec) })}
        </div>
        <div className="material-actions">
          <button
            className="secondary"
            type="button"
            disabled={locked || here !== null}
            onClick={() => void onToInfoCard(paragraph, undefined, spec.id)}
            title={t("material.rejudgeCard")}
          >
            {here === "apply" ? t("common.generating") : t("material.changeCard")}
          </button>
          <button
            className="secondary"
            type="button"
            disabled={locked || here !== null}
            onClick={() => void onDropInfoCard(paragraph, spec.id)}
          >
            {here === "clear" ? t("common.processing") : t("material.clearCard")}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 版式卡（片头 / 章节 / 片尾）在时间线网格里的一格。
 *
 * 和素材格同宽同高，这样「哪张卡插在哪一段前面」能一眼看出来；
 * 底图用服务端已渲好的静帧，和最终成片里那张卡是同一份产物。
 * landscape 决定用 16:9 还是 9:16 的框，和成片画幅一致。
 */
function CardTile({
  spec,
  landscape,
  locked,
  swapping,
  onSwap,
}: {
  spec: CardSpec;
  landscape: boolean;
  locked: boolean;
  /** 正在换文案的卡片 id，0 表示空闲 */
  swapping: string;
  onSwap: (id: string) => Promise<void>;
}) {
  const t = useT();
  const kindLabel =
    spec.kind === "intro" ? t("material.intro") : spec.kind === "chapter" ? t("material.chapter") : t("material.outro");
  const working = swapping === spec.id;
  return (
    <div className={`timeline-tile is-card kind-${spec.kind}${landscape ? " is-landscape" : ""}`}>
      <CardStill id={spec.id} fingerprint={spec.fingerprint} />
      <div className="material-info">
        <div className="material-title">
          <span className="material-title-text">{kindLabel}</span>
          <span className="pill info">{spec.compositionId}</span>
        </div>
        <div className="material-tags">{spec.title}</div>
        <div className="material-meta">
          {spec.kind === "chapter" ? `${t("material.beforeSection", { n: spec.paragraph ?? 0 })} · ` : ""}
          {spec.durationSec}s
        </div>
        <div className="material-actions">
          <button
            className="secondary"
            type="button"
            disabled={locked || working}
            onClick={() => void onSwap(spec.id)}
            title={t("material.changeCardHint")}
          >
            {working ? t("material.changeCardRunning") : t("material.changeOne")}
          </button>
        </div>
      </div>
    </div>
  );
}

interface MaterialTileProps {
  item: MaterialItem;
  candidate?: MaterialInfo;
  manifest: MaterialManifest;
  /** 待确认或已完成，两种状态都能换素材 */
  editable: boolean;
  locked: boolean;
  /** 正在检索 / 正在替换的段号，0 表示空闲 */
  searching: number;
  replacing: number;
  cardBusy: { paragraph: number; action: "apply" | "clear"; id?: string } | null;
  panel: { paragraph: number; list: MaterialInfo[] } | null;
  onFindMore: (item: MaterialItem) => Promise<void>;
  onToInfoCard: (paragraph: number, template?: string, id?: string) => Promise<void>;
  onDropInfoCard: (paragraph: number, id?: string) => Promise<void>;
  onUndo: (paragraph: number) => void;
  onPick: (item: MaterialItem, entry: MaterialInfo) => Promise<void>;
}

/** 素材自身来源的展示名；旧素材没有 source 时由调用方回退到清单来源 */
const PROVIDER_LABELS: Record<string, string> = { pixabay: "Pixabay", pexels: "Pexels", nasa: "NASA" };

function providerLabel(source: string): string {
  return PROVIDER_LABELS[source] ?? source;
}

/**
 * 段落素材格：实拍 + 叠在它上面的信息卡。
 *
 * 信息卡拆成紧随其后的独立格子返回（而不是嵌在里面），
 * 否则这一格会比同行的片头/章节卡高一截，3 列网格的高低差全乱。
 */
function MaterialTile(props: MaterialTileProps) {
  const t = useT();
  const { item, candidate, manifest, editable, locked, searching, replacing, cardBusy, panel } = props;
  const preview = candidate ? candidate.url : materialPreviewUrl(item.paragraph, item.url);
  const info = candidate ?? item;
  const clipSource = info.source ?? manifest.source;
  const infoCards = item.infoCards ?? [];
  const hasCards = infoCards.length > 0;
  // 底部「加信息卡 / 再加一张」只在没有针对单张卡的操作时显示进度
  const adding = cardBusy?.paragraph === item.paragraph && cardBusy.action === "apply" && !cardBusy.id;
  // 按素材自身画幅决定框型：竖屏素材用 9:16，横屏用 16:9，不裁画面
  const landscape = info.width > info.height;

  return (
    <>
      <div className={`timeline-tile is-material${landscape ? " is-landscape" : ""}`}>
        {hasCards ? (
          <video
            className="material-video"
            src={materialPreviewUrl(item.paragraph, item.url)}
            controls
            preload="metadata"
            playsInline
          />
        ) : (
          <video className="material-video" src={preview} controls preload="metadata" playsInline />
        )}
        <div className="material-info">
          <div className="material-title">
            <span className="material-title-text">{t("material.paragraph", { n: item.paragraph })}</span>
            {candidate && <span className="pill info">{t("material.pendingReplace")}</span>}
          </div>
          <div className="material-tags">{info.tags || `#${info.id}`}</div>
          <div className="material-meta">
            {info.duration}s · {info.width}×{info.height} · {providerLabel(clipSource)}
          </div>
          {(info.license || info.sourceUrl) && (
            <div className="material-meta">
              {info.sourceUrl ? (
                <a
                  className="material-source-link"
                  href={info.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  title={t("material.openSource")}
                >
                  {info.license ?? providerLabel(clipSource)}
                </a>
              ) : (
                info.license
              )}
            </div>
          )}
          {/* 换的是底下的实拍，有信息卡时同样需要，所以不看 infoCards */}
          {editable && (
            <div className="material-actions">
              <button
                className="secondary"
                type="button"
                disabled={locked || searching === item.paragraph || replacing === item.paragraph}
                onClick={() => void props.onFindMore(item)}
                title={hasCards ? t("material.changeClipTitle") : t("material.changeClip")}
              >
                {searching === item.paragraph
                  ? t("common.searching")
                  : replacing === item.paragraph
                    ? t("common.processing")
                    : t("material.changeOne")}
              </button>
              {infoCards.length < 3 && (
                <button
                  className="secondary"
                  type="button"
                  disabled={locked || cardBusy?.paragraph === item.paragraph}
                  onClick={() => void props.onToInfoCard(item.paragraph)}
                  title={hasCards ? t("material.addCardMoreHint") : t("material.cardHint")}
                >
                  {adding ? t("common.generating") : hasCards ? t("material.addCardMore") : t("material.addCard")}
                </button>
              )}
              {candidate && (
                <button
                  className="secondary"
                  type="button"
                  disabled={locked}
                  onClick={() => void props.onUndo(item.paragraph)}
                >
                  {t("material.undo")}
                </button>
              )}
            </div>
          )}
        </div>

        {panel?.paragraph === item.paragraph && panel.list.length > 0 && (
          <div className="candidates">
            {panel.list.map((entry) => (
              <button
                className="candidate"
                type="button"
                key={entry.url}
                disabled={locked}
                onClick={() => void props.onPick(item, entry)}
                title={entry.tags || `#${entry.id}`}
              >
                {entry.imageUrl ? (
                  <img src={entry.imageUrl} alt="" loading="lazy" />
                ) : (
                  <span className="candidate-empty" />
                )}
                <span className="candidate-meta">
                  {entry.duration}s · {entry.width}×{entry.height} · {providerLabel(entry.source ?? manifest.source)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 信息卡单独一格，紧跟在段落后面 */}
      {infoCards.map((spec) => (
        <InfoCardTile
          key={spec.id}
          spec={spec}
          paragraph={item.paragraph}
          locked={locked}
          cardBusy={cardBusy}
          count={infoCards.length}
          onToInfoCard={props.onToInfoCard}
          onDropInfoCard={props.onDropInfoCard}
        />
      ))}
    </>
  );
}

/** 第四步：选来源与分辨率 → 匹配素材 → 逐段确认 */
export function MaterialStep(props: MaterialStepProps) {
  const {
    task,
    busy,
    error,
    picked,
    onPickedChange,
    onConfirm,
    onMatch,
    onRetry,
    onCancel,
    onBack,
    onNext,
    meta,
    form,
    onFormChange,
    onStateChange,
    onLockChange,
    nextLabel,
    cardPrefs,
    onCardPrefsChange,
    cards,
    cardDefaults,
  } = props;
  const t = useT();
  const manifest = task.material;
  const awaiting = task.status === "awaiting_material" || task.status === "material_ready";
  const editable = awaiting || task.status === "completed";
  // running 也可能是 compose 在跑
  const materialStage = task.stages.find((stage) => stage.id === "material");
  const matching = task.status === "running" && materialStage?.status === "running";
  const pending = task.status === "running";
  const failed = task.status === "failed" || task.status === "cancelled";
  const cancelled = task.status === "cancelled";
  // 失败或停止且无素材时，允许换来源重来
  const canMatchAgain = failed && !manifest && Boolean(task.audio);

  const stepStage: StepStage = failed
    ? "failed"
    : matching || (pending && !manifest)
      ? "running"
      : manifest
        ? "ready"
        : "setup";
  const layout = stepLayout(stepStage, Boolean(manifest));

  const sourceHint = meta?.materialSources.find((option) => option.id === form.materialSource)?.description;
  const sourceLabel =
    meta?.materialSources.find((option) => option.id === form.materialSource)?.label ?? form.materialSource;
  const resolutionLabel = meta?.resolutions.find((option) => option.id === form.resolution)?.label ?? form.resolution;

  /*
   * 版式卡的画幅跟成片一致：成片是竖屏，卡片就是 9:16。
   * 版式清单本身的 width/height 不在前端类型里，直接用成片分辨率判断。
   */
  const cardLandscape = (task.options.height ?? 0) < (task.options.width ?? 0);

  const [panel, setPanel] = useState<{ paragraph: number; list: MaterialInfo[] } | null>(null);
  const [searching, setSearching] = useState(0);
  /** 正在就地替换的段号 */
  const [replacing, setReplacing] = useState(0);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  /** 正在生成或撤销信息卡的段号、动作与目标卡（不传 id 表示整段 / 再加一张），null 表示空闲 */
  const [cardBusy, setCardBusy] = useState<{ paragraph: number; action: "apply" | "clear"; id?: string } | null>(null);
  /** 正在重生成 / 保存分镜的段号与动作 */
  const [sceneBusy, setSceneBusy] = useState<{
    paragraph: number;
    action: "regen" | "save" | "scene" | "structure";
    scene?: number;
  } | null>(null);
  /** 正在换文案的版式卡 id，空串表示空闲 */
  const [swapping, setSwapping] = useState("");

  const locked =
    busy || searching !== 0 || replacing !== 0 || cardBusy !== null || sceneBusy !== null || swapping !== "";

  const actionsLocked = locked || pending;

  // 卸载后只跳过本地提示更新
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 卸载时必须解锁导航
  useLayoutEffect(() => {
    onLockChange?.(locked);
    return () => onLockChange?.(false);
  }, [locked, onLockChange]);

  async function swapCard(id: string) {
    setSwapping(id);
    setNote(null);
    try {
      const next = await rewriteCard(id, "text");
      onStateChange(next);
      if (mountedRef.current) setNote({ text: t("material.cardRewritten") });
    } catch (error) {
      if (mountedRef.current) setNote({ text: error instanceof Error ? error.message : String(error), bad: true });
    } finally {
      if (mountedRef.current) setSwapping("");
    }
  }

  async function regenerateScenes(paragraph: number, options?: { sceneIndex?: number; template?: string }) {
    const single = typeof options?.sceneIndex === "number";
    setSceneBusy({ paragraph, action: single ? "scene" : "regen", ...(single ? { scene: options?.sceneIndex } : {}) });
    setNote(null);
    try {
      onStateChange(await regenerateScenePlan(paragraph, options));
      if (mountedRef.current) {
        setNote({
          text: single ? t("material.sceneSceneRegenerated") : t("material.sceneRegenerated", { n: paragraph }),
        });
      }
    } catch (error) {
      if (mountedRef.current) {
        setNote({ text: error instanceof Error ? error.message : String(error), bad: true });
      }
    } finally {
      if (mountedRef.current) setSceneBusy(null);
    }
  }

  async function saveScenes(paragraph: number, edits: SceneEditPayload[]) {
    setSceneBusy({ paragraph, action: "save" });
    setNote(null);
    try {
      onStateChange(await saveScenePlan(paragraph, edits));
      if (mountedRef.current) setNote({ text: t("material.sceneSaved") });
    } catch (error) {
      if (mountedRef.current) {
        setNote({ text: error instanceof Error ? error.message : String(error), bad: true });
      }
    } finally {
      if (mountedRef.current) setSceneBusy(null);
    }
  }

  async function structureScenes(paragraph: number, op: SceneStructurePayload) {
    setSceneBusy({ paragraph, action: "structure" });
    setNote(null);
    try {
      onStateChange(await saveSceneStructure(paragraph, op));
      if (mountedRef.current) setNote({ text: t("material.sceneStructureDone") });
    } catch (error) {
      if (mountedRef.current) {
        setNote({ text: error instanceof Error ? error.message : String(error), bad: true });
      }
    } finally {
      if (mountedRef.current) setSceneBusy(null);
    }
  }

  /** 本段台词分句（配音清单），分镜格子与信息卡都用它 */
  function paragraphSentences(paragraph: number): string[] {
    const audio = task.audio?.paragraphs.find((entry) => entry.index === paragraph);
    return (audio?.dialogues ?? []).flatMap((dialogue) => dialogue.files.map((file) => file.text));
  }

  /**
   * 配信息卡：不传模板时由模型判断该段适合哪种。
   * 不传 id：这段没有卡时出 0–3 张，已有卡时再加一张（只从没被覆盖的句子里挑）；传 id：换掉那一张。
   */
  async function toInfoCard(paragraph: number, template?: string, id?: string) {
    setCardBusy({ paragraph, action: "apply", ...(id ? { id } : {}) });
    setNote(null);
    try {
      const next = await applyInfoCard(paragraph, template, id);
      onStateChange(next);
      if (mountedRef.current) {
        setNote({
          text: t(id ? "material.cardReplaced" : "material.cardApplied", { n: paragraph }),
        });
      }
    } catch (error) {
      if (mountedRef.current) setNote({ text: error instanceof Error ? error.message : String(error), bad: true });
    } finally {
      if (mountedRef.current) setCardBusy(null);
    }
  }

  /** 撤掉信息卡回到实拍：不传 id 整段撤掉，传 id 只删那一张（同段其他卡保留） */
  async function dropInfoCard(paragraph: number, id?: string) {
    setCardBusy({ paragraph, action: "clear", ...(id ? { id } : {}) });
    try {
      const next = await clearInfoCard(paragraph, id);
      onStateChange(next);
      if (mountedRef.current) {
        setNote({ text: t(id ? "material.cardRemoved" : "material.cardCleared", { n: paragraph }) });
      }
    } catch (error) {
      if (mountedRef.current) setNote({ text: error instanceof Error ? error.message : String(error), bad: true });
    } finally {
      if (mountedRef.current) setCardBusy(null);
    }
  }

  const replacements = Object.entries(picked).map(([paragraph, candidate]) => ({
    ...candidate,
    paragraph: Number(paragraph),
  }));

  async function findMore(item: MaterialItem) {
    setSearching(item.paragraph);
    setNote(null);
    try {
      const list = await searchMaterial(item.paragraph, item.searchTerms);
      if (!mountedRef.current) return;
      setPanel({ paragraph: item.paragraph, list });
      if (list.length === 0) setNote({ text: t("material.noNewClip", { n: item.paragraph }) });
    } catch (e) {
      if (mountedRef.current) setNote({ text: e instanceof Error ? e.message : String(e), bad: true });
    } finally {
      if (mountedRef.current) setSearching(0);
    }
  }

  /** 待确认态只记本地、等「下一步」统一提交；完成态没有那个入口，就地落库 */
  async function pick(item: MaterialItem, candidate: MaterialInfo) {
    setPanel(null);
    if (awaiting) {
      onPickedChange({ ...picked, [item.paragraph]: candidate });
      setNote({ text: t("material.newClip", { n: item.paragraph }) });
      return;
    }

    setReplacing(item.paragraph);
    setNote(null);
    try {
      onStateChange(await replaceMaterial(item.paragraph, candidate));
      if (mountedRef.current) setNote({ text: t("material.clipReplaced", { n: item.paragraph }) });
    } catch (e) {
      if (mountedRef.current) setNote({ text: e instanceof Error ? e.message : String(e), bad: true });
    } finally {
      if (mountedRef.current) setReplacing(0);
    }
  }

  function undo(paragraph: number) {
    const next = { ...picked };
    delete next[paragraph];
    onPickedChange(next);
  }

  /**
   * 卡片时长回显。
   *
   * 已生成版式时以清单里的实际值为准（用户可能在某张卡上单独改过），
   * 还没生成时用本次任务记住的参数，最后落到设置页默认值。
   * 同类卡取值不一时返回空串，避免谎报成某一个数。
   */
  function cardSec(key: "introDurationSec" | "chapterDurationSec" | "outroDurationSec"): string {
    const fallback =
      key === "introDurationSec"
        ? cardDefaults?.introSec
        : key === "chapterDurationSec"
          ? cardDefaults?.chapterSec
          : cardDefaults?.outroSec;
    // 匹配中清单不完整，按配置回显，避免输入框数值跳动
    if (pending) return String(cardPrefs?.[key] ?? fallback ?? 0);
    const kind = key === "introDurationSec" ? "intro" : key === "chapterDurationSec" ? "chapter" : "outro";
    const own = cards?.items.filter((item) => item.kind === kind).map((item) => item.durationSec) ?? [];
    if (cards) {
      if (own.length === 0) return "0";
      const first = own[0];
      return own.every((sec) => sec === first) ? String(first) : "";
    }
    return String(cardPrefs?.[key] ?? fallback ?? 0);
  }

  /** 留空表示不改，避免每删一个字符就下发一次 */
  function clampSec(raw: string): number {
    if (!raw.trim()) return 0;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.min(15, Math.round(parsed * 10) / 10);
  }

  return (
    <Panel
      title={t("material.title")}
      desc={
        manifest
          ? awaiting
            ? t("material.hintDone")
            : t("result.hint")
          : matching
            ? t("material.searching")
            : awaiting
              ? t("material.ready")
              : failed
                ? (task.error ?? t("material.failed"))
                : t("material.needTts")
      }
      fill
    >
      <ConfigSection
        title={t("material.config")}
        summary={`${sourceLabel} · ${resolutionLabel} · ${t("material.intro")} ${cardSec("introDurationSec") || 0}s`}
        open={layout.configOpen}
        resetKey={stepStage}
      >
        {/*
          一行四项，按生成顺序从左到右：片头 → 素材来源 → 分辨率 → 信息卡。
          之前信息卡单独占一行，多出一块空白还打断了「一次配完」的读法；
          它和前面三项一样只是个开关，并进同一行即可。
        */}
        <div className="field-group">
          <div className="row row-4 config-flow">
            <div className="field">
              <label htmlFor="card-intro-sec">
                {t("material.durations")}
                <span className="hint">{t("material.zeroNoShow")}</span>
              </label>
              <div className="card-sec-row">
                <input
                  id="card-intro-sec"
                  className="text-input"
                  type="number"
                  min={0}
                  max={15}
                  step={0.5}
                  value={cardSec("introDurationSec")}
                  disabled={busy || pending || !onCardPrefsChange}
                  title={t("material.introHint")}
                  onChange={(event) => onCardPrefsChange?.({ introDurationSec: clampSec(event.target.value) })}
                />
                <input
                  className="text-input"
                  type="number"
                  min={0}
                  max={15}
                  step={0.5}
                  value={cardSec("chapterDurationSec")}
                  disabled={busy || pending || !onCardPrefsChange}
                  title={t("material.chapterHint")}
                  onChange={(event) => onCardPrefsChange?.({ chapterDurationSec: clampSec(event.target.value) })}
                />
                <input
                  className="text-input"
                  type="number"
                  min={0}
                  max={15}
                  step={0.5}
                  value={cardSec("outroDurationSec")}
                  disabled={busy || pending || !onCardPrefsChange}
                  title={t("material.outroDuration")}
                  onChange={(event) => onCardPrefsChange?.({ outroDurationSec: clampSec(event.target.value) })}
                />
              </div>
              <span className="field-hint">{t("material.orderHint")}</span>
            </div>

            <div className="field">
              <label htmlFor="material-source">{t("material.source")}</label>
              <Dropdown
                id="material-source"
                value={form.materialSource}
                options={(meta?.materialSources ?? []).map((option) => ({ value: option.id, label: option.label }))}
                onChange={(next) => onFormChange({ materialSource: next })}
                disabled={busy || pending || (!editable && !canMatchAgain)}
              />
              <span className="field-hint">{sourceHint ?? t("material.sourceHint")}</span>
            </div>

            <div className="field">
              <label htmlFor="resolution">{t("material.resolution")}</label>
              <Dropdown
                id="resolution"
                value={form.resolution}
                options={(meta?.resolutions ?? []).map((option) => ({ value: option.id, label: option.label }))}
                onChange={(next) => onFormChange({ resolution: next })}
                disabled={busy || pending || (!editable && !canMatchAgain)}
              />
              <span className="field-hint">{t("material.size")}</span>
            </div>

            {/* 信息卡开关：与前三项同一行，用下拉而不是勾选框，和旁边的选择框对齐 */}
            <div className="field">
              <label htmlFor="auto-info-cards">{t("material.infoCard")}</label>
              <Dropdown
                id="auto-info-cards"
                value={form.autoInfoCards === false ? "off" : "on"}
                options={[
                  { value: "on", label: t("material.autoCards") },
                  { value: "off", label: t("material.onlyReal") },
                ]}
                onChange={(next) => onFormChange({ autoInfoCards: next === "on" })}
                disabled={busy || pending || (!editable && !canMatchAgain)}
                title={t("material.cardAutoHint")}
              />
              <span className="field-hint">{t("material.overlayOnly")}</span>
            </div>
          </div>
          <p className="field-hint">
            {manifest
              ? t("material.regenerateHint")
              : canMatchAgain
                ? cancelled
                  ? t("material.stopped")
                  : t("material.failedDetail")
                : t("material.runHint")}
          </p>
        </div>
      </ConfigSection>

      <div className="panel-scroll">
        <StageList stages={task.stages.filter((stage) => MATERIAL_STAGE_IDS.includes(stage.id))} />

        <LogPanel
          logs={task.logs}
          stages={MATERIAL_STAGE_IDS}
          since={task.runStartedAt}
          collapsible
          expanded={layout.logOpen}
          tall={layout.logOpen}
        />

        {manifest ? (
          <>
            {/* 按成片顺序铺开：片头 → 第 1 段 → 第 2 段前的章节卡 → … */}
            <div className="timeline-grid">
              {cards?.items
                .filter((spec) => spec.kind === "intro")
                .map((spec) => (
                  <CardTile
                    key={spec.id}
                    spec={spec}
                    landscape={cardLandscape}
                    locked={actionsLocked}
                    swapping={swapping}
                    onSwap={swapCard}
                  />
                ))}

              {manifest.items.map((item) => {
                const chapter = cards?.items.find(
                  (spec) => spec.kind === "chapter" && spec.paragraph === item.paragraph,
                );
                return (
                  <Fragment key={item.paragraph}>
                    {/* 通栏标题标出段落边界 */}
                    <div className="timeline-para">
                      <span className="para-num">{item.paragraph}</span>
                      <span>{t("material.paragraph", { n: item.paragraph })}</span>
                      <span className="para-hint">
                        {chapter ? t("material.chapterCard", { title: chapter.title }) : t("material.noChapter")} ·{" "}
                        {item.scenePlan
                          ? t("material.sceneCount", { n: item.scenePlan.scenes.length })
                          : `${t("material.clipLabel")} ${Math.round((picked[item.paragraph] ?? item).duration)}s`}
                      </span>
                    </div>
                    {chapter && (
                      <CardTile
                        spec={chapter}
                        landscape={cardLandscape}
                        locked={actionsLocked}
                        swapping={swapping}
                        onSwap={swapCard}
                      />
                    )}
                    {item.scenePlan?.scenes?.length ? (
                      <ScenePlanTile
                        key={`${item.paragraph}-${JSON.stringify(
                          item.scenePlan.scenes.map((scene) => [scene.fromSentence, scene.toSentence, scene.spec]),
                        )}`}
                        item={item}
                        sentences={paragraphSentences(item.paragraph)}
                        editable={editable}
                        locked={actionsLocked}
                        busy={sceneBusy?.paragraph === item.paragraph ? sceneBusy.action : null}
                        busyScene={sceneBusy?.paragraph === item.paragraph ? (sceneBusy.scene ?? null) : null}
                        onRegenerate={regenerateScenes}
                        onSave={saveScenes}
                        onStructure={structureScenes}
                      />
                    ) : (
                      <MaterialTile
                        item={item}
                        candidate={picked[item.paragraph]}
                        manifest={manifest}
                        editable={editable}
                        locked={actionsLocked}
                        searching={searching}
                        replacing={replacing}
                        cardBusy={cardBusy}
                        panel={panel}
                        onFindMore={findMore}
                        onToInfoCard={toInfoCard}
                        onDropInfoCard={dropInfoCard}
                        onUndo={undo}
                        onPick={pick}
                      />
                    )}
                  </Fragment>
                );
              })}
              {cards?.items
                .filter((spec) => spec.kind === "outro")
                .map((spec) => (
                  <CardTile
                    key={spec.id}
                    spec={spec}
                    landscape={cardLandscape}
                    locked={actionsLocked}
                    swapping={swapping}
                    onSwap={swapCard}
                  />
                ))}
            </div>
          </>
        ) : stepStage === "setup" ? (
          <p className="hint">{t("material.notMatched")}</p>
        ) : null}

        {note && <p className={`hint${note.bad ? " hint-warn" : ""}`}>{note.text}</p>}
        {failed && (
          <div className="alert">
            {task.error ?? (task.status === "cancelled" ? t("material.stopped") : t("error.match"))}
          </div>
        )}
        {error && <div className="alert">{error}</div>}
      </div>

      <div className="panel-actions">
        <button className="secondary btn-back" type="button" onClick={onBack} disabled={locked}>
          {t("common.back")}
        </button>
        {matching && (
          <button className="secondary" type="button" onClick={onCancel} disabled={locked}>
            {t("material.stopMatch")}
          </button>
        )}
        {/* 任务在跑但不是素材匹配（合成 / 配音）时，也从这里给一个停止出口 */}
        {pending && !matching && (
          <button className="secondary" type="button" onClick={onCancel} disabled={busy}>
            {t("material.stopGenerating")}
          </button>
        )}
        {(manifest || matching) && !matching && (
          <button className="secondary" type="button" disabled={actionsLocked} onClick={() => onMatch(true)}>
            {t("common.regenerate")}
          </button>
        )}
        {awaiting && !manifest && (
          <button className="primary" type="button" disabled={locked} onClick={() => onMatch()}>
            {t("material.startMatch")}
          </button>
        )}
        {awaiting && manifest && (
          <button className="primary" type="button" disabled={locked} onClick={() => onConfirm(replacements)}>
            {(() => {
              const next = nextLabel ?? t("material.nextHint");
              return replacements.length > 0 ? t("material.nextSwapped", { next, n: replacements.length }) : next;
            })()}
          </button>
        )}
        {task.status === "completed" && (
          <button className="primary" type="button" disabled={locked} onClick={onNext}>
            {t("material.backToRender")}
          </button>
        )}

        {/* 停止后按原来源补齐 */}
        {cancelled && (
          <button className="primary" type="button" disabled={locked} onClick={onRetry}>
            {t("common.continue")}
          </button>
        )}
        {canMatchAgain && !cancelled && (
          <button className="primary" type="button" disabled={locked} onClick={() => onMatch()}>
            {t("material.rematch")}
          </button>
        )}
        {failed && !manifest && task.status === "failed" && (
          <button className={canMatchAgain ? "secondary" : "primary"} type="button" disabled={locked} onClick={onRetry}>
            {t("common.retry")}
          </button>
        )}
      </div>
    </Panel>
  );
}
