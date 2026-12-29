import assert from "node:assert/strict";
import test from "node:test";
import { animationStyle, cardTheme, DEFAULTS, subtitleMaxPageSec, subtitleMotion, visualMode } from "./config.js";

test("VISUAL_MODE 解析：默认 hybrid，未知值回退 hybrid", () => {
  assert.equal(DEFAULTS.VISUAL_MODE, "hybrid");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: "remotion" }), "remotion");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: " REMOTION " }), "remotion");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: "material" }), "material");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: "hybrid" }), "hybrid");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: "weird" }), "hybrid");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: "" }), "hybrid");
});

test("SUBTITLE_MOTION 解析：默认 off，pop / focus 生效，其它值回落 off", () => {
  assert.equal(DEFAULTS.SUBTITLE_MOTION, "off");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: "pop" }), "pop");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: " POP " }), "pop");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: "focus" }), "focus");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: " Focus " }), "focus");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: "rise" }), "rise");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: " KARAOKE " }), "karaoke");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: "stamp" }), "stamp");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: "off" }), "off");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: "weird" }), "off");
});

test("VIDEO_FADE_OUT 默认为 0：结尾不做画面淡出，尾帧不会被拉黑", () => {
  assert.equal(DEFAULTS.VIDEO_FADE_OUT, "0");
  // 开头淡入保持原默认，只有结尾淡出改为关闭
  assert.equal(DEFAULTS.VIDEO_FADE_IN, "0.5");
});

test("SUBTITLE_MAX_PAGE_SEC：默认 6 秒，0 关闭，空 / 非法值回落 6，超过 15 封顶", () => {
  assert.equal(DEFAULTS.SUBTITLE_MAX_PAGE_SEC, "6");
  assert.equal(subtitleMaxPageSec(DEFAULTS), 6);
  assert.equal(subtitleMaxPageSec({ ...DEFAULTS, SUBTITLE_MAX_PAGE_SEC: "0" }), 0);
  assert.equal(subtitleMaxPageSec({ ...DEFAULTS, SUBTITLE_MAX_PAGE_SEC: " 5.5 " }), 5.5);
  assert.equal(subtitleMaxPageSec({ ...DEFAULTS, SUBTITLE_MAX_PAGE_SEC: "99" }), 15);
  assert.equal(subtitleMaxPageSec({ ...DEFAULTS, SUBTITLE_MAX_PAGE_SEC: "" }), 6);
  assert.equal(subtitleMaxPageSec({ ...DEFAULTS, SUBTITLE_MAX_PAGE_SEC: "-3" }), 6);
  assert.equal(subtitleMaxPageSec({ ...DEFAULTS, SUBTITLE_MAX_PAGE_SEC: "abc" }), 6);
});

test("CARD_THEME 解析：默认 dark（与旧版一致），paper / mixed 生效，未知值回落 dark", () => {
  assert.equal(DEFAULTS.CARD_THEME, "dark");
  assert.equal(cardTheme({ ...DEFAULTS, CARD_THEME: "paper" }), "paper");
  assert.equal(cardTheme({ ...DEFAULTS, CARD_THEME: " PAPER " }), "paper");
  assert.equal(cardTheme({ ...DEFAULTS, CARD_THEME: "mixed" }), "mixed");
  assert.equal(cardTheme({ ...DEFAULTS, CARD_THEME: " Mixed " }), "mixed");
  assert.equal(cardTheme({ ...DEFAULTS, CARD_THEME: "dark" }), "dark");
  assert.equal(cardTheme({ ...DEFAULTS, CARD_THEME: "light" }), "dark");
  assert.equal(cardTheme({ ...DEFAULTS, CARD_THEME: "" }), "dark");
  assert.equal(cardTheme({ ...DEFAULTS, CARD_THEME: undefined as unknown as string }), "dark");
});

test("ANIMATION_STYLE 解析：默认 standard（旧观感不变），calm / lively 生效，未知值回落 standard", () => {
  assert.equal(DEFAULTS.ANIMATION_STYLE, "standard");
  assert.equal(animationStyle({ ...DEFAULTS, ANIMATION_STYLE: "calm" }), "calm");
  assert.equal(animationStyle({ ...DEFAULTS, ANIMATION_STYLE: " CALM " }), "calm");
  assert.equal(animationStyle({ ...DEFAULTS, ANIMATION_STYLE: "lively" }), "lively");
  assert.equal(animationStyle({ ...DEFAULTS, ANIMATION_STYLE: " Lively " }), "lively");
  assert.equal(animationStyle({ ...DEFAULTS, ANIMATION_STYLE: "standard" }), "standard");
  assert.equal(animationStyle({ ...DEFAULTS, ANIMATION_STYLE: "fast" }), "standard");
  assert.equal(animationStyle({ ...DEFAULTS, ANIMATION_STYLE: "" }), "standard");
  assert.equal(animationStyle({ ...DEFAULTS, ANIMATION_STYLE: undefined as unknown as string }), "standard");
});
