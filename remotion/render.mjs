import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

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

async function serveUrlOf() {
  // 有源码就是开发态：现打包，改了模板立刻生效；
  // 打包进包里的副本没有 src/，只能用预构建产物
  const hasSource = fs.existsSync(path.join(here, "src", "index.ts"));
  if (!hasSource && fs.existsSync(path.join(prebuilt, "index.html"))) return prebuilt;
  const { bundle } = await import("@remotion/bundler");
  return bundle({
    entryPoint: path.join(here, "src", "index.ts"),
    publicDir: null,
    onProgress: () => {},
  });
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
    ? { pixelFormat: "yuva420p", imageFormat: "png", crf: 28, concurrency: 4 }
    : { crf: 18, pixelFormat: "yuv420p", concurrency: 4 }),
});

console.log("ok");
