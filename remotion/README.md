# Remotion 卡片模板

独立的 Remotion 子工程，负责渲染片头、片尾、段落过场卡与兜底设计卡。后端通过子进程调用 `render.mjs`，不把 Remotion 依赖装进 `server/`。

## 安装

```bash
cd remotion
npm install
```

首次渲染会额外下载 Chrome Headless Shell（约 131 MB），之后复用。

## 预览

```bash
npm run studio
```

打开 Studio 后可以实时改标题、配色、时长，确认效果再回到主程序出片。

## 预构建

```bash
npm run bundle   # 产物：build/bundle
```

`render.mjs` 的取舍规则：目录里还有 `src/index.ts`（开发态）就每次现打包，改模板立刻生效；没有源码（打进安装包里的副本）就只用 `build/bundle`，所以改完模板要重新 `npm run bundle`，否则包里还是旧界面。

暂存进包时会顺手删掉 bundle 的 sourcemap（约 23 MB）和末尾的 `sourceMappingURL` 注释——只删 map 不删注释会让渲染直接报 ENOENT。

## 被后端调用

主程序设置页把「片头 / 标题时长」设为大于 0（配置项 `TITLE_DURATION > 0`）后，合成阶段会执行：

```bash
node render.mjs @props.json
```

`props.json` 里包含 `compositionId`、`title`、`subtitle`、`label`、`accent`、`width`、`height`、`fps`、`durationInFrames`、`output`；片尾额外带 `handle`。

| compositionId | 用途 | 触发配置 |
| --- | --- | --- |
| `TitleCard` | 片头标题卡，顶替 ASS 大字标题 | `TITLE_DURATION > 0` |
| `OutroCard` | 片尾关注引导 | `OUTRO_DURATION > 0` |
| `QuoteCard` | 兜底设计卡，没检索到素材时顶替实拍 | `QUOTE_FALLBACK=1` |
| `ChapterCard` | 段落过场卡，大序号 + 本段主题 | `CHAPTER_DURATION > 0` |

版式阶段会按每张卡自己的 `compositionId` 渲染，备用模板为 `TitleHero`、`ChapterSplit`、`OutroMinimal`，清单在 `server/src/card-templates.ts`，新增模板要同时注册到 `src/Root.tsx`。

信息卡里的图示类模板 `FunnelCard`（转化漏斗）/ `PyramidCard`（金字塔）/ `CycleCard`（循环图）/ `MatrixCard`（四象限矩阵）走同一套 `diagram` 数据（`label` + 可选 `text` + `quote`），节点数分别限制 3~5 / 3~4 / 3~4 / 固定 4，后端用 `diagramAt` 把每个节点的 `quote` 定位到台词秒数，组件按 `diagramAt` 或固定节奏逐节点点亮；叠加形态（透明层）与整屏形态共用组件，窄板时由 `OverlayPlate` 的 `fit` 自动等比缩小兜底。

渲染完成后后端会用 ffmpeg 补一条静音轨并统一编码参数，让卡片能和正文片段一起走转场拼接。

任何一步失败都会回退（片头回退到 ASS 大字标题，片尾直接不加），不会中断出片。

## 自定义

改 `src/TitleCard.tsx` 或 `src/OutroCard.tsx` 即可，常用位置：

| 想改什么 | 位置 |
| --- | --- |
| 字号 | `fontSize = width * 0.092` / `0.1` |
| 每行字数 / 断行 | `src/text.ts` 的 `wrapTitle()` |
| 背景色与光晕 | 三个 `AbsoluteFill` 的 `background` |
| 强调色 | 配置项默认 `#ff5a3c`，或直接改 `accent` 默认值 |
| 进场节奏 | `spring()` 的 `delay` 与 `config` |
| 片头收束 | `scale` 的 `interpolate` 区间 |
| 片尾账号胶囊 | `OutroCard` 里 `handle` 那段 `border` 样式 |
| 段落切场（zoom / slide / rise 的时长与行程） | `ParagraphScene.tsx` 的 `SCENE_ENTER_SEC` / `SCENE_EXIT_SEC` / `SLIDE_DISTANCE_RATIO` 等常量；每场用哪种由后端 `scenes.ts` 的 `sceneEnterFor` 指派 |
| 题字动效（逐词错峰、模糊半径、上浮距离、强调线落笔） | `typography-kit.ts` 的 `titleSchedule()` / `blurFocusStyle()` / `sketchProgress()`；`StatementCard.tsx`、`QuoteCard.tsx` 里传给 `TitleLines` 的 `options` 与 `marker` |
| 片头钩子第二拍（副标题里的数字 / 对立短语由白转主色并划出下划线） | `hook-kit.ts` 的 `findHookPhrase()` / `splitHook()` / `hookBeat()` / `hookScale()` / `hookPunch()`；`TitleCard.tsx`、`TitleHero.tsx` 把 `hook` 传给 `hook-subtitle.tsx`。第 0 帧进度恒为 0，与静态副标题一致，不改封面首帧 |
| 数据卡柱状区的逐根生长（起拍、错峰、填充时长、峰值辉光）与柱数上限 | `stat-motion-kit.ts` 的 `statBarSchedule()` / `fitStatBarSchedules()` / `statBarState()` / `formatBarCount()`；`StatCard.tsx` 的 `barsBlock`。样本时长短于默认节奏时自动压缩，始终在大数字落定后才开始填。柱子上限 `MAX_BARS = 6` 必须与 `server/src/pipeline/cards.ts` 的 `STAT_MAX_BARS` 一致；超过 4 根自动切紧凑行距（`DENSE_BAR_COUNT`） |
| 数据卡大数字滚动落点对齐台词（`valueAtSec`：后端按词级时间戳定位 `stat.value` 在 `statQuote` 里念完的时刻，组件让 count-up 提前 1 帧落定，滚动最长 24 帧）与等宽数字（`tabular-nums`） | `stat-motion-kit.ts` 的 `statValueWindow()` / `STAT_VALUE_EARLY_FRAMES` / `STAT_VALUE_COUNT_FRAMES`（纯函数，服务端 `stat-motion.test.ts` 覆盖）；`StatCard.tsx` 的 `valueWindow` / `contentStart`（柱子与图表等数字真正落定后再起）；后端定位在 `cards.ts` 的 `statValueEndSec()`（`info-cards.test.ts` 覆盖），经 `remotion.ts` 的 `valueAtSec` 转发给组件。缺省 / 定位不到（如「1030.3万辆」对不上中文读法）时回落旧版 `start+4 ~ start+28` 固定节奏；整卡兜底 `ensureCardVideo` 不传该字段 |
| 时间线卡未点亮项可读性（未点亮的时间和正文由 0.3 / 0.28 提到 0.6 / 0.55，行不透明度 0.35 起改为 0.72 起；当前项仍用主色 + 圆点强调） | `TimelineCard.tsx` 的 `active ? … : …` 三处颜色 / 不透明度 |
| 对比卡长机构名（`MAX_COMPARE_NAME` 12 字；栏宽不够时先缩字号到 0.5 倍，字距 0.04em 折进 `nameUnits`，缩到底仍放不下才省略号） | `CompareCard.tsx` 的 `nameUnits` / `nameSize` 与栏名 div 的 `overflow: hidden` / `textOverflow: ellipsis`；后端上限在 `cards.ts` 的 `MAX_COMPARE_NAME`，`card_info.json` / `scene_storyboard.json` 的 name 说明同步为不超过 12 字，`info-cards.test.ts` 覆盖 11 字全名不截断 |
| 原文划线卡（摘录字号 / 断行 / 划线起笔与逐字变色） | `underline-kit.ts` 的 `underlineFront()` / `underlineInkMix()`（纯函数，服务端 `underline.test.ts` 覆盖）；`UnderlineCard.tsx` 的 `passageFontRatio()` 选字号、手绘墨线是每行的 SVG `path`（`pathLength = 1`，`strokeDashoffset = 1 − 进度`）。逐字时刻由后端 `underlineTimes()` 算，改节奏先看这里 |
| 浅色纸感主题（引文类卡的第二套底色：暖米白纸张 + 静态纸纹 / 信纸横线 / 页边线；主色在纸上自动加深到 ≥ 4.5:1） | `theme-kit.ts` 的 `paperPalette()` / `accentOnPaper()` / `contrastRatio()` / `parseCardTheme*()`（纯函数，服务端 `theme-kit.test.ts` 覆盖）；`paper-backdrop.tsx` 的 `PaperBackdrop`（`StageBackdrop` 在 `theme === "paper"` 时直接换它，`dark` 路径不动）；`UnderlineCard.tsx` / `StatementCard.tsx` / `QuoteCard.tsx` 里所有文字 / 强调色 / 阴影都改读 `paperPalette(accent)` 的 token，别再写死深色值 |
| 手绘圈注 / 删除线（`StatementCard` 的 `annotation`：`underline` 缺省 = 旧版手绘强调线逐像素不变；`circle` = 一圈略过冲的手绘椭圆圈住强调词；`strike` = 一笔斜划掉强调词，配对比笔色：深底近白、纸上墨色） | `annotation-kit.ts` 纯函数（`parseAnnotation()` / `annotationStartFrame()` / `annotationDrawFrames()` / `annotationProgress()` / `annotationStrokeWidth()` / `annotationPadding()` / `handCirclePath()` / `handStrikePath()`，固定种子无随机，服务端 `annotation.test.ts` 覆盖）；`annotation.tsx` 的 `HandAnnotation` 负责绝对定位 SVG + `pathLength=1` 的 dashoffset 绘画；`typography.tsx` 的 `LineAnnotation` 用 DOM `Range` 量强调词真实像素外框再交给它；`StatementCard.tsx` 传 `annotation` 并给 `strike` 选 `annotationColor`（深色 `rgba(248,250,255,0.94)`，纸上 `palette.ink`） |
| 数据卡图表：折线图（网格 → 主色粗线沿路径描出 → 数据点带小回弹逐点弹出 → 末点主色徽标）与饼图（扇形从 12 点顺时针扫满 360° → 右侧图例逐条滑入，同一主色的深浅梯度；`%` 且合计约 100 时不重复写原始值） | `chart-kit.ts` 的 `parseChartKind()` / `lineChartRange()` / `lineChartPoints()` / `lineChartPath()` / `lineChartGrid()` / `formatAxisValue()` / `pieSlices()` / `pieSlicePath()` / `piePercentText()` / `fitChartSchedule()` / `chartReveal()` / `pieRevealAngle()` / `chartPointFrame()` / `chartPointPop()` / `chartLegendFrame()`（纯函数，服务端 `chart.test.ts` 覆盖）；`stat-charts.tsx` 的 `StatChart`（`LineChartBlock` / `PieChartBlock`）；`StatCard.tsx` 里 `stat.chart` 优先、无 `chart` 时 `barsBlock` 原样不动。数据点不超过 6 个（`CHART_MAX_POINTS` 与 `STAT_MAX_BARS` 同值）；选了图表时 `StatCardSplit` 的横排改走上下排列（右栏太窄塞不下图表），柱子照旧横排；短场景由 `fitChartSchedule()` 压缩，`landFrame` 一定晚于末点回弹收住 |
| 槽轮文字 `WheelCard`（Spinning Text Wheel：候选词排成竖着的 3D 圆环，过阻尼长弹簧从答案前 1 圈呼呼减速，进度 0.88→1 时选中项由 0.28 暗色升到主色全亮，其余恒 0.28，落定后静止） | `wheel-kit.ts` 的 `WHEEL_SPRING`（mass 10 / damping 200 / stiffness 200，照搬官方）/ `WHEEL_DURATION_RATIO`（0.75）/ `parseWheelItems()` / `wheelStepAngle()` / `wheelSpringProgress()`（过阻尼解析解）/ `wheelRotation()` / `wheelItemPose()`（官方 3D 公式：`wheelIndex = i/count + rotation`、`translateZ(cos·R)`、`translateY(sin·R)`、`rotateX`）/ `wheelItemOpacity()` / `wheelHighlight()` / `wheelLandFrame()` / `wheelFontSize()`（纯函数，服务端 `wheel.test.ts` 覆盖）；`WheelCard.tsx` 的 `WheelCard`（容器 `perspective: 10000` + 上下 `mask-image` 30%/70% 渐隐，每项外层 `perspective: 1000`、内层反向 `rotateX`）。候选 3~7 项，第一项是答案（必须在本场景台词里），`title` 是槽轮上方引导句，`note` 是落定后揭晓句 |
| 字幕默认观感（暖白 `#f4f1ea`、三层柔影、每页最多一个强调词） | `subtitle-motion.ts` 的 `SUBTITLE_TEXT_COLOUR` / `SUBTITLE_SHADOW_LAYERS` / `subtitleShadowCss()`（与服务端 `subtitle.ts` 同值，由单测锁一致性）；ASS 侧由 `buildAss()` 的 `SubtitleShadow` / `TitleShadow` 低层级事件与 `buildAssShadowText()` 还原同一组柔影；强调词数量由 `server/src/services/subtitle.ts` 的 `fitCueHighlights()` 限制（取最先念到的那个） |
| 字幕动效（off / pop / focus / rise / karaoke / stamp） | `SubtitleLayer.tsx` 用 `subtitle-motion.ts` 的 `groupSubtitleLines()` / `subtitleWordStyle()` / `highlightedSubtitleColour()` / `subtitleRiseProgress()` / `karaokeTimeline()` + `karaokeFill()` / `subtitleStampStyle()`；ASS 路径对应 `server/src/services/subtitle.ts` 的 `applyAssPop()` / `applyAssFocus()` / `applyAssRise()` / `applyAssKaraoke()` / `applyAssStamp()`，两端共享 `SUBTITLE_POP_MS` / `SUBTITLE_FOCUS_MS` / `SUBTITLE_RISE_MS` / `SUBTITLE_STAMP_MS` 等常量语义。rise 的位移与遮罩按行数在两端各自估算，落点同为 Alignment 2 的底边居中锚点 |

段落分镜的切场只动整层 `opacity` / `translate` / `scale`；标题的逐词入场另有独立窗口：全部词最迟在场景时长 42% 内落定，词多时自动压缩错峰，不会切走时还糊着。

## 注意

- 所有 `@remotion/*` 包必须**版本完全一致**，升级时四个包一起改。
- 桌面版普通包不带本目录。要么用 `pnpm dist:win:remotion` 打带卡片的包（约 400 MB，自带 Chrome Headless Shell），要么用 `pnpm dist:win:remotion-slim`（约 300 MB，借用系统 Edge / Chrome），也可以把整个 `remotion/` 放到应用根目录、或设置 `SHORTDECK_REMOTION_DIR` 指向它。
- 想指定浏览器：`REMOTION_BROWSER="C:\路径\chrome.exe"`（没设且目录里没有 Chrome Shell 时，会自动在系统里找 Edge / Chrome）。
- 动画必须由 `useCurrentFrame()` 驱动，不能用 CSS transition、`Date.now()` 或无种子随机数，否则并发渲染会出现帧错乱。
- 字幕默认色 / 柔影 / 强调词上限 / 断行动效等规则改了就升 `server/src/pipeline/compose.ts` 的 `subtitleLayout`（当前 12）；暗角 / 颗粒移到信息层合层之后另由带层片段签名的 `texafter:1` 与成片指纹的 `gradeTexture: 1` 定向失效。
- 改了切场或题字渲染行为，记得让后端缓存失效：分镜切场 / `StatementCard` 改 `server/src/pipeline/scenes.ts` 的 `SCENE_RENDER_VERSION`，`QuoteCard` 改 `cards.ts` 的 `CARD_RENDER_VERSION` 与 `compose.ts` 里兜底观点卡的 `quote-v3.mp4` / `quote-v4-paper.mp4` 文件名，否则旧任务会复用旧视频。
- 同一套缓存规则也管这一批新动效：片头钩子第二拍、数据卡柱子动效与紧凑叠层信息卡（`compact`，第 2 张起 `-c` 图层、`Lv15`）改的是卡片渲染，跟着 `CARD_RENDER_VERSION`（v22 钩子、v23 柱子动效、v24 柱子上限 6 根）走；透明信息层的图层指纹 `Lv15` 与成片指纹 `infoLayer: 10` 同步失效（v27 数据卡图表 `stat.chart`：折线图 / 饼图；无 `chart` 的旧数据卡走未改动的 `barsBlock`，前后逐像素一致；v28 数据卡大数字 `tabular-nums` + `valueAtSec` 对齐、时间线卡未点亮项提亮、对比卡长机构名自适应）；段落分镜里的数据卡与切场由 `SCENE_RENDER_VERSION`（v10 柱子上限、v11 原文划线卡 `UnderlineCard`、v12 浅色纸感主题 `theme=paper`、v13 陈述卡手绘标注 `annotation`、v14 槽轮文字 `WheelCard` 与数据卡图表、v15 数据卡 `valueAtSec` 对齐与时间线 / 对比卡可读性）控制；纸感主题的卡片指纹与兜底观点卡文件名随 `CARD_RENDER_VERSION`（v25 纸感主题、v26 陈述卡手绘圈注 / 删除线；只有非缺省标注 `circle` / `strike` 进指纹，`underline` 与缺省一致；v27 数据卡图表 `stat.chart`，`chart` 在 `spec.stat` 里整体进指纹）与 `render.cardTheme` 进成片指纹，改 `underline-kit.ts` 的节奏常量、`annotation-kit.ts` 的时长 / 几何、`chart-kit.ts` 的节奏 / 布局、`wheel-kit.ts` 的弹簧参数或 `scenes.ts` 的 `underlineTimes()` 也要升它。字幕动效预设（`focus` / `rise` / `karaoke` / `stamp`）与 Remotion 字幕层的逐词行为由成片指纹的 `subtitleMotion` / `subtitleLayout: 12` 控制，改 `subtitle-motion.ts` 的时长常量或 `subtitle.ts` 的 `applyAss*` 标签时也要一起升 `subtitleLayout`，否则旧成片会跳过重合成。
