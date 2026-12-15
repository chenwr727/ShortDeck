import assert from "node:assert/strict";
import test from "node:test";
import type { RawTranscript } from "../types.js";
import { normalizeRaw, parseCritique, parsePlan, scriptIssues, scriptRules } from "./script.js";

const RULES = scriptRules("podcast", { main: "小简", guest: "老陈" });
// 一句 15 字，正好落在单行字幕的舒适区间
const LINE = "一二三四五六七八九十一二三四五";

// 5 段 × 7 轮 × 15 字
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

test("问题清单不再截到 8 条，两稿超过 8 项时也能分出好坏", () => {
  const script = makeScript(1, 10, "（笑）这句台词。");
  assert.ok(scriptIssues(script, RULES).length > 8);
});

test("结尾落在总结或建议上要报问题", () => {
  const script = makeScript();
  script.paragraphs.at(-1)!.dialogues.at(-1)!.content = "说到底，比的还是体系。";
  const issues = scriptIssues(script, RULES);
  assert.ok(
    issues.some((issue) => issue.includes("结尾像总结")),
    issues.join(" / "),
  );
});

test("结尾前三句里的总结句也要拦", () => {
  const script = makeScript();
  script.paragraphs.at(-1)!.dialogues.at(-3)!.content = "这只是起点，不是答案。";
  assert.ok(scriptIssues(script, RULES).some((issue) => issue.includes("结尾像总结")));
});

test("相声的底不套用播客的总结检查", () => {
  const rules = scriptRules("crosstalk", { main: "小简", guest: "老陈" });
  const script = makeScript();
  script.paragraphs.at(-1)!.dialogues.at(-1)!.content = "说到底，比的还是体系。";
  assert.ok(!scriptIssues(script, rules).some((issue) => issue.includes("结尾像总结")));
});

test("相声捧哏连续两条纯追问要报问题，跨段也算", () => {
  const rules = scriptRules("crosstalk", { main: "小简", guest: "老陈" });
  const script: RawTranscript = {
    title: "短标题",
    paragraphs: [
      {
        description: "第一段",
        dialogues: [
          { speaker: "小简", content: "这是第一句台词。" },
          { speaker: "老陈", content: "那后来呢？" },
        ],
      },
      {
        description: "第二段",
        dialogues: [
          { speaker: "小简", content: "这是第二句台词。" },
          { speaker: "老陈", content: "那找不着的呢？" },
        ],
      },
    ],
  };
  assert.ok(scriptIssues(script, rules).some((issue) => issue.includes("纯追问")));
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

test("策划结果要能解析出问题和断面", () => {
  const plan = parsePlan(
    '{"question":"大佬离职后为什么没人要","section":"2018年离职后降薪五百多万","mustKeep":["八百八十八万","两百八十万"],"drop":"互联网和AI"}',
  );
  assert.deepEqual(plan, {
    question: "大佬离职后为什么没人要",
    section: "2018年离职后降薪五百多万",
    mustKeep: ["八百八十八万", "两百八十万"],
    drop: "互联网和AI",
  });
  assert.equal(parsePlan('{"question":"只有问题"}'), null);
  assert.equal(parsePlan("不是 JSON"), null);
  assert.equal(parsePlan('{"question":"问题","section":"断面","mustKeep":["",3]}')?.mustKeep.length, 0);
});

test("相声策划结果用荒诞点和包袱链解析", () => {
  const plan = parsePlan(
    '{"absurdity":"同一天两个前高管","bitChain":["铺垫：都不回消息","加码：一个嫌烦一个嫌穷","底：九千九百九十九"],"bottom":"上午那位就是剩下的九千九百九十九","mustKeep":["八百万","两百八十万"],"drop":"互联网历史"}',
  );
  assert.equal(plan?.question, "同一天两个前高管");
  assert.ok(plan?.section.includes("九千九百九十九"));
  assert.ok(plan?.section.includes("底："));
});

test("脱口秀策划结果用态度、故事和段子线解析", () => {
  const plan = parsePlan(
    '{"attitude":"越智能的手机越不让你用","story":"我翻出十年前那台 4GB 的手机","bits":["内存涨价","配置倒退","底：诺亚方舟"],"bottom":"连微信都装不下","mustKeep":["4GB"],"drop":"手机发展史"}',
  );
  assert.equal(plan?.question, "越智能的手机越不让你用");
  assert.ok(plan?.section.includes("我翻出十年前"));
  assert.ok(plan?.section.includes("诺亚方舟"));
  assert.ok(plan?.section.includes("底："));
});

test("脱口秀通篇没有第一人称要报问题", () => {
  const rules = scriptRules("talkshow", { main: "小简", guest: "老陈" });
  const script: RawTranscript = {
    title: "短标题",
    paragraphs: [
      {
        description: "第一段",
        dialogues: [{ speaker: "小简", content: "手机厂商把配置砍回了十年前。" }],
      },
    ],
  };
  assert.ok(scriptIssues(script, rules).some((issue) => issue.includes("第一人称")));
  script.paragraphs[0]!.dialogues[0]!.content = "我翻出十年前那台手机，一开机还挺流畅。";
  assert.ok(!scriptIssues(script, rules).some((issue) => issue.includes("第一人称")));
});

test("审稿结果解析与百分制兼容", () => {
  const direct = parseCritique('{"overall":0.87,"issues":["开头太慢"]}');
  assert.deepEqual(direct, { overall: 0.87, issues: ["开头太慢"], mustFix: false });

  const blocked = parseCritique('{"overall":0.9,"mustFix":true,"issues":["结尾是总结"]}');
  assert.equal(blocked?.mustFix, true);
  assert.equal(blocked?.issues[0], "结尾是总结");

  const percent = parseCritique('{"overall":85}');
  assert.equal(percent?.overall, 0.85);

  const averaged = parseCritique('{"scores":{"hook":0.8,"style":0.6}}');
  assert.equal(averaged?.overall, 0.7);

  assert.equal(parseCritique("没有 JSON"), null);
});
