English | [简体中文](remotion.md)

# Remotion Cards: Intro / Outro / Layout (Optional)

`remotion/` is a standalone Remotion project that renders every card in the video: the intro (dark gradient background, big title popping in line by line, accent rule, bottom progress bar), the outro (follow prompt, account pill), chapter cards, and the fallback quote card. The backend shells out to it and **never installs Remotion into `server/`**.

```bash
cd remotion
npm install   # the first render also downloads Chrome Headless Shell (~131 MB)
npm run studio   # open Studio to tweak titles, colors and pacing live
```

Once installed, set **Intro / title length** (`TITLE_DURATION`) above 0 in settings (default 2.4). Composition renders the intro first, adds a silent audio track and normalizes encoding, then joins it with the body segments through the usual transitions; set it to 0 to skip the intro. A failed render falls back to the subtitle title. The intro title and subtitle are fully visible on frame 0, the backdrop is a frame from the first footage clip, and the opening fade is skipped — so the platform's automatic first-frame cover is the designed cover. The final-cut page can also download the cover separately.

The outro has its own switch: set `OUTRO_DURATION` above 0 (e.g. 3) and a follow prompt card is appended after the body, with its copy and account name controlled by `OUTRO_TITLE` and `OUTRO_HANDLE`.

The same templates also render the **fallback quote card**: when a segment has no usable footage, the task no longer fails — a card with quote mark, key sentence and takeaway is rendered instead (`QUOTE_FALLBACK=1`, on by default). If Remotion itself is unavailable, a plain gradient card is used so a video always ships.

When you want breathing room between segments, set `CHAPTER_DURATION` above 0 (default 2): each segment gets a chapter card in front of it (big index number, the segment's first line, progress dots at the bottom); 0 skips them. It is a pure insertion — body clips shift right, audio and subtitles stay inside their own clips, so the timeline model does not change.

## Card Review and Templates

Footage confirmation also generates the card manifest: one model call produces the whole manifest — intro (`TitleCard` / `TitleHero`), chapter cards (`ChapterCard` / `ChapterSplit`, from segment 2 on, only before segments of at least 10 seconds; the model picks only real topic turns, at most 2, and skips them entirely when there is no turn) and outro (`OutroCard` / `OutroMinimal`). A vision model picks the primary color from the palette (`CARD_ACCENT` plus 5 presets); you can also pick the primary color and chapter card duration up front — once you pick, that choice wins, otherwise the model and config decide.

The step is WYSIWYG: every card is rendered with the same components as the final video, both as a still and as a frame-accurate preview, so editing title, label, duration or color redraws immediately. Switch template, rewrite copy or change color per card, or regenerate the whole set. Only cards whose parameters changed are re-rendered; the rest reuse the files under `cards/`.

If the model is unavailable or returns something invalid, the built-in templates take over (intro from the title, chapter cards from each segment's first line, outro from the follow prompt) and the pipeline keeps going.

Worth knowing:

- Cards always transition into and out of their neighbours through black (`fadeblack`), consistently for intro / chapter / outro cards, while body-to-body transitions still rotate per `TRANSITION_STYLE`, so cards never break the rhythm of the cut.
- Auto info cards are capped: at most 2 per video, and segments under 12 seconds are skipped (you can still add cards manually per segment on the Footage page).
- Info card templates: `PersonCard` / `PersonCardHero` / `PersonCardCompact`, `CompareCard` / `CompareCardStacked`, `TimelineCard`, `ListCard` (key points), `StatCard` / `StatCardSplit`. Overlay layers reveal items on cue via quote timing (beats, compare columns, timeline nodes); after the last item they hold 2.8 seconds and fade out over 0.4 seconds so the footage can breathe again. Static cards without timed items show for 7 seconds, and stay to the end if less than 0.8 seconds would remain.
- Edge TTS returns word-level timestamps: beat reveals, compare column and timeline node timing, long subtitle cue splits, and the accent-colored highlight of card keywords inside subtitles are aligned to real word times (on the ASS subtitle path the keyword turns accent exactly when spoken; the Remotion subtitle layer highlights the whole cue). Other TTS engines fall back to per-character estimates within each sentence. Stat numbers roll from 0 to the target value on entry, and CompareCard columns slide in from their own side.
- **Any failure falls back** to the plain ASS title card instead of blocking the render; the log states the reason.
- To restyle a card, edit the matching component under `remotion/src/` (`TitleCard` / `TitleHero` / `ChapterCard` / `ChapterSplit` / `OutroCard` / `OutroMinimal` / `QuoteCard`); see [remotion/README.md](../remotion/README.md) (Chinese).
- The standard desktop build **does not bundle** this directory by default; the `-slim.zip` release includes the card runtime (using system Edge / Chrome). To add cards to a standard build, use the cards packaging command (see [packaging_EN.md](packaging_EN.md)), or drop the whole `remotion/` folder next to the app, or point `SHORTDECK_REMOTION_DIR` at it.
- A single render takes about 5–8 seconds (1080×1920, 2.4s intro); retries reuse an already rendered card.
