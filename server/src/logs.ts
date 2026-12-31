/*
 * 运行日志的文案：流水线里取，由 manager 按当时的界面语言挑一条落盘。
 */
import { bilingualMessage, type ErrorVars } from "./errors.js";
import type { Bilingual } from "./i18n.js";

export const LOG_TEXT = {
  // ——— 任务级（manager）———
  taskStart: { zh: "任务开始：{path}", en: "Task started: {path}" },
  voiceSettings: {
    zh: "配音设置：{engine}{voices} · {speed}× 语速",
    en: "Voice settings: {engine}{voices} · {speed}× speed",
  },
  scriptSaved: { zh: "已保存修改后的剧本", en: "Saved the edited script" },
  scriptConfirmed: {
    zh: "剧本已确认：{n} 段 / {sent} 句",
    en: "Script confirmed: {n} sections / {sent} lines",
  },
  scriptReady: { zh: "剧本已生成，确认后进入配音", en: "Script ready. Confirm it to start the voice-over." },
  ttsStart: { zh: "开始生成配音…", en: "Generating the voice-over…" },
  ttsRegen: {
    zh: "重新生成配音：{engine} · {speed}× 语速",
    en: "Regenerating the voice-over: {engine} · {speed}× speed",
  },
  ttsDone: {
    zh: "配音已完成：{n} 段，总时长 {sec} 秒",
    en: "Voice-over done: {n} sections, {sec}s total",
  },
  ttsReady: {
    zh: "配音就绪，去「素材确认」点「开始匹配素材」",
    en: "Voice-over ready. Open Footage and hit Start matching.",
  },
  materialSource: { zh: "素材来源：{source}", en: "Footage source: {source}" },
  sourceSkipped: { zh: "素材源 {source} 没配密钥，跳过", en: "No API key for {source}; skipped" },
  sourceFailed: { zh: "{source} 搜索失败：{reason}", en: "{source} search failed: {reason}" },
  sourceSupplement: {
    zh: "候选只有 {n} 个，补充 {source} 源",
    en: "Only {n} candidates; adding {source}",
  },
  resolution: { zh: "成片分辨率：{w}×{h}", en: "Output resolution: {w}×{h}" },
  materialStart: { zh: "开始按台词匹配素材…", en: "Matching footage to the lines…" },
  visualRemotionSkipMaterial: {
    zh: "画面模式：全 Remotion 场景，跳过素材检索与下载",
    en: "Visual mode: full Remotion scenes — skipping footage search and downloads",
  },
  scenePlan: {
    zh: "第 {n} 段分镜：{count} 个场景（{kinds}）",
    en: "Section {n} storyboard: {count} scenes ({kinds})",
  },
  scenePlanSummary: {
    zh: "已为 {n} 段生成 Remotion 分镜{failed}",
    en: "Generated Remotion storyboards for {n} sections{failed}",
  },
  scenePlanNone: {
    zh: "没有段落生成 Remotion 分镜，合成时改用单张信息卡或兜底画面",
    en: "No Remotion storyboards were generated; sections fall back to a single info card or default scene",
  },
  scenePlanFailed: {
    zh: "第 {n} 段分镜生成失败，退回单张信息卡：{reason}",
    en: "Storyboard failed for section {n}; falling back to a single info card: {reason}",
  },
  sceneRenderFailed: {
    zh: "第 {n} 段分镜视频渲染失败：{reason}",
    en: "Failed to render storyboard video for section {n}: {reason}",
  },
  sceneVideoUsed: {
    zh: "第 {n} 段用 Remotion 分镜场景铺满（{count} 个镜头）",
    en: "Section {n} filled with {count} Remotion storyboard scenes",
  },
  sceneVideoMissing: {
    zh: "第 {n} 段分镜渲染失败，改用兜底画面",
    en: "Storyboard render failed for section {n}; using the fallback scene",
  },
  materialReady: { zh: "素材已就绪：{n} 段", en: "Footage ready: {n} sections" },
  materialMatched: {
    zh: "素材已匹配，确认后开始合成视频",
    en: "Footage matched. Confirm to start rendering.",
  },
  materialConfirmed: {
    zh: "素材已确认，去「成片预览」设置字幕与 BGM 后生成成片",
    en: "Footage confirmed. Open Final cut, set subtitles and BGM, then render.",
  },
  sectionReady: { zh: "第 {n} 段就绪", en: "Section {n} ready" },
  sectionCardsReady: { zh: "第 {n} 段的版式卡就绪", en: "Cards for section {n} ready" },
  clipReplaced: {
    zh: "第 {n} 段换成新素材：{label}",
    en: "Section {n} switched to new footage: {label}",
  },
  cardsStart: { zh: "按当前参数生成版式…", en: "Generating cards with the current settings…" },
  cardsBuilt: {
    zh: "版式已生成并确认：{n} 张卡",
    en: "Cards generated and confirmed: {n} cards",
  },
  cardsConfirmedEmpty: { zh: "版式已确认：本次不加任何卡片", en: "Cards confirmed, none this time" },
  cardsFailed: {
    zh: "版式生成失败，本次成片不含卡片：{reason}",
    en: "Card generation failed, so this video has no cards: {reason}",
  },
  cardsReady: {
    zh: "版式已就绪：可以预览、换一个或删掉不要的卡，确认后进入合成",
    en: "Cards ready: preview, swap or drop any card, then confirm to render.",
  },
  cardsChangedResume: {
    zh: "版式有改动，成片会按新卡片重新合成",
    en: "Cards changed; the final cut will be re-rendered with them",
  },
  cardsChangedConfirm: {
    zh: "版式有改动，需要重新确认后再合成",
    en: "Cards changed; confirm them again before rendering",
  },
  bothConfirmed: {
    zh: "素材与版式都确认了，去「成片预览」设置字幕与 BGM 后生成成片",
    en: "Footage and cards confirmed. Open Final cut, set subtitles and BGM, then render.",
  },
  accentChanged: { zh: "配色换成 {accent}", en: "Accent switched to {accent}" },
  cardUpdated: { zh: "「{title}」已更新", en: "“{title}” updated" },
  cardPreviewFailed: {
    zh: "第 {n} 段卡片预览生成失败，稍后打开页面会重试",
    en: "Section {n} card preview failed; it will be retried when the page opens",
  },
  infoCardBatch: {
    zh: "开始为 {n} 段配信息卡：逐段判断适合做成哪种卡，每段要调一次模型",
    en: "Adding info cards to {n} sections: each is judged separately and costs one model call",
  },
  infoCardAdded: {
    zh: "第 {n} 段信息卡：{kind}「{title}」",
    en: "Section {n} info card: {kind} “{title}”",
  },
  infoCardFailed: {
    zh: "第 {n} 段信息卡生成失败，只保留实拍：{reason}",
    en: "Section {n} info card failed, keeping the footage only: {reason}",
  },
  infoCardSummary: {
    zh: "已为 {n} 段生成信息卡{failed}",
    en: "Info cards added to {n} sections{failed}",
  },
  infoCardNone: { zh: "本次没有段落配信息卡", en: "No info cards this time" },
  subtitleResize: {
    zh: "字幕字号变了，分段片段会重新渲染",
    en: "Subtitle size changed, so segments will be re-rendered",
  },
  renderStart: {
    zh: "生成成片：字号 {size}（0=自动） · BGM {bgm}{file}",
    en: "Rendering: subtitle size {size} (0=auto) · BGM {bgm}{file}",
  },
  videoDone: { zh: "视频已生成：{path}", en: "Video ready: {path}" },
  resumeLog: {
    zh: "继续未完成的步骤（已完成的阶段会命中缓存）",
    en: "Continuing the unfinished steps (finished stages are cached)",
  },
  cancelled: { zh: "任务已取消", en: "Task cancelled" },
  oldVideoBusy: {
    zh: "旧成片被占用，暂时删不掉；合成时会覆盖它",
    en: "The old final cut is locked and can't be deleted; rendering will overwrite it",
  },

  // ——— 剧本（script.ts）———
  reuseTranscript: {
    zh: "复用已生成的剧本（_transcript.json）",
    en: "Reusing the generated script (_transcript.json)",
  },
  reuseHtml: { zh: "复用已抓取的正文", en: "Reusing the fetched article" },
  reactStart: {
    zh: "进入 ReAct 写稿：最多 {steps} 步（读原文 → 保存自检 → 审稿 → 提交）",
    en: "ReAct writing started: up to {steps} steps (read → save & check → review → submit)",
  },
  reactTool: { zh: "工具 {tool}：{detail}", en: "Tool {tool}: {detail}" },
  reactIdle: {
    zh: "第 {step} 步模型没有调用工具，提醒后继续",
    en: "Step {step}: the model called no tool; nudging it to continue",
  },
  reactUnchanged: {
    zh: "连续 {n} 次保存没有进展（内容原样或 issue 清单未变），已提醒模型真正修改",
    en: "The model made no progress for {n} saves in a row (identical content or unchanged issues); reminded it to revise",
  },
  reactHardStuck: {
    zh: "连续 {n} 次保存硬性问题清单都没变，提前停止写稿避免空耗：{issue}",
    en: "Hard issues unchanged across {n} consecutive saves; stopping early to avoid wasting steps: {issue}",
  },
  reactExplore: {
    zh: "第 {step} 步还没保存第一版，提醒尽快动笔（超过 {cap} 步只接受 save_script）",
    en: "Step {step}: no first draft yet; nudged to start writing (after {cap} steps only save_script is accepted)",
  },
  reactFailed: { zh: "写稿调用失败：{reason}", en: "Writing call failed: {reason}" },
  reactCleanSave: {
    zh: "已累计保存 {n} 版硬性问题清零的稿子仍未审稿（中间存过带硬问题的稿不清零），下一步只接受 critique_script",
    en: "{n} clean scripts saved in total without review (saves with hard issues don't reset the count); only critique_script is accepted next",
  },
  reactReviewStalled: {
    zh: "审稿连续 3 轮没有进展，已停止：第 {steps} 步，历史最高 {best} 分，最后一轮 {last} 分",
    en: "Review made no progress for 3 rounds; stopped at step {steps}, best {best}, last {last}",
  },
  reactIdleStop: {
    zh: "模型连续 3 次没有调用工具，第 {steps} 步提前停止",
    en: "The model called no tool 3 times in a row; stopped early at step {steps}",
  },
  reactAutoSubmitted: {
    zh: "审稿已通过且硬性校验零问题，模型未提交，已自动提交：{title}",
    en: "Review passed and the draft is clean, but the model didn't submit; auto-submitted: {title}",
  },
  reactStepLimit: {
    zh: "{steps} 步内没有得到通过审稿的剧本，任务停止",
    en: "No reviewed script was accepted within {steps} steps; stopping",
  },
  reactFallbackReviewed: {
    zh: "审稿未全过，已自动选用硬性校验零问题、审稿分最高的一版（{score} 分）进入剧本确认：可直接改稿后确认，也可重跑写稿",
    en: "Review didn't fully pass; kept the clean draft with the best review score ({score}) for script confirmation. Edit and confirm, or rerun writing",
  },
  reactFallbackUnreviewed: {
    zh: "写稿提前停止且最佳稿尚未完成审稿，已自动选用硬性校验零问题的最新一版进入剧本确认：请核对台词后再确认",
    en: "Writing stopped before the clean draft was reviewed; kept the latest clean draft for script confirmation. Please review the lines before confirming",
  },
  reactFallbackIssue: {
    zh: "待核对审稿意见 {n}：{issue}",
    en: "Review note {n} to check: {issue}",
  },
  reactFallbackStage: {
    zh: "审稿未全过，已保留最佳干净稿待人工确认",
    en: "Review not fully passed; best clean draft kept for confirmation",
  },
  reactSubmitted: { zh: "ReAct 提交通过：{title}", en: "ReAct script submitted: {title}" },
  reactContextTrim: {
    zh: "第 {step} 步上下文约 {bytes} KB，超过预算 {budget} KB：已裁掉较早的 {turns} 轮对话（保留系统提示、任务说明和最近几步）",
    en: "Step {step}: context ~{bytes} KB exceeds the {budget} KB budget; dropped {turns} earlier turn(s) (system prompt, task brief and recent steps kept)",
  },
  scriptReadyLog: { zh: "剧本已就绪：{title}", en: "Script ready: {title}" },

  // ——— 配音（tts.ts）———
  reuseAudioManifest: {
    zh: "复用已生成的配音清单（_durations.json）",
    en: "Reusing the generated audio manifest (_durations.json)",
  },
  ttsScriptChanged: {
    zh: "台词有改动，重新生成配音",
    en: "The lines changed, so the voice-over is regenerated",
  },
  ttsEngineLog: {
    zh: "配音引擎：{engine} / {model} · 语速 {speed}×",
    en: "TTS engine: {engine} / {model} · speed {speed}×",
  },
  voiceAssign: { zh: "音色分配：{list}", en: "Voice assignment: {list}" },
  reuseAudio: { zh: "复用音频 {file}", en: "Reusing audio {file}" },
  ttsAttemptFailed: {
    zh: "配音失败（第 {i}/{total} 次）：{reason}",
    en: "Voice-over failed (attempt {i}/{total}): {reason}",
  },
  dialogueDone: {
    zh: "第 {n} 段 · {speaker}（{voice}）：{lines} 句 / {sec}s",
    en: "Section {n} · {speaker} ({voice}): {lines} lines / {sec}s",
  },

  // ——— 素材（material.ts）———
  reuseTerms: { zh: "复用检索词（_terms.json）", en: "Reusing the search terms (_terms.json)" },
  termsPromptUpdated: {
    zh: "检索词提示词有更新，重新生成检索词",
    en: "The search-term prompt changed, regenerating the terms",
  },
  termsPartial: {
    zh: "检索词只覆盖 {done}/{total} 段，{action}",
    en: "Search terms only cover {done}/{total} sections, {action}",
  },
  noEnglishTerms: {
    zh: "第 {n} 段拿不到英文检索词，改用台词关键词",
    en: "Section {n} got no English terms, using line keywords instead",
  },
  termsReady: {
    zh: "检索词已生成：{n} 段 × {k} 个（示例：{sample}）",
    en: "Search terms ready: {n} sections × {k} each (e.g. {sample})",
  },
  visionPicked: {
    zh: "视觉选片：看 {n} 张缩略图 → {label}（{sec}s, {w}×{h}）",
    en: "Picked from visuals: {n} thumbnails → {label} ({sec}s, {w}×{h})",
  },
  visionNoPick: {
    zh: "视觉选片没有给出可用画面，回退到标签选片",
    en: "Visual selection found nothing usable, falling back to tags",
  },
  visionUnsupported: {
    zh: "模型不支持图片输入，本次任务改用标签选片：{reason}",
    en: "The model can't take image input; using tag selection for this task: {reason}",
  },
  visionFailed: {
    zh: "本段视觉选片失败，先退回标签选片，下一段继续尝试看图：{reason}",
    en: "Visual selection failed here; falling back to tags and retrying vision on the next section: {reason}",
  },
  aiSelectFailed: {
    zh: "AI 选片失败，改用时长匹配：{reason}",
    en: "AI selection failed, matching by duration instead: {reason}",
  },
  termFallback: {
    zh: "「{term}」没有贴切素材，改用「{short}」重搜",
    en: "No good match for “{term}”, searching “{short}” instead",
  },
  noNewCandidates: {
    zh: "连续两个检索词几乎没带来新素材（当前 {n} 个），停止继续检索",
    en: "Two terms in a row brought almost nothing new ({n} so far), stopping the search",
  },
  unusableSkipped: {
    zh: "跳过 {n} 条当不了底的素材（绿幕、烟花、图表、背景模板）",
    en: "Skipped {n} clips unusable as a backdrop (green screen, fireworks, charts, templates)",
  },
  reuseMaterial: {
    zh: "复用已匹配的素材（_videos.json）",
    en: "Reusing the matched footage (_videos.json)",
  },
  signatureChanged: {
    zh: "素材来源、画幅或时长门槛变了，重新匹配素材（{source}）",
    en: "Source, aspect or duration threshold changed; matching again ({source})",
  },
  matchStart: {
    zh: "第 {n} 段匹配素材（需 {sec}s）：{terms}",
    en: "Matching section {n} (needs {sec}s): {terms}",
  },
  noCandidatesForSection: {
    zh: "第 {n} 段没有检索到素材，改用设计卡",
    en: "Section {n} found no footage; using a design card",
  },
  fewCandidates: {
    zh: "第 {n} 段新素材只有 {fresh} 个，放宽到已用过的候选（共 {total} 个）",
    en: "Section {n} had only {fresh} fresh clips; allowing previously used ones ({total} total)",
  },
  noPickForSection: {
    zh: "第 {n} 段没有可选素材，改用设计卡",
    en: "Section {n} has no usable clip; using a design card",
  },
  noExactForSection: {
    zh: "第 {n} 段没有内容匹配的素材，改用设计卡",
    en: "Section {n} has no content-matched clip; using a design card",
  },
  loosePick: {
    zh: "第 {n} 段只有 {exact} 个贴切素材，放宽到只蒙对通用词的候选",
    en: "Section {n} had only {exact} on-topic clips; allowing loosely matched ones",
  },
  loopFill: {
    zh: "第 {n} 段没有 {need}s 以上的整条素材，用 {have}s 的素材循环铺满",
    en: "No clip longer than {need}s for section {n}; looping a {have}s clip to fill it",
  },
  downloadRetry: {
    zh: "第 {n} 段下载失败，换下一个候选：{reason}",
    en: "Section {n} download failed, trying the next candidate: {reason}",
  },
  downloadAllFailed: {
    zh: "第 {n} 段素材下载全部失败（已试 {tried} 个），改用设计卡",
    en: "Section {n} couldn't download any clip ({tried} tried); using a design card",
  },
  clipChosen: {
    zh: "第 {n} 段 → {label}（{sec}s, {w}×{h}）",
    en: "Section {n} → {label} ({sec}s, {w}×{h})",
  },
  shotCount: { zh: "第 {n} 段共 {shots} 个镜头", en: "Section {n} is split into {shots} shots" },

  // ——— 版式（cards.ts）———
  accentFromFrame: {
    zh: "按画面主色选配色：{accent}{note}",
    en: "Accent taken from the frame: {accent}{note}",
  },
  accentVisionFailed: {
    zh: "视觉选色失败，用默认主色：{reason}",
    en: "Visual accent selection failed, using the default: {reason}",
  },
  noCardTypes: { zh: "没有可用的卡片类型，跳过版式", en: "No card types are on, skipping cards" },
  aiDrafting: {
    zh: "正在让 AI 为片头 / 章节 / 片尾写文案并选模板…",
    en: "Asking the AI for intro / chapter / outro copy and templates…",
  },
  accentManual: { zh: "按你的选择用主色：{accent}", en: "Using the accent you picked: {accent}" },
  aiDraftFailed: {
    zh: "AI 设计版式失败，改用内置模板：{reason}",
    en: "AI card drafting failed, using built-in templates: {reason}",
  },
  cardsGenerated: {
    zh: "版式已生成：{n} 张卡 · 风格 {style}",
    en: "Cards generated: {n} · style {style}",
  },
  rewriteTitle: { zh: "换文案：{title}", en: "Rewriting the copy: {title}" },
  rewriteFailed: { zh: "换文案失败：{reason}", en: "Couldn't rewrite the copy: {reason}" },
  cardRenderFailed: {
    zh: "「{title}」卡片渲染失败：{reason}",
    en: "Card “{title}” failed to render: {reason}",
  },
  stillRenderFailed: {
    zh: "卡片静帧渲染失败：{reason}",
    en: "Card still frame failed to render: {reason}",
  },
  notFitCard: {
    zh: "第 {n} 段不适合做信息卡，或模型没给出可用字段",
    en: "Section {n} doesn't suit an info card, or the model returned no usable fields",
  },
  infoCardUngrounded: {
    zh: "第 {n} 段信息卡没通过校验，已跳过：{what}",
    en: "Section {n} info card failed validation; skipped: {what}",
  },
  infoCardTrimmed: {
    zh: "第 {n} 段信息卡去掉 {k} 处台词里没有的内容",
    en: "Section {n} info card dropped {k} items that aren't in the lines",
  },
  titleUsed: {
    zh: "第 {n} 段的主题「{title}」已在别处用过，跳过以免重复",
    en: "The title “{title}” for section {n} is already used elsewhere; skipping it",
  },
  titleRepeated: {
    zh: "第 {n} 段的标题「{title}」与前一张重复，这张不带标题",
    en: "Section {n} repeats the title “{title}”; this card renders without it",
  },
  infoLayerRenderFailed: {
    zh: "「{title}」信息层渲染失败：{reason}",
    en: "Info layer “{title}” failed to render: {reason}",
  },

  // ——— 预渲染契约自检（selfcheck.ts，由合成阶段调用）———
  contractStart: {
    zh: "开始预渲染契约自检：对账台词 / 配音 / 素材 / 卡片区间与分镜覆盖",
    en: "Checking the render contract: lines vs. voice-over vs. footage vs. card ranges and scene coverage",
  },
  contractPassed: {
    zh: "预渲染契约自检通过：{errors} 项阻断，{warnings} 项提醒",
    en: "Render contract check passed: {errors} blocking issue(s), {warnings} warning(s)",
  },
  contractBlocked: {
    zh: "预渲染契约自检未通过：{errors} 项阻断，{warnings} 项提醒，已停止合成",
    en: "Render contract check failed: {errors} blocking issue(s), {warnings} warning(s); composition stopped",
  },
  contractItemError: {
    zh: "契约阻断 {code}：{detail}",
    en: "Contract blocker {code}: {detail}",
  },
  contractItemWarn: {
    zh: "契约提醒 {code}：{detail}",
    en: "Contract warning {code}: {detail}",
  },

  // ——— 合成（compose.ts）———
  designCardUsed: {
    zh: "第 {n} 段使用设计卡：「{quote}」",
    en: "Section {n} uses a design card: “{quote}”",
  },
  designCardFailed: {
    zh: "第 {n} 段设计卡渲染失败，改用纯色底",
    en: "Section {n} design card failed to render; using a solid background",
  },
  reuseClip: { zh: "复用已渲染片段 {file}", en: "Reusing the rendered clip {file}" },
  clipStale: {
    zh: "第 {n} 段的素材或参数变了，重新渲染片段",
    en: "Section {n} footage or settings changed; re-rendering the clip",
  },
  probeFailedAvg: {
    zh: "无法探测片段时长，按平均时长估算转场偏移",
    en: "Couldn't probe clip durations; estimating transition offsets from the average",
  },
  transitionClamped: {
    zh: "转场 {t}s 对最短片段 {short}s 过长，已收敛为 {fade}s",
    en: "A {t}s transition is too long for the shortest clip ({short}s); clamped to {fade}s",
  },
  reuseOutput: { zh: "复用已生成的成片（_output.mp4）", en: "Reusing the rendered video (_output.mp4)" },
  outputStale: { zh: "成片参数已变，重新合成", en: "Render settings changed; rendering again" },
  outputPartial: {
    zh: "上次合成没跑完，丢弃不完整的成片重新合成",
    en: "The last render didn't finish; discarding it and rendering again",
  },
  lookBoost: {
    zh: "画面增强：运镜 {motion} · 调色 {grade}",
    en: "Visual boost: motion {motion} · grade {grade}",
  },
  introTitle: { zh: "片头：{title}", en: "Intro: {title}" },
  introFadeSkipped: {
    zh: "有片头卡，跳过开场黑场淡入，首帧直接作封面",
    en: "Intro card present: skipping the opening fade so the first frame works as the cover",
  },
  introCardFailed: {
    zh: "片头卡没渲染出来，本次成片不含片头（原因见上一条渲染日志）",
    en: "The intro card didn't render, so this video has no intro (see the render log above)",
  },
  outroTitle: { zh: "片尾：{title}", en: "Outro: {title}" },
  outroCardFailed: {
    zh: "片尾卡没渲染出来，本次成片不含片尾（原因见上一条渲染日志）",
    en: "The outro card didn't render, so this video has no outro (see the render log above)",
  },
  reuseRemotionIntro: { zh: "复用已渲染的 Remotion 片头", en: "Reusing the rendered Remotion intro" },
  remotionIntroUsed: { zh: "片头使用 Remotion 模板", en: "Intro uses the Remotion template" },
  remotionIntroUnavailable: {
    zh: "Remotion 片头不可用，回退到字幕标题",
    en: "Remotion intro isn't available; falling back to the caption title",
  },
  reuseRemotionOutro: { zh: "复用已渲染的 Remotion 片尾", en: "Reusing the rendered Remotion outro" },
  remotionOutroUsed: { zh: "片尾使用 Remotion 模板", en: "Outro uses the Remotion template" },
  remotionOutroUnavailable: {
    zh: "Remotion 片尾不可用，本次不加片尾",
    en: "Remotion outro isn't available; no outro this time",
  },
  infoLayerOverlay: {
    zh: "第 {n} 段叠加信息层「{title}」（{kind}）",
    en: "Section {n} overlays the info layer “{title}” ({kind})",
  },
  infoLayerMissing: {
    zh: "第 {n} 段信息层没渲染出来，本段只用实拍",
    en: "Section {n} info layer didn't render; this section uses footage only",
  },
  infoCardReplaces: {
    zh: "第 {n} 段无素材，用信息卡「{title}」整段替代",
    en: "Section {n} has no footage; the info card “{title}” stands in for it",
  },
  infoCardFallback: {
    zh: "第 {n} 段信息卡没渲染出来，回退实拍",
    en: "Section {n} info card didn't render; falling back to footage",
  },
  chapterMissing: {
    zh: "第 {n} 段过场卡「{title}」没渲染出来，成片缺这张卡",
    en: "The chapter card “{title}” before section {n} didn't render; the video is missing it",
  },
  chapterSkipped: {
    zh: "第 {n} 段过场卡渲染失败，本次跳过",
    en: "The chapter card before section {n} failed to render; skipping it",
  },
  sectionCompose: {
    zh: "合成第 {n} 段（{sec}s，{lines} 句{shots}）",
    en: "Composing section {n} ({sec}s, {lines} lines{shots})",
  },
  chapterInsertedCards: {
    zh: "已插入 {n} 张章节卡（共 {sec}s）",
    en: "Inserted {n} chapter cards ({sec}s total)",
  },
  chapterInsertedPlain: {
    zh: "已插入 {n} 张段落过场卡（每张 {sec}s）",
    en: "Inserted {n} section transition cards ({sec}s each)",
  },
  remotionSubtitleUnavailable: {
    zh: "Remotion 字幕层不可用，回退 libass：{reason}",
    en: "Remotion subtitles aren't available; falling back to libass: {reason}",
  },
  bgmFailed: { zh: "BGM 生成失败，跳过混音", en: "BGM generation failed; skipping the mix" },
  bgmOff: {
    zh: "配置里关掉了 BGM，本次不混入背景音乐",
    en: "BGM is off in the config; skipping background music this run",
  },
  sfxFailed: {
    zh: "音效生成失败，本次不加音效",
    en: "Sound effects failed to generate; skipping them",
  },
  mergeSummary: {
    zh: "合并 {n} 个片段{bgm}{transition}{sfx}",
    en: "Merging {n} clips{bgm}{transition}{sfx}",
  },
  missingCards: {
    zh: "注意：本次成片缺少 {n} 张已确认的版式卡",
    en: "Heads-up: this video is missing {n} confirmed cards",
  },
  qualityStart: {
    zh: "开始验收成片：检查容器、分辨率、帧率、音轨、黑场、静音/削波与时长",
    en: "Checking the final cut: container, resolution, frame rate, audio track, black frames, silence/clipping and duration",
  },
  qualitySummary: {
    zh: "成片验收：{status}（{pass} 项通过，{warn} 项提醒，{fail} 项未通过）",
    en: "Final-cut check: {status} ({pass} passed, {warn} warnings, {fail} failed)",
  },
  qualityPassed: { zh: "通过", en: "passed" },
  qualityWarnings: { zh: "通过（有提醒）", en: "passed with warnings" },
  qualityFailed: { zh: "未通过", en: "failed" },
  qualityItemPass: { zh: "验收项 {id} 通过：{detail}", en: "Check {id} passed: {detail}" },
  qualityItemWarn: { zh: "验收提醒 {id}：{detail}", en: "Check {id} warning: {detail}" },
  qualityItemFail: { zh: "验收未通过 {id}：{detail}", en: "Check {id} failed: {detail}" },
  qualityError: {
    zh: "成片验收自身出错（不影响成片生成）：{reason}",
    en: "The final-cut check itself errored (the video is unaffected): {reason}",
  },

  // ——— 抓取（fetcher.ts）———
  fetchRetry: { zh: "抓取失败，重试一次…", en: "Fetch failed, retrying once…" },
  serverRetry: { zh: "站点返回 {status}，重试一次…", en: "The site returned {status}, retrying once…" },
  pastedText: {
    zh: "使用粘贴的正文（{n} 字）",
    en: "Using the pasted text ({n} characters)",
  },
  fetching: { zh: "抓取网页：{url}", en: "Fetching the page: {url}" },
  decrypted: { zh: "已解密 36kr 正文数据", en: "Decrypted the 36kr article payload" },
  decryptFailed: {
    zh: "36kr 正文解密失败，页面可见文本也不足",
    en: "Couldn't decrypt the 36kr payload, and the visible text isn't enough",
  },
  fetched: {
    zh: "抓取完成：正文 {chars} 字 · {paragraphs} 段 · 来源 {source}",
    en: "Fetched: {chars} characters · {paragraphs} paragraphs · source {source}",
  },
  linkDensity: {
    zh: "正文里链接占比 {percent}%，可能混入了导航或推荐位",
    en: "Links make up {percent}% of the text; navigation or recommendations may have leaked in",
  },
  truncated: { zh: "正文过长，截断到 {n} 字", en: "The article was too long, truncated to {n} characters" },
} as const satisfies Record<string, Bilingual>;

export type LogKey = keyof typeof LOG_TEXT;

/** 取一条日志文案：两种语言都已填好占位符 */
export function logText(key: LogKey, vars?: ErrorVars): Bilingual {
  return bilingualMessage(LOG_TEXT[key], vars);
}
