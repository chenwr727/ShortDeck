English | [简体中文](configuration.md)

# Configuration

Fill in the fields via **File → Settings…** (`Ctrl+,`); saved changes take effect immediately. Config file location:

| Mode | Path |
| --- | --- |
| Portable | `<next to exe>/UserData/config.json` |
| Installed / dev | `%APPDATA%/shortdeck-desktop/config.json` |

Field reference (environment variables take precedence over the file, which is handy for temporary overrides):

| Group | Field | Description |
| --- | --- | --- |
| LLM | `LLM_API_KEY` / `LLM_API_URL` / `LLM_MODEL` | **Required**. Any OpenAI-compatible endpoint; `LLM_API_URL` may be just the domain — the API path is appended automatically |
| TTS (default) | — | Edge online voices are free, need no key, and work out of the box |
| TTS (DashScope) | `DASHSCOPE_API_KEY` / `DASHSCOPE_BASE_URL` / `DASHSCOPE_WS_URL` / `TTS_COSYVOICE_MODEL` | CosyVoice appears once a key is set; leave the WebSocket URL empty to derive it automatically. Synthesis enables character-level timestamps (`word_timestamp_enabled`) automatically; if the voice does not support them the parameter is dropped on retry, so only word timings are missing and audio still works |
| TTS (Doubao) | `SEED_TTS_API_KEY` / `TTS_SEED_RESOURCE_ID` / `TTS_SEED_MODEL` | The Doubao engine appears once a key is set. Seed-TTS 2.0 enables character-level subtitle timestamps (`enable_subtitle`) by default and drops the parameter on retry if unsupported; models below 2.0 return audio only, with no word timings |
| Footage | `PIXABAY_API_KEY` / `PEXELS_API_KEY` | Pixabay / Pexels need keys — set **at least one** to use them on the Footage step (or "All sources" to merge); without any key you can still pick the key-free **NASA** source (public-domain footage, mostly space / Earth / science) |
| Footage | `MATERIAL_MIN_DURATION` | Minimum candidate clip length in seconds, default 10 |
| Footage | `VISION_SELECT` | Let the model pick clips from thumbnails, default 1; falls back to text-only selection when the model cannot take images |
| Footage | `SHOTS_PER_PARAGRAPH` | Shots per segment, 1–3, default 2; 1 = one clip for the whole segment. With more shots, time is split evenly and each cut snaps to the nearest sentence start (no shot shorter than 0.4s); shots crossfade briefly (≤0.3s, hard cut if any shot is under 0.6s). Clips are picked per shot: one clip only needs to cover its own shot, not the whole segment; actual shots never exceed the sentence count |
| Footage | `QUOTE_FALLBACK` | 1 = fall back to a quote card when a segment has no usable footage (default); 0 = fail the task instead |
| Footage | `VISUAL_MODE` | Visual source: `hybrid` (default — footage first, Remotion full-screen info cards as fallback) / `remotion` (skip footage search and downloads; every segment gets a 2–4 scene Remotion paragraph storyboard rendered full-screen, and no stock keys are needed) / `material` (footage first with design-card fallback) |
| Video | `FPS` / `TTS_SPEED` | Defaults: 24 fps / 1.1× speed. Resolution is not configured here — pick it from the resolution dropdown on the Material page (1080×1920 / 720×1280) |
| Video | `CAMERA_MOTION` | Camera move strength 0–10, default 6; push-in / pull-out / pan rotate per segment, 0 = static frame |
| Video | `COLOR_GRADE` | Grade strength 0–10, default 5; unifies contrast / saturation / vignette / grain, 0 = no grading |
| Video | `TRANSITION_DURATION` | Transition length in seconds, default 0.5; set 0 to disable. Applies between segments (and chapter cards) only; in-segment shot dissolves are separate and unaffected. When a clip is shorter than its shot and has to loop, the seam crossfades automatically (≤0.4s; clips under 0.8s or needing more than 12 passes fall back to a hard loop) |
| Video | `TRANSITION_STYLE` | `mixed` (default) rotates styles per segment, `fade` uses crossfade everywhere |
| Subtitles | `SUBTITLE_FONT_SIZE` | Font size in px, default 0 = computed from video width (~64px at 1080, ~43px at 720); titles are 1.4× larger |
| Subtitles | `SUBTITLE_MOTION` | Subtitle motion: `off` (default, whole line appears statically) / `pop` (word-by-word pop-in using word timestamps) / `focus` (word-by-word blur-to-sharp focus) / `rise` (the whole line rises through a mask in about 0.34s) / `karaoke` (each word is swept from white to the accent on its word timestamp) / `stamp` (keywords press in from 1.48x back to full size and reveal in the accent when spoken); works for both ass and remotion subtitle rendering, falls back to whole-line entrance without word timing |
| Subtitles | `SUBTITLE_MAX_PAGE_SEC` | Maximum seconds a subtitle page stays on screen, default 6; longer pages are split into two at a punctuation boundary (the two-line limit still applies); `0` = never split by time. Split pages use word time anchors to start when the words are actually spoken |
| Motion | `ANIMATION_STYLE` | Global motion intensity: `calm` (slower, lighter, less bounce; time ×1.25 / amplitude ×0.65 / damping ×1.4) / `standard` (default, frame-identical to the old look) / `lively` (faster, bigger, more bounce; time ×0.8 / amplitude ×1.3 / damping ×0.72). Only entrance / scene-change durations and amplitudes scale: subtitle pop / focus / rise / stamp, headline blur-focus, card springs / rise / pop, stat bars and chart reveals, paragraph scene changes, intro / outro entrances. Voice-aligned effects (karaoke sweep, keyword colour change, word-by-word underline, stamp / bar / chart / on-screen trigger times) are never scaled. Works on both ASS and Remotion subtitle paths, cards and paragraph scenes; switching to a non-standard tier invalidates the final-cut, card and scene caches |
| Video | `VIDEO_FADE_IN` / `VIDEO_FADE_OUT` | Fade in/out seconds at the start/end: `VIDEO_FADE_IN` defaults to 0.5, `VIDEO_FADE_OUT` defaults to 0 (no fade, so the last frame never fades to black; set seconds if you want a fade-out ending). With an intro card the opening fade is skipped so the first frame works as the cover; an enabled ending fade also fades out subtitles, and without an outro card the last paragraph gets a matching tail hold so the fade starts after the final line ends |
| BGM | `BGM_ENABLED` | Mix in background music, default 1; set 0 to skip it (sound effects are controlled by `SFX_ENABLED`) |
| BGM | `BGM_VOLUME` | BGM volume, default 0.1 (1 = original level) |
| BGM | `AUDIO_FADE_IN` / `AUDIO_FADE_OUT` | BGM fade in/out in seconds, defaults 0.8 / 1.2; set 0 to disable |
| BGM | `SHORTDECK_MUSIC_DIR` | Custom music directory, default `<data dir>/music`; bare filenames on the preview page resolve here |
| SFX | `SFX_ENABLED` / `SFX_VOLUME` | Transition and intro sound effects, default on / 0.2; the files are synthesized by ffmpeg, drop `whoosh.wav` / `impact.wav` into `SHORTDECK_SFX_DIR` to replace them |
| Intro | `TITLE_DURATION` | Intro length in seconds (0 = no intro, default 2.4); when enabled the actual length is at least `TRANSITION_DURATION + 1` seconds so the transition does not eat the whole intro, and intro-to-body transitions fade through black; rendered with the Remotion template (the slim release bundles the runtime; source / standard builds need `remotion/` dependencies or `SHORTDECK_REMOTION_DIR`), falls back to the subtitle title on failure. Title and subtitle show on frame 0, the backdrop is a frame from the first footage clip, and the first frame doubles as the cover. See the Subtitle row |
| Outro | `OUTRO_DURATION` / `OUTRO_TITLE` / `OUTRO_HANDLE` | Outro card length in seconds (0 = no outro), title copy, account name (hidden when empty) |
| Chapters | `CHAPTER_DURATION` | Chapter card length in seconds (0 = skip, default 2), inserted from paragraph 2 on, up to 6 cards |
| Cards | `CARD_ACCENT` | Primary card color, default `#ff5a3c`; the AI may only pick from this palette (primary + 5 presets) |
| Cards | `CARD_THEME` | Backdrop for quote-family cards (passage excerpts `UnderlineCard`, statement `StatementCard`, fallback `QuoteCard`): `dark` (default, keep the dark glow) / `paper` (all three use the light paper sheet) / `mixed` (passage excerpts on paper, statements and fallback card stay dark, light/dark alternation); unknown values fall back to `dark`. An explicit `theme` on a storyboard scene overrides this setting. Data, compare, timeline, flow, person and list cards always stay dark |

## Per-task overrides

These are global defaults. The **Final Preview** page also lets you override subtitle size, BGM on/off, BGM volume, and custom music per task: the size field shows the concrete px value computed for the current resolution (never 0), and mp3/wav/m4a/aac/ogg/flac files are accepted (absolute path, or a filename inside `SHORTDECK_MUSIC_DIR`). If the file is missing, the app falls back to generated music and logs a warning. Changing the subtitle size additionally re-renders the segments with burned-in subtitles.

The voice list lives in `server/src/voices.ts` (5 Edge / 10 CosyVoice / 10 Doubao) and is selected per role in the UI — nothing to add to the config file.

## Environment Variables

Usually unnecessary; useful for troubleshooting or custom deployments:

| Variable | Purpose |
| --- | --- |
| `SHORTDECK_CONFIG_FILE` | Path to `config.json` |
| `SHORTDECK_DATA_DIR` | Data directory (workspaces / cache / output) |
| `SHORTDECK_OUT_DIR` | Final video output directory |
| `SHORTDECK_ASSETS_DIR` | Static assets such as prompts |
| `SHORTDECK_USER_PROMPTS_DIR` | Prompt override directory, defaults to `<data dir>/prompts` |
| `SHORTDECK_BIN_DIR` | Directory of the bundled ffmpeg / ffprobe |
| `SHORTDECK_MUSIC_DIR` | Custom music directory, default `<data dir>/music` |
| `SHORTDECK_SFX_DIR` | Custom SFX directory (`whoosh.wav` / `impact.wav`), default is the synthesized set |
| `SHORTDECK_REMOTION_DIR` | Point at the `remotion/` project, used by packaged builds |
| `SHORTDECK_RENDER_TMP` | Temp directory for card rendering. Only needed when security software blocks the system Temp (`pre-encode.mp4: Permission denied`); auto-detected by default |
| `PORT` / `HOST` | Backend listen address, defaults `4000` / `127.0.0.1` |
| `SHORTDECK_OPEN_SETTINGS=1` | Open the settings page on startup |
| `SHORTDECK_OPEN_DEVTOOLS=1` | Auto-open DevTools in dev mode |
| `SHORTDECK_LOG_LEVEL` | Backend log level, default `info` |
| `SHORTDECK_CACHE_MAX_MB` | Footage cache limit in MB, default 2048; least recently used files are evicted |
| `SHORTDECK_SCRIPT_MAX_STEPS` | Main step limit for the ReAct writing loop (one model call per step), default 40, adjustable 4–100. Before the first save the model is nudged to start writing after about 1/4 of the steps and only save_script is accepted after 1/2; once review passes only submit_script is accepted. If the main budget is exhausted without submission but review has passed and the hard checks are clean, at most 3 additional closing steps are allowed, so the total is at most `maxSteps + 3` model calls; otherwise the loop stops when the main budget is exhausted. If nothing is submitted, the task fails; the fetched article is kept and Continue reruns writing |
| `SHORTDECK_SCRIPT_CONTEXT_KB` | Context budget (KB, estimated from the UTF-8 bytes of `JSON.stringify(messages)`) for the ReAct writing conversation, default 160, adjustable 32–4096, invalid values fall back to the default. Checked before every model call: if within budget the messages are sent as-is; if over, the opening system prompt and initial task brief are kept, whole turns are dropped from the oldest (assistant tool_calls go together with their tool results, user nudges go together with the assistant reply that follows), the most recent turn and any pending message are always kept, and a short system note is inserted before the kept messages stating how many earlier turns were omitted. Each trim logs `reactContextTrim`, and the `context` field of `_script-trace.json` records the cumulative `trimmedTurns`, the `peakBytes` peak and the `lastTrimmedTurns` of the latest trim. The budget only applies to conversation history, not to the size of any single tool result |
| `SHORTDECK_SCRIPT_REVIEW_THRESHOLD` | Review pass score, 0~1, default 0.82. Two factual gates also block a pass even when the score is high: fidelity below 0.6, or any factual/attribution/fabrication issue listed in issues |

How the prompt override layer works is covered in [prompts_EN.md](prompts_EN.md).
