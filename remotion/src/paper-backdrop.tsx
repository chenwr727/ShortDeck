import { AbsoluteFill, useVideoConfig } from "remotion";
import { PAPER_BACKDROP, PAPER_GRAIN_URI, paperPalette, rgbaFromHex } from "./theme-kit";

export type PaperBackdropProps = {
  accent: string;
  /** 可选水印字/词：取首字以淡墨压在右下角，和深色底的巨字水印呼应 */
  watermark?: string;
};

/**
 * 浅色纸感底（替代 StageBackdrop 的深色光晕）：暖米白渐变 + 信纸横线 + 左侧页边线 + 极淡的纸纹颗粒。
 * 全部静态 CSS / 内联 SVG，不随帧变化；深色卡片一律不用它。
 */
export const PaperBackdrop: React.FC<PaperBackdropProps> = ({ accent, watermark }) => {
  const { width, height } = useVideoConfig();
  const paper = paperPalette(accent);
  const mark = watermark ? (Array.from(watermark.trim())[0] ?? "") : "";

  // 信纸横线：行距随画幅走（1080 宽约 82px），极淡的墨棕，只铺在页边线右侧的书写区
  const gap = Math.max(24, Math.round(width * 0.075));
  const marginX = Math.round(width * 0.062);
  // 叠层不透明度全部读 theme-kit 的 PAPER_BACKDROP：对比度校准（paperWorstCaseBackground）用的是同一组常量，
  // 改这里的不透明度就等于改最暗有效底色，改完必须重跑 theme-kit.test.ts 的对比度断言。
  const ruleLine = rgbaFromHex(paper.inkSoft, PAPER_BACKDROP.rule);
  // 一条横线占满一个 gap 周期：前 gap-1 透明、最后 1px 是淡墨线，周期外再回到透明（不能停在墨色上否则整块铺灰）
  const rule = `linear-gradient(to bottom, transparent 0px, transparent ${gap - 1}px, ${ruleLine} ${gap - 1}px, ${ruleLine} ${gap}px, transparent ${gap}px)`;

  return (
    <AbsoluteFill style={{ backgroundColor: paper.base, overflow: "hidden" }}>
      {/* 纸张底色：左上受光最亮，右下泛黄略深 */}
      <AbsoluteFill
        style={{
          background: `linear-gradient(160deg, ${paper.top} 0%, ${paper.base} 48%, ${paper.bottom} 100%)`,
        }}
      />
      {/* 主色的暖调落影：只用极低透明度，纸不会变成彩色底 */}
      <AbsoluteFill
        style={{
          background: `radial-gradient(ellipse 78% 58% at 24% 16%, ${rgbaFromHex(paper.accent, PAPER_BACKDROP.tintTop)} 0%, transparent 68%)`,
        }}
      />
      <AbsoluteFill
        style={{
          background: `radial-gradient(ellipse 70% 52% at 88% 92%, ${rgbaFromHex(paper.accent, PAPER_BACKDROP.tintBottom)} 0%, transparent 70%)`,
        }}
      />
      {/* 信纸横线 */}
      <AbsoluteFill
        style={{
          left: marginX + Math.round(width * 0.022),
          right: 0,
          top: Math.round(height * 0.05),
          width: "auto",
          height: "auto",
          backgroundImage: rule,
          backgroundSize: `100% ${gap}px`,
          backgroundRepeat: "repeat-y",
        }}
      />
      {/* 左侧页边线：一道主色淡线 + 一道更细的伴线，像稿纸的装订线 */}
      <div
        style={{
          position: "absolute",
          left: marginX,
          top: 0,
          bottom: 0,
          width: Math.max(1, Math.round(width * 0.0022)),
          backgroundColor: paper.marginLine,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: marginX - Math.round(width * 0.012),
          top: 0,
          bottom: 0,
          width: Math.max(1, Math.round(width * 0.001)),
          backgroundColor: rgbaFromHex(paper.inkSoft, PAPER_BACKDROP.rule * 2),
        }}
      />
      {/* 纸张颗粒：内联 SVG 噪声，柔光叠加，只添纹理不压暗 */}
      <AbsoluteFill
        style={{
          backgroundImage: `url("${PAPER_GRAIN_URI}")`,
          backgroundSize: "260px 260px",
          opacity: PAPER_BACKDROP.grain,
          mixBlendMode: "soft-light",
        }}
      />
      {mark ? (
        <div
          style={{
            position: "absolute",
            right: -Math.round(width * 0.06),
            bottom: -Math.round(width * 0.02),
            fontFamily: '"STZhongsong", "华文中宋", "Songti SC", "SimSun", serif',
            fontSize: Math.round(width * 0.6),
            fontWeight: 700,
            lineHeight: 1,
            color: rgbaFromHex(paper.ink, PAPER_BACKDROP.watermark),
            letterSpacing: "-0.04em",
          }}
        >
          {mark}
        </div>
      ) : null}
      {/* 暖棕暗角：只压一点边，不出现深色光晕 */}
      <AbsoluteFill
        style={{
          boxShadow: `inset 0 0 ${Math.round(width * 0.26)}px ${Math.round(width * 0.08)}px rgba(${PAPER_BACKDROP.vignetteRgb.join(", ")}, ${PAPER_BACKDROP.vignette})`,
        }}
      />
      {/* 顶部一条极窄的装订色带，呼应卡片主色 */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          height: Math.max(2, Math.round(width * 0.006)),
          background: `linear-gradient(90deg, ${paper.accent} 0%, ${rgbaFromHex(paper.accent, 0.28)} 38%, transparent 78%)`,
        }}
      />
    </AbsoluteFill>
  );
};
