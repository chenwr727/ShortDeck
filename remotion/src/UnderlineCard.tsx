import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { StageBackdrop, riseIn, springIn } from "./card-kit";
import { mixHex } from "./subtitle-motion";
import { layoutPhrase, underlineEmphasis, wrapPhrase } from "./text";
import { PAPER_BACKDROP, paperPalette, type CardTheme } from "./theme-kit";
import { underlineFront, underlineInkMix, type UnderlineMark } from "./underline-kit";

export type UnderlineCardProps = {
  /** 可选眉题：一句点题的短标题，留空只显示「原文」标签与摘录 */
  title?: string;
  /** 原文摘录（台词里原样摘出的一段话） */
  passage: string;
  /** 要逐字划出的重点短语：必须是 passage 的子串 */
  emphasis?: string;
  /** 重点短语每字念到的时刻（秒，相对场景起点）；缺省时匀速划完 */
  underlineAt?: UnderlineMark[];
  label?: string;
  accent?: string;
  /** 主题：缺省 / dark 保持深色光晕；paper = 浅色纸感（暖米白纸张 + 墨色正文 + 加深后的主色划线） */
  theme?: CardTheme;
  /** 不画自带背景，交给 ParagraphScene 统一铺 StageBackdrop */
  bare?: boolean;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

const SANS = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';
/** 摘录用宋体类衬线，和其余卡片的无衬线大字形成版式对比；Windows / macOS / Linux 各有回退 */
const SERIF = '"STZhongsong", "华文中宋", "Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif';
/** 深色主题的正文墨色（暖白）；纸感主题的正文色走 paperPalette().ink */
const INK = "#f4efe6";

/** 按正文字数选摘录字号：短的更大、长的收小，保证 8~56 字都在安全区内 */
function passageFontRatio(plainLength: number): number {
  if (plainLength <= 18) return 0.08;
  if (plainLength <= 28) return 0.072;
  if (plainLength <= 40) return 0.064;
  if (plainLength <= 50) return 0.057;
  return 0.052;
}

/**
 * 原文划线卡（仅用于全 Remotion 段落分镜）：
 * 摘录以衬线大字排成引文，重点短语逐字划出——旁白念到哪个字，笔尖走到哪、那个字就从墨色转为主色；
 * 全部落定后保持静止。没有词时间时匀速划完，不会整段一起亮。
 */
export const UnderlineCard: React.FC<UnderlineCardProps> = ({
  title = "",
  passage,
  emphasis = "",
  underlineAt,
  label = "原文",
  accent = "#ff5a3c",
  theme = "dark",
  bare = false,
  animationStyle,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();
  const paper = theme === "paper";
  const palette = paper ? paperPalette(accent) : null;
  /** 正文色：深色是暖白，纸感是墨棕 */
  const inkColor = palette ? palette.ink : INK;
  /** 强调色：纸感下用加深过的主色，保证小字号与划线在米白底上够清楚 */
  const accentColor = palette ? palette.accent : accent;

  const source = passage.trim();
  const chars = Array.from(source);
  /*
   * 高亮 / 逐字变色映射（text.ts 的纯函数，单测直接覆盖）：
   * 下标基于原文字符，空白与标点不占「正文字数」；重点短语的序号从 1 连续到 emphasisPlain。
   */
  const emphasisMap = underlineEmphasis(source, emphasis);
  const { start: emphasisStart, end: emphasisEnd, plainBefore: plainBeforeStart } = emphasisMap;
  const { plainAfter, plainTotal, plainCount: emphasisPlain } = emphasisMap;
  const hasEmphasis = emphasisMap.has;

  const fontSize = Math.round(width * passageFontRatio(plainTotal));
  const available = width * 0.8;
  const perLine = Math.max(6, Math.floor(available / (fontSize * 1.04)));
  const lines = wrapPhrase(source, perLine);
  const lineHeight = 1.52;

  const front = hasEmphasis
    ? underlineFront(underlineAt, frame, fps, emphasisPlain, durationInFrames, animationStyle)
    : 0;

  const eyebrowIn = springIn(frame, fps, 0, "linear", animationStyle);
  const ornamentIn = springIn(frame, fps, 2, "linear", animationStyle);
  const titleIn = springIn(frame, fps, 3, "linear", animationStyle);
  const lineDelay = 4;

  /*
   * 把折好的行对回原文字符下标：wrapPhrase 保留每个字符（含行尾空格），按长度顺序切回即可。
   * layoutPhrase 在极端情况下（外部传入的断行拼不回原文）退回按行宽定宽切分，
   * 任何一行都不超过预算——绝不会退化成 nowrap 的整段单块把画面撑出 1080px。
   */
  const layout = layoutPhrase(source, perLine, lines);
  const layouts = layout.map((item, lineIndex) => ({ ...item, lineIndex }));

  return (
    <AbsoluteFill
      style={{
        backgroundColor: bare ? "transparent" : paper ? paperPalette(accent).base : "#080b12",
        fontFamily: SANS,
      }}
    >
      {bare ? null : <StageBackdrop accent={accent} origin="28% 22%" watermark={title || source} theme={theme} />}

      <AbsoluteFill
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "flex-start",
          padding: `${Math.round(height * 0.1)}px ${Math.round(width * 0.1)}px ${Math.round(height * 0.2)}px`,
        }}
      >
        {label ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: Math.round(width * 0.018),
              marginBottom: Math.round(width * 0.04),
              ...riseIn(eyebrowIn, 10, animationStyle),
            }}
          >
            <div
              style={{
                width: Math.round(width * 0.018),
                height: Math.round(width * 0.018),
                backgroundColor: accentColor,
                borderRadius: 2,
              }}
            />
            <span
              style={{
                color: palette ? palette.inkSoft : "rgba(245,247,255,0.62)",
                fontSize: Math.round(width * 0.028),
                letterSpacing: "0.22em",
                fontWeight: 500,
                fontFamily: SANS,
              }}
            >
              {label}
            </span>
          </div>
        ) : null}

        {title ? (
          <div
            style={{
              color: palette ? palette.ink : "#f5f7ff",
              fontSize: Math.round(width * 0.046),
              fontWeight: 800,
              letterSpacing: "-0.01em",
              lineHeight: 1.35,
              marginBottom: Math.round(width * 0.042),
              ...riseIn(titleIn, 12, animationStyle),
            }}
          >
            {title}
          </div>
        ) : null}

        <div
          aria-hidden
          style={{
            fontFamily: 'Georgia, "Times New Roman", serif',
            fontWeight: 700,
            fontSize: Math.round(width * 0.19),
            lineHeight: 0.72,
            height: Math.round(width * 0.1),
            color: accentColor,
            opacity: 0.92 * ornamentIn,
            transform: `translateY(${Math.round((1 - ornamentIn) * 10)}px)`,
            marginLeft: -Math.round(width * 0.008),
          }}
        >
          &ldquo;
        </div>

        <div style={{ width: "100%", marginTop: Math.round(width * 0.02) }}>
          {layouts.map((layout) => {
            const lineChars = chars.slice(layout.start, layout.end);
            const lineIn = springIn(frame, fps, lineDelay + layout.lineIndex * 4, "linear", animationStyle);
            let firstEmph = -1;
            let lastEmph = -1;
            const spans = lineChars.map((char, i) => {
              const abs = layout.start + i;
              const inside = hasEmphasis && abs >= emphasisStart && abs < emphasisEnd;
              if (inside) {
                if (firstEmph < 0) firstEmph = i;
                lastEmph = i;
              }
              let style: CSSProperties | undefined;
              if (inside) {
                const ordinal = plainAfter[abs]! - plainBeforeStart;
                const mix = underlineInkMix(front, ordinal, emphasisPlain);
                style = { color: mixHex(inkColor, accentColor, mix) };
              }
              return (
                <span key={`c-${abs}`} style={style}>
                  {char}
                </span>
              );
            });

            let marker: ReactNode = null;
            if (firstEmph >= 0 && lastEmph >= firstEmph) {
              const firstOrdinal = plainAfter[layout.start + firstEmph]! - plainBeforeStart;
              const lastOrdinal = plainAfter[layout.start + lastEmph]! - plainBeforeStart;
              const a = Math.max(0, firstOrdinal - 1);
              const b = Math.max(a + 1, lastOrdinal);
              const coverage = Math.min(1, Math.max(0, (front * Math.max(1, emphasisPlain) - a) / (b - a)));
              if (coverage > 0) {
                const from = firstEmph / Math.max(1, lineChars.length);
                const to = (lastEmph + 1) / Math.max(1, lineChars.length);
                marker = (
                  <svg
                    aria-hidden
                    viewBox="0 0 100 14"
                    preserveAspectRatio="none"
                    style={{
                      position: "absolute",
                      left: `${(from * 100 - 0.6).toFixed(2)}%`,
                      width: `${Math.max(2, (to - from) * 100 + 1.2).toFixed(2)}%`,
                      bottom: `-${Math.round(fontSize * 0.13)}px`,
                      height: Math.max(12, Math.round(fontSize * 0.26)),
                      overflow: "visible",
                      pointerEvents: "none",
                    }}
                  >
                    <path
                      d="M 1.2 9.2 C 20 6.6, 44 8.8, 68 6.2 S 90 5.6, 98.8 4.0"
                      pathLength={1}
                      fill="none"
                      stroke={accentColor}
                      strokeWidth={Math.max(4, Math.round(fontSize * 0.078))}
                      strokeLinecap="round"
                      strokeDasharray="1 1"
                      strokeDashoffset={1 - Math.max(0.001, coverage)}
                      style={{ opacity: PAPER_BACKDROP.strokeAlpha }}
                    />
                  </svg>
                );
              }
            }

            return (
              <div
                key={`line-${layout.lineIndex}`}
                style={{
                  position: "relative",
                  whiteSpace: "nowrap",
                  fontFamily: SERIF,
                  fontSize,
                  fontWeight: 600,
                  lineHeight,
                  color: inkColor,
                  textShadow: palette
                    ? `0 ${Math.round(width * 0.004)}px ${Math.round(width * 0.014)}px ${palette.shadow}`
                    : `0 ${Math.round(width * 0.006)}px ${Math.round(width * 0.03)}px rgba(0,0,0,0.45)`,
                  ...riseIn(lineIn, 16, animationStyle),
                }}
              >
                {spans}
                {marker}
              </div>
            );
          })}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
