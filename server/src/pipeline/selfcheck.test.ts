import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type {
  AudioManifest,
  CardManifest,
  CardSpec,
  MaterialItem,
  MaterialManifest,
  ParagraphScenePlan,
  Transcript,
} from "../types.js";
import { checkRenderContract, type ContractReport, type RenderContractInput } from "./selfcheck.js";

/** 一个真实存在的文件路径，让 videoPath 的存在性检查默认通过（不落任何临时文件） */
const EXISTING_VIDEO = fileURLToPath(import.meta.url);

/** 按每段的句数造台词：counts = [2, 3] 表示两段分别有 2 句、3 句（可按对话拆分） */
function transcriptOf(counts: number[], splitDialogues = false): Transcript {
  return {
    title: "测试标题",
    paragraphs: counts.map((count, paragraphIndex) => {
      const sentences = Array.from({ length: count }, (_, i) => `第${paragraphIndex + 1}段第${i + 1}句。`);
      const dialogues = splitDialogues
        ? sentences.map((sentence) => ({
            speaker: "甲",
            contents: [sentence],
            contentsTts: [sentence],
          }))
        : [
            {
              speaker: "甲",
              contents: sentences,
              contentsTts: sentences,
            },
          ];
      return { description: `第${paragraphIndex + 1}段`, dialogues };
    }),
  };
}

/** 与台词一一对应的配音清单 */
function audioOf(transcript: Transcript, patch: (audio: AudioManifest) => void = () => {}): AudioManifest {
  const audio: AudioManifest = {
    engine: "edge",
    model: "test",
    totalDuration: 10,
    paragraphs: transcript.paragraphs.map((paragraph, paragraphIndex) => ({
      index: paragraphIndex + 1,
      duration: 5,
      dialogues: paragraph.dialogues.map((dialogue) => ({
        speaker: dialogue.speaker,
        voice: "zh-CN-Test",
        duration: 5,
        files: dialogue.contents.map((text, i) => ({
          file: `p${paragraphIndex + 1}-${i + 1}.mp3`,
          duration: 1,
          text,
        })),
      })),
    })),
  };
  patch(audio);
  return audio;
}

function materialOf(paragraphCount: number, patch: (items: MaterialItem[]) => void = () => {}): MaterialManifest {
  const items: MaterialItem[] = Array.from({ length: paragraphCount }, (_, i) => ({
    id: i + 1,
    url: `https://example.com/${i + 1}`,
    duration: 5,
    width: 1920,
    height: 1080,
    tags: "",
    views: 0,
    isAiGenerated: false,
    imageUrl: "",
    videoPath: EXISTING_VIDEO,
    paragraph: i + 1,
    searchTerms: [],
  }));
  patch(items);
  return { source: "pixabay", items };
}

function cardOf(patch: Partial<CardSpec> = {}): CardSpec {
  return {
    id: "info-1",
    kind: "info",
    compositionId: "ListCard",
    title: "要点",
    label: "",
    accent: "#ff5a3c",
    durationSec: 3,
    ...patch,
  };
}

/** 默认的一份完全合法的输入：两段、每段 3 句、配音与素材齐全 */
function validInput(): RenderContractInput {
  const transcript = transcriptOf([3, 3]);
  return {
    transcript,
    audio: audioOf(transcript),
    material: materialOf(2),
    cards: null,
    width: 1080,
    height: 1920,
  };
}

function check(input: RenderContractInput): ContractReport {
  return checkRenderContract(input);
}

function codes(report: ContractReport): string[] {
  return report.issues.map((issue) => issue.code);
}

function only(report: ContractReport, code: string): boolean {
  return report.issues.length > 0 && report.issues.every((issue) => issue.code === code);
}

test("合法输入：ok 为 true，errors/warnings 为空，counts 与 issues 对齐", () => {
  const report = check(validInput());
  assert.equal(report.ok, true);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.counts, { error: 0, warning: 0 });
});

test("聚合规则：errors 在前、warnings 在后，各自都是 issues 的子集且计数一致", () => {
  const input = validInput();
  // 第 1 段缺素材（error）+ 第 2 段素材 videoPath 不存在（warning）
  input.material = materialOf(2, (items) => {
    items.splice(0, 1);
    items[0]!.videoPath = "/no/such/video.mp4";
  });
  const report = check(input);
  assert.equal(report.ok, false);
  assert.deepEqual(
    report.issues.map((issue) => issue.level),
    ["error", "warning"],
  );
  assert.deepEqual(
    report.errors,
    report.issues.filter((issue) => issue.level === "error"),
  );
  assert.deepEqual(
    report.warnings,
    report.issues.filter((issue) => issue.level === "warning"),
  );
  assert.deepEqual(report.counts, { error: report.errors.length, warning: report.warnings.length });
  assert.equal(report.issues[0]!.code, "material-missing");
  assert.equal(report.issues[0]!.paragraph, 1);
});

test("有 warning 但无 error 时 ok 仍为 true", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.fallback = true;
    items[1]!.videoPath = "/no/such/video.mp4";
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.equal(report.errors.length, 0);
  assert.equal(report.warnings.length, 2);
  assert.deepEqual(codes(report), ["material-fallback", "material-video"]);
});

test("纯函数：不改动传入对象，重复调用结果一致", () => {
  const input = validInput();
  const before = JSON.stringify(input);
  const first = check(input);
  const second = check(input);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(first, second);
});

// ——— 画幅 ———

test("画幅非法（0 / 负数 / NaN）报 error canvas-invalid", () => {
  for (const [width, height] of [
    [0, 1920],
    [1080, -1],
    [Number.NaN, 1920],
  ] as const) {
    const input = { ...validInput(), width, height };
    const report = check(input);
    assert.equal(report.ok, false);
    assert.deepEqual(codes(report), ["canvas-invalid"]);
    assert.equal(report.issues[0]!.paragraph, undefined);
  }
});

// ——— 配音契约 ———

test("配音条数与台词句数不等：error audio-mismatch，标出段落号", () => {
  const transcript = transcriptOf([2, 3]);
  const audio = audioOf(transcript, (a) => {
    a.paragraphs[0]!.dialogues[0]!.files.pop();
  });
  const report = check({ ...validInput(), transcript, audio, material: materialOf(2) });
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["audio-mismatch"]);
  assert.equal(report.errors[0]!.paragraph, 1);
  assert.match(report.errors[0]!.message, /2 句/);
  assert.match(report.errors[0]!.message, /1 条/);
});

test("多轮对话的 contents 展平计数：跨 dialogue 的文件数对得上就不报", () => {
  const transcript = transcriptOf([3, 2], true);
  const audio = audioOf(transcript);
  const report = check({ ...validInput(), transcript, audio, material: materialOf(2) });
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
});

test("缺整段配音：error audio-missing", () => {
  const transcript = transcriptOf([2, 2]);
  const audio = audioOf(transcript, (a) => {
    a.paragraphs.splice(1, 1);
  });
  const report = check({ ...validInput(), transcript, audio, material: materialOf(2) });
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["audio-missing"]);
  assert.equal(report.errors[0]!.paragraph, 2);
});

test("整段没有配音文件（files 为空）：error audio-missing", () => {
  const transcript = transcriptOf([2, 2]);
  const audio = audioOf(transcript, (a) => {
    a.paragraphs[0]!.dialogues[0]!.files = [];
  });
  const report = check({ ...validInput(), transcript, audio, material: materialOf(2) });
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["audio-missing"]);
  assert.equal(report.errors[0]!.paragraph, 1);
});

test("配音文件条目缺文件名：error audio-missing", () => {
  const transcript = transcriptOf([2, 2]);
  const audio = audioOf(transcript, (a) => {
    a.paragraphs[1]!.dialogues[0]!.files[0]!.file = "  ";
  });
  const report = check({ ...validInput(), transcript, audio, material: materialOf(2) });
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["audio-missing"]);
  assert.match(report.errors[0]!.message, /第 1 条配音缺少文件名/);
});

test("配音清单出现重复段落号：error audio-mismatch", () => {
  const transcript = transcriptOf([2, 2]);
  const audio = audioOf(transcript, (a) => {
    const duplicate = JSON.parse(JSON.stringify(a.paragraphs[0])) as AudioManifest["paragraphs"][number];
    // 多加一条同段落号的配音（只多 0 条文件，避免叠加成 mismatch）
    a.paragraphs.push(duplicate);
  });
  const report = check({ ...validInput(), transcript, audio, material: materialOf(2) });
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["audio-mismatch"]);
  assert.equal(report.errors[0]!.paragraph, 1);
  assert.match(report.errors[0]!.message, /出现 2 次/);
});

test("配音清单为部分清单（partial）：error audio-partial", () => {
  const transcript = transcriptOf([2, 2]);
  const audio = audioOf(transcript, (a) => {
    a.partial = true;
  });
  const report = check({ ...validInput(), transcript, audio, material: materialOf(2) });
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["audio-partial"]);
});

test("配音清单有多余段落号：只作 warning audio-extra", () => {
  const transcript = transcriptOf([2, 2]);
  const audio = audioOf(transcript, (a) => {
    a.paragraphs.push({ index: 9, duration: 1, dialogues: [] });
  });
  const report = check({ ...validInput(), transcript, audio, material: materialOf(2) });
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["audio-extra"]);
  assert.equal(report.warnings[0]!.level, "warning");
});

// ——— 素材契约 ———

test("缺少某段素材：error material-missing，标出段落号", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items.splice(1, 1);
  });
  const report = check(input);
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["material-missing"]);
  assert.equal(report.errors[0]!.paragraph, 2);
});

test("同一段落多个素材项：warning material-duplicate，取第一个，不报 error", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items.push({ ...items[0]!, id: 99 });
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["material-duplicate"]);
  assert.equal(report.warnings[0]!.paragraph, 1);
});

test("fallback 素材：只作 warning material-fallback，不再叠报 videoPath", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.fallback = true;
    items[0]!.videoPath = "";
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["material-fallback"]);
});

test("videoPath 为空或文件不存在：warning material-video", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.videoPath = "";
    items[1]!.videoPath = "/definitely/not/here/clip.mp4";
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["material-video", "material-video"]);
});

test("素材项段落号超出剧本范围：warning material-range，且不影响实际段落校验", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items.push({ ...items[0]!, paragraph: 7, id: 7 });
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["material-range"]);
  assert.equal(report.warnings[0]!.paragraph, 7);
});

// ——— 信息卡：区间 ———

test("信息卡区间允许留空：10 句只配 [2..5]、[6..9] 两段也不报区间问题", () => {
  const transcript = transcriptOf([10]);
  const input: RenderContractInput = {
    transcript,
    audio: audioOf(transcript),
    material: materialOf(1),
    cards: null,
    width: 1080,
    height: 1920,
  };
  input.material = materialOf(1, (items) => {
    items[0]!.infoCards = [
      cardOf({ id: "a", fromSentence: 2, toSentence: 5 }),
      cardOf({ id: "b", fromSentence: 6, toSentence: 9 }),
    ];
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
});

test("信息卡 fromSentence/toSentence 未成对：error info-range-unpaired", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.infoCards = [cardOf({ fromSentence: 0 })];
  });
  const report = check(input);
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["info-range-unpaired"]);
  assert.equal(report.errors[0]!.paragraph, 1);
});

test("信息卡区间倒置（from > to）：error info-range-reversed", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.infoCards = [cardOf({ fromSentence: 2, toSentence: 1 })];
  });
  const report = check(input);
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["info-range-reversed"]);
});

test("信息卡区间越界（负数 / to 超过 count-1 / 非整数）：error info-range-bounds", () => {
  for (const range of [
    { fromSentence: -1, toSentence: 1 },
    { fromSentence: 0, toSentence: 3 },
    { fromSentence: 0.5, toSentence: 1 },
  ]) {
    const input = validInput();
    input.material = materialOf(2, (items) => {
      items[0]!.infoCards = [cardOf(range)];
    });
    const report = check(input);
    assert.equal(report.ok, false);
    assert.deepEqual(codes(report), ["info-range-bounds"], JSON.stringify(range));
  }
});

test("同段信息卡区间重叠：只作 warning info-overlap，不报 error", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.infoCards = [
      cardOf({ id: "a", fromSentence: 0, toSentence: 1 }),
      cardOf({ id: "b", fromSentence: 1, toSentence: 2 }),
    ];
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["info-overlap"]);
  assert.match(report.warnings[0]!.message, /\[0\.\.1\]/);
  assert.match(report.warnings[0]!.message, /\[1\.\.2\]/);
});

test("非法区间不再连带报 quote 告警：quote 退回按整段溯源", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    // 区间颠倒（error），但 quote 能在整段里找到 → 不应再报 quote-unmatched
    items[0]!.infoCards = [
      cardOf({
        fromSentence: 2,
        toSentence: 1,
        beats: [
          { text: "要点一", quote: "第1段第1句" },
          { text: "要点二", quote: "第1段第3句" },
        ],
      }),
    ];
  });
  const report = check(input);
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["info-range-reversed"]);
});

// ——— 信息卡：quote 溯源 ———

test("信息卡 quote 去标点空白匹配：句区间内能找到就不报", () => {
  const transcript: Transcript = {
    title: "T",
    paragraphs: [
      {
        description: "d",
        dialogues: [{ speaker: "甲", contents: ["好，今天我们先聊聊这个。", "第二句在这里。"], contentsTts: ["", ""] }],
      },
    ],
  };
  const input: RenderContractInput = {
    transcript,
    audio: audioOf(transcript),
    material: materialOf(1, (items) => {
      items[0]!.infoCards = [
        cardOf({
          fromSentence: 0,
          toSentence: 0,
          beats: [
            { text: "要点一", quote: "今天 我们" },
            { text: "要点二", quote: "我们先聊聊" },
          ],
          compare: {
            left: { name: "甲", stance: "先聊", quote: "好今天我们先聊聊" },
            right: { name: "乙", stance: "不聊", quote: "第二句在这里" },
          },
          timeline: [{ time: "现在", text: "节点", quote: "先聊聊" }],
          stat: { value: "1" },
          statQuote: "今天我们先聊聊这个",
        }),
      ];
    }),
    cards: null,
    width: 1080,
    height: 1920,
  };
  // right.quote 落在第二句，但声明区间只有句 0 → 只有这一条该报
  let report = check(input);
  assert.deepEqual(codes(report), ["quote-unmatched"]);
  assert.match(report.warnings[0]!.message, /compare\.right\.quote/);
  // 把右栏 quote 换到句 0 内后全部对上
  input.material = materialOf(1, (items) => {
    items[0]!.infoCards = [
      cardOf({
        fromSentence: 0,
        toSentence: 0,
        beats: [
          { text: "要点一", quote: "今天 我们" },
          { text: "要点二", quote: "我们先聊聊" },
        ],
        compare: {
          left: { name: "甲", stance: "先聊", quote: "好今天我们先聊聊" },
          right: { name: "乙", stance: "不聊", quote: "聊聊这个" },
        },
        timeline: [{ time: "现在", text: "节点", quote: "先聊聊" }],
        stat: { value: "1" },
        statQuote: "今天我们先聊聊这个",
      }),
    ];
  });
  report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
});

test("信息卡 quote 落在声明区间之外：warning quote-unmatched，提示出场时机不生效", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.infoCards = [
      cardOf({
        fromSentence: 0,
        toSentence: 0,
        beats: [
          { text: "要点一", quote: "第1段第1句" },
          { text: "要点二", quote: "第1段第3句" },
        ],
      }),
    ];
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["quote-unmatched"]);
  assert.match(report.warnings[0]!.message, /第1段第3句/);
  assert.match(report.warnings[0]!.message, /不会生效/);
  assert.match(report.warnings[0]!.message, /0 起第 0~0 句/);
});

test("信息卡未声明句区间：quote 按整段溯源，跨句也能找到", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.infoCards = [cardOf({ beats: [{ text: "要点一", quote: "第1段第3句" }] })];
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
});

test("quote 去标点后不足 2 个字或找不到：都报 warning quote-unmatched", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.infoCards = [
      cardOf({
        beats: [
          { text: "太短", quote: "第。" },
          { text: "没有", quote: "台词里根本没有这句话" },
        ],
        timeline: [{ time: "现在", text: "节点", quote: "纯属虚构" }],
      }),
    ];
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["quote-unmatched", "quote-unmatched", "quote-unmatched"]);
  assert.match(report.warnings[0]!.message, /不足 2 个字/);
  assert.match(report.warnings[1]!.message, /未在整段台词中找到/);
});

// ——— 分镜契约 ———

function sceneOf(
  template: CardSpec["compositionId"],
  fromSentence: number,
  toSentence: number,
  patch: Partial<CardSpec> = {},
): ParagraphScenePlan["scenes"][number] {
  return {
    fromSentence,
    toSentence,
    spec: cardOf({ compositionId: template, title: "场景", ...patch }),
  };
}

test("分镜连续覆盖 0..count-1：无 error、无 warning", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.scenePlan = {
      scenes: [
        sceneOf("StatementCard", 0, 0, { title: "开场" }),
        sceneOf("CompareCard", 1, 1, {
          title: "对比",
          compare: {
            left: { name: "甲", stance: "先聊", quote: "第1段第2句" },
            right: { name: "乙", stance: "不聊", quote: "第1段第2句" },
          },
        }),
        sceneOf("WheelCard", 2, 2, { title: "结果", wheel: { items: ["第1段第3句", "别的", "词"] } }),
      ],
    };
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
});

test("分镜有空洞：error scene-gap，消息列出未被覆盖的句下标", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.scenePlan = {
      scenes: [sceneOf("StatementCard", 0, 0), sceneOf("StatementCard", 2, 2)],
    };
  });
  const report = check(input);
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["scene-gap"]);
  assert.match(report.errors[0]!.message, /句下标 1 没有场景覆盖/);
});

test("分镜区间重叠：error scene-overlap，消息列出重复覆盖的句下标", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.scenePlan = {
      scenes: [sceneOf("StatementCard", 0, 1), sceneOf("StatementCard", 1, 2)],
    };
  });
  const report = check(input);
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["scene-overlap"]);
  assert.match(report.errors[0]!.message, /句下标 1 被多个场景/);
});

test("分镜区间越界 / 倒置 / 非整数 / 缺失字段：error scene-range", () => {
  const cases: ParagraphScenePlan["scenes"][] = [
    [
      { fromSentence: 0, toSentence: 2, spec: cardOf() },
      { fromSentence: 3, toSentence: 4, spec: cardOf() },
    ],
    [{ fromSentence: -1, toSentence: 1, spec: cardOf() }],
    [{ fromSentence: 2, toSentence: 0, spec: cardOf() }],
    [{ fromSentence: 0.5, toSentence: 1, spec: cardOf() }],
    [{ fromSentence: Number.NaN, toSentence: 1, spec: cardOf() }],
    [{ fromSentence: 0, toSentence: undefined as unknown as number, spec: cardOf() }],
  ];
  for (const scenes of cases) {
    const input = validInput();
    input.material = materialOf(2, (items) => {
      items[0]!.scenePlan = { scenes };
    });
    const report = check(input);
    assert.equal(report.ok, false);
    const rangeErrors = report.errors.filter((issue) => issue.code === "scene-range");
    assert.ok(rangeErrors.length > 0, JSON.stringify(scenes));
    assert.equal(rangeErrors[0]!.paragraph, 1);
  }
});

test("分镜 scenes 为空：error scene-gap", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.scenePlan = { scenes: [] };
  });
  const report = check(input);
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["scene-gap"]);
});

test("分镜区间集合完整但数组顺序错乱：error scene-order", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.scenePlan = {
      scenes: [sceneOf("StatementCard", 1, 2), sceneOf("StatementCard", 0, 0)],
    };
  });
  const report = check(input);
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["scene-order"]);
});

test("分镜 quote 只在本场景覆盖句里溯源：跨场景/不存在都报 warning", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.scenePlan = {
      scenes: [
        sceneOf("ListCard", 0, 0, {
          beats: [
            { text: "要点一", quote: "第1段第1句" },
            { text: "要点二", quote: "第1段第2句" },
          ],
        }),
        sceneOf("StatementCard", 1, 2, {
          beats: [{ text: "要点", quote: "第1段第2句" }],
          statQuote: "第1段第1句",
          timeline: [{ time: "现在", text: "节点", quote: "第1段第1句" }],
        }),
      ],
    };
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["quote-unmatched", "quote-unmatched", "quote-unmatched"]);
  for (const warning of report.warnings) {
    assert.match(warning.message, /本场景覆盖的台词/);
  }
});

test("分镜 wheel 答案必须在本场景覆盖句里：缺失/过短/跨场景都报 warning", () => {
  const build = (items: string[]): RenderContractInput => {
    const input = validInput();
    input.material = materialOf(2, (items0) => {
      items0[0]!.scenePlan = {
        scenes: [sceneOf("WheelCard", 0, 3 - 1, { title: "结果", wheel: { items } })],
      };
    });
    return input;
  };
  // 答案在场景内 → 不报
  let report = check(build(["第1段第3句", "干扰项一", "干扰项二"]));
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
  // 答案不在场景内 → warning
  report = check(build(["别的答案", "干扰项一", "干扰项二"]));
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["quote-unmatched"]);
  assert.match(report.warnings[0]!.message, /wheel 答案/);
  // 答案去标点后不足 2 个字 → warning
  report = check(build(["好", "干扰项一", "干扰项二"]));
  assert.deepEqual(codes(report), ["quote-unmatched"]);
  assert.match(report.warnings[0]!.message, /不足 2 个字/);
});

test("分镜未覆盖到的段落不检查其 quote；没有 scenePlan 的段落不受影响", () => {
  const input = validInput();
  input.material = materialOf(2, (items) => {
    // 第 1 段有分镜，第 2 段没有：第 2 段不会报 scene-gap
    items[0]!.scenePlan = { scenes: [sceneOf("StatementCard", 0, 2)] };
  });
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
});

// ——— 文案溢出（全部只作 warning） ———

test("标题按字宽检查：14 汉字超限、28 半角字符正好不超、29 半角超限", () => {
  const build = (title: string): RenderContractInput => {
    const input = validInput();
    input.material = materialOf(2, (items) => {
      items[0]!.infoCards = [cardOf({ title })];
    });
    return input;
  };
  assert.deepEqual(check(build("四个字标题")).issues, []);
  assert.deepEqual(check(build("汉".repeat(14))).issues, []);
  assert.deepEqual(
    check(build("汉".repeat(15))).issues.map((i) => i.code),
    ["text-overflow"],
  );
  // 半角按 0.5 字算：28 个半角 = 14 字不超；29 个 = 14.5 字超限
  assert.deepEqual(check(build("a".repeat(28))).issues, []);
  const half = check(build("a".repeat(29)));
  assert.deepEqual(codes(half), ["text-overflow"]);
  assert.match(half.warnings[0]!.message, /宽度 14\.5 字/);
});

test("章节卡标题上限 12；人物卡标题上限 18；Statement/Underline 等在分镜里用各自模板上限", () => {
  // 章节卡（cards.items）：12 汉字不超 MAX_CHAPTER=12，13 汉字超
  let input = validInput();
  input.cards = {
    items: [
      cardOf({ id: "chapter-2", kind: "chapter", compositionId: "ChapterCard", paragraph: 2, title: "汉".repeat(12) }),
    ],
  };
  let report = check(input);
  assert.deepEqual(report.issues, []);
  input.cards = {
    items: [
      cardOf({ id: "chapter-2", kind: "chapter", compositionId: "ChapterCard", paragraph: 2, title: "汉".repeat(13) }),
    ],
  };
  report = check(input);
  assert.deepEqual(codes(report), ["text-overflow"]);
  assert.equal(report.warnings[0]!.paragraph, 2);

  // 人物卡（infoCards）：按 normalizeCard 的 18 字上限，18 汉字不报、19 汉字超
  input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.infoCards = [cardOf({ compositionId: "PersonCard", title: "汉".repeat(18) })];
  });
  report = check(input);
  assert.deepEqual(report.issues, []);
  input.material = materialOf(2, (items) => {
    items[0]!.infoCards = [cardOf({ compositionId: "PersonCard", title: "汉".repeat(19) })];
  });
  report = check(input);
  assert.deepEqual(codes(report), ["text-overflow"]);

  // StatementCard（分镜）：18 汉字不报、19 汉字超 MAX_STATEMENT_TITLE=18
  input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.scenePlan = {
      scenes: [sceneOf("StatementCard", 0, 2, { title: "汉".repeat(18) })],
    };
  });
  report = check(input);
  assert.deepEqual(report.issues, []);
  input.material = materialOf(2, (items) => {
    items[0]!.scenePlan = {
      scenes: [sceneOf("StatementCard", 0, 2, { title: "汉".repeat(19) })],
    };
  });
  report = check(input);
  assert.deepEqual(codes(report), ["text-overflow"]);

  // UnderlineCard（分镜）：12 汉字不报、13 汉字超 MAX_UNDERLINE_TITLE=12
  input = validInput();
  input.material = materialOf(2, (items) => {
    items[0]!.scenePlan = {
      scenes: [sceneOf("UnderlineCard", 0, 2, { title: "汉".repeat(12) })],
    };
  });
  report = check(input);
  assert.deepEqual(report.issues, []);
  input.material = materialOf(2, (items) => {
    items[0]!.scenePlan = {
      scenes: [sceneOf("UnderlineCard", 0, 2, { title: "汉".repeat(13) })],
    };
  });
  report = check(input);
  assert.ok(report.issues.every((i) => i.code === "text-overflow"));
  assert.match(report.warnings[0]!.message, /title/);
});

test("各类字段溢出：beats / compare / note / timeline / stat.value / passage / wheel 都只告警", () => {
  const longText = "一二三四五六七八九十";
  const cases: { label: string; patch: Partial<CardSpec>; template?: CardSpec["compositionId"] }[] = [
    { label: "beats[0].text", patch: { beats: [{ text: `${longText}一二三四五`, quote: "" }] } },
    { label: "beats[0].text", template: "FlowCard", patch: { beats: [{ text: `${longText}一二三`, quote: "" }] } },
    {
      label: "compare.left.stance",
      patch: {
        compare: {
          left: { name: "甲", stance: "一二三四五六七八九十一二三四五六七八九十一二三四五" },
          right: { name: "乙", stance: "短" },
        },
      },
    },
    {
      label: "compare.left.note",
      patch: {
        compare: {
          left: { name: "甲", stance: "短", note: "一二三四五六七八九十一二三四五六七八九十一二三" },
          right: { name: "乙", stance: "短" },
        },
      },
    },
    { label: "timeline[0].text", patch: { timeline: [{ time: "现在", text: `${longText}一二三四五六七` }] } },
    { label: "stat.value", patch: { stat: { value: "一二三四五六七八九十一" } } },
    { label: "passage", template: "UnderlineCard", patch: { passage: "一二三四五六七八九十".repeat(6) } },
    { label: "wheel.items[0]", template: "WheelCard", patch: { wheel: { items: ["一二三四五六七八九", "乙", "丙"] } } },
    {
      label: "wheel.note",
      template: "WheelCard",
      patch: { wheel: { items: ["甲", "乙", "丙"], note: "一二三四五六七八九十一二三四五六七" } },
    },
  ];
  for (const item of cases) {
    const input = validInput();
    const template = item.template;
    input.material = materialOf(2, (items) => {
      if (template) {
        // 场景专用模板走分镜
        items[0]!.scenePlan = { scenes: [sceneOf(template, 0, 2, item.patch)] };
      } else {
        items[0]!.infoCards = [cardOf(item.patch)];
      }
    });
    const report = check(input);
    assert.equal(report.ok, true, item.label);
    assert.ok(
      report.warnings.some((issue) => issue.code === "text-overflow" && issue.message.includes(item.label)),
      `${item.label}: ${JSON.stringify(report.issues)}`,
    );
    assert.equal(report.errors.length, 0, item.label);
  }
});

test("passage 上限按去标点后的正文字宽 52 计算：带标点不算超", () => {
  const build = (passage: string): RenderContractInput => {
    const input = validInput();
    input.material = materialOf(2, (items) => {
      items[0]!.scenePlan = { scenes: [sceneOf("UnderlineCard", 0, 2, { passage })] };
    });
    return input;
  };
  // 52 个正文字 + 若干标点：不超
  let report = check(build("一二三四五六七八九十".repeat(5) + "一二。"));
  assert.deepEqual(report.issues, []);
  // 53 个正文字：超限
  report = check(build("一二三四五六七八九十".repeat(5) + "一二三。"));
  assert.deepEqual(codes(report), ["text-overflow"]);
  assert.match(report.warnings[0]!.message, /passage/);
});

// ——— 版式清单 cards.items ———

test("章节卡段落号越界：warning card-chapter-range（0、超过段数、缺失）", () => {
  for (const paragraph of [0, 9, undefined]) {
    const input = validInput();
    input.cards = {
      items: [cardOf({ id: "chapter", kind: "chapter", compositionId: "ChapterCard", paragraph, title: "章节" })],
    };
    const report = check(input);
    assert.equal(report.ok, true);
    assert.deepEqual(codes(report), ["card-chapter-range"], String(paragraph));
  }
});

test("同 kind 多个 intro / outro：warning card-duplicate-kind；各一张不报", () => {
  const input = validInput();
  input.cards = {
    items: [
      cardOf({ id: "intro-1", kind: "intro", compositionId: "TitleCard", title: "片头一" }),
      cardOf({ id: "intro-2", kind: "intro", compositionId: "TitleHero", title: "片头二" }),
      cardOf({ id: "outro-1", kind: "outro", compositionId: "OutroCard", title: "片尾一" }),
      cardOf({ id: "outro-2", kind: "outro", compositionId: "OutroMinimal", title: "片尾二" }),
    ],
  };
  let report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["card-duplicate-kind", "card-duplicate-kind"]);
  assert.match(report.warnings[0]!.message, /2 张片头卡/);
  assert.match(report.warnings[1]!.message, /2 张片尾卡/);

  input.cards = {
    items: [
      cardOf({ id: "intro", kind: "intro", compositionId: "TitleCard", title: "片头" }),
      cardOf({ id: "outro", kind: "outro", compositionId: "OutroCard", title: "片尾" }),
    ],
  };
  report = check(input);
  assert.deepEqual(report.issues, []);
});

test("卡片清单文案溢出也检查：片头副标题按 16 字上限", () => {
  const input = validInput();
  input.cards = {
    items: [
      cardOf({
        id: "intro",
        kind: "intro",
        compositionId: "TitleCard",
        title: "片头",
        subtitle: "一二三四五六七八九十一二三四五六七",
      }),
    ],
  };
  const report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(codes(report), ["text-overflow"]);
  assert.match(report.warnings[0]!.message, /subtitle/);
});

test("cards 缺省 / null 时不检查版式清单；段数较多时章节卡段落号在范围内不报", () => {
  let report = check({ ...validInput(), cards: undefined });
  assert.deepEqual(report.issues, []);
  const input = validInput();
  input.cards = {
    items: [cardOf({ id: "chapter-2", kind: "chapter", compositionId: "ChapterCard", paragraph: 2, title: "章节" })],
  };
  report = check(input);
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
});

test("端到端混合场景：error 与 warning 同时出现时 ok 为 false，issues 先 error 后 warning", () => {
  const transcript = transcriptOf([3, 3]);
  const audio = audioOf(transcript, (a) => {
    a.paragraphs[1]!.dialogues[0]!.files.pop();
  });
  const material = materialOf(2, (items) => {
    items[1]!.fallback = true;
    items[0]!.infoCards = [
      cardOf({
        fromSentence: 0,
        toSentence: 0,
        beats: [{ text: "要点", quote: "第1段第3句" }],
      }),
    ];
  });
  const cards: CardManifest = {
    items: [
      cardOf({ id: "intro", kind: "intro", compositionId: "TitleCard", title: "片头" }),
      cardOf({ id: "intro-2", kind: "intro", compositionId: "TitleHero", title: "片头二" }),
    ],
  };
  const report = checkRenderContract({ transcript, audio, material, cards, width: 1080, height: 1920 });
  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["audio-mismatch", "material-fallback", "quote-unmatched", "card-duplicate-kind"]);
  assert.deepEqual(report.counts, { error: 1, warning: 3 });
  assert.equal(report.issues[0]!.level, "error");
  assert.ok(report.issues.slice(1).every((issue) => issue.level === "warning"));
  assert.ok(only(report, "audio-mismatch") === false);
});
