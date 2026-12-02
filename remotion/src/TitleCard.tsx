import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { wrapTitle } from "./text";

export type TitleCardProps = {
  title: string;
  subtitle?: string;
  label?: string;
  accent?: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

export const TitleCard: React.FC<TitleCardProps> = ({ title, subtitle, label, accent = "#ff5a3c" }) => {
  const frame = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();

  const fontSize = Math.round(width * 0.092);
  // 两侧各留 9% 边距，中文字宽约等于字号，按可用宽度算每行字数
  const available = width * 0.82;
  const lines = wrapTitle(title, Math.max(6, Math.floor(available / (fontSize * 1.02))));

  const titleSize = fontSize * (lines.length >= 4 ? 0.72 : lines.length === 3 ? 0.82 : 1);
  const lineHeight = 1.24;
  const titleHeight = lines.length * titleSize * lineHeight;

  /*
   * 入场节奏按时长自适应：只占前一半，剩余留白，时长越长节奏越慢。
   */
  const entrance = Math.max(10, Math.round(durationInFrames * 0.5));
  const lineIn = Math.max(10, Math.round(entrance * 0.55));
  const lineStep = Math.max(1, Math.round(entrance * 0.1));
  const accentDelay = Math.round(entrance * 0.6);
  const accentIn = Math.max(8, Math.round(entrance * 0.3));
  const subtitleDelay = Math.round(entrance * 0.72);
  const subtitleIn = Math.max(8, Math.round(entrance * 0.28));

  const fadeIn = spring({ frame, fps, config: { damping: 200 }, durationInFrames: Math.round(entrance * 0.6) });
  const accentGrow = spring({ frame: frame - accentDelay, fps, config: { damping: 200 }, durationInFrames: accentIn });
  const subtitleSpring = spring({
    frame: frame - subtitleDelay,
    fps,
    config: { damping: 200 },
    durationInFrames: subtitleIn,
  });

  // 整段轻微推近，避免画面"死"在最后一帧
  const scale = interpolate(frame, [0, durationInFrames], [1, 1.025], { extrapolateRight: "clamp" });
  const progress = interpolate(frame, [0, durationInFrames], [0, 1], { extrapolateRight: "clamp" });

  /*
   * 超大字号的水印：取标题首字放大到近乎撑满画幅，压到极低透明度。
   *
   * 早先片头只有两行字加一根短横线，1080×1920 的画布上下各空掉三分之一，
   * 整屏像一张没排完的海报。加一个巨大的半透明汉字当背景层，画面立刻有了
   * 纵深和记忆点，成本却几乎为零 —— 观众不会去读它，只会感到「后面有东西」。
   *
   * 取首字而不是整句：整句放大后笔画会糊成一片灰，首字是一个可辨认的形状，
   * 又天然和标题同源，不会跑题。
   */
  const watermark = [...(title || "")][0] ?? "";

  return (
    <AbsoluteFill style={{ backgroundColor: "#080b12", fontFamily: FONT }}>
      <AbsoluteFill style={{ background: "linear-gradient(165deg, #080b12 0%, #101828 55%, #080b12 100%)" }} />
      <AbsoluteFill style={{ background: `radial-gradient(circle at 50% 36%, ${accent}26 0%, transparent 58%)` }} />

      {/* 斜向光带：给纯色底一层方向感，随进度缓慢横扫 */}
      <AbsoluteFill
        style={{
          background: `linear-gradient(102deg, transparent 34%, ${accent}14 47%, transparent 60%)`,
          transform: `translateX(${(progress - 0.5) * width * 0.1}px)`,
        }}
      />

      {watermark ? (
        <div
          style={{
            /*
             * 靠右上角摆，不压标题。
             * 居中的话字心和左侧标题区正好叠上，正文要跟一块灰影抢读数。
             */
            position: "absolute",
            top: "26%",
            right: `-${Math.round(width * 0.06)}px`,
            /*
             * 0.92 倍画幅宽时，单字的笔画被放大到只剩几个色块，认不出是什么字，
             * 看着像画面脏了一块。收到 0.56 才能一眼看出是个字，又明显在背景层。
             */
            fontSize: Math.round(width * 0.56),
            fontWeight: 900,
            lineHeight: 1,
            color: "#ffffff",
            opacity: 0.055,
            letterSpacing: "-0.04em",
            transform: `translateY(${(progress - 0.5) * -height * 0.015}px)`,
            whiteSpace: "nowrap",
            userSelect: "none",
          }}
        >
          {watermark}
        </div>
      ) : null}

      <AbsoluteFill
        style={{
          opacity: 0.05,
          backgroundImage: "linear-gradient(rgba(255,255,255,0.6) 1px, transparent 1px)",
          backgroundSize: `100% ${Math.round(height * 0.062)}px`,
        }}
      />
      <AbsoluteFill
        style={{ boxShadow: `inset 0 0 ${Math.round(width * 0.28)}px ${Math.round(width * 0.1)}px rgba(0,0,0,0.8)` }}
      />

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center",
          padding: `0 ${Math.round(width * 0.09)}px`,
          transform: `scale(${scale})`,
        }}
      >
        <div style={{ width: "100%", display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
          {label ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: Math.round(width * 0.018),
                opacity: fadeIn,
                marginBottom: Math.round(width * 0.038),
              }}
            >
              <div
                style={{ width: Math.round(width * 0.012), height: Math.round(width * 0.012), backgroundColor: accent }}
              />
              <span
                style={{
                  color: "rgba(255,255,255,0.62)",
                  fontSize: Math.round(width * 0.026),
                  letterSpacing: "0.22em",
                  fontWeight: 500,
                }}
              >
                {label}
              </span>
            </div>
          ) : null}

          <div style={{ height: titleHeight }}>
            {lines.map((line, index) => {
              const enter = spring({
                frame: frame - Math.round(entrance * 0.15) - index * lineStep,
                fps,
                config: { damping: 200, stiffness: 130 },
                durationInFrames: lineIn,
              });

              return (
                <div
                  key={`${line}-${index}`}
                  style={{
                    color: "#ffffff",
                    fontSize: titleSize,
                    fontWeight: 800,
                    lineHeight,
                    letterSpacing: "-0.02em",
                    whiteSpace: "nowrap",
                    opacity: enter,
                    transform: `translateY(${(1 - enter) * titleSize * 0.42}px)`,
                  }}
                >
                  {line}
                </div>
              );
            })}
          </div>

          <div
            style={{
              height: Math.max(3, Math.round(width * 0.006)),
              width: Math.round(width * 0.14) * accentGrow,
              backgroundColor: accent,
              marginTop: Math.round(width * 0.038),
              borderRadius: 99,
            }}
          />

          {subtitle ? (
            <div
              style={{
                marginTop: Math.round(width * 0.034),
                color: "rgba(255,255,255,0.72)",
                fontSize: Math.round(width * 0.036),
                fontWeight: 400,
                lineHeight: 1.55,
                opacity: subtitleSpring,
                transform: `translateY(${(1 - subtitleSpring) * 16}px)`,
                maxWidth: "92%",
              }}
            >
              {subtitle}
            </div>
          ) : null}
        </div>
      </AbsoluteFill>

      {/* 底部进度线，暗示"这只是开场" */}
      <div
        style={{
          position: "absolute",
          left: Math.round(width * 0.09),
          right: Math.round(width * 0.09),
          bottom: Math.round(height * 0.1),
          height: 2,
          backgroundColor: "rgba(255,255,255,0.12)",
        }}
      >
        <div style={{ width: `${progress * 100}%`, height: "100%", backgroundColor: accent, opacity: 0.9 }} />
      </div>
    </AbsoluteFill>
  );
};
