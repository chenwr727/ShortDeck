English | [简体中文](README.md)

<h1 align="center">ShortDeck</h1>

<p align="center"><b>Turn an article into a narrated vertical short, ready to post.</b></p>

<p align="center">You approve the script and the footage / cards; everything else runs automatically.<br />
1080×1920 · Podcast / Crosstalk / Stand-up · Intro / chapter / info / outro cards · Free Edge TTS · Local desktop app</p>

> For creators and operators turning articles or long-form posts into narrated short videos.

<p align="center">
  <a href="https://github.com/chenwr727/ShortDeck/releases"><img alt="Download for Windows" src="https://img.shields.io/badge/Download-Windows-2f6fed?style=for-the-badge&logo=windows&logoColor=white"></a>
  <a href="#sample-showcase"><img alt="Watch 3 samples" src="https://img.shields.io/badge/Watch-3%20samples-111?style=for-the-badge"></a>
</p>

<p align="center"><sub>Requires: an OpenAI-compatible LLM key + one stock-site key (Pixabay or Pexels), or switch to the key-free NASA footage source. Edge TTS needs no key. For the card styles shown in the samples, download the slim package.</sub></p>

<p align="center">Windows 10/11 portable · ffmpeg bundled · no GPU required · macOS / Linux run from source</p>

## Sample Showcase

One article, three script styles, three completely different videos; each includes intro, chapter, info and outro cards. These are 60-second previews of actual engine output.

[📄 Original article: I Waited Twelve Years, and Jia Yueting Finally Gave Up on Cars](https://www.bohaishibei.com/post/115203/)

<table>
  <tr>
    <td align="center"><video controls src="https://github.com/user-attachments/assets/c880701e-5465-49e1-aeaf-081085825e3d"></video><br /><b>Podcast · The Car That Never Got Built</b></td>
    <td align="center"><video controls src="https://github.com/user-attachments/assets/0fc32614-8c59-4657-be6c-2a1ba6404ddc"></video><br /><b>Crosstalk · 12 Years, Then No Car</b></td>
    <td align="center"><video controls src="https://github.com/user-attachments/assets/2ed4ba33-7828-4041-86fd-8397d7aca331"></video><br /><b>Stand-up · The 200-Million-Yuan Sales Pitch</b></td>
  </tr>
</table>

Full videos run about 2 minutes; the previews show the first 60 seconds.

## Two Checkpoints, Everything Else Automatic

The hard part of "one-click AI video" is not generation — it is discovering after the render that the tone is off or the footage does not fit, and having to run the whole thing again. ShortDeck puts human review at the two most expensive moments:

| Checkpoint | What you can change |
| --- | --- |
| **Script** | Title and every line; dubbing starts only after you confirm |
| **Footage + cards** | Preview and replace each clip; edit intro / chapter / info / outro card copy and duration; rendering starts only after you confirm |

Everything else runs automatically: fetch article → write script → split lines → dub → match footage → subtitles / transitions / BGM → render MP4.<br />
A rerun resumes from the last saved stage; changing subtitles, BGM or volume only recomposes — no re-dubbing or re-matching (see [Task Artifacts](docs/artifacts_EN.md)).

It is not a digital-human / avatar tool, and not a multi-track editor; it only handles article → narrated short.

## Quick Start

### 1. Download

| Package | Size | Cards | Notes |
| --- | --- | --- | --- |
| `ShortDeck-x.y.z-win-portable-slim.zip` | ~206 MB | **Yes** | Same intro / chapter / info / outro cards as the samples; uses system Edge / Chrome |
| `ShortDeck-x.y.z-win-portable.zip` | ~189 MB | No | Lighter package; basic output only |

> For the cards shown in the samples, download the **slim** package. The standard package does not bundle the Remotion runtime; cards are off by default.<br />
> macOS / Linux currently run from source — see [Run from Source](docs/development_EN.md).

### 2. Add Keys

The settings dialog opens on first launch; afterwards use `Ctrl+,`. Only two things are required:

| Need | Required | Notes |
| --- | --- | --- |
| LLM | **Yes** | Any OpenAI-compatible endpoint: key + base URL + model name |
| Footage | **At least one** of Pixabay / Pexels, or use NASA | Pixabay / Pexels give free keys on signup; you can also pick the key-free NASA source on the Footage step (public-domain clips, mostly space / Earth / science) |
| TTS | Not needed | Edge online voices are free by default; add CosyVoice / Doubao for more voices |

Saved changes take effect immediately — no need to relaunch the app.

### 3. Make a Video

1. Paste an article URL or body text; choose Podcast / Crosstalk / Stand-up.
2. Edit the title and lines on the script page; confirm to start dubbing.
3. Preview / replace footage and set up cards; confirm to render. On the result page, adjust subtitles and BGM.

Desktop: **Show in folder** opens the MP4; in the browser it downloads.

**Requirements**: Windows 10/11 portable; macOS / Linux from source; no GPU; slim card rendering needs system Edge / Chrome; network access to your configured LLM, stock and TTS services.

## What You Get

| Capability | Notes |
| --- | --- |
| Vertical output | 1080×1920 default, 720×1280 optional, 24fps MP4 |
| Script styles | Podcast / Crosstalk / Stand-up; role names, voices and prompts editable |
| Voice | Free Edge TTS; CosyVoice / Doubao optional |
| Footage | Pixabay / Pexels / NASA (no key); per-paragraph matching and clip replacement, with source and license shown |
| Cards | Intro / chapter / info / outro; runtime included in the slim package |
| Subtitles and sound | Burned-in subtitles, BGM, SFX; size and volume adjustable |
| Re-runs | Resume from saved stages; subtitle / BGM / volume changes only recompose |
| Local data | Task artifacts, config and keys stay on your machine; no account or cloud queue |

## Workflow

```mermaid
flowchart LR
    A([Article URL / body]) --> B[Fetch + write script]
    B --> C{{Script review}}
    C --> D[Dub + match footage + build cards]
    D --> E{{Footage / card review}}
    E --> F[Subtitles / transitions / BGM]
    F --> G([Final MP4])
```

| Stage | Automatic | You confirm |
| --- | --- | --- |
| Input | Fetch article, build structured script | Script style, role names |
| Script | Write in the chosen style, split lines | Title and lines |
| Production | Dub, match footage, build cards | Voices, clip choices, card copy |
| Final cut | Subtitles, transitions, BGM, compose | Subtitle and BGM settings, render |

## Configuration

Defaults are production-ready: 1080×1920 / 24fps / 1.1× speed / BGM on. Common changes live in **File → Settings…** (`Ctrl+,`):

| What to change | Where |
| --- | --- |
| Resolution / frame rate / speed | Settings → Video / Voice |
| Camera motion / color / transitions / BGM | Settings → Video / Audio |
| Intro / chapter / info / outro cards | Footage review / Settings → Cards |
| Prompts | [Prompt editor](docs/prompts_EN.md) |

See [Configuration](docs/configuration_EN.md) for every field and config file locations, and [Remotion Cards](docs/remotion_EN.md) for card details.

## FAQ

- **No intro / cards after download?** Use `-slim.zip`; the standard package does not include the Remotion runtime. The slim package needs system Edge / Chrome — Windows 10+ ships with Edge.
- **Do I need a GPU, Node or Python?** No. The Windows build bundles ffmpeg and runs on a normal machine.
- **How much does it cost?** The app is MIT-licensed and free; Edge TTS is free; LLM and stock providers bill against their own quotas. No subscription.
- **Is my data uploaded?** Tasks, config and keys stay local. Article text, search terms and lines are sent to the LLM, stock and TTS services you configure. Read the [FAQ](docs/faq_EN.md) before using sensitive material.
- **macOS / Linux?** Run from source — see [Run from Source](docs/development_EN.md).
- **Can it do real actors or complex editing?** No; it is an article-to-narrated-short pipeline.
- **Windows SmartScreen on first launch?** The build is unsigned; choose **More info → Run anyway**.

## Common Commands

Source builds need Node.js 20+ and pnpm. See [Run from Source](docs/development_EN.md) for setup, pre-commit checks and the Electron mirror.

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Launch the desktop app (build web and main process first) |
| `pnpm dev:server` / `pnpm dev:web` | Run only the backend / frontend |
| `pnpm typecheck` / `pnpm lint` / `pnpm format` | Typecheck / ESLint / Prettier |
| `pnpm test` | Backend pure-function unit tests |
| `pnpm dist:win` / `:mac` / `:linux` | Package portable zip / dmg / AppImage |
| `pnpm dist:win:remotion` | Package with the Remotion card runtime |

## Documentation

| Doc | Contents |
| --- | --- |
| [Run from Source](docs/development_EN.md) | Dependencies, `pnpm dev`, Electron mirror, pre-commit checks |
| [Configuration](docs/configuration_EN.md) | All fields, result-page overrides, environment variables |
| [Prompt Editor](docs/prompts_EN.md) | Edit built-in prompts and overrides |
| [Remotion Cards](docs/remotion_EN.md) | Intro / outro / transitions / card review and customization |
| [Task Artifacts](docs/artifacts_EN.md) | Workspace files and resume behavior |
| [Packaging](docs/packaging_EN.md) | Size, card runtime, build flow |
| [FAQ](docs/faq_EN.md) | Troubleshooting and known limits |

## Credits and License

`msedge-tts` (online voices), `ffmpeg-static` / `ffprobe-static`, the free Pixabay and Pexels stock APIs, and NASA Image and Video Library.

Released under the [MIT License](LICENSE). Bundled ffmpeg, Edge TTS and Pixabay / Pexels / NASA assets follow their own licenses (NASA footage is generally public domain; check each clip's page).
