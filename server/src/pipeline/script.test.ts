import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PromptSource, RawTranscript, TaskContext } from "../types.js";
import type { LlmMessage, LlmReply, ReplyOptions } from "../services/llm.js";
import {
  buildCriticInput,
  critiquePassed,
  factCertaintyIssues,
  factNumberIssues,
  fitReactContext,
  hasFactualIssue,
  needsRepair,
  normalizeRaw,
  parseCritique,
  runScriptStages,
  scriptContextBudgetBytes,
  scriptCueIssues,
  scriptIssues,
  scriptMetrics,
  scriptRules,
  subtitleCueLimits,
} from "./script.js";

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

test("相声纯追问报错引用两句原话、说明隔了逗哏回答也算，并给出非问句改法", () => {
  const rules = scriptRules("crosstalk", { main: "小简", guest: "老陈" });
  const script: RawTranscript = {
    title: "短标题",
    paragraphs: [
      {
        description: "比赛",
        dialogues: [
          { speaker: "老陈", content: "红组用了多久？" },
          { speaker: "小简", content: "每个项目二十二小时，三项六十六小时。" },
          { speaker: "老陈", content: "白组呢？" },
        ],
      },
    ],
  };
  const issues = scriptIssues(script, rules).filter((i) => i.includes("纯追问"));
  assert.equal(issues.length, 1);
  assert.ok(issues[0]!.includes("红组用了多久？") && issues[0]!.includes("白组呢？"), issues[0] ?? "");
  assert.ok(issues[0]!.includes("中间隔了小简的回答也算"), issues[0] ?? "");
  assert.ok(issues[0]!.includes("不带「？」"), issues[0] ?? "");
  // 把第二句改成陈述句后计数被打断，不再报
  const fixed: RawTranscript = {
    ...script,
    paragraphs: [
      {
        ...script.paragraphs[0]!,
        dialogues: [...script.paragraphs[0]!.dialogues.slice(0, 2), { speaker: "老陈", content: "白组肯定更快。" }],
      },
    ],
  };
  assert.ok(!scriptIssues(fixed, rules).some((i) => i.includes("纯追问")));
});

test("ReAct：硬性问题连续 8 次保存无进展时熔断提前停止，报具体卡住的问题而不烧满步数", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    // 每次原样保存同一版带硬问题的稿（结尾像总结）：第一版 saved:true，之后 stuckStreak 1..8
    const bad: RawTranscript = { ...cleanScript(1), title: "坏标题结尾测试" };
    bad.paragraphs = bad.paragraphs.map((p, idx) =>
      idx === bad.paragraphs.length - 1
        ? { ...p, dialogues: [...p.dialogues.slice(0, -1), { speaker: "老陈", content: "说到底，比的还是体系。" }] }
        : p,
    );
    const fake = makeFakeReply(
      Array.from({ length: 12 }, (_, i) => ({
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: bad }, `s-bad-${i}`)],
      })),
    );
    await assert.rejects(
      () => runScriptStages(ctx, { reply: fake.reply, maxSteps: 40, graceSteps: 0 }),
      /写稿卡在同一处硬性问题：连续 8 次保存都没有真正改动（第 9 步提前停止/,
    );
    // 第 1 步首存 + 第 2~9 步共 8 次原样重发 = 9 次调用，不到 40 步上限
    assert.equal(fake.calls.length, 9);
    const trace = readTrace(dir);
    assert.equal(trace.stopReason, "hard_stuck");
    assert.equal(trace.stepsUsed, 9);
    assert.ok(!fs.existsSync(path.join(dir, "_transcript.json")));
    assert.ok(
      logs.some((l) => l.includes("提前停止写稿避免空耗")),
      logs.join("\n"),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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

/* ——— 事实基准：审稿和返修都要看到原文，而不是只对着可能写错的草稿 ——— */

const ARTICLE = [
  "韩国出版协会 12 月 23 日发布摸底调查，121 家受访韩国出版社中，28 家（23.1%）近三年收到过陌生买家的批量买书单，专业与学术类出版社高达 55.6%。",
  "但收到大单的 28 家出版社仍有 78.6% 出了货，部分单子由大型批发商直接下达。一家开业超 50 年的出版社社长说，不供货就可能被批发商标成缺货，很难拒绝。",
  "韩国最大图书批发商 Woongjin Booxen 10 月刚因瞒着出版社供书 Anthropic 公开道歉，近期又找中小出版社签新的 AI 训练供书合同。",
  "航运记录保守统计共 31 批、约 851 吨。其中韩国 Woongjin Booxen 占 165.7 吨（约 41.4 万册）。",
].join("\n");

test("审稿输入带原文和待审剧本，不再有草稿", () => {
  const script = { ...makeScript(1, 1), title: "标题" };
  const input = JSON.parse(buildCriticInput("podcast", ["小简", "老陈"], ARTICLE, script));
  assert.equal(input.style, "podcast");
  assert.deepEqual(input.speakers, ["小简", "老陈"]);
  assert.equal(input.source, ARTICLE);
  assert.deepEqual(input.script, script);
  assert.ok(!("draft" in input));
});

test("数字锚点：原文里有的阿拉伯数字不报，原文里没有的报出来", () => {
  const ok = {
    ...makeScript(1, 2),
    paragraphs: [
      {
        description: "",
        dialogues: [
          { speaker: "小简", content: "121 家里有 28 家，占 23.1%，最高 78.6%。" },
          { speaker: "老陈", content: "还有 31 批、851 吨。" },
        ],
      },
    ],
  };
  assert.deepEqual(factNumberIssues(ok, ARTICLE), []);

  const fabricated = {
    ...ok,
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: "121 家里有 38 家。" }] }],
  };
  const issues = factNumberIssues(fabricated, ARTICLE);
  assert.equal(issues.length, 1);
  assert.ok(issues[0]!.includes("第 1 段第 1 轮") && issues[0]!.includes("38"));
});

test("数字锚点：全角数字、单数位小数与原文一致时不算错", () => {
  const script = {
    ...makeScript(1, 1),
    paragraphs: [
      { description: "", dialogues: [{ speaker: "小简", content: "２３．１％的人遇到，约８５１吨，３１批。" }] },
    ],
  };
  assert.deepEqual(factNumberIssues(script, ARTICLE), []);
});

test("数字锚点：千分位和末尾的小数零归一化，同一数值的等价写法不误报", () => {
  const article = "成交额 1,234,567 元，占比 23.10%，另有 0.000 的误差。";
  const equivalent: RawTranscript = {
    ...makeScript(1, 1),
    paragraphs: [
      { description: "", dialogues: [{ speaker: "小简", content: "成交额 1234567 元，占比 23.1%，误差是 0。" }] },
    ],
  };
  assert.deepEqual(factNumberIssues(equivalent, article), []);

  const different: RawTranscript = {
    ...equivalent,
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: "占比 23.11%。" }] }],
  };
  assert.ok(factNumberIssues(different, article).some((issue) => issue.includes("23.11")));
});

test("数字锚点：title 里的数字同样核对", () => {
  const script = { ...makeScript(1, 1), title: "88.8%的出版社都卖了" };
  const issues = factNumberIssues(script, ARTICLE);
  assert.equal(issues.length, 1);
  assert.ok(issues[0]!.includes("title") && issues[0]!.includes("88.8"));
});

test("数字锚点：中文数字和口语约数不误伤，只有带原文才生效", () => {
  const spoken = {
    ...makeScript(1, 1),
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: "近八成人都听过，七成八照发。" }] }],
  };
  assert.deepEqual(factNumberIssues(spoken, ARTICLE), []);
  // 不挂原文时不额外报数字问题
  assert.deepEqual(scriptIssues(fabricatedScript(), RULES), []);

  function fabricatedScript(): RawTranscript {
    return {
      ...makeScript(1, 1),
      paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: "查了 121 家，42 家卖了。" }] }],
    };
  }
  const withArticle = scriptRules("podcast", { main: "小简", guest: "老陈" }, ARTICLE);
  const issues = scriptIssues(fabricatedScript(), withArticle);
  assert.ok(issues.some((issue) => issue.includes("42")));
  assert.ok(!issues.some((issue) => issue.includes("121")));
});

test("数字后的纯数据括号不算动作注释，动作/情绪括号仍要报", () => {
  const dataParen = {
    ...makeScript(1, 1),
    paragraphs: [
      { description: "", dialogues: [{ speaker: "小简", content: "121家受访出版社里，28家（23.1%）收到过。" }] },
    ],
  };
  assert.deepEqual(scriptIssues(dataParen, RULES), []);

  const action = {
    ...makeScript(1, 1),
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: "（叹气）这单生意真难做。" }] }],
  };
  assert.ok(scriptIssues(action, RULES).some((issue) => issue.includes("括号注释")));

  const worded = {
    ...makeScript(1, 1),
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: "书价（含运费）翻了一倍。" }] }],
  };
  assert.ok(scriptIssues(worded, RULES).some((issue) => issue.includes("括号注释")));
});

test("把推测说成已知的说法要报，原文自己也用了的不报", () => {
  const article = "对方拒绝透露名称及是否涉及 AI 公司。出版社对此很警惕。";
  const one = (content: string, title = "标题") => ({
    ...makeScript(1, 1),
    title,
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content }] }],
  });

  // 之前两次真实跑偏的说法：「明知是AI扫书」「怀疑买家是AI公司」「明知可疑」
  assert.ok(factCertaintyIssues(one("这就是明知是AI扫书，还是卖了。"), article).some((i) => i.includes("明知")));
  assert.ok(factCertaintyIssues(one("所以人家怀疑，买家是AI公司。"), article).some((i) => i.includes("怀疑")));
  assert.ok(
    factCertaintyIssues(one("正文", "明知可疑，韩国出版社为何还卖"), article).some((i) => i.startsWith("title")),
  );

  // 原文没写「怀疑」才算错；原文里有的词、主持人的自嘲式猜测不误伤
  assert.ok(factCertaintyIssues(one("买家大多不说身份和用途。"), article).length === 0);
  assert.ok(factCertaintyIssues(one("我怀疑这书架根本搬不完。"), article).length === 0);

  const withSuspicion = "买家要求每种只买一本，她怀疑对方是 AI 公司。";
  assert.deepEqual(factCertaintyIssues(one("她怀疑对方是 AI 公司。"), withSuspicion), []);

  // 原文确实写了「明知」，稿件照用不算
  const stated = "买家明知身份会被记录，仍然下单。";
  assert.deepEqual(factCertaintyIssues(one("买家明知身份会被记录，仍然下单。"), stated), []);

  // 通过 scriptIssues 挂上原文后一并触发
  const withArticle = scriptRules("podcast", { main: "小简", guest: "老陈" }, article);
  assert.ok(scriptIssues(one("这就是明知是AI扫书。"), withArticle).some((i) => i.includes("明知")));
});

test("审稿结果带 fidelity 分；旧式响应没有该字段时保持原结构", () => {
  const parsed = parseCritique(
    '{"scores":{"hook":0.9,"fidelity":0.45,"story":0.8},"overall":0.72,"mustFix":false,"issues":["数字写错"]}',
  );
  assert.equal(parsed?.fidelity, 0.45);
  assert.equal(parsed?.overall, 0.72);
  assert.equal(parsed?.mustFix, false);

  const legacy = parseCritique('{"overall":0.9,"issues":[]}');
  assert.ok(legacy);
  assert.ok(!("fidelity" in legacy));
  const percent = parseCritique('{"overall":0.9,"scores":{"fidelity":45},"issues":["编造"]}');
  assert.equal(percent?.fidelity, 0.45);
});

test("总分够但事实分低于门槛也必须返修", () => {
  assert.equal(needsRepair({ overall: 0.9, issues: ["数字写错"], mustFix: false, fidelity: 0.45 }), true);
  assert.equal(needsRepair({ overall: 0.9, issues: [], mustFix: false, fidelity: 0.9 }), false);
  assert.equal(needsRepair({ overall: 0.9, issues: ["结尾是总结"], mustFix: true, fidelity: 0.95 }), true);
  assert.equal(needsRepair({ overall: 0.7, issues: ["节奏慢"], mustFix: false, fidelity: 0.9 }), true);
  // 没给 fidelity 的旧响应仍按总分和 mustFix 判断
  assert.equal(needsRepair({ overall: 0.9, issues: [], mustFix: false }), false);
  assert.equal(needsRepair({ overall: 0.9, issues: [], mustFix: false, fidelity: 0.6 }), false);
});

test("审稿显式给了 factual 就以它为准：true 强制返修，false 不再看措辞", () => {
  const base = { overall: 0.86, mustFix: false, fidelity: 0.9, issues: ["数字写错"] as string[] };
  // 模型明确说没有事实问题：即便文字里有「数字」「原文」这类词也不再按事实问题返修
  assert.equal(hasFactualIssue({ ...base, factual: false }), false);
  assert.equal(needsRepair({ ...base, factual: false }), false);
  // 模型明确说有事实问题：分数和措辞再温和也算
  assert.equal(
    hasFactualIssue({ overall: 0.9, mustFix: false, fidelity: 0.9, issues: ["读起来有点绕"], factual: true }),
    true,
  );
  // 旧式响应没有 factual 时才走文本兜底
  assert.equal(parseCritique('{"overall":0.86,"issues":["读起来有点绕"]}')?.factual, undefined);
  assert.equal(parseCritique('{"overall":0.86,"issues":[],"factual":true}')?.factual, true);
  assert.equal(parseCritique('{"overall":0.86,"issues":[],"factual":false}')?.factual, false);
  // 非布尔值的 factual 不可信，退回文本兜底
  assert.equal(parseCritique('{"overall":0.86,"issues":[],"factual":"yes"}')?.factual, undefined);
});

test("事实问题文本兜底：点名数字口径/编造/原文没有的推断要识别，纯风格意见不误伤", () => {
  const fb = (issue: string) => hasFactualIssue({ overall: 0.86, issues: [issue], mustFix: false, fidelity: 0.9 });

  // 真实审稿里抓到过的事实问题
  assert.equal(fb("结尾把出版社比例说成单子比例，应改回「那28家出版社里，78.6%出了货」"), true);
  assert.equal(
    fb(
      "第2段第1轮「28家收到大单的出版社里，78.6%出了货」把原文「收到大单的28家出版社仍有78.6%出了货」说成「大单」，口径错位",
    ),
    true,
  );
  assert.equal(
    fb(
      "第1段第3轮「韩国出版协会摸底了121家出版社」把原文「121家受访韩国出版社中，28家（23.1%）」的受访样本说成协会查了121家",
    ),
    true,
  );
  assert.equal(fb("第 2 段第 1 轮「教保文库收到约10家美英企业询盘」漏了「今年以来」的时间限定"), true);
  assert.equal(fb("老陈那句「钱是一方面」是原文没有的动机，应删掉"), true);
  assert.equal(fb("source 只说拒绝透露名称，这句把推测说成了事实"), true);
  assert.equal(fb("第4段老陈「母公司熊津集团拒绝透露名称」把熊津集团说成拒绝透露的主体，原文是合作方拒绝透露"), true);
  assert.equal(
    fb("第 2 段「那剩下两成是怎么拒的？」把 78.6% 出了货反推成「两成拒了」，原文只说未说明其余 21.4% 是拒售"),
    true,
  );
  assert.equal(fb("第3段「批发商一标缺货，书就上不了架了」是source没有的后果延伸"), true);
  assert.equal(fb("第4段结尾老陈「这单子还是没人敢接」与第 2 段「78.6% 出了货」直接矛盾"), true);
  assert.equal(fb("第2段第2轮这台词是编造的，原文没有"), true);

  // 真实审稿里的纯节奏/结构/笑点/措辞意见：不能算事实问题
  assert.equal(fb("第 2 段节奏偏慢，建议压缩铺垫"), false);
  assert.equal(fb("捧哏连着两轮只追问，缺少抬杠"), false);
  assert.equal(fb("第3段最后一句只是把本段第2轮的数字原样复述一遍，没有推进因果链，建议删掉"), false);
  assert.equal(
    fb("第2段「专业与学术类出版社」省略了主语，口语上可接受，但建议说成「专业与学术类出版社高达55.6%」"),
    false,
  );
  assert.equal(
    fb("第1段把「专业与学术类出版社呢？」「高达55.6%。」把原文一句拆成两轮纯追问，建议改成带判断的接话"),
    false,
  );
  assert.equal(fb("结尾「还是不肯说名字」只是附和，没有回扣开头的反差或落到具体数字"), false);
  assert.equal(fb("「仍有」带入了原文没有的情绪判断，原文只说「仍有78.6%出了货」，可保留但建议改为中性表述"), false);
  assert.equal(fb("第2段的画面感偏弱，建议加一个类比"), false);
  assert.equal(fb("结尾是两人互相附和式总结，且重复了前文，建议改为回扣具体数字或场景的收尾"), false);
});

test("审稿通过：总分、mustFix、fidelity 与事实问题任一不过都不算通过", () => {
  const ok = { overall: 0.88, issues: [], mustFix: false, fidelity: 0.9, factual: false };
  assert.equal(critiquePassed(ok), true);
  assert.equal(critiquePassed({ ...ok, overall: 0.7 }), false);
  assert.equal(critiquePassed({ ...ok, mustFix: true, issues: ["结尾是总结"] }), false);
  assert.equal(critiquePassed({ ...ok, fidelity: 0.5 }), false);
  assert.equal(critiquePassed({ ...ok, factual: true, issues: ["把样本说成全体"] }), false);
  // 没有 factual 字段时按文本兜底
  const legacy = { overall: 0.88, issues: ["原文没有这个数字，是编造的"], mustFix: false, fidelity: 0.9 };
  assert.equal(critiquePassed(legacy), false);
});

test("字幕行宽：与成片同一套算法，超过两行的拆句会报出来，短的不管", () => {
  const limits = subtitleCueLimits(1080);
  assert.equal(limits.maxCueChars, 17);
  assert.equal(limits.twoLineLimit, 34);
  // 空白或很短
  const short: RawTranscript = {
    title: "短标题",
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: "这一句很短。" }] }],
  };
  assert.deepEqual(scriptCueIssues(short, limits), []);

  // 40 个无标点的连续字符：宽 41，超过两行上限 34
  const longLine = "一".repeat(40) + "。";
  const long: RawTranscript = {
    title: "短标题",
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: longLine }] }],
  };
  const issues = scriptCueIssues(long, limits);
  assert.equal(issues.length, 1);
  assert.ok(issues[0]!.includes("第 1 段第 1 轮第 1 句"));
  assert.ok(issues[0]!.includes("3 行"));
  // 34 宽以内不报
  const fits: RawTranscript = {
    title: "短标题",
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: "一".repeat(33) + "。" }] }],
  };
  assert.deepEqual(scriptCueIssues(fits, limits), []);

  // 字宽算法：半角算 0.5
  const metrics = scriptMetrics({
    title: "t",
    paragraphs: [
      {
        description: "",
        dialogues: [
          { speaker: "小简", content: "一二三四五。" },
          { speaker: "老陈", content: "OK。" },
        ],
      },
    ],
  });
  assert.equal(metrics.dialogues, 2);
  assert.equal(metrics.cues, 2);
  // 「一二三四五。」6 字 + 「OK。」3 字 = 9
  assert.equal(metrics.chars, 9);
  assert.equal(metrics.maxCueWidth, 6);
});

/* ——— ReAct 循环：用替身模型验证工具编排 ——— */

function toolCall(name: string, args: Record<string, unknown>, id = `${name}-1`) {
  return { id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } };
}

const REACT_ARTICLE = [
  "韩国出版协会调查了 121 家出版社。",
  "其中 28 家收到过陌生买家的批量订单。",
  "一家出版社说，不供货可能被标成缺货。",
].join("\n\n");

const REACT_SCRIPT: RawTranscript = {
  title: "出版社为什么不敢拒绝",
  paragraphs: [
    {
      description: "调查里最扎眼的数字",
      dialogues: [
        { speaker: "小简", content: "韩国出版协会调查了121家出版社。" },
        { speaker: "老陈", content: "收到陌生订单的有几家？" },
      ],
    },
    {
      description: "不敢拒绝的原因",
      dialogues: [
        { speaker: "小简", content: "其中28家收到过陌生买家的批量订单。" },
        { speaker: "老陈", content: "不接单不行吗？" },
        { speaker: "小简", content: "一家出版社说，不供货可能被标成缺货。" },
      ],
    },
  ],
};

interface FakeCall {
  messages: LlmMessage[];
  opts: ReplyOptions;
  reply: LlmReply;
}

function makeFakeReply(
  queue: LlmReply[],
  onCall?: (call: FakeCall) => Promise<void> | void,
): {
  reply: (m: LlmMessage[], o: ReplyOptions) => Promise<LlmReply>;
  calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
  const reply = async (messages: LlmMessage[], opts: ReplyOptions): Promise<LlmReply> => {
    const next = queue.shift();
    const call: FakeCall = {
      messages: [...messages],
      opts,
      reply: next ?? { content: "", toolCalls: [], finishReason: "stop" },
    };
    calls.push(call);
    await onCall?.(call);
    if (!next) throw new Error("fake model ran out of replies");
    return next;
  };
  return { reply, calls };
}

function makeReactCtx(
  workspace: string,
  promptSource: PromptSource = "podcast",
  signal: AbortSignal = new AbortController().signal,
): { ctx: TaskContext; logs: string[]; stages: Map<string, string> } {
  const logs: string[] = [];
  const stages = new Map<string, string>();
  const ctx = {
    input: "https://example.com/article",
    options: {
      promptSource,
      speakers: { main: "小简", guest: "老陈" },
      width: 1080,
      fps: 24,
      subtitleFontSize: 0,
      ttsSpeed: 1.1,
      ttsEngine: "edge",
      voice: "",
      materialSource: "pixabay",
    },
    workspace,
    signal,
    log: (text: string | { zh: string; en: string }) => {
      logs.push(typeof text === "string" ? text : text.zh);
    },
    markStage: (id: string, status: string) => {
      stages.set(id, status);
    },
  } as unknown as TaskContext;
  return { ctx, logs, stages };
}

test("ReAct：读原文 → 保存 → 审稿 → 提交，工具回填后产出剧本", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, stages } = makeReactCtx(dir);
    const passJson = JSON.stringify({ overall: 0.9, mustFix: false, factual: false, issues: [] });
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("outline", {}), toolCall("read_paragraphs", { start: 1, count: 10 }, "read-1")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "save-1")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("critique_script", {}, "critique-1")],
      },
      // critique_script 内部对审稿模型的调用（无 tools）
      { content: passJson, finishReason: "stop", toolCalls: [] },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("submit_script", {}, "submit-1")],
      },
    ]);

    const transcript = await runScriptStages(ctx, { reply: fake.reply });
    assert.equal(transcript.title, REACT_SCRIPT.title);
    assert.equal(transcript.paragraphs.length, 2);
    assert.equal(transcript.paragraphs[0]?.dialogues[0]?.contents.length, 1);
    assert.ok(fs.existsSync(path.join(dir, "_transcript.json")), "剧本应落盘");
    assert.ok(fs.existsSync(path.join(dir, "_script-trace.json")), "工具轨迹应落盘");
    assert.equal(stages.get("fetch"), "done");
    assert.equal(stages.get("write"), "done");
    assert.equal(stages.get("split"), "done");
    // 工具定义在写稿调用里带上，审稿调用不带 tools
    const first = fake.calls[0]!;
    assert.equal(first.opts.tools?.length, 6);
    assert.ok(first.messages[0]?.role === "system" && first.messages[0].content.includes("save_script"));
    const criticCall = fake.calls.find((c) => c.opts.json);
    assert.ok(criticCall, "应有一次审稿调用");
    assert.equal(criticCall.opts.tools, undefined);
    const criticUser = criticCall.messages[1];
    assert.ok(criticUser?.role === "user" && typeof criticUser.content === "string");
    assert.ok(criticUser.content.includes("source"));
    // 工具结果回填：save_script 的返回里带机器校验 issues / stats
    const toolMessages = fake.calls[2]!.messages.filter((m) => m.role === "tool");
    assert.ok(toolMessages.length >= 3);
    assert.ok(toolMessages.some((m) => m.role === "tool" && m.content.includes('"saved":true')));
    // 审稿通过后收窄工具为只剩 submit_script
    const submitCall = fake.calls[4]!;
    assert.deepEqual(
      submitCall.opts.tools?.map((t) => t.function.name),
      ["submit_script"],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：审稿未通过时 submit 被拒并给出 issues，改完再审才通过", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir);
    const failJson = JSON.stringify({
      overall: 0.9,
      mustFix: true,
      factual: true,
      issues: ["结尾是总结，建议改成具体事实"],
    });
    const passJson = JSON.stringify({ overall: 0.88, mustFix: false, factual: false, issues: [] });
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "save-1")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "critique-1")] },
      { content: failJson, finishReason: "stop", toolCalls: [] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "submit-1")] },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: { ...REACT_SCRIPT, title: "按审稿意见改过的标题" } }, "save-2")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "critique-2")] },
      { content: passJson, finishReason: "stop", toolCalls: [] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "submit-2")] },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply });
    assert.equal(transcript.title, "按审稿意见改过的标题");
    // 第一次 submit 的返回应是拒绝，并带审稿 issues
    const calls = fake.calls;
    // 第一次提交被拒后模型继续改稿：从「第一次提交之后的那次调用」里能看到 submit 的工具回填
    const afterFirstSubmit = calls[4]!;
    const toolMsgs = afterFirstSubmit.messages.filter((m) => m.role === "tool");
    const lastTool = toolMsgs[toolMsgs.length - 1]!;
    assert.ok(lastTool.role === "tool" && lastTool.content.includes('"accepted":false'));
    assert.ok(lastTool.role === "tool" && lastTool.content.includes("结尾是总结"));
    // 改稿后重新审稿（只有改了稿才会重新调审稿模型）；通过后下一次调用才收窄为只剩 submit_script
    const narrowed = calls[7]!;
    assert.deepEqual(
      narrowed.opts.tools?.map((t) => t.function.name),
      ["submit_script"],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：步数用光仍未提交时报错，不落半成品剧本；已抓取的正文保留", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, stages } = makeReactCtx(dir);
    // 模型一直只读不写
    const queue: LlmReply[] = Array.from({ length: 6 }, (_, i) => ({
      content: "",
      finishReason: "tool_calls",
      toolCalls: [toolCall("outline", {}, `outline-${i}`)],
    }));
    const fake = makeFakeReply(queue);
    await assert.rejects(() => runScriptStages(ctx, { reply: fake.reply, maxSteps: 2, graceSteps: 0 }), /写稿未完成/);
    assert.ok(!fs.existsSync(path.join(dir, "_transcript.json")), "没提交就不该有剧本文件");
    assert.ok(fs.existsSync(path.join(dir, "_html.txt")), "已抓取的正文保留用于重试");
    assert.equal(stages.get("write"), "running");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：模型不调用工具时会提醒继续，不把正文当剧本", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir);
    const passJson = JSON.stringify({ overall: 0.9, mustFix: false, factual: false, issues: [] });
    const fake = makeFakeReply([
      { content: "小简：这是直接输出的台词", finishReason: "stop", toolCalls: [] },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "save-1")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "critique-1")] },
      { content: passJson, finishReason: "stop", toolCalls: [] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "submit-1")] },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply });
    assert.equal(transcript.title, REACT_SCRIPT.title);
    // 第二次调用前应有一条提醒（role=user）
    const second = fake.calls[1]!;
    const lastMessage = second.messages[second.messages.length - 1]!;
    assert.equal(lastMessage.role, "user");
    assert.ok(lastMessage.role === "user" && typeof lastMessage.content === "string");
    assert.ok(lastMessage.content.includes("continue") || lastMessage.content.includes("继续"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：审稿通过后强收窄，越权调用 save_script 被拒且不作废审稿结果", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const passJson = JSON.stringify({ overall: 0.9, mustFix: false, factual: false, issues: [] });
    // 另一版内容：若被放行会覆盖当前剧本并作废审稿
    const altered: RawTranscript = { ...REACT_SCRIPT, title: "另一个标题" };
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "save-1")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "critique-1")] },
      { content: passJson, finishReason: "stop", toolCalls: [] },
      // 审稿通过后模型越权改稿
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("save_script", { script: altered }, "save-2")] },
      // 再越权审稿
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "critique-2")] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "submit-1")] },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply });
    // 未被越权改动：仍是审稿通过的那一版
    assert.equal(transcript.title, REACT_SCRIPT.title);
    // 越权调用的返回是错误提示，不是执行结果
    const afterAlter = fake.calls[4]!;
    const toolMsgs = afterAlter.messages.filter((m) => m.role === "tool");
    const rejected = toolMsgs[toolMsgs.length - 1]!;
    assert.ok(rejected.role === "tool" && rejected.content.includes("只能调用 submit_script"));
    assert.ok(rejected.role === "tool" && !rejected.content.includes('"saved":true'));
    // 没有因为越权审稿再调一次审稿模型：审稿模型只在第 3 步被调用一次
    assert.equal(fake.calls.filter((c) => c.opts.json).length, 1);
    // 越权被拒后依然能直接提交
    const submitCall = fake.calls[5]!;
    assert.deepEqual(
      submitCall.opts.tools?.map((t) => t.function.name),
      ["submit_script"],
    );
    assert.ok(logs.some((line) => line.includes("拒绝")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：重复保存同一版不计新版本、不作废审稿，并在连续无进展时提醒", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const failJson = JSON.stringify({ overall: 0.7, mustFix: false, factual: false, issues: ["第 2 段有问题"] });
    const passJson = JSON.stringify({ overall: 0.88, mustFix: false, factual: false, issues: [] });
    const fake = makeFakeReply([
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "s1")] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "c1")] },
      { content: failJson, finishReason: "stop", toolCalls: [] },
      // 原样再保存两次
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "s2")] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "s3")] },
      // 不改稿直接提交：审稿未通过应被拒（若重复保存作废了审稿，这里会变成「还没审稿」）
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "sub1")] },
      // 真正改标题后保存，再提交应通过（审稿已通过？未通过 → 先再审）
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: { ...REACT_SCRIPT, title: "新标题" } }, "s4")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "c2")] },
      { content: passJson, finishReason: "stop", toolCalls: [] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "sub2")] },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply });
    assert.equal(transcript.title, "新标题");
    // 第 4 次调用时模型能看到「与上一版逐字相同」的提示（第 3 步原样保存的结果在第 4 次调用的消息里）
    const afterDup = fake.calls[4]!;
    const dupTool = afterDup.messages.filter((m) => m.role === "tool").at(-1);
    assert.ok(dupTool?.role === "tool" && dupTool.content.includes('"unchanged":true'));
    assert.ok(dupTool?.role === "tool" && dupTool.content.includes('"saved":false'));
    // 连续两次原样保存后（第 5 次调用前）应有一条 user 提醒
    const beforeThird = fake.calls[5]!;
    assert.ok(
      beforeThird.messages.some((m) => m.role === "user" && String(m.content).includes("连续 2 次保存没有进展")),
    );
    // 审稿未通过时不做「只接受 critique_script」的硬收窄：工具仍是全套，让模型改稿
    assert.equal(beforeThird.opts.tools?.length, 6);
    assert.ok(logs.some((line) => line.includes("连续") && line.includes("没有进展")));
    // 第一次提交被拒的原因仍是审稿未通过，而不是审稿被重复保存清掉了
    const submitTool = fake.calls[6]!.messages.filter((m) => m.role === "tool").at(-1);
    assert.ok(submitTool?.role === "tool" && submitTool.content.includes("审稿未通过"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：迟迟不保存第一版时提醒，超过探索上限只接受 save_script", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const passJson = JSON.stringify({ overall: 0.9, mustFix: false, factual: false, issues: [] });
    // 前 3 步只读不写，之后被迫保存 → 审稿 → 提交
    const fake = makeFakeReply([
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("outline", {}, "o1")] },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 5 }, "r1")],
      },
      // 第 3 步：应该已看到「尽快动笔」的提醒，工具仍允许读
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("search_article", { query: "出版社" }, "s1")] },
      // 第 4 步：还没超过硬上限（maxSteps=8 → cap=4，step 5 起才只接受 save_script）
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 5 }, "r2")],
      },
      // 第 5 步：只接受 save_script，模型先越权读一次 → 被拒
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 5 }, "r3")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "sv1")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "c1")] },
      { content: passJson, finishReason: "stop", toolCalls: [] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "sub1")] },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 8, graceSteps: 0 });
    assert.equal(transcript.title, REACT_SCRIPT.title);
    // 软上限 = max(3, ceil(8×0.25)) = 3：第 3 步之后（第 4 次调用前）应有「尽快动笔」的提醒
    const call4 = fake.calls[3]!;
    assert.ok(call4.messages.some((m) => m.role === "user" && String(m.content).includes("尽快动笔")));
    // 第 5 步工具列表只剩 save_script
    const call5 = fake.calls[4]!;
    assert.deepEqual(
      call5.opts.tools?.map((t) => t.function.name),
      ["save_script"],
    );
    // 第 5 步越权读原文的返回是被拒，不是原文
    const afterRead = fake.calls[5]!;
    const toolMsgs = afterRead.messages.filter((m) => m.role === "tool");
    const rejected = toolMsgs[toolMsgs.length - 1]!;
    assert.ok(rejected.role === "tool" && rejected.content.includes("只接受 save_script"));
    assert.ok(logs.some((line) => line.includes("只接受 save_script")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：硬性问题清零后连续原样保存，下一步只接受 critique_script，逼模型去审稿", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const passJson = JSON.stringify({ overall: 0.9, mustFix: false, factual: false, issues: [] });
    const fake = makeFakeReply([
      // 第 1 步：保存一版硬性问题清零的稿
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "s1")] },
      // 第 2、3 步：原样再保存两次 → stuckStreak=2，且 critique 还是 null
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "s2")] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "s3")] },
      // 第 4 步：模型还想原样保存 → 应被拒，工具列表只剩 critique_script
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "s4")] },
      // 第 5 步：模型改去审稿 → 通过
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "c1")] },
      { content: passJson, finishReason: "stop", toolCalls: [] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "sub1")] },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 10, graceSteps: 0 });
    assert.equal(transcript.title, REACT_SCRIPT.title);
    // 第 4 次调用（第 4 步）工具只剩 critique_script
    const forcedReview = fake.calls[3]!;
    assert.deepEqual(
      forcedReview.opts.tools?.map((t) => t.function.name),
      ["critique_script"],
    );
    // 越权保存被拒，提示只接受 critique_script，且没有消耗版本号
    const rejectedCall = fake.calls[4]!;
    const rejected = rejectedCall.messages.filter((m) => m.role === "tool").at(-1);
    assert.ok(rejected?.role === "tool" && rejected.content.includes("只接受 critique_script"));
    assert.ok(rejected?.role === "tool" && !rejected.content.includes('"saved":true'));
    assert.ok(logs.some((line) => line.includes("拒绝") && line.includes("critique_script")));
    // 审稿通过后正常提交
    assert.ok(logs.some((line) => line.includes("ReAct 提交通过") || line.includes("提交通过")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：同一轮先审稿和提交、再越权改稿时，提交后的调用被锁住，落盘的仍是审稿通过的版本", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const passJson = JSON.stringify({ overall: 0.9, mustFix: false, factual: false, issues: [] });
    const altered = { ...REACT_SCRIPT, title: "提交后不该改的标题" };
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "save-initial")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [
          toolCall("critique_script", {}, "critique-pass"),
          toolCall("submit_script", {}, "submit-pass"),
          toolCall("save_script", { script: altered }, "save-after-submit"),
        ],
      },
      // critique_script 内部对审稿模型的调用
      { content: passJson, finishReason: "stop", toolCalls: [] },
    ]);

    const transcript = await runScriptStages(ctx, { reply: fake.reply });
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "_transcript.json"), "utf-8")) as RawTranscript;
    assert.equal(transcript.title, REACT_SCRIPT.title);
    assert.equal(saved.title, REACT_SCRIPT.title);
    assert.equal(fake.calls.length, 3);
    const trace = JSON.parse(fs.readFileSync(path.join(dir, "_script-trace.json"), "utf-8")) as {
      steps: { calls: { name: string; result: string }[] }[];
    };
    const lastCalls = trace.steps[1]!.calls;
    assert.equal(lastCalls.length, 3);
    assert.ok(lastCalls[1]!.result.includes('"accepted":true'));
    assert.ok(lastCalls[2]!.result.includes('"locked":true'));
    assert.ok(!lastCalls[2]!.result.includes('"saved":true'));
    assert.ok(logs.some((line) => line.includes("拒绝后续 save_script")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：同一轮重复提交时第二次被拒，不重复执行提交", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir);
    const passJson = JSON.stringify({ overall: 0.9, mustFix: false, factual: false, issues: [] });
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "save-initial")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("critique_script", {}, "critique-pass")],
      },
      { content: passJson, finishReason: "stop", toolCalls: [] },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("submit_script", {}, "submit-1"), toolCall("submit_script", {}, "submit-2")],
      },
    ]);

    const transcript = await runScriptStages(ctx, { reply: fake.reply });
    assert.equal(transcript.title, REACT_SCRIPT.title);
    assert.equal(fake.calls.length, 4);
    const trace = JSON.parse(fs.readFileSync(path.join(dir, "_script-trace.json"), "utf-8")) as {
      steps: { calls: { name: string; result: string }[] }[];
    };
    const outputs = trace.steps[2]!.calls;
    assert.equal(outputs.length, 2);
    assert.ok(outputs[0]?.result.includes('"accepted":true'));
    assert.ok(outputs[1]?.result.includes('"locked":true'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：取消审稿后立即中止，不执行同轮后续工具，也不发起下一轮模型调用", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const controller = new AbortController();
    const { ctx, logs } = makeReactCtx(dir, "podcast", controller.signal);
    const altered = { ...REACT_SCRIPT, title: "取消后不该保存" };
    const fake = makeFakeReply(
      [
        {
          content: "",
          finishReason: "tool_calls",
          toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "save-initial")],
        },
        {
          content: "",
          finishReason: "tool_calls",
          toolCalls: [
            toolCall("critique_script", {}, "critique-cancelled"),
            toolCall("save_script", { script: altered }, "save-after-cancel"),
          ],
        },
      ],
      (call) => {
        // 审稿模型的独立调用收到取消信号后中止
        if (call.opts.json) {
          controller.abort();
          throw new DOMException("已取消", "AbortError");
        }
      },
    );

    await assert.rejects(
      () => runScriptStages(ctx, { reply: fake.reply, maxSteps: 8, graceSteps: 0 }),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
    assert.equal(fake.calls.length, 3);
    assert.ok(!logs.some((line) => line.includes("保存第 2 版")));
    assert.ok(!fs.existsSync(path.join(dir, "_transcript.json")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：取消后不发起下一次模型调用，即便上一轮刚通过了审稿", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const controller = new AbortController();
    const { ctx } = makeReactCtx(dir, "podcast", controller.signal);
    const fake = makeFakeReply(
      [
        {
          content: "",
          finishReason: "tool_calls",
          toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "save-initial")],
        },
        {
          content: "",
          finishReason: "tool_calls",
          toolCalls: [toolCall("critique_script", {}, "critique-pass")],
        },
      ],
      (call) => {
        if (call.opts.json) controller.abort();
      },
    );

    await assert.rejects(
      () => runScriptStages(ctx, { reply: fake.reply }),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
    assert.equal(fake.calls.length, 3);
    assert.ok(!fs.existsSync(path.join(dir, "_transcript.json")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：工具在信号已取消后抛错时向上传播，不包装成普通工具异常", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const controller = new AbortController();
    const { ctx } = makeReactCtx(dir, "podcast", controller.signal);
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("critique_script", {}, "critique-cancelled")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "should-not-run")],
      },
    ]);
    // 模型已经返回，但取消发生在审稿开始执行前
    const originalReply = fake.reply;
    let replyCount = 0;
    const reply = async (messages: LlmMessage[], opts: ReplyOptions): Promise<LlmReply> => {
      replyCount += 1;
      const result = await originalReply(messages, opts);
      controller.abort();
      return result;
    };

    await assert.rejects(
      () => runScriptStages(ctx, { reply }),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
    assert.equal(replyCount, 1);
    assert.equal(fake.calls.length, 1);
    assert.ok(!fs.existsSync(path.join(dir, "_transcript.json")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：单段超长原文每次最多返回 8000 字，通过 nextOffset 可完整续读", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    const longParagraph = Array.from({ length: 19000 }, (_, i) => String.fromCharCode(0x4e00 + (i % 600))).join("");
    fs.writeFileSync(path.join(dir, "_html.txt"), longParagraph, "utf-8");
    const { ctx } = makeReactCtx(dir);
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 1 }, "read-1")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 1, offset: 8000 }, "read-2")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 1, offset: 16000 }, "read-3")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("outline", {}, "finish-budget")] },
    ]);

    await assert.rejects(() => runScriptStages(ctx, { reply: fake.reply, maxSteps: 4, graceSteps: 0 }), /写稿未完成/);
    const toolMessages = fake.calls[3]!.messages.filter((message) => message.role === "tool");
    const chunks = toolMessages.map((message) => {
      assert.ok(message.role === "tool");
      return JSON.parse(message.content) as {
        truncated: boolean;
        nextOffset?: number;
        paragraphs: { n: number; text: string }[];
      };
    });
    assert.deepEqual(
      chunks.map((chunk) => chunk.paragraphs[0]?.text.length),
      [8000, 8000, 3000],
    );
    assert.deepEqual(
      chunks.map((chunk) => chunk.nextOffset),
      [8000, 16000, undefined],
    );
    assert.deepEqual(
      chunks.map((chunk) => chunk.truncated),
      [true, true, false],
    );
    assert.equal(chunks.flatMap((chunk) => chunk.paragraphs[0]?.text ?? "").join(""), longParagraph);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：读取多段时下一段装不下剩余预算就停在上一段，next 指向下一段", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    const paragraphs = ["甲".repeat(5000), "乙".repeat(5000)];
    fs.writeFileSync(path.join(dir, "_html.txt"), paragraphs.join("\n\n"), "utf-8");
    const { ctx } = makeReactCtx(dir);
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 2 }, "read-1")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 2, count: 1 }, "read-2")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("outline", {}, "finish-budget")] },
    ]);
    await assert.rejects(() => runScriptStages(ctx, { reply: fake.reply, maxSteps: 3, graceSteps: 0 }), /写稿未完成/);
    const results = fake.calls[2]!.messages.filter((message) => message.role === "tool").map((message) =>
      message.role === "tool" ? JSON.parse(message.content) : null,
    );
    assert.equal(results[0].paragraphs.length, 1);
    assert.equal(results[0].paragraphs[0].text.length, 5000);
    assert.equal(results[0].truncated, true);
    assert.equal(results[0].next, 2);
    assert.equal(results[0].nextOffset, undefined);
    assert.deepEqual(results[1].paragraphs, [{ n: 2, text: "乙".repeat(5000) }]);
    assert.equal(results[1].truncated, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：读取 offset 超过起始段长度时返回参数错误", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir);
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 1, offset: 999 }, "read-bad")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("outline", {}, "finish-budget")] },
    ]);
    await assert.rejects(() => runScriptStages(ctx, { reply: fake.reply, maxSteps: 2, graceSteps: 0 }), /写稿未完成/);
    const output = fake.calls[1]!.messages.find((message) => message.role === "tool");
    assert.ok(output?.role === "tool" && output.content.includes("offset"));
    assert.ok(output?.role === "tool" && output.content.includes("超出"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：脱口秀的提示词和工具规则只允许主讲，不把嘉宾当成追问角色", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir, "talkshow");
    const fake = makeFakeReply([
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("outline", {}, "outline-1")] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("outline", {}, "outline-2")] },
    ]);
    await assert.rejects(() => runScriptStages(ctx, { reply: fake.reply, maxSteps: 2, graceSteps: 0 }), /写稿未完成/);
    const first = fake.calls[0]!;
    const system = first.messages[0]!;
    const user = first.messages[1]!;
    assert.ok(system.role === "system" && user.role === "user");
    assert.ok(system.content.includes("speaker 只能是「小简」"));
    assert.ok(!system.content.includes("speaker 只能是「小简」（主讲）和「老陈」"));
    assert.ok(system.content.includes('"dialogues":[{"speaker":"小简","content":"…"}]'));
    assert.ok(typeof user.content === "string" && user.content.includes("小简 单人第一人称讲述"));
    assert.ok(typeof user.content === "string" && !user.content.includes("老陈 追问"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：审稿明确 factual=false 但 fidelity 过低时，仍提示事实分未达标", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir);
    const lowFidelity = JSON.stringify({
      overall: 0.95,
      mustFix: false,
      factual: false,
      scores: { fidelity: 0.45 },
      issues: ["节奏偏慢"],
    });
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "save-1")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "critique-1")] },
      { content: lowFidelity, finishReason: "stop", toolCalls: [] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "submit-1")] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("outline", {}, "continue-1")] },
    ]);

    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 4, graceSteps: 0 });
    assert.equal(transcript.title, REACT_SCRIPT.title);
    const reviewTool = fake.calls[3]!.messages.filter((message) => message.role === "tool").at(-1);
    const review = JSON.parse(reviewTool!.content);
    assert.equal(review.passed, false);
    assert.equal(review.fidelity, 0.45);
    assert.ok(review.hint.includes("事实"));
    assert.equal(review.threshold, 82);
    const submitTool = fake.calls[4]!.messages.filter((message) => message.role === "tool").at(-1);
    assert.ok(submitTool!.content.includes('"accepted":false'));
    assert.ok(submitTool!.content.includes("审稿未通过"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 审稿 JSON 回复的简写：总分 + 是否通过所需的其他闸门 */
function reviewReply(
  overall: number,
  opts: { mustFix?: boolean; fidelity?: number; factual?: boolean; issues?: string[] } = {},
): LlmReply {
  const body = {
    overall,
    mustFix: opts.mustFix ?? false,
    factual: opts.factual ?? false,
    ...(opts.fidelity !== undefined ? { scores: { fidelity: opts.fidelity } } : {}),
    issues: opts.issues ?? [],
  };
  return { content: JSON.stringify(body), finishReason: "stop", toolCalls: [] };
}

/** 每次改一个不同的标题，保证是「新的干净版本」而不是原样重发 */
const CN_SMALL: Record<number, string> = {
  0: "零",
  1: "一",
  2: "二",
  3: "三",
  4: "四",
  5: "五",
  6: "六",
  7: "七",
  8: "八",
  9: "九",
};
function cleanScript(n: number): RawTranscript {
  return { ...REACT_SCRIPT, title: `干净稿第${CN_SMALL[n % 10] ?? "零"}版` };
}

function saveCall(n: number): LlmReply {
  return {
    content: "",
    finishReason: "tool_calls",
    toolCalls: [toolCall("save_script", { script: cleanScript(n) }, `save-clean-${n}`)],
  };
}

function critiqueCall(id = "critique-clean"): LlmReply {
  return { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, id)] };
}

function submitCall(id = "submit-clean"): LlmReply {
  return { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, id)] };
}

function readTrace(dir: string): {
  accepted: boolean;
  saveCount: number;
  stepsUsed?: number;
  stopReason?: string;
  fallback?: { reason: string; overall: number | null; reviewed: boolean };
  steps: { step: number; finishReason: string; calls: { name: string; args: string; result: string }[] }[];
} {
  return JSON.parse(fs.readFileSync(path.join(dir, "_script-trace.json"), "utf-8"));
}

test("ReAct：审稿连续 3 轮没有更高分就提前停止；有干净稿时按最高分兜底交剧本确认，不烧到步数上限（A）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs, stages } = makeReactCtx(dir);
    const fail = (overall: number, issue = "结尾是总结") =>
      reviewReply(overall, { mustFix: true, fidelity: 0.9, factual: false, issues: [issue] });
    const fake = makeFakeReply([
      saveCall(1),
      critiqueCall("c1"),
      fail(0.69),
      saveCall(2),
      critiqueCall("c2"),
      fail(0.64),
      saveCall(3),
      critiqueCall("c3"),
      fail(0.65),
      saveCall(4),
      critiqueCall("c4"),
      fail(0.63),
      // 不应再有模型调用
      { content: "", finishReason: "stop", toolCalls: [] },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 40, graceSteps: 0 });
    // 4 次审稿模型调用（第 4 次得到 63 分、停滞 3 轮触发停止），仍停在第 8 步不继续烧步数
    assert.equal(fake.calls.filter((c) => c.opts.json).length, 4);
    assert.equal(fake.calls.length, 12);
    // 最高分是第 1 版的 69 分，兜底应挑它而不是最后一版（63 分）或当前最后一稿
    assert.equal(transcript.title, "干净稿第一版");
    assert.ok(fs.existsSync(path.join(dir, "_transcript.json")), "兜底稿应落盘供剧本确认使用");
    assert.equal(stages.get("write"), "done");
    const trace = readTrace(dir);
    assert.equal(trace.stopReason, "review_stalled");
    assert.equal(trace.stepsUsed, 8);
    assert.equal(trace.accepted, false);
    assert.equal(trace.fallback?.reason, "review_stalled");
    assert.equal(trace.fallback?.overall, 69);
    assert.ok(trace.steps.length <= 10);
    const stalled = trace.steps.at(-1)!.calls[0]!;
    assert.ok(stalled.result.includes('"stalled":true'));
    assert.ok(
      logs.some((line) => line.includes("审稿未全过") && line.includes("69 分")),
      logs.join("\n"),
    );
    assert.ok(logs.some((line) => line.includes("待核对审稿意见") && line.includes("结尾是总结")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：审稿先 69 → 64 → 69 仍在停滞 2 轮，下一轮 85 通过照常提交（A）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    // 64 低于历史最高 69；再来一个 69 是持平，不刷新最高分，累计停滞 2
    const fail = (overall: number) =>
      reviewReply(overall, { mustFix: true, fidelity: 0.45, factual: true, issues: ["口径问题"] });
    const fake = makeFakeReply([
      saveCall(1),
      critiqueCall("c1"),
      fail(0.69),
      saveCall(2),
      critiqueCall("c2"),
      fail(0.64),
      saveCall(3),
      critiqueCall("c3"),
      fail(0.69),
      saveCall(4),
      critiqueCall("c4"),
      reviewReply(0.85, { mustFix: false, fidelity: 0.9, factual: false, issues: [] }),
      submitCall("sub"),
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 14, graceSteps: 0 });
    assert.equal(transcript.title, "干净稿第四版");
    assert.equal(fake.calls.filter((c) => c.opts.json).length, 4);
    const trace = readTrace(dir);
    assert.equal(trace.accepted, true);
    assert.equal(trace.stopReason, "submitted");
    assert.ok(logs.some((line) => line.includes("ReAct 提交通过") || line.includes("提交通过")));
    // 第 2 轮未通过时提示累计 2 轮停滞；下一轮 85 通过
    const previewStall = fake.calls.find((c) =>
      c.messages.some((m) => m.role === "tool" && m.content.includes("下一轮再没有提升将停止继续循环")),
    );
    assert.ok(previewStall, "停滞 2 轮时应在审稿结果里提示下一轮可能停止");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：审稿分数高于历史最高就清零停滞计数（69 → 85 未通过仍算进展）（A）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir);
    // 前两轮：62、64 都没提升但有进展；第 3 轮 64 持平（停滞 1），第 4 轮 85 刷新最高分但总分为通过以外的原因未通过（停滞清零），
    // 第 5 轮 85 总量达标后通过提交。若无「新高清零」，第 3~5 轮会累计 3 次停滞而被提前停止。
    const fake = makeFakeReply([
      saveCall(1),
      critiqueCall("c1"),
      reviewReply(0.62, { mustFix: true, issues: ["口径问题"], factual: true, fidelity: 0.45 }),
      saveCall(2),
      critiqueCall("c2"),
      reviewReply(0.64, { mustFix: true, issues: ["口径问题"], factual: true, fidelity: 0.45 }),
      saveCall(3),
      critiqueCall("c3"),
      reviewReply(0.64, { mustFix: true, issues: ["口径问题"], factual: true, fidelity: 0.45 }),
      saveCall(4),
      critiqueCall("c4"),
      // 85 分刷新历史最高（停滞清零），但 mustFix 仍为 true → 未通过
      reviewReply(0.85, { mustFix: true, fidelity: 0.9, factual: false, issues: ["结尾是总结"] }),
      saveCall(5),
      critiqueCall("c5"),
      reviewReply(0.85, { mustFix: false, fidelity: 0.9, factual: false, issues: [] }),
      submitCall("sub"),
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 16, graceSteps: 0 });
    assert.equal(transcript.title, "干净稿第五版");
    const trace = readTrace(dir);
    assert.equal(trace.stopReason, "submitted");
    assert.equal(trace.accepted, true);
    // 审稿模型被调用的次数 = 5
    assert.equal(fake.calls.filter((c) => c.opts.json).length, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：累计 3 版不同的干净稿都不审稿时，下一步只接受 critique_script（B）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const fake = makeFakeReply([
      saveCall(1),
      saveCall(2),
      saveCall(3),
      // 第 4 步：模型还想再小改一版 → 应被拒，只给 critique_script
      saveCall(4),
      critiqueCall("c1"),
      reviewReply(0.9, { fidelity: 0.9 }),
      submitCall("sub"),
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 10, graceSteps: 0 });
    assert.equal(transcript.title, "干净稿第三版");
    const forced = fake.calls[3]!;
    assert.deepEqual(
      forced.opts.tools?.map((t) => t.function.name),
      ["critique_script"],
    );
    assert.ok(
      forced.messages.some(
        (m) =>
          m.role === "user" &&
          typeof m.content === "string" &&
          m.content.includes("累计保存 3 版硬性问题清零的稿子") &&
          m.content.includes("只接受 critique_script"),
      ),
    );
    const rejected = fake.calls[4]!.messages.filter((m) => m.role === "tool").at(-1);
    assert.ok(rejected?.role === "tool" && rejected.content.includes("只接受 critique_script"));
    assert.ok(rejected?.role === "tool" && !rejected.content.includes('"saved":true'));
    assert.ok(
      logs.some((line) => line.includes("累计保存 3 版硬性问题清零") && line.includes("下一步只接受 critique_script")),
    );
    assert.ok(!logs.some((line) => line.includes("连续 3 版硬性问题清零")));
    // 保存 3 版后审稿、提交，生成的仍是第 3 版（第 4 版越权保存没有生效）
    assert.equal(fake.calls.filter((c) => c.opts.json).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：干净稿计数跨过带硬问题的保存不清零，拿到审稿结果才清零（B）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir);
    const badScript: RawTranscript = {
      ...REACT_SCRIPT,
      paragraphs: [
        {
          description: "带硬问题",
          dialogues: [{ speaker: "小简", content: "韩国出版协会调查了121家出版社。（旁白）" }],
        },
      ],
    };
    const fake = makeFakeReply([
      saveCall(1),
      saveCall(2),
      // 第 3 版带硬问题 → 不清零，仍是累计 2 版干净稿
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: badScript }, "save-bad")],
      },
      // 第 4 步：cleanSaves 仍为 2 → 仍是全套工具，允许继续 save；这一步是第 3 版干净稿，触发累计提醒
      saveCall(4),
      // 第 5 步：累计到 3 版干净稿后，工具收窄为 critique_script；审稿后清零
      critiqueCall("c1"),
      reviewReply(0.6, { mustFix: true, issues: ["结尾是总结"], fidelity: 0.9 }),
      saveCall(5),
      critiqueCall("c2"),
      reviewReply(0.9, { fidelity: 0.9 }),
      submitCall("sub"),
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 12, graceSteps: 0 });
    assert.equal(transcript.title, "干净稿第五版");
    // 第 4 步工具仍是全套 6 个
    assert.equal(fake.calls[3]!.opts.tools?.length, 6);
    // 审稿失败后 saveCall(5) 时工具仍是全套（critique 非空、尚未重新审稿）
    assert.equal(fake.calls[6]!.opts.tools?.length, 6);
    const trace = readTrace(dir);
    assert.equal(trace.accepted, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：审稿通过后模型连续 3 次只说话不调工具，宽限步内仍自动提交成稿（C）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const fake = makeFakeReply([
      saveCall(1),
      critiqueCall("c1"),
      reviewReply(0.9, { fidelity: 0.9 }),
      // 收尾阶段：模型连续只回文字，不调用 submit_script
      { content: "我已经写完了。", finishReason: "stop", toolCalls: [] },
      { content: "我觉得可以提交了。", finishReason: "stop", toolCalls: [] },
      { content: "提交吧。", finishReason: "stop", toolCalls: [] },
      { content: "这次真的不调工具。", finishReason: "stop", toolCalls: [] },
      { content: "再多一条备用。", finishReason: "stop", toolCalls: [] },
      { content: "最后一条备用。", finishReason: "stop", toolCalls: [] },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 4, graceSteps: 3 });
    // 审稿通过后只允许 submit_script
    assert.deepEqual(
      fake.calls[3]!.opts.tools?.map((t) => t.function.name),
      ["submit_script"],
    );
    // 收尾 4 步都只回文字，宽限步耗尽后自动提交
    for (const i of [4, 5, 6]) {
      const last = fake.calls[i]!.messages.filter((m) => m.role === "user").at(-1);
      assert.ok(last?.role === "user" && typeof last.content === "string" && last.content.includes("submit_script"));
    }
    assert.equal(transcript.title, "干净稿第一版");
    assert.ok(fs.existsSync(path.join(dir, "_transcript.json")));
    const trace = readTrace(dir);
    assert.equal(trace.accepted, true);
    assert.equal(trace.stopReason, "submitted");
    assert.ok(
      logs.some((line) => line.includes("自动提交")),
      logs.join("\n"),
    );
    assert.ok(!logs.some((line) => line.includes("写稿未完成")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：主步数用尽但审稿已通过且稿子干净时，下一个宽限步模型只说话也会自动提交（C）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const fake = makeFakeReply([
      saveCall(1),
      critiqueCall("c1"),
      reviewReply(0.9, { fidelity: 0.9 }),
      { content: "不带工具就被停也行。", finishReason: "stop", toolCalls: [] },
      { content: "备用一条。", finishReason: "stop", toolCalls: [] },
    ]);
    // 审稿发生在第 3 步：第 2 次模型调用是审稿模型，第 3 步是 submit；这里用 grace 步走完自动提交
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 3, graceSteps: 1 });
    assert.equal(transcript.title, "干净稿第一版");
    assert.equal(fake.calls.length, 5);
    const trace = readTrace(dir);
    assert.equal(trace.accepted, true);
    assert.equal(trace.stopReason, "submitted");
    assert.ok(logs.some((line) => line.includes("自动提交")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：同一轮里 critique_script 后紧跟 save_script 时实时判定为收尾阶段，越权保存被拒且审稿不作废（D）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const altered = { ...REACT_SCRIPT, title: "审稿通过后同轮想改的标题" };
    const fake = makeFakeReply([
      saveCall(1),
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [
          toolCall("critique_script", {}, "critique-same-step"),
          toolCall("save_script", { script: altered }, "save-same-step"),
        ],
      },
      reviewReply(0.9, { fidelity: 0.9 }),
      submitCall("sub"),
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 8, graceSteps: 0 });
    assert.equal(transcript.title, "干净稿第一版");
    // 同一轮的第二次工具调用结果：save_script 被按 finishing 守卫拒绝
    const sameStep = fake.calls[3]!.messages.filter((m) => m.role === "tool");
    const lastTool = sameStep.at(-1)!;
    assert.ok(lastTool.role === "tool" && lastTool.content.includes("只能调用 submit_script"));
    assert.ok(lastTool.role === "tool" && !lastTool.content.includes('"saved":true'));
    // 审稿模型只调了一次
    assert.equal(fake.calls.filter((c) => c.opts.json).length, 1);
    // 下一步收窄为只有 submit_script，提交后落盘的是通过审稿的原版
    assert.deepEqual(
      fake.calls[3]!.opts.tools?.map((t) => t.function.name),
      ["submit_script"],
    );
    assert.ok(logs.some((line) => line.includes("收尾阶段拒绝 save_script")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：同一轮里 save_script 后紧跟 critique_script 时实时判定为干净稿待审稿，保存后立刻可审（D）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir);
    const fake = makeFakeReply([
      // 先保存一版干净稿（cleanSaves=1），再在同一轮里改稿：save 成功后 critique 必须能立刻执行
      saveCall(1),
      saveCall(2),
      saveCall(3),
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [
          toolCall("save_script", { script: cleanScript(4) }, "save-4"),
          toolCall("critique_script", {}, "critique-4"),
        ],
      },
      reviewReply(0.9, { fidelity: 0.9 }),
      submitCall("sub"),
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 10, graceSteps: 0 });
    assert.equal(transcript.title, "干净稿第三版");
    // 第 4 步开始前已经强制 critique_script，save_script 应被拒；同轮 critique 继续执行且审稿通过
    const forcedStep = fake.calls[3]!;
    assert.deepEqual(
      forcedStep.opts.tools?.map((t) => t.function.name),
      ["critique_script"],
    );
    const sameStepTools = fake.calls[5]!.messages.filter((m) => m.role === "tool");
    // 第 5 次调用时同轮的 save 被拒、critique 通过两个工具结果都在
    assert.ok(sameStepTools.length >= 4);
    const saveRejected = sameStepTools.find((m) => m.tool_call_id === "save-4")!;
    assert.ok(saveRejected.role === "tool" && saveRejected.content.includes("只接受 critique_script"));
    assert.ok(saveRejected.role === "tool" && !saveRejected.content.includes('"saved":true'));
    // critique 在 cleanSaves 仍为 3（前三次保存）的状态下执行；保存被拒所以仍是第 3 版
    assert.deepEqual(
      fake.calls[5]!.opts.tools?.map((t) => t.function.name),
      ["submit_script"],
    );
    const trace = readTrace(dir);
    assert.equal(trace.saveCount, 3);
    assert.equal(fake.calls.filter((c) => c.opts.json).length, 1);
    assert.equal(trace.accepted, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：同一版连续审稿走缓存，不再调审稿模型；审稿通过后仍缓存返回并提示直接提交（E）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const fake = makeFakeReply([
      saveCall(1),
      critiqueCall("critique-first"),
      // 唯一一次真正的审稿调用：未通过，于是能进入缓存分支
      reviewReply(0.65, { mustFix: true, fidelity: 0.9, issues: ["结尾是总结"] }),
      // 同一版再调一次 critique_script → 缓存，不能再调审稿模型
      critiqueCall("critique-cached"),
      // 改稿后再审通过、提交
      saveCall(2),
      critiqueCall("critique-new"),
      reviewReply(0.9, { fidelity: 0.9 }),
      submitCall("sub"),
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 10, graceSteps: 0 });
    assert.equal(transcript.title, "干净稿第二版");
    assert.equal(fake.calls.filter((c) => c.opts.json).length, 2, "同一版只调用一次审稿模型，改稿后才会再调");
    const cached = fake.calls[4]!.messages.filter((m) => m.role === "tool").at(-1);
    assert.ok(cached?.role === "tool");
    const result = JSON.parse(cached.content) as { cached?: boolean; passed: boolean; overall: number };
    assert.equal(result.cached, true);
    assert.equal(result.passed, false);
    assert.equal(result.overall, 65);
    assert.ok(cached.content.includes("已经审过") && cached.content.includes("改了稿再 save_script 后重审"));
    assert.ok(
      logs.some((line) => line.includes("复用上次审稿结果")),
      logs.join("\n"),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：模型调用中途抛错时，已执行步骤的轨迹仍落盘，不写半成品剧本、不记录取消（F）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const fake = makeFakeReply([saveCall(1), critiqueCall("critique-fail")]);
    const boom = new Error("upstream 502");
    const reply = async (messages: LlmMessage[], opts: ReplyOptions): Promise<LlmReply> => {
      if (opts.json || fake.calls.length >= 2) throw boom;
      return fake.reply(messages, opts);
    };
    await assert.rejects(
      () => runScriptStages(ctx, { reply, maxSteps: 6, graceSteps: 0 }),
      (error: unknown) => error === boom,
    );
    // 轨迹必须落盘，保留失败前已完成的保存步骤；但不写 _transcript.json，也不把失败记成取消
    assert.ok(fs.existsSync(path.join(dir, "_script-trace.json")), "异常时也应落盘轨迹");
    const trace = readTrace(dir);
    assert.equal(trace.accepted, false);
    assert.notEqual(trace.stopReason, "aborted");
    assert.ok(trace.steps.length >= 1);
    assert.equal(trace.steps[0]!.calls[0]!.name, "save_script");
    assert.ok(!fs.existsSync(path.join(dir, "_transcript.json")), "没有通过审稿就不写剧本");
    assert.ok(
      logs.some((line) => line.includes("写稿调用失败")),
      logs.join("\n"),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：取消时轨迹也落盘并记录 aborted，不自动提交已审过的干净稿（F）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const controller = new AbortController();
    const { ctx } = makeReactCtx(dir, "podcast", controller.signal);
    const fake = makeFakeReply(
      [saveCall(1), critiqueCall("critique-cancel"), reviewReply(0.9, { fidelity: 0.9 })],
      (call) => {
        if (call.opts.json) {
          controller.abort();
          throw new DOMException("已取消", "AbortError");
        }
      },
    );
    await assert.rejects(
      () => runScriptStages(ctx, { reply: fake.reply, maxSteps: 6, graceSteps: 2 }),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
    assert.ok(fs.existsSync(path.join(dir, "_script-trace.json")), "取消时也应落盘轨迹");
    const trace = readTrace(dir);
    assert.equal(trace.stopReason, "aborted");
    assert.equal(trace.accepted, false);
    assert.ok(!fs.existsSync(path.join(dir, "_transcript.json")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：模型连续 3 次不调工具提前停止时，报实际用掉的步数而不是步数上限（G）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const fake = makeFakeReply([
      { content: "我不想调工具。", finishReason: "stop", toolCalls: [] },
      { content: "还是不调。", finishReason: "stop", toolCalls: [] },
      { content: "真不调。", finishReason: "stop", toolCalls: [] },
    ]);
    await assert.rejects(
      () => runScriptStages(ctx, { reply: fake.reply, maxSteps: 40, graceSteps: 0 }),
      /连续 3 次没有调用工具，在第 3 步提前停止/,
    );
    const trace = readTrace(dir);
    assert.equal(trace.stopReason, "idle");
    assert.equal(trace.stepsUsed, 3);
    assert.equal(trace.accepted, false);
    assert.ok(
      logs.some((line) => line.includes("第 3 步提前停止")),
      logs.join("\n"),
    );
    assert.ok(!logs.some((line) => line.includes("40 步内")), "不应把早停误报成 40 步内");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：步数用尽但审稿未通过时，轨迹报真实上限，并兜底交干净稿进确认页而不是丢弃（G/C 边界）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir);
    const fake = makeFakeReply([
      saveCall(1),
      critiqueCall("c1"),
      reviewReply(0.65, { mustFix: true, issues: ["结尾是总结"], fidelity: 0.9 }),
      // 步数上限前模型还想继续申诉：不应再被调用
      { content: "", finishReason: "stop", toolCalls: [] },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 3, graceSteps: 0 });
    assert.equal(transcript.title, "干净稿第一版");
    assert.equal(fake.calls.length, 4);
    const trace = readTrace(dir);
    assert.equal(trace.stopReason, "step_limit");
    assert.equal(trace.stepsUsed, 3);
    assert.equal(trace.accepted, false);
    assert.equal(trace.fallback?.reason, "step_limit");
    assert.equal(trace.fallback?.overall, 65);
    assert.ok(fs.existsSync(path.join(dir, "_transcript.json")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ——— ReAct：上下文预算裁剪 ——— */

/** 断言 assistant tool_calls 与 tool 结果在消息序列里一一配对，不存在孤立的任何一方 */
function assertToolPairs(messages: LlmMessage[]): void {
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant") {
      assert.equal(pending.size, 0, "上一条 assistant 的 tool_calls 还未全部回填 tool 结果");
      for (const call of message.tool_calls ?? []) pending.add(call.id);
    } else if (message.role === "tool") {
      assert.ok(pending.has(message.tool_call_id), `tool 结果 ${message.tool_call_id} 没有对应的 assistant tool_calls`);
      pending.delete(message.tool_call_id);
    } else {
      assert.equal(pending.size, 0, "tool_calls 与 tool 结果之间不能插入其他消息");
    }
  }
  assert.equal(pending.size, 0, "存在没有结果的 tool_calls");
}

function reactContextHead(): LlmMessage[] {
  return [
    { role: "system", content: "system prompt" },
    { role: "user", content: "write the script" },
  ];
}

/** 一轮标准工具调用：assistant 发起若干 tool_calls，紧跟全部对应的 tool 结果 */
function reactToolTurn(ids: string[], result = "ok"): LlmMessage[] {
  return [
    { role: "assistant", content: "", tool_calls: ids.map((id) => toolCall("outline", {}, id)) },
    ...ids.map((id): LlmMessage => ({ role: "tool", tool_call_id: id, content: `${id}:${result}` })),
  ];
}

test("ReAct 上下文裁剪：未超预算时原样返回，不加省略提示", () => {
  const messages: LlmMessage[] = [...reactContextHead(), ...reactToolTurn(["call-1"], "x".repeat(4000))];
  const bytes = Buffer.byteLength(JSON.stringify(messages), "utf-8");
  const fit = fitReactContext(messages, 160 * 1024);
  assert.equal(fit.trimmedTurns, 0);
  assert.equal(fit.messages, messages);
  assert.equal(fit.bytes, bytes);
  assert.ok(fit.bytes < 160 * 1024);
  assert.ok(!JSON.stringify(fit.messages).includes("[context-trimmed]"));
  assertToolPairs(fit.messages);
});

test("ReAct 上下文裁剪：超预算丢最旧完整轮，保留 system/初始 user/最近消息且不拆开 tool 对", () => {
  const head = reactContextHead();
  const oldest = reactToolTurn(["old-a", "old-b"], "A".repeat(3000));
  const middle = reactToolTurn(["mid-1"], "M".repeat(100));
  const newest = reactToolTurn(["new-1"], "N".repeat(20));
  const messages = [...head, ...oldest, ...middle, ...newest];
  const fit = fitReactContext(messages, 1500);
  assert.equal(fit.trimmedTurns, 1);
  assert.equal(fit.messages.length, 2 + 1 + middle.length + newest.length);
  assert.deepEqual(fit.messages.slice(0, 2), head);
  const note = fit.messages[2];
  assert.ok(
    note && note.role === "system" && note.content.includes("1 earlier turn(s) were omitted"),
    "应插入省略提示",
  );
  // 最旧一轮的 assistant 两个 tool_calls 连同两个 tool 结果整组消失
  assert.ok(!JSON.stringify(fit.messages).includes("old-a"));
  assert.ok(!JSON.stringify(fit.messages).includes("old-b"));
  // 中间一轮与最近一轮都完整保留
  assert.deepEqual(fit.messages.slice(3, 3 + middle.length), middle);
  assert.deepEqual(fit.messages.slice(3 + middle.length), newest);
  assertToolPairs(fit.messages);
  assert.ok(Buffer.byteLength(JSON.stringify(fit.messages), "utf-8") <= 1500, "丢一轮后应落到预算内");
  // 纯函数：不改动入参
  assert.equal(messages.length, head.length + oldest.length + middle.length + newest.length);
  assert.ok(JSON.stringify(messages).includes("old-a"));
});

test("ReAct 上下文裁剪：user 提醒与后面的 assistant 回复同组，要么一起留要么一起丢", () => {
  const head = reactContextHead();
  const oldest = reactToolTurn(["old-1"], "A".repeat(3000));
  const reminded: LlmMessage[] = [
    { role: "user", content: "reminder: keep going" },
    ...reactToolTurn(["follow-1"], "B".repeat(100)),
  ];
  const newest = reactToolTurn(["new-1"], "N".repeat(10));
  const messages = [...head, ...oldest, ...reminded, ...newest];
  // 预算只够丢最旧一轮：提醒和它后面的 assistant 回复原样保留
  const keep = fitReactContext(messages, 1500);
  assert.equal(keep.trimmedTurns, 1);
  assert.ok(JSON.stringify(keep.messages).includes("reminder: keep going"));
  assert.ok(JSON.stringify(keep.messages).includes("follow-1"));
  assertToolPairs(keep.messages);
  // 预算只够留最近一轮：提醒随它后面的 assistant 回复一起丢掉，不残留孤立的提醒
  const drop = fitReactContext(messages, 400);
  assert.equal(drop.trimmedTurns, 2);
  assert.ok(!JSON.stringify(drop.messages).includes("reminder: keep going"));
  assert.ok(!JSON.stringify(drop.messages).includes("follow-1"));
  assert.deepEqual(drop.messages.slice(3), newest);
  const note = drop.messages[2];
  assert.ok(note && note.role === "system" && note.content.includes("2 earlier turn(s) were omitted"));
  assertToolPairs(drop.messages);
});

test("ReAct 上下文裁剪：最近一轮与当前待处理消息永不丢弃，即使单独超出预算", () => {
  const head = reactContextHead();
  const recent = reactToolTurn(["recent-1"], "R".repeat(2000));
  const pending: LlmMessage = { role: "user", content: "current nudge: submit now" };
  const messages = [...head, ...reactToolTurn(["old-1"], "O".repeat(2000)), ...recent, pending];
  const fit = fitReactContext(messages, 100);
  assert.equal(fit.trimmedTurns, 1);
  assert.deepEqual(fit.messages.slice(0, 2), head);
  assert.deepEqual(fit.messages.slice(3), [...recent, pending]);
  assert.equal(fit.messages.at(-1), pending);
  assert.ok(Buffer.byteLength(JSON.stringify(fit.messages), "utf-8") > 100, "最近一轮超预算也必须保留");
  assertToolPairs(fit.messages);
  // 只有一轮时没有可丢的旧轮次：原样返回
  const only = [...head, ...recent];
  const fitOnly = fitReactContext(only, 100);
  assert.equal(fitOnly.trimmedTurns, 0);
  assert.equal(fitOnly.messages, only);
});

test("ReAct 上下文裁剪：最旧轮次的 tool_calls 没有对应结果时不裁剪，绝不制造孤立消息", () => {
  const head = reactContextHead();
  const dangling: LlmMessage[] = [
    { role: "assistant", content: "", tool_calls: [toolCall("outline", {}, "dangling-1")] },
  ];
  const messages = [
    ...head,
    ...dangling,
    ...reactToolTurn(["old-1"], "O".repeat(2000)),
    ...reactToolTurn(["new-1"], "N".repeat(10)),
  ];
  const fit = fitReactContext(messages, 200);
  assert.equal(fit.trimmedTurns, 0);
  assert.equal(fit.messages, messages);
  assert.ok(JSON.stringify(fit.messages).includes("dangling-1"));
});

test("ReAct 上下文裁剪：再次裁剪只保留一条省略提示，并累计已省略的轮数", () => {
  const head = reactContextHead();
  const messages = [
    ...head,
    ...reactToolTurn(["a-1"], "x".repeat(1000)),
    ...reactToolTurn(["b-1"], "x".repeat(1000)),
    ...reactToolTurn(["c-1"], "x".repeat(1000)),
    ...reactToolTurn(["d-1"], "x".repeat(10)),
  ];
  const first = fitReactContext(messages, 3500);
  assert.equal(first.trimmedTurns, 1);
  const second = fitReactContext(first.messages, 1200);
  assert.equal(second.trimmedTurns, 2);
  const notes = second.messages.filter((m) => m.role === "system" && m.content.startsWith("[context-trimmed]"));
  assert.equal(notes.length, 1, "省略提示只能有一条");
  const note = notes[0];
  assert.ok(note && note.role === "system" && note.content.includes("3 earlier turn(s) were omitted"));
  assert.ok(!JSON.stringify(second.messages).includes("b-1"));
  assert.ok(!JSON.stringify(second.messages).includes("c-1"));
  assert.ok(JSON.stringify(second.messages).includes("d-1"));
  assertToolPairs(second.messages);
});

test("ReAct 上下文预算：SHORTDECK_SCRIPT_CONTEXT_KB 默认 160 KB、允许 32~4096 KB，非法值回退默认", () => {
  const DEFAULT = 160 * 1024;
  for (const bad of [undefined, null, "", "not-a-number", "0", "-64", "31", "31.9", "4097", "Infinity"]) {
    assert.equal(scriptContextBudgetBytes(bad), DEFAULT, `非法值 ${String(bad)} 应回退 160 KB`);
  }
  assert.equal(scriptContextBudgetBytes("32"), 32 * 1024);
  assert.equal(scriptContextBudgetBytes("160"), 160 * 1024);
  assert.equal(scriptContextBudgetBytes("4096"), 4096 * 1024);
  assert.equal(scriptContextBudgetBytes(256), 256 * 1024);
  // fitReactContext 收到非正/非法字节预算时同样回退默认 160 KB
  const small = [...reactContextHead(), ...reactToolTurn(["only-1"], "x".repeat(20))];
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const fit = fitReactContext(small, bad);
    assert.equal(fit.trimmedTurns, 0);
    assert.equal(fit.messages, small);
  }
});

test("ReAct：ScriptRunOptions.budgetBytes 注入小预算，每步调用前裁剪并保留工具对、写日志与 trace.context", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const passJson = JSON.stringify({ overall: 0.9, mustFix: false, factual: false, issues: [] });
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [
          toolCall("outline", {}, "outline-1"),
          toolCall("read_paragraphs", { start: 1, count: 10 }, "read-1"),
        ],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: REACT_SCRIPT }, "save-1")],
      },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "critique-1")] },
      { content: passJson, finishReason: "stop", toolCalls: [] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "submit-1")] },
    ]);
    const budgetBytes = 6 * 1024;
    const transcript = await runScriptStages(ctx, { reply: fake.reply, budgetBytes });
    assert.equal(transcript.title, REACT_SCRIPT.title);
    for (const call of fake.calls) assertToolPairs(call.messages);
    const outer = fake.calls.filter((call) => !call.opts.json);
    assert.equal(outer.length, 4);
    const head = outer[0]!.messages.slice(0, 2);
    assert.equal(head.length, 2);
    for (const call of outer) {
      assert.deepEqual(call.messages.slice(0, 2), head, "system 与初始 user 永远保留且不变");
    }
    // 前两步还没有可丢的完整轮次：不裁剪
    assert.equal(outer[0]!.messages.length, 2);
    assert.ok(!JSON.stringify(outer[1]!.messages).includes("[context-trimmed]"));
    // 第 3 步起超预算：省略提示插在第 2 条之后，最旧的 outline/read 轮整组丢弃
    const trimmed = outer[2]!.messages;
    assert.equal(trimmed[2]?.role, "system");
    assert.ok(trimmed[2]?.role === "system" && trimmed[2].content.includes("1 earlier turn(s) were omitted"));
    assert.ok(!JSON.stringify(trimmed).includes("outline-1"));
    assert.ok(!JSON.stringify(trimmed).includes("read-1"));
    assert.ok(JSON.stringify(trimmed).includes("save-1"), "最近一轮 save_script 的工具对完整保留");
    // 最后一步再裁一次：保留最近一轮 critique 的工具对，省略轮数累计为 2
    const last = outer[3]!.messages;
    assert.ok(last[2]?.role === "system" && last[2].content.includes("2 earlier turn(s) were omitted"));
    assert.ok(!JSON.stringify(last).includes("save-1"));
    assert.ok(JSON.stringify(last).includes("critique-1"));
    // 日志：每次触发裁剪都记录 reactContextTrim
    const trims = logs.filter((line) => line.includes("超过预算"));
    assert.equal(trims.length, 2, logs.join("\n"));
    assert.ok(trims.some((line) => line.includes("第 3 步")));
    assert.ok(trims.some((line) => line.includes("第 4 步")));
    assert.ok(trims.every((line) => line.includes("预算 6 KB") && line.includes("轮对话")));
    // trace.context 字段
    const trace = JSON.parse(fs.readFileSync(path.join(dir, "_script-trace.json"), "utf-8")) as {
      accepted: boolean;
      context: { trimmedTurns: number; peakBytes: number; lastTrimmedTurns: number };
    };
    assert.equal(trace.accepted, true);
    assert.deepEqual(Object.keys(trace.context).sort(), ["lastTrimmedTurns", "peakBytes", "trimmedTurns"]);
    assert.equal(trace.context.trimmedTurns, 2);
    assert.equal(trace.context.lastTrimmedTurns, 1);
    assert.ok(trace.context.peakBytes > budgetBytes, `peakBytes=${trace.context.peakBytes}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：SHORTDECK_SCRIPT_CONTEXT_KB 环境变量生效（40 KB 预算触发裁剪）", async () => {
  const oldEnv = process.env.SHORTDECK_SCRIPT_CONTEXT_KB;
  process.env.SHORTDECK_SCRIPT_CONTEXT_KB = "40";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    // 前 3 段保留 REACT_SCRIPT 里的数字，后面加厚原文，让每次 read_paragraphs 的返回都很大
    const bigArticle = [
      REACT_ARTICLE,
      ...Array.from({ length: 27 }, (_, i) => `第${i + 4}段：${"原文内容".repeat(80)}。`),
    ].join("\n\n");
    fs.writeFileSync(path.join(dir, "_html.txt"), bigArticle, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 40 }, "read-a")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 40 }, "read-b")],
      },
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("read_paragraphs", { start: 1, count: 40 }, "read-c")],
      },
      saveCall(1),
      critiqueCall("critique-env"),
      reviewReply(0.9, { fidelity: 0.9 }),
      submitCall("submit-env"),
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply });
    assert.equal(transcript.title, "干净稿第一版");
    const outer = fake.calls.filter((call) => !call.opts.json);
    const head = outer[0]!.messages.slice(0, 2);
    for (const call of outer) {
      assert.deepEqual(call.messages.slice(0, 2), head);
    }
    for (const call of fake.calls) assertToolPairs(call.messages);
    assert.ok(
      logs.some((line) => line.includes("超过预算 40 KB")),
      logs.join("\n"),
    );
    const trimmedCall = outer.find((call) => JSON.stringify(call.messages).includes("[context-trimmed]"));
    assert.ok(trimmedCall, "应有带省略提示的模型调用");
    // 裁剪发生在调用之前：第一次触发时最近一轮是 read-b，最旧的 read-a 整轮丢弃
    assert.ok(!JSON.stringify(trimmedCall.messages).includes("read-a"), "最旧的 read-a 轮应被丢弃");
    assert.ok(JSON.stringify(trimmedCall.messages).includes("read-b"), "最近一轮 read-b 应保留");
    // 到最后一个外调用时，read-c 是最近一轮且保留，read-a 仍不在
    const lastOuter = outer.at(-1)!;
    assert.ok(JSON.stringify(lastOuter.messages).includes("read-c"));
    assert.ok(!JSON.stringify(lastOuter.messages).includes("read-a"));
    const trace = readTrace(dir);
    assert.equal(trace.accepted, true);
    const context = (trace as unknown as { context: { trimmedTurns: number; peakBytes: number } }).context;
    assert.ok(context.trimmedTurns >= 1);
    assert.ok(context.peakBytes > 40 * 1024, `peakBytes=${context.peakBytes}`);
  } finally {
    if (oldEnv === undefined) delete process.env.SHORTDECK_SCRIPT_CONTEXT_KB;
    else process.env.SHORTDECK_SCRIPT_CONTEXT_KB = oldEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ——— 字幕超宽拆句建议与审稿未全过兜底（回归） ——— */

test("字幕超宽：长句只有一个逗号时给出可直接照抄的句号断句位置，照改后校验清零", () => {
  const limits = subtitleCueLimits(1080);
  assert.equal(limits.twoLineLimit, 34);
  const stuckLine = "当AI生成内容的能力不断冲击我的职业，我每天最重要的事，就是反复问自己这八个字。";
  const script: RawTranscript = {
    title: "短标题",
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: stuckLine }] }],
  };
  const issues = scriptCueIssues(script, limits);
  assert.equal(issues.length, 1);
  assert.ok(issues[0]!.includes("可直接照抄的改法"), issues[0] ?? "");

  // 按建议把那个逗号改成句号后，必须真的能过 scriptCueIssues（含 splitContent 的 minLength 并句规则）
  const fixedLine = stuckLine.replace("职业，", "职业。");
  const fixed: RawTranscript = {
    ...script,
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: fixedLine }] }],
  };
  assert.deepEqual(scriptCueIssues(fixed, limits), []);
  // 不能建议「只加逗号」这种不会拆字幕的改法
  assert.ok(!issues[0]!.includes("在「。！？；」处拆成两句"));
});

test("字幕超宽：完全没有断点的一句给出明确规则，不误导去句号位置拆", () => {
  const limits = subtitleCueLimits(1080);
  const longLine = "一".repeat(40) + "。";
  const script: RawTranscript = {
    title: "短标题",
    paragraphs: [{ description: "", dialogues: [{ speaker: "小简", content: longLine }] }],
  };
  const issues = scriptCueIssues(script, limits);
  assert.equal(issues.length, 1);
  assert.ok(issues[0]!.includes("每半句至少 10 字"));
  assert.ok(issues[0]!.includes("只加逗号不会拆成两条字幕"));
});

test("buildCriticInput：传 previousReview 时带上上轮分数与 issues，不传则不带该字段", () => {
  const script = makeScript(1, 2);
  const prev = { overall: 0.68, fidelity: 0.45, mustFix: true, factual: true, issues: ["第5段场景原文没有"] };
  const withPrev = JSON.parse(buildCriticInput("talkshow", ["小简"], ARTICLE, script, prev));
  assert.equal(withPrev.previousReview.overall, 68);
  assert.equal(withPrev.previousReview.fidelity, 0.45);
  assert.deepEqual(withPrev.previousReview.issues, ["第5段场景原文没有"]);

  const noPrev = JSON.parse(buildCriticInput("talkshow", ["小简"], ARTICLE, script));
  assert.ok(!("previousReview" in noPrev));
});

test("ReAct：第二轮审稿把上一轮审稿意见作为 previousReview 传给审稿模型，减少打地鼠", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx } = makeReactCtx(dir);
    const fake = makeFakeReply([
      saveCall(1),
      critiqueCall("c1"),
      reviewReply(0.68, {
        mustFix: true,
        fidelity: 0.45,
        factual: true,
        issues: ["第1段「巴菲特去世那天早上」时间口径错"],
      }),
      saveCall(2),
      critiqueCall("c2"),
      reviewReply(0.9, { mustFix: false, fidelity: 0.9, factual: false, issues: [] }),
      submitCall("sub"),
    ]);
    await runScriptStages(ctx, { reply: fake.reply });
    const criticCalls = fake.calls.filter((c) => c.opts.json);
    assert.equal(criticCalls.length, 2);
    const firstInput = JSON.parse(String(criticCalls[0]!.messages[1]!.content));
    assert.ok(!("previousReview" in firstInput));
    const secondInput = JSON.parse(String(criticCalls[1]!.messages[1]!.content));
    assert.equal(secondInput.previousReview.overall, 68);
    assert.deepEqual(secondInput.previousReview.issues, ["第1段「巴菲特去世那天早上」时间口径错"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ReAct：兜底只挑硬性校验干净的稿子，最后一版带字幕硬问题也不能盖过前面的干净稿", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-react-"));
  try {
    fs.writeFileSync(path.join(dir, "_html.txt"), REACT_ARTICLE, "utf-8");
    const { ctx, logs } = makeReactCtx(dir);
    const dirty: RawTranscript = {
      ...cleanScript(2),
      title: "带硬问题的最后一版",
      paragraphs: [
        {
          description: "长字幕段",
          dialogues: [{ speaker: "小简", content: "一".repeat(40) + "。" }],
        },
      ],
    };
    const fake = makeFakeReply([
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: cleanScript(1) }, "s1")],
      },
      critiqueCall("c1"),
      reviewReply(0.71, { mustFix: true, issues: ["限定语丢了"] }),
      {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [toolCall("save_script", { script: dirty }, "s2-dirty")],
      },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply, maxSteps: 3, graceSteps: 0 });
    assert.equal(transcript.title, cleanScript(1).title);
    assert.ok(!logs.some((line) => line.includes("写稿未完成")));
    const trace = readTrace(dir);
    assert.equal(trace.fallback?.overall, 71);
    assert.equal(trace.stopReason, "step_limit");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
