import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import {
  BeatList,
  CardBackdrop,
  OverlayPlate,
  PLATE_BOTTOM_RATIO,
  exitFades,
  popIn,
  riseIn,
  snapPx,
  springIn,
  type Beat,
} from "./card-kit";
import { motionProfile, scaleOffset } from "./motion-profile";
import { wrapPhrase, wrapTitle } from "./text";

/** 人物/实体名条卡：谁 + 什么身份 + 一句核心判断 */
export type PersonVariant = "plate" | "hero" | "compact";

export type PersonCardProps = {
  /** 主要人物或实体，如「黄仁勋」。统一走 title 字段，与其它卡片一致 */
  title: string;
  /** 身份/职务，如「英伟达 CEO」 */
  role?: string;
  /** 一句核心判断（没有逐条要点时用它） */
  line?: string;
  /** 头像位上的字，1 个汉字；留空则画抽象人形 */
  avatar?: string;
  /** 逐条上屏的要点：到各自的秒数才出现，替代 line */
  beats?: Beat[];
  /** 左下角小标签 */
  label?: string;
  /** 右侧序号，传 0 隐藏 */
  index?: number;
  accent?: string;
  /** 底图（素材帧的 data URI）；传了就走「自带背景」形态 */
  bgImage?: string;
  /** 排版；缺省 plate。有底图/透明时 compact 更常用 */
  variant?: PersonVariant;
  /** 只输出透明的信息层，不含任何背景，给 ffmpeg overlay 用 */
  transparent?: boolean;
  /** 只对透明层生效：整张卡在段内第几秒前淡出退场 */
  exitSec?: number;
  /** 只对透明层生效：整张卡在段内第几秒出现（0 表示段首）；beats 的 at 相对这一刻 */
  startSec?: number;
  /** 不画自带背景，交给 ParagraphScene 统一铺 StageBackdrop */
  bare?: boolean;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
  /** 紧凑叠层：整块板缩到约 0.8 倍并顶到上方，压暗罩调轻 */
  compact?: boolean;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

/** 头像方块：主色描边 + avatar 里的一个字，无字时画抽象人形 */
const Avatar: React.FC<{
  avatar?: string;
  accent: string;
  side: number;
  progress: number;
  animationStyle?: string;
}> = ({ avatar, accent, side, progress, animationStyle }) => (
  <div
    style={{
      width: side,
      height: side,
      borderRadius: Math.round(side * 0.18),
      border: `${Math.max(2, Math.round(side * 0.03))}px solid ${accent}`,
      background: `linear-gradient(150deg, ${accent}26 0%, transparent 70%)`,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
      ...popIn(progress, 0.72, animationStyle),
    }}
  >
    {avatar ? (
      <span style={{ color: accent, fontSize: Math.round(side * 0.48), fontWeight: 700, lineHeight: 1 }}>{avatar}</span>
    ) : (
      /* 无字兜底：一个「人」的抽象轮廓 */
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: Math.round(side * 0.1) }}>
        <div
          style={{
            width: Math.round(side * 0.2),
            height: Math.round(side * 0.2),
            borderRadius: 99,
            backgroundColor: accent,
          }}
        />
        <div
          style={{
            width: Math.round(side * 0.42),
            height: Math.round(side * 0.24),
            borderTopLeftRadius: Math.round(side * 0.2),
            borderTopRightRadius: Math.round(side * 0.2),
            backgroundColor: accent,
            opacity: 0.75,
          }}
        />
      </div>
    )}
  </div>
);

export const PersonCard: React.FC<PersonCardProps> = ({
  title: name,
  role = "",
  line = "",
  avatar = "",
  beats,
  label = "人物",
  index = 0,
  accent = "#ff5a3c",
  bgImage,
  variant = "plate",
  transparent = false,
  exitSec,
  startSec = 0,
  bare = false,
  animationStyle,
  compact = false,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();

  // 有底图或透明层 → 信息不能铺满画面，得留出素材
  const overlay = Boolean(bgImage) || transparent;
  const pad = Math.round(width * (overlay ? 0.075 : 0.1));
  const available = width - pad * 2;

  // compact 只对叠加形态有意义（要让出素材画面）；没底图的整段卡片退回 plate，免得白留一片空
  const hero = variant === "hero" && !overlay;
  const compactVariant = variant === "compact" && overlay;

  const avatarSide = Math.round(width * (hero ? 0.26 : compactVariant ? 0.1 : overlay ? 0.13 : 0.2));
  const rowGap = Math.round(width * 0.035);
  /*
   * 姓名和头像同排，算字号时只能用在头像和间距之后剩下的宽度。
   * 之前按整块内容宽度算，长一点的中文名会直接顶出画面。
   */
  const nameRoom = Math.max(1, available - avatarSide - rowGap);
  const nameSize = Math.round(width * (hero ? 0.155 : compactVariant ? 0.072 : overlay ? 0.088 : 0.115));
  /*
   * 名字单行 nowrap，按字宽折算所需宽度等比缩到放得下。
   * 中文按 1 个字宽、拉丁字母按 0.65 估算；全按中文字宽算，
   * 会把 Alexandr Wang 这类名字缩得比正文还小。
   */
  const nameUnits = Math.max(
    1,
    [...name].reduce((sum, ch) => sum + ((ch.codePointAt(0) ?? 0) <= 0x7f ? 0.65 : 1), 0),
  );
  const nameFit = Math.min(1, nameRoom / (nameSize * nameUnits * 1.01));
  // floor 而非 round：round 向上取整会多出 1px，正好把最后一个字挤出画面
  const finalNameSize = Math.max(12, Math.floor(nameSize * nameFit));
  const roleSize = Math.round(width * (hero ? 0.044 : compactVariant ? 0.026 : overlay ? 0.031 : 0.038));
  /*
   * hero 的身份字号大、栏位窄，CSS 按字符折会把「八百八十八万」拆成
   * 「八百 / 八十八万」。按「·」和小句断行，数字保持完整。
   */
  const roleLines = role ? (hero ? wrapPhrase(role, Math.max(8, Math.floor(nameRoom / roleSize))) : [role]) : [];
  const lineSize = Math.round(width * (hero ? 0.058 : compactVariant ? 0.038 : overlay ? 0.046 : 0.052));
  const lineLines = line ? wrapTitle(line, Math.max(8, Math.floor(available / (lineSize * 1.05)))) : [];

  /*
   * 透明层整段播放：一段里可能先后叠几张卡，startSec 是这张卡轮到上屏的段内秒数。
   * 入场全部延后 startAt；beats 的 at 相对 startSec，BeatList 整体平移。
   */
  const startAt = overlay && startSec > 0 ? Math.round(startSec * fps) : 0;
  // 档位：相对 startAt 的固定错开（6 / 10 / 13 帧）按 stagger 缩放；startAt 是上屏触发时刻，不缩放
  const profile = motionProfile(animationStyle);
  const stagger = (frames: number) => (profile.style === "standard" ? frames : Math.round(frames * profile.stagger));
  const avatarIn = springIn(frame, fps, startAt, "spring", animationStyle);
  const nameIn = springIn(frame, fps, startAt + stagger(6), "spring", animationStyle);
  const roleIn = springIn(frame, fps, startAt + stagger(10), "spring", animationStyle);
  const ruleGrow = springIn(frame, fps, startAt + stagger(13), "linear", animationStyle);
  // 整块信息层的入场：float 更软，不抢素材的戏
  const plateIn = springIn(frame, fps, startAt, "float", animationStyle);
  // 离场：文字 / 板子先淡，压暗罩后揭；没有 exitSec 时恒为 1
  const fade = exitFades(frame, fps, exitSec);

  const body = (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: rowGap }}>
        <Avatar avatar={avatar} accent={accent} side={avatarSide} progress={avatarIn} animationStyle={animationStyle} />
        {/* 姓名与身份同块：不设 minWidth:0，避免长身份把 flex 压窄导致姓名错位 */}
        <div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
          <div
            style={{
              color: "#f5f7ff",
              fontSize: finalNameSize,
              fontWeight: 700,
              lineHeight: 1.1,
              letterSpacing: "0.01em",
              whiteSpace: "nowrap",
              ...riseIn(nameIn, 26, animationStyle),
            }}
          >
            {name}
          </div>
          {roleLines.length > 0 ? (
            <div
              style={{
                marginTop: Math.round(width * 0.012),
                color: accent,
                fontSize: roleSize,
                fontWeight: 500,
                letterSpacing: "0.04em",
                lineHeight: 1.35,
                ...riseIn(roleIn, 18, animationStyle),
              }}
            >
              {roleLines.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      <div
        style={{
          height: Math.max(3, Math.round(width * 0.005)),
          width: Math.round(width * (overlay ? 0.1 : 0.14)) * ruleGrow,
          backgroundColor: accent,
          marginTop: Math.round(width * 0.032),
          borderRadius: 99,
        }}
      />

      {/* 有要点就逐条上屏，没有才退回「一句判断」的静态版式 */}
      {beats && beats.length > 0 ? (
        <BeatList
          beats={beats}
          accent={accent}
          width={width}
          size={lineSize}
          delaySec={startAt / fps}
          animationStyle={animationStyle}
        />
      ) : lineLines.length > 0 ? (
        <div style={{ marginTop: Math.round(width * 0.03) }}>
          {lineLines.map((text, i) => {
            const enter = springIn(frame, fps, startAt + stagger(16) + i * stagger(3), "spring", animationStyle);
            return (
              <div
                key={`${text}-${i}`}
                style={{
                  color: "rgba(245,247,255,0.9)",
                  fontSize: lineSize,
                  fontWeight: 400,
                  lineHeight: 1.42,
                  whiteSpace: "nowrap",
                  ...riseIn(enter, 18, animationStyle),
                }}
              >
                {text}
              </div>
            );
          })}
        </div>
      ) : null}
    </>
  );

  return (
    <AbsoluteFill
      style={{
        fontFamily: FONT,
        backgroundColor: transparent || bare ? "transparent" : undefined,
      }}
    >
      {overlay ? (
        <>
          {/* transparent 优先于 bgImage：透明层不能自带底图，否则会盖掉素材 */}
          {bgImage && !transparent ? (
            <AbsoluteFill
              style={{
                backgroundImage: `url(${bgImage})`,
                backgroundSize: "cover",
                backgroundPosition: "center",
              }}
            />
          ) : null}
          {compactVariant ? (
            /* 右下角小条：让素材画面尽量完整，信息只占一角 */
            <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "flex-end" }}>
              <div
                style={{
                  // 底板与普通叠层同一条底边，小条只在其上
                  margin: `0 ${Math.round(pad * 0.6)}px ${Math.round(height * PLATE_BOTTOM_RATIO)}px`,
                  maxWidth: Math.round(width * 0.72),
                  padding: `${Math.round(width * 0.032)}px ${Math.round(width * 0.04)}px`,
                  borderRadius: Math.round(width * 0.03),
                  background: "linear-gradient(160deg, rgba(10,15,26,0.95) 0%, rgba(7,10,16,0.98) 100%)",
                  border: `${Math.max(1, Math.round(width * 0.0022))}px solid ${accent}55`,
                  boxShadow: `0 ${Math.round(width * 0.016)}px ${Math.round(width * 0.05)}px rgba(0,0,0,0.55)`,
                  opacity: plateIn * fade.plate,
                  transform: `translateY(${snapPx((1 - plateIn) * scaleOffset(40, motionProfile(animationStyle)))}px)`,
                }}
              >
                {body}
              </div>
            </AbsoluteFill>
          ) : (
            <OverlayPlate
              accent={accent}
              progress={plateIn}
              exit={fade}
              width={width}
              height={height}
              animationStyle={animationStyle}
              compact={compact || compactVariant}
            >
              {body}
            </OverlayPlate>
          )}
        </>
      ) : (
        <>
          {bare ? null : <CardBackdrop accent={accent} watermark={name} />}
          <AbsoluteFill
            style={{
              display: "flex",
              flexDirection: "column",
              // hero 垂直居中更像封面；plate 靠上留出呼吸
              justifyContent: hero ? "center" : "flex-start",
              alignItems: "flex-start",
              padding: `${Math.round(height * (hero ? 0.1 : 0.17))}px ${pad}px ${Math.round(height * (hero ? 0.12 : 0.24))}px`,
            }}
          >
            {body}
          </AbsoluteFill>
        </>
      )}

      {label ? (
        <div
          style={{
            position: "absolute",
            left: pad,
            bottom: Math.round(height * (overlay ? 0.06 : 0.12)),
            color: "rgba(255,255,255,0.45)",
            fontSize: Math.round(width * 0.026),
            letterSpacing: "0.24em",
            opacity: ruleGrow,
          }}
        >
          {label}
        </div>
      ) : null}

      {index > 0 ? (
        <div
          style={{
            position: "absolute",
            right: pad,
            bottom: Math.round(height * (overlay ? 0.045 : 0.1)),
            color: `${accent}22`,
            fontSize: Math.round(width * 0.13),
            fontWeight: 700,
            lineHeight: 1,
            opacity: ruleGrow,
            transform: `translateX(${snapPx((1 - ruleGrow) * 20)}px)`,
          }}
        >
          {String(index).padStart(2, "0")}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};
