import type { EnvKey } from "./env.zh";

/** env 命名空间的英文字典，键由 zh 侧约束。 */
export const env = {
  ffmpegMissing: "Not found — video compositing will fail",
  materialSource: "Footage source",
  missing: "{n} not configured",
  missingOne: "{label} not configured",
  needLlm: "No API key — cannot generate scripts",
  needMaterial: "No usable footage source; set a Pixabay / Pexels key, or pick NASA (no key needed)",
  needTts: "Configure at least one of Edge voices / CosyVoice / Doubao Seed-TTS",
  title: "Environment",
  voiceEngine: "Voice engine",
} satisfies Record<EnvKey, string>;
