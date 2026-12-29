import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MATERIAL_PROVIDERS,
  mapLimit,
  nasaNumericId,
  nasaRenditions,
  nasaSearchTerm,
  nasaTags,
  parseNasaBytes,
  parseNasaDuration,
  parseNasaImageSize,
  pickNasaRendition,
} from "./material.js";

/**
 * NASA 适配器的纯函数。
 *
 * NASA 接口不返回时长与分辨率：时长在 metadata.json 的 QuickTime:Duration，
 * 原生尺寸在 Composite:ImageSize，可选档位在 collection.json 的文件列表里。
 * 这组用例守的就是这三处的解析口径和档位取舍。
 */

test("QuickTime:Duration 的 H:MM:SS 与 M:SS 都解析成秒", () => {
  assert.equal(parseNasaDuration("0:00:30"), 30);
  assert.equal(parseNasaDuration("0:01:25"), 85);
  assert.equal(parseNasaDuration("1:02:03"), 3723);
  assert.equal(parseNasaDuration("01:30"), 90);
  assert.equal(parseNasaDuration(12.5), 12.5);
  // 早期素材会出现这种写法
  assert.equal(parseNasaDuration("5 s"), 5);
});

test("时长字段缺失或格式不对按 0 处理，不会变成 NaN 混进筛选", () => {
  for (const bad of [undefined, null, "", "abc", "1:2:3:4", "NaN"]) {
    assert.equal(parseNasaDuration(bad), 0);
  }
});

test("Composite:ImageSize 解析原生宽高", () => {
  assert.deepEqual(parseNasaImageSize("1920x1080"), { width: 1920, height: 1080 });
  assert.deepEqual(parseNasaImageSize("3840X2160"), { width: 3840, height: 2160 });
  assert.deepEqual(parseNasaImageSize("4096x2160 "), { width: 4096, height: 2160 });
  assert.deepEqual(parseNasaImageSize(""), { width: 0, height: 0 });
  assert.deepEqual(parseNasaImageSize("unknown"), { width: 0, height: 0 });
});

test("orig 体积优先读 QuickTime:MediaDataSize，没有就解析 File:FileSize 文本", () => {
  assert.equal(parseNasaBytes({ "QuickTime:MediaDataSize": 105756046 }), 105756046);
  assert.equal(parseNasaBytes({ "File:FileSize": "1438 MiB" }), 1438 * 1024 * 1024);
  assert.equal(parseNasaBytes({ "File:FileSize": "297 MiB" }), 297 * 1024 * 1024);
  assert.equal(parseNasaBytes({ "File:FileSize": "1.5 GB" }), 1.5e9);
  assert.equal(parseNasaBytes({}), 0);
});

test("检索词去掉画幅词：NASA 只做全文匹配，vertical 会把通用词搜成 0 命中", () => {
  assert.equal(nasaSearchTerm("vertical rocket launch"), "rocket launch");
  assert.equal(nasaSearchTerm("Vertical Stock Chart"), "Stock Chart");
  assert.equal(nasaSearchTerm("vertical  artificial   intelligence"), "artificial intelligence");
  assert.equal(nasaSearchTerm("vertical"), "");
  assert.equal(nasaSearchTerm("bookstore"), "bookstore");
});

test("large 档按最长边 1920×1080 等比缩小且不放大，orig 档保留原生尺寸", () => {
  const meta = { "Composite:ImageSize": "3840x2160", "QuickTime:MediaDataSize": 100 };
  const files = [
    "https://x/Artemis Origins~orig.mp4",
    "https://x/Artemis Origins~large.mp4",
    "https://x/Artemis Origins~medium.mp4",
    "https://x/Artemis Origins~orig.MP4",
  ];
  const renditions = nasaRenditions(files, meta);
  assert.deepEqual(
    renditions.map((r) => [r.tag, r.width, r.height]),
    [
      ["large", 1920, 1080],
      ["orig", 3840, 2160],
    ],
  );
  // 文件名带空格也要转成可请求的 URL
  assert.ok(renditions.every((r) => r.url.includes("Artemis%20Origins~")));
});

test("非 16:9 的素材 large 档按真实比例缩，不强行凑 1920×1080", () => {
  const meta = { "Composite:ImageSize": "4096x2160", "QuickTime:MediaDataSize": 100 };
  const renditions = nasaRenditions(["/v/x~large.mp4", "/v/x~orig.mp4"], meta);
  assert.deepEqual(
    renditions.map((r) => [r.tag, r.width, r.height]),
    [
      ["large", 1920, 1012],
      ["orig", 4096, 2160],
    ],
  );
});

test("竖屏原生素材：large 不放大，1920×1080 的框装不下更高的 1080p 竖屏", () => {
  const meta = { "Composite:ImageSize": "608x1080", "QuickTime:MediaDataSize": 100 };
  const renditions = nasaRenditions(["/v/x~large.mp4"], meta);
  assert.deepEqual(
    renditions.map((r) => [r.tag, r.width, r.height]),
    [["large", 608, 1080]],
  );
});

test("orig 超过体积上限就不进候选，只留 large，避免下载几百 MB 以上的文件", () => {
  const big = { "Composite:ImageSize": "7680x2160", "QuickTime:MediaDataSize": 500 * 1024 * 1024 };
  const renditions = nasaRenditions(["/v/x~orig.mp4", "/v/x~large.mp4"], big);
  assert.deepEqual(
    renditions.map((r) => r.tag),
    ["large"],
  );

  const missingOrig = nasaRenditions(["/v/x~large.mp4"], { "Composite:ImageSize": "1920x1080" });
  assert.deepEqual(
    missingOrig.map((r) => r.tag),
    ["large"],
  );
});

test("拿不到原生尺寸时一个档位都不给，而不是瞎猜分辨率", () => {
  assert.deepEqual(nasaRenditions(["/v/x~large.mp4"], {}), []);
  assert.deepEqual(nasaRenditions(["/v/x~large.mp4"], { "Composite:ImageSize": "bad" }), []);
});

test("1080×1920 成片：NASA 放宽裁后下限到 1080，1080p 横屏 large 能通过", () => {
  const query = { width: 1080, height: 1920 };
  // 原本的下限是 round(1920/1.5)=1280，1080p 横屏裁后只有 1080 会被整批筛掉
  const picked = pickNasaRendition([{ tag: "large", width: 1920, height: 1080 }], query);
  assert.equal(picked?.tag, "large");
});

test("有 multiple 档位时选裁后最小的达标档：large 优先，省流量", () => {
  const query = { width: 1080, height: 1920 };
  const renditions = [
    { tag: "orig", width: 3840, height: 2160 },
    { tag: "large", width: 1920, height: 1080 },
  ];
  assert.equal(pickNasaRendition(renditions, query)?.tag, "large");
});

test("竖屏原生素材（608×1080）本身就是约 9:16，裁后高度 1080 可通过 1080×1920 成片", () => {
  const query = { width: 1080, height: 1920 };
  const picked = pickNasaRendition([{ tag: "large", width: 608, height: 1080 }], query);
  assert.equal(picked?.tag, "large");
});

test("720×1280 成片：下限是 round(1280/1.5)=853，1080p 横屏能按 large 通过", () => {
  const query = { width: 720, height: 1280 };
  const picked = pickNasaRendition([{ tag: "large", width: 1920, height: 1080 }], query);
  assert.equal(picked?.tag, "large");
  // 低于下限的 720p 档不给
  assert.equal(pickNasaRendition([{ tag: "medium", width: 1280, height: 720 }], query), null);
});

test("标签由标题、关键词与简介组成，去重后给贴合度打分用", () => {
  const tags = nasaTags({
    title: "TROPICS Rocket Launch",
    keywords: ["TROPICS", "Rocket Launch", "Rocket", "TROPICS"],
    description: "TROPICS Rocket Launch",
  });
  // 与标题完全相同的简介被去重，重复关键词也只留一份
  assert.equal(tags, "TROPICS Rocket Launch, TROPICS, Rocket Launch, Rocket");
  assert.equal(nasaTags({ keywords: ["A", "A", "B"] }), "A, B");
  const long = nasaTags({ title: "T", description: "x".repeat(500) });
  assert.ok(long.length < 260);
});

test("没有数字 id 时用稳定正整数兜底展示，同一 nasa_id 结果不变", () => {
  const a = nasaNumericId("Artemis Origins");
  const b = nasaNumericId("Artemis Origins");
  assert.equal(a, b);
  assert.ok(Number.isInteger(a) && a > 0);
  assert.notEqual(nasaNumericId("Artemis Origins"), nasaNumericId("Artemis II"));
});

test("来源注册表里 NASA 免密钥，Pixabay / Pexels 需要密钥", () => {
  const map = Object.fromEntries(MATERIAL_PROVIDERS.map((p) => [p.id, p.requiresKey]));
  assert.deepEqual(map, { pixabay: true, pexels: true, nasa: false });
});

test("mapLimit 保留输入顺序，并发不超过上限，单条失败向上抛", async () => {
  let running = 0;
  let peak = 0;
  const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.ok(peak <= 3);
  assert.ok(peak > 1);
  assert.deepEqual(await mapLimit([], 3, async () => 1), []);
});
