简体中文 | [English](configuration_EN.md)

# 配置

界面里通过 **文件 → 设置…**（`Ctrl+,`）填写，保存后立即生效。配置文件位置：

| 运行方式 | 路径 |
| --- | --- |
| 免安装版 | `<exe 同级>/UserData/config.json` |
| 安装版 / 开发态 | `%APPDATA%/shortdeck-desktop/config.json` |

字段说明（环境变量优先级高于文件，便于临时覆盖）：

| 分组 | 字段 | 说明 |
| --- | --- | --- |
| 大模型 | `LLM_API_KEY` / `LLM_API_URL` / `LLM_MODEL` | **必填**。任何 OpenAI 兼容接口；`LLM_API_URL` 可只填域名，自动补全接口路径 |
| 配音（默认） | — | Edge 在线语音免费、无需 Key，开箱可用 |
| 配音（DashScope） | `DASHSCOPE_API_KEY` / `DASHSCOPE_BASE_URL` / `DASHSCOPE_WS_URL` / `TTS_COSYVOICE_MODEL` | 填 Key 后出现 CosyVoice；WebSocket 地址留空会自动推导。合成时自动开启字级时间戳（`word_timestamp_enabled`），音色不支持时自动去掉参数重试，只是没有词时间、不影响配音 |
| 配音（豆包） | `SEED_TTS_API_KEY` / `TTS_SEED_RESOURCE_ID` / `TTS_SEED_MODEL` | 填 Key 后出现豆包引擎。Seed-TTS 2.0 默认开启字级字幕时间戳（`enable_subtitle`），不支持或失败时自动去掉参数重试；2.0 以下模型只出音频、没有词时间 |
| 素材 | `PIXABAY_API_KEY` / `PEXELS_API_KEY` | Pixabay / Pexels 需要 Key，**至少填一个**才能在素材页选它们（或选「全部来源」合并检索）；不填也可把素材源选为免密钥的 **NASA**（公共领域影像，以航天、地球、科学类为主） |
| 素材 | `MATERIAL_MIN_DURATION` | 候选素材最短时长（秒），默认 10 |
| 素材 | `VISION_SELECT` | 用缩略图让模型看画面选片，默认 1；模型不支持图片输入时自动退回标签选片 |
| 素材 | `SHOTS_PER_PARAGRAPH` | 每段镜头数 1-3，默认 2；1 = 整段只用一条素材。多镜头时按时间等分再把切点吸附到最近句首（单镜不短于 0.4 秒），镜头之间短暂叠化（≤0.3 秒，有短于 0.6 秒的镜头则硬切）。选素材按「每个镜头」的时长挑：只要够一镜即可，不再要求一条素材铺满整段；真实镜数不超过句数 |
| 素材 | `QUOTE_FALLBACK` | 1 = 某段搜不到素材时改用设计卡，默认开；0 = 直接报错中断 |
| 素材 | `VISUAL_MODE` | 画面来源：`hybrid`（默认，素材优先，缺素材时用 Remotion 全屏信息卡兜底）/ `remotion`（跳过素材检索与下载，每段生成 2~4 个连续场景的 Remotion 段落分镜并整屏渲染，不需要图库 Key）/ `material`（素材优先 + 设计卡兜底） |
| 画面 | `FPS` / `TTS_SPEED` | 默认 24fps / 1.1 倍速。分辨率不在这里配：在「素材确认」页的分辨率下拉里选（1080×1920 / 720×1280） |
| 画面 | `CAMERA_MOTION` | 运镜强度 0-10，默认 6；推近/拉远/平移按段落轮换，0 = 静止画面 |
| 画面 | `COLOR_GRADE` | 调色强度 0-10，默认 5；统一对比度/饱和/暗角/颗粒，0 = 不调色 |
| 画面 | `TRANSITION_DURATION` | 段落转场秒数，默认 0.5；设为 0 关闭转场。只作用于段落之间（与过场卡）；段内镜头之间是独立的短叠化，不受这一项影响。素材比镜头短需要循环时，接缝处自动叠化（≤0.4 秒，素材短于 0.8 秒或要铺 12 遍以上则回退硬循环） |
| 画面 | `TRANSITION_STYLE` | `mixed`（默认）按段落轮换转场，`fade` 统一淡入淡出 |
| 字幕 | `SUBTITLE_FONT_SIZE` | 字幕字号（px），默认 0 = 按画面宽度自动换算（1080 宽约 64px，720 宽约 43px）；标题按 1.4 倍放大 |
| 字幕 | `SUBTITLE_MOTION` | 字幕动效：`off`（默认，整句静态出现）/ `pop`（按词级时间逐词弹入）/ `focus`（按词级时间逐词从虚焦聚焦到清晰）/ `rise`（整条字幕从遮罩下方升入，约 0.34 秒）/ `karaoke`（按词级时间把每个词从暖白扫成主色）/ `stamp`（关键词念到时从 1.48 倍压回原尺寸显形为主色）；ass 与 remotion 两种字幕渲染都生效，没有词时间时整句入场 |
| 字幕 | `SUBTITLE_MAX_PAGE_SEC` | 单页字幕最长停留秒数，默认 6；超过就在标点处拆成前后两页（两行上限仍生效）；`0` = 不按时间拆。拆页后用词时间锚点对齐到真实念到的时刻 |
| 动效 | `ANIMATION_STYLE` | 全局动效强度档：`calm`（更慢更轻、回弹更小，时长 ×1.25 / 幅度 ×0.65 / 阻尼 ×1.4）/ `standard`（默认，与旧版逐帧一致）/ `lively`（更快更大幅度、回弹更明显，时长 ×0.8 / 幅度 ×1.3 / 阻尼 ×0.72）。只缩放「入场 / 切场自身」的时长与幅度：字幕 pop / focus / rise / stamp、题字模糊聚焦、卡片 spring / 上浮 / 弹出、数据卡柱状与图表入场、段落切场、片头片尾入场；与语音对齐的动效（karaoke 扫描、关键词变色、逐字划线、盖章 / 柱状 / 图表 / 上屏触发时刻）不缩放。ass 与 remotion 两条字幕路径、卡片与段落场景都生效；切换非 standard 档位会让成片、卡片与段落场景缓存自动换新 |
| 画面 | `VIDEO_FADE_IN` / `VIDEO_FADE_OUT` | 成片开头/结尾淡入淡出秒数：`VIDEO_FADE_IN` 默认 0.5，`VIDEO_FADE_OUT` 默认 0（不淡出，避免最后一帧淡成黑屏，需要淡出收尾时再自行设秒数）。有片头卡时开头不做淡入，首帧直接是片头封面；开了结尾淡出会把字幕一起带出，没有片尾卡时末段自动垫一段与淡出等长的尾巴，淡出不压在最后一句上 |
| BGM | `BGM_ENABLED` | 是否混入背景音乐，默认 1；填 0 不混入背景音乐（音效另由 `SFX_ENABLED` 控制） |
| BGM | `BGM_VOLUME` | BGM 音量，默认 0.1（1 = 原音量） |
| BGM | `AUDIO_FADE_IN` / `AUDIO_FADE_OUT` | BGM 淡入/淡出秒数，默认 0.8 / 1.2；设为 0 关闭 |
| BGM | `SHORTDECK_MUSIC_DIR` | 自定义音乐目录，默认 `<数据目录>/music`；成片页只填文件名时按它解析 |
| 音效 | `SFX_ENABLED` / `SFX_VOLUME` | 转场与片头音效，默认开 / 0.2；音效由 ffmpeg 程序合成，可用 `SHORTDECK_SFX_DIR` 放 `whoosh.wav` / `impact.wav` 替换 |
| 片头 | `TITLE_DURATION` | 片头秒数（0 = 不出，默认 2.4）；开启时实际时长至少为 `TRANSITION_DURATION + 1` 秒（避免片头被转场吃掉、只剩淡出），片头与正文之间走黑场转场；用 Remotion 模板渲染，slim 发布包自带运行时，源码 / 标准包需安装 `remotion/` 依赖或设 `SHORTDECK_REMOTION_DIR`，失败自动回退到字幕标题。标题与副标题第 0 帧上屏，底图优先用第一段素材抽帧，首帧可直接作平台封面。见「字幕」行 |
| 片尾 | `OUTRO_DURATION` / `OUTRO_TITLE` / `OUTRO_HANDLE` | 片尾卡片秒数（0 = 不加）、标题文案、账号名（留空不显示） |
| 过场 | `CHAPTER_DURATION` | 过场卡秒数（0 = 不出，默认 2），从第 2 段起最多 6 张 |
| 版式 | `CARD_ACCENT` | 卡片主色，默认 `#ff5a3c`；AI 只能在这个色板（主色 + 5 个预设）里挑 |
| 版式 | `CARD_THEME` | 引文类卡（原文摘录 `UnderlineCard`、金句陈述 `StatementCard`、兜底观点卡 `QuoteCard`）的底色：`dark`（默认，保持深色光晕）/ `paper`（三类都用浅色纸感）/ `mixed`（原文摘录用纸感、陈述与兜底卡保持深色，深浅混排）；未知值按 `dark`。分镜草稿里单个场景显式写的 `theme` 优先于这里。数据卡 / 对比卡 / 时间线卡 / 流程卡 / 人物卡 / 清单卡始终深色，不受影响 |

## 成片页可按任务覆盖

以上是全局默认值。**成片预览** 页还能按任务单独改字幕字号、是否插入 BGM、BGM 音量与自定义音乐：字号框里显示的是按当前分辨率算好的具体 px（不显示 0），支持 mp3/wav/m4a/aac/ogg/flac（绝对路径，或 `SHORTDECK_MUSIC_DIR` 目录下的文件名），文件找不到时自动退回程序合成并在日志里提示。改字号会额外重渲染烧了字幕的分段片段。

音色表内置在 `server/src/voices.ts`（Edge 5 个 / CosyVoice 10 个 / 豆包 10 个），界面上按角色选择，不需要写进配置。

## 环境变量

一般用不到，排查或定制部署时有用：

| 变量 | 作用 |
| --- | --- |
| `SHORTDECK_CONFIG_FILE` | 指定 `config.json` 路径 |
| `SHORTDECK_DATA_DIR` | 数据目录（工作区 / 缓存 / 成片） |
| `SHORTDECK_OUT_DIR` | 成片输出目录 |
| `SHORTDECK_ASSETS_DIR` | prompts 等静态资源目录 |
| `SHORTDECK_USER_PROMPTS_DIR` | 提示词覆盖层目录，默认 `<数据目录>/prompts` |
| `SHORTDECK_BIN_DIR` | 随包 ffmpeg / ffprobe 所在目录 |
| `SHORTDECK_MUSIC_DIR` | 自定义音乐目录，默认 `<数据目录>/music` |
| `SHORTDECK_SFX_DIR` | 自定义音效目录（放 `whoosh.wav` / `impact.wav`），默认用程序合成的音效 |
| `SHORTDECK_REMOTION_DIR` | 指定 `remotion/` 子工程位置，打包态用 |
| `SHORTDECK_RENDER_TMP` | 卡片渲染的临时目录。系统 Temp 被安全软件挡住（`pre-encode.mp4: Permission denied`）时才需要设，默认自动探测 |
| `PORT` / `HOST` | 后端监听地址，默认 `4000` / `127.0.0.1` |
| `SHORTDECK_OPEN_SETTINGS=1` | 启动即打开设置页 |
| `SHORTDECK_OPEN_DEVTOOLS=1` | 开发态自动打开 DevTools |
| `SHORTDECK_LOG_LEVEL` | 后端日志级别，默认 `info` |
| `SHORTDECK_CACHE_MAX_MB` | 素材缓存上限（MB），默认 2048，超出按最久未用淘汰 |
| `SHORTDECK_SCRIPT_MAX_STEPS` | ReAct 写稿循环的主步数上限（每一步是一次模型调用），默认 40，可设 4~100。保存第一版前只在约 1/4 步数内提醒动笔、超过 1/2 后只接受 save_script；审稿通过后只接受 submit_script。若主步数用光时仍未提交但已通过审稿并满足硬性校验，最多再给 3 步收尾，因此总计最多调用 `maxSteps + 3` 次；其它情况在主步数用光后停止。仍未提交会判失败；已抓取的正文保留，可点「继续」重跑写稿 |
| `SHORTDECK_SCRIPT_CONTEXT_KB` | ReAct 写稿对话的上下文预算（KB，按 `JSON.stringify(messages)` 的 UTF-8 字节估算），默认 160，可设 32~4096，非法值回退默认。每一步调用模型前检查：未超预算原样发送；超出时保留开头 system 提示与初始任务说明，从最旧的完整轮次开始整轮丢弃（assistant tool_calls 连同对应 tool 结果一起丢，user 提醒连同其后的 assistant 回复一起丢），最近一轮与当前待处理消息永远保留，并在保留消息前插入一条 system 省略提示说明省略了 N 轮对话。触发时记 `reactContextTrim` 日志，`_script-trace.json` 的 `context` 字段记录累计裁剪轮数 `trimmedTurns`、上下文峰值 `peakBytes` 与最近一次裁剪轮数 `lastTrimmedTurns`。预算只约束历史对话，不截断工具单次返回的原文 |
| `SHORTDECK_SCRIPT_REVIEW_THRESHOLD` | 审稿通过分，0~1，默认 0.82。另有两道事实闸门：审稿的 fidelity 低于 0.6，或 issues 里出现事实/口径/编造类问题，总分达标也不算通过 |

提示词覆盖层机制见 [prompts.md](prompts.md)。
