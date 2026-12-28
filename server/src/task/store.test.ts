import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { QualityReport, TaskState } from "../types.js";
import { loadLatestTask, saveTaskState, taskFile } from "./store.js";

function withDataDir<T>(dir: string, run: () => T): T {
  const previous = process.env.SHORTDECK_DATA_DIR;
  process.env.SHORTDECK_DATA_DIR = dir;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.SHORTDECK_DATA_DIR;
    else process.env.SHORTDECK_DATA_DIR = previous;
  }
}

function stateOf(workspace: string, quality: QualityReport | null): TaskState {
  return {
    id: path.basename(workspace),
    input: "https://example.com/article",
    options: {
      promptSource: "podcast",
      speakers: { main: "小简", guest: "老陈" },
      ttsEngine: "edge",
      voice: "v",
      materialSource: "pixabay",
      width: 1080,
      height: 1920,
      fps: 24,
      ttsSpeed: 1.1,
    },
    workspace,
    status: "completed",
    stages: [{ id: "compose", label: "合成", status: "done" }],
    logs: [],
    transcript: null,
    audio: null,
    material: null,
    cards: null,
    cardPrefs: null,
    result: path.join(workspace, "_output.mp4"),
    quality,
    error: null,
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:00:00.000Z",
  };
}

const REPORT: QualityReport = {
  checkedAt: "2026-12-28T00:00:00.000Z",
  status: "warn",
  probe: { durationSec: 61, width: 1080, height: 1920, videoCodec: "h264", audioCodec: "aac", fps: "24" },
  plannedDurationSec: 60,
  checks: [{ id: "duration", status: "warn", detail: "偏差 1s" }],
  counts: { pass: 0, warn: 1, fail: 0 },
};

test("成片验收报告随任务快照落盘，重启后原样读回", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aisv-store-"));
  try {
    const workspace = path.join(dataDir, "workspaces", "20261228-120000");
    fs.mkdirSync(workspace, { recursive: true });
    const state = stateOf(workspace, REPORT);
    withDataDir(dataDir, () => {
      saveTaskState(state);
      const loaded = loadLatestTask();
      assert.ok(loaded);
      assert.equal(loaded.quality?.status, "warn");
      assert.equal(loaded.quality?.counts.warn, 1);
      assert.equal(loaded.quality?.checks[0]?.id, "duration");
      assert.equal(loaded.result, state.result);
    });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("旧任务没有 quality 字段读出 null；损坏的 quality 也归一为 null", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aisv-store-"));
  try {
    const workspace = path.join(dataDir, "workspaces", "20261228-120001");
    fs.mkdirSync(workspace, { recursive: true });
    withDataDir(dataDir, () => {
      saveTaskState(stateOf(workspace, null));
      const raw = JSON.parse(fs.readFileSync(taskFile(workspace), "utf-8")) as Record<string, unknown>;
      delete raw.quality;
      fs.writeFileSync(taskFile(workspace), JSON.stringify(raw), "utf-8");
      assert.equal(loadLatestTask()?.quality, null);

      fs.writeFileSync(taskFile(workspace), JSON.stringify({ ...raw, quality: "broken" }), "utf-8");
      assert.equal(loadLatestTask()?.quality, null);
    });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
