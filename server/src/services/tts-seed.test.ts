import assert from "node:assert/strict";
import test from "node:test";
import type { AppConfig } from "../config.js";
import { collectSeedWords, seedRequestBody } from "./tts-seed.js";

test("Seed：按句收集字时间并拼成整条台词，过滤空词与非法时间", () => {
  const sentences = [
    // 首句只给了文本、words 为空（真实响应里常见）
    { text: "第一句。第二句。", words: [] },
    { text: "第一句。", words: [{ word: "第", startTime: 0, endTime: 0.165, confidence: 0.88 }] },
    {
      text: "第一句。",
      words: [
        { word: "第", startTime: 0, endTime: 0.165, confidence: 0.88 },
        { word: "一", startTime: 0.165, endTime: 0.275 },
        { word: "句。", startTime: 0.275, endTime: 0.495, confidence: 0.9 },
      ],
    },
    {
      text: "第二句。",
      words: [
        { word: "第", startTime: 1.1800417, endTime: 1.3 },
        { word: " ", startTime: 1.3, endTime: 1.31 },
        { word: "", startTime: 1.31, endTime: 1.32 },
        { word: "二", startTime: Number.NaN, endTime: 1.4 },
        { word: "二", startTime: "1.4" as unknown as number, endTime: 1.5 },
        { word: "二", startTime: 1.35, endTime: 1.34 },
        { word: "句。", startTime: 1.5, endTime: 1.72 },
      ],
    },
  ];
  const words = collectSeedWords(sentences);
  assert.deepEqual(
    words.map((word) => word.text),
    ["第", "一", "句。", "第", "二", "句。"],
  );
  assert.deepEqual(words[0], { text: "第", start: 0, end: 0.165 });
  assert.equal(words[3]?.start, 1.18);
  assert.equal(words[4]?.start, 1.35);
  assert.equal(words[4]?.end, 1.35, "end 早于 start 时钳到 start");
  assert.equal(words[5]?.end, 1.72);
  assert.deepEqual(collectSeedWords([]), []);
  assert.deepEqual(collectSeedWords([{ text: "没有时间戳" }]), []);
});

test("Seed：请求体带 enable_subtitle 开关，豆包 2.0 才支持时间戳", () => {
  const cfg = { TTS_SPEED: "1.1", TTS_SEED_MODEL: "seed-tts-2.0-expressive" } as AppConfig;
  const withSubtitle = JSON.parse(seedRequestBody(cfg, "你好。", "zh_male_m191_uranus_bigtts", true));
  assert.equal(withSubtitle.req_params.audio_params.enable_subtitle, true);
  assert.equal(withSubtitle.req_params.audio_params.speech_rate, 10);
  assert.equal(withSubtitle.req_params.model, "seed-tts-2.0-expressive");
  assert.equal(withSubtitle.req_params.speaker, "zh_male_m191_uranus_bigtts");
  assert.equal(withSubtitle.req_params.text, "你好。");

  const without = JSON.parse(seedRequestBody(cfg, "你好。", "zh_male_m191_uranus_bigtts", false));
  assert.equal("enable_subtitle" in without.req_params.audio_params, false);
});
