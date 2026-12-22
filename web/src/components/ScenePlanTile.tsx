import { useState } from "react";
import { useT } from "../i18n";
import type { SceneEditPayload, SceneStructurePayload } from "../api";
import type { MaterialItem, ScenePlanScene } from "../types";

const SCENE_TEMPLATES = [
  "StatementCard",
  "StatCard",
  "CompareCard",
  "TimelineCard",
  "FlowCard",
  "PersonCard",
  "ListCard",
];

interface SceneDraft {
  title: string;
  subtitle: string;
  emphasis: string;
  role: string;
  line: string;
  stat: { value: string; caption: string; note: string };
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
    role: spec.role ?? "",
    line: spec.line ?? "",
    stat: {
      value: spec.stat?.value ?? "",
      caption: spec.stat?.caption ?? "",
      note: spec.stat?.note ?? "",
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
  return (
    <label className="scene-field">
      <span>{label}</span>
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
      composition === "StatementCard" || composition === "PersonCard" || composition === "PersonCardHero" ? 18 : 14;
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
          maxLength={14}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, subtitle: value }))}
        />,
        <SceneField
          key="emphasis"
          label={t("material.sceneEditEmphasis")}
          value={draft.emphasis}
          maxLength={8}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, emphasis: value }))}
        />,
      );
    }

    if (composition === "StatCard") {
      fields.push(
        <SceneField
          key="stat-value"
          label={t("material.sceneEditValue")}
          value={draft.stat.value}
          maxLength={10}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, stat: { ...current.stat, value } }))}
        />,
        <SceneField
          key="stat-caption"
          label={t("material.sceneEditCaption")}
          value={draft.stat.caption}
          maxLength={22}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, stat: { ...current.stat, caption: value } }))}
        />,
        <SceneField
          key="stat-note"
          label={t("material.sceneEditNote")}
          value={draft.stat.note}
          maxLength={22}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, stat: { ...current.stat, note: value } }))}
        />,
      );
    }

    if (composition === "CompareCard" || composition === "CompareCardStacked") {
      fields.push(
        <SceneField
          key="left-name"
          label={t("material.sceneEditLeftName")}
          value={draft.compare.leftName}
          maxLength={8}
          disabled={disabled}
          onChange={(value) =>
            update(index, (current) => ({ ...current, compare: { ...current.compare, leftName: value } }))
          }
        />,
        <SceneField
          key="left-stance"
          label={t("material.sceneEditLeftStance")}
          value={draft.compare.leftStance}
          maxLength={24}
          disabled={disabled}
          onChange={(value) =>
            update(index, (current) => ({ ...current, compare: { ...current.compare, leftStance: value } }))
          }
        />,
        <SceneField
          key="right-name"
          label={t("material.sceneEditRightName")}
          value={draft.compare.rightName}
          maxLength={8}
          disabled={disabled}
          onChange={(value) =>
            update(index, (current) => ({ ...current, compare: { ...current.compare, rightName: value } }))
          }
        />,
        <SceneField
          key="right-stance"
          label={t("material.sceneEditRightStance")}
          value={draft.compare.rightStance}
          maxLength={24}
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
          maxLength={22}
          disabled={disabled}
          onChange={(value) => update(index, (current) => ({ ...current, role: value }))}
        />,
        <SceneField
          key="line"
          label={t("material.sceneEditLine")}
          value={draft.line}
          maxLength={24}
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
            maxLength={10}
            disabled={disabled}
            onChange={(value) => updateTimeline(index, nodeIndex, { time: value })}
          />,
          <SceneField
            key={`timeline-text-${nodeIndex}`}
            label={`${t("material.sceneEditText")} ${nodeIndex + 1}`}
            value={node.text}
            maxLength={16}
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
            maxLength={14}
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
