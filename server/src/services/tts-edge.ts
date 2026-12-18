import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { num, type AppConfig } from "../config.js";
import type { AudioWordTiming } from "../types.js";
import type { TtsRequest } from "./tts.js";
import { userError } from "../errors.js";

/** Edge 的 Offset / Duration 单位是 100 纳秒 */
const TICKS_PER_SEC = 10_000_000;

/**
 * 解析 Edge TTS 的音频元数据流。
 *
 * metadataStream 里是首尾相接的一串 JSON 对象，每个形如
 * `{"Metadata":[{"Type":"WordBoundary","Data":{"Offset":...,"Duration":...,"text":{"Text":"..."}}}]}`；
 * 只取 WordBoundary，转成相对音频起点的秒数并按时间排序。
 */
export function parseEdgeWordMetadata(raw: string): AudioWordTiming[] {
  const objects: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  // 逐个括号配对切出顶层对象，不假设分段规律（流里可能粘包/拆包）
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        const piece = raw.slice(start, i + 1);
        start = -1;
        try {
          objects.push(JSON.parse(piece));
        } catch {
          // 残缺对象直接跳过
        }
      }
    }
  }

  const words: AudioWordTiming[] = [];
  for (const obj of objects) {
    const metadata = (obj as { Metadata?: unknown })?.Metadata;
    if (!Array.isArray(metadata)) continue;
    for (const entry of metadata) {
      const item = entry as {
        Type?: string;
        Data?: { Offset?: number; Duration?: number; text?: { Text?: string } };
      };
      if (item?.Type !== "WordBoundary") continue;
      const text = typeof item.Data?.text?.Text === "string" ? item.Data.text.Text.trim() : "";
      const offset = Number(item.Data?.Offset);
      const duration = Number(item.Data?.Duration);
      if (!text || !Number.isFinite(offset) || !Number.isFinite(duration)) continue;
      const begin = Math.max(0, offset / TICKS_PER_SEC);
      const end = Math.max(begin, begin + Math.max(0, duration) / TICKS_PER_SEC);
      words.push({
        text,
        start: Math.round(begin * 1000) / 1000,
        end: Math.round(end * 1000) / 1000,
      });
    }
  }

  words.sort((a, b) => a.start - b.start);
  return words;
}

/** Edge 朗读，无需 Key，返回 24kHz mp3；顺便收集词边界时间戳 */
export async function synthesizeEdge(cfg: AppConfig, req: TtsRequest): Promise<Buffer> {
  const speed = num(cfg.TTS_SPEED, 1);
  const tts = new MsEdgeTTS();
  const chunks: Buffer[] = [];
  const metaChunks: Buffer[] = [];
  let metadataDone: Promise<void> = Promise.resolve();

  try {
    await tts.setMetadata(req.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, { wordBoundaryEnabled: true });
    const { audioStream, metadataStream } = tts.toStream(req.text, speed === 1 ? undefined : { rate: speed });

    if (metadataStream) {
      metadataStream.on("data", (chunk: Buffer | string) => metaChunks.push(Buffer.from(chunk)));
      metadataStream.on("error", () => {
        // 元数据读不到不影响主音频
      });
      metadataDone = new Promise<void>((resolve) => {
        metadataStream.once("end", resolve);
        metadataStream.once("close", resolve);
      });
    }

    for await (const chunk of audioStream) {
      if (req.signal.aborted) throw new DOMException("已取消", "AbortError");
      chunks.push(Buffer.from(chunk as Buffer));
    }

    // 元数据可能比音频尾部晚一点到；最多再等半秒，拿不到就退回按字数估算
    await Promise.race([metadataDone, new Promise<void>((resolve) => setTimeout(resolve, 500))]);
    const words = parseEdgeWordMetadata(Buffer.concat(metaChunks).toString("utf8"));
    if (words.length > 0) req.onWords?.(words);
  } finally {
    try {
      tts.close();
    } catch {
      // socket 已关闭
    }
  }

  if (chunks.length === 0) throw userError("edgeNoAudio", 500);
  return Buffer.concat(chunks);
}
