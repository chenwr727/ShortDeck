import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, num } from "../config.js";
import { audioDuration, detectAudioExt } from "../services/audio.js";
import { createTtsEngine, type TtsEngineRuntime } from "../services/tts.js";
import type {
  AudioDialogue,
  AudioFileInfo,
  AudioManifest,
  AudioParagraph,
  AudioWordTiming,
  TaskContext,
  Transcript,
  TtsEngine,
} from "../types.js";
import { voicesFor } from "../voices.js";
import { stageText } from "../errors.js";
import { logText } from "../logs.js";

const MANIFEST = "_durations.json";

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("已取消", "AbortError"));
      },
      { once: true },
    );
  });
}

function existingAudio(dir: string, base: string): string | null {
  for (const ext of ["wav", "mp3"] as const) {
    const file = path.join(dir, `${base}.${ext}`);
    if (fs.existsSync(file) && fs.statSync(file).size > 1024) return file;
  }
  return null;
}

function voiceList(engine: TtsEngine): string[] {
  return voicesFor(engine).map((voice) => voice.id);
}

/** 词边界侧车文件：`1_2_1.words.json`，音频文件被复用（中断续跑）时还能找回词时间 */
function wordsSidecar(workspace: string, base: string): string {
  return path.join(workspace, `${base}.words.json`);
}

function readWordsSidecar(workspace: string, base: string): AudioWordTiming[] | undefined {
  const file = wordsSidecar(workspace, base);
  if (!fs.existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const words = parsed.filter(
      (entry): entry is AudioWordTiming =>
        Boolean(entry) &&
        typeof (entry as AudioWordTiming).text === "string" &&
        Number.isFinite((entry as AudioWordTiming).start) &&
        Number.isFinite((entry as AudioWordTiming).end),
    );
    return words.length > 0 ? words : undefined;
  } catch {
    return undefined;
  }
}

async function synthesizeWithRetry(
  ctx: TaskContext,
  engine: TtsEngineRuntime,
  text: string,
  voice: string,
  retries = 3,
): Promise<{ audio: Buffer; words?: AudioWordTiming[] }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      let words: AudioWordTiming[] | undefined;
      const audio = await engine.synthesize({
        text,
        voice,
        signal: ctx.signal,
        onWords: (next) => {
          words = next;
        },
      });
      return { audio, words };
    } catch (error) {
      lastError = error;
      if (ctx.signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      ctx.log(logText("ttsAttemptFailed", { i: attempt + 1, total: retries, reason: message }), "warn");
      if (attempt < retries - 1) await sleep(2000, ctx.signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** 台词指纹，用于判断配音清单是否过期 */
export function transcriptFingerprint(transcript: Transcript): string {
  const texts = transcript.paragraphs.flatMap((p) => p.dialogues.flatMap((d) => d.contents));
  return crypto.createHash("sha1").update(texts.join("\u0001")).digest("hex").slice(0, 16);
}

/** 旧清单没有 fingerprint，视为不匹配 */
export function audioMatchesTranscript(audio: AudioManifest, transcript: Transcript): boolean {
  return audio.fingerprint === transcriptFingerprint(transcript);
}

/** 按 (段, 对话, 句) 合成 i_j_k 音频，已存在则复用；每段完成回调一次部分清单 */
export async function runTtsStage(
  ctx: TaskContext,
  transcript: Transcript,
  onParagraph?: (manifest: AudioManifest) => void | Promise<void>,
): Promise<AudioManifest> {
  const manifestFile = path.join(ctx.workspace, MANIFEST);
  if (fs.existsSync(manifestFile)) {
    const cached = JSON.parse(fs.readFileSync(manifestFile, "utf-8")) as AudioManifest;
    // 台词改过则清单与音频一并失效
    if (audioMatchesTranscript(cached, transcript)) {
      ctx.log(logText("reuseAudioManifest"));
      ctx.markStage("tts", "skipped", stageText("cached"));
      return cached;
    }
    ctx.log(logText("ttsScriptChanged"), "warn");
    fs.rmSync(manifestFile, { force: true });
    for (const name of fs.readdirSync(ctx.workspace)) {
      if (/^\d+_\d+_\d+\.(wav|mp3)$|^\d+_\d+_\d+\.words\.json$/i.test(name)) {
        fs.rmSync(path.join(ctx.workspace, name), { force: true });
      }
    }
  }

  ctx.markStage("tts", "running");
  const cfg = loadConfig();
  const speed = ctx.options.ttsSpeed > 0 ? ctx.options.ttsSpeed : num(cfg.TTS_SPEED, 1.1);
  const engine = createTtsEngine({ ...cfg, TTS_SPEED: String(speed) }, ctx.options.ttsEngine);
  const voices = voiceList(ctx.options.ttsEngine);
  ctx.log(logText("ttsEngineLog", { engine: ctx.options.ttsEngine, model: engine.model, speed: speed.toFixed(2) }));

  // 同一角色固定音色：指定的优先，否则按音色表轮换
  const speakerVoice = new Map<string, string>();
  const preset = ctx.options.voiceMap ?? {};
  let nextVoice = 0;
  for (const paragraph of transcript.paragraphs) {
    for (const dialogue of paragraph.dialogues) {
      if (!speakerVoice.has(dialogue.speaker)) {
        const picked = preset[dialogue.speaker];
        const valid = picked && voices.includes(picked) ? picked : voices[nextVoice % voices.length];
        speakerVoice.set(dialogue.speaker, valid as string);
        nextVoice++;
      }
    }
  }
  ctx.log(
    logText("voiceAssign", {
      list: [...speakerVoice].map(([speaker, voice]) => `${speaker}=${voice}`).join(" / "),
    }),
  );

  const paragraphs: AudioParagraph[] = [];
  let totalDuration = 0;

  for (let pi = 0; pi < transcript.paragraphs.length; pi++) {
    const paragraph = transcript.paragraphs[pi];
    if (!paragraph) continue;
    ctx.markStage("tts", "running", stageText("progress", { i: pi + 1, total: transcript.paragraphs.length }));

    const dialogues: AudioDialogue[] = [];
    let paragraphDuration = 0;

    for (let di = 0; di < paragraph.dialogues.length; di++) {
      const dialogue = paragraph.dialogues[di];
      if (!dialogue) continue;

      const voice = speakerVoice.get(dialogue.speaker) ?? (voices[0] as string);
      const texts = dialogue.contentsTts.length > 0 ? dialogue.contentsTts : dialogue.contents;
      const files: AudioFileInfo[] = [];
      const base = `${pi + 1}_${di + 1}`;

      for (let si = 0; si < texts.length; si++) {
        const text = (texts[si] ?? "").trim();
        if (!text) continue;

        const clipBase = `${base}_${si + 1}`;
        let file = existingAudio(ctx.workspace, clipBase);
        let words: AudioWordTiming[] | undefined;
        if (file) {
          ctx.log(logText("reuseAudio", { file: path.basename(file) }));
          words = readWordsSidecar(ctx.workspace, clipBase);
        } else {
          const synthesized = await synthesizeWithRetry(ctx, engine, text, voice);
          file = path.join(ctx.workspace, `${clipBase}.${detectAudioExt(synthesized.audio)}`);
          fs.writeFileSync(file, synthesized.audio);
          words = synthesized.words;
          if (words && words.length > 0) {
            fs.writeFileSync(wordsSidecar(ctx.workspace, clipBase), JSON.stringify(words), "utf-8");
          } else {
            // 这次没拿到词时间（引擎/音色不支持或换了引擎），别让上次残留的侧车配上新音频
            fs.rmSync(wordsSidecar(ctx.workspace, clipBase), { force: true });
          }
        }

        const duration = await audioDuration(file);
        files.push({ file: path.basename(file), duration, text, ...(words && words.length > 0 ? { words } : {}) });
        paragraphDuration += duration;
      }

      const dialogueDuration = files.reduce((sum, f) => sum + f.duration, 0);
      dialogues.push({ speaker: dialogue.speaker, voice, duration: dialogueDuration, files });
      ctx.log(
        logText("dialogueDone", {
          n: pi + 1,
          speaker: dialogue.speaker,
          voice,
          lines: files.length,
          sec: dialogueDuration.toFixed(1),
        }),
      );
    }

    paragraphs.push({ index: pi + 1, duration: paragraphDuration, dialogues });
    totalDuration += paragraphDuration;

    if (onParagraph) {
      try {
        await onParagraph({
          engine: ctx.options.ttsEngine,
          model: engine.model,
          // 复制段落数组：后面还会往原数组 push，直接传引用会让已发出的快照跟着变
          paragraphs: [...paragraphs],
          totalDuration,
          fingerprint: transcriptFingerprint(transcript),
          partial: true,
        });
      } catch {
        // 进度通知归进度通知，合成失败另走主流程
      }
    }
  }

  const manifest: AudioManifest = {
    engine: ctx.options.ttsEngine,
    model: engine.model,
    paragraphs,
    totalDuration,
    fingerprint: transcriptFingerprint(transcript),
  };
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), "utf-8");
  ctx.markStage("tts", "done", `${paragraphs.length} 段 / ${totalDuration.toFixed(1)}s`, {
    sections: paragraphs.length,
    seconds: Number(totalDuration.toFixed(1)),
  });
  return manifest;
}
