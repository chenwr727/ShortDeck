import { AbsoluteFill, Easing, Sequence, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import type { ComponentType, ReactNode } from "react";
import { CompareCard } from "./CompareCard";
import { FlowCard } from "./FlowCard";
import { ListCard } from "./ListCard";
import { PersonCard } from "./PersonCard";
import { StageBackdrop, snapPx, type StageBackdropVariant } from "./card-kit";
import { StatCard } from "./StatCard";
import { StatementCard } from "./StatementCard";
import { TimelineCard } from "./TimelineCard";

/** 场景交叉淡入时长（秒），与 server/src/pipeline/scenes.ts 的 SCENE_OVERLAP_SEC 一致 */
export const SCENE_OVERLAP_SEC = 0.35;

export type ParagraphSceneItem = {
  compositionId: string;
  startSec: number;
  durationSec: number;
  enter?: string;
  props: Record<string, unknown>;
};

export type ParagraphSceneProps = {
  scenes: ParagraphSceneItem[];
  accent?: string;
  /** 背景构图变体：段落之间轮换，避免整片同一张底 */
  backdropVariant?: StageBackdropVariant;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

type LooseComponent = ComponentType<Record<string, unknown>>;

const SCENE_COMPONENTS: Record<string, LooseComponent> = {
  StatementCard: StatementCard as unknown as LooseComponent,
  FlowCard: FlowCard as unknown as LooseComponent,
  PersonCard: PersonCard as unknown as LooseComponent,
  CompareCard: CompareCard as unknown as LooseComponent,
  TimelineCard: TimelineCard as unknown as LooseComponent,
  StatCard: StatCard as unknown as LooseComponent,
  ListCard: ListCard as unknown as LooseComponent,
};

/**
 * 单个场景的入场壳：只做短促的淡入 + 轻微上浮（约 6px），之后画面完全静止；
 * 非末场在切走前快速淡出，下一场从背景上淡入，两场内容不会叠在一起出现重影。
 * 必须在 Sequence 内部使用（useCurrentFrame 是场景内的局部帧）。
 */
const SceneShell: React.FC<{ children: ReactNode; frames: number; fadeOut: boolean }> = ({
  children,
  frames,
  fadeOut,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enterFrames = Math.max(1, Math.round(0.24 * fps));
  const exitFrames = Math.max(1, Math.round(0.14 * fps));
  const arrive = interpolate(frame, [0, enterFrames], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const exit = fadeOut
    ? interpolate(frame, [Math.max(0, frames - exitFrames), Math.max(1, frames - 1)], [1, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.in(Easing.cubic),
      })
    : 1;
  const lift = interpolate(frame, [0, enterFrames + 2], [6, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  return (
    <AbsoluteFill style={{ opacity: arrive * exit, transform: `translateY(${snapPx(lift)}px)` }}>
      {children}
    </AbsoluteFill>
  );
};

/**
 * 全 Remotion 模式的段落场景容器：
 * 共享一张 StageBackdrop，内部按分镜时间轴叠放多个全屏卡片场景，
 * 场景之间先淡出到背景、再淡入下一场；每个段落只渲染这一个 Composition。
 */
export const ParagraphScene: React.FC<ParagraphSceneProps> = ({
  scenes,
  accent = "#ff5a3c",
  backdropVariant = "aurora",
}) => {
  const { width, height, fps } = useVideoConfig();

  return (
    <AbsoluteFill style={{ backgroundColor: "#070a12", overflow: "hidden" }}>
      <StageBackdrop accent={accent} variant={backdropVariant} />

      {scenes.map((scene, index) => {
        const Component = SCENE_COMPONENTS[scene.compositionId];
        if (!Component) return null;
        const from = Math.max(0, Math.round(scene.startSec * fps));
        const sceneFrames = Math.max(1, Math.round(scene.durationSec * fps));
        const props: Record<string, unknown> = {
          ...scene.props,
          width,
          height,
          fps,
          durationInFrames: sceneFrames,
        };
        return (
          <Sequence key={`${index}-${scene.compositionId}`} from={from} durationInFrames={sceneFrames}>
            <SceneShell frames={sceneFrames} fadeOut={index < scenes.length - 1}>
              <Component {...props} />
            </SceneShell>
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
