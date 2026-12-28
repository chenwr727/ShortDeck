import type { ResultKey } from "./result.zh";

/** result 命名空间的英文字典，键由 zh 侧约束。 */
export const result = {
  again: "New video",
  bgmToggle: "Add background music (unchecked = no BGM)",
  bgmVolume: "Music volume (0–2, default 0.1)",
  customMusic: "Custom track",
  download: "Download",
  downloadCover: "Download cover",
  fontHint:
    "Font size is computed from the frame width ({n}px at {w}×{h}) and can be edited. Changing it re-renders the segments; changing only the music reuses them and just remixes.",
  hint: "The final cut is ready, using the clips below. Swap a single section with its Swap button; Regenerate is only for changing the source wholesale.",
  hintFinal:
    "The final cut is ready. Go back a step to change footage; for subtitle or music tweaks, hit Regenerate — voiceover and footage are reused.",
  noOutput: "No final cut yet.",
  noTask: "No task yet. Generate a script and confirm footage first.",
  revealFailed: "Couldn't reveal the file",
  showInFolder: "Show in folder",
  title: "Final cut",
  qualityTitle: "Final-cut check",
  qualityPass: "Passed",
  qualityWarn: "Passed with warnings",
  qualityFail: "Failed",
  qualityCounts: "{pass} passed · {warn} warnings · {fail} failed",
  qualityNoReport: "This cut has no check report yet. Regenerate the video to add one.",
  qualityMore: "Show check details",
  qualityLess: "Hide check details",
  qualityNote: "Checks only record what was found; a failed check does not delete the video.",
} satisfies Record<ResultKey, string>;
