import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/*
 * 并行渲染的浏览器页数：默认按 CPU 核数取一半（4~8 之间），
 * 24 核机器上从固定 4 提到 8 能明显缩短整段分镜渲染时间；可用环境变量覆盖。
 */
const CONCURRENCY = Math.max(
  1,
  Math.min(16, Number(process.env.REMOTION_CONCURRENCY) || Math.min(8, Math.max(4, Math.ceil(os.cpus().length / 2)))),
);

const raw = process.argv[2];
if (!raw) {
  console.error("usage: node render.mjs '<json>'  |  node render.mjs @props.json");
  process.exit(2);
}

// 参数过长时后端会改传 "@props.json" 形式的文件路径
const payload = JSON.parse(raw.startsWith("@") ? fs.readFileSync(raw.slice(1), "utf8") : raw);
const { output, compositionId = "TitleCard", still, codec: rawCodec, ...inputProps } = payload;

/** vp9 = 带 alpha 的透明层，其余走原来的 h264 */
const alpha = rawCodec === "vp9";

if (!output) {
  console.error("missing output");
  process.exit(2);
}

fs.mkdirSync(path.dirname(output), { recursive: true });

// 打包时会把 bundle 预构建到这里，省掉 rspack / babel 那 85 MB 依赖
const prebuilt = path.join(here, "build", "bundle");

/** 列出目录下的文件（按相对路径排序，保证指纹稳定） */
function listFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(file, out);
    else if (entry.isFile()) out.push(file);
  }
  return out.sort();
}

/** 源码内容指纹：模板一改缓存自动失效，没改则复用上次的 bundle */
function devSourceHash() {
  const files = [
    path.join(here, "package.json"),
    path.join(here, "tsconfig.json"),
    ...listFiles(path.join(here, "src")),
  ].filter((file) => fs.existsSync(file));
  const hash = crypto.createHash("sha1");
  for (const file of files) {
    hash.update(path.relative(here, file));
    hash.update(fs.readFileSync(file));
  }
  return hash.digest("hex").slice(0, 16);
}

async function serveUrlOf() {
  // 有源码就是开发态；打包进包里的副本没有 src/，只能用预构建产物
  const hasSource = fs.existsSync(path.join(here, "src", "index.ts"));
  if (!hasSource && fs.existsSync(path.join(prebuilt, "index.html"))) return prebuilt;
  const { bundle } = await import("@remotion/bundler");
  const entryPoint = path.join(here, "src", "index.ts");
  const bundleFresh = () =>
    bundle({
      entryPoint,
      publicDir: null,
      onProgress: () => {},
    });
  if (!hasSource || process.env.REMOTION_NO_BUNDLE_CACHE === "1") return bundleFresh();

  /*
   * 开发态现打包太慢：一条成片里有片头、章节卡、分镜段落、字幕层等多个
   * render.mjs 子进程，以前每个都完整打包一次。这里按源码内容哈希把 bundle
   * 缓存在 build/dev-bundles/<hash>：同一份源码只打包一次，跨进程复用；
   * 模板改动后哈希变化自动重建，旧缓存清掉只留当前版本。
   */
  const hash = devSourceHash();
  const cacheRoot = path.join(here, "build", "dev-bundles");
  const outDir = path.join(cacheRoot, hash);
  if (fs.existsSync(path.join(outDir, "index.html"))) return outDir;

  const staging = path.join(cacheRoot, `${hash}-${process.pid}-${Date.now()}`);
  try {
    fs.mkdirSync(cacheRoot, { recursive: true });
  } catch {
    // 打包后的应用目录可能只读：不落盘缓存，退回即时打包
    return bundleFresh();
  }
  try {
    await bundle({
      entryPoint,
      publicDir: null,
      outDir: staging,
      onProgress: () => {},
    });
    if (!fs.existsSync(path.join(staging, "index.html"))) {
      throw new Error("bundle output missing index.html");
    }
    try {
      fs.renameSync(staging, outDir);
    } catch (error) {
      // 另一个进程刚好先完成同一份源码的打包：直接用它的产物
      if (fs.existsSync(path.join(outDir, "index.html"))) {
        fs.rmSync(staging, { recursive: true, force: true });
        return outDir;
      }
      throw error;
    }
    for (const entry of fs.readdirSync(cacheRoot)) {
      if (entry === hash || entry.startsWith(`${hash}-`)) continue;
      try {
        fs.rmSync(path.join(cacheRoot, entry), { recursive: true, force: true });
      } catch {
        // 旧缓存目录被占用就先留着，下次再清
      }
    }
    return outDir;
  } catch {
    fs.rmSync(staging, { recursive: true, force: true });
    // 缓存目录不可写等异常：退回即时打包，不能因为缓存让整张卡渲不出来
    return bundleFresh();
  }
}

const serveUrl = await serveUrlOf();

const SHELL_DIR = path.join(here, "node_modules", ".remotion", "chrome-headless-shell");

/** 随包的 Chrome Shell 优先；瘦身包没带时退回系统 Edge / Chrome（同为 Chromium） */
function resolveBrowser() {
  if (process.env.REMOTION_BROWSER) return process.env.REMOTION_BROWSER;
  if (fs.existsSync(SHELL_DIR)) return undefined;

  const win = process.platform === "win32";
  const programs = process.env.PROGRAMFILES ?? "C:\\Program Files";
  const programsX86 = process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)";
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const candidates = win
    ? [
        path.join(programsX86, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(programs, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(programs, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(programsX86, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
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

const browserExecutable = resolveBrowser();

/*
 * Windows 上 Hyper-V / WSL 常把 3001-3100 整段列为保留端口，
 * 而 Remotion 默认只在这一段里找预览服务端口，绑不上就整张卡渲不出来。
 * 这里依次试几个区间外的端口，都不可用再退回默认行为。
 */
const PORT_CANDIDATES = [3900, 3901, 3902, 3903];

/** 逐个试端口；返回选中的端口与已建好的 composition */
async function selectWithPort() {
  let lastError;
  for (const port of PORT_CANDIDATES) {
    try {
      const composition = await selectComposition({
        serveUrl,
        id: compositionId,
        inputProps,
        browserExecutable,
        port,
      });
      return { composition, port };
    } catch (error) {
      lastError = error;
      if (!String(error?.message ?? error).includes("No available ports found")) throw error;
    }
  }
  // 候选端口全被占用时交给 Remotion 自己决定
  const composition = await selectComposition({ serveUrl, id: compositionId, inputProps, browserExecutable });
  return { composition, port: undefined, lastError };
}

const { composition, port } = await selectWithPort();
const PORT_OPTIONS = port === undefined ? {} : { port };

// 带 still 时只出一张静帧，供预览页秒开；否则渲染整段视频
if (still !== undefined) {
  await renderStill({
    composition,
    serveUrl,
    output,
    inputProps,
    browserExecutable,
    ...PORT_OPTIONS,
    frame: Math.max(0, Math.min(composition.durationInFrames - 1, Number(still) || 0)),
    imageFormat: output.endsWith(".jpg") || output.endsWith(".jpeg") ? "jpeg" : "png",
    overwrite: true,
  });
  console.log("ok");
  process.exit(0);
}

await renderMedia({
  composition,
  serveUrl,
  codec: alpha ? "vp9" : "h264",
  outputLocation: output,
  inputProps,
  browserExecutable,
  ...PORT_OPTIONS,
  // VP9 的 alpha 走独立平面，必须 png 帧；jpeg 没有 alpha 通道会被丢弃
  ...(alpha
    ? { pixelFormat: "yuva420p", imageFormat: "png", crf: 28, concurrency: CONCURRENCY }
    : { crf: 18, pixelFormat: "yuv420p", concurrency: CONCURRENCY }),
});

console.log("ok");
