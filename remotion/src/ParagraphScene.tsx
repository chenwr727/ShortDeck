import { AbsoluteFill, Easing, Sequence, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import type { ComponentType, ReactNode } from "react";
import { CompareCard } from "./CompareCard";
import { FlowCard } from "./FlowCard";
import { ListCard } from "./ListCard";
import { PersonCard } from "./PersonCard";
import { StageBackdrop, snapPx, type StageBackdropVariant } from "./card-kit";
import { motionProfile, scaleDuration } from "./motion-profile";
import { StatCard } from "./StatCard";
import { StatementCard } from "./StatementCard";
import { TimelineCard } from "./TimelineCard";
import { UnderlineCard } from "./UnderlineCard";
import { WheelCard } from "./WheelCard";

/**
 * 历史常量：早期场景交叉淡入时长（秒），与 server/src/pipeline/scenes.ts 的 SCENE_OVERLAP_SEC 一致。
 * v6 起改为「先退场、下一场再入场」不再重叠；v8 起退场/入场时长见下方 SCENE_ENTER_SEC / SCENE_EXIT_SEC。
 * 保留导出只为兼容旧引用。
 */
export const SCENE_OVERLAP_SEC = 0.35;

/**
 * 场景入场变体：由后端按模板指派（陈述 zoom / 对比 slide / 其余 rise）。
 * 只决定段落内部的换场方向，落定后画面完全静止。
 */
export type SceneEnter = "rise" | "slide" | "zoom";

/** 缺省 / 非法值兜底：首场用轻微 zoom，后续沿用最克制的 rise；旧任务 props 不带 enter 也能正常渲 */
function normalizeEnter(value: unknown, index: number): SceneEnter {
  if (value === "rise" || value === "slide" || value === "zoom") return value;
  return index === 0 ? "zoom" : "rise";
}

export type ParagraphSceneItem = {
  compositionId: string;
  startSec: number;
  durationSec: number;
  enter?: SceneEnter | string;
  props: Record<string, unknown>;
};

export type ParagraphSceneProps = {
  scenes: ParagraphSceneItem[];
  accent?: string;
  /** 背景构图变体：段落之间轮换，避免整片同一张底 */
  backdropVariant?: StageBackdropVariant;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

type LooseComponent = ComponentType<Record<string, unknown>>;

const SCENE_COMPONENTS: Record<string, LooseComponent> = {
  StatementCard: StatementCard as unknown as LooseComponent,
  FlowCard: FlowCard as unknown as LooseComponent,
  UnderlineCard: UnderlineCard as unknown as LooseComponent,
  WheelCard: WheelCard as unknown as LooseComponent,
  PersonCard: PersonCard as unknown as LooseComponent,
  CompareCard: CompareCard as unknown as LooseComponent,
  TimelineCard: TimelineCard as unknown as LooseComponent,
  StatCard: StatCard as unknown as LooseComponent,
  ListCard: ListCard as unknown as LooseComponent,
};

/** 换场时长（秒）：入场略缓、出场更快，方向有来有回 */
const SCENE_ENTER_SEC = 0.34;
const SCENE_EXIT_SEC = 0.18;
/** slide 的横向行程（相对画幅宽）；rise 的起跳高度（相对画幅宽）与退场上抬（px） */
const SLIDE_DISTANCE_RATIO = 0.06;
const RISE_LIFT_RATIO = 0.02;
const RISE_EXIT_LIFT = 14;
/** zoom 的起始缩放与前推量 */
const ZOOM_FROM = 0.945;
const ZOOM_EXIT_PUSH = 0.04;

export type SceneShellProps = {
  children: ReactNode;
  /** 场景总帧数（= Sequence durationInFrames） */
  frames: number;
  /** 是否还有下一场：非末场在结尾快速退场 */
  fadeOut: boolean;
  enter: SceneEnter;
  /** 场景在段落里的序号：决定 slide 的左右方向 */
  index: number;
  /** 动效强度档：calm / standard / lively；缺省 standard */
  animationStyle?: string;
};

/**
 * 单个场景的换场壳（必须在 Sequence 内使用：useCurrentFrame 是场景内局部帧）：
 *
 * - rise：淡入 + 自下而上浮入，切走时继续向上轻抬淡出；
 * - slide：左右交替方向横向推入，切走时向入场的来向滑回淡出（对比场景用）；
 * - zoom：从小一号（0.945）放大落定，切走时继续轻微前推淡出。
 *
 * 只动整层的 opacity / translate / scale，文字清晰度由卡片内部自己的题字动效负责；
 * 入场结束到退场开始之间不挂任何 transform，画面完全静止。
 * 非末场在最后约 0.18s 快速退场，下一场仍从 StageBackdrop 上入场，两场文字不重叠。
 * 位移吸附到整像素，24fps 下细笔画不会因亚像素位移动而闪烁。
 */
export const SceneShell: React.FC<SceneShellProps> = ({ children, frames, fadeOut, enter, index, animationStyle }) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const profile = motionProfile(animationStyle);
  // 换场时长按档位缩放；standard 沿用旧公式（逐帧一致）
  const enterFrames =
    profile.style === "standard"
      ? Math.max(1, Math.round(SCENE_ENTER_SEC * fps))
      : scaleDuration(Math.round(SCENE_ENTER_SEC * fps), profile);
  const exitFrames =
    profile.style === "standard"
      ? Math.max(1, Math.round(SCENE_EXIT_SEC * fps))
      : scaleDuration(Math.round(SCENE_EXIT_SEC * fps), profile);
  // 位移 / 缩放幅度按档位缩放（只缩「偏离终态」的那部分）；standard 分支照抄旧公式，保证逐位一致
  const standard = profile.style === "standard";
  const amplitude = profile.amplitude;
  const arrive = interpolate(frame, [0, enterFrames], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const leave = fadeOut
    ? interpolate(frame, [Math.max(0, frames - exitFrames), Math.max(1, frames - 1)], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.in(Easing.cubic),
      })
    : 0;

  // 先显形、再落稳：透明度比位移早收尾，避免长距离位移时文字还是半透明拖影
  const opacity = Math.min(1, arrive / 0.55) * (1 - leave);
  const remaining = 1 - arrive;
  let transform: string | undefined;
  if (enter === "slide") {
    const dir = index % 2 === 0 ? 1 : -1;
    const x = dir * width * SLIDE_DISTANCE_RATIO * (standard ? 1 : amplitude) * (remaining + 0.55 * leave);
    if (Math.abs(x) > 0.01) transform = `translateX(${snapPx(x)}px)`;
  } else if (enter === "zoom") {
    const zoomFrom = standard ? ZOOM_FROM : 1 - (1 - ZOOM_FROM) * amplitude;
    const base = standard ? ZOOM_FROM + (1 - ZOOM_FROM) * arrive : zoomFrom + (1 - zoomFrom) * arrive;
    const push = 1 + ZOOM_EXIT_PUSH * (standard ? 1 : amplitude) * leave;
    const scale = base * push;
    if (Math.abs(scale - 1) > 0.0005) transform = `scale(${scale.toFixed(4)})`;
  } else {
    const lift = Math.round(width * RISE_LIFT_RATIO);
    const from = standard ? lift : Math.round(lift * amplitude);
    const exitLift = standard ? RISE_EXIT_LIFT : RISE_EXIT_LIFT * amplitude;
    const y = from * remaining - exitLift * leave;
    if (Math.abs(y) > 0.01) transform = `translateY(${snapPx(y)}px)`;
  }
  return <AbsoluteFill style={{ opacity, transform }}>{children}</AbsoluteFill>;
};

/** 换场总时长参考（秒）：入场 + 出场排在场景两端，不会互相重叠 */
export const SCENE_MOTION_TIMING = { enterSec: SCENE_ENTER_SEC, exitSec: SCENE_EXIT_SEC } as const;

/**
 * 全 Remotion 模式的段落场景容器：
 * 共享一张 StageBackdrop，内部按分镜时间轴叠放多个全屏卡片场景；
 * 每场按自己的 enter 变体入场，非末场在结尾快速退场，下一场从同一张背景上入场；
 * 每个段落只渲染这一个 Composition。
 */
export const ParagraphScene: React.FC<ParagraphSceneProps> = ({
  scenes,
  accent = "#ff5a3c",
  backdropVariant = "aurora",
  animationStyle,
}) => {
  const { width, height, fps } = useVideoConfig();

  return (
    <AbsoluteFill style={{ backgroundColor: "#070a12", overflow: "hidden" }}>
      <StageBackdrop accent={accent} variant={backdropVariant} />

      {scenes.map((scene, index) => {
        const Component = SCENE_COMPONENTS[scene.compositionId];
        if (!Component) return null;
        const enter = normalizeEnter(scene.enter, index);
        const from = Math.max(0, Math.round(scene.startSec * fps));
        const sceneFrames = Math.max(1, Math.round(scene.durationSec * fps));
        const props: Record<string, unknown> = {
          ...scene.props,
          width,
          height,
          fps,
          durationInFrames: sceneFrames,
          ...(animationStyle ? { animationStyle } : {}),
        };
        return (
          <Sequence key={`${index}-${scene.compositionId}`} from={from} durationInFrames={sceneFrames}>
            <SceneShell
              frames={sceneFrames}
              fadeOut={index < scenes.length - 1}
              enter={enter}
              index={index}
              animationStyle={animationStyle}
            >
              <Component {...props} />
            </SceneShell>
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
