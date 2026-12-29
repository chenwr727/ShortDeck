/**
 * 预渲染契约自检：在真正合成 / 渲染之前，用确定性规则核对
 * transcript / audio / material / cards 之间必须对得上的契约。
 *
 * - 不调用模型、不调用 ffmpeg、不写任何文件；同一份输入永远产出同一份报告。
 * - error：继续渲染必然失败或产物明显错误（例如句数与配音数不等、分镜区间有空洞）。
 * - warning：渲染能继续，但会退化（兜底素材、quote 失效、文字被截断等）。
 * - 纯函数：不修改传入的 transcript / audio / material / cards。
 */
import fs from "node:fs";
import { textWidth } from "../services/subtitle.js";
import type {
  AudioManifest,
  AudioParagraph,
  CardManifest,
  CardSpec,
  MaterialItem,
  MaterialManifest,
  ParagraphScenePlan,
  ScenePlanScene,
  Transcript,
} from "../types.js";

export type ContractLevel = "error" | "warning";

/** 自检问题码（稳定标识，界面按它分组） */
export type ContractCode =
  | "canvas-invalid"
  | "audio-missing"
  | "audio-mismatch"
  | "audio-extra"
  | "audio-partial"
  | "material-missing"
  | "material-duplicate"
  | "material-range"
  | "material-fallback"
  | "material-video"
  | "info-range-unpaired"
  | "info-range-reversed"
  | "info-range-bounds"
  | "info-overlap"
  | "scene-gap"
  | "scene-overlap"
  | "scene-range"
  | "scene-order"
  | "quote-unmatched"
  | "text-overflow"
  | "card-chapter-range"
  | "card-duplicate-kind";

export interface ContractIssue {
  level: ContractLevel;
  code: ContractCode;
  /** 1 起段落号；不针对具体段落的检查（画幅、片头/片尾卡）不填 */
  paragraph?: number;
  message: string;
}

export interface ContractCounts {
  error: number;
  warning: number;
}

export interface ContractReport {
  /** 没有任何 error；warning 不影响 ok */
  ok: boolean;
  /** issues 中 level === "error" 的子集，按检查顺序排列 */
  errors: ContractIssue[];
  /** issues 中 level === "warning" 的子集，按检查顺序排列 */
  warnings: ContractIssue[];
  counts: ContractCounts;
  /** 全部问题：errors 在前、warnings 在后 */
  issues: ContractIssue[];
}

export interface RenderContractInput {
  transcript: Transcript;
  audio: AudioManifest;
  material: MaterialManifest;
  cards?: CardManifest | null;
  width: number;
  height: number;
}

/**
 * 文案显示宽度上限（汉字 1、半角 0.5），与 cards.ts / scenes.ts 的 MAX_* 同源。
 * 渲染侧会用 cleanCardText 截断这些字段，超限意味着文案会被切短或挤出版面。
 */
const LIMITS = {
  /** cards.ts MAX_TITLE */
  title: 14,
  /** cards.ts MAX_CHAPTER */
  chapterTitle: 12,
  /** cards.ts MAX_INTRO_SUBTITLE */
  subtitle: 16,
  /** scenes.ts MAX_STATEMENT_TITLE（WheelCard 标题共用） */
  statementTitle: 18,
  /** scenes.ts MAX_STATEMENT_SUBTITLE */
  statementSubtitle: 14,
  /** scenes.ts MAX_UNDERLINE_TITLE */
  underlineTitle: 12,
  /** scenes.ts MAX_UNDERLINE_PASSAGE（按去标点后的正文字宽） */
  underlinePassage: 52,
  /** cards.ts MAX_PERSON_NAME */
  personTitle: 18,
  /** cards.ts MAX_COMPARE_TITLE */
  compareTitle: 20,
  /** cards.ts MAX_COMPARE_NAME */
  compareName: 8,
  /** cards.ts MAX_STANCE */
  stance: 24,
  /** cards.ts MAX_NOTE */
  note: 22,
  /** cards.ts MAX_ROLE */
  role: 22,
  /** cards.ts MAX_BEAT_TEXT */
  beatText: 14,
  /** scenes.ts MAX_FLOW_TEXT */
  flowText: 12,
  /** cards.ts MAX_TIMELINE_TEXT */
  timelineText: 16,
  /** cards.ts MAX_TIMELINE_TIME */
  timelineTime: 10,
  /** cards.ts draftInfoToSpec 里 stat.value 的 cleanCardText 上限 */
  statValue: 10,
  /** scenes.ts MAX_WHEEL_ITEM_LENGTH */
  wheelItem: 8,
  /** scenes.ts MAX_WHEEL_NOTE */
  wheelNote: 16,
  /** cards.ts MAX_DIAGRAM_LABEL（图示卡节点名） */
  diagramLabel: 10,
  /** cards.ts MAX_DIAGRAM_TEXT（图示卡节点说明） */
  diagramText: 16,
} as const;

type EmitIssue = (level: ContractLevel, code: ContractCode, paragraph: number | undefined, message: string) => void;

/**
 * 与 cards.ts normalizeLine / scenes.ts normalize 同源：去标点与空白后再比子串。
 * 合成阶段 resolveQuote 用的就是这套口径，自检必须和它保持一致，
 * 否则会出现「自检说能对上、渲染却定位不到」的分歧。
 */
function normalizeQuoteText(value: string): string {
  return value.replace(/[\s，,。.！!？?；;：:、“”‘’"'（）()《》〈〉【】…—\-·~]/g, "");
}

/** 消息里展示的短摘录：过长截断，避免一条 issue 拖得很长 */
function previewText(text: string, max = 24): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

function formatWidth(width: number): string {
  return Number.isInteger(width) ? String(width) : String(Math.round(width * 100) / 100);
}

/** 把未知值写进消息：缺失 / 空值与数字字符串区分开 */
function show(value: unknown): string {
  if (value === undefined) return "缺失";
  if (value === null) return "空";
  return String(value);
}

/** 把升序下标压成 [1~2、4] 形式，用于空洞 / 重叠区间 */
function formatIndexRanges(indices: number[]): string {
  if (indices.length === 0) return "";
  const parts: string[] = [];
  let start = indices[0]!;
  let prev = start;
  for (let i = 1; i <= indices.length; i++) {
    const current = indices[i];
    if (current !== undefined && current === prev + 1) {
      prev = current;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}~${prev}`);
    if (current !== undefined) {
      start = current;
      prev = current;
    }
  }
  return parts.join("、");
}

/**
 * 标题宽度上限按实际生效的截断规则取：
 * - 信息卡（item.infoCards）与版式卡（cards.items）在合成前走 cards.ts normalizeSpec：
 *   人物卡 18、章节卡 12、其余 14；
 * - 分镜场景（item.scenePlan）不走 normalizeSpec，沿用生成时的模板上限：
 *   StatementCard / WheelCard 18、UnderlineCard 12、人物卡 18、对比卡 20、其余 14。
 */
function titleLimit(spec: CardSpec, fromScenePlan: boolean): number {
  if (!fromScenePlan) {
    if (spec.kind === "chapter") return LIMITS.chapterTitle;
    if (spec.compositionId.startsWith("PersonCard")) return LIMITS.personTitle;
    return LIMITS.title;
  }
  switch (spec.compositionId) {
    case "StatementCard":
    case "WheelCard":
      return LIMITS.statementTitle;
    case "UnderlineCard":
      return LIMITS.underlineTitle;
    case "PersonCard":
    case "PersonCardHero":
    case "PersonCardCompact":
      return LIMITS.personTitle;
    case "CompareCard":
    case "CompareCardStacked":
      return LIMITS.compareTitle;
    default:
      return LIMITS.title;
  }
}

function labelOfCard(title: string | undefined, fallback: string, max = 12): string {
  const clean = typeof title === "string" ? previewText(title, max) : "";
  return clean ? `「${clean}」` : fallback;
}

/** 单个文案字段的宽度检查：只告警，不拦截渲染 */
function checkWidth(
  value: unknown,
  limit: number,
  field: string,
  label: string,
  paragraph: number | undefined,
  emit: EmitIssue,
): void {
  if (typeof value !== "string") return;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return;
  const width = textWidth(text);
  if (width <= limit) return;
  emit(
    "warning",
    "text-overflow",
    paragraph,
    `${label} 的 ${field} 宽度 ${formatWidth(width)} 字，超过模板上限 ${limit} 字：「${previewText(text)}」`,
  );
}

/** 一张 CardSpec 的全部文案字段与模板上限的保守宽度检查 */
function checkCardTextOverflow(
  spec: CardSpec | null | undefined,
  label: string,
  paragraph: number | undefined,
  emit: EmitIssue,
  fromScenePlan: boolean,
): void {
  if (!spec || typeof spec !== "object") return;
  const compositionId = spec.compositionId;
  checkWidth(spec.title, titleLimit(spec, fromScenePlan), "title", label, paragraph, emit);
  checkWidth(
    spec.subtitle,
    compositionId === "StatementCard" ? LIMITS.statementSubtitle : LIMITS.subtitle,
    "subtitle",
    label,
    paragraph,
    emit,
  );
  // 原文摘录的上限按去标点后的正文字宽算（与 scenes.ts fitUnderlinePassage 的 plainCount 口径一致）
  if (compositionId === "UnderlineCard" && typeof spec.passage === "string" && spec.passage.trim()) {
    const width = textWidth(normalizeQuoteText(spec.passage));
    if (width > LIMITS.underlinePassage) {
      emit(
        "warning",
        "text-overflow",
        paragraph,
        `${label} 的 passage 去掉标点后宽度 ${formatWidth(width)} 字，超过模板上限 ${LIMITS.underlinePassage} 字：「${previewText(spec.passage)}」`,
      );
    }
  }
  if (Array.isArray(spec.beats)) {
    const beatLimit = compositionId === "FlowCard" ? LIMITS.flowText : LIMITS.beatText;
    spec.beats.forEach((beat, index) => {
      checkWidth(beat?.text, beatLimit, `beats[${index}].text`, label, paragraph, emit);
    });
  }
  if (spec.compare && typeof spec.compare === "object") {
    (["left", "right"] as const).forEach((sideKey) => {
      const side = spec.compare?.[sideKey];
      if (!side) return;
      checkWidth(side.name, LIMITS.compareName, `compare.${sideKey}.name`, label, paragraph, emit);
      checkWidth(side.stance, LIMITS.stance, `compare.${sideKey}.stance`, label, paragraph, emit);
      checkWidth(side.note, LIMITS.note, `compare.${sideKey}.note`, label, paragraph, emit);
    });
  }
  if (Array.isArray(spec.timeline)) {
    spec.timeline.forEach((node, index) => {
      checkWidth(node?.time, LIMITS.timelineTime, `timeline[${index}].time`, label, paragraph, emit);
      checkWidth(node?.text, LIMITS.timelineText, `timeline[${index}].text`, label, paragraph, emit);
    });
  }
  if (spec.stat && typeof spec.stat === "object") {
    checkWidth(spec.stat.value, LIMITS.statValue, "stat.value", label, paragraph, emit);
    checkWidth(spec.stat.caption, LIMITS.note, "stat.caption", label, paragraph, emit);
    checkWidth(spec.stat.note, LIMITS.note, "stat.note", label, paragraph, emit);
  }
  if (spec.wheel && typeof spec.wheel === "object") {
    if (Array.isArray(spec.wheel.items)) {
      spec.wheel.items.forEach((item, index) => {
        checkWidth(item, LIMITS.wheelItem, `wheel.items[${index}]`, label, paragraph, emit);
      });
    }
    checkWidth(spec.wheel.note, LIMITS.wheelNote, "wheel.note", label, paragraph, emit);
  }
  if (Array.isArray(spec.diagram)) {
    spec.diagram.forEach((node, index) => {
      checkWidth(node?.label, LIMITS.diagramLabel, `diagram[${index}].label`, label, paragraph, emit);
      checkWidth(node?.text, LIMITS.diagramText, `diagram[${index}].text`, label, paragraph, emit);
    });
  }
  checkWidth(spec.role, LIMITS.role, "role", label, paragraph, emit);
  checkWidth(spec.line, LIMITS.stance, "line", label, paragraph, emit);
}

interface QuoteContext {
  paragraph: number;
  label: string;
  /** 已规范化（去标点空白）的溯源文本；只包含声明区间 / 本场景覆盖的句子 */
  ground: string;
  /** 消息里的范围描述，如「声明的句区间（0 起第 2~5 句）」 */
  scope: string;
  emit: EmitIssue;
  /** 是否同时检查 wheel 答案（仅分镜场景需要） */
  checkWheelAnswer: boolean;
}

/**
 * 检查一张卡片上的 quote 能否在允许的台词文本里找到。
 * 找不到时不会阻止渲染，只是对应的逐条上屏 / 分栏延时 / 节点点亮会退回静态节奏。
 */
function checkSpecQuotes(spec: CardSpec | null | undefined, ctx: QuoteContext): void {
  if (!spec || typeof spec !== "object") return;
  const check = (raw: unknown, field: string): void => {
    if (typeof raw !== "string") return;
    const quote = raw.trim();
    if (!quote) return;
    const needle = normalizeQuoteText(quote);
    // resolveQuote 要求去标点后至少 2 个字，否则直接返回 null
    if (needle.length < 2) {
      ctx.emit(
        "warning",
        "quote-unmatched",
        ctx.paragraph,
        `${ctx.label} 的 ${field}「${previewText(quote, 20)}」去标点后不足 2 个字，无法在${ctx.scope}中定位，对应内容的出场时机不会生效`,
      );
      return;
    }
    if (!ctx.ground.includes(needle)) {
      ctx.emit(
        "warning",
        "quote-unmatched",
        ctx.paragraph,
        `${ctx.label} 的 ${field}「${previewText(quote, 20)}」未在${ctx.scope}中找到，对应内容的出场时机不会生效`,
      );
    }
  };
  if (Array.isArray(spec.beats)) {
    spec.beats.forEach((beat, index) => check(beat?.quote, `beats[${index}].quote`));
  }
  if (spec.compare && typeof spec.compare === "object") {
    check(spec.compare.left?.quote, "compare.left.quote");
    check(spec.compare.right?.quote, "compare.right.quote");
  }
  if (Array.isArray(spec.timeline)) {
    spec.timeline.forEach((node, index) => check(node?.quote, `timeline[${index}].quote`));
  }
  check(spec.statQuote, "statQuote");
  if (ctx.checkWheelAnswer && spec.wheel && typeof spec.wheel === "object") {
    const items = Array.isArray(spec.wheel.items) ? spec.wheel.items : [];
    const answer = typeof items[0] === "string" ? items[0].trim() : "";
    if (answer) {
      const needle = normalizeQuoteText(answer);
      if (needle.length < 2) {
        ctx.emit(
          "warning",
          "quote-unmatched",
          ctx.paragraph,
          `${ctx.label} 的 wheel 答案「${previewText(answer, 20)}」去标点后不足 2 个字，无法在${ctx.scope}中定位，轮盘落定后无法匹配答案`,
        );
      } else if (!ctx.ground.includes(needle)) {
        ctx.emit(
          "warning",
          "quote-unmatched",
          ctx.paragraph,
          `${ctx.label} 的 wheel 答案「${previewText(answer, 20)}」未在${ctx.scope}中找到，轮盘落定后无法匹配答案`,
        );
      }
    }
  }
}

/**
 * 信息卡（item.infoCards）：
 * - 句区间 0 起、含两端；允许留空（不要求覆盖整段），只要求不重叠、不越界；
 * - 区间非法（未成对 / 非整数 / 颠倒 / 越界）报 error；
 * - 区间重叠报 warning；
 * - quote 只在声明的句区间内溯源（未声明区间时按整段），找不到报 warning。
 */
function checkInfoCards(paragraph: number, sentences: string[], cards: CardSpec[] | undefined, emit: EmitIssue): void {
  if (!Array.isArray(cards) || cards.length === 0) return;
  const count = sentences.length;
  const validRanges: { cardIndex: number; from: number; to: number }[] = [];
  cards.forEach((card, cardIndex) => {
    const titleText = typeof card?.title === "string" ? card.title : undefined;
    const label = `第 ${paragraph} 段第 ${cardIndex + 1} 张信息卡${labelOfCard(titleText, "")}`;
    const rawFrom: unknown = card?.fromSentence;
    const rawTo: unknown = card?.toSentence;
    const hasFrom = rawFrom !== undefined && rawFrom !== null;
    const hasTo = rawTo !== undefined && rawTo !== null;
    let range: { from: number; to: number } | undefined;
    if (hasFrom !== hasTo) {
      emit(
        "error",
        "info-range-unpaired",
        paragraph,
        `${label} 的 fromSentence/toSentence 未成对出现（fromSentence=${show(rawFrom)}，toSentence=${show(rawTo)}），无法确定上屏区间`,
      );
    } else if (hasFrom && hasTo) {
      if (
        typeof rawFrom !== "number" ||
        typeof rawTo !== "number" ||
        !Number.isInteger(rawFrom) ||
        !Number.isInteger(rawTo)
      ) {
        emit(
          "error",
          "info-range-bounds",
          paragraph,
          `${label} 的句区间不是整数（fromSentence=${show(rawFrom)}，toSentence=${show(rawTo)}），应为 0..${count - 1} 内的整数`,
        );
      } else if (rawFrom > rawTo) {
        emit(
          "error",
          "info-range-reversed",
          paragraph,
          `${label} 的句区间倒置（fromSentence=${rawFrom} > toSentence=${rawTo}），应满足 fromSentence <= toSentence`,
        );
      } else if (rawFrom < 0 || rawTo > count - 1) {
        emit(
          "error",
          "info-range-bounds",
          paragraph,
          count === 0
            ? `${label} 使用了句区间 [${rawFrom}..${rawTo}]，但本段没有可分句的台词`
            : `${label} 的句区间 [${rawFrom}..${rawTo}] 超出本段句范围 0..${count - 1}`,
        );
      } else {
        range = { from: rawFrom, to: rawTo };
        validRanges.push({ cardIndex, from: rawFrom, to: rawTo });
      }
    }
    /*
     * 区间非法（已单独报 error）或旧数据 / 手动卡没给区间时，quote 按整段台词溯源，
     * 避免因为区间问题再连带报一串无关的 quote 告警。
     */
    const groundTexts = range ? sentences.slice(range.from, range.to + 1) : sentences;
    checkSpecQuotes(card, {
      paragraph,
      label,
      ground: normalizeQuoteText(groundTexts.join("")),
      scope: range ? `声明的句区间（0 起第 ${range.from}~${range.to} 句）` : "整段台词",
      emit,
      checkWheelAnswer: false,
    });
  });
  for (let a = 0; a < validRanges.length; a++) {
    for (let b = a + 1; b < validRanges.length; b++) {
      const left = validRanges[a]!;
      const right = validRanges[b]!;
      if (left.from <= right.to && right.from <= left.to) {
        emit(
          "warning",
          "info-overlap",
          paragraph,
          `第 ${paragraph} 段信息卡区间重叠：第 ${left.cardIndex + 1} 张 [${left.from}..${left.to}] 与第 ${right.cardIndex + 1} 张 [${right.from}..${right.to}] 重叠，两张卡的上屏窗口会互相挤压`,
        );
      }
    }
  }
}

/**
 * 段落分镜（item.scenePlan）：
 * - 场景区间（0 起、含两端）必须按数组顺序从 0 连续覆盖到 count-1，无空洞、无重叠、无越界；
 * - 区间非法 / 空洞 / 重叠 / 纯顺序错乱分别报 error；
 * - beats / compare / timeline / statQuote / wheel 答案只在本场景覆盖的句子里溯源，找不到报 warning。
 */
function checkScenePlan(
  paragraph: number,
  sentences: string[],
  plan: ParagraphScenePlan | undefined,
  emit: EmitIssue,
): void {
  if (!plan || typeof plan !== "object") return;
  const count = sentences.length;
  const scenes: ScenePlanScene[] = Array.isArray(plan.scenes) ? plan.scenes : [];
  if (count === 0) {
    emit("error", "scene-gap", paragraph, `第 ${paragraph} 段没有可分句的台词，分镜无法覆盖任何句子`);
    return;
  }
  if (scenes.length === 0) {
    emit(
      "error",
      "scene-gap",
      paragraph,
      `第 ${paragraph} 段有 scenePlan 但 scenes 为空，未覆盖句下标 0..${count - 1}`,
    );
    return;
  }
  const coverage = new Array<number>(count).fill(0);
  const valid: { sceneIndex: number; from: number; to: number; scene: ScenePlanScene }[] = [];
  scenes.forEach((scene, sceneIndex) => {
    const from: unknown = scene?.fromSentence;
    const to: unknown = scene?.toSentence;
    if (typeof from !== "number" || typeof to !== "number") {
      emit(
        "error",
        "scene-range",
        paragraph,
        `第 ${paragraph} 段分镜第 ${sceneIndex + 1} 场的句区间非法（fromSentence=${show(from)}，toSentence=${show(to)}）：应为 0..${count - 1} 内的整数且 fromSentence <= toSentence`,
      );
      return;
    }
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > count - 1 || from > to) {
      emit(
        "error",
        "scene-range",
        paragraph,
        `第 ${paragraph} 段分镜第 ${sceneIndex + 1} 场的句区间非法（fromSentence=${from}，toSentence=${to}）：应为 0..${count - 1} 内的整数且 fromSentence <= toSentence`,
      );
      return;
    }
    valid.push({ sceneIndex, from, to, scene });
    for (let s = from; s <= to; s++) coverage[s] = (coverage[s] ?? 0) + 1;
  });
  const gaps: number[] = [];
  const overlaps: number[] = [];
  for (let s = 0; s < count; s++) {
    const hits = coverage[s] ?? 0;
    if (hits === 0) gaps.push(s);
    else if (hits > 1) overlaps.push(s);
  }
  if (gaps.length > 0) {
    emit(
      "error",
      "scene-gap",
      paragraph,
      `第 ${paragraph} 段分镜未连续覆盖全部台词：句下标 ${formatIndexRanges(gaps)} 没有场景覆盖（应连续覆盖 0..${count - 1}）`,
    );
  }
  if (overlaps.length > 0) {
    emit(
      "error",
      "scene-overlap",
      paragraph,
      `第 ${paragraph} 段分镜场景区间重叠：句下标 ${formatIndexRanges(overlaps)} 被多个场景重复覆盖`,
    );
  }
  // 区间本身无空洞无重叠、但数组顺序错乱：按数组顺序渲染会把场景边界对错台词
  if (gaps.length === 0 && overlaps.length === 0 && valid.length > 1) {
    for (let i = 1; i < valid.length; i++) {
      const prev = valid[i - 1]!;
      const current = valid[i]!;
      if (current.from !== prev.to + 1) {
        emit(
          "error",
          "scene-order",
          paragraph,
          `第 ${paragraph} 段分镜场景顺序错乱：第 ${current.sceneIndex + 1} 场应从句 ${prev.to + 1} 开始（当前 fromSentence=${current.from}），场景按数组顺序渲染`,
        );
        break;
      }
    }
  }
  for (const entry of valid) {
    const specTitle = typeof entry.scene.spec?.title === "string" ? entry.scene.spec.title : undefined;
    const label = `第 ${paragraph} 段分镜第 ${entry.sceneIndex + 1} 场${labelOfCard(specTitle, "")}`;
    const groundTexts = sentences.slice(entry.from, entry.to + 1);
    checkSpecQuotes(entry.scene.spec, {
      paragraph,
      label,
      ground: normalizeQuoteText(groundTexts.join("")),
      scope: `本场景覆盖的台词（0 起第 ${entry.from}~${entry.to} 句）`,
      emit,
      checkWheelAnswer: true,
    });
    checkCardTextOverflow(entry.scene.spec, label, paragraph, emit, true);
  }
}

/** 配音清单：每段台词分句数与配音文件条数必须逐一相等 */
function checkAudio(audio: AudioManifest, sentencesByParagraph: string[][], emit: EmitIssue): void {
  const count = sentencesByParagraph.length;
  const entries = Array.isArray(audio.paragraphs) ? audio.paragraphs : [];
  if (audio.partial === true) {
    emit("error", "audio-partial", undefined, "配音清单标记为 partial（合成途中的部分清单），不能用于正式渲染");
  }
  const grouped = new Map<number, AudioParagraph[]>();
  for (const entry of entries) {
    const index: unknown = entry?.index;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 1 || index > count) {
      const paragraph = typeof index === "number" && Number.isInteger(index) ? index : undefined;
      emit(
        "warning",
        "audio-extra",
        paragraph,
        `配音清单存在超出剧本范围的段落号 ${show(index)}（剧本共 ${count} 段），不会被使用`,
      );
      continue;
    }
    const bucket = grouped.get(index) ?? [];
    bucket.push(entry);
    grouped.set(index, bucket);
  }
  for (let paragraph = 1; paragraph <= count; paragraph++) {
    const list = grouped.get(paragraph) ?? [];
    const sentenceCount = sentencesByParagraph[paragraph - 1]?.length ?? 0;
    if (list.length === 0) {
      emit(
        "error",
        "audio-missing",
        paragraph,
        `第 ${paragraph} 段缺少配音清单（audio.paragraphs 中没有 index=${paragraph}）`,
      );
      continue;
    }
    if (list.length > 1) {
      emit(
        "error",
        "audio-mismatch",
        paragraph,
        `第 ${paragraph} 段在配音清单中出现 ${list.length} 次，段落号必须唯一`,
      );
    }
    const entry = list[0]!;
    const dialogues = Array.isArray(entry.dialogues) ? entry.dialogues : [];
    const files = dialogues.flatMap((dialogue) => (Array.isArray(dialogue?.files) ? dialogue.files : []));
    if (files.length === 0) {
      emit(
        "error",
        "audio-missing",
        paragraph,
        sentenceCount > 0
          ? `第 ${paragraph} 段有 ${sentenceCount} 句台词，但没有任何配音文件（dialogues[].files[] 为空）`
          : `第 ${paragraph} 段没有任何配音文件（dialogues[].files[] 为空）`,
      );
      continue;
    }
    if (files.length !== sentenceCount) {
      emit(
        "error",
        "audio-mismatch",
        paragraph,
        `第 ${paragraph} 段台词共 ${sentenceCount} 句，配音文件有 ${files.length} 条，数量不一致`,
      );
    }
    files.forEach((file, k) => {
      const name: unknown = file?.file;
      if (typeof name !== "string" || !name.trim()) {
        emit("error", "audio-missing", paragraph, `第 ${paragraph} 段第 ${k + 1} 条配音缺少文件名（file 为空）`);
      }
    });
  }
}

/** 单条素材：兜底标记与视频路径存在性都只作 warning，不拦截渲染 */
function checkMaterialItem(paragraph: number, item: MaterialItem, emit: EmitIssue): void {
  if (item.fallback === true) {
    emit(
      "warning",
      "material-fallback",
      paragraph,
      `第 ${paragraph} 段没有实拍素材（fallback），合成时将改用设计卡兜底`,
    );
    return;
  }
  const videoPath = typeof item.videoPath === "string" ? item.videoPath.trim() : "";
  if (!videoPath) {
    emit(
      "warning",
      "material-video",
      paragraph,
      `第 ${paragraph} 段素材缺少视频路径（videoPath 为空），合成时将退回设计卡兜底`,
    );
    return;
  }
  let exists: boolean;
  try {
    exists = fs.existsSync(videoPath);
  } catch {
    exists = false;
  }
  if (!exists) {
    emit(
      "warning",
      "material-video",
      paragraph,
      `第 ${paragraph} 段素材视频不存在：${videoPath}，合成时将退回设计卡兜底`,
    );
  }
}

/**
 * 素材清单：每个台词段落恰好一项。
 * 返回每段实际生效的素材项（重复时取第一个，与 compose 的 find 语义一致）供后续信息卡 / 分镜检查使用。
 */
function checkMaterial(material: MaterialManifest, paragraphCount: number, emit: EmitIssue): Map<number, MaterialItem> {
  const effective = new Map<number, MaterialItem>();
  const grouped = new Map<number, MaterialItem[]>();
  const items = Array.isArray(material.items) ? material.items : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const paragraph: unknown = item.paragraph;
    if (typeof paragraph !== "number" || !Number.isInteger(paragraph) || paragraph < 1 || paragraph > paragraphCount) {
      const issueParagraph = typeof paragraph === "number" && Number.isInteger(paragraph) ? paragraph : undefined;
      emit(
        "warning",
        "material-range",
        issueParagraph,
        `素材项的段落号 ${show(paragraph)} 超出剧本范围（1..${paragraphCount}），不会被使用`,
      );
      continue;
    }
    const bucket = grouped.get(paragraph) ?? [];
    bucket.push(item);
    grouped.set(paragraph, bucket);
  }
  for (let paragraph = 1; paragraph <= paragraphCount; paragraph++) {
    const list = grouped.get(paragraph) ?? [];
    if (list.length === 0) {
      emit(
        "error",
        "material-missing",
        paragraph,
        `第 ${paragraph} 段缺少素材项（material.items 中没有 paragraph=${paragraph}）`,
      );
      continue;
    }
    if (list.length > 1) {
      emit("warning", "material-duplicate", paragraph, `第 ${paragraph} 段有 ${list.length} 个素材项，只使用第一个`);
    }
    const item = list[0]!;
    effective.set(paragraph, item);
    checkMaterialItem(paragraph, item, emit);
  }
  return effective;
}

/** 版式清单（cards.items）：章节卡段号越界、重复 intro/outro、卡片文案溢出都只作 warning */
function checkCardsManifest(cards: CardManifest, paragraphCount: number, emit: EmitIssue): void {
  const items = Array.isArray(cards.items) ? cards.items : [];
  const introCount = items.filter((spec) => spec?.kind === "intro").length;
  const outroCount = items.filter((spec) => spec?.kind === "outro").length;
  if (introCount > 1) {
    emit("warning", "card-duplicate-kind", undefined, `卡片清单中有 ${introCount} 张片头卡（intro），只应保留一张`);
  }
  if (outroCount > 1) {
    emit("warning", "card-duplicate-kind", undefined, `卡片清单中有 ${outroCount} 张片尾卡（outro），只应保留一张`);
  }
  items.forEach((spec, index) => {
    if (!spec || typeof spec !== "object") return;
    const title = typeof spec.title === "string" ? spec.title : undefined;
    const display = labelOfCard(title, `第 ${index + 1} 张卡`);
    const label = `版式卡${display}`;
    let paragraph: number | undefined;
    if (spec.kind === "chapter") {
      const raw: unknown = spec.paragraph;
      const valid = typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= paragraphCount;
      if (!valid) {
        if (typeof raw === "number" && Number.isInteger(raw)) {
          paragraph = raw;
          emit(
            "warning",
            "card-chapter-range",
            raw,
            `章节卡${display}的段落号 ${raw} 超出剧本范围（1..${paragraphCount}）`,
          );
        } else {
          emit(
            "warning",
            "card-chapter-range",
            undefined,
            `章节卡${display}的段落号缺失或不是整数，应为 1..${paragraphCount} 内的整数`,
          );
        }
      } else {
        paragraph = raw;
      }
    }
    checkCardTextOverflow(spec, label, paragraph, emit, false);
  });
}

function checkCanvas(width: number, height: number, emit: EmitIssue): void {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    emit("error", "canvas-invalid", undefined, `画幅无效：width=${show(width)}，height=${show(height)}，应为正数`);
  }
}

/**
 * 预渲染契约自检入口。
 *
 * 检查顺序固定：画幅 → 配音 → 素材 → 各段信息卡 → 各段分镜 → 版式清单。
 * 返回的 issues 先列 error 再列 warning；errors / warnings 是 issues 按 level 的子集，counts 与之对齐。
 */
export function checkRenderContract(input: RenderContractInput): ContractReport {
  const collected: ContractIssue[] = [];
  const emit: EmitIssue = (level, code, paragraph, message) => {
    collected.push(paragraph === undefined ? { level, code, message } : { level, code, paragraph, message });
  };
  const paragraphs = Array.isArray(input.transcript?.paragraphs) ? input.transcript.paragraphs : [];
  const sentencesByParagraph = paragraphs.map((paragraph) => {
    const dialogues = Array.isArray(paragraph?.dialogues) ? paragraph.dialogues : [];
    return dialogues.flatMap((dialogue) => (Array.isArray(dialogue?.contents) ? dialogue.contents : []));
  });
  checkCanvas(input.width, input.height, emit);
  checkAudio(input.audio, sentencesByParagraph, emit);
  const effectiveItems = checkMaterial(input.material, paragraphs.length, emit);
  for (let paragraph = 1; paragraph <= paragraphs.length; paragraph++) {
    const item = effectiveItems.get(paragraph);
    if (!item) continue;
    const sentences = sentencesByParagraph[paragraph - 1] ?? [];
    checkInfoCards(paragraph, sentences, item.infoCards, emit);
    checkScenePlan(paragraph, sentences, item.scenePlan, emit);
    if (Array.isArray(item.infoCards)) {
      item.infoCards.forEach((card, cardIndex) => {
        const title = typeof card?.title === "string" ? card.title : undefined;
        const label = `第 ${paragraph} 段第 ${cardIndex + 1} 张信息卡${labelOfCard(title, "")}`;
        checkCardTextOverflow(card, label, paragraph, emit, false);
      });
    }
  }
  if (input.cards) checkCardsManifest(input.cards, paragraphs.length, emit);
  const errors = collected.filter((issue) => issue.level === "error");
  const warnings = collected.filter((issue) => issue.level === "warning");
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    counts: { error: errors.length, warning: warnings.length },
    issues: [...errors, ...warnings],
  };
}
