import assert from "node:assert/strict";
import test from "node:test";

/** remotion/src/text.ts 依赖浏览器可用的 segmentit，放在 remotion 子工程 node_modules 里 */
const textModule = await import(new URL("../../../remotion/src/text.ts", import.meta.url).href);
const wrapTitle = textModule.wrapTitle as (text: string, perLine: number) => string[];
const wrapPhrase = textModule.wrapPhrase as (text: string, perLine: number) => string[];

test("标题不在否定词后断行：贾老板不造车了 → 贾老板 / 不造车了", () => {
  for (const perLine of [3, 4, 5, 6]) {
    const lines = wrapTitle("贾老板不造车了", perLine);
    assert.equal(lines.join(""), "贾老板不造车了", `perLine=${perLine} 不能丢字`);
    assert.ok(
      !lines.some((line, i) => i < lines.length - 1 && /[不没未别非无莫]$/.test(line)),
      `perLine=${perLine} 否定词不能吊在行尾：${JSON.stringify(lines)}`,
    );
  }
});

test("要点短句折行仍然正常", () => {
  const lines = wrapPhrase("FF干了十二年，烧了四十个亿，交付了二十台车。", 10);
  assert.equal(lines.join(""), "FF干了十二年，烧了四十个亿，交付了二十台车。");
  assert.ok(
    lines.every((line) => Array.from(line).length <= 11),
    JSON.stringify(lines),
  );
});
