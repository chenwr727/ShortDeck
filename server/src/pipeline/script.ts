import fs from "node:fs";
import path from "node:path";
import { chat, extractJsonObject } from "../services/llm.js";
import { fetchContent } from "../services/fetcher.js";
import { loadCriticPrompts, loadPrompts } from "../services/prompts.js";
import { splitContent } from "./split.js";
import type { PromptSource, RawTranscript, TaskContext, Transcript } from "../types.js";
import { stageText, userError } from "../errors.js";
import { logText } from "../logs.js";

const FILES = {
  html: "_html.txt",
  plan: "_plan.json",
  draft: "_transcript.txt",
  script: "_transcript.json",
} as const;

const SCRIPT_STAGES = ["fetch", "write", "rewrite", "split"] as const;
/** 动作、情绪注释常用这些括号开头 */
const BRACKETS = ["（", "(", "【", "["];

/** 审稿低于阈值时按意见返修一次；SHORTDECK_SCRIPT_REVIEW=0 关闭 */
const REVIEW_ENABLED = process.env.SHORTDECK_SCRIPT_REVIEW !== "0";
const REVIEW_THRESHOLD = (() => {
  const value = Number(process.env.SHORTDECK_SCRIPT_REVIEW_THRESHOLD);
  return Number.isFinite(value) && value > 0 && value <= 1 ? value : 0.82;
})();

export interface ScriptRules {
  source: PromptSource;
  speakers: string[];
  maxTitle: number;
}

/** 提示词给的是硬区间，这里各留一点余量，只拦明显跑偏的稿子 */
const RULES: Record<PromptSource, Omit<ScriptRules, "speakers" | "source">> = {
  podcast: { maxTitle: 20 },
  crosstalk: { maxTitle: 20 },
  talkshow: { maxTitle: 20 },
};

export function scriptRules(source: PromptSource, speakers: { main: string; guest: string }): ScriptRules {
  return {
    ...RULES[source],
    source,
    speakers: source === "talkshow" ? [speakers.main] : [speakers.main, speakers.guest],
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
      if (BRACKETS.some((mark) => content.includes(mark))) issues.push(`${where}含括号注释`);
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

  /* 相声的捧哏连着两条只问不演，就从搭档退化成采访了；不分段，跨段也算 */
  if (rules.source === "crosstalk") {
    const guest = rules.speakers[1];
    let run = 0;
    let where = "";
    outer: for (const [pi, paragraph] of raw.paragraphs.entries()) {
      for (const [di, dialogue] of paragraph.dialogues.entries()) {
        if (dialogue.speaker !== guest) continue;
        const content = dialogue.content.trim();
        const pure = /[？?]\s*$/.test(content) && countChars(content) <= 12;
        run = pure ? run + 1 : 0;
        if (run >= 2) {
          where = `第 ${pi + 1} 段第 ${di + 1} 轮`;
          break outer;
        }
      }
    }
    if (run >= 2) {
      issues.push(`捧哏连续两条以上纯追问（${where}），应改成装傻、抬杠或补生活经验`);
    }
  }

  /* 脱口秀讲成第三人称旁白，就退化成科普了 */
  if (
    rules.source === "talkshow" &&
    !raw.paragraphs.some((paragraph) => paragraph.dialogues.some((dialogue) => dialogue.content.includes("我")))
  ) {
    issues.push("脱口秀通篇没有第一人称「我」，容易讲成旁白");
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

function parseScript(answer: string): RawTranscript {
  const json = extractJsonObject(answer);
  if (!json) throw userError("rewriteNoJson", 500);

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw userError("rewriteBadJson", 500, { detail: json.slice(0, 300) });
  }
  return normalizeRaw(parsed);
}

async function requestScript(
  ctx: TaskContext,
  system: string,
  user: string,
  temperature: number,
): Promise<RawTranscript> {
  const answer = await chat(system, user, { json: true, signal: ctx.signal, temperature });
  return parseScript(answer);
}

/** 带上问题清单修一次，调用失败返回 null */
async function fixScript(
  ctx: TaskContext,
  prompt: string,
  script: RawTranscript,
  issues: string[],
  draft: string,
  temperature: number,
): Promise<RawTranscript | null> {
  try {
    // 交给模型的问题清单不必太长，前 8 条足够定位；比较好坏时用的是全量
    return await requestScript(ctx, prompt, JSON.stringify({ draft, script, issues: issues.slice(0, 8) }), temperature);
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    ctx.log(logText("fixCallFailed", { reason: errorText(error) }), "warn");
    return null;
  }
}

/** 未达约束时最多修几次，每次都在上一版基础上继续收敛 */
const REPAIR_ROUNDS = 3;

/** 问题越少越好：返修后条数变少就采纳 */
function isBetter(candidate: string[], current: string[]): boolean {
  return candidate.length < current.length;
}

/** 稿子体量：台词总显示宽度与段落数 */
function scriptSize(raw: RawTranscript): { width: number; paragraphs: number } {
  const width = raw.paragraphs.reduce(
    (sum, p) => sum + p.dialogues.reduce((s, d) => s + countChars(d.content), 0),
    0,
  );
  return { width, paragraphs: raw.paragraphs.length };
}

/** 返修稿明显缩水说明内容被讲丢了，问题再少也不能换 */
function isShrunk(candidate: RawTranscript, baseline: RawTranscript): boolean {
  const before = scriptSize(baseline);
  const after = scriptSize(candidate);
  return after.paragraphs < before.paragraphs || after.width < before.width * 0.8;
}

/**
 * 审稿返修的缩水线要宽松得多：删掉一段编造的内容，篇幅本来就会变短，
 * 不能因为「比原稿短」就把修正挡掉；只要没缩成半截稿就接受。
 */
function isGutted(candidate: RawTranscript, baseline: RawTranscript): boolean {
  const before = scriptSize(baseline);
  const after = scriptSize(candidate);
  return after.width < before.width * 0.5 || after.paragraphs < Math.max(1, Math.ceil(before.paragraphs * 0.5));
}

/** 未达约束时反复修，保留节奏不恶化的那版 */
async function enforceRules(
  ctx: TaskContext,
  prompt: string,
  script: RawTranscript,
  rules: ScriptRules,
  draft: string,
): Promise<RawTranscript> {
  const issues = scriptIssues(script, rules);
  if (issues.length === 0) return script;

  ctx.log(
    logText("rulesMissed", {
      issue: issues[0] ?? "",
      more: issues.length > 1 ? { zh: `（共 ${issues.length} 项）`, en: ` (${issues.length} issues)` } : "",
    }),
    "warn",
  );
  ctx.markStage("rewrite", "running", stageText("fixing"));

  let best = script;
  let bestIssues = issues;

  for (let round = 0; round < REPAIR_ROUNDS; round += 1) {
    if (ctx.signal.aborted) return best;

    const fixed = await fixScript(ctx, prompt, best, bestIssues, draft, 0.5);
    if (!fixed) break;

    if (isShrunk(fixed, script)) {
      ctx.log(logText("repairShrunk"), "warn");
      break;
    }

    const left = scriptIssues(fixed, rules);
    if (left.length === 0) {
      ctx.log(logText("rulesFixed"), "info");
      return fixed;
    }

    if (!isBetter(left, bestIssues)) {
      ctx.log(logText("repairWorse"), "warn");
      break;
    }

    best = fixed;
    bestIssues = left;
  }

  if (bestIssues.length === issues.length) {
    ctx.log(logText("repairNotConverged"), "warn");
  } else {
    ctx.log(logText("stillOff", { n: bestIssues.length }), "warn");
  }

  return best;
}

export interface Critique {
  overall: number;
  issues: string[];
  /** 审稿认为必须返修的问题：不因总分达标而放过 */
  mustFix: boolean;
}

export function parseCritique(answer: string): Critique | null {
  const json = extractJsonObject(answer);
  if (!json) return null;

  try {
    const data = JSON.parse(json) as { overall?: unknown; scores?: unknown; issues?: unknown; mustFix?: unknown };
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

    return { overall: Math.min(1, Math.max(0, overall)), issues, mustFix };
  } catch {
    return null;
  }
}

/** 审稿失败不阻塞出稿 */
async function critiqueScript(
  ctx: TaskContext,
  prompt: string,
  script: RawTranscript,
  draft: string,
): Promise<Critique | null> {
  try {
    const input = JSON.stringify({
      style: ctx.options.promptSource,
      // 单口只有主讲一个人，传上嘉宾会让审稿误判成角色缺失
      speakers: scriptRules(ctx.options.promptSource, ctx.options.speakers).speakers,
      draft,
      script,
    });
    const answer = await chat(prompt, input, { json: true, signal: ctx.signal, temperature: 0.2 });
    const critique = parseCritique(answer);
    if (!critique) ctx.log(logText("critiqueUnparsable"), "warn");
    return critique;
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    ctx.log(logText("critiqueFailed", { reason: errorText(error) }), "warn");
    return null;
  }
}

export interface ScriptPlan {
  /** 这条视频只回答的问题 */
  question: string;
  /** 只讲透的一个断面 */
  section: string;
  /** 必须保留的具体细节、数字或原话 */
  mustKeep: string[];
  /** 明确不讲的背景 */
  drop: string;
}

/**
 * 解析策划结果；问题是播客的主线，相声用 absurdity 表示荒诞点。
 * 相声的包袱链由 bitChain + bottom 拼成 section。
 */
export function parsePlan(answer: string): ScriptPlan | null {
  const json = extractJsonObject(answer);
  if (!json) return null;
  try {
    const data = JSON.parse(json) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const question = text(data.question) || text(data.absurdity) || text(data.attitude);
    const chain = Array.isArray(data.bitChain)
      ? data.bitChain.filter((v): v is string => typeof v === "string" && v.trim().length > 0).join(" → ")
      : Array.isArray(data.bits)
        ? data.bits.filter((v): v is string => typeof v === "string" && v.trim().length > 0).join(" → ")
        : text(data.bitChain);
    const story = text(data.story);
    const bottom = text(data.bottom);
    const section =
      text(data.section) || [story, chain, bottom ? `底：${bottom}` : ""].filter(Boolean).join("；");
    if (!question || !section) return null;
    const mustKeep = Array.isArray(data.mustKeep)
      ? data.mustKeep.filter((v): v is string => typeof v === "string" && v.trim().length > 0).slice(0, 6)
      : [];
    const drop = typeof data.drop === "string" ? data.drop.trim() : "";
    return { question, section, mustKeep, drop };
  } catch {
    return null;
  }
}

/** 把策划结论拼在正文/草稿前面，writer 和 rewriter 共用 */
function withPlan(plan: ScriptPlan, body: string, label: string, source: PromptSource): string {
  const crosstalk = source === "crosstalk";
  const talkshow = source === "talkshow";
  const lines = [
    crosstalk ? "【已定荒诞点和包袱链】" : talkshow ? "【已定态度和段子线】" : "【已定问题和断面】",
    `${crosstalk ? "荒诞点" : talkshow ? "态度" : "问题"}：${plan.question}`,
    `${crosstalk ? "包袱链" : talkshow ? "故事与段子线" : "断面"}：${plan.section}`,
  ];
  if (plan.mustKeep.length > 0) lines.push(`必须保留：${plan.mustKeep.join("；")}`);
  if (plan.drop) lines.push(`明确不讲：${plan.drop}`);
  lines.push("", `【${label}】`, "", body);
  return lines.join("\n");
}

/** 抓取 → 写草稿 → 改写 → 校验/审稿 → 分句，每步落盘并可复用 */
export async function runScriptStages(ctx: TaskContext): Promise<Transcript> {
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

  const prompts = loadPrompts(ctx.options.promptSource, ctx.options.speakers);
  const rules = scriptRules(ctx.options.promptSource, ctx.options.speakers);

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

  ctx.markStage("write", "running");
  const draftFile = path.join(ctx.workspace, FILES.draft);
  const planFile = path.join(ctx.workspace, FILES.plan);
  // 空文件不算命中缓存
  const cachedDraft = fs.existsSync(draftFile) ? fs.readFileSync(draftFile, "utf-8") : "";

  // 旧工作区可能没有策划文件；有就沿用，不重跑
  let plan: ScriptPlan | null = null;
  if (fs.existsSync(planFile)) {
    try {
      plan = parsePlan(fs.readFileSync(planFile, "utf-8"));
    } catch {
      plan = null;
    }
  }

  let draft: string;
  if (cachedDraft.trim()) {
    draft = cachedDraft;
    ctx.log(logText("reuseDraft"));
  } else {
    // 先定问题和断面再写稿：否则模型容易顺着原文结构写成编年史
    if (!plan && prompts.planner) {
      ctx.log(logText("planningScript"));
      try {
        const answer = await chat(prompts.planner, content, { json: true, signal: ctx.signal, temperature: 0.7 });
        plan = parsePlan(answer);
        if (plan) {
          fs.writeFileSync(planFile, JSON.stringify(plan, null, 2), "utf-8");
          ctx.log(logText("planReady", { question: plan.question }));
        } else {
          ctx.log(logText("planUnparsable"), "warn");
        }
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        ctx.log(logText("planFailed", { reason: errorText(error) }), "warn");
      }
    }
    ctx.log(logText("writingDraft", { style: ctx.options.promptSource }));
    const writerInput = plan ? withPlan(plan, content, "正文", ctx.options.promptSource) : content;
    draft = await chat(prompts.writer, writerInput, { signal: ctx.signal, temperature: 0.9 });
    fs.writeFileSync(draftFile, draft, "utf-8");
  }
  ctx.markStage("write", "done", undefined, { chars: draft.length });

  ctx.markStage("rewrite", "running");
  const review = loadCriticPrompts();
  const rewriteInput = plan ? withPlan(plan, draft, "草稿", ctx.options.promptSource) : draft;
  let script = await requestScript(ctx, prompts.rewriter, rewriteInput, 0.8);

  /*
   * 一次没写好就再生成一版，比让模型在坏稿上改更有效。
   * 实测返修经常「越改越差，保留原稿」，而同一篇文章两次生成的字数和结尾能差很多。
   */
  const firstIssues = scriptIssues(script, rules);
  if (firstIssues.length > 0 && !ctx.signal.aborted) {
    ctx.log(logText("retryScript"), "info");
    try {
      const second = await requestScript(ctx, prompts.rewriter, rewriteInput, 0.8);
      const secondIssues = scriptIssues(second, rules);
      if (!isShrunk(second, script) && isBetter(secondIssues, firstIssues)) {
        ctx.log(logText("retryKept"), "info");
        script = second;
      } else {
        ctx.log(logText("retryDropped"), "info");
      }
    } catch (error) {
      // 第二稿解析失败不能连累已经拿到的第一稿
      if (ctx.signal.aborted) throw error;
      ctx.log(logText("retryFailed", { reason: errorText(error) }), "warn");
    }
  }

  script = await enforceRules(ctx, review.repair, script, rules, draft);

  if (REVIEW_ENABLED) {
    ctx.markStage("rewrite", "running", stageText("reviewing"));
    const critique = await critiqueScript(ctx, review.critic, script, draft);
    if (critique) {
      const score = Math.round(critique.overall * 100);
      ctx.log(
        logText("critiqueScore", {
          score,
          threshold: Math.round(REVIEW_THRESHOLD * 100),
          first: critique.issues[0] ? { zh: `：${critique.issues[0]}`, en: `: ${critique.issues[0]}` } : "",
        }),
        critique.overall < REVIEW_THRESHOLD || critique.mustFix ? "warn" : "info",
      );
      // 结尾总结、讲成编年史这类问题观众一眼能看出来，不能因为总分高就放过
      if (critique.mustFix) {
        ctx.log(logText("critiqueMustFix", { issue: critique.issues[0] ?? "" }), "warn");
      }

      if ((critique.overall < REVIEW_THRESHOLD || critique.mustFix) && critique.issues.length > 0) {
        ctx.markStage("rewrite", "running", stageText("repairing"));
        const revised = await fixScript(ctx, review.repair, script, critique.issues, draft, 0.6);
        const gutted = revised ? isGutted(revised, script) : false;
        if (revised && !gutted && scriptIssues(revised, rules).length <= scriptIssues(script, rules).length) {
          script = revised;
          ctx.log(logText("repairedOnce"));
        } else if (revised) {
          ctx.log(logText(gutted ? "repairShrunk" : "repairWorse"), "warn");
        }
      }
    }
  }

  fs.writeFileSync(scriptFile, JSON.stringify(script, null, 2), "utf-8");
  ctx.markStage("rewrite", "done", undefined, { sections: script.paragraphs.length });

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
