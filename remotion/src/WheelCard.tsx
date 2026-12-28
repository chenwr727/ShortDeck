import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { StageBackdrop, riseIn, snapPx, springIn } from "./card-kit";
import { motionProfile } from "./motion-profile";
import { wrapTitle } from "./text";
import {
  WHEEL_MAX_ITEMS,
  wheelFontSize,
  wheelHighlight,
  wheelItemColor,
  wheelItemOpacity,
  wheelItemPose,
  wheelDuration,
  wheelLandFrame,
  wheelRotation,
  wheelSpringProgress,
} from "./wheel-kit";

export type WheelCardProps = {
  /** 候选词：第一项是转到的「答案」，其余是陪跑的候选；3~7 项 */
  items?: string[];
  /** 引导句（槽轮上方的提问 / 铺垫，1~2 行） */
  title?: string;
  /** 落定后揭晓的一句话（可空） */
  note?: string;
  label?: string;
  accent?: string;
  /** 不画自带背景，交给 ParagraphScene 统一铺 StageBackdrop */
  bare?: boolean;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

/**
 * 槽轮文字（Spinning Text Wheel）：参考官方 Elements 的同名动效——
 * 一排候选词绕水平轴排成一个竖着的 3D 圆环，一条过阻尼长弹簧（mass 10 / damping 200 / stiffness 200）
 * 让圆环从选中项前 1 圈开始「呼呼」减速，0.88→1 的收尾阶段把选中项从暗色点到全亮（主色），
 * 其余候选始终是 0.28 的暗色；上下用渐变遮罩渐隐出环的纵深。
 * 落定后静止；之后揭晓句（note）再淡入上浮补上答案。全部由帧驱动，无 CSS transition / 随机数。
 */
export const WheelCard: React.FC<WheelCardProps> = ({
  items = [],
  title = "",
  note = "",
  label = "",
  accent = "#ff5a3c",
  bare = false,
  animationStyle,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();
  const values = items.slice(0, WHEEL_MAX_ITEMS);
  const count = values.length;

  const pad = Math.round(width * 0.09);
  const titleSize = Math.round(width * 0.064);
  const titleLines = title ? wrapTitle(title, Math.max(6, Math.floor((width - pad * 2) / (titleSize * 1.04)))) : [];

  const baseWheelSize = Math.round(width * 0.122);
  const fontSize = wheelFontSize(values, width - pad * 2 - Math.round(width * 0.08), baseWheelSize);
  const radius = Math.round(fontSize * 1.55);
  const wheelHeight = Math.round(fontSize * 3.05);

  // 档位缩放弹簧持续时长（触发时刻仍是第 0 帧，落定帧由 wheelDuration 重新算）
  const duration = wheelDuration(durationInFrames, animationStyle);
  const progress = wheelSpringProgress(frame, fps, duration);
  const rotation = wheelRotation(frame, fps, duration);
  const highlight = wheelHighlight(progress);
  const landFrame = wheelLandFrame(durationInFrames, animationStyle);

  const labelIn = springIn(frame, fps, 0, "linear", animationStyle);
  const titleIn = springIn(frame, fps, 2, "linear", animationStyle);
  const wheelIn = springIn(frame, fps, 0, "float", animationStyle);
  const noteIn = springIn(frame, fps, landFrame + Math.round(fps * 0.06), "linear", animationStyle);
  // 落定后选中项后下方长出一条主色短线，像被「盖章选中」
  // 落定后短横线的生长时长随档位缩放（只用 time，不动落定时刻）
  const ruleFrames =
    motionProfile(animationStyle).style === "standard"
      ? Math.max(1, Math.round(fps * 0.28))
      : Math.max(1, Math.round(fps * 0.28 * motionProfile(animationStyle).time));
  const ruleIn = Math.max(0, Math.min(1, (frame - landFrame) / ruleFrames));

  return (
    <AbsoluteFill
      style={{
        backgroundColor: bare ? "transparent" : "#080b12",
        fontFamily: FONT,
      }}
    >
      {bare ? null : <StageBackdrop accent={accent} origin="28% 24%" watermark={title} />}

      <AbsoluteFill
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          padding: `${Math.round(height * 0.1)}px ${pad}px ${Math.round(height * 0.22)}px`,
          textAlign: "center",
        }}
      >
        {label ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: Math.round(width * 0.018),
              marginBottom: Math.round(width * 0.05),
              ...riseIn(labelIn, 10, animationStyle),
            }}
          >
            <div
              style={{
                width: Math.round(width * 0.018),
                height: Math.round(width * 0.018),
                backgroundColor: accent,
                borderRadius: 2,
              }}
            />
            <span
              style={{
                color: "rgba(245,247,255,0.62)",
                fontSize: Math.round(width * 0.028),
                letterSpacing: "0.22em",
                fontWeight: 500,
              }}
            >
              {label}
            </span>
          </div>
        ) : null}

        {titleLines.length > 0 ? (
          <div
            style={{
              color: "#f5f7ff",
              fontSize: titleSize,
              fontWeight: 800,
              lineHeight: 1.32,
              letterSpacing: "-0.01em",
              textShadow: `0 ${Math.round(width * 0.006)}px ${Math.round(width * 0.03)}px rgba(0,0,0,0.45)`,
              ...riseIn(titleIn, 16, animationStyle),
            }}
          >
            {titleLines.map((line, i) => (
              <div key={`t${i}`}>{line}</div>
            ))}
          </div>
        ) : null}

        {/* 槽轮：3D 透视 + 上下遮罩渐隐；内部每个候选绕水平轴排在圆环上 */}
        <div
          style={{
            position: "relative",
            width: "100%",
            height: wheelHeight,
            marginTop: Math.round(width * 0.07),
            overflow: "hidden",
            perspective: 10000,
            perspectiveOrigin: "50% 50%",
            WebkitMaskImage:
              "linear-gradient(to bottom, transparent 0%, rgba(0,0,0,1) 30%, rgba(0,0,0,1) 70%, transparent 100%)",
            maskImage:
              "linear-gradient(to bottom, transparent 0%, rgba(0,0,0,1) 30%, rgba(0,0,0,1) 70%, transparent 100%)",
            opacity: wheelIn,
            transform: `translateY(${snapPx((1 - wheelIn) * 14)}px)`,
          }}
        >
          {values.map((value, index) => {
            const pose = wheelItemPose(index, count, rotation, radius);
            const selected = index === 0;
            const opacity = wheelItemOpacity(index, progress);
            return (
              <div
                key={`${index}-${value}`}
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: "100%",
                  height: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  backfaceVisibility: "hidden",
                  perspective: 1000,
                  opacity,
                  transform: `translateZ(${pose.z.toFixed(2)}px) translateY(${pose.y.toFixed(2)}px) rotateX(${pose.rotateX.toFixed(2)}deg)`,
                }}
              >
                <div
                  style={{
                    backfaceVisibility: "hidden",
                    width: "100%",
                    textAlign: "center",
                    whiteSpace: "nowrap",
                    color: selected ? wheelItemColor(accent, highlight) : "rgba(245,247,255,0.9)",
                    fontSize,
                    fontWeight: 800,
                    lineHeight: 1,
                    letterSpacing: "-0.01em",
                    transform: `rotateX(${(-pose.rotateX).toFixed(2)}deg)`,
                    textShadow:
                      selected && highlight > 0 ? `0 0 ${Math.round(28 * highlight)}px ${accent}66` : undefined,
                  }}
                >
                  {value}
                </div>
              </div>
            );
          })}
        </div>

        {/* 落定后：选中结果的短横线 */}
        <div
          style={{
            marginTop: Math.round(width * 0.02),
            height: Math.max(3, Math.round(width * 0.006)),
            width: Math.round(width * 0.11) * ruleIn,
            backgroundColor: accent,
            borderRadius: 99,
            opacity: ruleIn,
          }}
        />

        {note ? (
          <div
            style={{
              marginTop: Math.round(width * 0.05),
              color: "rgba(245,247,255,0.86)",
              fontSize: Math.round(width * 0.044),
              lineHeight: 1.45,
              fontWeight: 500,
              whiteSpace: "nowrap",
              ...riseIn(noteIn, 14, animationStyle),
            }}
          >
            {note}
          </div>
        ) : null}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
