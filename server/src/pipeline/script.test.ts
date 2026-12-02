import assert from "node:assert/strict";
import test from "node:test";
import type { RawTranscript } from "../types.js";
import { normalizeRaw, parseCritique, scriptIssues, scriptRules } from "./script.js";

const RULES = scriptRules("podcast", { main: "小简", guest: "老陈" });
// 一句 15 字，正好落在单行字幕的舒适区间
const LINE = "一二三四五六七八九十一二三四五";

// 5 段 × 7 轮 × 15 字 ≈ 525 字，落在 500~900 区间内
function makeScript(paragraphs = 5, turns = 7, content = LINE): RawTranscript {
  return {
    title: "短标题",
    paragraphs: Array.from({ length: paragraphs }, (_, p) => ({
      description: `第 ${p + 1} 段`,
      dialogues: Array.from({ length: turns }, (_, d) => ({
        speaker: d % 2 === 0 ? "小简" : "老陈",
        content,
      })),
    })),
  };
}

test("合规剧本没有意见", () => {
  assert.deepEqual(scriptIssues(makeScript(), RULES), []);
});

test("缺标题要修", () => {
  const issues = scriptIssues({ ...makeScript(), title: "" }, RULES);
  assert.ok(issues.some((issue) => issue.includes("title")));
});

test("陌生角色要修", () => {
  const script = makeScript();
  script.paragraphs[0]!.dialogues[0] = { speaker: "主持人", content: LINE };
  const issues = scriptIssues(script, RULES);
  assert.ok(issues.some((issue) => issue.includes("主持人")));
});

test("Markdown 与括号注释要修", () => {
  const script = makeScript(4, 7);
  script.paragraphs[0]!.dialogues[0]!.content = "**重点**这句台词。";
  script.paragraphs[1]!.dialogues[0]!.content = "（笑）这句台词。";
  const issues = scriptIssues(script, RULES);
  assert.ok(issues.some((issue) => issue.includes("Markdown")));
  assert.ok(issues.some((issue) => issue.includes("括号")));
});

test("段落数与字数偏少要修", () => {
  const issues = scriptIssues(makeScript(2), RULES);
  assert.ok(issues.some((issue) => issue.includes("段落数")));
  assert.ok(issues.some((issue) => issue.includes("总字数")));
});

test("单句过长要修", () => {
  const issues = scriptIssues(makeScript(4, 7, "一".repeat(30)), RULES);
  assert.ok(issues.some((issue) => issue.includes("单句")));
});

/**
 * task 状态里的 transcript 是分句后的结构（contents: string[]），
 * 直接把 GET /api/task 的结果回传给确认接口是最顺手的写法。
 * 早先只认 content，整片报「第 1 段没有有效对话」，而真正的原因是字段名不同 ——
 * 提示把人指到「台词没写」上去，跟实际要改的东西完全不是一回事。
 */
test("对话正文给成 contents 数组时拼成字符串", () => {
  const raw = normalizeRaw({
    title: "标题",
    paragraphs: [
      {
        description: "第一段",
        dialogues: [
          { speaker: "小简", contents: ["先圈人，", "再收钱。"] },
          { speaker: "老陈", content: "  content 照样优先  " },
        ],
      },
    ],
  });

  assert.deepEqual(raw.paragraphs[0]?.dialogues, [
    { speaker: "小简", content: "先圈人，再收钱。" },
    { speaker: "老陈", content: "content 照样优先" },
  ]);
});

test("content 与 contents 同时存在时以 content 为准", () => {
  const raw = normalizeRaw({
    title: "标题",
    paragraphs: [
      {
        dialogues: [{ speaker: "小简", content: "用这个", contents: ["不要这个"] }],
      },
    ],
  });
  assert.equal(raw.paragraphs[0]?.dialogues[0]?.content, "用这个");
});

/**
 * 两种空段要分开报：字段名写错和确实一句没写，调用方要改的地方不同。
 */
test("台词只有 speaker 没有正文：提示字段缺失，不说成台词为空", () => {
  assert.throws(
    () =>
      normalizeRaw({
        title: "标题",
        paragraphs: [{ dialogues: [{ speaker: "小简", text: "写错字段名了" }] }],
      }),
    /台词缺少正文/,
  );
});

test("台词正文是空串：仍按「没有有效对话」报", () => {
  assert.throws(
    () =>
      normalizeRaw({
        title: "标题",
        paragraphs: [{ dialogues: [{ speaker: "小简", content: "   " }] }],
      }),
    /第 1 段没有有效对话/,
  );
});

test("contents 里全是空串也当没写正文", () => {
  assert.throws(
    () =>
      normalizeRaw({
        title: "标题",
        paragraphs: [{ dialogues: [{ speaker: "小简", contents: ["  ", ""] }] }],
      }),
    /第 1 段没有有效对话/,
  );
});

test("空台词会被跳过，剩下的照常收下", () => {
  const raw = normalizeRaw({
    title: "标题",
    paragraphs: [
      {
        dialogues: [
          { speaker: "小简", content: "" },
          { speaker: "老陈", content: "这句有效" },
        ],
      },
    ],
  });
  assert.deepEqual(raw.paragraphs[0]?.dialogues, [{ speaker: "老陈", content: "这句有效" }]);
});

test("审稿结果解析与百分制兼容", () => {
  const direct = parseCritique('{"overall":0.87,"issues":["开头太慢"]}');
  assert.deepEqual(direct, { overall: 0.87, issues: ["开头太慢"] });

  const percent = parseCritique('{"overall":85}');
  assert.equal(percent?.overall, 0.85);

  const averaged = parseCritique('{"scores":{"hook":0.8,"style":0.6}}');
  assert.equal(averaged?.overall, 0.7);

  assert.equal(parseCritique("没有 JSON"), null);
});
