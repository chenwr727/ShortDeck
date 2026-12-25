import { useState } from "react";
import { useT } from "../i18n";
import type { SceneEditPayload, SceneStructurePayload } from "../api";
import type { MaterialItem, ScenePlanScene } from "../types";

const SCENE_TEMPLATES = [
  "StatementCard",
  "UnderlineCard",
  "WheelCard",
  "StatCard",
  "CompareCard",
  "TimelineCard",
  "FlowCard",
  "PersonCard",
  "ListCard",
];

/**
 * 与 server/src/pipeline/scenes.ts 的 applySceneEdits 口径一致。
 * web 与 server 不共享包，这里手抄一份常量；改服务端限制时两边一起改。
 */
const MAX_STATEMENT_TITLE = 18;
const MAX_STATEMENT_SUBTITLE = 14;
const MAX_STATEMENT_EMPHASIS = 8;
const MAX_UNDERLINE_TITLE = 12;
/** 服务端编辑时按 MAX_UNDERLINE_PASSAGE + 1 收：多出来的一格留给句末标点 */
const MAX_UNDERLINE_PASSAGE = 52;
const MAX_UNDERLINE_PASSAGE_INPUT = MAX_UNDERLINE_PASSAGE + 1;
const MAX_UNDERLINE_EMPHASIS = 10;
const MAX_WHEEL_NOTE = 16;
const MAX_WHEEL_ITEM_LENGTH = 8;
const DEFAULT_TITLE_MAX = 14;
/** 以下沿用 SceneEdit 编辑路径里 cleanCardText 的上限（数据卡 / 对比卡 / 时间线 / 要点等） */
const MAX_STAT_VALUE = 10;
const MAX_STAT_CAPTION = 22;
const MAX_STAT_NOTE = 22;
const MAX_COMPARE_NAME = 8;
const MAX_COMPARE_STANCE = 24;
const MAX_PERSON_ROLE = 22;
const MAX_PERSON_LINE = 24;
const MAX_TIMELINE_TIME = 10;
const MAX_TIMELINE_TEXT = 16;
const MAX_BEAT_TEXT = 14;

interface SceneDraft {
  title: string;
  subtitle: string;
  emphasis: string;
  passage: string;
  /** 引文类卡的纸感主题："" = 未指定（沿用默认深色）/ "dark" / "paper" */
  theme: string;
  /** StatementCard 强调词的手绘标注："" = 缺省（强调线）/ "underline" / "circle" / "strike" */
  annotation: string;
  /** WheelCard：候选词（第一项是答案）与落定后的揭晓句 */
  items: string[];
  note: string;
  role: string;
  line: string;
  /** chart："" = 柱状图（默认）/ "line" 折线图 / "pie" 饼图 */
  stat: { value: string; caption: string; note: string; chart: string };
  compare: { leftName: string; leftStance: string; rightName: string; rightStance: string };
  timeline: { time: string; text: string }[];
  beats: string[];
}

function draftOf(scene: ScenePlanScene): SceneDraft {
  const spec = scene.spec;
  return {
    title: spec.title ?? "",
    subtitle: spec.subtitle ?? "",
    emphasis: spec.emphasis ?? "",
    passage: spec.passage ?? "",
    theme: spec.theme ?? "",
    annotation: spec.annotation ?? "",
    items: spec.wheel?.items ?? [],
    note: spec.wheel?.note ?? "",
    role: spec.role ?? "",
    line: spec.line ?? "",
    stat: {
      value: spec.stat?.value ?? "",
      caption: spec.stat?.caption ?? "",
      note: spec.stat?.note ?? "",
      chart: spec.stat?.chart?.kind ?? "",
    },
    compare: {
      leftName: spec.compare?.left.name ?? "",
      leftStance: spec.compare?.left.stance ?? "",
      rightName: spec.compare?.right.name ?? "",
      rightStance: spec.compare?.right.stance ?? "",
    },
    timeline: (spec.timeline ?? []).map((node) => ({ time: node.time, text: node.text })),
    beats: (spec.beats ?? []).map((beat) => beat.text),
  };
}

function payloadOf(scene: ScenePlanScene, draft: SceneDraft, index: number): SceneEditPayload {
  const composition = scene.spec.compositionId;
  const edit: SceneEditPayload = { index, title: draft.title };
  if (composition === "StatementCard") {
    edit.subtitle = draft.subtitle;
    edit.emphasis = draft.emphasis;
    edit.theme = draft.theme;
    edit.annotation = draft.annotation;
  } else if (composition === "UnderlineCard") {
    edit.passage = draft.passage;
    edit.emphasis = draft.emphasis;
    edit.theme = draft.theme;
  } else if (composition === "WheelCard") {
    edit.items = draft.items;
    edit.note = draft.note;
  } else if (composition === "StatCard") {
    edit.stat = { ...draft.stat };
    if (scene.spec.beats?.length) edit.beats = draft.beats.map((text) => ({ text }));
  } else if (composition === "CompareCard" || composition === "CompareCardStacked") {
    edit.compare = {
      left: { name: draft.compare.leftName, stance: draft.compare.leftStance },
      right: { name: draft.compare.rightName, stance: draft.compare.rightStance },
    };
  } else if (composition === "TimelineCard") {
    edit.timeline = draft.timeline.map((item) => ({ ...item }));
  } else if (composition === "FlowCard" || composition === "ListCard") {
    edit.beats = draft.beats.map((text) => ({ text }));
  } else if (composition === "PersonCard" || composition === "PersonCardHero") {
    edit.role = draft.role;
    edit.line = draft.line;
    if (scene.spec.beats?.length) edit.beats = draft.beats.map((text) => ({ text }));
  }
  return edit;
}

interface SceneFieldProps {
  label: string;
  value: string;
  maxLength?: number;
  disabled: boolean;
  onChange: (value: string) => void;
}

function SceneField({ label, value, maxLength, disabled, onChange }: SceneFieldProps) {
  const count = Array.from(value).length;
  return (
    <label className="scene-field">
      <span style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
        <span>{label}</span>
        {maxLength !== undefined ? (
          <span style={{ opacity: 0.65, fontVariantNumeric: "tabular-nums" }}>
            {count}/{maxLength}
          </span>
        ) : null}
      </span>
      <input
        className="text-input"
        type="text"
        value={value}
        maxLength={maxLength}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

interface SceneSelectProps {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  disabled: boolean;
  onChange: (value: string) => void;
}

/** 下拉型场景字段（目前只有主题：跟随默认 / 深色 / 浅色纸感） */
function SceneSelect({ label, value, options, disabled, onChange }: SceneSelectProps) {
  return (
    <label className="scene-field">
      <span>{label}</span>
      <select
        className="text-input"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

interface ScenePlanTileProps {
  item: MaterialItem;
  /** 本段按音频分句顺序排列的台词，用来回显每个场景覆盖了哪几句 */
  sentences: string[];
  editable: boolean;
  locked: boolean;
  /** 当前段正在执行的动作，null 表示空闲 */
  busy: "regen" | "save" | "scene" | "structure" | null;
  /** 单场景重生成时忙的是哪个场景 */
  busyScene: number | null;
  onRegenerate: (paragraph: number, options?: { sceneIndex?: number; template?: string }) => Promise<void>;
  onSave: (paragraph: number, edits: SceneEditPayload[]) => Promise<void>;
  onStructure: (paragraph: number, op: SceneStructurePayload) => Promise<void>;
}

/**
 * 全 Remotion 模式的段落分镜编辑器：
 * 列出这一段拆出的连续场景与各自覆盖的台词，支持逐场景改各模板文案、换模板重生成单场、
 * 按句拆分 / 并入下一场 / 删除场景，以及整段保存或「换一批分镜」。
 */
export function ScenePlanTile({
  item,
  sentences,
  editable,
  locked,
  busy,
  busyScene,
  onRegenerate,
  onSave,
  onStructure,
}: ScenePlanTileProps) {
  const t = useT();
  const scenes = item.scenePlan?.scenes ?? [];
  const [drafts, setDrafts] = useState<SceneDraft[]>(() => scenes.map(draftOf));
  const [templatePicks, setTemplatePicks] = useState<Record<number, string>>({});
  const disabled = !editable || locked || busy !== null;

  function update(index: number, mutate: (draft: SceneDraft) => SceneDraft) {
    setDrafts((prev) => prev.map((draft, i) => (i === index ? mutate(draft) : draft)));
  }

  function updateBeat(index: number, beatIndex: number, value: string) {
    update(index, (draft) => ({
      ...draft,
      beats: draft.beats.map((text, i) => (i === beatIndex ? value : text)),
    }));
  }

  function updateTimeline(index: number, nodeIndex: number, patch: { time?: string; text?: string }) {
    update(index, (draft) => ({
      ...draft,
      timeline: draft.timeline.map((node, i) => (i === nodeIndex ? { ...node, ...patch } : node)),
    }));
  }

  function save() {
    const edits = scenes.map((scene, index) => {
      const draft = drafts[index];
      return draft ? payloadOf(scene, draft, index) : { index, title: scene.spec.title ?? "" };
    });
    void onSave(item.paragraph, edits);
  }

  function renderFields(scene: ScenePlanScene, draft: SceneDraft, index: number) {
    const composition = scene.spec.compositionId;
    const titleMax =
      composition === "UnderlineCard"
        ? MAX_UNDERLINE_TITLE
        : composition === "StatementCard" || composition === "PersonCard" || composition === "PersonCardHero"
          ? MAX_STATEMENT_TITLE
          : DEFAULT_TITLE_MAX;
    const fields = [
      <SceneField
        key="title"
        label={t("material.sceneEditTitle")}
        value={draft.title}
        maxLength={titleMax}
        disabled={disabled}
        onChange={(value) => update(index, (current) => ({ ...current, title: value }))}
      />,
    ];

    if (composition === "StatementCard") {
      fields.push(
        <SceneField
          key="subtitle"
          label={t("material.sceneEditSubtitle")}
          value={draft.subtitle}
          maxLength={MAX_STATEMENT_SUBTITLE}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, subtitle: value }))}
        />,
        <SceneField
          key="emphasis"
          label={t("material.sceneEditEmphasis")}
          value={draft.emphasis}
          maxLength={MAX_STATEMENT_EMPHASIS}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, emphasis: value }))}
        />,
        <SceneSelect
          key="theme"
          label={t("material.sceneEditTheme")}
          value={draft.theme}
          options={[
            { value: "", label: t("material.sceneEditThemeDefault") },
            { value: "dark", label: t("material.sceneEditThemeDark") },
            { value: "paper", label: t("material.sceneEditThemePaper") },
          ]}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, theme: value }))}
        />,
        <SceneSelect
          key="annotation"
          label={t("material.sceneEditAnnotation")}
          value={draft.annotation}
          options={[
            { value: "", label: t("material.sceneEditAnnotationDefault") },
            { value: "underline", label: t("material.sceneEditAnnotationUnderline") },
            { value: "circle", label: t("material.sceneEditAnnotationCircle") },
            { value: "strike", label: t("material.sceneEditAnnotationStrike") },
          ]}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, annotation: value }))}
        />,
      );
    }

    if (composition === "UnderlineCard") {
      fields.push(
        <SceneField
          key="passage"
          label={t("material.sceneEditPassage")}
          value={draft.passage}
          maxLength={MAX_UNDERLINE_PASSAGE_INPUT}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, passage: value }))}
        />,
        <SceneField
          key="emphasis"
          label={t("material.sceneEditUnderline")}
          value={draft.emphasis}
          maxLength={MAX_UNDERLINE_EMPHASIS}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, emphasis: value }))}
        />,
        <SceneSelect
          key="theme"
          label={t("material.sceneEditTheme")}
          value={draft.theme}
          options={[
            { value: "", label: t("material.sceneEditThemeDefault") },
            { value: "dark", label: t("material.sceneEditThemeDark") },
            { value: "paper", label: t("material.sceneEditThemePaper") },
          ]}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, theme: value }))}
        />,
      );
    }

    if (composition === "WheelCard") {
      fields.push(
        <SceneField
          key="wheel-note"
          label={t("material.sceneEditWheelNote")}
          value={draft.note}
          maxLength={MAX_WHEEL_NOTE}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, note: value }))}
        />,
      );
      draft.items.forEach((item, itemIndex) => {
        fields.push(
          <SceneField
            key={`wheel-item-${itemIndex}`}
            label={
              itemIndex === 0
                ? t("material.sceneEditWheelAnswer")
                : t("material.sceneEditWheelOption", { n: itemIndex + 1 })
            }
            value={item}
            maxLength={MAX_WHEEL_ITEM_LENGTH}
            disabled={disabled}
            onChange={(value) =>
              update(index, (current) => ({
                ...current,
                items: current.items.map((one, i) => (i === itemIndex ? value : one)),
              }))
            }
          />,
        );
      });
    }

    if (composition === "StatCard") {
      fields.push(
        <SceneField
          key="stat-value"
          label={t("material.sceneEditValue")}
          value={draft.stat.value}
          maxLength={MAX_STAT_VALUE}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, stat: { ...current.stat, value } }))}
        />,
        <SceneField
          key="stat-caption"
          label={t("material.sceneEditCaption")}
          value={draft.stat.caption}
          maxLength={MAX_STAT_CAPTION}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, stat: { ...current.stat, caption: value } }))}
        />,
        <SceneField
          key="stat-note"
          label={t("material.sceneEditNote")}
          value={draft.stat.note}
          maxLength={MAX_STAT_NOTE}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, stat: { ...current.stat, note: value } }))}
        />,
        <SceneSelect
          key="stat-chart"
          label={t("material.sceneEditChart")}
          value={draft.stat.chart}
          options={[
            { value: "", label: t("material.sceneEditChartBars") },
            { value: "line", label: t("material.sceneEditChartLine") },
            { value: "pie", label: t("material.sceneEditChartPie") },
          ]}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, stat: { ...current.stat, chart: value } }))}
        />,
      );
    }

    if (composition === "CompareCard" || composition === "CompareCardStacked") {
      fields.push(
        <SceneField
          key="left-name"
          label={t("material.sceneEditLeftName")}
          value={draft.compare.leftName}
          maxLength={MAX_COMPARE_NAME}
          disabled={disabled}
          onChange={(value) =>
            update(index, (current) => ({ ...current, compare: { ...current.compare, leftName: value } }))
          }
        />,
        <SceneField
          key="left-stance"
          label={t("material.sceneEditLeftStance")}
          value={draft.compare.leftStance}
          maxLength={MAX_COMPARE_STANCE}
          disabled={disabled}
          onChange={(value) =>
            update(index, (current) => ({ ...current, compare: { ...current.compare, leftStance: value } }))
          }
        />,
        <SceneField
          key="right-name"
          label={t("material.sceneEditRightName")}
          value={draft.compare.rightName}
          maxLength={MAX_COMPARE_NAME}
          disabled={disabled}
          onChange={(value) =>
            update(index, (current) => ({ ...current, compare: { ...current.compare, rightName: value } }))
          }
        />,
        <SceneField
          key="right-stance"
          label={t("material.sceneEditRightStance")}
          value={draft.compare.rightStance}
          maxLength={MAX_COMPARE_STANCE}
          disabled={disabled}
          onChange={(value) =>
            update(index, (current) => ({ ...current, compare: { ...current.compare, rightStance: value } }))
          }
        />,
      );
    }

    if (composition === "PersonCard" || composition === "PersonCardHero") {
      fields.push(
        <SceneField
          key="role"
          label={t("material.sceneEditRole")}
          value={draft.role}
          maxLength={MAX_PERSON_ROLE}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, role: value }))}
        />,
        <SceneField
          key="line"
          label={t("material.sceneEditLine")}
          value={draft.line}
          maxLength={MAX_PERSON_LINE}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, line: value }))}
        />,
      );
    }

    if (composition === "TimelineCard") {
      draft.timeline.forEach((node, nodeIndex) => {
        fields.push(
          <SceneField
            key={`timeline-time-${nodeIndex}`}
            label={`${t("material.sceneEditTime")} ${nodeIndex + 1}`}
            value={node.time}
            maxLength={MAX_TIMELINE_TIME}
            disabled={disabled}
            onChange={(value) => updateTimeline(index, nodeIndex, { time: value })}
          />,
          <SceneField
            key={`timeline-text-${nodeIndex}`}
            label={`${t("material.sceneEditText")} ${nodeIndex + 1}`}
            value={node.text}
            maxLength={MAX_TIMELINE_TEXT}
            disabled={disabled}
            onChange={(value) => updateTimeline(index, nodeIndex, { text: value })}
          />,
        );
      });
    }

    const beatLabel = composition === "FlowCard" ? t("material.sceneEditStep") : t("material.sceneEditBeat");
    if (
      composition === "FlowCard" ||
      composition === "ListCard" ||
      ((composition === "StatCard" || composition === "PersonCard" || composition === "PersonCardHero") &&
        draft.beats.length > 0)
    ) {
      draft.beats.forEach((beat, beatIndex) => {
        fields.push(
          <SceneField
            key={`beat-${beatIndex}`}
            label={`${beatLabel} ${beatIndex + 1}`}
            value={beat}
            maxLength={MAX_BEAT_TEXT}
            disabled={disabled}
            onChange={(value) => updateBeat(index, beatIndex, value)}
          />,
        );
      });
    }

    return fields;
  }

  return (
    <div className="timeline-tile is-sceneplan">
      <div className="material-info sceneplan-head">
        <div className="material-title">
          <span className="material-title-text">{t("material.scenePlanLabel")}</span>
          <span className="pill info">{t("material.sceneCount", { n: scenes.length })}</span>
        </div>
        <div className="sceneplan-actions">
          <button
            className="secondary"
            type="button"
            disabled={disabled}
            onClick={() => void onRegenerate(item.paragraph)}
          >
            {busy === "regen" ? t("material.sceneRegenerating") : t("material.sceneRegenerate")}
          </button>
          <button className="primary" type="button" disabled={disabled} onClick={save}>
            {busy === "save" ? t("material.sceneSaving") : t("material.sceneSave")}
          </button>
        </div>
      </div>

      <div className="sceneplan-body">
        {scenes.map((scene, index) => {
          const draft = drafts[index] ?? draftOf(scene);
          const from = scene.fromSentence;
          const to = scene.toSentence;
          const rangeSentences = sentences.slice(from, to + 1);
          const pick = templatePicks[index] ?? "";
          const sceneBusyHere = busy === "scene" && busyScene === index;
          const splitPoints = Array.from({ length: Math.max(0, to - from) }, (_, offset) => from + offset + 1);
          return (
            <div className="scene-row" key={`${scene.spec.id}-${index}`}>
              <div className="scene-row-head">
                <div className="scene-row-meta">
                  <span className="scene-index">{index + 1}</span>
                  <span className="pill info">{scene.spec.compositionId}</span>
                  <span className="scene-range">{t("material.sceneRange", { from: from + 1, to: to + 1 })}</span>
                </div>
                <div className="scene-row-ops">
                  {splitPoints.length > 0 ? (
                    <select
                      className="scene-op-select"
                      value=""
                      disabled={disabled}
                      title={t("material.sceneSplit")}
                      onChange={(event) => {
                        const select = event.currentTarget;
                        const atSentence = Number(select.value);
                        select.value = "";
                        if (Number.isInteger(atSentence)) {
                          void onStructure(item.paragraph, { action: "split", index, atSentence });
                        }
                      }}
                    >
                      <option value="">{t("material.sceneSplit")}</option>
                      {splitPoints.map((atSentence) => (
                        <option key={atSentence} value={atSentence}>
                          {t("material.sceneSplitAt", { n: atSentence + 1 })}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  {index < scenes.length - 1 ? (
                    <button
                      className="secondary"
                      type="button"
                      disabled={disabled}
                      onClick={() => void onStructure(item.paragraph, { action: "merge", index })}
                    >
                      {t("material.sceneMergeNext")}
                    </button>
                  ) : null}
                  {scenes.length > 1 ? (
                    <button
                      className="secondary"
                      type="button"
                      disabled={disabled}
                      onClick={() => void onStructure(item.paragraph, { action: "delete", index })}
                    >
                      {t("material.sceneDelete")}
                    </button>
                  ) : null}
                  <select
                    className="scene-op-select"
                    value={pick}
                    disabled={disabled}
                    title={t("material.sceneTemplateAuto")}
                    onChange={(event) => setTemplatePicks((prev) => ({ ...prev, [index]: event.target.value }))}
                  >
                    <option value="">{t("material.sceneTemplateAuto")}</option>
                    {SCENE_TEMPLATES.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <button
                    className="secondary"
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      void onRegenerate(item.paragraph, {
                        sceneIndex: index,
                        ...(pick ? { template: pick } : {}),
                      })
                    }
                  >
                    {sceneBusyHere ? t("material.sceneRegeneratingOne") : t("material.sceneRegenerateOne")}
                  </button>
                </div>
              </div>

              {rangeSentences.length > 0 ? (
                <div className="scene-sentences">
                  {rangeSentences.map((text, offset) => (
                    <span className="scene-sentence" key={`${from + offset}-${offset}`}>
                      <b>{from + offset + 1}</b>
                      {text}
                    </span>
                  ))}
                </div>
              ) : null}

              <div className="scene-fields-grid">{renderFields(scene, draft, index)}</div>
            </div>
          );
        })}
        <span className="field-hint">{t("material.sceneEditHint")}</span>
      </div>
    </div>
  );
}
