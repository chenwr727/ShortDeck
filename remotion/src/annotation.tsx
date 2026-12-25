import type { CSSProperties } from "react";
import {
  annotationPadding,
  annotationStrokeWidth,
  handCirclePath,
  handStrikePath,
  normalizeAnnotation,
  type AnnotationKind,
} from "./annotation-kit";
import { PAPER_BACKDROP } from "./theme-kit";

export type { AnnotationKind } from "./annotation-kit";
export {
  ANNOTATION_DRAW_SEC,
  ANNOTATION_KINDS,
  annotationDrawFrames,
  annotationProgress,
  annotationStrokeWidth,
  annotationTiming,
  handCirclePath,
  handStrikePath,
  normalizeAnnotation,
  parseAnnotation,
  resolveAnnotation,
} from "./annotation-kit";

/**
 * 手绘标注层的几何输入：
 * - box：强调词在当前行里被量出的外框（相对行容器左上角，单位 px）；
 * - fontSize：题字字号，用来定笔触粗细与外扩留白；
 * - progress：0..1 的落笔进度，由调用方按帧算好（见 annotationProgress）；
 * - seed：同一场景内稳定，决定手绘抖动 / 圈注起笔角度 / 删除线起伏。
 */
export type HandAnnotationProps = {
  /** 允许传外部 / 配置里的原始写法（如 " STRIKE "）；组件入口统一 normalizeAnnotation */
  kind: AnnotationKind | string;
  box: { x: number; y: number; width: number; height: number };
  fontSize: number;
  progress: number;
  color: string;
  seed?: number;
  /** 额外整体透明度上限（默认 1） */
  opacity?: number;
};

/**
 * 手绘标注层：圈注或删除线，覆盖在文字上方的一层绝对定位 SVG。
 * 用一条带种子的平滑路径 + pathLength = 1 的 dashoffset 逐帧画出，圆头笔触；落定后不再变化。
 * - circle：包住整个强调词的一圈手写椭圆，首尾略过冲；
 * - strike：从字行中部斜划过去的一笔删除线。
 * 强调线（underline）仍走 TitleLines 里的旧 MarkerStroke，保证老画面逐像素不变。
 */
export const HandAnnotation: React.FC<HandAnnotationProps> = ({
  kind,
  box,
  fontSize,
  progress,
  color,
  seed = 1,
  opacity = 1,
}) => {
  const normalized = normalizeAnnotation(kind);
  if (progress <= 0 || normalized === "underline") return null;
  const stroke = annotationStrokeWidth(normalized, fontSize);
  const pad = annotationPadding(normalized, fontSize);
  const visible = Math.max(0.001, Math.min(1, progress));
  // 相对强调词外框外扩，给笔触与手抖留出呼吸空间；外扩后仍在行容器内（SVG overflow visible 兜底）
  const left = box.x - pad.padX;
  const top = box.y - pad.padY;
  const width = Math.max(12, box.width + pad.padX * 2);
  const height = Math.max(12, box.height + pad.padY * 2);
  const d =
    normalized === "circle" ? handCirclePath(width, height, stroke, seed) : handStrikePath(width, height, stroke, seed);
  const style: CSSProperties = {
    position: "absolute",
    left,
    top,
    width,
    height,
    overflow: "visible",
    pointerEvents: "none",
    opacity: opacity * Math.min(1, progress * 2.2),
  };

  return (
    <svg aria-hidden viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" style={style}>
      <path
        d={d}
        pathLength={1}
        fill="none"
        stroke={color}
        // 不用 vector-effect：它会让 dash 单位回到屏幕像素、pathLength = 1 失效，画出来变成虚线
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray="1 1"
        strokeDashoffset={1 - visible}
        // 与 theme-kit 的纸感对比度校准共用同一个不透明度（PAPER_BACKDROP.strokeAlpha）；深色卡上同为满色相，无影响
        style={{ opacity: PAPER_BACKDROP.strokeAlpha }}
      />
    </svg>
  );
};
