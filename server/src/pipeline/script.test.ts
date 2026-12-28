import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { RawTranscript, TaskContext } from "../types.js";
import type { LlmMessage, LlmReply, ReplyOptions } from "../services/llm.js";
import {
  buildCriticInput,
  critiquePassed,
  factCertaintyIssues,
  factNumberIssues,
  hasFactualIssue,
  needsRepair,
  normalizeRaw,
  parseCritique,
  runScriptStages,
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

function makeFakeReply(queue: LlmReply[]): {
  reply: (m: LlmMessage[], o: ReplyOptions) => Promise<LlmReply>;
  calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
  const reply = async (messages: LlmMessage[], opts: ReplyOptions): Promise<LlmReply> => {
    const next = queue.shift();
    calls.push({ messages: [...messages], opts, reply: next ?? { content: "", toolCalls: [], finishReason: "stop" } });
    if (!next) throw new Error("fake model ran out of replies");
    return next;
  };
  return { reply, calls };
}

function makeReactCtx(workspace: string): { ctx: TaskContext; logs: string[]; stages: Map<string, string> } {
  const logs: string[] = [];
  const stages = new Map<string, string>();
  const ctx = {
    input: "https://example.com/article",
    options: {
      promptSource: "podcast",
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
    signal: new AbortController().signal,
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
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("critique_script", {}, "critique-2")] },
      { content: passJson, finishReason: "stop", toolCalls: [] },
      { content: "", finishReason: "tool_calls", toolCalls: [toolCall("submit_script", {}, "submit-2")] },
    ]);
    const transcript = await runScriptStages(ctx, { reply: fake.reply });
    assert.equal(transcript.title, REACT_SCRIPT.title);
    // 第一次 submit 的返回应是拒绝，并带审稿 issues
    const calls = fake.calls;
    // 第一次提交被拒后模型继续改稿：从「第一次提交之后的那次调用」里能看到 submit 的工具回填
    const afterFirstSubmit = calls[4]!;
    const toolMsgs = afterFirstSubmit.messages.filter((m) => m.role === "tool");
    const lastTool = toolMsgs[toolMsgs.length - 1]!;
    assert.ok(lastTool.role === "tool" && lastTool.content.includes('"accepted":false'));
    assert.ok(lastTool.role === "tool" && lastTool.content.includes("结尾是总结"));
    // 第二次审稿通过后，下一次调用才收窄为只剩 submit_script
    const narrowed = calls[6]!;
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
