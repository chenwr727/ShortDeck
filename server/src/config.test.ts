import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, subtitleMotion, visualMode } from "./config.js";

test("VISUAL_MODE 解析：默认 hybrid，未知值回退 hybrid", () => {
  assert.equal(DEFAULTS.VISUAL_MODE, "hybrid");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: "remotion" }), "remotion");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: " REMOTION " }), "remotion");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: "material" }), "material");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: "hybrid" }), "hybrid");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: "weird" }), "hybrid");
  assert.equal(visualMode({ ...DEFAULTS, VISUAL_MODE: "" }), "hybrid");
});

test("SUBTITLE_MOTION 解析：默认 off，仅 pop 生效", () => {
  assert.equal(DEFAULTS.SUBTITLE_MOTION, "off");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: "pop" }), "pop");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: " POP " }), "pop");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: "off" }), "off");
  assert.equal(subtitleMotion({ ...DEFAULTS, SUBTITLE_MOTION: "weird" }), "off");
});

test("VIDEO_FADE_OUT 默认为 0：结尾不做画面淡出，尾帧不会被拉黑", () => {
  assert.equal(DEFAULTS.VIDEO_FADE_OUT, "0");
  // 开头淡入保持原默认，只有结尾淡出改为关闭
  assert.equal(DEFAULTS.VIDEO_FADE_IN, "0.5");
});
