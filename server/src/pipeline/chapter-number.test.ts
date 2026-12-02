import assert from "node:assert/strict";
import test from "node:test";
import { buildCards, cardFingerprint, fillChapterNumbers } from "./cards.js";
import type { AppConfig } from "../config.js";
import type { CardSpec, Transcript } from "../types.js";

/** 只关心段数，标题取段号便于断言 */
const transcriptOf = (count: number): Transcript => ({
  title: "测试标题",
  paragraphs: Array.from({ length: count }, (_, index) => ({
    description: `第 ${index + 1} 段描述`,
    dialogues: [{ speaker: "甲", contents: [`第 ${index + 1} 段首句`], contentsTts: [`第 ${index + 1} 段首句`] }],
  })),
});

const cfg = {} as AppConfig;
const build = (count: number) =>
  buildCards(cfg, transcriptOf(count), ["chapter"], { chapter: 2 }, "#ff5a3c", 1080, 1920, 24);

/**
 * 回归：章节卡编号从 2 起。
 *
 * 章节卡从第 2 段才插，早先直接拿段号当序号，成片里显示 2/5…5/5：
 * 观众看到「PART 02」会以为漏了一张，5/5 又暗示总共五张。
 */
test("章节卡序号从 1 起，与段号分开", () => {
  const items = build(5);
  // 5 段 → 第 2..5 段各一张，共 4 张
  assert.equal(items.length, 4);
  assert.deepEqual(
    items.map((item) => item.chapterIndex),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    items.map((item) => item.chapterTotal),
    [4, 4, 4, 4],
  );
  // 段号仍然保留：合成时按它把卡插到对应段之前
  assert.deepEqual(
    items.map((item) => item.paragraph),
    [2, 3, 4, 5],
  );
});

test("只有一张章节卡时总数为 1", () => {
  const items = build(2);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.chapterIndex, 1);
  assert.equal(items[0]?.chapterTotal, 1);
});

test("章节序号进了指纹：编号变了就要重渲", () => {
  const first = build(5)[0] as CardSpec;
  const shifted: CardSpec = { ...first, chapterIndex: 2 };
  assert.notEqual(cardFingerprint(first, 1080, 1920, 24), cardFingerprint(shifted, 1080, 1920, 24));
});

/** 旧清单从磁盘读回来时没有这两个字段，合成前要能补齐 */
test("旧清单缺序号时能补齐", () => {
  const legacy: CardSpec[] = [3, 5, 2].map((paragraph) => ({
    id: `chapter-${paragraph}`,
    kind: "chapter" as const,
    compositionId: "ChapterCard" as const,
    paragraph,
    title: `第 ${paragraph} 段`,
    label: "PART",
    accent: "#ff5a3c",
    durationSec: 2,
  }));
  fillChapterNumbers(legacy, 1080, 1920, 24);
  // 按段号排序后编号：2 → 1，3 → 2，5 → 3
  const byParagraph = [...legacy].sort((a, b) => (a.paragraph ?? 0) - (b.paragraph ?? 0));
  assert.deepEqual(
    byParagraph.map((item) => item.chapterIndex),
    [1, 2, 3],
  );
  assert.deepEqual(
    byParagraph.map((item) => item.chapterTotal),
    [3, 3, 3],
  );
});

test("重复调用不会把编号越推越大", () => {
  const items = build(5);
  const before = items.map((item) => item.chapterIndex);
  fillChapterNumbers(items, 1080, 1920, 24);
  fillChapterNumbers(items, 1080, 1920, 24);
  assert.deepEqual(
    items.map((item) => item.chapterIndex),
    before,
  );
});
