/**
 * 剧本生成：ReAct 工具循环。
 *
 * 抓取原文 → 模型用工具（看结构 / 读段落 / 搜关键词 / 保存并拿到机器校验 / 调审稿）反复修改 →
 * submit_script 只有在硬性校验零问题且审稿通过时才接受 → 拆句。
 *
 * 旧版「策划 → 写稿 → 改写 → 规则返修 → 审稿 → 审稿返修」的固定流水线已移除：
 * 写几版、何时审稿、读哪些段落、何时交稿都由模型在循环里自己决定。
 */
import fs from "node:fs";
import path from "node:path";
import { autoSubtitleFontSize, SUBTITLE_WIDTH_RATIO } from "../config.js";
import {
  chatReply,
  extractJsonObject,
  type LlmMessage,
  type LlmReply,
  type LlmTool,
  type ReplyOptions,
} from "../services/llm.js";
import { fetchContent } from "../services/fetcher.js";
import { loadCriticPrompts, loadScriptPrompts } from "../services/prompts.js";
import { splitContent } from "./split.js";
import { charsPerLine, MAX_SUBTITLE_LINES, textWidth } from "../services/subtitle.js";
import type { PromptSource, RawTranscript, TaskContext, Transcript } from "../types.js";
import { stageText, userError } from "../errors.js";
import type { Bilingual } from "../i18n.js";
import { logText } from "../logs.js";

const FILES = {
  html: "_html.txt",
  script: "_transcript.json",
  trace: "_script-trace.json",
} as const;

const SCRIPT_STAGES = ["fetch", "write", "split"] as const;
/** 动作、情绪注释常用这些括号开头 */
const BRACKETS = ["（", "(", "【", "["];

/** 审稿通过分；另外 fidelity 低于门槛或审稿点了事实问题同样不算通过 */
const REVIEW_THRESHOLD = (() => {
  const value = Number(process.env.SHORTDECK_SCRIPT_REVIEW_THRESHOLD);
  return Number.isFinite(value) && value > 0 && value <= 1 ? value : 0.82;
})();
/** fidelity 低于这条线说明还有事实、口径或编造问题，不能因为其他维度分高就放过 */
const FACT_GATE = 0.6;
/** 工具说明和提示词跟着真实校验门槛走，不能在文案里另写一份分数 */
const REVIEW_PASS_RULE = `审稿结果的 overall 达到 threshold（当前为 ${Math.round(REVIEW_THRESHOLD * 100)}，百分制）、无 mustFix、fidelity ≥ ${FACT_GATE}（0~1 分制）、无事实/口径问题`;
/** 连续几次审稿都没有比历史最高分更高，就判定审稿停滞，不再继续烧步数 */
const REVIEW_STALL_LIMIT = 3;
/** 累计保存了多少版干净稿还没审稿，到了就强制只接受 critique_script；中间存过带硬问题的稿不会清零 */
const CLEAN_SAVES_BEFORE_REVIEW = 3;
/** 单轮冻结原因的优先级：后面的状态覆盖前面的（提交 > 收尾 > 锁稿 > 审稿 > 动笔 > 正常） */
type ReactGuard = "normal" | "mustWrite" | "mustReview" | "frozen" | "finishing" | "submitted";

/** ReAct 循环的步数上限：每一步是一次模型调用，可以包含多个工具调用 */
const MAX_REACT_STEPS = (() => {
  const value = Number(process.env.SHORTDECK_SCRIPT_MAX_STEPS);
  return Number.isFinite(value) && value >= 4 && value <= 100 ? Math.floor(value) : 40;
})();
/** 审稿通过后的收尾步：工具收窄为只剩 submit_script，避免把步数用光来不及交稿 */
const GRACE_STEPS = 3;

/**
 * 保存第一版之前的探索预算：实测模型可能用几十步通读全文、反复搜索核查，把步数花光还没保存过一版。
 * 到软上限时提醒一次，超过硬上限只接受 save_script。
 */
function exploreSoft(maxSteps: number): number {
  return Math.max(3, Math.ceil(maxSteps * 0.25));
}
function exploreCap(maxSteps: number): number {
  return Math.max(4, Math.ceil(maxSteps * 0.5));
}

/** 各风格的篇幅提示（字，含标点） */
const LENGTH_RANGE: Record<PromptSource, [number, number]> = {
  podcast: [550, 750],
  talkshow: [550, 750],
  crosstalk: [600, 800],
};

export interface ScriptRules {
  source: PromptSource;
  speakers: string[];
  maxTitle: number;
  /** 网页原文；带上后额外核对稿件里的阿拉伯数字是否都能在原文里找到 */
  article?: string;
}

/** 提示词给的是硬区间，这里各留一点余量，只拦明显跑偏的稿子 */
const RULES: Record<PromptSource, Omit<ScriptRules, "speakers" | "source">> = {
  podcast: { maxTitle: 20 },
  crosstalk: { maxTitle: 20 },
  talkshow: { maxTitle: 20 },
};

export function scriptRules(
  source: PromptSource,
  speakers: { main: string; guest: string },
  article?: string,
): ScriptRules {
  return {
    ...RULES[source],
    source,
    speakers: source === "talkshow" ? [speakers.main] : [speakers.main, speakers.guest],
    ...(article ? { article } : {}),
  };
}

/** 按字幕里的显示宽度算：半角字符占半格，字幕一行的容量是按全角字算的 */
function countChars(text: string): number {
  let width = 0;
  for (const ch of text) width += HALF_WIDTH.test(ch) ? 0.5 : 1;
  return width;
}

/** 拉丁字母、数字、半角标点都只占半格 */
const HALF_WIDTH = /[A-Za-z0-9\s!-/:-@[-`{-~]/;

/**
 * 去掉纯数据注释的括号，例如「28家（23.1%）」。
 * 那是数字的补充说明，不是动作或情绪注释；括号里的内容仍会被正文一起读出来，
 * 把整句打回重写反而会逼模型删掉百分比或换成另一种口径。
 */
function stripNumericParens(text: string): string {
  return text.replace(/[（(]\s*[0-9０-９]+(?:\.[0-9０-９]+)?\s*[%％]?\s*[）)]/g, "");
}

/** 抽出可比对的阿拉伯数字片段：全角转半角、去掉千分位、去掉整数前导零 */
function numberTokens(text: string): string[] {
  const normalized = text
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/(\d)[,，](?=\d{3}(?!\d))/g, "$1");
  return [...normalized.matchAll(/\d+(?:\.\d+)?/g)].map((match) => {
    const [int = "", dec] = match[0].split(".");
    const trimmed = int.replace(/^0+(?=\d)/, "");
    // 23.10% 与 23.1% 是同一个数，末尾的小数零不能制造「原文没有这个数字」的误报
    return dec ? `${trimmed}.${dec}`.replace(/0+$/, "").replace(/\.$/, "") : trimmed;
  });
}

/**
 * 数字锚点守卫：稿件里出现的阿拉伯数字必须能在原文里找到。
 * 只查数值是否出现过，不判断单位与归属；中文数字（七成八、近八成）留给审稿判断，避免误伤口语约数。
 */
export function factNumberIssues(raw: RawTranscript, article: string): string[] {
  const known = new Set(numberTokens(article));
  if (known.size === 0) return [];

  const issues: string[] = [];
  const badIn = (text: string) => [...new Set(numberTokens(text))].filter((token) => !known.has(token));
  const title = raw.title.trim();
  if (title) {
    const bad = badIn(title);
    if (bad.length > 0) issues.push(`title 出现原文没有的数字「${bad.join("、")}」，核对是否写错或编造`);
  }
  raw.paragraphs.forEach((paragraph, pi) => {
    paragraph.dialogues.forEach((dialogue, di) => {
      const bad = badIn(dialogue.content);
      if (bad.length > 0) {
        issues.push(`第 ${pi + 1} 段第 ${di + 1} 轮出现原文没有的数字「${bad.join("、")}」，核对是否写错或编造`);
      }
    });
  });
  return issues;
}

/**
 * 把推测说成已知的常用说法。原文没这么写、稿子却用了，通常是替受访者编心理活动：
 * 「明知是 AI 扫书」「怀疑买家是 AI 公司」「心知肚明」。只查这类断言性强的词，
 * 原文自己也用了的（例如「警惕」）不算，避免误伤。
 */
const CERTAINTY_MARKS = ["明知", "心知肚明", "心里有数", "早就知道", "看穿了"];
/** 「怀疑」只在指向买家/对方/AI 时才算替受访者下判断；「我都怀疑这书……」是主持人的自嘲，不算 */
const SUSPICION = /怀疑[，,：:\s]*(?:买家|对方|这批|他们|背后|是\s*AI|是\s*ai)/;

export function factCertaintyIssues(raw: RawTranscript, article: string): string[] {
  const issues: string[] = [];
  const check = (text: string, where: string) => {
    for (const mark of CERTAINTY_MARKS) {
      if (text.includes(mark) && !article.includes(mark)) {
        issues.push(`${where}用了原文没有的「${mark}」，把未确认的事说成已知或猜测，核对是否编造`);
      }
    }
    const suspicion = SUSPICION.exec(text);
    if (suspicion && !article.includes("怀疑")) {
      issues.push(`${where}写了原文没有的「${suspicion[0]}」，把推测说成了受访者的判断，核对是否编造`);
    }
  };
  check(raw.title, "title ");
  raw.paragraphs.forEach((paragraph, pi) => {
    paragraph.dialogues.forEach((dialogue, di) => {
      check(dialogue.content, `第 ${pi + 1} 段第 ${di + 1} 轮`);
    });
  });
  return issues;
}

/** 结尾常见的总结/建议句式：出现这些词基本是在讲道理，而不是给画面 */
const SUMMARY_MARKS = [
  "是起点",
  "不是答案",
  "比的",
  "跑下去",
  "关键在",
  "才是",
  "说到底",
  "归根结底",
  "说白了",
  "本质上",
  "先得",
  "记住",
  "趁早",
  "平衡点",
  "拼谁",
  "看谁",
  "能不能",
  "路还长",
];

/** 收集全部问题，含不拦稿子的软约束 */
function collectIssues(raw: RawTranscript, rules: ScriptRules): string[] {
  const issues: string[] = [];
  const title = raw.title.trim();
  if (!title) issues.push("title 为空");
  else if (countChars(title) > rules.maxTitle) issues.push(`title 超过 ${rules.maxTitle} 字`);

  raw.paragraphs.forEach((paragraph, pi) => {
    paragraph.dialogues.forEach((dialogue, di) => {
      const where = `第 ${pi + 1} 段第 ${di + 1} 轮`;
      const content = dialogue.content.trim();

      if (!rules.speakers.includes(dialogue.speaker)) {
        issues.push(`${where}角色「${dialogue.speaker}」不在允许名单`);
      }
      if (!content) {
        issues.push(`${where}台词为空`);
        return;
      }
      if (BRACKETS.some((mark) => stripNumericParens(content).includes(mark))) issues.push(`${where}含括号注释`);
      if (/[*#`~]/.test(content)) issues.push(`${where}含 Markdown 标记`);
      if (/[\u{1f300}-\u{1faff}\u{2600}-\u{27bf}]/u.test(content)) issues.push(`${where}含表情符号`);
    });
  });

  /* 结尾三句落在总结或建议上，观众一眼看得出来，直接报问题 */
  const tail = raw.paragraphs
    .flatMap((paragraph) => paragraph.dialogues)
    .slice(-3)
    .map((dialogue) => dialogue.content.trim())
    .filter(Boolean);
  const summaryMark = tail.flatMap((content) => SUMMARY_MARKS.filter((mark) => content.includes(mark)))[0];
  /*
   * 相声的底本身就是一个包袱，可能故意用「才是」「说到底」这种句式翻；
   * 机械匹配会误伤，交给审稿判断「底是不是包袱」。
   */
  if (rules.source !== "crosstalk" && summaryMark) {
    issues.push(`结尾像总结或建议（「${summaryMark}」），应落在具体画面、数字、反转或包袱上`);
  }

  /*
   * 相声的捧哏连着两条只问不演，就从搭档退化成采访了；不分段，跨段也算。
   * 报错必须把两句原话和「中间隔了逗哏回答也算」讲清楚，否则模型看着中间有回答会以为误报、反复原样重发。
   */
  if (rules.source === "crosstalk") {
    const guest = rules.speakers[1];
    let run = 0;
    let prevWhere = "";
    let prevContent = "";
    outer: for (const [pi, paragraph] of raw.paragraphs.entries()) {
      for (const [di, dialogue] of paragraph.dialogues.entries()) {
        if (dialogue.speaker !== guest) continue;
        const content = dialogue.content.trim();
        const pure = /[？?]\s*$/.test(content) && countChars(content) <= 12;
        run = pure ? run + 1 : 0;
        if (pure && run >= 2) {
          const curWhere = `第 ${pi + 1} 段第 ${di + 1} 轮`;
          issues.push(
            `捧哏连续两条纯追问：${prevWhere}「${prevContent}」和 ${curWhere}「${preview(content, 24)}」（规则里中间隔了${rules.speakers[0] ?? "逗哏"}的回答也算连着追问，只有改成非问句才打断计数）。请把这句「${preview(content, 24)}」直接改写成不带「？」的接梗、装傻吐槽或补充句`,
          );
          break outer;
        }
        if (pure) {
          prevWhere = `第 ${pi + 1} 段第 ${di + 1} 轮`;
          prevContent = preview(content, 24);
        }
      }
    }
  }

  /* 脱口秀讲成第三人称旁白，就退化成科普了 */
  if (
    rules.source === "talkshow" &&
    !raw.paragraphs.some((paragraph) => paragraph.dialogues.some((dialogue) => dialogue.content.includes("我")))
  ) {
    issues.push("脱口秀通篇没有第一人称「我」，容易讲成旁白");
  }

  /* 数字是最硬的事实锚点：原文里没有的阿拉伯数字，要么写错要么是编的 */
  if (rules.article) {
    issues.push(...factNumberIssues(raw, rules.article));
    issues.push(...factCertaintyIssues(raw, rules.article));
  }

  return [...new Set(issues)];
}

/** 返修只看会让人看不下去、或者根本渲染不出来的问题；清单长度交给调用方按需截断 */
export function scriptIssues(raw: RawTranscript, rules: ScriptRules): string[] {
  return collectIssues(raw, rules);
}

/** 取一条台词的正文，兼容 content 与 contents: string[] 两种字段名 */
function dialogueBody(dialogue: Record<string, unknown> | null): string {
  const content = typeof dialogue?.content === "string" ? dialogue.content.trim() : "";
  if (content) return content;

  const contents = dialogue?.contents;
  if (Array.isArray(contents)) {
    const joined = contents
      .filter((part): part is string => typeof part === "string")
      .join("")
      .trim();
    if (joined) return joined;
  }
  return "";
}

/** 校验并规整外部传入的剧本结构；导出仅为单测能直接覆盖各种坏输入 */
export function normalizeRaw(input: unknown): RawTranscript {
  const obj = input as Record<string, unknown> | null;
  if (!obj || typeof obj !== "object") throw userError("scriptTopLevel", 500);

  const title = typeof obj.title === "string" ? obj.title.trim() : "";

  const rawParagraphs = obj.paragraphs;
  if (!Array.isArray(rawParagraphs) || rawParagraphs.length === 0) {
    throw userError("scriptNoParagraphs", 500);
  }

  const paragraphs: RawTranscript["paragraphs"] = [];
  rawParagraphs.forEach((p, index) => {
    const paragraph = p as Record<string, unknown> | null;
    if (!paragraph || typeof paragraph !== "object") throw userError("scriptParagraphShape", 500, { n: index + 1 });

    const rawDialogues = paragraph.dialogues;
    const dialogues: RawTranscript["paragraphs"][number]["dialogues"] = [];
    /*
     * 空段要能说清是哪种空：字段名写错（text / line）和确实一句没写，
     * 调用方要改的东西完全不同，笼统报「没有有效对话」等于让人猜。
     */
    let speakerSeen = false;
    let bodyFieldSeen = false;

    if (Array.isArray(rawDialogues)) {
      for (const d of rawDialogues) {
        const dialogue = d as Record<string, unknown> | null;
        const speaker = typeof dialogue?.speaker === "string" ? dialogue.speaker.trim() : "";
        if (speaker) speakerSeen = true;
        if (typeof dialogue?.content === "string" || Array.isArray(dialogue?.contents)) bodyFieldSeen = true;

        const content = dialogueBody(dialogue);
        if (speaker && content) dialogues.push({ speaker, content });
      }
    }

    // 整段没有可用台词视为结构错误，交给修复回路处理
    if (dialogues.length === 0) {
      if (speakerSeen && !bodyFieldSeen) throw userError("scriptDialogueNoContent", 500, { n: index + 1 });
      throw userError("scriptParagraphEmpty", 500, { n: index + 1 });
    }

    const description = typeof paragraph.description === "string" ? paragraph.description.trim() : "";
    paragraphs.push({ description, dialogues });
  });

  if (paragraphs.length === 0) throw userError("scriptNoDialogue", 500);
  return { title, paragraphs };
}

export function toTranscript(raw: RawTranscript): Transcript {
  return {
    title: raw.title,
    paragraphs: raw.paragraphs.map((p) => ({
      description: p.description,
      dialogues: p.dialogues.map((d) => {
        const contents = splitContent(d.content);
        return { speaker: d.speaker, contents, contentsTts: [...contents] };
      }),
    })),
  };
}

export function sentenceCount(transcript: Transcript): number {
  return transcript.paragraphs.reduce((sum, p) => sum + p.dialogues.reduce((s, d) => s + d.contents.length, 0), 0);
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function preview(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/* ------------------------------ 字幕行宽校验 ------------------------------ */

export interface CueLimits {
  /** 单行最多几个全角字宽 */
  maxCueChars: number;
  /** 两行合计的字宽上限 */
  twoLineLimit: number;
}

/** 与成片烧字幕同一套算法：按画宽与自动 / 指定字号算每行容量 */
export function subtitleCueLimits(width: number, subtitleFontSize?: number): CueLimits {
  const area = Math.round(width * SUBTITLE_WIDTH_RATIO);
  const fontSize =
    subtitleFontSize !== undefined && subtitleFontSize > 0 ? Math.round(subtitleFontSize) : autoSubtitleFontSize(width);
  const maxCueChars = charsPerLine(area, fontSize);
  return { maxCueChars, twoLineLimit: maxCueChars * MAX_SUBTITLE_LINES };
}

export interface ScriptMetrics {
  paragraphs: number;
  dialogues: number;
  cues: number;
  /** 台词字数（含标点） */
  chars: number;
  maxCueWidth: number;
}

export function scriptMetrics(raw: RawTranscript): ScriptMetrics {
  let dialogues = 0;
  let cues = 0;
  let chars = 0;
  let maxCueWidth = 0;
  raw.paragraphs.forEach((paragraph) => {
    paragraph.dialogues.forEach((dialogue) => {
      dialogues += 1;
      chars += dialogue.content.length;
      let parts: string[];
      try {
        parts = splitContent(dialogue.content);
      } catch {
        parts = [dialogue.content];
      }
      parts.forEach((cue) => {
        cues += 1;
        maxCueWidth = Math.max(maxCueWidth, textWidth(cue));
      });
    });
  });
  return { paragraphs: raw.paragraphs.length, dialogues, cues, chars, maxCueWidth };
}

/** 所有字幕超宽提示共用的改法说明，避免和 splitContent 的真实规则打架 */
const CUE_SPLIT_HINT =
  "字幕太长的句子把中间的逗号改成句号「。」拆成两句（或拆成两轮独立台词），每半句至少 10 字否则会被自动并回；只加逗号不会拆成两条字幕";

/**
 * 给一条超宽字幕找可直接照抄的断句位置：把某个逗号/顿号/冒号换成句号，
 * 再用真实的 splitContent + 字宽校验验证拆完恰好两段且都不超两行上限。
 */
function suggestCueSplits(cue: string, twoLineLimit: number): [string, string][] {
  const found: { pair: [string, string]; diff: number }[] = [];
  for (let i = 1; i < cue.length - 1; i++) {
    if (!"，,、：:".includes(cue[i - 1] ?? "")) continue;
    const candidate = `${cue.slice(0, i - 1)}。${cue.slice(i)}`;
    let parts: string[];
    try {
      parts = splitContent(candidate);
    } catch {
      continue;
    }
    if (parts.length !== 2) continue;
    const widths = parts.map((part) => textWidth(part));
    if (widths.some((w) => w > twoLineLimit)) continue;
    found.push({ pair: [parts[0]!, parts[1]!], diff: Math.abs(widths[0]! - widths[1]!) });
  }
  found.sort((a, b) => a.diff - b.diff);
  const seen = new Set<string>();
  const picked: [string, string][] = [];
  for (const item of found) {
    const key = item.pair.join("\n");
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(item.pair);
    if (picked.length >= 2) break;
  }
  return picked;
}

/** 单条字幕拆句后超过两行（或宽过两行上限）的，逐条报出来，并附上验证可行的拆法 */
export function scriptCueIssues(raw: RawTranscript, limits: CueLimits): string[] {
  const issues: string[] = [];
  raw.paragraphs.forEach((paragraph, pi) => {
    paragraph.dialogues.forEach((dialogue, di) => {
      let parts: string[];
      try {
        parts = splitContent(dialogue.content);
      } catch {
        parts = [dialogue.content];
      }
      parts.forEach((cue, ci) => {
        /*
         * 只按字宽判：超过两行上限（两行容量的字宽之和）就一定排不下。
         * 不调用 wrapLines 做真实折行 —— 分词折行遇到没有标点的长串会退化得很慢，
         * 校验必须在毫秒级返回，宁可按字宽保守判。
         */
        const width = textWidth(cue);
        if (width > limits.twoLineLimit) {
          const lines = Math.ceil(width / Math.max(1, limits.maxCueChars));
          const splits = suggestCueSplits(cue, limits.twoLineLimit);
          const advice = splits.length
            ? `。可直接照抄的改法（把逗号改成句号）：${splits.map(([a, b]) => `「${a}」+「${b}」`).join("；或 ")}；也可以把这两半拆成两轮独立台词`
            : `。${CUE_SPLIT_HINT}；若改不下来就直接删短这句`;
          issues.push(
            `第 ${pi + 1} 段第 ${di + 1} 轮第 ${ci + 1} 句字幕大约会占 ${lines} 行（上限 ${MAX_SUBTITLE_LINES} 行，宽 ${width}，两行上限 ${limits.twoLineLimit}）：「${preview(cue, 40)}」${advice}`,
          );
        }
      });
    });
  });
  return issues;
}

/* --------------------------------- 审稿 --------------------------------- */

export interface Critique {
  overall: number;
  issues: string[];
  /** 审稿认为必须返修的问题：不因总分达标而放过 */
  mustFix: boolean;
  /** 审稿给的事实/口径分；低于 FACT_GATE 时即使总分达标也强制返修 */
  fidelity?: number;
  /** 审稿自己标注的：issues 里是否含事实、口径或编造问题（模型没给时看下面的保守兜底） */
  factual?: boolean;
}

export function needsRepair(critique: Critique, threshold = REVIEW_THRESHOLD): boolean {
  return critique.overall < threshold || critique.mustFix || (critique.fidelity ?? 1) < FACT_GATE;
}

/*
 * 审稿自己列出的问题里只要有一条像事实/口径问题，就按事实问题处理：
 * 实测模型会给「整体 86 分、fidelity 0.85」的同时在 issues 里指出数字口径错位，不能因为分高就放过。
 *
 * 优先信审稿在 JSON 里显式给的 `factual` 字段。旧提示词或模型漏给时才用下面的文本兜底，
 * 而且必须避开「节奏、笑点、措辞」这类不带事实错的句子。
 */
const FACT_ISSUE_PATTERNS: readonly RegExp[] = [
  // 明说捏造
  /编造|虚构|杜撰|捏造|凭空|无中生有|张冠李戴/,
  // 原文没写 / 与原文不符
  /原文(?:里|中)?(?:没有|没写|未写|并未|未提|未说明|未交代)(?![^。；]{0,10}(?:情绪|语气|修辞|文风|措辞))|与原文(?:不符|不一致|有出入|相反)|不符合原文|(?:不在|超出)\s*(?:source|原文)/i,
  /\bsource\b(?:里|中)?(?:没有|没写|未写|未提|只说|只提)|(?:source|原文)\s*未(?:写|提|说明|交代)/i,
  // 「把 X 说成/写成 Y」只有 Y 是明确的事实性口径才算；「把一句拆成两轮」「把总结改成回扣」这类风格意见不算
  /把[^。；！？]{1,50}(?:说成|写成|错写成)(?:全体|全部|所有|普遍|泛指|确定|事实|已知|唯一|原因|结果|后果|[^。；，]{0,16}(?:全部|都|全体|所有|普遍))/,
  // 「把样本说成查了全体」这类：Y 里带「全体/协会查了」
  /把[^。；！？]{1,80}(?:说成|写成)[^。；，]{0,24}(?:协会查了|查了全部|全体|全部|所有|普遍)/,
  // 主语/归属被挪到别人头上
  /(?:把[^。；]{1,20}|是)[^。；]{0,8}(?:说成|写成|当成)[^。；]{0,10}(?:的主体|主语|拒绝[^。；]{0,8}的主体)|(?:主语|主体|归属)[^。；]{0,16}(?:原文是|应是|应为|其实是|而是)/,
  // 「原文只说…未说明…」说明稿件补出了原文没有的信息
  /原文(?:只|仅)(?:说|提|写|给)(?![^。；]{0,12}(?:可保留|可以保留|建议|不算错|没错|一致|正确))[^。；]{0,40}(?:未说明|没说|并未说明|未提|未交代|没有说|不含)/,
  // 明确点名丢了/漏了限定、口径、数据
  /(?:丢|漏)(?:了|掉)(?:原文的?)?(?:「[^」]{1,24}」|「[^」]{0,12}(?:限定|口径|数据|数字|百分比|比例|主体|主语|时间))|(?:丢|漏)(?:了|掉)原文的?「|漏掉[^。；]{0,30}(?:限定|口径|数据|数字|百分比|比例)|(?:丢|漏)(?:了|掉)[^。；]{0,16}的?「[^」]+」(?:这一|这个|的)?(?:限定|口径)/,
  /(?:限定|口径|范围|基数|中心语|量词|单位)(?:错位|有误|出错|说错|不对|略偏|偏了|丢失|丢了|不一致|与原文|与\s*source)|把[^。；]{1,30}(?:样本|部分|受访)[^。；]{0,12}(?:说成|写成|当成)(?:全体|全部|所有|普遍)/i,
  /(?:主语|主体|归属|中心语|量词|数字|百分比|比例)(?:写错|错了|不符|对不上|错位|被换成|张冠李戴)|(?:比例|数字|百分比|口径)(?:说成|写成)[^。；，]{1,12}(?:比例|数字|单子|全体|全部)/,
  /推测(?:性表述)?(?:说成|写成|当成)(?:确定|事实|已知)|把推测说成|说成(?:确定)?事实/,
  // 原文没写的动机、后果、画面、推断（必须落在事实性名词上）
  /(?:没有|缺乏|无)(?:原文)?(?:依据|出处|支撑)的[^。；]{0,16}(?:动机|原因|结论|后果|画面|细节)|(?:原文|source)[^。；]{0,10}(?:没有|没写|未写)[^。；]{0,14}(?:动机|原因|后果|延伸|定性|画面|细节|推断|推测|心理|机制|渠道)/i,
  // 前后矛盾
  /(?:自相矛盾|直接矛盾|与原文相矛盾)|与第\s*\d+\s*段[^。；]{0,20}矛盾/,
  // 事实性定性
  /(?:与实际|与事实|与史实)(?:不符|不一致)|(?:不符|不符合)史实|不符合事实|失实/,
];

export function hasFactualIssue(critique: Critique): boolean {
  // 审稿显式给了判定就以它为准：true 不再看措辞，false 也不再走下面的文本兜底
  if (typeof critique.factual === "boolean") return critique.factual;
  return critique.issues.some((issue) => FACT_ISSUE_PATTERNS.some((pattern) => pattern.test(issue)));
}

/** 审稿通过：总分达标、没有 mustFix、fidelity 达标，并且没有事实/口径问题 */
export function critiquePassed(critique: Critique): boolean {
  return !needsRepair(critique) && !hasFactualIssue(critique);
}

/** 审稿未通过的实际原因，按事实优先列出；与 critiquePassed 共用同一组闸门 */
function critiqueFailureReasons(critique: Critique): string[] {
  const reasons: string[] = [];
  if (hasFactualIssue(critique)) reasons.push("事实/口径问题");
  if (critique.mustFix) reasons.push("有必须修改的项");
  if ((critique.fidelity ?? 1) < FACT_GATE) reasons.push("事实分偏低");
  if (critique.overall < REVIEW_THRESHOLD) reasons.push("总分未达标");
  return reasons;
}

/**
 * 审稿输入：原文与待审剧本。
 * ReAct 流程没有独立草稿，候选稿就是 script 本身。
 */
export function buildCriticInput(
  style: PromptSource,
  speakers: string[],
  source: string,
  script: RawTranscript,
  previousReview?: Critique | null,
): string {
  const previous = previousReview
    ? {
        overall: Math.round(previousReview.overall * 100),
        ...(previousReview.fidelity !== undefined ? { fidelity: previousReview.fidelity } : {}),
        mustFix: previousReview.mustFix,
        issues: previousReview.issues,
      }
    : null;
  return JSON.stringify({ style, speakers, source, script, ...(previous ? { previousReview: previous } : {}) });
}

export function parseCritique(answer: string): Critique | null {
  const json = extractJsonObject(answer);
  if (!json) return null;

  try {
    const data = JSON.parse(json) as {
      overall?: unknown;
      scores?: unknown;
      issues?: unknown;
      mustFix?: unknown;
      factual?: unknown;
    };
    const scores =
      data.scores && typeof data.scores === "object" ? Object.values(data.scores as Record<string, unknown>) : [];
    const numbers = scores.map(Number).filter((n) => Number.isFinite(n));

    let overall = Number(data.overall);
    if (!Number.isFinite(overall)) {
      overall = numbers.length ? numbers.reduce((sum, n) => sum + n, 0) / numbers.length : Number.NaN;
    }
    if (!Number.isFinite(overall)) return null;
    if (overall > 1) overall /= 100;

    const issues = Array.isArray(data.issues)
      ? data.issues.filter((v): v is string => typeof v === "string" && v.trim().length > 0).slice(0, 6)
      : [];
    const mustFix = data.mustFix === true || data.mustFix === "true";
    const factual = typeof data.factual === "boolean" ? data.factual : undefined;
    const rawFidelity = (data.scores as Record<string, unknown> | undefined)?.fidelity;
    let fidelity = Number(rawFidelity);
    if (Number.isFinite(fidelity)) {
      if (fidelity > 1) fidelity /= 100;
      fidelity = Math.min(1, Math.max(0, fidelity));
    }

    return {
      overall: Math.min(1, Math.max(0, overall)),
      issues,
      mustFix,
      // 旧式审稿结果没有 scores.fidelity 时保持原结构，不凭空补一个值
      ...(Number.isFinite(fidelity) ? { fidelity } : {}),
      // 旧式审稿结果没有 factual 时同样保持原结构，交给保守的文本兜底
      ...(factual !== undefined ? { factual } : {}),
    };
  } catch {
    return null;
  }
}

function describeCritique(critique: Critique): {
  overall: number;
  threshold: number;
  fidelity?: number;
  mustFix: boolean;
  factual?: boolean;
  issues: string[];
  passed: boolean;
} {
  return {
    overall: Math.round(critique.overall * 100),
    threshold: Math.round(REVIEW_THRESHOLD * 100),
    ...(critique.fidelity !== undefined ? { fidelity: critique.fidelity } : {}),
    mustFix: critique.mustFix,
    ...(critique.factual !== undefined ? { factual: critique.factual } : {}),
    issues: critique.issues,
    passed: critiquePassed(critique),
  };
}

/* ------------------------------ ReAct 工具定义 ------------------------------ */

const SCRIPT_TOOLS: LlmTool[] = [
  {
    type: "function",
    function: {
      name: "outline",
      description:
        "列出原文总字数、总段数和识别出的标题/小标题（段号从 1 开始）。先调用它了解全文结构，再决定读哪些段落。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "read_paragraphs",
      description: "按段号读原文。一次最多 40 段、约 8000 字；超长段会分段返回，用 nextOffset 续读。",
      parameters: {
        type: "object",
        properties: {
          start: { type: "integer", description: "起始段号，从 1 开始，默认 1" },
          count: { type: "integer", description: "读取段数，默认 20，最多 40" },
          offset: { type: "integer", description: "起始段内部的字符偏移，默认 0；续读时填上次返回的 nextOffset" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_article",
      description:
        "在原文里搜索关键词（空格分隔多个词表示同时包含），返回命中的段号和上下文片段。核对数字、人名、原话、限定语时用。",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "关键词；空格分隔多个词表示同时包含" } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_script",
      description:
        "保存一版剧本并返回机器校验结果：结构、标题宽度、说话人、括号/Markdown/表情、结尾总结句、数字锚点、确定性用词、单条字幕行数、字数。issues 非空就按条修改后再存。",
      parameters: {
        type: "object",
        properties: {
          script: {
            type: "object",
            description: "完整剧本：{title, paragraphs:[{description, dialogues:[{speaker, content}]}]}",
            properties: {
              title: { type: "string" },
              paragraphs: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    description: { type: "string" },
                    dialogues: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: { speaker: { type: "string" }, content: { type: "string" } },
                        required: ["speaker", "content"],
                      },
                    },
                  },
                  required: ["description", "dialogues"],
                },
              },
            },
            required: ["title", "paragraphs"],
          },
        },
        required: ["script"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "critique_script",
      description: "让审稿模型对当前保存的剧本打分并列出问题（事实/口径/结构/文风）。不修改剧本，只返回评分和 issues。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "submit_script",
      description: `提交当前保存的剧本。只有硬性校验零问题、且审稿通过（${REVIEW_PASS_RULE}）才会被接受。`,
      parameters: { type: "object", properties: {} },
    },
  },
];

/** 拼在写作提示词后面的工具使用说明 */
function buildGuide(
  style: PromptSource,
  speakers: { main: string; guest: string },
  maxSteps: number,
  graceSteps: number,
  limits: CueLimits,
): string {
  const solo = style === "talkshow";
  const partnerRole = style === "crosstalk" ? "捧哏" : "追问";
  const speakerRule = solo
    ? `speaker 只能是「${speakers.main}」（单人脱口秀的主讲，不写第二个角色）。`
    : `speaker 只能是「${speakers.main}」（主讲）和「${speakers.guest}」（${partnerRole}）。`;
  const exampleDialogues = solo
    ? [{ speaker: speakers.main, content: "…" }]
    : [
        { speaker: speakers.main, content: "…" },
        { speaker: speakers.guest, content: "…" },
      ];
  return [
    "━━━━━━━━━━━━━━━━━━━━",
    "💻 本次工作方式：通过工具完成，不直接输出成稿",
    "",
    `原文不会贴在对话里。请用工具阅读、检索、保存、自检、审稿、提交；系统会返回每次工具调用的结果。主循环最多 ${maxSteps} 步；审稿通过且硬性校验零问题后，若还没提交，最多再给 ${graceSteps} 步收尾（总计最多 ${maxSteps + graceSteps} 次模型调用，收尾只接受 submit_script）。只有 submit_script 通过才会产稿。`,
    "",
    "可用工具：",
    "- outline：列出原文总字数、总段数和标题/小标题。",
    "- read_paragraphs(start, count, offset)：按段号读原文（从 1 开始，一次最多 40 段、约 8000 字；超长段用返回的 nextOffset 续读）。",
    "- search_article(query)：搜索关键词，返回命中段号和上下文；空格分隔多个词表示同时包含。",
    "- save_script(script)：保存剧本并立刻返回机器校验结果（结构、标题宽度、说话人、括号/Markdown/表情、结尾总结句、数字锚点、确定性用词、单条字幕行数、字数）。",
    "- critique_script()：让审稿模型对当前剧本打分并列出 issues（事实/口径/结构/文风），不改稿。",
    `- submit_script()：提交当前剧本；硬性校验零问题且审稿通过（${REVIEW_PASS_RULE}）才接受。`,
    "",
    "建议流程（时间预算：读原文别超过总步数的四分之一，之后只按 issues 局部补读）：",
    "1. 先 outline 看全文结构，挑一个有反差、两分半能讲透的断面；用 search_article / read_paragraphs 把相关段落、数字、人名和限定语读准。不要按年份复述全文。",
    "2. 按上面的写作要求写成稿：{title, paragraphs:[{description, dialogues:[{speaker, content}]}]}。",
    "3. 调用 save_script 保存，按返回的 issues 逐条修改，直到硬性问题清零；篇幅按提示词要求控制（notes 会提示）。",
    "4. 调用 critique_script；按 issues 先改事实口径，再改结构文风。每次只改 issues 指出的那几句台词，其余台词保持原样（整段重写容易把原文限定改丢、改出新的措辞问题）；factual=true 时的事实类问题必须改对，factual=false 时不要为了文风把事实句子改错，但 mustFix=true、总分未达标或 fidelity 偏低时仍须按 issues 继续修改。每次改完先 save_script 再重新 critique_script（旧审稿结果会作废），直到审稿通过。",
    "5. 审稿通过后立即调用 submit_script 提交，不要再改稿或重新审稿：系统只接受 submit_script，其它调用会被拒绝。",
    "6. save_script 返回 unchanged:true 说明你提交的剧本与上一版逐字相同、没有保存；要真正改动 issues 指出的台词再保存。",
    "",
    "硬性规则（机器校验，不通过 submit_script 不收）：",
    `- ${speakerRule}`,
    "- title 显示宽度 ≤ 20（汉字算 1，半角字符算 0.5）。",
    `- 每条台词拆句后，单条字幕最多占两行（每行约 ${limits.maxCueChars} 个全角字宽，两行约 ${limits.twoLineLimit}）；长句在逗号处改成句号「。」断句或拆成多轮台词，只加逗号不会拆字幕。`,
    "- 不出现括号注释、Markdown、表情符号、序号、旁白。",
    "- 稿件里的阿拉伯数字必须都能在原文里找到；原文没写的事件经过、言行、因果动机或猜测不要当成事实写。",
    "",
    "save_script 的 script 参数示例：",
    JSON.stringify({ title: "…", paragraphs: [{ description: "…", dialogues: exampleDialogues }] }),
  ].join("\n");
}

/** 执行一个工具调用，返回给模型的 JSON 字符串和给日志看的一句摘要 */
async function executeTool(
  name: string,
  rawArgs: string,
  ctx: {
    article: string;
    paragraphs: string[];
    headings: { n: number; text: string }[];
    rules: ScriptRules;
    limits: CueLimits;
    style: PromptSource;
    criticPrompt: string;
    reply: (messages: LlmMessage[], opts: ReplyOptions) => Promise<LlmReply>;
    signal: AbortSignal;
    state: {
      script: RawTranscript | null;
      critique: Critique | null;
      /** 上一次拿到的审稿结果（跨改稿保留），用于下一轮审稿对照已改正的问题 */
      previousCritique: Critique | null;
      submitted: boolean;
      saveCount: number;
      /** 连续没有进展的保存次数：内容与上一版逐字相同，或保存后 issue 清单一字未变 */
      stuckStreak: number;
      /** 上一次保存的 issue 签名，用于判断这次保存有没有进展 */
      lastIssues: string | null;
      /** 最近一次审稿之后累计保存了多少版不同的干净稿（硬性问题清零）；中间存过带硬问题的稿不清零，审稿后清零 */
      cleanSaves: number;
      /** 历史最高审稿分（0~1），用于判断新一次审稿有没有比之前更好 */
      bestReview: number;
      /** 最近一次审稿的分数（0~1） */
      lastReview: number;
      /** 连续几次审稿没有刷新 bestReview */
      reviewStall: number;
      /** 审稿连续停滞到上限：循环应停止，不再浪费步数 */
      reviewStalled: boolean;
    };
  },
): Promise<{ result: string; detail: Bilingual }> {
  let toolArgs: Record<string, unknown> = {};
  if (rawArgs.trim()) {
    try {
      const parsed = JSON.parse(rawArgs) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {
          result: JSON.stringify({ error: "arguments 必须是 JSON 对象" }),
          detail: { zh: "参数不是 JSON 对象", en: "arguments must be a JSON object" },
        };
      }
      toolArgs = parsed as Record<string, unknown>;
    } catch {
      return {
        result: JSON.stringify({ error: `arguments 不是合法 JSON：${preview(rawArgs, 120)}` }),
        detail: { zh: "参数不是合法 JSON", en: "arguments are not valid JSON" },
      };
    }
  }

  const evaluate = (raw: RawTranscript) => {
    const stats = scriptMetrics(raw);
    const issues = [...new Set([...scriptIssues(raw, ctx.rules), ...scriptCueIssues(raw, ctx.limits)])];
    const notes: string[] = [];
    const [min, max] = LENGTH_RANGE[ctx.style];
    if (stats.chars < min - 50) notes.push(`篇幅偏短：当前 ${stats.chars} 字（提示词要求约 ${min}~${max} 字）`);
    else if (stats.chars > max + 100) notes.push(`篇幅偏长：当前 ${stats.chars} 字（提示词要求约 ${min}~${max} 字）`);
    return { stats, issues, notes };
  };

  switch (name) {
    case "outline":
      return {
        result: JSON.stringify({
          chars: ctx.article.length,
          paragraphs: ctx.paragraphs.length,
          headings: ctx.headings,
          hint: "用 read_paragraphs(start, count, offset) 读原文，段号从 1 开始；用 search_article 定位关键词。",
        }),
        detail: { zh: "查看原文结构", en: "outlined the article" },
      };

    case "read_paragraphs": {
      const rawStart = Number(toolArgs.start ?? 1);
      const rawCount = Number(toolArgs.count ?? 20);
      const rawOffset = Number(toolArgs.offset ?? 0);
      const start = Math.max(1, Math.trunc(Number.isFinite(rawStart) ? rawStart : 1));
      const count = Math.min(40, Math.max(1, Math.trunc(Number.isFinite(rawCount) ? rawCount : 20)));
      const offset = Math.max(0, Math.trunc(Number.isFinite(rawOffset) ? rawOffset : 0));
      const firstText = ctx.paragraphs[start - 1];
      if (firstText !== undefined && offset > 0 && offset >= firstText.length) {
        return {
          result: JSON.stringify({ error: `offset 超出起始段可读范围（0~${firstText.length - 1}）` }),
          detail: { zh: "读取偏移超出起始段", en: "paragraph offset out of range" },
        };
      }
      const picked: { n: number; text: string; offset?: number }[] = [];
      let used = 0;
      let truncated = false;
      let nextOffset: number | undefined;
      for (let n = start; n <= ctx.paragraphs.length && picked.length < count; n++) {
        const original = ctx.paragraphs[n - 1] ?? "";
        // offset 只作用于起始段；后面的段从第一个字符完整读起
        const itemOffset = n === start ? offset : 0;
        const text = original.slice(itemOffset);
        if (picked.length > 0 && used + text.length > 8000) {
          truncated = true;
          break;
        }
        let shown = text.slice(0, 8000 - used);
        // 截断点不能落在代理对中间；续读偏移按原文的 UTF-16 下标计算
        if (shown.length < text.length && /[\uD800-\uDBFF]$/.test(shown)) shown = shown.slice(0, -1);
        picked.push({ n, text: shown, ...(itemOffset > 0 ? { offset: itemOffset } : {}) });
        used += shown.length;
        if (shown.length < text.length) {
          truncated = true;
          nextOffset = itemOffset + shown.length;
          break;
        }
      }
      const lastItem = picked[picked.length - 1];
      const last = lastItem ? lastItem.n : start - 1;
      return {
        result: JSON.stringify({
          from: start,
          to: last,
          total: ctx.paragraphs.length,
          truncated,
          paragraphs: picked,
          next: nextOffset !== undefined ? last : last + 1,
          ...(nextOffset !== undefined ? { nextOffset } : {}),
        }),
        detail: { zh: `读原文 第 ${start}-${last} 段`, en: `read paragraphs ${start}-${last}` },
      };
    }

    case "search_article": {
      const query = typeof toolArgs.query === "string" ? toolArgs.query.trim() : "";
      if (!query) {
        return {
          result: JSON.stringify({ error: "query 不能为空" }),
          detail: { zh: "搜索词为空", en: "empty query" },
        };
      }
      const terms = query
        .split(/[\s|]+/)
        .map((term) => term.trim().toLowerCase())
        .filter(Boolean);
      const matches: { n: number; snippet: string }[] = [];
      for (let n = 1; n <= ctx.paragraphs.length; n++) {
        const text = ctx.paragraphs[n - 1] ?? "";
        const lower = text.toLowerCase();
        if (!terms.every((term) => lower.includes(term))) continue;
        const first = terms[0] ?? "";
        const at = lower.indexOf(first);
        const from = Math.max(0, at - 50);
        const to = Math.min(text.length, at + first.length + 80);
        matches.push({
          n,
          snippet: `${from > 0 ? "…" : ""}${text.slice(from, to)}${to < text.length ? "…" : ""}`,
        });
        if (matches.length >= 12) break;
      }
      return {
        result: JSON.stringify({
          query,
          terms,
          matches,
          returned: matches.length,
          ...(matches.length >= 12 ? { note: "命中超过 12 段，只返回前 12 段；可加关键词缩小范围" } : {}),
        }),
        detail: { zh: `搜索「${query}」命中 ${matches.length} 段`, en: `searched "${query}" (${matches.length} hits)` },
      };
    }

    case "save_script": {
      let raw: RawTranscript;
      try {
        raw = normalizeRaw(toolArgs.script);
      } catch (error) {
        return {
          result: JSON.stringify({ saved: false, error: `剧本结构不合法：${errorText(error)}` }),
          detail: { zh: "保存失败：剧本结构不合法", en: "save failed: invalid script structure" },
        };
      }
      // 规范化后与上一版逐字相同：不消耗版本号、不作废已有审稿结果，只提醒模型真正去改
      const sameAsLast = ctx.state.script !== null && JSON.stringify(raw) === JSON.stringify(ctx.state.script);
      if (sameAsLast) {
        ctx.state.stuckStreak += 1;
        const report = evaluate(raw);
        const pendingReview = ctx.state.critique !== null && !critiquePassed(ctx.state.critique);
        const cueIssue = report.issues.some((issue) => issue.includes("字幕"));
        return {
          result: JSON.stringify({
            saved: false,
            unchanged: true,
            saveCount: ctx.state.saveCount,
            ...report,
            hint: report.issues.length
              ? cueIssue
                ? `这一版和上一版逐字相同，没有保存出新版本。请先按 issues 真正改动对应台词：${CUE_SPLIT_HINT}；改完再调用 save_script。`
                : "这一版和上一版逐字相同，没有保存出新版本。硬性问题仍在 issues 第一条：请直接重写它引号里那句台词（句式连问就把后一句改成不带「？」的陈述/吐槽句），确保发送的 script 正文真的变了再 save_script。"
              : pendingReview
                ? "这一版和上一版逐字相同，没有保存出新版本。硬性问题已清零，但最近一次审稿未通过：请按审稿 issues 改动对应台词后再 save_script → critique_script，不要原样重发同一版。"
                : "这一版和上一版逐字相同，没有保存出新版本。硬性问题已清零，接下来调用 critique_script 审稿；notes 里的篇幅只是建议，不是硬性闸门，若要压缩请整句删减后再保存，不要逐字微调。",
          }),
          detail: {
            zh: `与上一版完全相同（未计新版本，硬性问题 ${report.issues.length} 项）`,
            en: `identical to the previous version (not counted, ${report.issues.length} hard issue(s))`,
          },
        };
      }
      ctx.state.script = raw;
      ctx.state.critique = null;
      ctx.state.saveCount += 1;
      const report = evaluate(raw);
      const signature = report.issues.join("\n");
      ctx.state.stuckStreak = ctx.state.lastIssues === signature && signature !== "" ? ctx.state.stuckStreak + 1 : 0;
      ctx.state.lastIssues = signature;
      // 干净稿计数是累计的：带硬问题的保存不清零，直到下一次审稿结果回来才清零
      if (report.issues.length === 0) ctx.state.cleanSaves += 1;
      const cueIssue = report.issues.some((issue) => issue.includes("字幕"));
      const lengthNote = report.notes.some((note) => note.includes("篇幅"));
      return {
        result: JSON.stringify({
          saved: true,
          saveCount: ctx.state.saveCount,
          ...report,
          hint: report.issues.length
            ? cueIssue
              ? `按 issues 逐条修改后再次调用 save_script；${CUE_SPLIT_HINT}`
              : "按 issues 逐条修改后再次调用 save_script"
            : lengthNote
              ? "硬性问题已清零，可调用 critique_script 审稿。notes 里的篇幅只是建议、不是硬性闸门；若想压缩，整句删减后保存一版再审稿，不要逐字微调。"
              : "硬性问题已清零，可调用 critique_script 审稿",
        }),
        detail: {
          zh: `保存第 ${ctx.state.saveCount} 版：${report.stats.chars} 字，硬性问题 ${report.issues.length} 项`,
          en: `saved version ${ctx.state.saveCount}: ${report.stats.chars} chars, ${report.issues.length} hard issue(s)`,
        },
      };
    }

    case "critique_script": {
      if (!ctx.state.script) {
        return {
          result: JSON.stringify({ error: "还没有保存过剧本，先调用 save_script" }),
          detail: { zh: "审稿跳过：还没有保存过剧本", en: "review skipped: no saved script yet" },
        };
      }
      // 同一版重复审稿直接复用上次结果：save 改稿会清空 critique，所以非空即当前稿已审过
      if (ctx.state.critique !== null) {
        const cached = describeCritique(ctx.state.critique);
        return {
          result: JSON.stringify({
            ...cached,
            cached: true,
            hint: cached.passed
              ? "这一版已经审过且通过，结果同上。直接调用 submit_script 提交，不要再改稿或重审；改稿会作废这次审稿结果。"
              : "这一版已经审过，结果同上；改了稿再 save_script 后重审。",
          }),
          detail: { zh: "复用上次审稿结果", en: "reused the previous review result" },
        };
      }
      const input = buildCriticInput(
        ctx.style,
        ctx.rules.speakers,
        ctx.article,
        ctx.state.script,
        ctx.state.previousCritique,
      );
      let answer: LlmReply;
      try {
        answer = await ctx.reply(
          [
            { role: "system", content: ctx.criticPrompt },
            { role: "user", content: input },
          ],
          { temperature: 0.2, json: true, signal: ctx.signal },
        );
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return {
          result: JSON.stringify({ error: `审稿调用失败：${errorText(error)}（可稍后重试 critique_script）` }),
          detail: { zh: "审稿调用失败", en: "review call failed" },
        };
      }
      const critique = parseCritique(answer.content);
      if (!critique) {
        return {
          result: JSON.stringify({ error: `审稿输出无法解析：${preview(answer.content, 160)}` }),
          detail: { zh: "审稿输出无法解析", en: "review output couldn't be parsed" },
        };
      }
      ctx.state.critique = critique;
      ctx.state.previousCritique = critique;
      // 拿到审稿结果算一次实质进展，清掉之前的保存停滞计数与干净稿计数
      ctx.state.stuckStreak = 0;
      ctx.state.cleanSaves = 0;
      // 审稿停滞护栏：只有分数比历史最高更高才算有进展，否则累计停滞次数，到上限就让主循环停下
      const overall = critique.overall;
      ctx.state.lastReview = overall;
      let stalledNow = false;
      if (critiquePassed(critique)) {
        ctx.state.bestReview = Math.max(ctx.state.bestReview, overall);
        ctx.state.reviewStall = 0;
      } else if (overall > ctx.state.bestReview + 1e-9) {
        ctx.state.bestReview = overall;
        ctx.state.reviewStall = 0;
      } else {
        ctx.state.reviewStall += 1;
        stalledNow = ctx.state.reviewStall >= REVIEW_STALL_LIMIT;
      }
      if (stalledNow) ctx.state.reviewStalled = true;
      const verdict = describeCritique(critique);
      const reasons = critiqueFailureReasons(critique);
      const why = verdict.passed ? "" : `：${reasons.join("、") || "未达到审稿门槛"}`;
      const factualFailure = reasons.includes("事实/口径问题") || reasons.includes("事实分偏低");
      return {
        result: JSON.stringify({
          ...verdict,
          ...(ctx.state.reviewStall > 0 ? { reviewStall: ctx.state.reviewStall } : {}),
          ...(ctx.state.reviewStalled
            ? {
                stalled: true,
                hint: `审稿已连续 ${ctx.state.reviewStall} 轮没有比历史最高分更高，停止继续循环。`,
              }
            : {}),
          ...(verdict.passed
            ? {
                hint: "审稿已通过。立即调用 submit_script 提交，不要再调用 save_script 或 critique_script：任何改动都会作废这次审稿结果，而且接下来系统只接受 submit_script。",
              }
            : {
                ...(factualFailure
                  ? critique.issues.length
                    ? {
                        hint: "审稿未通过（事实/口径或事实分未达标）：只改 issues 指出的那几句，数字、日期、限定、归属、引语照原文改回；不要新编原文没有的事件经过。拿不准原文原句的先用 search_article 核对再改，改完重新 save_script → critique_script。",
                      }
                    : {
                        hint: "审稿未通过（事实/口径或事实分未达标）：逐条核对稿件的事实性表述，数字、日期、限定、归属、引语照原文改回；拿不准原文原句的先用 search_article 核对再改，改完重新 save_script → critique_script。",
                      }
                  : {
                      hint: `审稿未通过（${reasons.join("、") || "未达到审稿门槛"}）：按 issues 逐条修改后重新 save_script → critique_script；修改时不要为了文风把事实句子改错。`,
                    }),
                ...(ctx.state.reviewStall === 2
                  ? { stallNote: "已经连续 2 轮审稿分数没有比历史最高更高；下一轮再没有提升将停止继续循环。" }
                  : {}),
              }),
        }),
        detail: {
          zh: `审稿 ${verdict.overall} 分（${verdict.passed ? "通过" : `未通过${why}`}）`,
          en: `review ${verdict.overall} (${verdict.passed ? "passed" : "not passed"})`,
        },
      };
    }

    case "submit_script": {
      if (!ctx.state.script) {
        return {
          result: JSON.stringify({ accepted: false, error: "还没有可提交的剧本，先调用 save_script" }),
          detail: { zh: "提交失败：还没有可提交的剧本", en: "submit failed: no script to submit" },
        };
      }
      const report = evaluate(ctx.state.script);
      if (report.issues.length > 0) {
        return {
          result: JSON.stringify({
            accepted: false,
            stage: "rules",
            issues: report.issues,
            stats: report.stats,
            hint: "还有硬性问题，改完重新调用 save_script",
          }),
          detail: { zh: "提交未通过：还有硬性问题", en: "submit rejected: hard issues remain" },
        };
      }
      if (!ctx.state.critique) {
        return {
          result: JSON.stringify({
            accepted: false,
            stage: "critique",
            stats: report.stats,
            hint: "硬性校验已通过，但还没有审稿结果，先调用 critique_script",
          }),
          detail: { zh: "提交未通过：还没审稿", en: "submit rejected: not reviewed yet" },
        };
      }
      const verdict = describeCritique(ctx.state.critique);
      if (!verdict.passed) {
        return {
          result: JSON.stringify({
            accepted: false,
            stage: "critique",
            critique: verdict,
            stats: report.stats,
            hint: "审稿未通过，按 issues 修改后重新调用 save_script → critique_script",
          }),
          detail: { zh: "提交未通过：审稿未通过", en: "submit rejected: review didn't pass" },
        };
      }
      ctx.state.submitted = true;
      return {
        result: JSON.stringify({
          accepted: true,
          title: ctx.state.script.title,
          stats: report.stats,
          critique: verdict,
        }),
        detail: { zh: "提交通过", en: "submitted" },
      };
    }

    default:
      return {
        result: JSON.stringify({
          error: `未知工具「${name}」，可用：outline / read_paragraphs / search_article / save_script / critique_script / submit_script`,
        }),
        detail: { zh: `未知工具 ${name}`, en: `unknown tool ${name}` },
      };
  }
}

/* ------------------------------ ReAct 上下文预算 ------------------------------ */

/** 上下文预算默认 160 KB；SHORTDECK_SCRIPT_CONTEXT_KB 可调为 32~4096 KB，非法值回退默认 */
const SCRIPT_CONTEXT_DEFAULT_KB = 160;
const SCRIPT_CONTEXT_MIN_KB = 32;
const SCRIPT_CONTEXT_MAX_KB = 4096;
const SCRIPT_CONTEXT_DEFAULT_BYTES = SCRIPT_CONTEXT_DEFAULT_KB * 1024;
/** 裁剪后插在保留消息前的省略提示前缀；再次裁剪时按前缀替换旧提示，不叠加 */
const CONTEXT_TRIM_MARK = "[context-trimmed]";

/** 解析 SHORTDECK_SCRIPT_CONTEXT_KB（KB）：32~4096 内生效，空值/非数字/越界回退默认 160 KB，返回字节数 */
export function scriptContextBudgetBytes(raw?: string | number | null): number {
  const kb = Number(raw);
  return Number.isFinite(kb) && kb >= SCRIPT_CONTEXT_MIN_KB && kb <= SCRIPT_CONTEXT_MAX_KB
    ? Math.floor(kb * 1024)
    : SCRIPT_CONTEXT_DEFAULT_BYTES;
}

/** 上下文体积估算：JSON.stringify(messages) 的 UTF-8 字节数 */
function contextBytes(messages: LlmMessage[]): number {
  return Buffer.byteLength(JSON.stringify(messages), "utf-8");
}

function trimNote(turns: number): LlmMessage {
  return {
    role: "system",
    content:
      `${CONTEXT_TRIM_MARK} ${turns} earlier turn(s) were omitted to keep this conversation within its context budget. ` +
      "The task and the most recent turns are intact; use the tools again if you need details from the omitted history.",
  };
}

function isTrimNote(message: LlmMessage): boolean {
  return message.role === "system" && message.content.startsWith(CONTEXT_TRIM_MARK);
}

/** 从旧的省略提示里读出此前已累计省略的轮数，重新裁剪时接着累加 */
function omittedTurns(body: LlmMessage[]): number {
  let total = 0;
  for (const message of body) {
    if (message.role !== "system" || !isTrimNote(message)) continue;
    const count = Number(/^\[context-trimmed\] (\d+)/.exec(message.content)?.[1] ?? 0);
    if (Number.isFinite(count)) total += count;
  }
  return total;
}

/**
 * 把 system + 初始 user 之外的对话切成「完整轮次」：
 * tool 结果永远跟着发起它的 assistant；user 提醒与后面的 assistant 回复同组。
 */
function splitReactTurns(body: LlmMessage[]): LlmMessage[][] {
  const turns: LlmMessage[][] = [];
  let current: LlmMessage[] = [];
  const flush = () => {
    if (current.length > 0) turns.push(current);
    current = [];
  };
  for (const message of body) {
    const opensTurn =
      message.role === "system" ||
      (message.role === "user" && current.length > 0 && current.some((m) => m.role !== "user")) ||
      (message.role === "assistant" && current.length > 0 && !current.every((m) => m.role === "user"));
    if (opensTurn) flush();
    current.push(message);
  }
  flush();
  return turns;
}

/** 这一组的 tool_calls 与 tool 结果是否在组内完全配对；只有配对闭合的轮次才允许整组丢弃 */
function selfContainedTurn(turn: LlmMessage[]): boolean {
  const pending = new Set<string>();
  for (const message of turn) {
    if (message.role === "assistant") {
      if (pending.size > 0) return false;
      for (const call of message.tool_calls ?? []) pending.add(call.id);
    } else if (message.role === "tool") {
      if (!pending.has(message.tool_call_id)) return false;
      pending.delete(message.tool_call_id);
    } else if (pending.size > 0) {
      return false;
    }
  }
  return pending.size === 0;
}

export interface ReactContextFit {
  /** 实际交给模型的消息：触发裁剪时在开头 system + 初始 user 之后插入省略提示，并整轮丢弃较旧的对话 */
  messages: LlmMessage[];
  /** 本次裁掉的完整轮数（未触发为 0） */
  trimmedTurns: number;
  /** 输入消息的 JSON UTF-8 字节数（裁剪前） */
  bytes: number;
}

/**
 * 按 UTF-8 字节预算裁剪 ReAct 对话（纯函数，不改入参）：
 * - 开头 system 提示与初始 user 任务说明永远保留；
 * - 超预算时从最旧的完整轮次开始整组丢弃，绝不拆开 assistant tool_calls 与它的 tool 结果；
 * - 最近一轮（最后一个含 assistant 的轮次）与其后当前待处理的提醒永远保留，哪怕单独就超出预算；
 * - 触发裁剪时在保留消息前插入一条 system 省略提示（再次裁剪只保留一条并累加省略轮数）。
 */
export function fitReactContext(
  messages: LlmMessage[],
  budgetBytes: number = SCRIPT_CONTEXT_DEFAULT_BYTES,
): ReactContextFit {
  const bytes = contextBytes(messages);
  const budget =
    Number.isFinite(budgetBytes) && budgetBytes > 0 ? Math.floor(budgetBytes) : SCRIPT_CONTEXT_DEFAULT_BYTES;
  if (bytes <= budget) return { messages, trimmedTurns: 0, bytes };
  const head = messages.slice(0, 2);
  const body = messages.slice(2).filter((message) => !isTrimNote(message));
  const turns = splitReactTurns(body);
  // 最近一轮（最后一个包含 assistant 的轮次）与其后的当前待处理消息永远保留
  let protectedFrom = -1;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i]!.some((message) => message.role === "assistant")) {
      protectedFrom = i;
      break;
    }
  }
  if (protectedFrom <= 0) return { messages, trimmedTurns: 0, bytes };
  // 只能从最旧的轮次开始丢，遇到不闭合/不可丢的轮次就停
  let maxDroppable = 0;
  while (maxDroppable < protectedFrom && selfContainedTurn(turns[maxDroppable]!)) maxDroppable += 1;
  if (maxDroppable === 0) return { messages, trimmedTurns: 0, bytes };
  const omitted = omittedTurns(messages.slice(2));
  let kept = messages;
  let trimmedTurns = 0;
  for (let drop = 1; drop <= maxDroppable; drop += 1) {
    const candidate: LlmMessage[] = [...head, trimNote(omitted + drop), ...turns.slice(drop).flat()];
    kept = candidate;
    trimmedTurns = drop;
    if (contextBytes(candidate) <= budget) break;
  }
  return { messages: kept, trimmedTurns, bytes };
}

export interface ScriptRunOptions {
  /** 单测注入替身；缺省走真实 LLM */
  reply?: (messages: LlmMessage[], opts: ReplyOptions) => Promise<LlmReply>;
  /** 覆盖 SHORTDECK_SCRIPT_MAX_STEPS */
  maxSteps?: number;
  /** 审稿通过后的收尾步数 */
  graceSteps?: number;
  /** 覆盖 SHORTDECK_SCRIPT_CONTEXT_KB（单位：字节；非法或非正数回退默认 160 KB） */
  budgetBytes?: number;
}

interface TraceStep {
  step: number;
  ms: number;
  finishReason: string;
  content: string;
  calls: { name: string; args: string; result: string }[];
}

/** 循环未拿到全过稿时交给人工确认的兜底稿信息 */
export interface ScriptFallbackInfo {
  /** 循环停止原因 */
  reason: "review_stalled" | "step_limit" | "idle";
  /** 是否审过稿；true 时 overall 为审稿百分制分 */
  reviewed: boolean;
  overall: number | null;
  /** 该兜底稿最新一次审稿的剩余意见 */
  issues: string[];
}

/** ReAct 主循环：模型自行读原文、保存、审稿、提交；正常提交返回成稿，循环未通过但有干净稿时返回最佳兜底稿交人工确认 */
async function runReactScript(
  ctx: TaskContext,
  content: string,
  rules: ScriptRules,
  options: ScriptRunOptions,
): Promise<{ script: RawTranscript; fallback: ScriptFallbackInfo | null }> {
  const paragraphs = content
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
  const headings = paragraphs
    .map((text, index) => ({ n: index + 1, text }))
    .filter(({ text }) => text.length <= 28 && !/[。！？；]/.test(text));

  const limits = subtitleCueLimits(ctx.options.width || 1080, ctx.options.subtitleFontSize);
  const prompts = loadScriptPrompts(ctx.options.promptSource, ctx.options.speakers);
  const criticPrompt = loadCriticPrompts().critic;
  const maxSteps = options.maxSteps ?? MAX_REACT_STEPS;
  const graceSteps = options.graceSteps ?? GRACE_STEPS;
  const reply = options.reply ?? chatReply;
  const rawBudget = options.budgetBytes ?? scriptContextBudgetBytes(process.env.SHORTDECK_SCRIPT_CONTEXT_KB);
  /** ReAct 对话的 UTF-8 字节预算：超出后从最旧的完整轮次开始整轮丢弃 */
  const contextBudget =
    Number.isFinite(rawBudget) && rawBudget > 0 ? Math.floor(rawBudget) : SCRIPT_CONTEXT_DEFAULT_BYTES;

  const styleLabel: Record<PromptSource, string> = {
    podcast: "播客（两人对谈）",
    talkshow: "脱口秀（单人）",
    crosstalk: "相声（两人）",
  };
  const speakers = {
    main: ctx.options.speakers.main,
    guest: ctx.options.speakers.guest,
  };
  const [min, max] = LENGTH_RANGE[ctx.options.promptSource];
  const systemPrompt = `${prompts.writer}\n\n${buildGuide(ctx.options.promptSource, speakers, maxSteps, graceSteps, limits)}`;
  const cast =
    ctx.options.promptSource === "talkshow"
      ? `${speakers.main} 单人第一人称讲述`
      : ctx.options.promptSource === "crosstalk"
        ? `${speakers.main} 逗哏、${speakers.guest} 捧哏`
        : `${speakers.main} 主讲、${speakers.guest} 追问`;
  const userPrompt = [
    `请把这篇网页原文改写成一条短视频口播稿，风格：${styleLabel[ctx.options.promptSource]}；${cast}，约两分半、${min}~${max} 字。`,
    `原文信息：约 ${content.length} 字、${paragraphs.length} 段；原文没有贴在对话里，请用工具阅读。`,
    "先看结构、读准事实，再动笔；写好后用 save_script 保存并查看校验结果，审稿通过后用 submit_script 提交。",
  ].join("\n");

  const messages: LlmMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];

  const state = {
    script: null as RawTranscript | null,
    critique: null as Critique | null,
    previousCritique: null as Critique | null,
    submitted: false,
    saveCount: 0,
    stuckStreak: 0,
    lastIssues: null as string | null,
    cleanSaves: 0,
    bestReview: 0,
    lastReview: 0,
    reviewStall: 0,
    reviewStalled: false,
  };
  const toolCtx = {
    article: content,
    paragraphs,
    headings,
    rules,
    limits,
    style: ctx.options.promptSource,
    criticPrompt,
    reply,
    signal: ctx.signal,
    state,
  };
  const steps: TraceStep[] = [];
  /** 上下文预算统计，写进 _script-trace.json 的 context 字段 */
  const contextStats = { trimmedTurns: 0, peakBytes: 0, lastTrimmedTurns: 0 };

  const readyToSubmit = (): boolean => {
    if (!state.script || !state.critique || state.submitted) return false;
    if (!critiquePassed(state.critique)) return false;
    return scriptIssues(state.script, rules).length === 0 && scriptCueIssues(state.script, limits).length === 0;
  };
  /** 当前已保存的剧本是否硬性校验零问题（用于判断是不是该去审稿了） */
  const cleanDraft = (): boolean =>
    state.script !== null &&
    scriptIssues(state.script, rules).length === 0 &&
    scriptCueIssues(state.script, limits).length === 0;

  /*
   * 兜底候选池：只收硬性校验零问题的稿子。key 是稿子全文 JSON，value 里的 critique 只可能来自这同一份稿子。
   * 循环没拿到全过稿时（审稿停滞、步数用尽、模型早停），把最好的干净稿交给「剧本确认」页由人把关。
   */
  interface CleanCandidate {
    script: RawTranscript;
    critique: Critique | null;
    seq: number;
  }
  const cleanCandidates = new Map<string, CleanCandidate>();
  let cleanSeq = 0;
  const recordCleanCandidate = (): void => {
    if (!state.script || !cleanDraft()) return;
    const key = JSON.stringify(state.script);
    const prev = cleanCandidates.get(key);
    cleanCandidates.set(key, {
      script: state.script,
      critique: state.critique ?? prev?.critique ?? null,
      seq: (cleanSeq += 1),
    });
  };
  /** 排序键（越大越好）：已审过 > 审稿通过 > overall > 无 mustFix > 无事实标记 > fidelity > 最近保存 */
  const candidateRank = (item: CleanCandidate): number[] => {
    const cr = item.critique;
    if (!cr) return [0, 0, 0, 0, 0, 0, item.seq];
    return [
      1,
      critiquePassed(cr) ? 1 : 0,
      cr.overall,
      cr.mustFix ? 0 : 1,
      hasFactualIssue(cr) ? 0 : 1,
      cr.fidelity ?? 1,
      item.seq,
    ];
  };
  const pickFallbackCandidate = (): CleanCandidate | null => {
    let best: CleanCandidate | null = null;
    for (const item of cleanCandidates.values()) {
      if (!best) {
        best = item;
        continue;
      }
      const a = candidateRank(item);
      const b = candidateRank(best);
      let better = false;
      for (let i = 0; i < a.length; i++) {
        if (a[i] === b[i]) continue;
        better = a[i]! > b[i]!;
        break;
      }
      if (better) best = item;
    }
    return best;
  };
  let fallback: { script: RawTranscript; info: ScriptFallbackInfo } | null = null;
  let thrown = false;
  type ReactState = typeof state;
  /** 实时判定这条工具调用该处在哪种约束下：同一步里前面的调用可能已经改稿、审稿或提交 */
  const guardFor = (step: number, current: ReactState): ReactGuard => {
    if (current.submitted) return "submitted";
    if (current.reviewStalled) return "frozen";
    // 审稿通过且硬性校验零问题：只剩提交，模型不能改稿把审稿结果作废
    const ready =
      current.script !== null &&
      current.critique !== null &&
      critiquePassed(current.critique) &&
      scriptIssues(current.script, rules).length === 0 &&
      scriptCueIssues(current.script, limits).length === 0;
    if (ready) return "finishing";
    // 一直没保存过第一版，又已经读了很多步：只接受 save_script，逼模型动笔
    if (!current.script && step > cap) return "mustWrite";
    /*
     * 还没审稿、硬性问题已清零：连续原样保存（stuckStreak），或者累计保存了 3 版干净稿仍没去审稿
     * （cleanSaves；中间存过带硬问题的稿不清零，拿到审稿结果才清零），都只接受 critique_script，
     * 避免模型把步数全耗在保存和逐字微调上。
     */
    const clean =
      current.script !== null &&
      scriptIssues(current.script, rules).length === 0 &&
      scriptCueIssues(current.script, limits).length === 0;
    if (
      current.critique === null &&
      clean &&
      (current.stuckStreak >= 2 || current.cleanSaves >= CLEAN_SAVES_BEFORE_REVIEW)
    ) {
      return "mustReview";
    }
    return "normal";
  };
  const toolsFor = (guard: ReactGuard): LlmTool[] => {
    switch (guard) {
      case "finishing":
      case "submitted":
        return SCRIPT_TOOLS.filter((tool) => tool.function.name === "submit_script");
      case "mustWrite":
        return SCRIPT_TOOLS.filter((tool) => tool.function.name === "save_script");
      case "mustReview":
        return SCRIPT_TOOLS.filter((tool) => tool.function.name === "critique_script");
      default:
        return SCRIPT_TOOLS;
    }
  };

  const totalSteps = maxSteps + graceSteps;
  const abortError = (): Error => {
    const reason: unknown = ctx.signal.reason;
    return reason instanceof Error && reason.name === "AbortError" ? reason : new DOMException("已取消", "AbortError");
  };
  const throwIfAborted = () => {
    if (ctx.signal.aborted) throw abortError();
  };
  ctx.log(logText("reactStart", { steps: totalSteps }));
  let nudges = 0;
  const soft = exploreSoft(maxSteps);
  const cap = exploreCap(maxSteps);
  let exploreNudged = false;
  /** 实际用掉的步数与停止原因，写进轨迹和错误信息，避免把早停都说成「步数用光」 */
  let stopReason: "submitted" | "step_limit" | "idle" | "review_stalled" | "hard_stuck" | "aborted" = "step_limit";
  let stepsUsed = 0;
  try {
    for (let step = 1; step <= totalSteps && !state.submitted; step++) {
      throwIfAborted();
      if (state.reviewStalled) {
        stopReason = "review_stalled";
        break;
      }
      const stepGuard = guardFor(step, state);
      if (step > maxSteps && stepGuard !== "finishing") break;
      const tools = toolsFor(stepGuard);
      stepsUsed = step;
      // 每步调用模型前按预算裁剪历史：保留开头 system + 初始 user 与最近一轮，优先丢最旧的完整轮次
      const fitted = fitReactContext(messages, contextBudget);
      contextStats.peakBytes = Math.max(contextStats.peakBytes, fitted.bytes);
      if (fitted.trimmedTurns > 0) {
        messages.splice(0, messages.length, ...fitted.messages);
        contextStats.trimmedTurns += fitted.trimmedTurns;
        contextStats.lastTrimmedTurns = fitted.trimmedTurns;
        ctx.log(
          logText("reactContextTrim", {
            step,
            bytes: Math.round(fitted.bytes / 1024),
            budget: Math.round(contextBudget / 1024),
            turns: fitted.trimmedTurns,
          }),
          "info",
        );
      }
      const t0 = Date.now();
      let answer: LlmReply;
      try {
        answer = await reply(messages, { temperature: 0.7, tools, signal: ctx.signal });
      } catch (error) {
        if (ctx.signal.aborted) throw abortError();
        ctx.log(logText("reactFailed", { reason: errorText(error) }), "error");
        throw error;
      }
      throwIfAborted();
      const stepLog: TraceStep = {
        step,
        ms: Date.now() - t0,
        finishReason: answer.finishReason,
        content: preview(answer.content, 400),
        calls: [],
      };
      steps.push(stepLog);
      messages.push({
        role: "assistant",
        content: answer.content,
        ...(answer.toolCalls.length > 0 ? { tool_calls: answer.toolCalls } : {}),
      });

      if (answer.toolCalls.length === 0) {
        nudges += 1;
        ctx.log(logText("reactIdle", { step }), "warn");
        /*
         * 收尾阶段（finishing）本来只剩 submit_script，模型偶尔会只回一句文字；
         * 这里仍提醒，但不在宽限步内提前放弃，交给宽限步数走完后的自动提交兜底。
         */
        if (nudges > 2 && guardFor(step, state) !== "finishing") {
          stopReason = "idle";
          break;
        }
        const guard = guardFor(step, state);
        messages.push({
          role: "user",
          content:
            guard === "finishing"
              ? "审稿已通过、硬性校验零问题。请调用 submit_script 提交当前剧本。"
              : guard === "mustWrite"
                ? "现在只接受 save_script。请立刻把你写好的剧本保存成第一版，再看校验结果修改。"
                : guard === "mustReview"
                  ? "现在只接受 critique_script。硬性问题已清零，立刻调用 critique_script 拿审稿意见；不要再保存同样或只改几个字的内容。"
                  : "请不要直接输出成稿或停止；继续用工具工作：需要修改就调用 save_script，需要审稿就调用 critique_script，通过后调用 submit_script 提交。",
        });
        continue;
      }
      nudges = 0;

      const stuckBefore = state.stuckStreak;
      const savedBefore = state.saveCount;
      for (const call of answer.toolCalls) {
        throwIfAborted();
        const name = call.function?.name ?? "";
        const rawArgs = call.function?.arguments ?? "";
        // 每条调用前按当前 state 重新判定，不沿用步骤开头或上一条调用前的快照
        const guard = guardFor(step, state);
        let outcome: { result: string; detail: Bilingual };
        if (guard === "submitted") {
          // 同一轮可能返回多个工具调用；提交成功后整个稿件立即冻结，后续调用一律拒绝
          outcome = {
            result: JSON.stringify({
              locked: true,
              error: "submit_script 已提交成功，当前剧本已锁定，本次运行随即结束；不要再调用任何工具。",
            }),
            detail: { zh: `提交已通过，拒绝后续 ${name}`, en: `submission already accepted; rejected ${name}` },
          };
        } else if (guard === "frozen") {
          outcome = {
            result: JSON.stringify({
              stalled: true,
              error: "审稿连续多轮没有进展，本次写稿即将停止，不再接受工具调用。",
            }),
            detail: { zh: `审稿停滞，拒绝 ${name}`, en: `review stalled; rejected ${name}` },
          };
        } else if (guard === "finishing" && name !== "submit_script") {
          outcome = {
            result: JSON.stringify({
              error: "当前只能调用 submit_script：审稿已通过且硬性校验零问题，剧本不能再改。请立即调用 submit_script。",
            }),
            detail: { zh: `收尾阶段拒绝 ${name}，只接受 submit_script`, en: `rejected ${name} in finishing state` },
          };
        } else if (guard === "mustWrite" && name !== "save_script") {
          outcome = {
            result: JSON.stringify({
              error: `已经用掉 ${step - 1} 步还没保存过第一版，现在只接受 save_script。请把已经写好的剧本保存出来（{title, paragraphs:[{description, dialogues:[{speaker, content}]}]}），拿到校验结果再看要不要补读原文。`,
            }),
            detail: {
              zh: `探索预算用尽，拒绝 ${name}，只接受 save_script`,
              en: `exploration budget spent; rejected ${name}`,
            },
          };
        } else if (guard === "mustReview" && name !== "critique_script") {
          outcome = {
            result: JSON.stringify({
              error: `硬性问题已清零，现在只接受 critique_script：不要再保存或微调同一版内容，立刻调用 critique_script 拿审稿意见。`,
            }),
            detail: {
              zh: `硬性问题已清零但还需审稿，拒绝 ${name}，只接受 critique_script`,
              en: `clean draft still needs review; rejected ${name}, only critique_script accepted`,
            },
          };
        } else {
          try {
            outcome = await executeTool(name, rawArgs, toolCtx);
          } catch (error) {
            // 取消不是一次可修复的工具错误，不能被转换成普通工具结果继续循环
            if (ctx.signal.aborted) throw abortError();
            outcome = {
              result: JSON.stringify({ error: `工具执行异常：${errorText(error)}` }),
              detail: { zh: "工具执行异常", en: "tool execution failed" },
            };
          }
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: outcome.result });
        stepLog.calls.push({ name, args: preview(rawArgs, 2000), result: preview(outcome.result, 1500) });
        ctx.log(logText("reactTool", { tool: name, detail: outcome.detail }));
        throwIfAborted();
      }
      recordCleanCandidate();
      // 硬性问题同一清单连改 8 次都没进展（含反复原样重发）：立即熔断，不把 40 步全烧在死循环上
      if (state.stuckStreak >= 8 && !cleanDraft()) {
        const firstIssue = state.script ? (scriptIssues(state.script, rules)[0] ?? "硬性问题未改") : "硬性问题未改";
        ctx.log(logText("reactHardStuck", { n: state.stuckStreak, issue: preview(firstIssue, 100) }), "warn");
        stopReason = "hard_stuck";
        break;
      }
      // 同一步里前一条调用已经提交或触发停滞：立刻停下，不再跑步末提醒
      if (state.submitted || state.reviewStalled) {
        if (state.reviewStalled) stopReason = "review_stalled";
        break;
      }
      // 同一步里前一条调用已经通过审稿、当前稿满足提交条件：步末提醒直接进入收尾，不再催模型改稿
      if (readyToSubmit()) continue;

      // 第一版还没保存，阅读步数已到软上限：提醒一次，别把步数全花在读原文上
      if (!state.script && step >= soft && !exploreNudged && !state.submitted) {
        exploreNudged = true;
        ctx.log(logText("reactExplore", { step, cap }), "warn");
        messages.push({
          role: "user",
          content: `已用 ${step} 步读原文和检索。请尽快动笔并用 save_script 保存第一版（最多再用 ${cap - step} 步就只能调用 save_script）；写完再按 issues 和审稿意见局部核查、修改，不要把所有段落都通读一遍才写。`,
        });
      }

      // 连续没有进展（原样保存，或 issue 清单纹丝不动）：只在这次保存又没进展时提醒一次，不每步重复
      if (state.stuckStreak > stuckBefore && state.stuckStreak >= 2 && !state.submitted) {
        ctx.log(logText("reactUnchanged", { n: state.stuckStreak }), "warn");
        const clean = cleanDraft();
        const failedReview = state.critique !== null && !critiquePassed(state.critique);
        messages.push({
          role: "user",
          content: clean
            ? failedReview
              ? `你已经连续 ${state.stuckStreak} 次保存没有进展（原样保存或改了几个字）。硬性问题已清零但审稿未通过：逐条读审稿 issues，只改它指出的台词，改完 save_script 再 critique_script。`
              : `你已经连续 ${state.stuckStreak} 次保存没有进展（原样保存或改了几个字）。硬性问题已清零，不要再原样保存或逐字微调：立即调用 critique_script 审稿。notes 里的篇幅只是建议，不是硬性闸门。`
            : state.stuckStreak >= 3
              ? `你已经连续 ${state.stuckStreak} 版没有进展：issues 清单一字未变。不要重复同样的改法：逐字读 issues 指出的那句台词，真正改动它（${CUE_SPLIT_HINT}），确认文本变了再保存。`
              : "刚才的保存没有进展（与上一版完全相同，或 issues 清单没变）。请按 issues 真正改动它指出的那句台词后再保存。",
        });
      } else if (
        state.saveCount > savedBefore &&
        state.cleanSaves >= CLEAN_SAVES_BEFORE_REVIEW &&
        state.critique === null
      ) {
        ctx.log(logText("reactCleanSave", { n: state.cleanSaves }), "warn");
        messages.push({
          role: "user",
          content: `你已经累计保存 ${state.cleanSaves} 版硬性问题清零的稿子，却还没有审稿。接下来只接受 critique_script：立即调用 critique_script 拿审稿结果，不要继续小改保存。`,
        });
      }
    }
  } catch (error) {
    // 模型调用抛错、取消或意外异常时保留已有的步骤轨迹，便于事后排查；异常/取消绝不走兜底交稿
    thrown = true;
    if (ctx.signal.aborted || (error instanceof Error && error.name === "AbortError")) stopReason = "aborted";
    throw error;
  } finally {
    recordCleanCandidate();
    /*
     * 已经有审稿通过、硬性校验零问题的成稿，只是模型在收尾时不停说话或耗完宽限步：
     * 直接自动提交，不能把已经合格的稿子判成「写稿未完成」。取消/异常时不自动提交。
     */
    if (state.submitted && stopReason !== "aborted") stopReason = "submitted";
    if (!state.submitted && stopReason !== "aborted" && readyToSubmit() && state.script) {
      state.submitted = true;
      stopReason = "submitted";
      ctx.log(logText("reactAutoSubmitted", { title: state.script.title }));
    }
    if (!state.submitted && !thrown && stopReason !== "aborted") {
      const best = pickFallbackCandidate();
      if (best && (stopReason === "review_stalled" || stopReason === "step_limit" || stopReason === "idle")) {
        const cr = best.critique;
        fallback = {
          script: best.script,
          info: {
            reason: stopReason,
            reviewed: cr !== null,
            overall: cr ? Math.round(cr.overall * 100) : null,
            issues: cr ? cr.issues : [],
          },
        };
      }
    }
    const trace = {
      steps,
      accepted: state.submitted,
      ...(fallback ? { fallback: fallback.info } : {}),
      saveCount: state.saveCount,
      stepsUsed,
      stopReason,
      context: contextStats,
    };
    try {
      fs.writeFileSync(path.join(ctx.workspace, FILES.trace), JSON.stringify(trace, null, 2), "utf-8");
    } catch {
      // 轨迹只是调试产物，写不进去不影响出稿
    }
  }

  // 审稿未全过、步数用尽或模型早停，但循环里存下过硬性校验零问题的稿子：交剧本确认页让人改，不整单丢弃
  if (!state.submitted && fallback) return { script: fallback.script, fallback: fallback.info };

  if (!state.submitted || !state.script) {
    const stepsShown = stopReason === "review_stalled" ? stepsUsed : totalSteps;
    if (stopReason === "review_stalled") {
      ctx.log(
        logText("reactReviewStalled", {
          best: Math.round(state.bestReview * 100),
          last: Math.round(state.lastReview * 100),
          steps: stepsUsed,
        }),
        "warn",
      );
      throw userError("scriptReviewStalled", 500, {
        steps: stepsUsed,
        best: Math.round(state.bestReview * 100),
        last: Math.round(state.lastReview * 100),
      });
    }
    if (stopReason === "hard_stuck") {
      const firstIssue = state.script ? (scriptIssues(state.script, rules)[0] ?? "硬性问题未改") : "硬性问题未改";
      throw userError("scriptHardStuck", 500, {
        n: state.stuckStreak,
        steps: stepsUsed,
        issue: preview(firstIssue, 100),
      });
    }
    if (stopReason === "idle") {
      ctx.log(logText("reactIdleStop", { steps: stepsUsed }), "warn");
      throw userError("scriptIdle", 500, { steps: stepsUsed });
    }
    ctx.log(logText("reactStepLimit", { steps: stepsShown }), "warn");
    throw userError("scriptUnfinished", 500, { steps: stepsShown });
  }
  ctx.log(logText("reactSubmitted", { title: state.script.title }));
  return { script: state.script, fallback: null };
}

/** 抓取 → ReAct 写稿（含自检与审稿）→ 分句，每步落盘并可复用 */
export async function runScriptStages(ctx: TaskContext, options: ScriptRunOptions = {}): Promise<Transcript> {
  const scriptFile = path.join(ctx.workspace, FILES.script);

  if (fs.existsSync(scriptFile)) {
    ctx.log(logText("reuseTranscript"));
    const raw = normalizeRaw(readJson<unknown>(scriptFile));
    const transcript = toTranscript(raw);
    for (const id of SCRIPT_STAGES) ctx.markStage(id, "skipped", stageText("cached"));
    ctx.markStage("split", "done", `${transcript.paragraphs.length} 段 / ${sentenceCount(transcript)} 句`, {
      sections: transcript.paragraphs.length,
      sentences: sentenceCount(transcript),
    });
    return transcript;
  }

  ctx.markStage("fetch", "running");
  const htmlFile = path.join(ctx.workspace, FILES.html);
  let content: string;
  if (fs.existsSync(htmlFile)) {
    content = fs.readFileSync(htmlFile, "utf-8");
    ctx.log(logText("reuseHtml"));
  } else {
    content = await fetchContent(ctx.input, ctx.signal, ctx.log);
    fs.writeFileSync(htmlFile, content, "utf-8");
  }
  ctx.markStage("fetch", "done", undefined, { chars: content.length });
  // 规则带上原文，数字锚点守卫才能对照原文核对
  const rules = scriptRules(ctx.options.promptSource, ctx.options.speakers, content);

  ctx.markStage("write", "running");
  const { script, fallback } = await runReactScript(ctx, content, rules, options);
  fs.writeFileSync(scriptFile, JSON.stringify(script, null, 2), "utf-8");
  const metrics = scriptMetrics(script);
  ctx.markStage("write", "done", fallback ? logText("reactFallbackStage") : undefined, { chars: metrics.chars });
  if (fallback) {
    ctx.log(
      fallback.reviewed
        ? logText("reactFallbackReviewed", { score: fallback.overall ?? 0 })
        : logText("reactFallbackUnreviewed"),
      "warn",
    );
    fallback.issues.slice(0, 4).forEach((issue, index) => {
      ctx.log(logText("reactFallbackIssue", { n: index + 1, issue: preview(issue, 140) }), "warn");
    });
  }

  ctx.markStage("split", "running");
  const transcript = toTranscript(script);
  ctx.markStage("split", "done", `${transcript.paragraphs.length} 段 / ${sentenceCount(transcript)} 句`, {
    sections: transcript.paragraphs.length,
    sentences: sentenceCount(transcript),
  });
  ctx.log(logText("scriptReadyLog", { title: transcript.title }));

  return transcript;
}

/** 确认后的剧本重新分句并落盘 */
export function persistConfirmed(workspace: string, raw: RawTranscript): Transcript {
  const normalized = normalizeRaw(raw);
  fs.writeFileSync(path.join(workspace, FILES.script), JSON.stringify(normalized, null, 2), "utf-8");
  return toTranscript(normalized);
}
