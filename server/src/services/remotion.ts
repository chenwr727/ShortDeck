import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dataDir } from "../paths.js";
import { runFfmpeg, TV_BT709_FILTER, TV_BT709_TAGS } from "./ffmpeg.js";

/** 找 remotion 子工程：开发态在仓库根，打包态可被 SHORTDECK_REMOTION_DIR 覆盖 */
export function remotionDir(): string | null {
  const candidates = [
    process.env.SHORTDECK_REMOTION_DIR,
    path.join(process.cwd(), "..", "remotion"),
    path.join(process.cwd(), "remotion"),
    path.join(process.cwd(), "..", "..", "remotion"),
  ].filter((dir): dir is string => Boolean(dir));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "render.mjs")) && fs.existsSync(path.join(dir, "node_modules"))) {
      return dir;
    }
  }
  return null;
}

interface ClipOptions {
  compositionId: string;
  title: string;
  quote?: string;
  subtitle?: string;
  handle?: string;
  label?: string;
  accent?: string;
  index?: number;
  total?: number;
  /** 信息卡专属字段，按 compositionId 取用；未使用的字段传 undefined 即可 */
  avatar?: string;
  role?: string;
  line?: string;
  rightAccent?: string;
  /** CompareCard 左右两栏：组件签名就是平铺的 left / right */
  left?: unknown;
  right?: unknown;
  /** 老调用方可能仍传嵌套结构，clipProps 会摊平兜底 */
  compare?: unknown;
  timeline?: unknown;
  /** 图示卡（Funnel/Pyramid/Cycle/Matrix）：节点列表，形状同 CardSpec.diagram */
  diagram?: unknown;
  stat?: unknown;
  bgImage?: string;
  /** 排版变体：hero / compact / stacked / split，缺省用组件默认排版 */
  variant?: string;
  /** 引文类卡的主题：paper 浅色纸感；缺省 / 空 = 深色光晕（仅 StatementCard / UnderlineCard / QuoteCard 读取） */
  theme?: string;
  /** StatementCard：强调词的手绘标注 underline（缺省）/ circle / strike */
  annotation?: string;
  /** 动效强度档：calm / standard / lively；缺省按 standard（与旧版一致） */
  animationStyle?: string;
  /** 逐条上屏的要点，at 是相对本段起点的秒数 */
  beats?: { text: string; at: number }[];
  /** CompareCard：左右栏各自的出现时刻（秒），缺省走固定错位 */
  compareAt?: { left: number; right: number };
  /** TimelineCard：每个节点各自的点亮时刻（秒）；null 表示该节点走固定节奏 */
  timelineAt?: (number | null)[];
  /** 图示卡（Funnel/Pyramid/Cycle/Matrix）各节点的出现秒数（相对 startSec） */
  diagramAt?: (number | null)[];
  /** StatCard：大数字被念完的时刻（秒），与 frame 同一时间基准；缺省按旧版固定节奏滚动 */
  valueAtSec?: number;
  /** 只对透明层生效：整张卡在段内第几秒出现（0 表示段首） */
  startSec?: number;
  /** 只对透明层生效：整张卡在段内第几秒前淡出退场（缺省留到段尾） */
  exitSec?: number;
  /** 片头（TitleCard / TitleHero）：副标题的钩子第二拍，第 0 帧仍与静态封面一致 */
  hook?: boolean;
  /** 只出透明信息层（VP9 alpha），给 ffmpeg overlay 用 */
  transparent?: boolean;
  /** 透明信息层紧凑版式：整块玻璃板缩到约 0.8 倍并顶到上方，压暗罩调轻；缺省 false */
  compact?: boolean;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  output: string;
  signal?: AbortSignal;
}

/** 最近一次渲染失败的原因，调用方拿去写进任务日志 */
let lastRenderError = "";

export function lastRenderErrorMessage(): string {
  return lastRenderError;
}

/** 找一只能被 Remotion 拉起来的 Chromium；Electron 环境下 Remotion 的自动探测会失败 */
function resolveBrowserExecutable(): string | undefined {
  // 显式指定优先，开发态常用它指到自己装的 Chrome
  const explicit = process.env.REMOTION_BROWSER?.trim();
  if (explicit && fs.existsSync(explicit)) return explicit;

  // 随包的 Chrome Shell：有就不必再猜（render.mjs 里也按这个顺序判断）
  const shell = path.join(remotionDir() ?? "", "node_modules", ".remotion", "chrome-headless-shell");
  if (fs.existsSync(shell)) return undefined;

  const win = process.platform === "win32";
  const programs = process.env.PROGRAMFILES ?? "C:\\Program Files";
  const programsX86 = process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)";
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const candidates = win
    ? [
        path.join(programs, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(programsX86, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(programs, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(programsX86, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe"),
      ]
    : [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
      ];
  return candidates.find((file) => fs.existsSync(file));
}

/** 找 Remotion 随包的 ffmpeg；探目录可写性必须用它，安全软件会按进程路径拦写入 */
function remotionFfmpeg(): string | null {
  const dir = remotionDir();
  if (!dir) return null;

  const scoped = path.join(dir, "node_modules", "@remotion");
  const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  let entries: string[];
  try {
    entries = fs.readdirSync(scoped);
  } catch {
    return null;
  }

  for (const name of entries) {
    // compositor-win32-x64-msvc / compositor-darwin-arm64 ...
    if (!name.startsWith("compositor-")) continue;
    const file = path.join(scoped, name, exe);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/** 真的让 ffmpeg 在这个目录写一个文件；找不到随包 ffmpeg 时退回 Node 探测 */
function ffmpegCanWrite(dir: string): boolean {
  const probe = path.join(dir, `.aisv-write-${process.pid}-${Date.now()}.wav`);
  const ffmpeg = remotionFfmpeg();

  try {
    if (!ffmpeg) {
      fs.writeFileSync(probe, "1");
      return true;
    }

    const result = spawnSync(
      ffmpeg,
      [
        "-hide_banner",
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=stereo",
        "-t",
        "0.05",
        "-c:a",
        "pcm_s16le",
        probe,
      ],
      { stdio: "ignore", timeout: 15_000, windowsHide: true },
    );
    return result.status === 0 && fs.existsSync(probe);
  } catch {
    return false;
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

/** 每个进程只探一次：候选目录要逐个拉起 ffmpeg，没必要每张卡都试 */
let cachedTempDir: string | null = null;

/** 找一个 ffmpeg 真的能写入的临时目录：显式配置 > 当前 tmpdir > 数据目录下的 .tmp-render */
function resolveTempDir(): string | undefined {
  if (cachedTempDir !== null) return cachedTempDir || undefined;

  const explicit = process.env.SHORTDECK_RENDER_TMP?.trim();
  const candidates = [explicit, os.tmpdir(), path.join(dataDir(), ".tmp-render")].filter((dir): dir is string =>
    Boolean(dir),
  );

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      continue;
    }
    if (ffmpegCanWrite(dir)) {
      cachedTempDir = dir;
      return dir;
    }
  }

  cachedTempDir = "";
  return undefined;
}

/** 渲染脚本是纯 Node 进程，避免把 Remotion 的依赖装进 server */
function spawnRender(dir: string, propsFile: string, signal?: AbortSignal, timeoutMs = 180_000): Promise<boolean> {
  return new Promise((resolve) => {
    // 不能把父进程的 loader 注入（NODE_OPTIONS 里的 --require/--import）带下去，
    // 渲染脚本是纯 JS，带了反而会在启动阶段就挂掉
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    delete env.NODE_OPTIONS;

    // Electron 环境下必须显式给浏览器路径，Remotion 的自动探测拉不起来
    const browser = resolveBrowserExecutable();
    if (browser) env.REMOTION_BROWSER = browser;

    // 系统 Temp 对 ffmpeg 不可写时换到数据目录；三个变量都要给，Node 读 TMPDIR，Windows 上的库多读 TMP/TEMP
    const tempDir = resolveTempDir();
    if (tempDir && tempDir !== os.tmpdir()) {
      env.TMPDIR = tempDir;
      env.TMP = tempDir;
      env.TEMP = tempDir;
    }

    const child = spawn(process.execPath, ["render.mjs", `@${propsFile}`], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env,
    });

    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });

    const timer = setTimeout(() => child.kill(), timeoutMs);
    const onAbort = () => child.kill();
    signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (ok: boolean, detail = "") => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      lastRenderError = ok ? "" : (stderr.trim() || detail).slice(-600);
      if (!ok) console.error("[remotion]", lastRenderError);
      resolve(ok);
    };

    child.on("error", (error) => finish(false, `启动渲染进程失败：${error.message}`));
    child.on("close", (code) => finish(code === 0, `渲染进程退出码 ${code}`));
  });
}

/** 视频与静帧共用同一份 props 结构，避免两边字段漂移；导出仅为测试 */
export function clipProps(options: ClipOptions, durationInFrames: number): Record<string, unknown> {
  const props: Record<string, unknown> = {
    compositionId: options.compositionId,
    title: options.title,
    quote: options.quote ?? "",
    index: options.index ?? 1,
    total: options.total ?? 1,
    subtitle: options.subtitle ?? "",
    handle: options.handle ?? "",
    label: options.label ?? "",
    accent: options.accent ?? "#ff5a3c",
    width: options.width,
    height: options.height,
    fps: options.fps,
    durationInFrames,
  };

  // CompareCard 读的是平铺的 left / right，嵌套的 compare 在这里摊平兜底
  const nested = options.compare as { left?: unknown; right?: unknown } | undefined;
  const leftSide = options.left ?? nested?.left;
  const rightSide = options.right ?? nested?.right;
  if (leftSide !== undefined || rightSide !== undefined) {
    props.left = leftSide ?? { name: "", stance: "" };
    props.right = rightSide ?? { name: "", stance: "" };
  }
  props.role = options.role ?? "";
  props.line = options.line ?? "";
  if (options.rightAccent !== undefined) props.rightAccent = options.rightAccent;
  if (options.timeline !== undefined) props.timeline = options.timeline;
  if (options.diagram !== undefined) props.diagram = options.diagram;
  if (options.stat !== undefined) props.stat = options.stat;
  if (options.bgImage !== undefined) props.bgImage = options.bgImage;
  if (options.variant !== undefined) props.variant = options.variant;
  if (options.theme) props.theme = options.theme;
  if (options.annotation) props.annotation = options.annotation;
  if (options.animationStyle) props.animationStyle = options.animationStyle;
  if (options.avatar !== undefined) props.avatar = options.avatar;
  if (options.beats && options.beats.length > 0) props.beats = options.beats;
  if (options.compareAt) props.compareAt = options.compareAt;
  if (options.timelineAt) props.timelineAt = options.timelineAt;
  if (options.diagramAt) props.diagramAt = options.diagramAt;
  // 大数字对齐台词：只认有限的非负数，缺省 / 非法值不产出字段（组件回落旧版固定节奏）
  if (typeof options.valueAtSec === "number" && Number.isFinite(options.valueAtSec) && options.valueAtSec >= 0) {
    props.valueAtSec = options.valueAtSec;
  }
  if (options.startSec) props.startSec = options.startSec;
  if (options.exitSec && options.exitSec > 0) props.exitSec = options.exitSec;
  // 片头才有的钩子第二拍：默认不产出，非片头模板拿到也不认识
  if (options.hook) props.hook = true;
  if (options.transparent) props.transparent = true;
  if (options.compact) props.compact = true;

  return props;
}
async function renderClip(options: ClipOptions): Promise<boolean> {
  const dir = remotionDir();
  if (!dir) {
    lastRenderError = "没找到 remotion 运行环境：resources/remotion 下缺 render.mjs 或 node_modules";
    return false;
  }

  const raw = `${options.output}.raw.mp4`;
  const propsFile = `${options.output}.props.json`;
  const durationInFrames = Math.max(1, Math.round(options.durationSec * options.fps));

  fs.writeFileSync(propsFile, JSON.stringify({ ...clipProps(options, durationInFrames), output: raw }), "utf8");

  try {
    if (!(await spawnRender(dir, propsFile, options.signal))) return false;

    // 重编码成与段落片段相同的参数，并补静音轨
    await runFfmpeg(
      [
        "-y",
        "-i",
        raw,
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=stereo",
        "-shortest",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        // Remotion 原始输出是全范围 yuvj420p：在这里就转成 tv/bt709，卡片片段不再带 pc 标记
        "-vf",
        TV_BT709_FILTER,
        "-pix_fmt",
        "yuv420p",
        ...TV_BT709_TAGS,
        "-r",
        String(options.fps),
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "44100",
        "-ac",
        "2",
        options.output,
      ],
      { signal: options.signal },
    );

    return fs.existsSync(options.output) && fs.statSync(options.output).size > 0;
  } catch {
    return false;
  } finally {
    fs.rmSync(raw, { force: true });
    fs.rmSync(propsFile, { force: true });
  }
}

export interface CardOptions {
  title: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  output: string;
  /** 动效强度档：calm / standard / lively；缺省按 standard */
  animationStyle?: string;
  signal?: AbortSignal;
}

/** 片头：标题卡（不叠「AI 摘要」角标） */
export function renderIntro(options: CardOptions): Promise<boolean> {
  return renderClip({ ...options, compositionId: "TitleCard", label: "" });
}

/** 片尾：关注引导卡；label 缺省用中性结束语，调用方传了就以它为准 */
export function renderOutro(
  options: CardOptions & { handle?: string; subtitle?: string; label?: string },
): Promise<boolean> {
  return renderClip({
    ...options,
    compositionId: "OutroCard",
    label: options.label ?? "THE END",
    handle: options.handle,
    subtitle: options.subtitle,
  });
}

/** 段落过场卡：大序号 + 本段主题 */
export function renderChapter(
  options: Omit<CardOptions, "title"> & { title: string; index: number; total: number },
): Promise<boolean> {
  return renderClip({
    ...options,
    compositionId: "ChapterCard",
    title: options.title,
    index: options.index,
    total: options.total,
    label: "PART",
  });
}

/** 兜底设计卡：没有合适素材时用一句观点撑住画面 */
export function renderQuote(
  options: Omit<CardOptions, "title"> & { quote: string; accent?: string; theme?: string },
): Promise<boolean> {
  return renderClip({
    ...options,
    compositionId: "QuoteCard",
    title: options.quote,
    quote: options.quote,
    label: "观点",
    accent: options.accent,
    // 观感只有两档：paper 是浅色纸感，其余（含全局 CARD_THEME=mixed）一律深色
    theme: quoteThemeOf(options.theme),
  });
}

/** 兜底观点卡的生效主题：只有 paper 走浅色纸感，缺省 / dark / mixed 都走深色 */
export function quoteThemeOf(theme: string | undefined): "paper" | "dark" {
  return typeof theme === "string" && theme.trim().toLowerCase() === "paper" ? "paper" : "dark";
}

/** 段落分镜里的一个场景：时间相对段首，props 是该场景卡片的渲染参数 */
export interface ParagraphSceneSpec {
  compositionId: string;
  startSec: number;
  durationSec: number;
  /** 本场入场变体（rise / slide / zoom），由 scenes.ts 的 sceneEnterFor 指派；缺省由前端兜底 */
  enter?: "rise" | "slide" | "zoom";
  props: Record<string, unknown>;
}

export interface ParagraphSceneRenderOptions {
  scenes: ParagraphSceneSpec[];
  accent?: string;
  /** 背景构图变体：aurora / grid / rings / beam */
  backdropVariant?: string;
  /** 动效强度档：calm / standard / lively；缺省按 standard */
  animationStyle?: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  output: string;
  signal?: AbortSignal;
}

/** 把一段的多个分镜场景整体渲染成一段全屏视频（ParagraphScene composition） */
export async function renderParagraphScene(options: ParagraphSceneRenderOptions): Promise<boolean> {
  const dir = remotionDir();
  if (!dir) {
    lastRenderError = "没找到 remotion 运行环境：resources/remotion 下缺 render.mjs 或 node_modules";
    return false;
  }

  const raw = `${options.output}.raw.mp4`;
  const propsFile = `${options.output}.props.json`;
  const durationInFrames = Math.max(1, Math.round(options.durationSec * options.fps));

  fs.writeFileSync(
    propsFile,
    JSON.stringify({
      compositionId: "ParagraphScene",
      scenes: options.scenes,
      accent: options.accent ?? "#ff5a3c",
      backdropVariant: options.backdropVariant ?? "aurora",
      animationStyle: options.animationStyle ?? "standard",
      width: options.width,
      height: options.height,
      fps: options.fps,
      durationInFrames,
      output: raw,
    }),
    "utf8",
  );

  try {
    if (!(await spawnRender(dir, propsFile, options.signal))) return false;

    // 重编码成与段落片段相同的参数，并补静音轨
    await runFfmpeg(
      [
        "-y",
        "-i",
        raw,
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=stereo",
        "-shortest",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        // Remotion 原始输出是全范围 yuvj420p：在这里就转成 tv/bt709，卡片片段不再带 pc 标记
        "-vf",
        TV_BT709_FILTER,
        "-pix_fmt",
        "yuv420p",
        ...TV_BT709_TAGS,
        "-r",
        String(options.fps),
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "44100",
        "-ac",
        "2",
        options.output,
      ],
      { signal: options.signal },
    );

    return fs.existsSync(options.output) && fs.statSync(options.output).size > 0;
  } catch {
    return false;
  } finally {
    fs.rmSync(raw, { force: true });
    fs.rmSync(propsFile, { force: true });
  }
}

/** 版式清单里的一张卡：模板、文案、配色全部由 spec 决定 */
export interface SpecCardOptions extends CardOptions {
  compositionId: string;
  subtitle?: string;
  label?: string;
  handle?: string;
  accent?: string;
  index?: number;
  total?: number;
  /** 信息卡专属字段 */
  avatar?: string;
  role?: string;
  line?: string;
  rightAccent?: string;
  /** CompareCard 左右两栏：组件签名就是平铺的 left / right */
  left?: unknown;
  right?: unknown;
  /** 老调用方可能仍传嵌套结构，clipProps 会摊平兜底 */
  compare?: unknown;
  timeline?: unknown;
  /** 图示卡（Funnel/Pyramid/Cycle/Matrix）：节点列表，形状同 CardSpec.diagram */
  diagram?: unknown;
  stat?: unknown;
  bgImage?: string;
  /** 排版变体，与 ClipOptions 同义 */
  variant?: string;
  /** 引文类卡的主题：paper 浅色纸感；缺省 / 空 = 深色光晕 */
  theme?: string;
  /** StatementCard：强调词的手绘标注 underline（缺省）/ circle / strike */
  annotation?: string;
  /** 动效强度档：calm / standard / lively；缺省按 standard */
  animationStyle?: string;
  /** 逐条上屏的要点与对比栏时间，已在合成阶段按分句时间解析好 */
  beats?: { text: string; at: number }[];
  compareAt?: { left: number; right: number };
  /** TimelineCard 各节点的点亮时刻，已在合成阶段按分句时间解析好 */
  timelineAt?: (number | null)[];
  /** 图示卡（Funnel/Pyramid/Cycle/Matrix）各节点的出现秒数 */
  diagramAt?: (number | null)[];
  /** StatCard 大数字被念完的时刻（秒），已在合成阶段按分句时间定位好 */
  valueAtSec?: number;
  /** 只对透明层生效：整张卡在段内第几秒出现（0 表示段首） */
  startSec?: number;
  /** 只对透明层生效：整张卡在段内第几秒前淡出退场 */
  exitSec?: number;
  /** 透明信息层紧凑版式：整块玻璃板缩到约 0.8 倍并顶到上方；缺省 false */
  compact?: boolean;
  /** 片头（TitleCard / TitleHero）：副标题的钩子第二拍，第 0 帧仍与静态封面一致 */
  hook?: boolean;
}

/**
 * SpecCardOptions → ClipOptions 的逐字段转发。单独抽成纯函数是为了让单测能直接核对
 * 「卡片 → clipProps」这一层没有吞字段（renderCard 不落盘、不起渲染进程也能验证）。
 * 新增卡片字段时必须同时加到这里，否则视频会静默丢效果、静帧却可能有。
 */
export function specClipOptions(options: SpecCardOptions): ClipOptions {
  return {
    compositionId: options.compositionId,
    title: options.title,
    subtitle: options.subtitle,
    label: options.label,
    handle: options.handle,
    accent: options.accent,
    index: options.index,
    total: options.total,
    role: options.role,
    line: options.line,
    rightAccent: options.rightAccent,
    left: options.left,
    right: options.right,
    compare: options.compare,
    timeline: options.timeline,
    diagram: options.diagram,
    stat: options.stat,
    bgImage: options.bgImage,
    variant: options.variant,
    theme: options.theme,
    annotation: options.annotation,
    animationStyle: options.animationStyle,
    avatar: options.avatar,
    beats: options.beats,
    compareAt: options.compareAt,
    timelineAt: options.timelineAt,
    diagramAt: options.diagramAt,
    valueAtSec: options.valueAtSec,
    startSec: options.startSec,
    exitSec: options.exitSec,
    compact: options.compact,
    // 片头钩子第二拍：renderCard 曾漏掉这一项，导致片头视频只有静态标题、静帧预览却正常
    hook: options.hook,
    width: options.width,
    height: options.height,
    fps: options.fps,
    durationSec: options.durationSec,
    output: options.output,
    signal: options.signal,
  };
}

/** 最终交给 Remotion 的卡片 props（specClipOptions → clipProps 纯链路，供回归测试使用） */
export function cardClipProps(options: SpecCardOptions, durationInFrames: number): Record<string, unknown> {
  return clipProps(specClipOptions(options), durationInFrames);
}

export function renderCard(options: SpecCardOptions): Promise<boolean> {
  return renderClip(specClipOptions(options));
}

/** 字幕层的一条 cue，lines 已由后端按 libass 规则折好 */
export interface SubtitleLayerCue {
  lines: string[];
  start: number;
  end: number;
  style: "Subtitle" | "Title";
  /** 与卡片要点联动的待高亮关键词 */
  highlight?: string[];
  /** 词级时间锚点：去标点正文字位 → 绝对秒数（已含时间轴偏移）；动效与关键词到点高亮共用 */
  marks?: { at: number; time: number }[];
}

/** 与 ASS 样式同名同单位，方便两条渲染路径共用一份参数 */
export interface SubtitleLayerStyle {
  fontName: string;
  subtitleSize: number;
  titleSize: number;
  subtitleMarginV: number;
  titleMarginV: number;
  marginL: number;
  marginR: number;
  subtitleOutline: number;
  titleOutline: number;
  subtitleShadow: number;
  titleShadow: number;
  shadowColour: string;
}

export interface SubtitleLayerOptions extends SubtitleLayerStyle {
  cues: SubtitleLayerCue[];
  /** 卡片联动高亮主色（#rrggbb）；缺省不高亮 */
  accent?: string;
  /** 字幕动效：off / pop / focus / rise / karaoke / stamp */
  motion?: string;
  /** 动效强度档：calm / standard / lively；缺省按 standard */
  animationStyle?: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  output: string;
  signal?: AbortSignal;
}

/** 渲染整片字幕为透明 VP9/webm；合流时必须显式用 libvpx-vp9 解码，否则会丢 alpha */
export async function renderSubtitleLayer(options: SubtitleLayerOptions): Promise<boolean> {
  const dir = remotionDir();
  if (!dir) {
    lastRenderError = "没找到 remotion 运行环境：resources/remotion 下缺 render.mjs 或 node_modules";
    return false;
  }

  const propsFile = `${options.output}.props.json`;
  const durationInFrames = Math.max(1, Math.round(options.durationSec * options.fps));

  fs.writeFileSync(
    propsFile,
    JSON.stringify({
      compositionId: "SubtitleLayer",
      codec: "vp9",
      cues: options.cues,
      accent: options.accent,
      motion: options.motion ?? "off",
      animationStyle: options.animationStyle ?? "standard",
      width: options.width,
      height: options.height,
      fps: options.fps,
      durationInFrames,
      fontName: options.fontName,
      subtitleSize: options.subtitleSize,
      titleSize: options.titleSize,
      subtitleMarginV: options.subtitleMarginV,
      titleMarginV: options.titleMarginV,
      marginL: options.marginL,
      marginR: options.marginR,
      subtitleOutline: options.subtitleOutline,
      titleOutline: options.titleOutline,
      subtitleShadow: options.subtitleShadow,
      titleShadow: options.titleShadow,
      shadowColour: options.shadowColour,
      output: options.output,
    }),
    "utf8",
  );

  // 实测全片渲染约 1.1× 实时，按 4 倍时长给上限，再兜底 5 分钟
  const timeoutMs = Math.max(300_000, options.durationSec * 4000);

  try {
    if (!(await spawnRender(dir, propsFile, options.signal, timeoutMs))) return false;
    return fs.existsSync(options.output) && fs.statSync(options.output).size > 0;
  } finally {
    fs.rmSync(propsFile, { force: true });
  }
}

/** 渲染一张卡的透明信息层（VP9 + alpha）；不转码成 h264、不补静音轨，否则 alpha 会丢 */
export async function renderCardLayer(options: SpecCardOptions): Promise<boolean> {
  const dir = remotionDir();
  if (!dir) {
    lastRenderError = "没找到 remotion 运行环境：resources/remotion 下缺 render.mjs 或 node_modules";
    return false;
  }

  const propsFile = `${options.output}.props.json`;
  const durationInFrames = Math.max(1, Math.round(options.durationSec * options.fps));

  fs.writeFileSync(
    propsFile,
    JSON.stringify({
      // 透明层永远不带底图：底图是静帧，会把活素材的运镜整幅盖死
      ...clipProps({ ...options, bgImage: undefined, transparent: true }, durationInFrames),
      codec: "vp9",
      output: options.output,
    }),
    "utf8",
  );

  // 全片渲染约 1.1× 实时，按 4 倍时长给上限
  const timeoutMs = Math.max(300_000, options.durationSec * 4000);

  try {
    if (!(await spawnRender(dir, propsFile, options.signal, timeoutMs))) return false;
    return fs.existsSync(options.output) && fs.statSync(options.output).size > 0;
  } finally {
    fs.rmSync(propsFile, { force: true });
  }
}

/** 只渲染一帧静态图供预览页秒开；缺省取 62% 处的帧，此时入场动画已结束、又还没到收尾 */
export async function renderCardStill(options: SpecCardOptions & { frame?: number }): Promise<boolean> {
  const dir = remotionDir();
  if (!dir) {
    lastRenderError = "没找到 remotion 运行环境：resources/remotion 下缺 render.mjs 或 node_modules";
    return false;
  }

  const propsFile = `${options.output}.props.json`;
  const durationInFrames = Math.max(1, Math.round(options.durationSec * options.fps));
  const frame = Math.max(0, Math.min(durationInFrames - 1, Math.round(options.frame ?? durationInFrames * 0.62)));

  fs.writeFileSync(
    propsFile,
    JSON.stringify({
      ...clipProps({ ...options, compositionId: options.compositionId }, durationInFrames),
      output: options.output,
      still: frame,
    }),
    "utf8",
  );

  try {
    if (!(await spawnRender(dir, propsFile, options.signal))) return false;
    return fs.existsSync(options.output) && fs.statSync(options.output).size > 0;
  } finally {
    fs.rmSync(propsFile, { force: true });
  }
}
