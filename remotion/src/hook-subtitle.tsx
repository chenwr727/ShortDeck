import { hookBeat, hookChunks, hookPunch, hookProgress, hookScale, hookTextColour, splitHook } from "./hook-kit";

/**
 * 片头副标题的「钩子第二拍」：
 * 第 0 帧与静态副标题逐像素一致（整句同色、无下划线），随后副标题里的钩子短语
 * （数字 / 对立小句）由白转主色，下方主色细线从左向右划出，把视线钉在冲突上。
 * 不改变布局：钩子短语拆成不可断行的最小块（CJK 单字 / 拉丁单词 / 完整 emoji），
 * 每块各自 inline-block + position:relative，下划线挂在自己块内——副标题折成两行时，
 * 第一行的下划线不会跑到整段的左上角，而是老老实实留在各块正下方；钩子本身不缩放、不位移。
 *
 * 组件不包外层容器，直接返回与原文逐字一致的文本节点（静态时就是一段纯文本），
 * 这样 `hook` 关闭时 DOM 与旧版完全一致，素材页等静态副标题不会因多一层包裹错位。
 */
export type HookSubtitleProps = {
  text: string;
  frame: number;
  fps: number;
  durationInFrames: number;
  accent: string;
  fontSize: number;
  /** 副标题原先的白色透明度，钩子起拍前与它保持一致，封面才不变 */
  baseAlpha?: number;
  /** 为 false 时保持纯静态副标题（第 0 帧到结尾都不变） */
  enabled?: boolean;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
};

export const HookSubtitle: React.FC<HookSubtitleProps> = ({
  text,
  frame,
  fps,
  durationInFrames,
  accent,
  fontSize,
  baseAlpha = 0.86,
  enabled = true,
  animationStyle,
}) => {
  const parts = splitHook(text);
  if (!enabled || !parts.hasHook) return <>{text}</>;

  const beat = hookBeat(fps, durationInFrames, animationStyle);
  const progress = hookProgress(frame, beat);
  const scale = hookScale(frame, beat, animationStyle);
  const punch = hookPunch(frame, beat);
  const thickness = Math.max(2, Math.round(fontSize * 0.09));
  const offset = Math.round(fontSize * 0.16);
  const colour = hookTextColour(progress, accent, baseAlpha);
  // progress 为 0 时输出与旧版完全相同的纯文本节点，保证封面首帧逐字逐像素不变
  if (progress <= 0) return <>{text}</>;

  /*
   * 按块分配进度：每块的权重 = 自身字符数，累计占比把 [0,1] 切成连续区间（空白块只占位、不划线）。
   * 进度扫到哪块，哪块的下划线才按局部进度从左划出；所有块同时推进，整段下划线一起长出来。
   */
  const chunks = hookChunks(parts.hook);
  const total = Math.max(
    1,
    chunks.reduce((sum, chunk) => sum + chunk.weight, 0),
  );
  let passed = 0;
  const pieces = chunks.map((chunk, index) => {
    const from = passed / total;
    passed += chunk.weight;
    const to = passed / total;
    const span = Math.max(1e-6, to - from);
    const local = Math.min(1, Math.max(0, (progress - from) / span));
    const isBlank = chunk.text.trim().length === 0;
    return (
      <span
        key={index}
        data-hook-chunk={isBlank ? "space" : "text"}
        style={{
          position: "relative",
          display: "inline-block",
          // 空白块只占位；文字块用主色，并各带一条自己块内的下划线
          color: colour,
          verticalAlign: "baseline",
          /*
           * 第二拍「一击」：整体从 1 冲到峰值（standard 1.1）再缓出回 1 钉住，
           * 同时主色柔光在起拍瞬间亮起来；空白块不参与缩放和光晕。
           */
          transform: isBlank ? undefined : `scale(${scale.toFixed(4)})`,
          transformOrigin: "center bottom",
          textShadow: isBlank
            ? undefined
            : `0 0 ${Math.round(fontSize * 0.55 * punch)}px ${accent}${Math.round(punch * 170)
                .toString(16)
                .padStart(2, "0")}`,
          willChange: "transform, text-shadow",
        }}
      >
        {chunk.text}
        {!isBlank && chunk.weight > 0 ? (
          <span
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: -offset,
              height: thickness,
              borderRadius: 99,
              backgroundColor: accent,
              transform: `scaleX(${local.toFixed(4)})`,
              transformOrigin: "left center",
              opacity: local > 0 ? 1 : 0,
            }}
          />
        ) : null}
      </span>
    );
  });

  return (
    <>
      {parts.before}
      {pieces}
      {parts.after}
    </>
  );
};
