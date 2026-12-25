import assert from "node:assert/strict";
import { test } from "node:test";
import type { SceneEdit } from "../pipeline/scenes.js";
import { parseSceneEdits } from "./task.js";

/**
 * 分镜保存接口的请求体解析。
 *
 * 守的是「编辑器里改完点保存，接口回 200 但字段没落进去」：正文只挑自己认识的字段，
 * 新加的 theme / annotation / passage / items / note / stat.chart 必须都在白名单里，
 * 且类型不对的值不能被硬塞给 applySceneEdits。
 */

test("parseSceneEdits：新字段全量透传（theme / annotation / passage / items / note / stat.chart）", () => {
  const edits = parseSceneEdits({
    paragraph: 1,
    scenes: [
      {
        index: 0,
        title: "答案在财报里",
        subtitle: "眉题",
        emphasis: "财报",
        theme: "paper",
        annotation: "circle",
      },
      {
        index: 1,
        title: "交出去的十年",
        passage: "十二年了，就交付二十台。",
        emphasis: "二十台",
        theme: "dark",
      },
      { index: 2, title: "一句话", items: ["答案", "陪跑一", "陪跑二"], note: "揭晓句" },
      { index: 3, stat: { value: "513.8%", caption: "同比涨幅", note: "财报口径", chart: "line" } },
      { index: 4, annotation: "underline", theme: "", stat: { chart: "" } },
    ],
  });
  assert.deepEqual(edits, [
    { index: 0, title: "答案在财报里", subtitle: "眉题", emphasis: "财报", theme: "paper", annotation: "circle" },
    {
      index: 1,
      title: "交出去的十年",
      passage: "十二年了，就交付二十台。",
      emphasis: "二十台",
      theme: "dark",
    },
    { index: 2, title: "一句话", note: "揭晓句", items: ["答案", "陪跑一", "陪跑二"] },
    { index: 3, stat: { value: "513.8%", caption: "同比涨幅", note: "财报口径", chart: "line" } },
    { index: 4, theme: "", annotation: "underline", stat: { chart: "" } },
  ] satisfies SceneEdit[]);
});

test("parseSceneEdits：旧字段（对比栏 / 时间线 / 要点 / 人物）行为不变", () => {
  const edits = parseSceneEdits({
    scenes: [
      {
        index: 0,
        role: "创始人",
        line: "下周回国",
        beats: [{ text: "要点" }],
        compare: { left: { name: "左", stance: "看多", note: "注" }, right: { name: "右", stance: "看空" } },
        timeline: [{ time: "2024", text: "起步" }],
      },
    ],
  });
  assert.deepEqual(edits, [
    {
      index: 0,
      role: "创始人",
      line: "下周回国",
      compare: { left: { name: "左", stance: "看多", note: "注" }, right: { name: "右", stance: "看空" } },
      timeline: [{ time: "2024", text: "起步" }],
      beats: [{ text: "要点" }],
    },
  ]);
});

test("parseSceneEdits：类型不对的新字段被丢弃，不污染编辑对象", () => {
  const edits = parseSceneEdits({
    scenes: [
      {
        index: 0,
        title: 42,
        theme: 1,
        annotation: ["circle"],
        passage: { text: "x" },
        note: null,
        items: "不是数组",
        stat: { value: 100, chart: true, caption: "保留" },
      },
      { index: 1, items: ["合法", 7, null] },
      { index: 2, items: ["全合法", "两项"] },
      { index: 3, stat: "不是对象" },
      { index: 4, compare: null, timeline: "x", beats: { text: "x" } },
    ],
  });
  assert.deepEqual(edits, [
    { index: 0, stat: { caption: "保留" } },
    { index: 1 },
    { index: 2, items: ["全合法", "两项"] },
    { index: 3 },
    { index: 4 },
  ]);
});

test("parseSceneEdits：坏输入返回空数组，不抛异常", () => {
  assert.deepEqual(parseSceneEdits(undefined), []);
  assert.deepEqual(parseSceneEdits(null), []);
  assert.deepEqual(parseSceneEdits("scenes"), []);
  assert.deepEqual(parseSceneEdits({ scenes: "nope" }), []);
  assert.deepEqual(parseSceneEdits({ scenes: [null, "x", 1, { title: "缺 index" }, { index: 1.5 }] }), []);
});

test("parseSceneEdits：整数 index 按原值保留，字符串数字沿用旧口径", () => {
  const edits = parseSceneEdits({
    scenes: [
      { index: 0, theme: "dark" },
      { index: "2", passage: "摘录" },
    ],
  });
  assert.deepEqual(edits, [
    { index: 0, theme: "dark" },
    { index: 2, passage: "摘录" },
  ]);
});
