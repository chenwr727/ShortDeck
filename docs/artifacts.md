简体中文 | [English](artifacts_EN.md)

# 任务产物与断点续跑

每个任务在 `<数据目录>/workspaces/<时间戳>/` 下留一份完整中间产物（源码运行为 `server/data/workspaces/`，免安装版为 `UserData/data/workspaces/`）：

```
20261115-214501/
  _html.txt          # 抓取到的原文
  _script-trace.json # ReAct 写稿轨迹：每一步的工具调用与返回（只用于排查，可删）
  _transcript.json   # 结构化剧本（ReAct 提交通过的版本，确认后用于配音）
  _terms.json        # 每段素材检索词
  *.mp3              # 分句配音，命名为 段_句_分片
  _durations.json    # 配音时长
  _videos.json       # 素材清单
  clips/ subs/       # 分段视频与 ASS 字幕
  cards/             # 卡片视频与静帧，文件名带参数指纹
  _task.json         # 任务状态快照（含版式清单），用于断点恢复
  _bgm.wav           # 混入的背景音乐
  _output.mp4        # 成片
  _quality-report.json # 成片验收报告（容器/分辨率/帧率/音轨/时长/黑场/音量/静音，以及缺卡/兜底计数）
  _compose-meta.json   # 本次合成的计划元数据，用于缓存复用成片时重放验收
  _contract-report.json # 渲染前契约自检报告（台词/配音/素材/卡片区间/分镜覆盖/文字溢出）
```

中断后重跑会复用已有产物，只补缺失部分；在成片页点「重新生成」会清掉 `_output.mp4` 与 `clips/` 重跑合成，配音与素材保持不变。

**成片验收**在每次合成写完 `_output.mp4` 后自动运行：用 ffprobe 查容器、分辨率、帧率与音视频流，用 ffmpeg 一次扫描查黑场、长静音、平均/峰值音量，并对照时间轴计划时长计算漂移；合成阶段缺版式卡、整段改用设计卡/分镜兜底也会记入报告。结果分 `pass` / `warn` / `fail` 三级，写进 `_quality-report.json` 并在成片页展示；`fail` 只如实记录，不自动删除成片。缓存命中旧成片时若报告缺失或与文件戳对不上会补跑一次验收，旧任务重新生成成片后也会有报告。

**渲染前契约自检**在真正开始合成前运行：核对每段台词句数与配音条数是否一致、素材是否覆盖每个段落、信息卡句区间是否合法且不重叠、分镜场景是否连续无缝覆盖整段台词、卡片要点 quote 能否在对应台词里溯源、卡片文字是否超出模板宽度上限、版式清单是否有越界章节卡或重复片头片尾。分 `error`（阻断）与 `warning`（提醒）两级：有阻断项会停止合成并说明原因，提醒只记日志不拦截，结果写进 `_contract-report.json`。

数据目录位置与 `SHORTDECK_DATA_DIR` 等变量见 [configuration.md](configuration.md#环境变量)；**文件 → 打开数据目录** 可直接定位。
