简体中文 | [English](README_EN.md)

<h1 align="center">ShortDeck</h1>

<p align="center"><b>把一篇文章，变成能直接发的竖屏口播视频。</b></p>

<p align="center">剧本和素材 / 版式两处由你确认，其余全自动。<br />
1080×1920 · 播客 / 相声 / 脱口秀 · 片头 / 章节 / 信息卡 / 片尾 · Edge 配音免费 · 本地桌面应用</p>

> 给把文章、长文转成口播短视频的创作者和运营。

<p align="center">
  <a href="https://github.com/chenwr727/ShortDeck/releases"><img alt="Download for Windows" src="https://img.shields.io/badge/Download-Windows-2f6fed?style=for-the-badge&logo=windows&logoColor=white"></a>
  <a href="#效果示例"><img alt="Watch 3 samples" src="https://img.shields.io/badge/Watch-3%20samples-111?style=for-the-badge"></a>
</p>

<p align="center"><sub>需要：一个 OpenAI 兼容大模型 Key + 一个素材站 Key（Pixabay 或 Pexels），或改用免密钥的 NASA 素材源；配音默认 Edge，不用 Key。想要样片里的卡片，下载 slim 包。</sub></p>

<p align="center">Windows 10/11 免安装 · 自带 ffmpeg · 无需独显 · macOS / Linux 从源码运行</p>

## 效果示例

同一篇文章，三种脚本风格，三条完全不同的片子；都带片头、章节、信息卡和片尾。以下为引擎实际输出的 60 秒预览。

[📄 示例原文：我等了十二年，贾跃亭终于放弃造车了](https://www.bohaishibei.com/post/115203/)

<table>
  <tr>
    <td align="center"><video controls src="https://github.com/user-attachments/assets/c880701e-5465-49e1-aeaf-081085825e3d"></video><br /><b>播客 · 车没造出来</b></td>
    <td align="center"><video controls src="https://github.com/user-attachments/assets/0fc32614-8c59-4657-be6c-2a1ba6404ddc"></video><br /><b>相声 · 等12年他不造车了</b></td>
    <td align="center"><video controls src="https://github.com/user-attachments/assets/2ed4ba33-7828-4041-86fd-8397d7aca331"></video><br /><b>脱口秀 · 两个亿的销售课</b></td>
  </tr>
</table>

完整成片约 2 分钟；预览只截取前 60 秒。

## 两处确认，其余全自动

「一键成片」最大的坑不是生成，而是生成完才发现腔调不对、素材不搭，只能整条重来。ShortDeck 把人工确认放在最贵的两个节点：

| 确认点 | 你能改什么 |
| --- | --- |
| **剧本** | 标题、每句台词；确认后才开始配音 |
| **素材 + 版式** | 逐段预览、换素材；片头 / 章节 / 信息卡 / 片尾卡的文案与时长；确认后才合成 |

其余阶段自动跑：抓正文 → 写稿 → 分句 → 配音 → 检索素材 → 字幕 / 转场 / BGM → 合成 MP4。<br />
中断后从断点继续；只改字幕、BGM 或音量时只重跑合成，不重新配音和找素材（见[任务产物](docs/artifacts.md)）。

它不是数字人 / 真人出镜工具，也不是多轨剪辑软件；只负责「文章 → 口播短视频」这一段。

## 快速开始

### 1. 下载

| 包 | 大小 | 卡片 | 说明 |
| --- | --- | --- | --- |
| `ShortDeck-x.y.z-win-portable-slim.zip` | 约 206 MB | **有** | 样片同款片头 / 章节 / 信息卡 / 片尾；用系统 Edge / Chrome 渲染 |
| `ShortDeck-x.y.z-win-portable.zip` | 约 189 MB | 无 | 轻量包；只要基础出片选它 |

> 想要样片里的卡片，下载 **slim** 包；标准包不含 Remotion 运行时，卡片默认关闭。<br />
> macOS / Linux 目前从源码运行，见[从源码运行](docs/development.md)。

### 2. 填 Key

首次启动会打开设置页，之后用 `Ctrl+,` 打开。真正必填的只有两样：

| 需要 | 是否必填 | 说明 |
| --- | --- | --- |
| 大模型 | **必填** | 任何 OpenAI 兼容接口：Key + 域名 + 模型名 |
| 素材站 | Pixabay / Pexels **至少一个**，或改用 NASA | Pixabay、Pexels 注册即得免费 Key；也可在素材页选免密钥的 NASA（公共领域影像，航天 / 地球 / 科学类为主） |
| 配音 | 不用填 | 默认 Edge 在线语音，免费；想换音色再填 CosyVoice / 豆包 |

保存后立即生效，不必重开应用。

### 3. 跑一条

1. 粘贴网页链接或正文，选「播客 / 相声 / 脱口秀」。
2. 在剧本页改标题和台词，确认后开始配音。
3. 在素材页预览 / 换素材、配好卡片，确认后生成；成片页可以继续调字幕和 BGM。

桌面端点「在文件夹中显示」直接定位成片文件（浏览器里是下载）。

**运行要求**：Windows 10/11 免安装；macOS / Linux 从源码运行；无需独显；slim 包的卡片渲染需要系统 Edge / Chrome；需要网络访问你配置的 LLM、素材站和 TTS 服务。

## 你会得到什么

| 能力 | 说明 |
| --- | --- |
| 竖屏成片 | 1080×1920 默认，720×1280 可选，24fps MP4 |
| 脚本风格 | 播客 / 相声 / 脱口秀；角色名、音色、提示词可改 |
| 配音 | Edge 免费；CosyVoice / 豆包可选 |
| 素材 | Pixabay / Pexels / NASA（免密钥）；逐段匹配、换素材，标出来源与许可 |
| 卡片 | 片头 / 章节 / 信息卡 / 片尾；slim 包内置运行时 |
| 字幕与声音 | 烧录字幕、BGM、音效；字号与音量可调 |
| 返工 | 断点续跑；改字幕 / BGM / 音量只重跑合成 |
| 本地数据 | 任务产物、配置和 Key 都在本机；没有账号体系和云端队列 |

## 工作流

```mermaid
flowchart LR
    A([文章链接 / 正文]) --> B[抓正文 + 写稿]
    B --> C{{剧本确认}}
    C --> D[配音 + 素材 + 版式卡]
    D --> E{{素材 / 版式确认}}
    E --> F[字幕 / 转场 / BGM]
    F --> G([成片 MP4])
```

| 阶段 | 自动做什么 | 你确认什么 |
| --- | --- | --- |
| 输入 | 抓正文、生成结构化剧本 | 选脚本风格、角色名 |
| 剧本 | 按风格写稿、拆句 | 改标题和台词 |
| 制作 | 配音、检索素材、生成卡片 | 选音色、换素材、改卡片 |
| 成片 | 字幕、转场、BGM、合成 | 调字幕 / BGM，生成 |

## 配置

默认 1080×1920 / 24fps / 1.1 倍语速 / BGM 开，开箱即用。常改项在 **文件 → 设置…**（`Ctrl+,`）：

| 想改什么 | 去哪里 |
| --- | --- |
| 分辨率 / 帧率 / 语速 | 设置 → 视频 / 配音 |
| 运镜 / 调色 / 转场 / BGM | 设置 → 视频 / 音频 |
| 片头 / 章节 / 信息卡 / 片尾卡 | 素材确认页 / 设置 → 卡片 |
| 提示词 | [提示词编辑器](docs/prompts.md) |

完整字段与配置文件位置见[配置](docs/configuration.md)，卡片细节见[Remotion 卡片](docs/remotion.md)。

## 常见问题

- **下载后没有片头 / 卡片？** 用 `-slim.zip`；标准包不含 Remotion 运行时。slim 包需要系统 Edge / Chrome，Windows 10+ 自带 Edge。
- **需要 GPU / Node / Python 吗？** 不需要；Windows 包自带 ffmpeg，普通机器可跑。
- **要花多少钱？** 应用 MIT 免费；Edge 配音免费；LLM 和素材站按各自额度计费，没有订阅。
- **数据会上传吗？** 任务、配置和 Key 在本机；正文、检索词和台词会发给你配置的 LLM、素材站和 TTS 服务。敏感内容先看[常见问题](docs/faq.md)。
- **macOS / Linux 能用吗？** 从源码运行，见[从源码运行](docs/development.md)。
- **能做真人出镜 / 复杂剪辑吗？** 不做；它只做文章转口播成片。
- **首次运行 Windows 弹 SmartScreen？** 未签名，选择「更多信息 → 仍要运行」。

## 常用命令

源码需要 Node.js 20+ 与 pnpm；从源码运行、提交前自检与 Electron 镜像见[从源码运行](docs/development.md)。

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 启动桌面应用（先构建 web 与主进程） |
| `pnpm dev:server` / `pnpm dev:web` | 只启动后端 / 只启动前端 |
| `pnpm typecheck` / `pnpm lint` / `pnpm format` | 类型检查 / ESLint / Prettier |
| `pnpm test` | 运行后端纯函数单元测试 |
| `pnpm dist:win` / `:mac` / `:linux` | 打包免安装 zip / dmg / AppImage |
| `pnpm dist:win:remotion` | 打包时带 Remotion 卡片运行时 |

## 更多文档

| 文档 | 内容 |
| --- | --- |
| [从源码运行](docs/development.md) | 依赖、`pnpm dev`、Electron 镜像、提交前自检 |
| [配置](docs/configuration.md) | 全部字段、成片页覆盖项、环境变量 |
| [提示词编辑器](docs/prompts.md) | 改内置提示词、覆盖层机制 |
| [Remotion 卡片](docs/remotion.md) | 片头 / 片尾 / 过场 / 版式确认与自定义 |
| [任务产物](docs/artifacts.md) | 工作区文件清单与断点续跑 |
| [打包](docs/packaging.md) | 体积、卡片运行时、构建流程 |
| [常见问题](docs/faq.md) | 排错、已知限制 |

以上每篇都有英文版（`docs/*_EN.md`）。

## 致谢与许可

`msedge-tts`（在线语音）、`ffmpeg-static` / `ffprobe-static`、Pixabay 与 Pexels 的免费素材 API，以及 NASA Image and Video Library。

本项目采用 [MIT 协议](LICENSE)，可商用与二次分发。内置的 ffmpeg、Edge TTS 及 Pixabay / Pexels / NASA 素材等第三方组件按其各自协议执行（NASA 素材一般属公共领域，仍以单条素材页面说明为准）。
