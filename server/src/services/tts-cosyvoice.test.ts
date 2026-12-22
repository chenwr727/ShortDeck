import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { WebSocketServer, type WebSocket } from "ws";
import type { AppConfig } from "../config.js";
import type { AudioWordTiming } from "../types.js";
import { cosyvoiceRunTask, extractCosyvoiceWords, synthesizeCosyvoice } from "./tts-cosyvoice.js";

function failure(message: string) {
  return {
    header: { event: "task-failed", error_code: "InvalidParameter", error_message: message },
  };
}

function resultGenerated(
  index: number,
  words: { text: string; begin_time: number; end_time: number }[],
  type = "sentence-synthesis",
) {
  return {
    header: { event: "result-generated" },
    payload: {
      output: {
        type,
        sentence: {
          index,
          // 真实响应的 begin_index/end_index 是词序号而不是字符下标，这里保持一致
          words: words.map((word, i) => ({ ...word, begin_index: i, end_index: i + 1 })),
        },
      },
    },
  };
}

test("CosyVoice：同句多帧只取最长快照，毫秒换秒，按句序号拼接", () => {
  const events = [
    // 句 1 的早期快照（前缀短），随后被更长的快照覆盖
    resultGenerated(0, [
      { text: "你", begin_time: 290, end_time: 436 },
      { text: "好", begin_time: 436, end_time: 618 },
    ]),
    resultGenerated(1, [{ text: "第", begin_time: 1000, end_time: 1200 }]),
    resultGenerated(
      0,
      [
        { text: "你", begin_time: 290, end_time: 436 },
        { text: "好", begin_time: 436, end_time: 618 },
        { text: "，", begin_time: 618, end_time: 700 },
        { text: "今天", begin_time: 700, end_time: 1100 },
      ],
      "sentence-end",
    ),
    { header: { event: "task-finished" } },
  ];
  const words = extractCosyvoiceWords("你好，今天。第", events);
  assert.deepEqual(
    words.map((word) => word.text),
    ["你", "好", "，", "今天", "第"],
  );
  assert.deepEqual(words[0], { text: "你", start: 0.29, end: 0.436 });
  assert.deepEqual(words[1], { text: "好", start: 0.436, end: 0.618 });
  assert.deepEqual(words[4], { text: "第", start: 1, end: 1.2 });
});

test("CosyVoice：英文词带前导空格、空词与坏时间被跳过", () => {
  const events = [
    resultGenerated(0, [
      { text: " He", begin_time: 168, end_time: 421 },
      { text: " said", begin_time: 505, end_time: 673 },
      { text: " ", begin_time: 673, end_time: 700 },
      { text: "", begin_time: 700, end_time: 800 },
      { text: "cost", begin_time: -5, end_time: 900 },
      { text: "cost", begin_time: Number.NaN, end_time: 900 },
      { text: " dollars.", begin_time: 1780, end_time: 2880 },
    ]),
    resultGenerated(0, [], "sentence-end"),
    { header: { event: "task-started" } },
  ];
  const words = extractCosyvoiceWords("He said dollars.", events);
  assert.deepEqual(
    words.map((word) => word.text),
    ["He", "said", "dollars."],
  );
  assert.equal(words[2]?.start, 1.78);
  assert.equal(words[2]?.end, 2.88);
  assert.deepEqual(extractCosyvoiceWords("", []), []);
});

test("CosyVoice：数字被读成汉字时对齐回原文，词时间不变", () => {
  const events = [
    resultGenerated(
      0,
      [
        { text: "二", begin_time: 168, end_time: 336 },
        { text: "零", begin_time: 421, end_time: 589 },
        { text: "二", begin_time: 589, end_time: 842 },
        { text: "九", begin_time: 842, end_time: 1094 },
        { text: "年", begin_time: 1178, end_time: 1347 },
        { text: "，A", begin_time: 1347, end_time: 1684 },
        { text: "I", begin_time: 1894, end_time: 2105 },
        { text: "花", begin_time: 2105, end_time: 2273 },
        { text: "了", begin_time: 2273, end_time: 2442 },
        { text: "四", begin_time: 2442, end_time: 2694 },
        { text: "十", begin_time: 2694, end_time: 2947 },
        { text: "亿", begin_time: 2947, end_time: 3115 },
        { text: "元", begin_time: 3115, end_time: 3368 },
        { text: "！", begin_time: 5726, end_time: 5894 },
        { text: "真", begin_time: 6231, end_time: 6568 },
        { text: "的", begin_time: 6568, end_time: 6736 },
      ],
      "sentence-end",
    ),
  ];
  const text = "2029年，AI花了40亿元！真的";
  const words = extractCosyvoiceWords(text, events);
  assert.equal(words.map((word) => word.text).join(""), text.replace(/[，！]/g, ""), "对齐后去标点应无缝拼回原文");
  // 原文数字串整体保留成一个词（2029 / 40），时间从读这串数字的第一个读法词起点到最后一个读法词终点
  assert.deepEqual(
    words.map((word) => word.text),
    ["2029", "年", "A", "I", "花", "了", "40", "亿", "元", "真", "的"],
  );
  assert.deepEqual(words[0], { text: "2029", start: 0.168, end: 1.094 });
  assert.deepEqual(words[1], { text: "年", start: 1.178, end: 1.347 });
  // 「，A」这个词只取出了 A，时间仍是整个词的时间段；下一个词 I 照常接上
  assert.deepEqual(words[2], { text: "A", start: 1.347, end: 1.684 });
  assert.deepEqual(words[3], { text: "I", start: 1.894, end: 2.105 });
  assert.deepEqual(words[6], { text: "40", start: 2.442, end: 2.947 });
  assert.deepEqual(words[10], { text: "的", start: 6.568, end: 6.736 });

  // 读法里多出来的字（「4」读成「四」后又多出一个「五」）被跳过，不影响前后词
  const withInsert = extractCosyvoiceWords("A4B", [
    resultGenerated(0, [
      { text: "A", begin_time: 0, end_time: 100 },
      { text: "四", begin_time: 100, end_time: 200 },
      { text: "五", begin_time: 200, end_time: 300 },
      { text: "B", begin_time: 300, end_time: 400 },
    ]),
  ]);
  assert.deepEqual(withInsert, [
    { text: "A", start: 0, end: 0.1 },
    { text: "4", start: 0.1, end: 0.2 },
    { text: "B", start: 0.3, end: 0.4 },
  ]);

  // 英文数字读成几个数词：35,000 → " thirty" " five" " thousand"，原文数字串整体保留并覆盖这段读法的时间
  const english = extractCosyvoiceWords("cost 35,000 dollars", [
    resultGenerated(0, [
      { text: "cost", begin_time: 0, end_time: 300 },
      { text: " thirty", begin_time: 300, end_time: 600 },
      { text: " five", begin_time: 600, end_time: 800 },
      { text: " thousand", begin_time: 800, end_time: 1100 },
      { text: " dollars", begin_time: 1100, end_time: 1400 },
    ]),
  ]);
  assert.deepEqual(english, [
    { text: "cost", start: 0, end: 0.3 },
    { text: "35000", start: 0.3, end: 1.1 },
    { text: "dollars", start: 1.1, end: 1.4 },
  ]);

  // 读法与原文去标点后一致：原样返回，不做任何改动
  const same = extractCosyvoiceWords("你好，世界。", [
    resultGenerated(0, [
      { text: "你", begin_time: 0, end_time: 100 },
      { text: "好", begin_time: 100, end_time: 200 },
      { text: "世", begin_time: 200, end_time: 300 },
      { text: "界", begin_time: 300, end_time: 400 },
      { text: "。", begin_time: 400, end_time: 500 },
    ]),
  ]);
  // 原样返回服务端的词（含标点词；下游的 markPlainText 会自己忽略标点）
  assert.deepEqual(same, [
    { text: "你", start: 0, end: 0.1 },
    { text: "好", start: 0.1, end: 0.2 },
    { text: "世", start: 0.2, end: 0.3 },
    { text: "界", start: 0.3, end: 0.4 },
    { text: "。", start: 0.4, end: 0.5 },
  ]);
});

test("CosyVoice：请求里带 word_timestamp_enabled，降级重试时不带", () => {
  const cfg = { TTS_COSYVOICE_MODEL: "cosyvoice-v3-flash" } as AppConfig;
  const req = { voice: "longwan_v3", text: "你好", signal: new AbortController().signal };
  const withTs = cosyvoiceRunTask("task-1", cfg, req, 1.1, true);
  assert.equal(withTs.header.action, "run-task");
  assert.equal(withTs.payload.parameters.word_timestamp_enabled, true);
  assert.equal(withTs.payload.parameters.voice, "longwan_v3");
  assert.equal(withTs.payload.parameters.rate, 1.1);

  const without = cosyvoiceRunTask("task-2", cfg, req, 1.1, false);
  assert.equal("word_timestamp_enabled" in without.payload.parameters, false);
});

test("CosyVoice：音色不支持时间戳时自动去掉参数重试，并照常回调词时间", async () => {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => wss.once("listening", resolve));
  const { port } = wss.address() as AddressInfo;

  const runTasks: { payload: { parameters: Record<string, unknown> } }[] = [];
  wss.on("connection", (socket: WebSocket) => {
    socket.on("message", (data, isBinary) => {
      if (isBinary) return;
      const message = JSON.parse(data.toString());
      if (message.header?.action === "run-task") {
        runTasks.push(message);
        const parameters = message.payload?.parameters ?? {};
        if (parameters.word_timestamp_enabled === true) {
          socket.send(
            JSON.stringify(failure("InvalidParameter: word_timestamp_enabled is not supported for this voice")),
          );
          return;
        }
        socket.send(JSON.stringify({ header: { event: "task-started" } }));
        return;
      }
      if (message.header?.action === "finish-task") {
        socket.send(
          JSON.stringify(
            resultGenerated(
              0,
              [
                { text: "你", begin_time: 100, end_time: 300 },
                { text: "好。", begin_time: 300, end_time: 600 },
              ],
              "sentence-end",
            ),
          ),
        );
        socket.send(Buffer.from([1, 2, 3, 4, 5]), { binary: true });
        socket.send(JSON.stringify({ header: { event: "task-finished" } }));
      }
    });
  });

  const cfg = {
    DASHSCOPE_API_KEY: "test-key",
    DASHSCOPE_BASE_URL: "https://dashscope.aliyuncs.com/api/v1",
    DASHSCOPE_WS_URL: `ws://127.0.0.1:${port}`,
    DASHSCOPE_WORKSPACE_ID: "",
    TTS_COSYVOICE_MODEL: "cosyvoice-v3-flash",
    TTS_SPEED: "1.1",
  } as unknown as AppConfig;

  try {
    let got: AudioWordTiming[] | undefined;
    const audio = await synthesizeCosyvoice(cfg, {
      text: "你好。",
      voice: "longwan_v3",
      signal: new AbortController().signal,
      onWords: (words) => {
        got = words;
      },
    });
    assert.deepEqual([...audio], [1, 2, 3, 4, 5]);
    assert.equal(runTasks.length, 2);
    assert.equal(runTasks[0]!.payload.parameters.word_timestamp_enabled, true);
    assert.equal("word_timestamp_enabled" in runTasks[1]!.payload.parameters, false);
    assert.deepEqual(got, [
      { text: "你", start: 0.1, end: 0.3 },
      { text: "好。", start: 0.3, end: 0.6 },
    ]);
  } finally {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
});

test("CosyVoice：音色不存在等普通失败不触发重试；onWords 抛错不影响返回音频", async () => {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => wss.once("listening", resolve));
  const { port } = wss.address() as AddressInfo;
  let mode: "invalid-voice" | "ok" = "invalid-voice";
  let connections = 0;
  wss.on("connection", (socket: WebSocket) => {
    connections++;
    socket.on("message", (data, isBinary) => {
      if (isBinary) return;
      const message = JSON.parse(data.toString());
      if (message.header?.action !== "run-task") return;
      if (mode === "invalid-voice") {
        socket.send(
          JSON.stringify({
            header: {
              event: "task-failed",
              error_code: "InvalidParameter",
              error_message: "Invalid voice, SetVoice failed",
            },
          }),
        );
        return;
      }
      socket.send(JSON.stringify({ header: { event: "task-started" } }));
      socket.on("message", (next) => {
        if (next.toString().includes("finish-task")) {
          socket.send(
            JSON.stringify(resultGenerated(0, [{ text: "好", begin_time: 0, end_time: 200 }], "sentence-end")),
          );
          socket.send(Buffer.from([9, 9]), { binary: true });
          socket.send(JSON.stringify({ header: { event: "task-finished" } }));
        }
      });
    });
  });
  const cfg = {
    DASHSCOPE_API_KEY: "test-key",
    DASHSCOPE_BASE_URL: "https://dashscope.aliyuncs.com/api/v1",
    DASHSCOPE_WS_URL: `ws://127.0.0.1:${port}`,
    DASHSCOPE_WORKSPACE_ID: "",
    TTS_COSYVOICE_MODEL: "cosyvoice-v3-flash",
    TTS_SPEED: "1.1",
  } as unknown as AppConfig;

  try {
    await assert.rejects(
      synthesizeCosyvoice(cfg, { text: "好", voice: "longanyang_v3", signal: new AbortController().signal }),
      /Invalid voice/,
    );
    assert.equal(connections, 1);

    mode = "ok";
    const audio = await synthesizeCosyvoice(cfg, {
      text: "好",
      voice: "longwan_v3",
      signal: new AbortController().signal,
      onWords: () => {
        throw new Error("callback boom");
      },
    });
    assert.deepEqual([...audio], [9, 9]);
  } finally {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
});
