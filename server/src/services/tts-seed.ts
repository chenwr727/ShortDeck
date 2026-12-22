import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { num, type AppConfig } from "../config.js";
import type { TtsRequest } from "./tts.js";
import { userError } from "../errors.js";

/** NDJSON 流：code 0/3000 为 base64 音频分片，20000000 为结束 */
const ENDPOINT = "https://openspeech.bytedance.com/api/v3/tts/unidirectional";

const DONE_CODE = 20000000;
const NETWORK_ERROR = /fetch failed|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up/i;

interface SeedEvent {
  code?: number;
  message?: string;
  data?: string;
  sentence?: SeedSentence;
}

/** 开启 enable_subtitle 后，合成到某一句时会附带该句的字级时间戳（秒，相对整条音频起点） */
interface SeedSentence {
  text?: string;
  words?: SeedWord[];
}

interface SeedWord {
  word?: string;
  /** 时间戳置信度，0~1 */
  confidence?: number;
  startTime?: number;
  /** 秒 */
  endTime?: number;
}

export type SeedWordTiming = { text: string; start: number; end: number };

/**
 * 豆包的时间戳是按「句」给的快照：流里每合成完一句就推一条带 sentence.words 的事件，
 * 顺序与原文里的分句一致；末尾还会有一条最终句（可能只带文本、words 为空）。
 * 这里统一收成相对整条音频起点的词时间，过滤空词与异常时间。
 */
export function collectSeedWords(sentences: SeedSentence[]): SeedWordTiming[] {
  // 有的实现会先推同一句的短快照、再推更长的（前缀相同）；同一段文本连续出现且前一份是后一份的前缀时取后者
  const resolved: { text: string; words: SeedWordTiming[] }[] = [];
  for (const sentence of sentences) {
    if (!Array.isArray(sentence.words) || sentence.words.length === 0) continue;
    const key = sentence.text ?? "";
    const words: SeedWordTiming[] = [];
    for (const word of sentence.words) {
      const text = typeof word.word === "string" ? word.word : "";
      const start = word.startTime;
      const end = word.endTime;
      if (!text.trim() || typeof start !== "number" || typeof end !== "number") continue;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0) continue;
      words.push({ text, start: roundSec(start), end: roundSec(Math.max(start, end)) });
    }
    if (words.length === 0) continue;
    const previous = resolved[resolved.length - 1];
    if (previous && previous.text === key && isPrefixWords(previous.words, words)) {
      resolved[resolved.length - 1] = { text: key, words };
    } else {
      resolved.push({ text: key, words });
    }
  }
  return resolved.flatMap((entry) => entry.words).sort((a, b) => a.start - b.start);
}

/** a 的每个词（文本与起止时间）都与 b 开头一致，且 a 不比 b 长 */
function isPrefixWords(a: SeedWordTiming[], b: SeedWordTiming[]): boolean {
  if (a.length > b.length) return false;
  return a.every((word, i) => word.text === b[i]?.text && word.start === b[i]?.start && word.end === b[i]?.end);
}

function roundSec(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function readEvent(
  line: string,
  push: (chunk: Buffer) => void,
  collect?: (sentence: SeedSentence) => void,
): "continue" | "done" {
  const text = line.trim();
  if (!text) return "continue";

  let event: SeedEvent;
  try {
    event = JSON.parse(text) as SeedEvent;
  } catch {
    // 心跳等非 JSON 行忽略
    return "continue";
  }

  if (event.code === DONE_CODE) {
    // 结束帧本身不带句子；时间戳都在之前的音频分片帧里
    return "done";
  }
  if (event.code === 0 || event.code === 3000) {
    if (event.data) push(Buffer.from(event.data, "base64"));
    if (event.sentence) collect?.(event.sentence);
    return "continue";
  }
  throw userError("seedSynthFailed", 500, {
    code: event.code ?? "unknown",
    message: event.message ?? { zh: "未知错误", en: "unknown error" },
  });
}

async function fetchSeed(
  body: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  sentences: SeedSentence[],
): Promise<Buffer> {
  const res = await fetch(ENDPOINT, { method: "POST", headers, body, signal });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw userError("seedHttp", 500, { status: res.status, detail: detail.slice(0, 300) });
  }
  if (!res.body) throw userError("seedNoStream", 500);

  const chunks: Buffer[] = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (
        readEvent(
          line,
          (chunk) => chunks.push(chunk),
          (sentence) => sentences.push(sentence),
        ) === "done"
      ) {
        reader.releaseLock();
        return Buffer.concat(chunks);
      }
    }
  }

  if (chunks.length === 0) throw userError("seedNoAudio", 500);
  return Buffer.concat(chunks);
}

function curlSeed(
  body: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  sentences: SeedSentence[],
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const args = ["-sS", "-N", "-X", "POST", ENDPOINT];
    for (const [key, value] of Object.entries(headers)) args.push("-H", `${key}: ${value}`);
    args.push("--data-binary", body);

    const child = spawn("curl", args, { windowsHide: true });
    const chunks: Buffer[] = [];
    let stderr = "";
    let buffer = "";
    let settled = false;

    const onAbort = () => finish(new DOMException("已取消", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });

    function finish(error?: Error): void {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      try {
        child.kill();
      } catch {
        // 进程已退出
      }
      if (error) reject(error);
      else if (chunks.length === 0) reject(new Error("豆包 TTS 未返回音频数据"));
      else resolve(Buffer.concat(chunks));
    }

    child.stdout.on("data", (data: Buffer) => {
      buffer += data.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (settled) return;
        try {
          if (
            readEvent(
              line,
              (chunk) => chunks.push(chunk),
              (sentence) => sentences.push(sentence),
            ) === "done"
          ) {
            finish();
            return;
          }
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
          return;
        }
      }
    });

    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString("utf8");
    });

    child.on("error", (error) => {
      finish(new Error(`豆包 TTS 调用 curl 失败：${error.message}`));
    });

    child.on("close", (code) => {
      finish(chunks.length > 0 ? undefined : new Error(`豆包 TTS curl 退出码 ${code}：${stderr.slice(0, 300)}`));
    });
  });
}

/** fetch 失败时回退到 curl，兼容部分环境下的流式响应 */
export function seedRequestBody(
  cfg: Pick<AppConfig, "TTS_SPEED" | "TTS_SEED_MODEL">,
  text: string,
  voice: string,
  subtitle: boolean,
): string {
  const speed = num(cfg.TTS_SPEED, 1);
  return JSON.stringify({
    user: { uid: "shortdeck" },
    req_params: {
      text,
      speaker: voice,
      model: cfg.TTS_SEED_MODEL || "seed-tts-2.0-expressive",
      audio_params: {
        format: "mp3",
        sample_rate: 24000,
        speech_rate: Math.round((speed - 1) * 100) || 0,
        ...(subtitle ? { enable_subtitle: true } : {}),
      },
    },
  });
}

async function requestSeed(
  cfg: AppConfig,
  req: TtsRequest,
  subtitle: boolean,
): Promise<{ audio: Buffer; words: SeedWordTiming[] }> {
  const body = seedRequestBody(cfg, req.text, req.voice, subtitle);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Api-Key": cfg.SEED_TTS_API_KEY,
    "X-Api-Resource-Id": cfg.TTS_SEED_RESOURCE_ID || "seed-tts-2.0",
    "X-Api-Request-Id": randomUUID(),
  };

  const sentences: SeedSentence[] = [];
  let audio: Buffer;
  try {
    audio = await fetchSeed(body, headers, req.signal, sentences);
  } catch (error) {
    if (req.signal.aborted) throw new DOMException("已取消", "AbortError");

    const message = error instanceof Error ? error.message : String(error);
    if (!NETWORK_ERROR.test(message)) throw error;

    // 仅网络层失败才走 curl；重试会重新拿到完整句子，把上一次的残留清掉
    sentences.length = 0;
    audio = await curlSeed(body, headers, req.signal, sentences);
  }

  const words = collectSeedWords(sentences);
  return { audio, words };
}

function isPermanentSeedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  // HTTP 401/403/429 或鉴权/额度类错误码，重试没有意义
  return /\bHTTP\s+(401|403|429)\b|unauthori[sz]ed|forbidden|invalid api|api key|quota|balance|余额|欠费|鉴权|限额/i.test(
    message,
  );
}

export async function synthesizeSeed(cfg: AppConfig, req: TtsRequest): Promise<Buffer> {
  if (!cfg.SEED_TTS_API_KEY) {
    throw userError("noSeedKey", 500);
  }

  let result: { audio: Buffer; words: SeedWordTiming[] };
  try {
    result = await requestSeed(cfg, req, true);
  } catch (error) {
    // 字幕时间戳是加分项：波动或个别模型/音色不认 enable_subtitle 时，去掉参数重试一次，别让配音失败；
    // 鉴权/额度这类重试也没用的错误直接抛
    if (req.signal.aborted || isPermanentSeedError(error)) throw error;
    result = await requestSeed(cfg, req, false);
  }

  const { audio, words } = result;
  if (words.length > 0) {
    try {
      req.onWords?.(words);
    } catch {
      // 词时间戳只供画面对齐，回调异常不影响主音频
    }
  }
  return audio;
}
