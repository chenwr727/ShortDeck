English | [简体中文](artifacts.md)

# Task Artifacts and Resuming

Each task keeps a full set of intermediate files under `<data dir>/workspaces/<timestamp>/` (`server/data/workspaces/` when running from source, `UserData/data/workspaces/` for the portable build):

```
20261115-214501/
  _html.txt          # fetched article
  _script-trace.json # ReAct writing trace: tool calls and results per step (debug only, safe to delete)
  _transcript.json   # structured script (the version submitted by ReAct; used for voice-over once confirmed)
  _terms.json        # search terms per segment
  *.mp3              # per-sentence audio, named segment_sentence_part
  _durations.json    # audio durations
  _videos.json       # footage manifest
  clips/ subs/       # segment videos and ASS subtitles
  cards/             # card videos and stills, fingerprinted by their parameters
  _task.json         # task state snapshot (includes the card manifest) for resuming
  _bgm.wav           # mixed background music
  _output.mp4        # final video
  _quality-report.json # final-cut check report (container, resolution, fps, streams, duration, black frames, volume, silence, plus missing-card/fallback counts)
  _compose-meta.json   # plan metadata for this compose, used to replay the check when a cached output is reused
  _contract-report.json # pre-render contract check report (lines/voice-over/footage/card ranges/scene coverage/text overflow)
```

A rerun after an interruption reuses what is already on disk and only fills in the missing parts; clicking **Regenerate** on the preview page deletes `_output.mp4` and `clips/` and reruns composition, keeping all audio and footage.

**Final-cut check**: after each compose writes `_output.mp4`, ffprobe reads the container, resolution, frame rate and audio/video streams, and a single ffmpeg scan measures black frames, long silences and mean/peak volume; duration drift is compared with the planned timeline. Missing cards and sections that fell back to design cards or scenes are recorded too. Results are graded `pass` / `warn` / `fail`, written to `_quality-report.json` and shown on the preview page; `fail` is recorded as-is and never deletes the video. When a cached output is reused without a matching report (old tasks or a replaced file), the check runs once more.

**Pre-render contract check** runs before composition starts: every paragraph's line count must match its voice-over clips, every paragraph needs a footage item, info-card sentence ranges must be valid and non-overlapping, scene plans must cover each paragraph's lines seamlessly, card quotes must be traceable in their lines, card text must fit the template width limits, and the card manifest must not contain out-of-range chapter cards or duplicate intros/outros. Issues are `error` (blocking) or `warning`: any error stops composition with an explanation, warnings are logged only, and the report is written to `_contract-report.json`.

For the data directory location and variables such as `SHORTDECK_DATA_DIR`, see [configuration_EN.md](configuration_EN.md#environment-variables); **File → Open data directory** takes you straight there.
