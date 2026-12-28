import assert from "node:assert/strict";
import test from "node:test";
import { loadCriticPrompts, loadScriptPrompts } from "./prompts.js";

const NAMES = { main: "阿明", guest: "阿花" };

test("三种风格的写稿提示词都能拿到自定义角色名，且没有残留占位符", () => {
  for (const style of ["podcast", "crosstalk"] as const) {
    const { writer } = loadScriptPrompts(style, NAMES);
    assert.ok(writer.includes("阿明"), `${style} 没有主讲名`);
    assert.ok(writer.includes("阿花"), `${style} 没有追问名`);
    assert.ok(!writer.includes("{{SPEAKER_"), `${style} 残留占位符`);
    assert.ok(!writer.includes("小简") && !writer.includes("老陈"), `${style} 混入了默认角色名`);
  }
  const { writer } = loadScriptPrompts("talkshow", NAMES);
  assert.ok(writer.includes("阿明"), "脱口秀没有主讲名");
  assert.ok(!writer.includes("阿花"), "脱口秀是单口，不该出现追问名");
  assert.ok(!writer.includes("{{SPEAKER_"), "脱口秀残留占位符");
});

test("播客写稿说明两人的分工，JSON 输出只允许这两个名字", () => {
  const { writer } = loadScriptPrompts("podcast", NAMES);
  assert.ok(writer.includes("阿明（主讲）") && writer.includes("阿花（追问）"), "写稿没有点明主讲/追问分工");
  assert.ok(writer.includes('"speaker":"阿明"') && writer.includes('"speaker":"阿花"'), "写稿输出格式没有锁定角色名");
  assert.ok(writer.includes("save_script"), "写稿没有说明通过 save_script 提交");
});

test("相声写稿点名逗哏与捧哏，脱口秀只有主讲名", () => {
  const crosstalk = loadScriptPrompts("crosstalk", NAMES);
  assert.ok(crosstalk.writer.includes("阿明是逗哏，阿花是捧哏"));
  assert.ok(crosstalk.writer.includes('"speaker":"阿明"') && crosstalk.writer.includes('"speaker":"阿花"'));
  assert.ok(crosstalk.writer.includes("save_script"));

  const talkshow = loadScriptPrompts("talkshow", NAMES);
  assert.ok(talkshow.writer.includes("只有阿明一个"));
  assert.ok(talkshow.writer.includes('"speaker":"阿明"'));
  assert.ok(talkshow.writer.includes("save_script"));
});

test("写稿提示词里不再有旧的「已定计划 / 草稿」说法", () => {
  for (const style of ["podcast", "crosstalk", "talkshow"] as const) {
    const { writer } = loadScriptPrompts(style, NAMES);
    assert.ok(!writer.includes("已定"), `${style} 仍提到已定计划`);
    assert.ok(!writer.includes("输入是一段网页正文"), `${style} 仍假设原文直接贴在输入里`);
    // 原文通过工具读取，提示词必须说明工具名
    assert.ok(writer.includes("read_paragraphs") && writer.includes("search_article"), `${style} 没有说明如何读原文`);
  }
});

test("审稿以网页原文为唯一事实基准，输入里没有草稿", () => {
  const { critic } = loadCriticPrompts();
  assert.ok(critic.includes("source（网页原文，事实的唯一基准）"), "审稿没有把原文列为事实基准");
  assert.ok(critic.includes("script（待审剧本）"), "审稿没有把待审剧本列进输入");
  assert.ok(!/\bdraft\b/.test(critic), "审稿仍提到已删除的 draft 字段");
  assert.ok(critic.includes("评分封顶") && critic.includes("fidelity 最多 0.45"), "审稿没有事实错误的评分封顶");
});

test("审稿区分事实错误与口语改写：同义改写、人称转述不算事实错误，风格意见不封顶 fidelity", () => {
  const { critic } = loadCriticPrompts();
  // 明确列出不算事实错误的情形，避免把口语改写当编造
  assert.ok(critic.includes("不算事实错误"), "审稿没有「不算事实错误」清单");
  assert.ok(critic.includes("看到→刷到"), "没有举同义改写的例子");
  assert.ok(critic.includes("人称转述"), "没有说明人称转述不算事实错误");
  // 风格问题与事实问题分开处理
  assert.ok(critic.includes("不要因此把 factual 置 true"), "风格问题仍可能被标成 factual");
  assert.ok(critic.includes("只扣 story 分，不置 mustFix"), "结尾不够有力仍可能被判 mustFix");
  // 事实类意见要两侧引原话，风格类限量
  assert.ok(critic.includes("同时引出稿件里的原话和 source 里的原句"), "事实类意见没有要求引用两边的原句");
  assert.ok(critic.includes("风格类（节奏、结尾、追问）最多列 2 条"), "风格类意见没有限量");
});

test("三种风格的写稿都有事实底线与结尾约束", () => {
  for (const style of ["podcast", "crosstalk", "talkshow"] as const) {
    const { writer } = loadScriptPrompts(style, NAMES);
    assert.ok(writer.includes("事实底线"), `${style} 写稿没有事实底线`);
    assert.ok(writer.includes("不能把受访样本说成全体"), `${style} 写稿没有范围限定约束`);
    assert.ok(!writer.includes("{{SPEAKER_"), `${style} 写稿残留占位符`);
  }
  const podcast = loadScriptPrompts("podcast", NAMES);
  assert.ok(podcast.writer.includes("不能虚构人物接下来干了什么"), "播客写稿没有禁止为结尾编场景");
});
