import type { Bilingual } from "./i18n.js";

export type PromptSource = "podcast" | "crosstalk" | "talkshow";
export type TtsEngine = "cosyvoice" | "edge" | "seedtts";
/** 能真正检索到素材的单个来源 */
export type MaterialProvider = "pixabay" | "pexels" | "nasa";
/** 任务可选的素材来源：单个来源，或合并多源的组合 */
export type MaterialSource = MaterialProvider | "both" | "all";

export interface GenerateOptions {
  promptSource: PromptSource;
  /** 主讲 / 追问 */
  speakers: { main: string; guest: string };
  ttsEngine: TtsEngine;
  /** 默认音色，voiceMap 优先 */
  voice: string;
  /** 角色 → 音色 */
  voiceMap?: Record<string, string>;
  materialSource: MaterialSource;
  /**
   * 素材匹配完成后是否顺带配置信息卡，缺省 true。
   * 关掉就只出实拍素材；打开则逐段判断哪几段适合做信息卡并生成。
   * 生成 / 重新生成素材都按这个配置走。
   */
  autoInfoCards?: boolean;
  width: number;
  height: number;
  fps: number;
  ttsSpeed: number;
  /** px，0 = 按画宽自动 */
  subtitleFontSize?: number;
  bgmEnabled?: boolean;
  bgmVolume?: number;
  /** 绝对路径或 musicDir 下的文件名 */
  bgmFile?: string;
}

export interface RenderPatch {
  subtitleFontSize?: number;
  bgmEnabled?: boolean;
  bgmVolume?: number;
  bgmFile?: string;
}

/** 已分句的台词 */
export interface Dialogue {
  speaker: string;
  /** 展示与字幕文本 */
  contents: string[];
  /** 送 TTS 的文本，可带情绪标签，与 contents 一一对应 */
  contentsTts: string[];
}

export interface Paragraph {
  description: string;
  dialogues: Dialogue[];
}

export interface Transcript {
  title: string;
  paragraphs: Paragraph[];
}

/** LLM 原始输出，未分句 */
export interface RawDialogue {
  speaker: string;
  content: string;
}

export interface RawParagraph {
  description: string;
  dialogues: RawDialogue[];
}

export interface RawTranscript {
  title: string;
  paragraphs: RawParagraph[];
}

export type StageStatus = "pending" | "running" | "done" | "failed" | "skipped";

export interface StageState {
  id: string;
  label: string;
  status: StageStatus;
  /** 摘要：纯数字走 counts 由前端拼，固定说法按写那一刻的语言定稿 */
  message?: string;
  /**
   * 结构化的完成摘要，前端按界面语言组装文案。
   *
   * message 是落盘的中文快照，语言切换后不会变；有 counts 时前端优先用它，
   * 老任务没有这个字段则回退到 message。
   */
  counts?: {
    sections?: number;
    seconds?: number;
    sentences?: number;
    chars?: number;
    cards?: number;
    /** 合成时因缺素材没生成的版式卡数量 */
    missingCards?: number;
  };
  startedAt?: number;
  endedAt?: number;
}

export type TaskStatus =
  | "idle"
  | "running"
  | "awaiting_script"
  | "script_confirmed"
  | "tts_ready"
  | "material_ready"
  | "awaiting_material"
  | "awaiting_cards"
  | "cards_ready"
  | "completed"
  | "failed"
  | "cancelled";

/** TTS 词级时间戳（Edge / CosyVoice / 豆包）：秒数相对这一条台词的音频起点（已含开头静音偏移） */
export interface AudioWordTiming {
  text: string;
  start: number;
  end: number;
}

export interface AudioFileInfo {
  file: string;
  duration: number;
  text: string;
  /** 可选词级时间戳：引擎返回了词/字级时间才会写（Edge / CosyVoice / 豆包均支持，个别音色或模型不支持时不写） */
  words?: AudioWordTiming[];
}

export interface AudioDialogue {
  speaker: string;
  voice: string;
  duration: number;
  files: AudioFileInfo[];
}

export interface AudioParagraph {
  index: number;
  duration: number;
  dialogues: AudioDialogue[];
}

export interface AudioManifest {
  engine: string;
  model: string;
  paragraphs: AudioParagraph[];
  totalDuration: number;
  /** 台词指纹，改动后旧清单不可复用 */
  fingerprint?: string;
  /** 合成途中推送的部分清单；只有跑完落盘的才算正式产物 */
  partial?: boolean;
}

export interface MaterialInfo {
  id: number;
  url: string;
  duration: number;
  width: number;
  height: number;
  tags: string;
  views: number;
  isAiGenerated: boolean;
  imageUrl: string;
  /** 本地缓存路径 */
  videoPath: string;
  /** 实际来自哪个来源；旧清单没有这个字段，界面回退显示 manifest.source */
  source?: MaterialProvider;
  /** 来源站的许可名称，例如 NASA Media Usage Guidelines */
  license?: string;
  /** 原片页面，方便核对出处与许可 */
  sourceUrl?: string;
  /**
   * 标签与检索词的贴合度：0 跑题，1 只命中通用词，2 命中实义词。
   * 旧版 _videos.json 没有这个字段，读取时按 2 处理。
   */
  relevance?: Relevance;
  /**
   * 命中的内容词数，同一档位内用它排序。
   *
   * 整段都找不到贴切素材时只能从 1 分里挑，蒙中 2 个词的画面
   * 比蒙中 1 个的接近稿子。缺省按 0 处理。
   */
  hits?: number;
}

/** 素材与检索词的贴合度，越大越贴合 */
export type Relevance = 0 | 1 | 2;

export interface MaterialItem extends MaterialInfo {
  paragraph: number;
  searchTerms: string[];
  /** 同段落内的补充画面，合成时按句子边界切镜；缺省表示整段只用主素材 */
  shots?: MaterialInfo[];
  /** 没检索到可用素材，合成时改用设计卡，不再中断流程 */
  fallback?: boolean;
  /**
   * 这一段配的信息卡，0–3 张，按台词顺序排好。
   * 卡片和实拍一样是「素材」，由用户在素材页逐段指定，不是版式阶段的附属产物。
   * 有素材时每张渲成一条透明层叠在同一段实拍上（各自有上屏 / 退场窗口，中间可以只留实拍）；
   * 没素材时才用第一张整段替代 videoPath。
   * 旧数据里的单张字段 `infoCard` 在读取时归一成单元素数组，落盘只写这个字段。
   */
  infoCards?: CardSpec[];
  /**
   * 全 Remotion 模式下的段落分镜：2~4 个连续场景，每个场景覆盖几句台词，
   * 由 ParagraphScene 组合成整段全屏视频；缺省退回单张信息卡或 QuoteCard。
   */
  scenePlan?: ParagraphScenePlan;
}

/** 分镜里的一个场景：覆盖段落内连续的第 fromSentence..toSentence 句（0 起） */
export interface ScenePlanScene {
  fromSentence: number;
  toSentence: number;
  /** 校验后的场景卡片参数（文案与结构，时间在合成阶段按台词重算） */
  spec: CardSpec;
}

export interface ParagraphScenePlan {
  scenes: ScenePlanScene[];
}

export interface MaterialManifest {
  source: MaterialSource;
  /** 来源 + 画幅 + 时长门槛，变了清单不可复用 */
  signature?: string;
  items: MaterialItem[];
}

export type CardKind = "intro" | "chapter" | "outro" | "quote" | "info";

/** 模板白名单：AI 只能在这些 composition 里选，避免生成不可控版式 */
export type CardComposition =
  | "TitleCard"
  | "TitleHero"
  | "ChapterCard"
  | "ChapterSplit"
  | "OutroCard"
  | "OutroMinimal"
  | "QuoteCard"
  | "PersonCard"
  | "PersonCardHero"
  | "PersonCardCompact"
  | "CompareCard"
  | "CompareCardStacked"
  | "TimelineCard"
  | "ListCard"
  | "StatCard"
  | "StatCardSplit"
  /** 信息层 SmartArt 类图示卡：漏斗 / 金字塔 / 循环 / 四象限矩阵 */
  | "FunnelCard"
  | "PyramidCard"
  | "CycleCard"
  | "MatrixCard"
  /** 全 Remotion 分镜场景专用模板（不参与单张信息卡白名单） */
  | "StatementCard"
  | "FlowCard"
  | "UnderlineCard"
  | "WheelCard";

/** 对比卡的一栏 */
export interface CompareSide {
  name: string;
  stance: string;
  note?: string;
  /**
   * 台词里能定位到这一栏的原句片段。
   * 合成时按它算出「念到这句时这一栏才出现」的时间点，见 resolveQuote。
   */
  quote?: string;
}

/**
 * 信息层上「跟着旁白逐条出现」的一条要点。
 *
 * quote 是台词里的原句片段（不是句号），用来定位它对应哪一句旁白 ——
 * 模型不可信，片段对不上就丢这一条，卡片退回静态版式，不猜时间。
 */
export interface CardBeat {
  text: string;
  quote: string;
}

/** 时间线卡的一个节点 */
export interface TimelineItem {
  time: string;
  text: string;
  /** 台词里能定位到这个节点的原句片段；合成时算节点点亮时刻 */
  quote?: string;
}

/** 数据卡的一根柱子 */
export interface StatBar {
  label: string;
  value: number;
  hint?: string;
}

/**
 * 图示卡（漏斗 / 金字塔 / 循环 / 矩阵）的一个节点。
 * 视觉位置由 compositionId 决定（漏斗从上到下逐级收窄、金字塔从顶到底逐级变宽、
 * 循环按顺时针绕一圈、矩阵按 2×2 的象限 / 四格铺开），节点顺序就是模型给的顺序。
 * quote 是台词里的原句片段，合成时用来定位「讲到这个节点才亮」的时刻。
 */
export interface DiagramNode {
  /** 节点名（漏斗的阶段、金字塔的层级、循环的环节、矩阵的格名），不超过 10 字 */
  label: string;
  /** 节点说明（可选），一到两行 */
  text?: string;
  /** 台词里能定位到这个节点的原句片段；合成时算节点出现的时刻 */
  quote?: string;
}

export interface CardSpec {
  /** 稳定标识：intro / chapter-2 / outro */
  id: string;
  kind: CardKind;
  compositionId: CardComposition;
  /** 章节卡关联的段号，1 起 */
  paragraph?: number;
  /** 章节卡在「所有章节卡」里的序号，1 起；与段落号分开，章节卡从第 2 段才插 */
  chapterIndex?: number;
  /** 本次实际出了几张章节卡 */
  chapterTotal?: number;
  title: string;
  /** 片头副标题：补足标题没说完的钩子，留空不显示 */
  subtitle?: string;
  /** StatementCard：标题里想强调的一段文字（主色显示），必须是标题的子串 */
  emphasis?: string;
  /** UnderlineCard：原文摘录（从本场景某一句台词里原样摘出的一段话） */
  passage?: string;
  /**
   * 主题：dark 缺省 / paper 浅色纸感。
   * 只对原文 / 引文 / 金句类卡生效（StatementCard、UnderlineCard、兜底 QuoteCard）；
   * 其它模板拿到也不读。缺省表示跟随全局 CARD_THEME。
   */
  theme?: string;
  /**
   * StatementCard：强调词的手绘标注——underline 缺省（强调线）/ circle（圈注）/ strike（删除线）。
   * 只有标题里的强调词真的命中时才画；其它模板忽略。
   */
  annotation?: string;
  /**
   * 动效强度档：calm / standard / lively。由全局 ANIMATION_STYLE 解析后写入 spec，
   * 参与卡片指纹——改档位后旧卡片视频、静帧与信息层都不会被复用。
   */
  animationStyle?: string;
  /** 角标文案，如 PART 02 */
  label: string;
  /** 片尾账号，留空不显示 */
  handle?: string;
  accent: string;
  durationSec: number;
  /** 参数指纹，变了就要重渲 */
  fingerprint?: string;
  /** 渲染产物，交给合成阶段直接拼接 */
  videoPath?: string;
  /** 静帧预览图 */
  stillPath?: string;
  /** 封面底图来源（素材路径+大小+时间戳），只用来判断要不要重新抽帧 */
  bgSource?: string;

  // ——— 信息卡专用字段，按 compositionId 取用 ———
  /** PersonCard：头像位上的 1 个汉字；音译名留空，卡片用抽象人形标记 */
  avatar?: string;
  /** PersonCard：身份/职务 */
  role?: string;
  /** PersonCard：一句核心判断；其它卡的主文案也复用它 */
  line?: string;
  /** CompareCard：左右两栏 */
  compare?: { left: CompareSide; right: CompareSide };
  /** CompareCard：右栏主色 */
  rightAccent?: string;
  /** TimelineCard：节点列表 */
  timeline?: TimelineItem[];
  /**
   * StatCard：主数字与说明。
   * chart 可选：把同一组数字画成折线图（line）/ 饼图（pie），有图表时柱子让位；
   * 缺省 points 时复用 bars，两者都是 2~6 个正数点。
   */
  stat?: {
    value: string;
    caption?: string;
    note?: string;
    bars?: StatBar[];
    chart?: { kind: "line" | "pie"; points?: StatBar[] };
  };
  /** StatCard：主数字在台词里的出处，用来定位上屏时刻，避免提前剧透 */
  statQuote?: string;
  /**
   * 图示卡（FunnelCard / PyramidCard / CycleCard / MatrixCard）的节点列表：
   * 漏斗 3~5 级、金字塔 3~4 层、循环 3~4 环、矩阵 4 格（2×2）。顺序即视觉顺序。
   */
  diagram?: DiagramNode[];
  /** 图示卡的台词出处（漏斗 / 金字塔 / 循环的整卡定位；矩阵每格用自己的 quote） */
  diagramQuote?: string;
  /**
   * WheelCard（场景专用模板）：槽轮文字的候选词与落定后的揭晓句。
   * items 3~7 项，第一项是转到的答案（必须原样出现在本场景台词里）；note 可空。
   */
  wheel?: { items: string[]; note?: string };
  /** 逐条上屏的要点：PersonCard 替代 line，StatCard 替代 note */
  beats?: CardBeat[];
  /**
   * 信息卡的底图（素材帧的 data URI）。
   * 有它就渲染成「素材上叠信息层」，没有就是纯设计卡。
   * 存 base64 而不是文件路径：Remotion 渲染进程读不到本地绝对路径。
   */
  bgImage?: string;
  /**
   * 信息卡覆盖的台词句区间：段落内第 fromSentence..toSentence 句（0 起，含两端）。
   * 同一段多张卡时各占不重叠的区间；缺省表示旧数据 / 手动加卡，由卡片内容的 quote 定位时序。
   */
  fromSentence?: number;
  toSentence?: number;
  /**
   * 透明信息层的紧凑版式：整块玻璃板缩到约 0.8 倍并顶到画面上方，压暗罩调轻，
   * 让实拍主体露出。缺省 / false = 原来的满带居中版式。
   */
  compact?: boolean;
}

export interface CardManifest {
  items: CardSpec[];
  /** 剧本指纹 + 画幅，变了清单不可复用 */
  signature?: string;
  /** AI 给的风格说明，仅用于展示 */
  style?: string;
  /** 生成时用的版式参数指纹：素材页改了时长/配色，确认时据此重建 */
  prefsSignature?: string;
}

/**
 * 版式生成偏好：用户手动改过才写；字段缺省表示跟随 AI 与配置。
 *
 * 三个时长都是「绝对值」语义：0 = 这次不要这类卡，>0 = 用这个秒数。
 * 和缺省（undefined）区分开，否则无法表达「配置里开着，这次关掉」。
 */
export interface CardPrefs {
  /** 指定主色，须在色板内 */
  accent?: string;
  /** 片头时长（秒），0–15 */
  introDurationSec?: number;
  /** 章节卡时长（秒），0–15 */
  chapterDurationSec?: number;
  /** 片尾时长（秒），0–15 */
  outroDurationSec?: number;
}

export interface LogLine {
  time: string;
  level: "info" | "warn" | "error";
  /** 写入时的界面语言，只存这一份 */
  text: string;
  /** 任务级日志不带 */
  stage?: string;
}

/** 成片验收单项结果：pass = 通过，warn = 通过但有提醒，fail = 不通过 */
export type QualityStatus = "pass" | "warn" | "fail";

export interface QualityCheck {
  /** 稳定标识：container / resolution / fps / video-codec / audio-codec / video-stream / audio-stream / duration / black / volume / silence / clipping / missing-cards */
  id: string;
  status: QualityStatus;
  /** 给人看的细节（数字 + 单位或文件名），面向中文 */
  detail: string;
  /** 判定阈值，便于前端展示与复测对照 */
  threshold?: string;
}

export interface QualityReport {
  /** 检查时间（ISO） */
  checkedAt: string;
  /** 成片规格（探测成功时给出） */
  probe?: {
    durationSec: number;
    width: number;
    height: number;
    videoCodec?: string;
    audioCodec?: string;
    fps?: string;
    audioSampleRate?: number;
    audioChannels?: number;
  };
  /** 期望时长（按时间轴计划，非片段相加），用于时长漂移判定 */
  plannedDurationSec?: number;
  /** 汇总状态：任一 fail → fail；否则有 warn → warn；否则 pass */
  status: QualityStatus;
  checks: QualityCheck[];
  /** 各状态计数 */
  counts: { pass: number; warn: number; fail: number };
  /** 写报告时的二进制版本标识（ffmpeg -version 首行），便于复测 */
  tools?: { ffmpeg?: string; ffprobe?: string };
  /** 成片指纹：只有与当前参数算出的指纹一致时，报告才对得上这一版成片 */
  fingerprint?: string;
  /** 成片文件戳（大小:时间戳），文件被替换后旧报告失效 */
  outputStamp?: string;
}

export interface TaskState {
  id: string;
  input: string;
  options: GenerateOptions;
  workspace: string;
  status: TaskStatus;
  stages: StageState[];
  logs: LogLine[];
  transcript: Transcript | null;
  audio: AudioManifest | null;
  material: MaterialManifest | null;
  /** 片头/章节/片尾的版式清单，关闭开关时为 null */
  cards: CardManifest | null;
  /** 手动指定的配色与章节时长；null 表示没选过，跟随 AI 与配置 */
  cardPrefs: CardPrefs | null;
  result: string | null;
  /** 成片验收报告：最后一次合成跑完后的验收结果；生成中 / 无成片时为 null */
  quality?: QualityReport | null;
  /** 失败原因：按失败那一刻的界面语言定稿 */
  error: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * 最近一次重跑某个阶段的时刻（毫秒时间戳）。
   * 重跑时用它把旧日志连同没有 stage 的历史行一起清掉。
   */
  runStartedAt?: number;
}

export type TaskEvent = { type: "snapshot"; state: TaskState | null };

export interface TaskContext {
  input: string;
  options: GenerateOptions;
  workspace: string;
  signal: AbortSignal;
  /** 双语对象由 manager 按当时语言定稿；字符串表示纯数据（路径、标签、数字） */
  log: (text: string | Bilingual, level?: LogLine["level"]) => void;
  markStage: (id: string, status: StageStatus, message?: string | Bilingual, counts?: StageState["counts"]) => void;
}
