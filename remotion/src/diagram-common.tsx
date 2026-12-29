/**
 * 图示卡（漏斗 / 金字塔 / 循环 / 矩阵）的公共类型与纯函数。
 *
 * 四种卡的视觉结构各不相同（逐级收窄 / 逐级变宽 / 绕圈 / 四格），但数据形状相同：
 * 一组有序节点，每个节点有名字（label）和可选说明（text）。节点按旁白出现的时刻用
 * diagramAt（相对本卡上屏的秒数）逐条点亮，没定位到就按固定节奏铺开。
 * 这里只放无状态逻辑，出入场外壳由各组件自己套 OverlayPlate / CardBackdrop。
 */
export type DiagramNode = {
  label: string;
  text?: string;
  /** 台词出处，仅后端定位用，渲染时看 diagramAt */
  quote?: string;
};

/** 四种图示卡共享的 props（各组件各自声明完整 props，这里只做约定） */
export type DiagramCardProps = {
  title?: string;
  diagram?: DiagramNode[];
  /** 每个节点各自的点亮秒数（相对 startSec）；null/缺省时按固定节奏铺开 */
  diagramAt?: (number | null)[];
  label?: string;
  accent?: string;
  bgImage?: string;
  transparent?: boolean;
  exitSec?: number;
  startSec?: number;
  bare?: boolean;
  animationStyle?: string;
  compact?: boolean;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

export const DIAGRAM_FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

/**
 * 节点点亮帧：有 diagramAt 就按台词锚点（相对 startSec），没定位到的节点从上一个
 * 节点往后补，保证单向不抢跑；一个都没定位到时按固定节奏（前 45% 铺完）铺开。
 */
export function diagramStartFrames(
  count: number,
  at: (number | null)[] | undefined,
  fps: number,
  startAt: number,
  durationInFrames: number,
): number[] {
  const usable = Math.max(24, durationInFrames - startAt);
  const step = Math.max(6, Math.floor((usable * 0.45 - 10) / Math.max(1, count - 1)));
  const timed = Boolean(at?.some((t) => typeof t === "number"));
  const fillGap = Math.max(6, Math.round(step * 0.5));
  let last = 0;
  return Array.from({ length: count }, (_, i) => {
    if (!timed) return startAt + 10 + i * step;
    const t = at?.[i];
    if (typeof t === "number") {
      last = Math.max(last, startAt + Math.round(t * fps));
      return last;
    }
    last = last === 0 ? startAt + 10 : last + fillGap;
    return last;
  });
}

/** 半透明同色系：把 #rrggbb 主色变成指定 alpha 的 rgba；非法值退回主色 */
export function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec((color ?? "").trim());
  const hex = m ? m[1]! : "ff5a3c";
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.min(1, Math.max(0, alpha)).toFixed(3)})`;
}

/**
 * 按内容折行（图示节点的说明文字）：优先在标点 / 空格断，中文按字宽折；
 * 不做省略号，丢字比折行更糟。
 */
export function wrapLabel(text: string, maxChars: number): string[] {
  const chars = Array.from((text ?? "").trim());
  if (chars.length === 0) return [];
  const limit = Math.max(2, Math.floor(maxChars));
  if (chars.length <= limit) return [chars.join("")];
  const lines: string[] = [];
  let line: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    line.push(ch);
    const atPunct = /[，,。！!？?；;：:、]/.test(ch);
    if (line.length >= limit || (atPunct && line.length >= Math.ceil(limit * 0.55))) {
      lines.push(line.join(""));
      line = [];
    }
  }
  if (line.length > 0) lines.push(line.join(""));
  return lines;
}
