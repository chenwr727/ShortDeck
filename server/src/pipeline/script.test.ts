import assert from "node:assert/strict";
import test from "node:test";
import type { RawTranscript } from "../types.js";
import {
  buildCriticInput,
  buildRepairInput,
  factCertaintyIssues,
  factNumberIssues,
  hasFactualIssue,
  needsRepair,
  reviewRegressed,
  normalizeRaw,
  parseCritique,
  parsePlan,
  scriptIssues,
  scriptRules,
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

/* ——— 事实基准：审稿和返修都要看到原文，而不是只对着可能写错的草稿 ——— */

const ARTICLE = [
  "韩国出版协会 12 月 23 日发布摸底调查，121 家受访韩国出版社中，28 家（23.1%）近三年收到过陌生买家的批量买书单，专业与学术类出版社高达 55.6%。",
  "但收到大单的 28 家出版社仍有 78.6% 出了货，部分单子由大型批发商直接下达。一家开业超 50 年的出版社社长说，不供货就可能被批发商标成缺货，很难拒绝。",
  "韩国最大图书批发商 Woongjin Booxen 10 月刚因瞒着出版社供书 Anthropic 公开道歉，近期又找中小出版社签新的 AI 训练供书合同。",
  "航运记录保守统计共 31 批、约 851 吨。其中韩国 Woongjin Booxen 占 165.7 吨（约 41.4 万册）。",
].join("\n");

test("审稿输入带原文、草稿和待审剧本，三者各有位置", () => {
  const script = { ...makeScript(1, 1), title: "标题" };
  const input = JSON.parse(buildCriticInput("podcast", ["小简", "老陈"], ARTICLE, "小简：草稿正文", script));
  assert.equal(input.style, "podcast");
  assert.deepEqual(input.speakers, ["小简", "老陈"]);
  assert.equal(input.source, ARTICLE);
  assert.equal(input.draft, "小简：草稿正文");
  assert.deepEqual(input.script, script);
});

test("返修输入同样带原文，不再只有 draft 一个事实来源", () => {
  const script = makeScript(1, 1);
  const input = JSON.parse(buildRepairInput(ARTICLE, "小简：草稿正文", script, ["第 1 段数字写错"]));
  assert.equal(input.source, ARTICLE);
  assert.equal(input.draft, "小简：草稿正文");
  assert.deepEqual(input.issues, ["第 1 段数字写错"]);
  assert.deepEqual(input.script, script);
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

test("返修退回：只有上一版本来干净、返修后明显变差时才退回", () => {
  const cleanPassing = { overall: 0.86, issues: ["节奏偏慢"], mustFix: false, fidelity: 0.9, factual: false };
  // final42 的真实路径：上一版 85 分但审稿标了事实问题 → 不退回，继续第二轮返修
  const highWithFact = {
    overall: 0.85,
    issues: ["丢掉了「海外」这一限定"],
    mustFix: false,
    fidelity: 0.9,
    factual: true,
  };
  const worseFact = { overall: 0.65, issues: ["把两成说成拒了"], mustFix: true, fidelity: 0.45, factual: true };
  assert.equal(reviewRegressed(highWithFact, worseFact), false);
  // 上一版本没有事实问题、分数达标，返修后出现事实问题 → 退回
  assert.equal(reviewRegressed(cleanPassing, worseFact), true);
  // 上一版本干净，返修后总分掉了 10 分以上或 fidelity 降了 15 个点 → 退回
  assert.equal(
    reviewRegressed(cleanPassing, {
      overall: 0.75,
      issues: ["节奏偏慢"],
      mustFix: false,
      fidelity: 0.9,
      factual: false,
    }),
    true,
  );
  assert.equal(
    reviewRegressed(cleanPassing, {
      overall: 0.86,
      issues: ["节奏偏慢"],
      mustFix: false,
      fidelity: 0.7,
      factual: false,
    }),
    true,
  );
  // 小幅波动不算：上一版 85 → 本轮 84，fidelity 0.9 → 0.85
  assert.equal(
    reviewRegressed(
      { ...cleanPassing, overall: 0.85, fidelity: 0.9 },
      { overall: 0.84, issues: ["节奏偏慢"], mustFix: false, fidelity: 0.85, factual: false },
    ),
    false,
  );
  // 上一年份本就有事实问题、返修后分数略降也没关系（没有更干净的版本可退）
  assert.equal(
    reviewRegressed(worseFact, { overall: 0.62, issues: ["节奏偏慢"], mustFix: true, fidelity: 0.45, factual: true }),
    false,
  );
});
