export interface Option {
  id: string;
  label: string;
  description?: string;
  /** 该风格的角色数，脱口秀为单人 */
  speakers?: number;
}

export interface VoiceOption {
  id: string;
  label: string;
}

export interface TtsEngineOption extends Option {
  voices: VoiceOption[];
}

export interface SpeakerNames {
  main: string;
  guest: string;
}

export interface Meta {
  promptSources: Option[];
  speakers: SpeakerNames;
  ttsEngines: TtsEngineOption[];
  ttsSpeed: number;
  /** 成片预览页的渲染默认值 */
  render: {
    /** px，0 = 按画宽自动 */
    subtitleFontSize: number;
    /** 自动字号比例：round(round(画宽 × widthRatio) / fontSizeRatio) */
    subtitleAuto: { widthRatio: number; fontSizeRatio: number };
    bgmEnabled: boolean;
    bgmVolume: number;
  };
  materialSources: Option[];
  resolutions: Option[];
  /** 版式页要显示的配置现值（设置页里配的片头/章节/片尾） */
  cardDefaults?: CardDefaults;
}

/** 与后端 cardDefaults() 的返回值一致 */
export interface CardDefaults {
  introSec: number;
  chapterSec: number;
  outroSec: number;
}

export interface PromptField {
  key: string;
  label: string;
  hint: string;
}

/** 可编辑的提示词文档，一个文件多个键 */
export interface PromptDoc {
  file: string;
  title: string;
  description: string;
  fields: PromptField[];
}

export interface PromptValue {
  file: string;
  key: string;
  value: string;
  builtin: string;
  overridden: boolean;
  path: string;
}

/** 列表接口只带当前值，详情才带内置默认 */
export interface PromptSummary {
  file: string;
  key: string;
  value: string;
  overridden: boolean;
}

export interface Health {
  ok: boolean;
  version: string;
  dataDir: string;
  outDir: string;
  config: {
    llm: { baseUrl: string; model: string; configured: boolean };
    dashscope: { configured: boolean };
    tts: { edge: boolean; dashscope: boolean; seed: boolean };
    material: { pixabay: boolean; pexels: boolean; nasa: boolean };
  };
  deps: { ffmpeg: string | null; ffprobe: string | null };
}

export interface Dialogue {
  speaker: string;
  contents: string[];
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

/** 标签与检索词的贴合度：0 跑题，1 只命中通用词，2 命中实义词 */
export type Relevance = 0 | 1 | 2;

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
  videoPath: string;
  /** 实际来源（pixabay / pexels / nasa）；旧素材没有这个字段 */
  source?: string;
  /** 来源站许可名称 */
  license?: string;
  /** 原片页面 */
  sourceUrl?: string;
  /** 旧版 _videos.json 没有这个字段 */
  relevance?: Relevance;
  /** 命中的内容词数，同一档位内用它排序 */
  hits?: number;
}

export interface MaterialItem extends MaterialInfo {
  paragraph: number;
  searchTerms: string[];
  /** 这一段配的信息卡（0–3 张）；有素材时逐张叠在实拍上，没素材才用第一张整段替代画面 */
  infoCards?: CardSpec[];
  /** 全 Remotion 模式的段落分镜（2~4 个连续场景） */
  scenePlan?: ParagraphScenePlan;
  /** 没检索到可用素材，合成时改用设计卡 */
  fallback?: boolean;
}

export interface ScenePlanScene {
  fromSentence: number;
  toSentence: number;
  spec: CardSpec;
}

export interface ParagraphScenePlan {
  scenes: ScenePlanScene[];
}

export interface MaterialManifest {
  source: string;
  /** 来源 + 画幅 + 时长门槛，变了清单不可复用 */
  signature?: string;
  items: MaterialItem[];
}

export type StageStatus = "pending" | "running" | "done" | "failed" | "skipped";

export interface StageState {
  id: string;
  /** 后端写入的中文名；界面按 id 从词典取词，这里只作兜底 */
  label: string;
  status: StageStatus;
  /** 摘要：按写入时的界面语言定稿 */
  message?: string;
  /** 结构化摘要，有它时按当前语言现拼 */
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

export type CardKind = "intro" | "chapter" | "outro" | "quote";

/** 对比卡的一栏 */
export interface CompareSide {
  name: string;
  stance: string;
  note?: string;
  /** 台词里能定位到这一栏的原句片段 */
  quote?: string;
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

/** 数据卡可选图表：折线图看趋势 / 饼图看构成 */
export interface StatChart {
  kind: "line" | "pie";
  points?: StatBar[];
}

/** 逐条上屏的要点 */
export interface CardBeat {
  text: string;
  quote: string;
}

export interface CardSpec {
  id: string;
  kind: CardKind;
  compositionId: string;
  /** 章节卡关联的段号 */
  paragraph?: number;
  /** 章节卡在全部章节卡里的序号，1 起（与段号分开，章节卡从第 2 段才插） */
  chapterIndex?: number;
  /** 本次实际出了几张章节卡 */
  chapterTotal?: number;
  title: string;
  /** 片头副标题：补足标题没说完的钩子，留空不显示 */
  subtitle?: string;
  /** StatementCard：标题里想强调的一段文字（主色显示） */
  emphasis?: string;
  /** UnderlineCard：原文摘录（台词原样摘出的一段话） */
  passage?: string;
  /** 引文类卡的主题：dark 缺省 / paper 浅色纸感（StatementCard / UnderlineCard / QuoteCard） */
  theme?: string;
  /** StatementCard：强调词的手绘标注 underline 缺省 / circle 圈注 / strike 删除线 */
  annotation?: string;
  /** 动效强度档：calm / standard / lively（由全局 ANIMATION_STYLE 写入） */
  animationStyle?: string;
  label: string;
  handle?: string;
  accent: string;
  durationSec: number;
  fingerprint?: string;
  videoPath?: string;
  stillPath?: string;
  /** 封面底图来源（素材路径+大小+时间戳），只用来判断要不要重新抽帧 */
  bgSource?: string;

  // 信息卡专用的渲染参数，前端不读取，但要与后端定义保持一致
  avatar?: string;
  role?: string;
  line?: string;
  compare?: { left: CompareSide; right: CompareSide };
  rightAccent?: string;
  timeline?: TimelineItem[];
  stat?: { value: string; caption?: string; note?: string; bars?: StatBar[]; chart?: StatChart };
  /** StatCard：主数字在台词里的出处，用来定位上屏时刻 */
  statQuote?: string;
  /** 图示卡（FunnelCard / PyramidCard / CycleCard / MatrixCard）的节点列表 */
  diagram?: { label: string; text?: string; quote?: string }[];
  /** 图示卡的台词出处 */
  diagramQuote?: string;
  /** WheelCard：槽轮候选词（第一项是答案）与落定后的揭晓句 */
  wheel?: { items: string[]; note?: string };
  beats?: CardBeat[];
  /** 信息卡底图（素材帧的 data URI） */
  bgImage?: string;
  /** 信息卡覆盖的台词句区间：段落内第 fromSentence..toSentence 句（0 起，含两端） */
  fromSentence?: number;
  toSentence?: number;
  /** 透明信息层的紧凑版式（同段多卡时第 2 张起自动启用；缺省 = 满带居中） */
  compact?: boolean;
}

export interface CardManifest {
  items: CardSpec[];
  signature?: string;
  style?: string;
  prefsSignature?: string;
}

/**
 * 版式生成偏好：手动改过才写；字段缺省表示跟随 AI 与配置。
 * 时长是绝对取值：0 = 这次不要这类卡。
 */
export interface CardPrefs {
  accent?: string;
  introDurationSec?: number;
  chapterDurationSec?: number;
  outroDurationSec?: number;
}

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

export interface LogLine {
  time: string;
  level: "info" | "warn" | "error";
  /** 写入时的界面语言，只有这一份 */
  text: string;
  /** 所属阶段，任务级日志没有 */
  stage?: string;
}

/** 成片验收状态：pass = 通过，warn = 通过但有提醒，fail = 不通过 */
export type QualityStatus = "pass" | "warn" | "fail";

export interface QualityCheck {
  id: string;
  status: QualityStatus;
  detail: string;
  threshold?: string;
}

export interface QualityReport {
  checkedAt: string;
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
  plannedDurationSec?: number;
  status: QualityStatus;
  checks: QualityCheck[];
  counts: { pass: number; warn: number; fail: number };
  tools?: { ffmpeg?: string; ffprobe?: string };
  fingerprint?: string;
  outputStamp?: string;
}

export interface TaskState {
  id: string;
  input: string;
  options: {
    promptSource: string;
    speakers: SpeakerNames;
    ttsEngine: string;
    voice: string;
    materialSource: string;
    /** 素材匹配后是否配信息卡；旧任务没有这个字段，按开启处理 */
    autoInfoCards?: boolean;
    width: number;
    height: number;
    fps: number;
    ttsSpeed: number;
    /** 未设置则用配置默认值 */
    subtitleFontSize?: number;
    bgmEnabled?: boolean;
    bgmVolume?: number;
    /** 空表示用默认 */
    bgmFile?: string;
  };
  workspace: string;
  status: TaskStatus;
  stages: StageState[];
  logs: LogLine[];
  transcript: Transcript | null;
  audio: AudioManifest | null;
  material: MaterialManifest | null;
  /** 关闭版式阶段时为 null */
  cards: CardManifest | null;
  /** 手动指定的配色与章节时长；null 表示没选过 */
  cardPrefs: CardPrefs | null;
  result: string | null;
  /** 成片验收报告；无成片或还没验收时为 null */
  quality?: QualityReport | null;
  /** 失败原因：按失败那一刻的界面语言定稿 */
  error: string | null;
  createdAt: string;
  updatedAt: string;
  /** 最近一次重跑阶段的时刻（毫秒），用于清掉上一轮的日志 */
  runStartedAt?: number;
}
