English | [简体中文](prompts.md)

# Prompt Editor

**File → Prompts…** (`Ctrl+P`) opens a separate window for editing the built-in prompts. Changes are written under `prompts/` in the data directory and **only cover the keys you touched**: reads fall back from the override layer to the built-in file key by key, so deleting one key never invalidates the whole file. Saving takes effect for the next task's drafting / search; existing tasks are untouched. Script writing itself is a ReAct tool loop — tool instructions and validation are appended by the app and are not in this table.

The 17 editable fields:

| File | Field | Purpose |
| --- | --- | --- |
| `podcast.json` | Writer | Structure, segment count and tone of the podcast |
| `crosstalk.json` | Writer | Structure and punchline density of the crosstalk act |
| `talkshow.json` | Writer | Structure and style of the stand-up bit |
| `critic.json` | Review | Scoring dimensions and factual rules; the model revises using the score and issues and resubmits until it passes |
| `material.json` | Search terms | Turn lines into English keywords for stock sites |
| `video_select.json` | Clip pick | Pick footage by tags |
| `vision_select.json` | Visual pick | Pick footage from thumbnails; also likelier to grab unrelated shots |
| `card_accent.json` | System message / User message | Pick an accent from the palette using material thumbnails |
| `card_chapters.json` | System message / User message | Intro, chapter and outro titles plus layouts |
| `card_rewrite.json` | System message / User message | Rewrite only the card title when asked for another option |
| `card_info.json` | System message / User message | Build 0–3 info cards from the paragraph's lines (each covers at least two consecutive lines and they appear in order); facts must be grounded in the lines that card covers. Beyond the common variables it accepts `{{SENTENCES}}` (numbered lines), `{{SENTENCE_COUNT}}`, `{{MAX_CARDS}}` and `{{SCOPE}}` (the range note when swapping a card or adding another) |
| `scene_storyboard.json` | System message / User message | Split each paragraph into 2–4 consecutive scenes in Full Remotion mode; beyond the common variables it accepts `{{SCENE_RANGE}}` and `{{CARRY_CONTEXT}}` (cross-paragraph handoff: previous closing scene's template and used titles — only this short state, not the full earlier storyboards) |

Worth knowing:

- `{{SPEAKER_MAIN}}` / `{{SPEAKER_GUEST}}` are role-name placeholders, substituted from the names on the script page / in settings before drafting — keep them when editing copy. The built-in templates use them in all three styles' **writer**: the writer states each role's job (e.g. in podcast the host carries the argument, facts and turns while the guest probes for the audience and adds friction) and restricts the JSON `speaker` to those names; the solo style has only the host and no guest name.
- Card templates use placeholders such as `{{PALETTE}}`, `{{TITLE}}` and `{{PARAGRAPHS}}` for runtime data — keep them too; the full list is in each field's hint in the prompt window.
- **Restore default** (top right of each field) only drops the override for that one key, removing the file too once it is empty; prompts cannot be saved empty.
- You can also edit `<data dir>/prompts/*.json` directly (same shape as the built-in files) — changes are picked up on save, no backend restart, because reads compare `mtime` and file size. Shortcut: **File → Open data directory**.
- Only the files and keys listed above are accepted; the API rejects arbitrary filenames so nothing can be written elsewhere.
- In dev you can also open `/prompts.html` on the frontend origin directly.

The override directory can be moved with `SHORTDECK_USER_PROMPTS_DIR`; see [configuration_EN.md](configuration_EN.md#environment-variables).
