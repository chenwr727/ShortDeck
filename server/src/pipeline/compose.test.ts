import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AppConfig } from "../config.js";
import type { AudioManifest, CardSpec, MaterialManifest, TaskContext, Transcript } from "../types.js";
import {
  applyCoverFadeIn,
  clipSignature,
  composeFingerprint,
  enforceRenderContract,
  infoCardKey,
  isComposedOutput,
  isQualityReportCurrent,
  outputMarker,
  outputStamp,
  planParagraphs,
  shotDurations,
} from "./compose.js";
import { errorMessage } from "../errors.js";
import { QUALITY_REPORT_FILE } from "../services/quality.js";

const TIMELINE = { titleDuration: 1.6, interval: 0.2, padLead: 0, padTail: 0 };

test("有片头卡时跳过开场画面淡入，片尾淡出保留", () => {
  const render = { bgmVolume: 0.1, bgmFadeIn: 0.8, bgmFadeOut: 1.2, videoFadeIn: 0.5, videoFadeOut: 0.5 };

  assert.equal(applyCoverFadeIn(render, true).videoFadeIn, 0);
  assert.equal(applyCoverFadeIn(render, true).videoFadeOut, 0.5);
  // 没有片头时保持用户配置的淡入
  assert.equal(applyCoverFadeIn(render, false).videoFadeIn, 0.5);
});

function near(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
}

function transcriptOf(dialogues: { speaker: string; contents: string[] }[]): Transcript {
  return {
    title: "标题",
    paragraphs: [{ description: "", dialogues: dialogues.map((d) => ({ ...d, contentsTts: [...d.contents] })) }],
  };
}

function audioOf(durations: number[]): AudioManifest {
  const files = durations.map((duration, i) => ({ file: `1_1_${i + 1}.mp3`, duration, text: `第${i + 1}句` }));
  const total = durations.reduce((sum, d) => sum + d, 0);
  return {
    engine: "edge",
    model: "test",
    totalDuration: total,
    paragraphs: [{ index: 1, duration: total, dialogues: [{ speaker: "小简", voice: "v", duration: total, files }] }],
  };
}

test("标题插在首句前，句间留间隔", () => {
  const [plan] = planParagraphs(
    transcriptOf([{ speaker: "小简", contents: ["甲", "乙"] }]),
    audioOf([0.8, 0.7]),
    TIMELINE,
  );
  assert.ok(plan);

  assert.deepEqual(plan.cues[0], { text: "标题", start: 0, end: 1.6, style: "Title" });
  near(plan.sentences[0]?.start ?? -1, 1.6);
  near(plan.cues[1]?.start ?? -1, 1.6);
  near(plan.cues[1]?.end ?? -1, 2.4);
  near(plan.cues[2]?.start ?? -1, 2.6);
  near(plan.duration, 3.3);
});

test("多段时只有中间段落垫首尾留白", () => {
  const transcript: Transcript = {
    title: "标题",
    paragraphs: [
      { description: "", dialogues: [{ speaker: "小简", contents: ["甲"], contentsTts: ["甲"] }] },
      { description: "", dialogues: [{ speaker: "小简", contents: ["乙"], contentsTts: ["乙"] }] },
    ],
  };
  const audio = audioOf([0.8]);
  const files = audio.paragraphs[0]?.dialogues[0]?.files ?? [];
  audio.paragraphs.push({
    index: 2,
    duration: 0.8,
    dialogues: [{ speaker: "小简", voice: "v", duration: 0.8, files }],
  });
  audio.totalDuration = 1.6;

  const plans = planParagraphs(transcript, audio, { ...TIMELINE, padLead: 0.5, padTail: 0.5 });
  assert.equal(plans.length, 2);

  const [first, second] = plans;
  assert.ok(first && second);
  assert.equal(first.padLead, 0);
  near(first.padTail, 0.5);
  near(first.duration, 2.9);

  near(second.padLead, 0.5);
  assert.equal(second.padTail, 0);
  near(second.sentences[0]?.start ?? -1, 0.7);
  near(second.duration, 1.5);
});

/**
 * 回归：片头卡是靠 xfade 叠上来的，字幕若从交叉开始点就亮起，
 * 会直接压在还没退场的片头大字上（「老黄这次的回归」压「隐形推手」）。
 */
test("有片头卡时首段也要垫前置留白", () => {
  const transcript: Transcript = {
    title: "标题",
    paragraphs: [
      { description: "", dialogues: [{ speaker: "小简", contents: ["甲"], contentsTts: ["甲"] }] },
      { description: "", dialogues: [{ speaker: "小简", contents: ["乙"], contentsTts: ["乙"] }] },
    ],
  };
  const audio = audioOf([0.8]);
  const files = audio.paragraphs[0]?.dialogues[0]?.files ?? [];
  audio.paragraphs.push({
    index: 2,
    duration: 0.8,
    dialogues: [{ speaker: "小简", voice: "v", duration: 0.8, files }],
  });
  audio.totalDuration = 1.6;

  const opts = { titleDuration: 0, interval: 0, padLead: 0.5, padTail: 0.5 };
  const withoutCard = planParagraphs(transcript, audio, opts);
  assert.equal(withoutCard[0]?.padLead, 0, "没有片头时首段不该有前置留白");

  const withCard = planParagraphs(transcript, audio, { ...opts, leadCard: true });
  const first = withCard[0];
  assert.ok(first);
  near(first.padLead, 0.5);
  // 首句配音与字幕都要等片头退场后才开始
  near(first.sentences[0]?.start ?? -1, 0.5);
  near(first.cues[0]?.start ?? -1, 0.5);

  const withOutro = planParagraphs(transcript, audio, { ...opts, tailCard: true });
  near(withOutro[withOutro.length - 1]?.padTail ?? -1, 0.5);
  const plainOutro = planParagraphs(transcript, audio, opts);
  near(plainOutro[plainOutro.length - 1]?.padTail ?? -1, 0);
});

test("片段签名只随画面要素变化，与字幕无关", () => {
  const [plan] = planParagraphs(transcriptOf([{ speaker: "小简", contents: ["甲"] }]), audioOf([0.8]), TIMELINE);
  assert.ok(plan);

  const base = clipSignature(plan, path.join("missing", "a.mp4"), 1080, 1920, 24);
  assert.equal(base, clipSignature(plan, path.join("missing", "a.mp4"), 1080, 1920, 24));
  assert.notEqual(base, clipSignature(plan, path.join("missing", "a.mp4"), 1080, 1920, 30));
  assert.notEqual(base, clipSignature(plan, path.join("missing", "a.mp4"), 720, 1280, 24));
  assert.notEqual(base, clipSignature(plan, path.join("missing", "b.mp4"), 1080, 1920, 24));
  assert.notEqual(
    base,
    clipSignature(plan, [path.join("missing", "a.mp4"), path.join("missing", "b.mp4")], 1080, 1920, 24),
  );
  // 改字幕文案不该让片段缓存失效
  const edited = { ...plan, cues: plan.cues.map((cue) => ({ ...cue, text: `${cue.text}改` })) };
  assert.equal(base, clipSignature(edited, path.join("missing", "a.mp4"), 1080, 1920, 24));
});

test("段内切镜按句子边界切，总时长不变", () => {
  const [plan] = planParagraphs(
    transcriptOf([{ speaker: "小简", contents: ["甲", "乙", "丙", "丁"] }]),
    audioOf([1, 1, 1, 1]),
    { titleDuration: 0, interval: 0, padLead: 0, padTail: 0 },
  );
  assert.ok(plan);

  near(plan.duration, 4);
  assert.deepEqual(shotDurations(plan, 1), [4]);

  const two = shotDurations(plan, 2);
  assert.equal(two.length, 2);
  near(
    two.reduce((sum, d) => sum + d, 0),
    4,
  );
  near(two[0] ?? 0, 2);

  const three = shotDurations(plan, 3);
  assert.equal(three.length, 3);
  near(
    three.reduce((sum, d) => sum + d, 0),
    4,
  );
  near(three[0] ?? 0, 1);
});

test("没写完的成片不算完整产物，不能当缓存复用", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aisv-compose-"));
  const output = path.join(dir, "_output.mp4");
  const marker = `${output}.ok`;
  const fingerprint = "fp-abc123";
  const stamp = () => {
    const stat = fs.statSync(output);
    return `${stat.size}:${Math.round(stat.mtimeMs)}`;
  };

  // 合成中途被杀的残留文件：没有完成标记
  fs.writeFileSync(output, "partial");
  assert.equal(isComposedOutput(output, fingerprint), false);

  // 正常合完：指纹与文件戳都对得上
  fs.writeFileSync(marker, `${fingerprint}\n${stamp()}`, "utf-8");
  assert.equal(isComposedOutput(output, fingerprint), true);

  // 标记之后文件又被改过（截断/续写），同样不可复用
  fs.appendFileSync(output, "more");
  assert.equal(isComposedOutput(output, fingerprint), false);

  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * 回归：以前标记只存大小与 mtime，于是改了转场/字号/静音间隔之后，
 * 旧成片照样命中缓存，表现为「参数改了没反应」。
 */
test("参数变了旧成片就不该复用", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aisv-compose-"));
  const output = path.join(dir, "_output.mp4");
  const marker = `${output}.ok`;
  const stamp = () => {
    const stat = fs.statSync(output);
    return `${stat.size}:${Math.round(stat.mtimeMs)}`;
  };

  fs.writeFileSync(output, "video");
  fs.writeFileSync(marker, `fp-old\n${stamp()}`, "utf-8");

  assert.equal(isComposedOutput(output, "fp-old"), true);
  // 文件没动，但这次的参数指纹不同：必须重合成
  assert.equal(isComposedOutput(output, "fp-new"), false);

  // 老格式标记（只有戳，没有指纹行）无法判断参数，一律当过期处理
  fs.writeFileSync(marker, stamp(), "utf-8");
  assert.equal(isComposedOutput(output, "fp-old"), false);

  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * 回归：信息卡挂在素材清单上，早先成片指纹只收 videoPath，
 * 于是「素材页换了卡」指纹不变，点生成直接命中旧成片 —— 用户看到的是「换了没反应」。
 */
test("素材页换了信息卡，成片就不该复用", () => {
  const ctx = {
    input: "主题",
    options: { width: 1080, height: 1920 },
    workspace: path.join(os.tmpdir(), "aisv-ws"),
    signal: new AbortController().signal,
    log: () => {},
    markStage: () => {},
  } as unknown as TaskContext;
  const cfg = { TRANSITION_DURATION: "0.5", CAMERA_MOTION: "6", COLOR_GRADE: "5" } as unknown as AppConfig;
  const transcript = transcriptOf([{ speaker: "小简", contents: ["第一句"] }]);
  const audio = audioOf([2]);

  const materialWith = (infoCard?: CardSpec, extra?: CardSpec[]): MaterialManifest =>
    ({
      source: "pexels",
      items: [
        {
          id: 1,
          paragraph: 1,
          url: "https://example.com/a.mp4",
          duration: 4,
          searchTerms: [],
          infoCards: infoCard ? [infoCard, ...(extra ?? [])] : undefined,
        },
      ],
    }) as unknown as MaterialManifest;

  const cardWith = (patch: Partial<CardSpec> = {}): CardSpec => ({
    id: "info-1",
    kind: "info",
    compositionId: "PersonCard",
    title: "川普",
    label: "人物",
    accent: "#ff5a3c",
    durationSec: 5,
    ...patch,
  });

  const plain = composeFingerprint(ctx, transcript, audio, materialWith(), null, cfg, 24);
  const withCard = composeFingerprint(ctx, transcript, audio, materialWith(cardWith()), null, cfg, 24);
  const withOtherCard = composeFingerprint(
    ctx,
    transcript,
    audio,
    materialWith(cardWith({ title: "黄仁勋" })),
    null,
    cfg,
    24,
  );
  // 换抽帧预览图不影响成片画面（透明信息层不带底图），不该白跑一遍
  const withOtherStill = composeFingerprint(
    ctx,
    transcript,
    audio,
    materialWith(cardWith({ bgImage: "data:image/jpeg;base64,AAAA" })),
    null,
    cfg,
    24,
  );

  assert.notEqual(plain, withCard);
  assert.notEqual(withCard, withOtherCard);
  assert.equal(withCard, withOtherStill);
  // 同一段换成两张卡（或只动第二张），成片也要重做
  const withTwoCards = composeFingerprint(
    ctx,
    transcript,
    audio,
    materialWith(cardWith(), [cardWith({ id: "info-2", title: "黄仁勋" })]),
    null,
    cfg,
    24,
  );
  const withSecondChanged = composeFingerprint(
    ctx,
    transcript,
    audio,
    materialWith(cardWith(), [cardWith({ id: "info-2", title: "马斯克" })]),
    null,
    cfg,
    24,
  );
  assert.notEqual(withCard, withTwoCards);
  assert.notEqual(withTwoCards, withSecondChanged);
});

/**
 * 回归：片尾时长不在成片指纹里。
 *
 * 早先 `intro` 收的是 OUTRO_DURATION、`outro` 只收标题与账号 —— 片尾时长
 * 整个没进指纹。用户把片尾从 0 改成 3 秒，指纹不变，点生成直接命中旧成片，
 * 表现就是「改了没反应」。片头时长靠 titleDuration 单独收录，没漏。
 */
test("片尾时长改动必须让成片指纹变（否则改了没反应）", () => {
  const ctx = {
    input: "主题",
    options: { width: 1080, height: 1920 },
    workspace: path.join(os.tmpdir(), "aisv-ws"),
    signal: new AbortController().signal,
    log: () => {},
    markStage: () => {},
  } as unknown as TaskContext;
  const base = { TRANSITION_DURATION: "0.5", CAMERA_MOTION: "6", COLOR_GRADE: "5" } as unknown as AppConfig;
  const transcript = transcriptOf([{ speaker: "小简", contents: ["第一句"] }]);
  const audio = audioOf([2]);
  const material = {
    source: "pexels",
    items: [{ id: 1, paragraph: 1, url: "https://example.com/a.mp4", duration: 4, searchTerms: [] }],
  } as unknown as MaterialManifest;

  const fp = (patch: Record<string, unknown>) =>
    composeFingerprint(ctx, transcript, audio, material, null, { ...base, ...patch } as unknown as AppConfig, 24);

  const plain = fp({});
  assert.notEqual(fp({ OUTRO_DURATION: "3" }), plain, "改片尾时长后指纹应变化");
  assert.notEqual(fp({ OUTRO_TITLE: "下期见" }), plain, "改片尾文案后指纹应变化");
  assert.notEqual(fp({ TITLE_DURATION: "2.5" }), plain, "改片头时长后指纹应变化");
  assert.notEqual(fp({ CHAPTER_DURATION: "4" }), plain, "改章节卡时长后指纹应变化");

  // 片头与片尾各自独立：改一个不该被另一个的值顶替
  assert.notEqual(fp({ TITLE_DURATION: "2.5" }), fp({ OUTRO_DURATION: "3" }));
  assert.notEqual(fp({ TITLE_DURATION: "2.5" }), fp({ TITLE_DURATION: "2.5", OUTRO_DURATION: "3" }));
});

/**
 * 信息卡的渲染产物路径不能进指纹。
 *
 * 线上表现：工作区被复制或迁移后，stillPath 里的绝对路径变了，
 * 画面其实一模一样，成片却全部重合成一遍。
 */
test("信息卡指纹不因工作区路径变化而变", () => {
  const spec = {
    id: "info-1-PersonCard",
    kind: "info",
    compositionId: "PersonCard",
    paragraph: 1,
    title: "黄仁勋",
    label: "人物",
    accent: "#ff5a3c",
    durationSec: 5,
    fingerprint: "abc123",
    bgImage: "data:image/jpeg;base64," + "x".repeat(1000),
    stillPath: "D:/ws-a/cards/info-1.png",
  } as unknown as Parameters<typeof infoCardKey>[0];

  const moved = { ...spec, stillPath: "D:/ws-b/cards/info-1.png" } as typeof spec;
  assert.equal(infoCardKey(spec), infoCardKey(moved), "换工作区不该让指纹变");

  // 但参数指纹变了必须变 —— 否则改了卡面却没重渲
  const changed = { ...spec, fingerprint: "def456" } as typeof spec;
  assert.notEqual(infoCardKey(spec), infoCardKey(changed), "改卡面参数后指纹应变化");
});

/**
 * 结尾淡出不再压在最后一句上：没有片尾卡时末段尾巴等长于淡出秒数，
 * 淡出从字幕落下之后才开始；这段尾巴只加在最后一段。
 */
function twoParagraphInput() {
  const transcript: Transcript = {
    title: "标题",
    paragraphs: [
      { description: "", dialogues: [{ speaker: "小简", contents: ["甲"], contentsTts: ["甲"] }] },
      { description: "", dialogues: [{ speaker: "小简", contents: ["乙"], contentsTts: ["乙"] }] },
    ],
  };
  const audio = audioOf([0.8]);
  const files = audio.paragraphs[0]?.dialogues[0]?.files ?? [];
  audio.paragraphs.push({
    index: 2,
    duration: 0.8,
    dialogues: [{ speaker: "小简", voice: "v", duration: 0.8, files }],
  });
  audio.totalDuration = 1.6;
  return { transcript, audio };
}

test("tailHold 只垫在末段末尾，字幕与末句落点不被拖后", () => {
  const { transcript, audio } = twoParagraphInput();
  const plans = planParagraphs(transcript, audio, {
    titleDuration: 0,
    interval: 0,
    padLead: 0.5,
    padTail: 0.5,
    tailHold: 0.5,
  });
  const [first, second] = plans;
  assert.ok(first && second);
  near(first.padTail, 0.5);
  near(second.padTail, 0.5);
  near(second.duration, 0.8 + 0.5 + 0.5);
  // 字幕仍在念完时结束，不跟着尾巴一起拖长
  const lastCue = second.cues[second.cues.length - 1];
  near(lastCue?.end ?? -1, 0.5 + 0.8);
});

test("没有转场时 tailHold 同样生效，且只影响末段", () => {
  const { transcript, audio } = twoParagraphInput();
  const plans = planParagraphs(transcript, audio, {
    titleDuration: 0,
    interval: 0,
    padLead: 0,
    padTail: 0,
    tailHold: 0.5,
  });
  near(plans[0]?.padTail ?? -1, 0);
  near(plans[1]?.padTail ?? -1, 0.5);
  near(plans[1]?.duration ?? -1, 1.3);
});

test("动效档位进入成片指纹：非 standard 必须重合成，standard 与缺省一致", () => {
  const ctx = {
    input: "主题",
    options: { width: 1080, height: 1920 },
    workspace: path.join(os.tmpdir(), "aisv-ws"),
    signal: new AbortController().signal,
    log: () => {},
    markStage: () => {},
  } as unknown as TaskContext;
  const base = { TRANSITION_DURATION: "0.5", CAMERA_MOTION: "6", COLOR_GRADE: "5" } as unknown as AppConfig;
  const transcript = transcriptOf([{ speaker: "小简", contents: ["第一句"] }]);
  const audio = audioOf([2]);
  const material = {
    source: "pexels",
    items: [{ id: 1, paragraph: 1, url: "https://example.com/a.mp4", duration: 4, searchTerms: [] }],
  } as unknown as MaterialManifest;
  const fp = (patch: Record<string, unknown>) =>
    composeFingerprint(ctx, transcript, audio, material, null, { ...base, ...patch } as unknown as AppConfig, 24);
  const plain = fp({});
  assert.equal(fp({ ANIMATION_STYLE: "standard" }), plain, "standard 档位不应改变旧成片指纹");
  assert.notEqual(fp({ ANIMATION_STYLE: "calm" }), plain, "切到 calm 后旧成片必须重合成");
  assert.notEqual(fp({ ANIMATION_STYLE: "lively" }), plain, "切到 lively 后旧成片必须重合成");
  assert.notEqual(fp({ ANIMATION_STYLE: "calm" }), fp({ ANIMATION_STYLE: "lively" }));
});

test("成片验收报告与成片文件戳/指纹对得上才算当前，文件被换或报告缺失即失效", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aisv-quality-"));
  try {
    const output = path.join(dir, "_output.mp4");
    fs.writeFileSync(output, "fake-mp4-bytes", "utf-8");
    fs.writeFileSync(outputMarker(output), `fp-1\n${outputStamp(output)}`, "utf-8");
    const report = {
      checkedAt: new Date().toISOString(),
      status: "pass",
      checks: [{ id: "container", status: "pass", detail: "MP4 容器" }],
      counts: { pass: 1, warn: 0, fail: 0 },
      fingerprint: "fp-1",
      outputStamp: outputStamp(output),
    };
    fs.writeFileSync(path.join(dir, QUALITY_REPORT_FILE), JSON.stringify(report), "utf-8");

    assert.equal(isQualityReportCurrent(output, dir, "fp-1"), true, "指纹与文件戳一致时为当前报告");
    assert.equal(isQualityReportCurrent(output, dir, "fp-2"), false, "参数指纹变了旧报告失效");
    assert.equal(isQualityReportCurrent(output, dir), true, "不传指纹时只核对文件戳");

    // 成片被改写：大小/时间戳变了，旧报告失效
    fs.writeFileSync(output, "fake-mp4-bytes-changed-size", "utf-8");
    assert.equal(isQualityReportCurrent(output, dir, "fp-1"), false);

    // 报告被删 / 成片被删
    fs.rmSync(path.join(dir, QUALITY_REPORT_FILE));
    assert.equal(isQualityReportCurrent(output, dir, "fp-1"), false);
    fs.rmSync(output);
    assert.equal(isQualityReportCurrent(output, dir, "fp-1"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("渲染前契约自检：对得上就通过并记日志；句数与配音不等时停止合成并说明原因", () => {
  const ctx = {
    input: "主题",
    options: { width: 1080, height: 1920, fps: 24 },
    workspace: path.join(os.tmpdir(), "aisv-ws"),
    signal: new AbortController().signal,
    log: (text: string | { zh: string; en: string }, level?: string) => {
      logs.push(`${level ?? "info"}:${typeof text === "string" ? text : text.zh}`);
    },
    markStage: () => {},
  } as unknown as TaskContext;
  const logs: string[] = [];
  const transcript = transcriptOf([{ speaker: "小简", contents: ["第一句"] }]);
  const audio = audioOf([2]);
  const material = {
    source: "pexels",
    items: [
      {
        id: 1,
        paragraph: 1,
        url: "https://example.com/a.mp4",
        duration: 4,
        searchTerms: [],
        // 指向一个真实存在的文件，避免触发素材缺失提醒
        videoPath: process.execPath,
      },
    ],
  } as unknown as MaterialManifest;

  const report = enforceRenderContract(ctx, transcript, audio, material, null);
  assert.equal(report.ok, true);
  assert.ok(logs.some((line) => line.includes("预渲染契约自检通过")));

  // 台词 2 句但配音只有 1 条：句数不等 → 阻断
  const twoSentences = transcriptOf([{ speaker: "小简", contents: ["第一句", "第二句"] }]);
  logs.length = 0;
  let thrown: unknown;
  try {
    enforceRenderContract(ctx, twoSentences, audio, material, null);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, "应当抛出契约失败");
  const message = errorMessage(thrown, "zh");
  assert.ok(message.includes("渲染前契约自检未通过"), message);
  assert.ok(message.includes("段") || message.includes("配音") || message.includes("句"), message);
  assert.ok(
    logs.some((line) => line.includes("预渲染契约自检未通过")),
    "应记阻断日志",
  );
  assert.ok(
    logs.some((line) => line.startsWith("error:契约阻断")),
    "应逐条记阻断项",
  );
});
