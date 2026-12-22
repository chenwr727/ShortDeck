import assert from "node:assert/strict";
import test from "node:test";
import { loadPrompts } from "./prompts.js";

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
