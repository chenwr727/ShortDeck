import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { fadeSpring } from "./card-kit";
import { wrapTitle } from "./text";
import type { TitleCardProps } from "./TitleCard";
import { HookSubtitle } from "./hook-subtitle";

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

/** 片头：居中大字 */
export const TitleHero: React.FC<TitleCardProps> = ({
  title,
  subtitle,
  label,
  accent = "#ff5a3c",
  bgImage,
  hook,
  animationStyle,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();

  const fontSize = Math.round(width * 0.108);
  // 两侧各留 12%：居中大字不能伸进平台的右侧图标列
  const available = width * 0.76;
  const lines = wrapTitle(title, Math.max(4, Math.floor(available / (fontSize * 1.02))));
  const titleSize = fontSize * (lines.length >= 4 ? 0.66 : lines.length === 3 ? 0.78 : 1);
  const lineHeight = 1.2;

  const labelIn = fadeSpring(frame, fps, 0, 16, animationStyle);
  const ringIn = fadeSpring(frame, fps, 4, 26, animationStyle);

  return (
    <AbsoluteFill style={{ backgroundColor: "#070a11", fontFamily: FONT }}>
      {bgImage ? (
        <>
          <AbsoluteFill
            style={{
              backgroundImage: `url(${bgImage})`,
              backgroundPosition: "center",
              backgroundSize: "cover",
              filter: "brightness(0.86) saturate(1)",
            }}
          />
          <AbsoluteFill
            style={{
              background: `linear-gradient(180deg, rgba(4,6,10,0.34) 0%, rgba(4,6,10,0.1) 40%, rgba(4,6,10,0.72) 100%), radial-gradient(ellipse 120% 55% at 50% 0%, ${accent}33 0%, transparent 70%)`,
            }}
          />
        </>
      ) : (
        <>
          <AbsoluteFill style={{ background: "linear-gradient(200deg, #1d2a44 0%, #131c30 62%, #0d1422 100%)" }} />
          <AbsoluteFill
            style={{
              background: `radial-gradient(ellipse 120% 55% at 50% -10%, ${accent}55 0%, ${accent}12 42%, transparent 72%)`,
            }}
          />
        </>
      )}
      {bgImage ? null : (
        <AbsoluteFill
          style={{
            opacity: 0.06,
            backgroundImage: `linear-gradient(${accent} 1px, transparent 1px)`,
            backgroundSize: `100% ${Math.round(height * 0.11)}px`,
          }}
        />
      )}
      <AbsoluteFill
        style={{ boxShadow: `inset 0 0 ${Math.round(width * 0.3)}px ${Math.round(width * 0.08)}px rgba(0,0,0,0.45)` }}
      />

      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center",
          padding: `0 ${Math.round(width * 0.12)}px`,
          textAlign: "center",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          {label ? (
            <div
              style={{
                padding: `${Math.round(width * 0.012)}px ${Math.round(width * 0.03)}px`,
                border: `1px solid ${accent}88`,
                borderRadius: 999,
                color: accent,
                fontSize: Math.round(width * 0.026),
                letterSpacing: "0.18em",
                opacity: labelIn,
                transform: `translateY(${(1 - labelIn) * 12}px)`,
                marginBottom: Math.round(width * 0.05),
              }}
            >
              {label}
            </div>
          ) : null}

          <div
            style={{
              width: Math.round(width * 0.1) * ringIn,
              height: Math.max(4, Math.round(width * 0.008)),
              borderRadius: 99,
              backgroundColor: accent,
              marginBottom: Math.round(width * 0.05),
            }}
          />

          {lines.map((line, index) => (
            <div
              key={`${line}-${index}`}
              style={{
                color: "#ffffff",
                fontSize: titleSize,
                fontWeight: 900,
                lineHeight,
                letterSpacing: "-0.03em",
                whiteSpace: "nowrap",
                textShadow: `0 ${Math.round(width * 0.012)}px ${Math.round(width * 0.05)}px rgba(0,0,0,0.6)`,
              }}
            >
              {line}
            </div>
          ))}

          {subtitle ? (
            <div
              style={{
                marginTop: Math.round(width * 0.042),
                color: "rgba(255,255,255,0.84)",
                fontSize: Math.round(width * 0.033),
                letterSpacing: "0.06em",
                textShadow: `0 ${Math.round(width * 0.006)}px ${Math.round(width * 0.03)}px rgba(0,0,0,0.6)`,
              }}
            >
              <HookSubtitle
                text={subtitle}
                frame={frame}
                fps={fps}
                durationInFrames={durationInFrames}
                accent={accent}
                fontSize={Math.round(width * 0.033)}
                baseAlpha={0.84}
                enabled={Boolean(hook)}
                animationStyle={animationStyle}
              />
            </div>
          ) : null}
        </div>
      </AbsoluteFill>

      <div
        style={{
          position: "absolute",
          left: "50%",
          bottom: Math.round(height * 0.09),
          width: Math.round(width * 0.06),
          height: 2,
          marginLeft: -Math.round(width * 0.03),
          backgroundColor: "rgba(255,255,255,0.28)",
        }}
      />
    </AbsoluteFill>
  );
};
