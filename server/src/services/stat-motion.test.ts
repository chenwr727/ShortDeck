import assert from "node:assert/strict";
import test from "node:test";

/** remotion/src/stat-motion-kit.ts 是纯函数模块（不依赖 react / remotion），可直接在服务端单测 */
const kit = await import(new URL("../../../remotion/src/stat-motion-kit.ts", import.meta.url).href);

type Schedule = { labelFrame: number; fillStart: number; fillFrames: number; landFrame: number };
type State = { appear: number; fill: number };
const statBarSchedule = kit.statBarSchedule as (index: number, fps: number, startFrame?: number) => Schedule;
const statBarsLandFrame = kit.statBarsLandFrame as (count: number, fps: number, startFrame?: number) => number;
const statBarState = kit.statBarState as (frame: number, schedule: Schedule, fps: number) => State;
const formatBarCount = kit.formatBarCount as (value: number, progress: number) => string;
const peakGlowRadius = kit.peakGlowRadius as (fill: number, width: number) => number;
type FitSchedule = Schedule & { appearFrames?: number };
const fitStatBarSchedules = kit.fitStatBarSchedules as (
  count: number,
  fps: number,
  startFrame?: number,
  totalFrames?: number,
  animationStyle?: string,
) => FitSchedule[];
type ValueWindow = { startFrame: number; endFrame: number; aligned: boolean };
const statValueWindow = kit.statValueWindow as (
  startFrame: number,
  fps: number,
  valueAtSec?: number,
  totalFrames?: number,
) => ValueWindow;

const fps = 24;
const start = 48; // 数据卡上屏帧

test("柱子逐根错峰：每根比上一根晚，全部在大数字落定之后、且不拖到片尾", () => {
  const schedules = [0, 1, 2, 3].map((i) => statBarSchedule(i, fps, start));
  for (let i = 1; i < schedules.length; i++) {
    assert.ok(schedules[i]!.labelFrame > schedules[i - 1]!.labelFrame, "后一根必须晚于前一根");
    assert.ok(schedules[i]!.fillStart > schedules[i - 1]!.fillStart);
  }
  // 大数字在 start + 4 ~ start + 28 滚动；第一根柱子在之后才动
  assert.ok(schedules[0]!.labelFrame >= start + 28, `第一根标签 ${schedules[0]!.labelFrame} 早于大数字落定`);
  assert.ok(schedules[0]!.fillStart < schedules[0]!.landFrame);
  assert.equal(statBarsLandFrame(4, fps, start), schedules[3]!.landFrame);
  assert.equal(statBarsLandFrame(0, fps, start), start);
  // 相对卡片上屏，四根柱子约 2.6 秒全部落定：6~8 秒的卡片仍有 3 秒以上静止阅读时间
  assert.ok((schedules[3]!.landFrame - start) / fps <= 3.0, `最晚落定 ${(schedules[3]!.landFrame - start) / fps}s`);
});

test("填充进度：开始前为 0，落定后为 1，单调不回弹；标签比条先出现", () => {
  const schedule = statBarSchedule(1, fps, start);
  assert.deepEqual(statBarState(schedule.labelFrame - 1, schedule, fps), { appear: 0, fill: 0 });
  // 标签刚开始出现时条还没动
  const early = statBarState(schedule.labelFrame + 1, schedule, fps);
  assert.ok(early.appear > 0);
  assert.equal(early.fill, 0);
  // 条开始动之后标签已基本稳定
  const filling = statBarState(schedule.fillStart + Math.round(schedule.fillFrames / 2), schedule, fps);
  assert.ok(filling.appear > filling.fill);
  assert.ok(filling.fill > 0 && filling.fill < 1);
  let lastFill = -1;
  let lastAppear = -1;
  for (let frame = schedule.labelFrame; frame <= schedule.landFrame + 4; frame++) {
    const state = statBarState(frame, schedule, fps);
    assert.ok(state.fill >= lastFill - 1e-9, "填充回弹");
    assert.ok(state.appear >= lastAppear - 1e-9, "标签进度回弹");
    assert.ok(state.fill >= 0 && state.fill <= 1);
    lastFill = state.fill;
    lastAppear = state.appear;
  }
  assert.deepEqual(statBarState(schedule.landFrame, schedule, fps), { appear: 1, fill: 1 });
  assert.deepEqual(statBarState(schedule.landFrame + 30, schedule, fps), { appear: 1, fill: 1 });
});

test("柱状数值滚动：从 0 数到目标值，落定后与旧版逐字一致；小数位保留", () => {
  assert.equal(formatBarCount(32, 0), "0");
  assert.equal(formatBarCount(32, 0.5), "16");
  assert.equal(formatBarCount(32, 1), "32");
  assert.equal(formatBarCount(62.4, 0), "0.0");
  assert.equal(formatBarCount(62.4, 0.5), "31.2");
  assert.equal(formatBarCount(62.4, 1), "62.4");
  // 越界进度被夹住
  assert.equal(formatBarCount(9, -1), "0");
  assert.equal(formatBarCount(9, 9), "9");
  // 非有限值不产出 NaN
  assert.equal(formatBarCount(Number.NaN, 0.5), "");
});

test("峰值辉光：填充为 0 时没有光，落定后保留一圈静态柔光，宽度随画幅缩放", () => {
  assert.equal(peakGlowRadius(0, 1080), 0);
  const mid = peakGlowRadius(0.5, 1080);
  const done = peakGlowRadius(1, 1080);
  assert.ok(mid > 0 && mid < done);
  assert.equal(done, Math.round(1080 * 0.016));
  assert.ok(peakGlowRadius(1, 1920) > done);
  // 越界夹住
  assert.equal(peakGlowRadius(-2, 1080), 0);
  assert.equal(peakGlowRadius(3, 1080), done);
});

test("自适应时间表：完整卡片与默认节奏一致；长场景保持默认节奏、四根在场景尾前很早就落定", () => {
  // 8 秒完整卡片（192 帧）：预算足够，与默认节奏逐项一致
  const normal = fitStatBarSchedules(4, fps, 0, 8 * fps);
  for (let i = 0; i < 4; i++) assert.deepEqual(normal[i], statBarSchedule(i, fps, 0));
  // 不传时长同样回退默认节奏
  assert.deepEqual(fitStatBarSchedules(4, fps, 0), normal);
  assert.deepEqual(fitStatBarSchedules(4, fps, 0, undefined), normal);
  // 6 根在 8 秒里也放得下默认节奏（1.25 + 5×0.2 + 0.1 + 0.58 = 2.93s）：节奏不变
  const six = fitStatBarSchedules(6, fps, 0, 8 * fps);
  for (let i = 0; i < 6; i++) assert.deepEqual(six[i], statBarSchedule(i, fps, 0));
  // 长场景（108 / 192 帧）也按默认节奏走，不提前抢跑、不被压缩；四根在 2.5 秒（60 帧）内全部落定
  for (const total of [108, 8 * fps]) {
    const long = fitStatBarSchedules(4, fps, 0, total);
    for (let i = 0; i < 4; i++) assert.deepEqual(long[i], statBarSchedule(i, fps, 0));
    assert.ok(long[3]!.landFrame <= 60, `长场景四根落定 ${long[3]!.landFrame}`);
    assert.ok(long[3]!.landFrame <= total - 1 - Math.floor(total * 0.25));
  }
  // 2.4 秒（72 帧）反而不算「长」：默认节奏最后一根在 59 帧落定、超出 70% 预算（50 帧），
  // 会被压到 50 帧落定（单根填充 10 帧 ≈0.42s、错峰 3 帧），仍远早于场景尾（71 帧）且节奏明显
  const s72 = fitStatBarSchedules(4, fps, 0, 72);
  assert.equal(s72[3]!.landFrame, 50);
  assert.equal(s72[0]!.fillFrames, 10);
  assert.equal(s72[3]!.labelFrame - s72[0]!.labelFrame, 9);
  assert.ok(s72[3]!.landFrame <= 71 - Math.floor(72 * 0.25));
});

test("自适应时间表：对 n=2..6 与各种总帧数，最后一根落定永远不超过场景尾帧 total-1", () => {
  const totals = [12, 19, 24, 29, 36, 72, 108];
  for (let n = 2; n <= 6; n++) {
    for (const total of totals) {
      const schedules = fitStatBarSchedules(n, fps, 0, total);
      assert.equal(schedules.length, n, `n=${n} total=${total}`);
      const lastFrame = total - 1;
      for (let i = 0; i < n; i++) {
        const s = schedules[i]!;
        // 每个时刻都落在场景内；填充至少 1 帧；标签先于 / 同帧于填充；标签入场至少 1 帧
        for (const key of ["labelFrame", "fillStart", "landFrame"] as const) {
          assert.ok(
            Number.isInteger(s[key]) && s[key] >= 0 && s[key] <= lastFrame,
            `n=${n} total=${total} ${key}=${s[key]}`,
          );
        }
        assert.ok(s.fillFrames >= 1, `n=${n} total=${total} 第 ${i} 根 fillFrames=${s.fillFrames}`);
        assert.ok(s.fillStart >= s.labelFrame, `n=${n} total=${total} 第 ${i} 根 fillStart 早于标签`);
        assert.ok(s.landFrame >= s.fillStart + s.fillFrames, `n=${n} total=${total} 第 ${i} 根落定早于填满`);
        assert.ok(
          s.landFrame >= s.labelFrame + (s.appearFrames ?? 1),
          `n=${n} total=${total} 第 ${i} 根落定时标签未到位`,
        );
        // 落定帧即完全填满
        assert.deepEqual(statBarState(s.landFrame, s, fps), { appear: 1, fill: 1 });
        if (i > 0) assert.ok(s.labelFrame >= schedules[i - 1]!.labelFrame, "标签时序不得倒序");
      }
      // 最后一根落定帧就是整组的落定帧
      assert.ok(
        schedules[n - 1]!.landFrame <= lastFrame,
        `n=${n} total=${total} lastLand=${schedules[n - 1]!.landFrame}`,
      );
    }
  }
  // 旧复现用例：fitStatBarSchedules(6,24,0,36) 旧版 lastLand=41；4 根/36 旧版 39；total=29 旧版 41
  assert.ok(fitStatBarSchedules(6, fps, 0, 36)[5]!.landFrame <= 35);
  assert.ok(fitStatBarSchedules(4, fps, 0, 36)[3]!.landFrame <= 35);
  assert.ok(fitStatBarSchedules(4, fps, 0, 29)[3]!.landFrame <= 28);
  assert.deepEqual(fitStatBarSchedules(0, fps, 0, 48), []);
  assert.deepEqual(
    fitStatBarSchedules(4, fps, 0, 0),
    [0, 1, 2, 3].map((i) => statBarSchedule(i, fps, 0)),
  );
});

test("自适应时间表：剩余时长 ≥ 54 帧（2.25 秒）的分镜守住「剩余时长的前 70%」预算，且不抢在大数字落定之前开始填充", () => {
  for (const [n, total] of [
    [4, 54],
    [4, 60],
    [4, 72],
    [4, 108],
    [6, 54],
    [6, 60],
    [6, 72],
    [6, 108],
    [2, 54],
    [3, 66],
  ] as const) {
    const schedules = fitStatBarSchedules(n, fps, 0, total);
    assert.equal(schedules.length, n);
    const last = schedules[n - 1]!;
    const softEnd = Math.floor(total * 0.7);
    assert.ok(last.landFrame <= softEnd, `n=${n} total=${total} 未在 70% 预算内落定: ${last.landFrame} > ${softEnd}`);
    for (let i = 0; i < n; i++) {
      const s = schedules[i]!;
      // 大数字在 start+4 ~ start+28 滚动；柱子不得在大数字落定前开始填充（允许 start+26 起的 2 帧缓冲）
      assert.ok(s.fillStart >= 26, `fillStart ${s.fillStart} 抢在大数字前面`);
      // 仍逐根错开（至少 1 帧错峰）
      if (i > 0) assert.ok(s.labelFrame > schedules[i - 1]!.labelFrame, `n=${n} total=${total} 压缩后未逐根错峰`);
    }
  }
  // 2.4 秒场景（72 帧）四根：默认填充 14 帧、错峰 5 帧，只把起始等待压到「大数字刚落」的 30 帧，保留明显错峰与流畅填充
  const s72 = fitStatBarSchedules(4, fps, 0, 72);
  assert.deepEqual(
    s72.map((s) => [s.labelFrame, s.fillStart, s.fillFrames, s.landFrame]),
    [
      [30, 31, 10, 41],
      [33, 34, 10, 44],
      [36, 37, 10, 47],
      [39, 40, 10, 50],
    ],
  );
  // 8 秒完整卡 6 根逐个落定远早于场景尾（最后落定 70 帧，场景 192 帧），留 60% 以上静止时间
  const six = fitStatBarSchedules(6, fps, 0, 8 * fps);
  assert.ok(six[5]!.landFrame <= 72, `8 秒 6 根落定 ${six[5]!.landFrame}`);
});

test("自适应时间表：1.5~2 秒的短分镜（36/48 帧）仍等大数字落定、仍逐根错开，宁可收在场景尾也不全体同帧冒出", () => {
  // 1.5 秒（36 帧）四根：默认起点 30 帧不动，错峰 1 帧、填充 1 帧，四根依次在 32/33/34/35 落定，不越过 35
  const s36 = fitStatBarSchedules(4, fps, 0, 36);
  assert.deepEqual(
    s36.map((s) => [s.labelFrame, s.fillStart, s.fillFrames, s.landFrame]),
    [
      [30, 31, 1, 32],
      [31, 32, 1, 33],
      [32, 33, 1, 34],
      [33, 34, 1, 35],
    ],
  );
  // 2.0 秒（48 帧）四根：错峰 3 帧、填 7 帧（≈0.29s），四根在 38/41/44/47 落定——都留出了错峰与可读的填充时长
  const s48 = fitStatBarSchedules(4, fps, 0, 48);
  assert.deepEqual(
    s48.map((s) => [s.labelFrame, s.fillStart, s.fillFrames, s.landFrame]),
    [
      [30, 31, 7, 38],
      [33, 34, 7, 41],
      [36, 37, 7, 44],
      [39, 40, 7, 47],
    ],
  );
  assert.ok(s48[0]!.fillFrames >= 7 && s48[3]!.labelFrame - s48[0]!.labelFrame === 9);
  // 两秒以内四根都等到大数字落定（fillStart ≥ 26）之后才填充
  for (const total of [36, 48]) {
    for (const s of fitStatBarSchedules(4, fps, 0, total)) assert.ok(s.fillStart >= 26, `fillStart ${s.fillStart}`);
  }
});

test("大数字滚动窗口：不传对齐时刻时与旧版逐帧一致（start+4 ~ start+28）", () => {
  assert.deepEqual(statValueWindow(start, fps), { startFrame: start + 4, endFrame: start + 28, aligned: false });
  // 非法值同样回落旧版，不产出畸形窗口
  for (const bad of [undefined, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    const w = statValueWindow(start, fps, bad);
    assert.equal(w.aligned, false, `valueAtSec=${String(bad)} 应回落旧版`);
    assert.equal(w.endFrame - w.startFrame, 24);
  }
});

test("大数字滚动窗口：传了念完时刻就落在该时刻前 1 帧，滚动最长 24 帧", () => {
  // 透明层：板子第 2 秒上屏（start=48），数字 4.64s 念完 → 对齐终值落点 4.625s（少 1 帧）
  const w = statValueWindow(48, 24, 4.64);
  assert.equal(w.aligned, true);
  assert.equal(w.endFrame, Math.round(4.64 * 24) - 1);
  assert.equal(w.endFrame - w.startFrame, 24);
  assert.ok(w.startFrame >= 48 + 4);
  // 念完得很晚（24 秒）：同样只滚 24 帧，滚动窗口跟着后移而不是拉长
  const late = statValueWindow(0, 24, 24);
  assert.equal(late.endFrame, Math.round(24 * 24) - 1);
  assert.equal(late.endFrame - late.startFrame, 24);
  // 段落分镜：场景内 0.5s 就念完（start=0）→ 窗口整体落在 0.5s 之前，而不是场景一开始就滚
  const scene = statValueWindow(0, 24, 0.5);
  assert.equal(scene.aligned, true);
  assert.equal(scene.endFrame, 11);
  assert.equal(scene.startFrame, Math.max(4, 11 - 24));
  assert.ok(scene.startFrame < scene.endFrame);
});

test("大数字滚动窗口：念完得比板子入场还早（来不及对齐）时退回旧版固定节奏", () => {
  // 板子 2 秒才上屏，数字 1 秒就念完了
  const tooEarly = statValueWindow(48, 24, 1);
  assert.equal(tooEarly.aligned, false);
  assert.equal(tooEarly.startFrame, 48 + 4);
  assert.equal(tooEarly.endFrame, 48 + 28);
  // 恰好只够 1 帧滚动也算来不及：至少留 2 帧从 0 数到终值
  const oneFrame = statValueWindow(48, 24, (48 + 4 + 1) / 24);
  assert.equal(oneFrame.aligned, false);
});

test("大数字滚动窗口：台词落点超出片段长度时不越界，提前在片尾前落定", () => {
  // 段落分镜只有 2 秒（48 帧），数字要到 5 秒才念完（比如跨场后续才来）：落点钉在最后一帧
  const clipped = statValueWindow(0, 24, 5, 48);
  assert.equal(clipped.aligned, true);
  assert.equal(clipped.endFrame, 47);
  assert.ok(clipped.startFrame >= 4 && clipped.startFrame < clipped.endFrame);
  // 充足时长时 totalFrames 不改变结果（与不传一致）
  assert.deepEqual(statValueWindow(48, 24, 4.64, 240), statValueWindow(48, 24, 4.64));
  // 非法 totalFrames 忽略
  assert.deepEqual(statValueWindow(48, 24, 4.64, Number.NaN), statValueWindow(48, 24, 4.64));
});

test("大数字对齐后柱子不抢在数字前面：滚动窗口终点之后的 2 帧内仍不动", () => {
  const window = statValueWindow(start, fps, 4.64);
  const contentStart = Math.max(start, window.endFrame + 2 - Math.round(kit.STAT_BAR_FIRST_DELAY_SEC * fps));
  const bars = fitStatBarSchedules(4, fps, contentStart, 200, undefined);
  assert.ok(bars[0]!.labelFrame >= window.endFrame, "第一根柱子不得早于大数字落定");
  for (const bar of bars) assert.ok(bar.landFrame <= 199);
});

test("自适应时间表：叠加层按绝对帧起点计算剩余时长（budget = total - startFrame），绝不越过段落尾", () => {
  // 段落总长 72 帧，卡片在第 24 帧才上屏：剩余 48 帧。旧实现按 start+0.7*total=74 超出场景尾 71；
  // 新实现只能占用 48 帧（2 秒）：等大数字落定后逐根错开，最晚 71 帧落定，任何时刻都不越过 71。
  const overlay = fitStatBarSchedules(4, fps, 24, 72);
  assert.ok(overlay[0]!.fillStart >= 24 + 26, `overlay 首根抢跑：${overlay[0]!.fillStart}`);
  for (const s of overlay) {
    assert.ok(s.labelFrame >= 24 && s.landFrame <= 71, `越界：${JSON.stringify(s)}`);
  }
  assert.deepEqual(
    overlay.map((s) => s.landFrame),
    [62, 65, 68, 71],
  );
  for (let i = 1; i < overlay.length; i++)
    assert.ok(overlay[i]!.labelFrame > overlay[i - 1]!.labelFrame, "overlay 仍逐根错峰");
  // 剩余时长足够的叠加卡：段落 120 帧、卡片第 40 帧上屏（剩余 80 帧）与段落 108、起点 48（剩余 60 帧）
  // 都在 70% 预算内落定：软终点 = start + floor((total - start) * 0.7)
  for (const [total, start] of [
    [120, 40],
    [108, 48],
    [180, 60],
  ] as const) {
    const fitted = fitStatBarSchedules(4, fps, start, total);
    const softEnd = start + Math.floor((total - start) * 0.7);
    assert.ok(
      fitted[3]!.landFrame <= softEnd,
      `overlay(${start},${total}) lastLand=${fitted[3]!.landFrame} > ${softEnd}`,
    );
    for (const s of fitted) assert.ok(s.labelFrame >= start && s.landFrame <= total - 1);
  }
  // 正常长度的叠加卡（段落 180 帧，卡片第 60 帧上屏）：剩余 120 帧足够默认节奏，按默认走
  const roomy = fitStatBarSchedules(4, fps, 60, 180);
  for (let i = 0; i < 4; i++) assert.deepEqual(roomy[i], statBarSchedule(i, fps, 60));
  // 起点已在片尾 / 更晚：不产生越界帧
  for (const [n, total, start] of [
    [4, 36, 36],
    [4, 36, 40],
    [6, 24, 23],
    [2, 12, 11],
  ] as const) {
    const pinned = fitStatBarSchedules(n, fps, start, total);
    for (const s of pinned) {
      assert.ok(s.landFrame <= total - 1, `钉尾越界：${JSON.stringify(s)}`);
      assert.ok(s.labelFrame <= total - 1 && s.fillStart <= total - 1);
      assert.ok(s.landFrame >= 0 && s.labelFrame >= 0 && s.fillStart >= 0);
    }
  }
  // 极端超短（8 帧 / 12 帧 / 19 帧 / 24 帧）：连大数字落定都等不到，也必须收在场景尾内，不产出 0 或负时长
  for (const total of [8, 12, 19, 24]) {
    const tiny = fitStatBarSchedules(4, fps, 0, total);
    for (const s of tiny) {
      assert.ok(s.fillFrames >= 1);
      assert.ok(s.landFrame >= s.fillStart + s.fillFrames);
      assert.ok(s.landFrame <= total - 1, `tiny total=${total}: ${JSON.stringify(s)}`);
    }
  }
});
