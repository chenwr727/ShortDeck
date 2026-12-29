import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  effectiveShots,
  fitOrientation,
  isVisionUnsupported,
  materialSourcesFor,
  pickForSegment,
  runMaterialStage,
  shotTargetSeconds,
} from "./material.js";
import type { AudioManifest, MaterialInfo, TaskContext, Transcript } from "../types.js";

/**
 * 画幅词兜底。
 *
 * 这组测试守的是一个用真实接口量出来的结论：
 * Pixabay 把 `vertical` 当画幅筛选词，但有它还不够 —— 词一长筛选就失效。
 * 实测竖屏占比：`vertical man` 85%、`vertical press` 70%、
 * `vertical stock chart` 45%、`vertical stock market screen` 10%、
 * 四词以上掉到 5%。所以竖屏词必须是 `vertical` + 最多 2 个实义词。
 */

test("both 合并两个图库；没密钥的源跳过", () => {
  assert.deepEqual(
    materialSourcesFor("both", () => true),
    ["pixabay", "pexels"],
  );
  assert.deepEqual(
    materialSourcesFor("both", (source) => source === "pexels"),
    ["pexels"],
  );
  assert.deepEqual(
    materialSourcesFor("pixabay", () => true),
    ["pixabay"],
  );
  assert.deepEqual(
    materialSourcesFor("both", () => false),
    [],
  );
});

test("both 不包含免密钥的 NASA：它只代表两个图库合并", () => {
  assert.deepEqual(
    materialSourcesFor("both", (source) => source === "nasa" || source === "pexels"),
    ["pexels"],
  );
});

test("NASA 免密钥：只看 hasKey，不看其它源", () => {
  assert.deepEqual(
    materialSourcesFor("nasa", (source) => source === "nasa"),
    ["nasa"],
  );
  assert.deepEqual(
    materialSourcesFor("nasa", () => true),
    ["nasa"],
  );
  assert.deepEqual(
    materialSourcesFor("nasa", () => false),
    [],
  );
});

test("all 合并全部可用来源，没密钥的图库跳过，NASA 始终在列", () => {
  assert.deepEqual(
    materialSourcesFor("all", () => true),
    ["pixabay", "pexels", "nasa"],
  );
  assert.deepEqual(
    materialSourcesFor("all", (source) => source === "pixabay" || source === "nasa"),
    ["pixabay", "nasa"],
  );
  assert.deepEqual(
    materialSourcesFor("all", (source) => source === "nasa"),
    ["nasa"],
  );
});

test("竖屏：缺 vertical 时补上", () => {
  assert.deepEqual(fitOrientation(["stock chart"], true), ["vertical stock chart"]);
});

test("竖屏：已有 vertical 时不重复加", () => {
  assert.deepEqual(fitOrientation(["vertical stock chart"], true), ["vertical stock chart"]);
});

test("竖屏：大小写混写的 vertical 只保留一个", () => {
  assert.deepEqual(fitOrientation(["Vertical Stock Chart"], true), ["vertical stock chart"]);
});

test("竖屏：超长词截到 vertical + 2 个实义词", () => {
  // 四词以上的竖屏命中率只剩 5%，必须截断
  assert.deepEqual(fitOrientation(["vertical stock market screen close up"], true), ["vertical stock market"]);
  assert.deepEqual(fitOrientation(["businessman walking across empty office lobby"], true), [
    "vertical businessman walking",
  ]);
});

test("竖屏：标点被清掉，不会污染检索词", () => {
  assert.deepEqual(fitOrientation(["vertical, stock-chart!"], true), ["vertical stock chart"]);
});

test("横屏：去掉 vertical，横屏素材本来就充足", () => {
  assert.deepEqual(fitOrientation(["vertical press conference"], false), ["press conference"]);
});

test("横屏：不加 vertical，且最多留 4 个词", () => {
  assert.deepEqual(fitOrientation(["stock market screen close up detail"], false), ["stock market screen close"]);
});

test("空词或全是标点时原样返回，不产生没有内容的检索词", () => {
  assert.deepEqual(fitOrientation([""], true), [""]);
  assert.deepEqual(fitOrientation(["---"], true), ["---"]);
});

test("每个输出词都是非空且不含多余空格", () => {
  const out = fitOrientation(["  vertical   stock   chart  ", "stock chart"], true);
  for (const term of out) {
    assert.equal(term, term.trim());
    assert.doesNotMatch(term, /\s{2,}/);
    assert.ok(term.length > 0);
  }
});

/**
 * 视觉选片失败的分类。
 *
 * 这两类必须分开：模型不支持图片是「永久」的，后面每段再试都要白等一次
 * 240 秒超时；而超时、限流、格式错都是临时的，一旦误判成永久，
 * 后面所有段落都会退化成标签选片 —— Pexels 不返回标签，那等于盲选。
 */

test("模型不支持图片 → 永久关闭看图", () => {
  assert.equal(isVisionUnsupported(new Error("This model does not support image input")), true);
  assert.equal(isVisionUnsupported(new Error("invalid content type: image_url")), true);
  assert.equal(isVisionUnsupported(new Error("unsupported media type")), true);
  assert.equal(isVisionUnsupported(new Error("multimodal input not enabled")), true);
});

test("超时 / 限流 / 格式错 → 只影响当前段，下段继续看图", () => {
  assert.equal(isVisionUnsupported(new Error("视觉选片返回格式不符")), false);
  assert.equal(isVisionUnsupported(new Error("LLM 请求失败（429）：rate limit exceeded")), false);
  assert.equal(isVisionUnsupported(new Error("The operation was aborted due to timeout")), false);
  assert.equal(isVisionUnsupported(new Error("fetch failed")), false);
  assert.equal(isVisionUnsupported(new Error("LLM 请求失败（500）：nginx")), false);
});

test("非 Error 输入也能判断，不会抛异常", () => {
  assert.equal(isVisionUnsupported("does not support image"), true);
  assert.equal(isVisionUnsupported(undefined), false);
  assert.equal(isVisionUnsupported(null), false);
});

/**
 * 段内选片。
 *
 * 「够长」必须优先于「命中强」：早先先按命中强度收窄再筛时长，
 * 于是命中 3 词但只有 5 秒的素材会压过命中 2 词但有 20 秒的素材，
 * 15 秒的段落被循环铺满 —— 观感是同一段画面反复播放。
 */

const clip = (url: string, duration: number, hits: number): MaterialInfo => ({
  id: 0,
  url,
  duration,
  width: 1080,
  height: 1920,
  tags: "",
  views: 0,
  isAiGenerated: false,
  imageUrl: "",
  videoPath: "",
  hits,
});

test("够长的素材优先，即使命中强度更低", () => {
  const picked = pickForSegment([clip("short-strong", 5, 3), clip("long-weaker", 20, 2)], 15, new Set());
  assert.equal(picked?.item.url, "long-weaker");
  assert.equal(picked?.loop, false);
});

test("都够长时取最短的那条，够用就好不浪费", () => {
  const picked = pickForSegment([clip("a", 30, 2), clip("b", 16, 2), clip("c", 60, 2)], 15, new Set());
  assert.equal(picked?.item.url, "b");
  assert.equal(picked?.loop, false);
});

test("都够长时仍按命中强度决胜", () => {
  const picked = pickForSegment([clip("weak", 16, 1), clip("strong", 18, 3)], 15, new Set());
  assert.equal(picked?.item.url, "strong");
});

test("没有够长的才退回循环，取命中最高里最长的", () => {
  const picked = pickForSegment([clip("strong-short", 4, 3), clip("weak-long", 9, 1)], 15, new Set());
  assert.equal(picked?.item.url, "strong-short");
  assert.equal(picked?.loop, true);
});

test("用过的素材不再选；全用过则不选", () => {
  const used = new Set(["a"]);
  assert.equal(pickForSegment([clip("a", 20, 2), clip("b", 20, 2)], 15, used)?.item.url, "b");
  assert.equal(pickForSegment([clip("a", 20, 2)], 15, used), null);
});

test("Pexels 没有 hits 时不会被 Pixabay 的命中分挤掉", () => {
  const pexels: MaterialInfo = { ...clip("pexels", 16, 0), hits: undefined };
  const pixabay = clip("pixabay", 20, 3);
  const picked = pickForSegment([pexels, pixabay], 15, new Set());
  assert.equal(picked?.item.url, "pexels");
});

test("空候选返回 null，不会因为 Math.max 取到 -Infinity", () => {
  assert.equal(pickForSegment([], 15, new Set()), null);
});

test("实际镜头数不超过句数，至少 1 个", () => {
  assert.equal(effectiveShots(2, 5), 2);
  assert.equal(effectiveShots(3, 2), 2);
  assert.equal(effectiveShots(3, 1), 1);
  assert.equal(effectiveShots(1, 5), 1);
  // 0 / 非法 / 缺句：都按 1 镜处理，不出现 0 镜
  assert.equal(effectiveShots(0, 5), 1);
  assert.equal(effectiveShots(2, 0), 1);
  assert.equal(effectiveShots(Number.NaN, 3), 1);
});

test("每镜目标时长：多镜头按镜数平分，单镜头等于整段，句子不够时按实际镜数分", () => {
  // 15s 的段落切 2 镜：每镜 7.5s，而不是整段 15s
  assert.equal(shotTargetSeconds(15, 2, 4), 7.5);
  assert.equal(shotTargetSeconds(15, 1, 4), 15);
  // 只有 1 句却配了 2 镜：合成时切不出第二镜，门槛仍按整段算
  assert.equal(shotTargetSeconds(15, 2, 1), 15);
  // 配音时长缺失：0 保住「没有时长信息就不当成够长」
  assert.equal(shotTargetSeconds(0, 2, 4), 0);
});

test("多镜头段落按单镜时长挑素材：够一镜即可，不必再按整段找", () => {
  const short = clip("short", 7, 2);
  const long = clip("long", 16, 2);
  // 单镜头：整段 15s，只能选够长的 long
  assert.equal(pickForSegment([short, long], 15, new Set())?.item.url, "long");
  // 两镜每镜 7.5s：7s 差一点，仍要 long
  assert.equal(pickForSegment([short, long], 7.5, new Set())?.item.url, "long");

  // 8s 素材在整段 15s 口径下不够长，按每镜 7.5s 正好够用且最短
  const mid = clip("mid", 8, 2);
  assert.equal(pickForSegment([mid, long], 15, new Set())?.item.url, "long");
  const perShot = pickForSegment([mid, long], 7.5, new Set());
  assert.equal(perShot?.item.url, "mid");
  assert.equal(perShot?.loop, false);
});

test("全 Remotion 模式：跳过素材检索与下载，每段出一个占位项并落盘", async () => {
  const previous = process.env.VISUAL_MODE;
  process.env.VISUAL_MODE = "remotion";
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "shortdeck-visual-"));
  const logs: string[] = [];
  const ctx = {
    workspace,
    options: { materialSource: "both", width: 1080, height: 1920 },
    markStage: () => {},
    log: (message: unknown) => {
      logs.push(typeof message === "string" ? message : JSON.stringify(message));
    },
  } as unknown as TaskContext;

  const transcript = {
    title: "标题",
    paragraphs: [
      { description: "第一段", dialogues: [{ speaker: "小简", contents: ["甲"], contentsTts: ["甲"] }] },
      { description: "第二段", dialogues: [{ speaker: "小简", contents: ["乙"], contentsTts: ["乙"] }] },
    ],
  } as unknown as Transcript;
  const audio = {
    engine: "edge",
    model: "test",
    totalDuration: 10,
    paragraphs: [
      { index: 1, duration: 5, dialogues: [] },
      { index: 2, duration: 5, dialogues: [] },
    ],
  } as unknown as AudioManifest;

  try {
    const reported: number[] = [];
    const manifest = await runMaterialStage(ctx, transcript, audio, (item) => {
      reported.push(item.paragraph);
    });
    assert.equal(manifest.items.length, 2);
    assert.deepEqual(
      manifest.items.map((item) => [item.paragraph, item.fallback]),
      [
        [1, true],
        [2, true],
      ],
    );
    assert.deepEqual(reported, [1, 2]);
    assert.ok(fs.existsSync(path.join(workspace, "_videos.json")));
    assert.ok(logs.some((line) => line.includes("Remotion")));
  } finally {
    if (previous === undefined) delete process.env.VISUAL_MODE;
    else process.env.VISUAL_MODE = previous;
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});
