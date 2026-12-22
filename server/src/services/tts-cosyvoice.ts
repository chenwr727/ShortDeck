import crypto from "node:crypto";
import WebSocket from "ws";
import type { AppConfig } from "../config.js";
import type { AudioWordTiming } from "../types.js";
import type { TtsRequest } from "./tts.js";
import { markPlainText } from "./subtitle.js";

/** DASHSCOPE_WS_URL 优先，否则由 base url 推导 */
function wsEndpoint(cfg: AppConfig): string {
  if (cfg.DASHSCOPE_WS_URL) return cfg.DASHSCOPE_WS_URL;
  const base = cfg.DASHSCOPE_BASE_URL.replace(/\/+$/, "");
  if (base.includes("/api-ws/")) return base;
  return base.replace(/^http/, "ws").replace(/\/api\/v1$/, "/api-ws/v1/inference");
}

interface DashScopeWord {
  text?: string;
  begin_index?: number;
  end_index?: number;
  /** 毫秒 */
  begin_time?: number;
  /** 毫秒 */
  end_time?: number;
}

interface DashScopeEvent {
  header?: { event?: string; error_message?: string; error_code?: string };
  payload?: {
    message?: string;
    output?: {
      type?: string;
      original_text?: string;
      normalized_text?: string;
      sentence?: { index?: number; words?: DashScopeWord[] };
    };
  };
}

/**
 * 从 result-generated 事件里取字级时间戳。
 *
 * 开启 word_timestamp_enabled 后，同一句会在多帧里反复出现 words 快照（前缀越来越长），
 * 末尾 sentence-end 给全量；这里按句序号只留最长的一份，再按序号拼回整条台词。
 * `begin_index` / `end_index` 是词在句内的序号而不是字符下标（英文里一个词占一个序号），
 * 所以词文本直接用 `word.text`（英文词带前导空格），不要拿下标去切原文。
 *
 * 返回的 `word.text` 是「读法」：中文数字会被规范化成汉字（原文 2029 读作「二零二九」，
 * 40 读作「四十」）。下游（字幕锚点、卡片要点定位）都拿词文本去对原文，所以读法与原文
 * 去标点后不一致时，把读法逐字对齐回原文，按原文的字输出词时间。
 */
export function extractCosyvoiceWords(text: string, events: DashScopeEvent[]): AudioWordTiming[] {
  const snapshots = new Map<number, DashScopeWord[]>();
  for (const event of events) {
    if (event.header?.event !== "result-generated") continue;
    const sentence = event.payload?.output?.sentence;
    const raw = sentence?.words;
    if (!Array.isArray(raw) || raw.length === 0) continue;
    const index = typeof sentence?.index === "number" ? sentence.index : 0;
    const previous = snapshots.get(index);
    if (!previous || raw.length >= previous.length) snapshots.set(index, raw);
  }

  const words: AudioWordTiming[] = [];
  for (const [, raw] of [...snapshots.entries()].sort(([a], [b]) => a - b)) {
    for (const word of raw) {
      const start = msToSec(word.begin_time);
      const end = msToSec(word.end_time);
      const token = typeof word.text === "string" ? word.text.trim() : "";
      if (start === null || end === null || !token) continue;
      words.push({ text: token, start, end: Math.max(start, end) });
    }
  }
  return alignWordsToText(text, words);
}

function msToSec(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value) / 1000;
}

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  "○": 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const EN_ONES: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};
const EN_TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
const EN_SCALES: Record<string, number> = { hundred: 100, thousand: 1000, million: 1_000_000, billion: 1_000_000_000 };

/** 把若干个读法片段当作一个整数来读：纯数字、中文数字（含单位）、英文数词；读不出返回 null */
function spokenNumber(pieces: string[]): number | null {
  const joined = pieces.join("");
  if (!joined) return null;
  if (/^[0-9]+$/.test(joined)) return Number(joined);

  const chars = Array.from(joined);
  if (chars.every((ch) => ch in CN_DIGITS || ch in CN_UNITS || ch === "万" || ch === "亿")) {
    // 没有单位字时按逐位读法（二零二九 = 2029）
    if (chars.every((ch) => ch in CN_DIGITS)) return Number(chars.map((ch) => CN_DIGITS[ch]).join(""));
    let total = 0;
    let section = 0;
    let digit = 0;
    for (const ch of chars) {
      if (ch in CN_DIGITS) digit = CN_DIGITS[ch]!;
      else if (ch in CN_UNITS) {
        section += (digit || 1) * CN_UNITS[ch]!;
        digit = 0;
      } else if (ch === "万") {
        section += digit;
        digit = 0;
        total += (section || 1) * 10_000;
        section = 0;
      } else {
        section += digit;
        digit = 0;
        total = (total + section || 1) * 100_000_000;
        section = 0;
      }
    }
    return total + section + digit;
  }

  const lower = pieces.map((piece) => piece.toLowerCase());
  if (lower.every((piece) => piece in EN_ONES || piece in EN_TENS || piece in EN_SCALES)) {
    let total = 0;
    let current = 0;
    for (const piece of lower) {
      if (piece in EN_SCALES) {
        const scale = EN_SCALES[piece]!;
        current = (current || 1) * scale;
        if (scale >= 1000) {
          total += current;
          current = 0;
        }
      } else {
        current += EN_ONES[piece] ?? EN_TENS[piece] ?? 0;
      }
    }
    return total + current;
  }
  return null;
}

function sameAt(original: string, p: number, token: string): boolean {
  return token.length > 0 && original.slice(p, p + token.length).toLowerCase() === token.toLowerCase();
}

/**
 * 读法与原文一致时原样返回；不一致时把读法对齐回原文：
 * - 原文的数字串被读成汉字/英文数词（2029 → 二零二九、35,000 → thirty five thousand）时，
 *   整串原文数字作为一个词，起止时间取读这一串数字的首个词起点到末个词终点；
 * - 读法多出来的词（插入）跳过；
 * - 最后实在对不上的零头字符并进最后一个词，保证去标点拼回去与原文完全一致。
 */
function alignWordsToText(text: string, words: AudioWordTiming[]): AudioWordTiming[] {
  const original = markPlainText(text);
  if (original.length === 0 || words.length === 0) return words;
  const tokens = words.map((word) => markPlainText(word.text));
  if (original === tokens.join("")) return words;

  const aligned: AudioWordTiming[] = [];
  let p = 0;
  const n = original.length;
  for (let w = 0; w < words.length && p < n; w++) {
    const word = words[w]!;
    const token = tokens[w]!;
    if (!token) continue;
    if (sameAt(original, p, token)) {
      aligned.push({ text: original.slice(p, p + token.length), start: word.start, end: word.end });
      p += token.length;
      continue;
    }

    // 原文这里是数字串：试着把接下来的读法词按数字读出来，与数字串对上
    const digits = /^[0-9]+/.exec(original.slice(p))?.[0];
    if (digits) {
      const target = Number(digits);
      const pieces: string[] = [];
      let matchedAt = -1;
      for (let k = w; k < words.length; k++) {
        const piece = tokens[k]!;
        if (!piece) continue;
        pieces.push(piece);
        const value = spokenNumber(pieces);
        if (value === null) break;
        if (value === target) {
          matchedAt = k;
          break;
        }
      }
      if (matchedAt >= 0) {
        aligned.push({ text: digits, start: word.start, end: words[matchedAt]!.end });
        p += digits.length;
        w = matchedAt;
        continue;
      }
    }

    // 读法多出来的插入词：下一个非空读法词能接上原文就跳过它
    let next = w + 1;
    while (next < words.length && !tokens[next]) next++;
    if (next < words.length && sameAt(original, p, tokens[next]!)) continue;

    // 对不上的单个字：按当前词的时间记，继续往后试
    aligned.push({ text: original[p]!, start: word.start, end: word.end });
    p++;
  }

  if (aligned.length === 0) return words;
  if (p < n) {
    // 读法没覆盖到的原文尾部（极少见的规范化吞字）并进最后一个词，至少不丢原文
    const last = aligned[aligned.length - 1]!;
    last.text += original.slice(p);
  }
  return aligned;
}

/** run-task 消息：开启 word_timestamp_enabled 后服务端才会在 result-generated 里带字级时间 */
export function cosyvoiceRunTask(
  taskId: string,
  cfg: Pick<AppConfig, "TTS_COSYVOICE_MODEL">,
  req: Pick<TtsRequest, "voice">,
  rate: number,
  timestamps: boolean,
) {
  return {
    header: { action: "run-task", task_id: taskId, streaming: "duplex" },
    payload: {
      model: cfg.TTS_COSYVOICE_MODEL,
      task_group: "audio",
      task: "tts",
      function: "SpeechSynthesizer",
      input: {},
      parameters: {
        voice: req.voice,
        format: "wav",
        sample_rate: 24000,
        rate,
        text_type: "PlainText",
        ...(timestamps ? { word_timestamp_enabled: true } : {}),
      },
    },
  };
}

/** 协议：run-task → task-started → continue-task → finish-task → 音频帧；顺便收集字级时间戳 */
export function synthesizeCosyvoice(cfg: AppConfig, req: TtsRequest): Promise<Buffer> {
  return attemptCosyvoice(cfg, req, true).catch((error: unknown) => {
    // 个别音色/模型不支持字级时间戳时，带上该参数会直接 task-failed；去掉参数重来一次，保证配音本身不受影响
    if (req.signal.aborted || !isTaskFailed(error) || isPermanentError(error)) throw error;
    return attemptCosyvoice(cfg, req, false);
  });
}

function isTaskFailed(error: unknown): boolean {
  return error instanceof Error && (error as Error & { cosyvoiceTaskFailed?: boolean }).cosyvoiceTaskFailed === true;
}

/** 音色不存在、鉴权/额度问题重试也没用，直接抛；其余 task-failed 先当作「可能不认这个参数」，降级一次 */
function isPermanentError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /invalid voice|SetVoice|unauthori[sz]ed|forbidden|invalid api|api key|arrear|quota|balance|余额|欠费/i.test(
    message,
  );
}

function attemptCosyvoice(cfg: AppConfig, req: TtsRequest, timestamps: boolean): Promise<Buffer> {
  const endpoint = wsEndpoint(cfg);
  const taskId = crypto.randomUUID();
  const rate = Number(cfg.TTS_SPEED) > 0 ? Number(cfg.TTS_SPEED) : 1;

  // 多 workspace 需带业务空间，否则落到默认空间
  const headers: Record<string, string> = { Authorization: `Bearer ${cfg.DASHSCOPE_API_KEY}` };
  if (cfg.DASHSCOPE_WORKSPACE_ID) headers["X-DashScope-WorkSpace"] = cfg.DASHSCOPE_WORKSPACE_ID;

  return new Promise<Buffer>((resolve, reject) => {
    const socket = new WebSocket(endpoint, { headers });

    const chunks: Buffer[] = [];
    const events: DashScopeEvent[] = [];
    let settled = false;

    const timer = setTimeout(() => finish(new Error("cosyvoice 合成超时（120s）")), 120_000);

    const onAbort = () => finish(new DOMException("已取消", "AbortError"));

    const cleanup = () => {
      clearTimeout(timer);
      req.signal.removeEventListener("abort", onAbort);
      try {
        socket.close();
      } catch {
        // 已关闭
      }
    };

    function finish(error?: Error): void {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) {
        reject(error);
        return;
      }
      if (chunks.length === 0) {
        reject(new Error("cosyvoice 未返回音频数据"));
        return;
      }
      // 即使走降级重试（没带开关），服务端若仍回了字级时间也照收；读法与原文不一致时内部会对齐回原文
      const words = extractCosyvoiceWords(req.text, events);
      if (words.length > 0) {
        try {
          req.onWords?.(words);
        } catch {
          // 词时间戳只供画面对齐，回调异常不影响主音频
        }
      }
      resolve(Buffer.concat(chunks));
    }

    req.signal.addEventListener("abort", onAbort, { once: true });

    socket.on("open", () => {
      socket.send(JSON.stringify(cosyvoiceRunTask(taskId, cfg, req, rate, timestamps)));
    });

    socket.on("message", (data: WebSocket.RawData, isBinary: boolean) => {
      if (isBinary) {
        chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
        return;
      }

      let event: DashScopeEvent;
      try {
        event = JSON.parse(data.toString()) as DashScopeEvent;
      } catch {
        return;
      }
      events.push(event);

      switch (event.header?.event) {
        case "task-started":
          socket.send(
            JSON.stringify({
              header: { action: "continue-task", task_id: taskId },
              payload: { input: { text: req.text } },
            }),
          );
          socket.send(
            JSON.stringify({
              header: { action: "finish-task", task_id: taskId },
              payload: { input: {} },
            }),
          );
          break;
        case "task-finished":
          finish();
          break;
        case "task-failed":
          finish(
            Object.assign(
              new Error(
                `cosyvoice 合成失败：${event.header?.error_code ?? ""} ${event.header?.error_message ?? event.payload?.message ?? "unknown"}`.trim(),
              ),
              { cosyvoiceTaskFailed: true },
            ),
          );
          break;
        default:
          break;
      }
    });

    socket.on("error", (error) => finish(new Error(`cosyvoice 连接失败：${error.message}`)));
    socket.on("close", () => {
      if (!settled && chunks.length === 0) finish(new Error("cosyvoice 连接被提前关闭"));
    });
  });
}
