import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import {
  CardBackdrop,
  OverlayPlate,
  PLATE_LATEST,
  exitFades,
  plateStartFrame,
  riseIn,
  snapPx,
  springIn,
} from "./card-kit";
import { motionProfile, scaleOffset } from "./motion-profile";
import { wrapPhrase } from "./text";

/**
 * 立场对比卡。
 *
 * 新闻评论里大量内容是「A 这么做，B 却那样做」（贝森特立即改口、鲁比奥选择沉默），
 * 空镜表达不了这种对立关系。
 *
 * 有 bgImage 时素材做底、信息缩进玻璃板；否则是纯设计卡。
 */
export type CompareVariant = "columns" | "stacked";

export type CompareSide = {
  name: string;
  stance: string;
  note?: string;
};

export type CompareCardProps = {
  /** 顶部标题，如「两个人的选择」 */
  title?: string;
  /** 左右两栏；后端把 compare 摊平后按 left/right 传入 */
  left?: CompareSide;
  right?: CompareSide;
  label?: string;
  accent?: string;
  /** 右栏主色，默认比 accent 冷一档，形成对照 */
  rightAccent?: string;
  /** 底图（素材帧的 data URI）；传了就走「叠加」形态 */
  bgImage?: string;
  /** 排版；缺省 columns */
  variant?: CompareVariant;
  /**
   * 左右两栏各自的出现时刻（秒），由台词里对应的人物那一句算出来。
   * 缺省就按固定错位出场 —— 至少还有先后，不会同时砸出来。
   */
  compareAt?: { left: number; right: number };
  /** 只对透明层生效：整张卡在段内第几秒出现（0 表示段首） */
  startSec?: number;
  /** 只对透明层生效：整张卡在段内第几秒前淡出退场 */
  exitSec?: number;
  /** 只输出透明的信息层，不含背景，给 ffmpeg overlay 用 */
  transparent?: boolean;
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

const FALLBACK_SIDE: CompareSide = { name: "", stance: "" };

/** 单侧栏位：姓名 + 立场 + 说明 */
const Column: React.FC<{
  name: string;
  note?: string;
  color: string;
  align: "left" | "right";
  appear: number;
  width: number;
  stanceLines: string[];
  overlay: boolean;
  /** 本栏可用宽度，用来收住过长的栏名 */
  columnWidth: number;
  /** 堆叠排版用更小的字号基准；字号统一由 stanceFontSize 算，不在这里重算 */
  stacked?: boolean;
  /** 动效强度档：缺省 standard */
  animationStyle?: string;
}> = ({
  name,
  note,
  color,
  align,
  appear,
  width,
  stanceLines,
  overlay,
  columnWidth,
  stacked = false,
  animationStyle,
}) => {
  const profile = motionProfile(animationStyle);
  const slideX = profile.style === "standard" ? (overlay ? 44 : 18) : scaleOffset(overlay ? 44 : 18, profile);
  const slideY = profile.style === "standard" ? (overlay ? 14 : 6) : scaleOffset(overlay ? 14 : 6, profile);
  const baseNameSize = Math.round(width * (stacked ? (overlay ? 0.038 : 0.042) : overlay ? 0.042 : 0.048));
  /*
   * 栏名必须收进栏宽：模型常给「保密协议与专利布局」这类 7~9 字的名字，
   * 固定字号会直接冲出画面右缘。汉字宽约等于字号，留 0.94 给字距与边距。
   */
  // 字距 0.04em 也要算进去，否则名字会贴到栏边甚至溢出
  const nameUnits = Array.from(name).reduce((sum, ch) => sum + (/[\u4e00-\u9fff]/.test(ch) ? 1 : 0.56), 0) * 1.04;
  const nameFit = nameUnits > 0 ? (columnWidth * 0.94) / (nameUnits * baseNameSize) : 1;
  /*
   * 机构名（「韩国出版协会与出版学会」）比人名长：栏宽放不下时先缩字号，
   * 下限 0.5 倍仍放不下才交给省略号（换行在 nowrap 下不生效，缩小是唯一出路）。
   * 字号按实际字宽比例算：0.04em 字距已折进 nameUnits，这里只留安全余量。
   */
  const nameSize = Math.round(baseNameSize * Math.min(1, Math.max(0.5, nameFit)));
  const stanceSize = stanceFontSize(width, stacked, overlay);
  const noteSize = Math.round(width * 0.03);
  // 备注按标点断行，避免 CSS 按字符硬折留下「己的」这种孤字
  const noteLines = note ? wrapPhrase(note, Math.max(6, Math.floor((columnWidth * 0.94) / noteSize))) : [];

  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: align === "left" ? "flex-start" : "flex-end",
        textAlign: align,
        // 左右两栏各从自己一侧轻微滑入，强化「一边 vs 另一边」的对照感；全屏场景滑动幅度收小
        opacity: appear,
        transform: `translate(${snapPx((1 - appear) * slideX * (align === "left" ? -1 : 1))}px, ${snapPx((1 - appear) * slideY)}px)`,
      }}
    >
      <div
        style={{
          color,
          fontSize: nameSize,
          fontWeight: 600,
          letterSpacing: "0.04em",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {name}
      </div>
      <div
        style={{
          marginTop: Math.round(width * 0.022),
          color: "#f5f7ff",
          fontSize: stanceSize,
          fontWeight: 700,
          lineHeight: 1.18,
          whiteSpace: "nowrap",
        }}
      >
        {stanceLines.map((line, i) => (
          <div key={i}>{line}</div>
        ))}
      </div>
      {note ? (
        <div
          style={{
            marginTop: Math.round(width * 0.022),
            maxWidth: "100%",
            color: "rgba(245,247,255,0.55)",
            fontSize: noteSize,
            lineHeight: 1.45,
            whiteSpace: "nowrap",
          }}
        >
          {noteLines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      ) : null}
      {/*
        底部压一条与栏等宽的细线，把栏位撑满。

        只给 columns 用：左右两栏是等高拉伸的，但内容都靠顶部，
        一边三个字、另一边三行时短栏下方会空出一大片，看起来像排版塌了。
        这条线给两栏一个共同的底边，短栏由它在视觉上补够高度。

        stacked 不能画：上下排布的栏位高度由内容自己撑，marginTop:auto
        算出来是 0，线就贴在文字下沿 2px 处 —— 观感上是给正文加了下划线，
        而且和真正用来分隔两栏的中缝横线撞在一起，一屏三道横线。
      */}
      {stacked ? null : (
        /*
         * 外层只负责「沉到底 + 留间距」，内层才是那条线。
         * 直接在带背景的元素上加 padding，背景会把 padding 一起涂满，
         * 细线就变成一块厚色条。
         */
        <div style={{ marginTop: "auto", paddingTop: Math.round(width * 0.022), width: "100%" }}>
          <div
            style={{
              width: "100%",
              height: Math.max(2, Math.round(width * 0.003)),
              background: `linear-gradient(to right, ${color}77, ${color}22)`,
              borderRadius: 99,
            }}
          />
        </div>
      )}
    </div>
  );
};

/**
 * 立场文案的字号。
 *
 * 外层用它算每行折几个字，Side 组件用它渲染 —— 两处必须同源，
 * 各写一遍迟早会漂移，折行结果和实际字号对不上就会溢出。
 */
const stanceFontSize = (width: number, stacked: boolean, overlay: boolean): number =>
  Math.round(width * (stacked ? (overlay ? 0.052 : 0.062) : overlay ? 0.058 : 0.072));

export const CompareCard: React.FC<CompareCardProps> = ({
  title = "",
  left = FALLBACK_SIDE,
  right = FALLBACK_SIDE,
  label = "对比",
  accent = "#ff5a3c",
  rightAccent = "#3b82f6",
  bgImage,
  variant = "columns",
  compareAt,
  startSec = 0,
  transparent = false,
  exitSec,
  bare = false,
  animationStyle,
  compact = false,
}) => {
  const rawFrame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const overlay = Boolean(bgImage) || transparent;
  const pad = Math.round(width * (overlay ? 0.075 : 0.1));
  const stacked = variant === "stacked";

  const stanceSize = stanceFontSize(width, stacked, overlay);
  /*
   * 每行字数取决于栏宽：
   *   columns —— 左右各占一半，扣掉中缝与间距
   *   stacked —— 整行可用，能放更长的立场文案（这是它存在的理由）
   */
  const columnWidth = stacked ? width - pad * 2 : (width - pad * 2 - Math.round(width * 0.05)) / 2;
  const perLine = Math.max(3, Math.floor(columnWidth / (stanceSize * 1.02)));
  const leftLines = wrapPhrase(left.stance, perLine);
  const rightLines = wrapPhrase(right.stance, perLine);

  /*
   * 有台词定位就跟旁白走：讲到谁，谁才出现；没有就按固定错位。
   *
   * 板子从最早一栏的入场开始浮起 —— 早先固定在第 0 帧，于是前十几秒
   * 只有一行角标挂在一块空板上，比不出片还难看。
   * 同样只在叠加形态延后：整段卡片是唯一画面时延后只剩一片黑。
   *
   * 但两栏都排得很晚时不能再等：板子已经靠 plateStartFrame 的上限提前落位，
   * 若两栏照旧等到第 12 秒，中间那十秒就是「有标题没内容」的半空板 ——
   * 观众会以为这一屏就这些信息。
   *
   * 上界跟板子对齐（PLATE_LATEST）：板子既然提前了，两栏也得跟上来，
   * 否则提前落位只是把「空板」提前了。两栏之间仍保留 0.4 秒先后。
   */
  const latestCol = PLATE_LATEST;
  const rawLeft = compareAt ? compareAt.left : 0.25;
  const rawRight = compareAt ? compareAt.right : 0.5;
  const leftDelay = Math.round(Math.min(rawLeft, latestCol) * fps);
  const rightDelay = Math.round(Math.min(rawRight, latestCol + 0.4) * fps);
  const startFrame = overlay ? plateStartFrame(fps, leftDelay / fps, rightDelay / fps) : 0;

  /*
   * startSec 是「整张卡该出现」的段内秒数（由后端按左栏主角第一次被提到算出）。
   * startFrame 是卡片内部板子浮起的相对帧，所以要从目标时刻里扣掉它；
   * 扣完之前的帧直接返回 null，透明层保持全透明，不会在段首挂一块空板。
   */
  const startAt = overlay ? Math.max(0, Math.round(startSec * fps) - startFrame) : 0;
  const frame = rawFrame - startAt;
  if (overlay && rawFrame < startAt) return null;

  const titleIn = springIn(frame, fps, startFrame, "spring", animationStyle);
  const leftIn = springIn(frame, fps, leftDelay, "spring", animationStyle);
  const rightIn = springIn(frame, fps, rightDelay, "spring", animationStyle);
  const divider = springIn(frame, fps, Math.max(leftDelay, rightDelay), "linear", animationStyle);
  const plateIn = springIn(frame, fps, startFrame, "float", animationStyle);
  // 离场按段内原始帧算：frame 已扣过 startAt；文字 / 板子先淡，压暗罩后揭
  const fade = exitFades(rawFrame, fps, exitSec);

  const body = (
    <>
      {title ? (
        <div
          style={{
            color: "rgba(245,247,255,0.62)",
            fontSize: Math.round(width * 0.032),
            letterSpacing: "0.16em",
            marginBottom: Math.round(width * (overlay ? 0.05 : 0.08)),
            ...riseIn(titleIn, 14, animationStyle),
          }}
        >
          {title}
        </div>
      ) : null}

      {stacked ? (
        /*
         * 上下堆叠：两栏各占一行，中间一条横线。
         * 好处是每栏能拿满可用宽度，立场文案不用被挤成窄柱；
         * 代价是占高更多，所以字号相应收小。
         */
        <div style={{ display: "flex", flexDirection: "column", alignItems: "stretch" }}>
          <Column
            name={left.name}
            note={left.note}
            color={accent}
            align="left"
            appear={leftIn}
            width={width}
            stanceLines={leftLines}
            columnWidth={columnWidth}
            overlay={overlay}
            stacked
            animationStyle={animationStyle}
          />

          <div
            style={{
              height: Math.max(2, Math.round(width * 0.004)),
              margin: `${Math.round(width * 0.035)}px 0`,
              background: "linear-gradient(to right, transparent, rgba(255,255,255,0.22), transparent)",
              transform: `scaleX(${divider})`,
              transformOrigin: "center",
            }}
          />

          <Column
            name={right.name}
            note={right.note}
            color={rightAccent}
            align="left"
            appear={rightIn}
            width={width}
            stanceLines={rightLines}
            columnWidth={columnWidth}
            overlay={overlay}
            stacked
            animationStyle={animationStyle}
          />
        </div>
      ) : (
        <div style={{ display: "flex", alignItems: "stretch", gap: Math.round(width * 0.04) }}>
          <Column
            name={left.name}
            note={left.note}
            color={accent}
            align="left"
            appear={leftIn}
            width={width}
            stanceLines={leftLines}
            columnWidth={columnWidth}
            overlay={overlay}
            animationStyle={animationStyle}
          />

          {/* 中缝：一条渐隐竖线，把两边隔开又不显生硬 */}
          <div
            style={{
              width: Math.max(2, Math.round(width * 0.004)),
              background: "linear-gradient(to bottom, transparent, rgba(255,255,255,0.22), transparent)",
              transform: `scaleY(${divider})`,
              transformOrigin: "center",
              flexShrink: 0,
            }}
          />

          {/*
            两栏都左对齐。
            右栏原先是 align="right"，贴中缝的右边缘对齐、左边缘参差：
            左栏文字从外侧起、右栏文字从内侧起，两条参差边正对着彼此，
            中间就空出一条锯齿状的缝。行数一多更明显 —— 右边读起来像
            「从右往左排」，和左边的阅读方向打架。
            改成同向左对齐后，两列的起点各自贴住外侧，右边参差错落收在
            画面边缘，视觉上稳定得多。
          */}
          <Column
            name={right.name}
            note={right.note}
            color={rightAccent}
            align="left"
            appear={rightIn}
            width={width}
            stanceLines={rightLines}
            columnWidth={columnWidth}
            overlay={overlay}
            animationStyle={animationStyle}
          />
        </div>
      )}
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
          <OverlayPlate
            accent={accent}
            progress={plateIn}
            exit={fade}
            width={width}
            height={height}
            label={label}
            animationStyle={animationStyle}
            compact={compact}
          >
            {body}
          </OverlayPlate>
        </>
      ) : (
        <>
          {bare ? null : <CardBackdrop accent={accent} origin="50% 30%" watermark={title} />}
          <AbsoluteFill
            style={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "flex-start",
              padding: `${Math.round(height * 0.2)}px ${pad}px ${Math.round(height * 0.26)}px`,
            }}
          >
            {body}
          </AbsoluteFill>
        </>
      )}

      {/* 叠加形态下角标由 OverlayPlate 一起排，这里只管纯设计卡 */}
      {overlay || !label ? null : (
        <div
          style={{
            position: "absolute",
            left: pad,
            bottom: Math.round(height * 0.12),
            color: "rgba(255,255,255,0.45)",
            fontSize: Math.round(width * 0.026),
            letterSpacing: "0.24em",
            opacity: divider,
            transform: `translateY(${snapPx((1 - divider) * 10)}px)`,
          }}
        >
          {label}
        </div>
      )}
    </AbsoluteFill>
  );
};
