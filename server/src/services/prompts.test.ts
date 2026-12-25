import assert from "node:assert/strict";
import test from "node:test";
import { loadCriticPrompts, loadPrompts } from "./prompts.js";

const NAMES = { main: "阿明", guest: "阿花" };

test("播客的策划、写稿、润色都能拿到自定义角色名，且没有残留占位符", () => {
  const prompts = loadPrompts("podcast", NAMES);
  assert.ok(prompts.planner, "内置播客应带策划提示词");
  for (const [stage, text] of Object.entries(prompts)) {
    assert.ok(text.includes("阿明"), `${stage} 没有主讲名`);
    assert.ok(text.includes("阿花"), `${stage} 没有追问名`);
    assert.ok(!text.includes("{{SPEAKER_"), `${stage} 残留占位符`);
    assert.ok(!text.includes("小简") && !text.includes("老陈"), `${stage} 混入了默认角色名`);
  }
});

test("播客写稿阶段说明两人的分工，输出格式只允许这两个名字", () => {
  const { writer } = loadPrompts("podcast", NAMES);
  assert.ok(writer.includes("阿明（主讲）") && writer.includes("阿花（追问）"), "写稿没有点明主讲/追问分工");
  assert.ok(writer.includes("每行「阿明：台词」或「阿花：台词」"), "写稿输出格式没有锁定角色名");
  assert.ok(!writer.includes("每行「人物名：对话」"), "旧的「人物名：对话」格式还在");
});

test("相声写稿点名逗哏与捧哏，脱口秀只有主讲名", () => {
  const crosstalk = loadPrompts("crosstalk", NAMES);
  assert.ok(
    crosstalk.planner?.includes("阿明（逗哏）和 阿花（捧哏）") ||
      crosstalk.planner?.includes("阿明（逗哏）和阿花（捧哏）"),
  );
  assert.ok(crosstalk.writer.includes("阿明是逗哏，阿花是捧哏"));
  assert.ok(crosstalk.writer.includes("每行「阿明：台词」或「阿花：台词」"));

  const talkshow = loadPrompts("talkshow", NAMES);
  assert.ok(talkshow.planner?.includes("阿明"));
  for (const [stage, text] of Object.entries(talkshow)) {
    assert.ok(text.includes("阿明"), `${stage} 没有主讲名`);
    assert.ok(!text.includes("阿花"), `${stage} 是单口，不该出现追问名`);
    assert.ok(!text.includes("{{SPEAKER_"), `${stage} 残留占位符`);
  }
  assert.ok(talkshow.writer.includes("只有阿明一个"));
  assert.ok(talkshow.writer.includes("每行「阿明：台词」"));
});

test("三种风格的润色阶段仍锁定两个角色名", () => {
  for (const style of ["podcast", "crosstalk"] as const) {
    const { rewriter } = loadPrompts(style, NAMES);
    assert.ok(rewriter.includes("speaker 只能是 阿明") && rewriter.includes("阿花"), `${style} 润色没有带上角色名`);
  }
  const { rewriter } = loadPrompts("talkshow", NAMES);
  assert.ok(rewriter.includes("全篇 speaker 固定为 阿明"));
});

test("审稿与返修都以网页原文为事实基准，而不是只对着草稿", () => {
  const { critic, repair } = loadCriticPrompts();
  for (const [name, text] of [
    ["审稿", critic],
    ["返修", repair],
  ] as const) {
    assert.ok(text.includes("source（网页原文，事实的唯一基准）"), `${name}没有把原文列为事实基准`);
    assert.ok(text.includes("draft"), `${name}丢了草稿的参考作用`);
  }
  assert.ok(critic.includes("draft 只是写手的初稿"), "审稿没有说明草稿本身可能写错");
  assert.ok(critic.includes("评分封顶") && critic.includes("fidelity 最多 0.45"), "审稿没有事实错误的评分封顶");
  assert.ok(repair.includes("涉及事实问题一律以 source 原文为准，不以 draft 或 script 为准"), "返修仍以草稿为准");
  assert.ok(repair.includes("直接删掉或改成 source 写了的说法"), "返修没有要求删除编造内容");
});

test("三种风格的写稿与润色都有事实底线，结尾不能虚构画面", () => {
  for (const style of ["podcast", "crosstalk", "talkshow"] as const) {
    const { writer, rewriter, planner } = loadPrompts(style, NAMES);
    assert.ok(planner?.includes("事实底线"), `${style} 策划没有事实底线`);
    assert.ok(writer.includes("事实底线"), `${style} 写稿没有事实底线`);
    assert.ok(rewriter.includes("事实底线"), `${style} 润色没有事实底线`);
    assert.ok(rewriter.includes("草稿只是初稿"), `${style} 润色仍把草稿当事实基准`);
    assert.ok(writer.includes("不能把受访样本说成全体"), `${style} 写稿没有范围限定约束`);
    assert.ok(rewriter.includes("不能把受访样本说成全体"), `${style} 润色没有范围限定约束`);
  }
  const podcast = loadPrompts("podcast", NAMES);
  assert.ok(podcast.rewriter.includes("不能为了落点虚构人物接下来干了什么"), "播客润色没有禁止为结尾编场景");
});
