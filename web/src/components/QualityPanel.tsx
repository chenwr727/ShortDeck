import { useState } from "react";
import { useLanguage, useT } from "../i18n";
import type { QualityReport, QualityStatus } from "../types";

const STATUS_LABEL: Record<QualityStatus, "result.qualityPass" | "result.qualityWarn" | "result.qualityFail"> = {
  pass: "result.qualityPass",
  warn: "result.qualityWarn",
  fail: "result.qualityFail",
};

const STATUS_CLASS: Record<QualityStatus, string> = {
  pass: "ok",
  warn: "warn",
  fail: "bad",
};

/** 验收项 id → 中英对照名；未知 id 直接显示原始 id，不丢信息 */
const CHECK_LABEL: Record<string, { zh: string; en: string }> = {
  container: { zh: "容器", en: "Container" },
  "video-stream": { zh: "视频流", en: "Video stream" },
  resolution: { zh: "分辨率", en: "Resolution" },
  fps: { zh: "帧率", en: "Frame rate" },
  "video-codec": { zh: "视频编码", en: "Video codec" },
  "audio-stream": { zh: "音轨", en: "Audio track" },
  "audio-codec": { zh: "音频编码", en: "Audio codec" },
  duration: { zh: "时长", en: "Duration" },
  black: { zh: "黑场", en: "Black frames" },
  volume: { zh: "音量 / 削波", en: "Volume / clipping" },
  silence: { zh: "连续静音", en: "Silence" },
  "missing-cards": { zh: "版式卡", en: "Cards" },
  "fallback-footage": { zh: "实拍兜底", en: "Footage fallback" },
  probe: { zh: "探测", en: "Probe" },
  scan: { zh: "扫描", en: "Scan" },
};

function pct(value: number, total: number): string {
  if (total <= 0) return "0%";
  return `${Math.round((value / total) * 100)}%`;
}

/**
 * 成片验收卡片：展示最后一次验收的结论与各项明细。
 * 只有拿到与当前成片对得上的报告时才渲染（由调用方判断）；没有报告时给出提示。
 */
export function QualityPanel({ report, hasVideo }: { report: QualityReport | null | undefined; hasVideo: boolean }) {
  const t = useT();
  const lang = useLanguage();
  const [open, setOpen] = useState(false);

  if (!hasVideo) return null;

  if (!report) {
    return (
      <section className="quality-panel">
        <div className="quality-head">
          <span className="quality-title">{t("result.qualityTitle")}</span>
          <span className="pill">—</span>
        </div>
        <p className="hint">{t("result.qualityNoReport")}</p>
      </section>
    );
  }

  const total = report.checks.length;
  const passShare = pct(report.counts.pass, total);
  const probe = report.probe;

  return (
    <section className={`quality-panel ${report.status}`}>
      <div className="quality-head">
        <span className="quality-title">{t("result.qualityTitle")}</span>
        <span className={`pill ${STATUS_CLASS[report.status]}`}>{t(STATUS_LABEL[report.status])}</span>
        <span className="quality-counts">
          {t("result.qualityCounts", {
            pass: report.counts.pass,
            warn: report.counts.warn,
            fail: report.counts.fail,
          })}
        </span>
        <button
          className="secondary quality-toggle"
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
        >
          {open ? t("result.qualityLess") : t("result.qualityMore")}
        </button>
      </div>

      {/* 通过率进度条：一眼看出有多少项通过 */}
      <div className="quality-bar" role="img" aria-label={passShare}>
        <span className="quality-bar-pass" style={{ width: `${(report.counts.pass / Math.max(1, total)) * 100}%` }} />
        <span className="quality-bar-warn" style={{ width: `${(report.counts.warn / Math.max(1, total)) * 100}%` }} />
        <span className="quality-bar-fail" style={{ width: `${(report.counts.fail / Math.max(1, total)) * 100}%` }} />
      </div>

      {probe && (
        <p className="hint quality-probe">
          {probe.width}×{probe.height}
          {probe.fps ? ` · ${probe.fps} fps` : ""}
          {probe.videoCodec ? ` · ${probe.videoCodec}` : ""}
          {probe.audioCodec ? ` / ${probe.audioCodec}` : ""}
          {` · ${probe.durationSec.toFixed(1)}s`}
        </p>
      )}

      {open && (
        <ul className="quality-list">
          {report.checks.map((check) => (
            <li key={check.id} className={`quality-item ${check.status}`}>
              <span className={`quality-dot ${check.status}`} aria-hidden="true" />
              <span className="quality-item-name">{CHECK_LABEL[check.id]?.[lang] ?? check.id}</span>
              <span className="quality-item-detail">{check.detail}</span>
            </li>
          ))}
        </ul>
      )}

      <p className="hint quality-note">{t("result.qualityNote")}</p>
    </section>
  );
}
