import assert from "node:assert/strict";
import test from "node:test";
import {
  abbreviateNumber,
  avatarChar,
  cardFingerprint,
  cardHighlightPatterns,
  cardStartSec,
  cardTopicKey,
  cardTitleKey,
  clampStatBeats,
  cleanCardText,
  compareTimes,
  draftInfoToSpec,
  infoCardExitSec,
  parseBarValue,
  resolveBeats,
  resolveQuote,
  statCardExitSec,
  statValueEndSec,
  timelineTimes,
  unitOf,
  type DraftInfoCard,
} from "./cards.js";
import type { CardSpec } from "../types.js";
import { CARD_TEMPLATES, isTemplateFor } from "../card-templates.js";
import fs from "node:fs";

const ACCENT = "#ff5a3c";

/** 造一整张合法的对比卡 */
const compareDraft: DraftInfoCard = {
  template: "CompareCard",
  title: "两个人的选择",
  left: { name: "贝森特", stance: "立刻改口" },
  right: { name: "鲁比奥", stance: "选择沉默" },
};

test("对比卡等到左栏主角第一次被提到再上屏", () => {
  const spec = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "一边退租一边排队",
      left: { name: "绝味关店", stance: "两年多净减6600家" },
      right: { name: "超市现炒", stance: "柜子一天开好几个" },
    },
    ACCENT,
    45.8,
    3,
  );
  assert.ok(spec);

  const sentences = [
    { text: "我还在超市看见盒马辣椒炒肉配米饭不到20。", start: 0 },
    { text: "然后我开始替绝味心疼。", start: 17.73 },
    { text: "两年多净减6600家。", start: 32.03 },
  ];
  assert.equal(cardStartSec(spec, sentences, 45.8), 17.73);
});

test("对比卡主角一开始就在讲时停在段首", () => {
  const spec = draftInfoToSpec(compareDraft, ACCENT, 45.8, 1);
  assert.ok(spec);
  assert.equal(cardStartSec(spec, [{ text: "贝森特立刻改口。", start: 0 }], 45.8), 0);
});

test("数据卡等旁白提到大数字再上屏，定位不到才回段首", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      title: "出口数据",
      stat: { value: "1030.3万辆", quote: "今年一到十一月，中国汽车出口一千零三十点三万辆" },
    },
    ACCENT,
    30,
    1,
    undefined,
    "今年一到十一月，中国汽车出口一千零三十点三万辆，同比增长百分之六十二点四。",
  );
  assert.ok(spec);
  assert.equal(spec.statQuote, "今年一到十一月，中国汽车出口一千零三十点三万辆");

  const sentences = [
    { text: "我先说个背景。", start: 0 },
    { text: "今年一到十一月，中国汽车出口一千零三十点三万辆。", start: 10 },
  ];
  assert.equal(cardStartSec(spec, sentences, 30), 10);
  assert.equal(cardStartSec(spec, [{ text: "别的话。", start: 0 }], 30), 0);
});

test("白名单之外的信息卡模板一律丢弃", () => {
  assert.equal(draftInfoToSpec({ template: "TitleCard" }, ACCENT, 5, 2), null);
  assert.equal(draftInfoToSpec({ template: "EvilCard" }, ACCENT, 5, 2), null);
  assert.equal(draftInfoToSpec({}, ACCENT, 5, 2), null);
});

/** 变体只换排版，字段校验与基类一致 */
test("人物卡变体与基类共用同一套字段校验", () => {
  const good = { template: "PersonCard", title: "黄仁勋", role: "英伟达 CEO", line: "回归离谱" };
  for (const template of ["PersonCard", "PersonCardHero", "PersonCardCompact"]) {
    const spec = draftInfoToSpec({ ...good, template }, ACCENT, 5, 2);
    assert.ok(spec, `${template} 应当通过`);
    assert.equal(spec.compositionId, template);
    // 缺 role 与 line 时，变体也必须被丢掉
    assert.equal(draftInfoToSpec({ template, title: "只有名字" }, ACCENT, 5, 2), null, `${template} 只有名字不该通过`);
  }
});

test("对比卡变体与基类共用校验：缺一侧仍然丢掉", () => {
  for (const template of ["CompareCard", "CompareCardStacked"]) {
    const spec = draftInfoToSpec({ ...compareDraft, template }, ACCENT, 5, 2, ["#ff5a3c", "#3b82f6"]);
    assert.ok(spec, `${template} 应当通过`);
    assert.equal(spec.compositionId, template);
    const broken = { ...compareDraft, template, right: undefined };
    assert.equal(draftInfoToSpec(broken, ACCENT, 5, 2), null, `${template} 缺右栏不该通过`);
  }
});

test("数据卡变体与基类共用校验：没有主数字仍然丢掉", () => {
  for (const template of ["StatCard", "StatCardSplit"]) {
    const spec = draftInfoToSpec({ template, stat: { value: "32%" } }, ACCENT, 5, 2);
    assert.ok(spec, `${template} 应当通过`);
    assert.equal(spec.compositionId, template);
    assert.equal(draftInfoToSpec({ template, stat: {} }, ACCENT, 5, 2), null, `${template} 没有数字不该通过`);
  }
});

test("四种基类都能出卡，变体不改变内容字段", () => {
  const hero = draftInfoToSpec(
    { template: "PersonCardHero", title: "川普", role: "美国总统", line: "亲自出马" },
    ACCENT,
    5,
    2,
  );
  const plain = draftInfoToSpec(
    { template: "PersonCard", title: "川普", role: "美国总统", line: "亲自出马" },
    ACCENT,
    5,
    2,
  );
  assert.equal(hero?.title, plain?.title);
  assert.equal(hero?.role, plain?.role);
  assert.equal(hero?.line, plain?.line);
  // 但 id 与 compositionId 必须不同，否则缓存会互相顶掉
  assert.notEqual(hero?.id, plain?.id);
});

test("对比卡缺任一侧都不成立", () => {
  assert.ok(draftInfoToSpec(compareDraft, ACCENT, 5, 2));

  const noLeft = { ...compareDraft, left: undefined };
  assert.equal(draftInfoToSpec(noLeft, ACCENT, 5, 2), null);

  const emptyStance = { ...compareDraft, right: { name: "鲁比奥", stance: "  " } };
  assert.equal(draftInfoToSpec(emptyStance, ACCENT, 5, 2), null);
});

test("对比卡长机构名不再被截成省略号：11 字全名完整保留，超过 12 字才截", () => {
  const full = draftInfoToSpec(
    {
      ...compareDraft,
      left: { name: "熊津集团", stance: "说用途还是藏买家", quote: "熊津" },
      right: { name: "韩国出版协会与出版学会", stance: "呼吁立法", quote: "呼吁立法" },
    },
    ACCENT,
    5,
    2,
  );
  assert.ok(full?.compare);
  assert.equal(full.compare.right.name, "韩国出版协会与出版学会");
  // 超过 12 字才截，且保留省略号提示还有内容
  const tooLong = draftInfoToSpec(
    { ...compareDraft, right: { name: "韩国出版协会与出版学会联合全国出版社联名呼吁立法", stance: "呼吁立法" } },
    ACCENT,
    5,
    2,
  );
  assert.ok(tooLong?.compare);
  assert.ok([...tooLong.compare.right.name].length <= 13);
  assert.ok(tooLong.compare.right.name.endsWith("…"), "超过上限时补省略号");
});

test("对比卡保留备注，并清理超长文本", () => {
  const spec = draftInfoToSpec(
    { ...compareDraft, left: { name: "贝森特", stance: "立刻改口", note: "权力全靠川普" } },
    ACCENT,
    5,
    2,
  );
  assert.ok(spec?.compare);
  assert.equal(spec.compare.left.note, "权力全靠川普");

  // 上限 24 字：模型给的立场常在 20-30 字，截太短会把语义砍断
  const long = draftInfoToSpec(
    { ...compareDraft, left: { name: "贝森特", stance: "这是一个特别特别长的立场描述不该整句塞进来而且还继续往下写" } },
    ACCENT,
    5,
    2,
  );
  assert.ok(long?.compare);
  // 没标点可断时会补一个省略号，所以比上限多 1 个字
  assert.ok([...long.compare.left.stance].length <= 25, `立场被截断到 24 字内，实际 ${long.compare.left.stance}`);
  assert.ok(long.compare.left.stance.endsWith("…"), "硬切时补省略号，提示下文还有");
});

test("时间线少于两个节点就退回，因为构不成先后", () => {
  const one = draftInfoToSpec(
    { template: "TimelineCard", timeline: [{ time: "周一", text: "开始游说" }] },
    ACCENT,
    5,
    2,
  );
  assert.equal(one, null);

  const two = draftInfoToSpec(
    {
      template: "TimelineCard",
      title: "时间线",
      timeline: [
        { time: "周一", text: "开始游说" },
        { time: "周三", text: "川普出面" },
      ],
    },
    ACCENT,
    5,
    2,
  );
  assert.ok(two?.timeline);
  assert.equal(two.timeline.length, 2);
});

test("时间线卡没给标题时用通用标题，不重复节点", () => {
  const spec = draftInfoToSpec(
    {
      template: "TimelineCard",
      timeline: [
        { time: "1872年", text: "加州禁止竞业" },
        { time: "2024年", text: "新法堵漏" },
      ],
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.title, "时间线");
});

test("时间线重复的时间标签只留首个", () => {
  const spec = draftInfoToSpec(
    {
      template: "TimelineCard",
      title: "减值清账",
      timeline: [
        { time: "2020年", text: "一口气减值40亿" },
        { time: "2020年", text: "当年直接亏损" },
        { time: "2025年", text: "减值全清完" },
      ],
    },
    ACCENT,
    5,
    2,
  );
  assert.ok(spec?.timeline);
  assert.equal(spec.timeline.length, 2, "重复时间标签应被去重");
  assert.deepEqual(
    spec.timeline.map((node) => node.time),
    ["2020年", "2025年"],
  );
});

test("时间线的长日期不被截断", () => {
  const spec = draftInfoToSpec(
    {
      template: "TimelineCard",
      title: "清盘与见顶",
      timeline: [
        { time: "2000年头两个月", text: "又亏13%" },
        { time: "2000年3月30日", text: "宣布清盘" },
      ],
    },
    ACCENT,
    5,
    2,
  );
  assert.ok(spec?.timeline);
  assert.equal(spec.timeline[0]?.time, "2000年头两个月");
  assert.ok(!spec.timeline[0]?.time.includes("…"), "日期不该带省略号");
});

test("时间线标题与节点重名时换成通用标题", () => {
  const spec = draftInfoToSpec(
    {
      template: "TimelineCard",
      title: "纳指涨86%，他亏19%",
      timeline: [
        { time: "1999年", text: "纳指涨86%，他亏19%" },
        { time: "亏损后", text: "赎回压力铺天盖地" },
      ],
    },
    ACCENT,
    5,
    2,
  );
  assert.ok(spec?.timeline);
  assert.equal(spec.title, "时间线", "标题重复节点时换成通用标题，避免同一句话出现两次");
});

test("时间线节点缺时间或缺内容会被剔除", () => {
  const spec = draftInfoToSpec(
    {
      template: "TimelineCard",
      timeline: [
        { time: "周一", text: "开始游说" },
        { time: "", text: "没有时间" },
        { time: "周三", text: "川普出面" },
      ],
    },
    ACCENT,
    5,
    2,
  );
  assert.ok(spec?.timeline);
  assert.equal(spec.timeline.length, 2, "残缺节点应被剔除而不是原样保留");
});

test("数据卡没有主数字就不出", () => {
  assert.equal(draftInfoToSpec({ template: "StatCard", stat: { value: "" } }, ACCENT, 5, 2), null);
  assert.equal(draftInfoToSpec({ template: "StatCard" }, ACCENT, 5, 2), null);

  const ok = draftInfoToSpec(
    { template: "StatCard", title: "占比", stat: { value: "32%", note: "股市是家庭财富支柱" } },
    ACCENT,
    5,
    2,
  );
  assert.equal(ok?.stat?.value, "32%");
  assert.equal(ok?.stat?.bars, undefined, "没给柱状数据时不该凭空造");
});

test("数据卡的柱子过滤掉非正数与空标签", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "32%",
        bars: [
          { label: "股票", value: 32 },
          { label: "", value: 10 },
          { label: "房产", value: 0 },
          { label: "债券", value: 18 },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.ok(spec?.stat?.bars);
  // 空标签和 0 值被剔除，剩下两根有效柱子
  assert.equal(spec.stat.bars.length, 2);
  assert.equal(spec.stat.bars[0]?.label, "股票");
  assert.equal(spec.stat.bars[1]?.label, "债券");
});

test("柱子超过 6 根：尾部合并成「其他」，不静默丢弃", () => {
  /*
   * 旁白可能念了 8 个数。以前直接 slice 把后面的扔掉 ——
   * 画面放不下，也没交代剩下两项去哪了，数据卡的可信度就没了。
   * 现在画 6 根：前 5 根明细，第 6 根是尾部合计。
   */
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      title: "家庭财富构成",
      stat: {
        value: "32%",
        bars: [
          { label: "股票", value: 32 },
          { label: "房产", value: 28 },
          { label: "现金", value: 14 },
          { label: "债券", value: 9 },
          { label: "黄金", value: 7 },
          { label: "保险", value: 6 },
          { label: "信托", value: 4 },
          { label: "其他资产", value: 5 },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  const bars = spec?.stat?.bars ?? [];
  assert.equal(bars.length, 6, "最多 6 根");
  // 前 5 根保留明细，第 6 根是尾部合计：保险 6 + 信托 4 + 其他资产 5 = 15
  assert.equal(bars[0]?.label, "股票");
  assert.equal(bars[1]?.label, "房产");
  assert.equal(bars[2]?.label, "现金");
  assert.equal(bars[3]?.label, "债券");
  assert.equal(bars[4]?.label, "黄金");
  // 条数写进 label；hint 是拼在数值后的单位，不能放「3 项合计」
  assert.equal(bars[5]?.label, "其他（3 项）");
  assert.equal(bars[5]?.value, 15);
  assert.equal(bars[5]?.hint, undefined);
});

test("合并柱子时单位留在 hint，不会拼出「102 项合计」", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      title: "成本结构",
      stat: {
        value: "100万",
        bars: [
          { label: "A", value: 10, hint: "万" },
          { label: "B", value: 20, hint: "万" },
          { label: "C", value: 30, hint: "万" },
          { label: "D", value: 40, hint: "万" },
          { label: "E", value: 50, hint: "万" },
          { label: "F", value: 60, hint: "万" },
          { label: "G", value: 70, hint: "万" },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  const bars = spec?.stat?.bars ?? [];
  assert.equal(bars.length, 6);
  assert.equal(bars[5]?.label, "其他（2 项）");
  assert.equal(bars[5]?.value, 130);
  assert.equal(bars[5]?.hint, "万");
});

test("标题与大数字同词时真的清空标题，不再兜底回大数字", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      title: "日活破亿",
      stat: { value: "日活破亿", note: "一分钱会员费不收" },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.title, "");
  assert.equal(spec?.stat?.value, "日活破亿");
});

test("柱子正好 4 根：原样保留，不生成「其他」", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "32%",
        bars: [
          { label: "股票", value: 32 },
          { label: "房产", value: 28 },
          { label: "现金", value: 14 },
          { label: "债券", value: 9 },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  const bars = spec?.stat?.bars ?? [];
  assert.equal(bars.length, 4);
  assert.equal(bars[3]?.label, "债券");
});

test("柱子正好 6 根：六根全部按明细展示，最后一根保留原标题、不生成「其他」", () => {
  const six = [
    { label: "股票", value: 32 },
    { label: "房产", value: 28 },
    { label: "现金", value: 14 },
    { label: "债券", value: 9 },
    { label: "黄金", value: 7 },
    { label: "保险", value: 6 },
  ];
  const spec = draftInfoToSpec({ template: "StatCard", stat: { value: "32%", bars: six } }, ACCENT, 5, 2);
  const bars = spec?.stat?.bars ?? [];
  assert.equal(bars.length, 6);
  assert.deepEqual(
    bars.map((bar) => bar.label),
    ["股票", "房产", "现金", "债券", "黄金", "保险"],
  );
  assert.equal(bars[5]?.value, 6);
  // 7 根时才开始合并：只合并最后两根，前 5 根仍是明细
  const seven = draftInfoToSpec(
    { template: "StatCard", stat: { value: "32%", bars: [...six, { label: "信托", value: 4 }] } },
    ACCENT,
    5,
    2,
  );
  const merged = seven?.stat?.bars ?? [];
  assert.equal(merged.length, 6);
  assert.equal(merged[5]?.label, "其他（2 项）");
  assert.equal(merged[5]?.value, 10);
});

/** 柱子的两个来源问题：bars 放在卡片顶层，或 value 写成中文数字 */
test("bars 放在卡片顶层也要接住（模型就是这么给的）", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      caption: "流量大，但流量不值钱",
      bars: [
        { label: "下沉市场用户", value: 70, hint: "%" },
        { label: "一二线用户", value: 30, hint: "%" },
      ],
      stat: { value: "七成", note: "来自下沉市场", quote: "七成来自下沉市场，消费力有限" },
    },
    ACCENT,
    5,
    2,
    undefined,
    "七成来自下沉市场，消费力有限",
  );
  assert.ok(spec?.stat?.bars, "顶层 bars 不能被丢掉");
  assert.equal(spec.stat.bars.length, 2);
  assert.equal(spec.stat.bars[0]?.value, 70);
  /*
   * 顶层 caption 同样要接住 —— 但没给 title 时会提到板子顶部当标题。
   *
   * 实测整片三张数据卡 title 全为空，卡面顶部只剩一行灰字。
   * 这里 caption 顶上标题位，同一句话若同时留在 stat.caption，
   * 就会在板子顶部和数字上方各出现一次，所以原位置清空。
   */
  assert.equal(spec.title, "流量大，但流量不值钱");
  assert.equal(spec.stat.caption, undefined);
});

/** 要点不能与 caption 重复 */
test("与 caption 重复的要点要被丢掉", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      title: "日活与成本",
      stat: { value: "1亿", caption: "日活破亿，不收会员费", quote: "日活破亿，一分钱会员费不收" },
      beats: [
        { text: "日活破亿不收会员费", quote: "日活破亿，一分钱会员费不收" },
        { text: "靠广告", quote: "靠广告" },
        { text: "几十万拍一部", quote: "几十万就拍完" },
      ],
    },
    ACCENT,
    5,
    2,
    undefined,
    "日活破亿，一分钱会员费不收。靠广告，一部短剧几十万就拍完。",
  );
  assert.equal(spec?.stat?.caption, "日活破亿，不收会员费");
  const texts = spec?.beats?.map((b) => b.text) ?? [];
  assert.ok(!texts.includes("日活破亿不收会员费"), `重复的要点还在：${texts.join("/")}`);
  assert.ok(texts.length >= 2, "去掉重复后仍应留下两条要点");
});

/** note 已覆盖的要点整条丢弃 */
test("被 note 完整包含的要点要丢掉，note 是概括时则保留", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      title: "日活与成本",
      stat: {
        value: "1亿",
        note: "日活破亿，不收会员费，靠广告",
        quote: "日活破亿，一分钱会员费不收",
      },
      beats: [
        // 整条被 note 说完
        { text: "日活破亿", quote: "日活破亿，一分钱会员费不收" },
        // note 只说了「靠广告」，这条给出的是具体做法，不算重复
        { text: "每集插一段广告", quote: "每看一集就插一段" },
        { text: "一部几十万拍完", quote: "几十万就拍完" },
      ],
    },
    ACCENT,
    5,
    2,
    undefined,
    "日活破亿，一分钱会员费不收。每看一集就插一段。几十万就拍完。",
  );
  const texts = spec?.beats?.map((b) => b.text) ?? [];
  assert.ok(!texts.includes("日活破亿"), `被 note 说完的要点还在：${texts.join("/")}`);
  // note 只是概括、要点是细节时不能误删
  assert.ok(texts.includes("每集插一段广告"), `独立的要点不该被删：${texts.join("/")}`);
});

test("只换同义词的重复也要认出来：停留时间就是收入 / 就是钱", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      title: "短剧节奏",
      stat: { value: "3秒", caption: "节奏快得离谱", note: "停留时间就是收入", quote: "停留时间就是收入" },
      beats: [
        { text: "三秒一个反转", quote: "三秒一个反转" },
        { text: "停留时间就是钱", quote: "停留时间就是钱" },
      ],
    },
    ACCENT,
    5,
    2,
    undefined,
    "三秒一个反转，十秒一个爽点。停留时间就是收入。",
  );
  const texts = spec?.beats?.map((b) => b.text) ?? [];
  assert.ok(!texts.includes("停留时间就是钱"), `同义改写的重复还在：${texts.join("/")}`);
});

/** 以省略号收尾的 note 是残句，不上屏 */
test("以省略号结尾的残句 note 要丢掉", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      title: "用户结构",
      stat: { value: "七成", caption: "来自下沉市场", note: "但七成来自下沉市…", quote: "七成来自下沉市场" },
    },
    ACCENT,
    28,
    3,
    undefined,
    "更麻烦的是用户结构。七成来自下沉市场，消费力有限。",
  );
  assert.equal(spec?.stat?.note, undefined, `残句还在：${spec?.stat?.note}`);
  // caption 没被标题借走时留在原位
  assert.equal(spec?.title, "用户结构");
  assert.equal(spec?.stat?.caption, "来自下沉市场");
});

test("中文数字与约数的解析口径", () => {
  // 阿拉伯数字：小数与带单位都能认
  assert.equal(parseBarValue(32), 32);
  assert.equal(parseBarValue("32"), 32);
  assert.equal(parseBarValue("3秒"), 3);
  assert.equal(parseBarValue("1.5"), 1.5);

  // 中文数字
  assert.equal(parseBarValue("七"), 7);
  assert.equal(parseBarValue("十"), 10);
  assert.equal(parseBarValue("三"), 3);
  assert.equal(parseBarValue("一百二十"), 120);
  assert.equal(parseBarValue("两千"), 2000);
  // 「成」是十分之一：七成 = 70，与 70% 同量级
  assert.equal(parseBarValue("七成"), 70);
  assert.equal(parseBarValue("0.5成"), 5);

  // 量级单位要连乘：三千万 = 3000 万，不是 3000 + 1000
  assert.equal(parseBarValue("三千万"), 3e7);
  assert.equal(parseBarValue("五百万"), 5e6);
  assert.equal(parseBarValue("十万"), 1e5);
  assert.equal(parseBarValue("十二万"), 1.2e5);
  assert.equal(parseBarValue("一亿五千万"), 1.5e8);
  assert.equal(parseBarValue("一万二千"), 1.2e4);

  // 中文小数点
  assert.equal(parseBarValue("一点五"), 1.5);
  assert.equal(parseBarValue("两点三"), 2.3);

  // 阿拉伯数字带中文量级
  assert.equal(parseBarValue("1.2亿"), 1.2e8);
  assert.equal(parseBarValue("3.5万"), 35000);
  assert.equal(parseBarValue("30万元"), 30 * 1e4);
  assert.equal(parseBarValue("1,200"), 1200);

  // 约数还原不出确切值，返回 null 让柱子被丢掉（拿约数画长度毫无意义）
  assert.equal(parseBarValue("几十万"), null);
  assert.equal(parseBarValue("破亿"), null);
  assert.equal(parseBarValue("上百"), null);
  assert.equal(parseBarValue(""), null);
  assert.equal(parseBarValue(undefined), null);
  assert.equal(parseBarValue(0), null);
  assert.equal(parseBarValue(-5), null);
});

test("中文数字的柱子不能因为 NaN 被整根丢掉", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "七成",
        note: "来自下沉市场",
        bars: [
          { label: "下沉市场", value: "七成", hint: "成" },
          { label: "一二线", value: "三成", hint: "成" },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  const bars = spec?.stat?.bars ?? [];
  assert.equal(bars.length, 2, "两根柱子都要留下");
  assert.equal(bars[0]?.value, 70);
  assert.equal(bars[1]?.value, 30);
});

/** value 可能是数字类型，要先转成字符串 */
test("大数字是数字类型时也要接住", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: 100000000,
        note: "日活破亿",
        bars: [{ label: "日活", value: 100000000, hint: "人" }],
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.ok(spec, "数字型 value 不该让整张卡作废");
  // 数字型 value 走同一条缩写链路，1 亿不会写成九个零
  assert.equal(spec.stat?.value, "1 亿");
});

/** note 不能复述柱子已经画出的数字 */
test("note 里的数字柱子已经画过就丢掉，别把同一组数说两遍", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "30倍",
        caption: "目标是全球AI芯片总产量的倍数",
        note: "全球AI芯片总产量只有35到45吉瓦",
        bars: [
          { label: "目标产能", value: 1000, hint: "吉瓦" },
          { label: "全球AI芯片", value: 45, hint: "吉瓦" },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.stat?.note, undefined, `复述柱子的 note 还在：${spec?.stat?.note}`);
});

test("note 讲的是柱子以外的数就保留", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "75.6亿",
        caption: "AI业务单季营收",
        note: "同比暴涨830%，首次超过星链",
        bars: [
          { label: "AI业务", value: 75.6, hint: "亿" },
          { label: "星链", value: 113, hint: "亿" },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.stat?.note, "同比暴涨830%，首次超过星链");
});

/** 只比数值会把「3 个月前」误判成复述柱子「3 家」 */
test("note 数字撞上柱值但单位不同时不丢", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "3家",
        caption: "门店扩张速度",
        note: "3 个月前才开出第一家",
        bars: [
          { label: "门店", value: 3, hint: "家" },
          { label: "目标", value: 20, hint: "家" },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.stat?.note, "3 个月前才开出第一家");
});

test("柱子没写单位时，note 里同数字不算复述", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "3家",
        caption: "门店扩张速度",
        note: "3 个月前才开出第一家",
        bars: [
          { label: "门店", value: 3 },
          { label: "目标", value: 20 },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.stat?.note, "3 个月前才开出第一家");
});

test("只有一根柱子就不画，单条满格横杠没有信息量", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: { value: "1 亿", note: "日活破亿", bars: [{ label: "日活", value: 100000000, hint: "人" }] },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.stat?.bars, undefined);
});

/** 柱子共用一把尺子：单位不同或量级差百倍就不画 */
test("量纲不一致的柱子整组丢掉，别画成误导图", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "1 亿",
        note: "日活破亿",
        bars: [
          { label: "日活", value: 100000000, hint: "人" },
          { label: "单部制作成本", value: 300000, hint: "元" },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.ok(spec, "卡片本身留着");
  assert.equal(spec.stat?.bars, undefined, "人和元不能共用一把尺子，整组不要");
});

test("单位相同但量级差 100 倍以上也不要", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "12 亿",
        bars: [
          { label: "头部", value: 1200000000, hint: "人" },
          { label: "长尾", value: 100000, hint: "人" },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  // 短的那根只剩千分之一高度，等于没画
  assert.equal(spec?.stat?.bars, undefined);
});

test("量纲一致的柱子正常保留", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "3",
        note: "三秒一个反转",
        bars: [
          { label: "反转", value: 3, hint: "秒" },
          { label: "爽点", value: 10, hint: "秒" },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.stat?.bars?.length, 2);
});

test("上屏大数字按万亿缩写，别让观众数零", () => {
  assert.equal(abbreviateNumber("100000000"), "1 亿");
  assert.equal(abbreviateNumber("300000"), "30 万");
  assert.equal(abbreviateNumber("125000000"), "1.25 亿");
  // 不需要缩写的原样留着
  assert.equal(abbreviateNumber("1200"), "1200");
  assert.equal(abbreviateNumber("32%"), "32%");
  assert.equal(abbreviateNumber("1 亿"), "1 亿");

  const spec = draftInfoToSpec({ template: "StatCard", stat: { value: 100000000, note: "日活破亿" } }, ACCENT, 5, 2);
  assert.equal(spec?.stat?.value, "1 亿");
});

/** note 是某个要点的半截时不显示 */
test("note 只是要点的半截话就丢掉", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: { value: "3秒", note: "一个反转" },
      beats: [
        { text: "三秒一个反转", quote: "三秒一个反转" },
        { text: "十秒一个爽点", quote: "十秒一个爽点" },
        { text: "停留时间就是钱", quote: "停留时间就是钱" },
      ],
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.stat?.note, undefined, "半截话不该上屏");
});

/** note 用注释的长度上限，不能被标题的 14 字卡住 */
test("note 按注释长度限制，不会被标题上限截断", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "1太瓦",
        caption: "芯片厂目标年产一太瓦",
        note: "全球AI芯片总产量仅35到45吉瓦",
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.stat?.note, "全球AI芯片总产量仅35到45吉瓦");
});

test("完整的 note 不受影响", () => {
  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: { value: "3秒", note: "节奏快得离谱" },
      beats: [
        { text: "三秒一个反转", quote: "三秒一个反转" },
        { text: "十秒一个爽点", quote: "十秒一个爽点" },
        { text: "停留时间就是钱", quote: "停留时间就是钱" },
      ],
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.stat?.note, "节奏快得离谱");
});

test("hint 里重复的数值要剥掉，只留单位", () => {
  // 渲染侧现在拼「数值+单位」，hint 带数值会变成「3232%」
  assert.equal(unitOf("32%"), "%");
  assert.equal(unitOf("7 盎司"), "盎司");
  assert.equal(unitOf("秒"), "秒");
  assert.equal(unitOf(""), "");

  const spec = draftInfoToSpec(
    {
      template: "StatCard",
      stat: {
        value: "32%",
        bars: [
          { label: "股票", value: 32, hint: "32%" },
          { label: "债券", value: 18, hint: "18%" },
        ],
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(spec?.stat?.bars?.[0]?.hint, "%");
});

test("人物卡必须同时有身份或判断，只有名字不成立", () => {
  assert.equal(draftInfoToSpec({ template: "PersonCard", title: "黄仁勋" }, ACCENT, 5, 2), null);
  const ok = draftInfoToSpec({ template: "PersonCard", title: "黄仁勋", role: "英伟达 CEO" }, ACCENT, 5, 2);
  assert.equal(ok?.title, "黄仁勋");
  assert.equal(ok?.role, "英伟达 CEO");
});

test("生成的卡片带段号与稳定 id，便于去重与缓存", () => {
  const a = draftInfoToSpec(compareDraft, ACCENT, 5, 3);
  const b = draftInfoToSpec(compareDraft, ACCENT, 5, 3);
  assert.equal(a?.id, b?.id);
  assert.equal(a?.paragraph, 3);
  assert.equal(a?.kind, "info");
  assert.equal(a?.durationSec, 5);
});

/** 超长文案优先在标点处断开，不硬切半句 */
test("超长文案优先按标点断句，不硬切", () => {
  const spec = draftInfoToSpec(
    {
      template: "CompareCard",
      // 中性标题且明显超过 20 字上限，用来验证断句；避开「标题不能复述人名」的规则
      title: "改口与沉默：同一件事上两个完全不同位置的人各自的选择",
      left: { name: "贝森特", stance: "没有根基，老板一发话就改口" },
      right: { name: "鲁比奥", stance: "国会根基深，沉默更有信息" },
    },
    ACCENT,
    5,
    3,
  );
  assert.ok(spec?.title);
  assert.ok([...spec.title].length <= 20, `超上限：${spec.title}`);
  assert.equal(spec.title, "改口与沉默", "应在冒号处断开，而不是切成 20 字");
});

/** 标题不重复左右栏已有的人名 */
test("对比卡标题不复述左右人名", () => {
  const spec = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "贝森特 vs 鲁比奥：改口与沉默",
      left: { name: "贝森特", stance: "立刻改口" },
      right: { name: "鲁比奥", stance: "选择沉默" },
    },
    ACCENT,
    5,
    3,
  );
  assert.ok(spec?.title);
  assert.ok(!spec.title.includes("贝森特"), `标题不该出现左栏人名：${spec.title}`);
  assert.ok(!spec.title.includes("鲁比奥"), `标题不该出现右栏人名：${spec.title}`);
});

test("对比卡标题不重复时原样保留", () => {
  const spec = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "两种反应",
      left: { name: "贝森特", stance: "立刻改口" },
      right: { name: "鲁比奥", stance: "选择沉默" },
    },
    ACCENT,
    5,
    3,
  );
  assert.equal(spec?.title, "两种反应");
});

test("兜底标题相同的对比卡，主题键按左右人名区分", () => {
  const first = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "贝森特 vs 鲁比奥",
      left: { name: "贝森特", stance: "立刻改口" },
      right: { name: "鲁比奥", stance: "选择沉默" },
    },
    ACCENT,
    5,
    1,
  );
  const second = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "雇主 vs 员工",
      left: { name: "雇主", stance: "纸作废" },
      right: { name: "员工", stance: "能告" },
    },
    ACCENT,
    5,
    14,
  );
  assert.equal(first?.title, "两种反应");
  assert.equal(second?.title, "两种反应");
  assert.notEqual(cardTopicKey(first!), cardTopicKey(second!));
  assert.equal(cardTopicKey(first!), "贝森特 vs 鲁比奥");
  // 真正同一对立面仍能挡住重复
  const duplicate = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "又一种说法",
      left: { name: "贝森特", stance: "改口" },
      right: { name: "鲁比奥", stance: "沉默" },
    },
    ACCENT,
    5,
    16,
  );
  assert.equal(cardTopicKey(duplicate!), cardTopicKey(first!));
});

/** 右栏对照色要由后端赋值，否则永远用默认蓝 */
test("对比卡右栏要有与左栏相反的冷暖色", () => {
  const palette = [ACCENT, "#3b82f6", "#22c55e", "#eab308", "#a855f7", "#f97316"];
  const spec = draftInfoToSpec(compareDraft, ACCENT, 5, 2, palette);
  assert.ok(spec?.rightAccent, "右栏必须拿到一个颜色");
  assert.notEqual(spec.rightAccent.toLowerCase(), ACCENT.toLowerCase(), "右栏不能和左栏同色");
  // 主色是暖橙，右栏应当落在冷色区
  assert.equal(spec.rightAccent, "#3b82f6");
});

test("主色是冷色时，右栏改取暖色", () => {
  const cool = "#3b82f6";
  const palette = [cool, ACCENT, "#22c55e", "#eab308", "#a855f7", "#f97316"];
  const spec = draftInfoToSpec(compareDraft, cool, 5, 2, palette);
  assert.ok(spec?.rightAccent);
  assert.notEqual(spec.rightAccent.toLowerCase(), cool.toLowerCase());
  // 不再死守蓝色，改成一个暖色
  assert.equal(spec.rightAccent, ACCENT);
});

test("色板为空也不崩，右栏仍有颜色", () => {
  const spec = draftInfoToSpec(compareDraft, ACCENT, 5, 2);
  assert.ok(spec?.rightAccent);
  assert.notEqual(spec.rightAccent.toLowerCase(), ACCENT.toLowerCase());
});

/** 右栏色不跟着收敛进色板，否则两栏会同色 */
test("归一化主色时不把右栏对照色也吞掉", () => {
  const palette = ["#ff5a3c", "#3b82f6", "#22c55e"];
  const spec = draftInfoToSpec(compareDraft, "#ff5a3c", 5, 2, palette);
  assert.equal(spec?.rightAccent, "#3b82f6");
});

/** 头像字只认模型显式给出的单个汉字 */
test("头像字只接受单个汉字", () => {
  assert.equal(avatarChar("黄"), "黄");
  assert.equal(avatarChar(" 张 "), "张");
  // 音译名的首字不该被当成姓
  assert.equal(avatarChar(""), "");
  assert.equal(avatarChar("川普"), "", "两个字的姓名不能直接当头像字");
  assert.equal(avatarChar("A"), "", "非汉字不接受");
  assert.equal(avatarChar("1"), "", "数字不接受");
  assert.equal(avatarChar("？"), "", "占位符不接受");
  assert.equal(avatarChar(undefined), "");
  assert.equal(avatarChar(null), "");
});

test("中文名给姓氏则用字，音译名留空则无字", () => {
  const chinese = draftInfoToSpec(
    { template: "PersonCard", title: "黄仁勋", avatar: "黄", role: "英伟达 CEO", line: "回归离谱" },
    ACCENT,
    5,
    2,
  );
  assert.equal(chinese?.avatar, "黄");

  const translated = draftInfoToSpec(
    { template: "PersonCard", title: "川普", avatar: "", role: "美国总统", line: "亲自出马" },
    ACCENT,
    5,
    2,
  );
  assert.equal(translated?.avatar, undefined, "音译名不该有头像字");

  // 模型硬给两个字也必须被拒
  const wrong = draftInfoToSpec(
    { template: "PersonCard", title: "川普", avatar: "川普", role: "美国总统", line: "亲自出马" },
    ACCENT,
    5,
    2,
  );
  assert.equal(wrong?.avatar, undefined);
});

test("头像字进指纹：改了头像必须重渲", () => {
  const withA = draftInfoToSpec(
    { template: "PersonCard", title: "黄仁勋", avatar: "黄", role: "CEO", line: "x" },
    ACCENT,
    5,
    2,
  );
  const withB = draftInfoToSpec(
    { template: "PersonCard", title: "黄仁勋", avatar: "仁", role: "CEO", line: "x" },
    ACCENT,
    5,
    2,
  );
  assert.ok(withA && withB);
  // draftInfoToSpec 还没算指纹（normalizeSpec 才做），这里直接比指纹函数
  assert.notEqual(cardFingerprint(withA, 1080, 1920, 24), cardFingerprint(withB, 1080, 1920, 24));
});

// ——— 逐条上屏（beats） ———

const SENTENCES = [
  { text: "总统亲自下场，一个一个去说服董事会里的人。", start: 0.7 },
  { text: "这已经不是他第一次这么干了。", start: 4.9 },
  { text: "股市跌成那样，他自己手里的股票也在跟着亏钱。", start: 8.9 },
];

test("台词片段能对齐到分句，忽略标点与空白", () => {
  assert.equal(resolveQuote("总统亲自下场", SENTENCES), 0.7);
  assert.equal(resolveQuote("他 自己 手里的股票", SENTENCES), 8.9);
  // 片段落在句子中间也要对上
  assert.equal(resolveQuote("跟着亏钱", SENTENCES), 8.9);
});

test("对不上的片段返回 null，不猜时间", () => {
  assert.equal(resolveQuote("他从没这么干过", SENTENCES), null);
  assert.equal(resolveQuote("", SENTENCES), null);
  assert.equal(resolveQuote("总", SENTENCES), null);
});

test("同一句里的两个片段按字符位置错开，不挤在句子起点", () => {
  const timed = [
    { text: "二零二九年前中资持股上限两成，二零三零年起收成一成五。", start: 35.23, duration: 4.97 },
    { text: "结果奔驰差点没进来。", start: 43.19, duration: 1.49 },
  ];
  const first = resolveQuote("二零二九年前", timed);
  const second = resolveQuote("二零三零年起", timed);
  assert.equal(first, 35.23);
  assert.ok(second !== null && second > 35.23 && second < 40.2);
  // 后一句里不在句首的片段同样按位置错开
  const late = resolveQuote("奔驰差点", timed);
  assert.ok(late !== null && late > 43.19 && late < 44.68);
});

test("时间线节点按 quote 得到各自时刻，对不上的节点保留 null", () => {
  const timed = [{ text: "二零二九年前中资持股上限两成，二零三零年起收成一成五。", start: 35.23, duration: 4.97 }];
  const at = timelineTimes(
    [
      { time: "2029年前", text: "上限两成", quote: "二零二九年前" },
      { time: "2030年起", text: "收成一成五", quote: "二零三零年起" },
      { time: "当下", text: "北汽吉利卡线", quote: "这句台词里没有" },
    ],
    timed,
  );
  assert.ok(at);
  assert.equal(at[0], 35.23);
  const first = at[0];
  const second = at[1];
  assert.ok(first !== null && first !== undefined && second !== null && second !== undefined);
  assert.ok(second > first);
  assert.equal(at[2], null);
});

test("要点按时间排序，对不上的丢掉", () => {
  const beats = [
    { text: "股价也在亏", quote: "手里的股票也在跟着亏钱" },
    { text: "亲自出马", quote: "总统亲自下场" },
    { text: "不存在的一条", quote: "这段台词里根本没有" },
  ];
  const resolved = resolveBeats(beats, SENTENCES);
  assert.deepEqual(
    resolved?.map((b) => b.text),
    ["亲自出马", "股价也在亏"],
  );
  assert.equal(resolved?.[0]?.at, 0.7);
  assert.equal(resolved?.[1]?.at, 8.9);
});

test("只剩一条要点就整组丢掉：一条单独出现等于把静态卡推迟一秒", () => {
  assert.equal(resolveBeats([{ text: "亲自出马", quote: "总统亲自下场" }], SENTENCES), undefined);
  assert.equal(resolveBeats(undefined, SENTENCES), undefined);
  assert.equal(resolveBeats([{ text: "A", quote: "总统" }], []), undefined);
});

/** 主题键不能为空串：空串会让 includes("") 恒真，后面每段都被跳过 */
test("没有标题的数据卡也要给出非空主题键，且键要能区分不同页", () => {
  const mk = (value: string, caption: string) =>
    draftInfoToSpec(
      { template: "StatCard", stat: { value, caption, quote: "七成来自下沉市场，消费力有限" } },
      ACCENT,
      5,
      2,
      undefined,
      "七成来自下沉市场，消费力有限",
    )!;
  const a = mk("七成", "来自下沉市场");
  const b = mk("3秒", "节奏快得离谱");
  assert.notEqual(cardTopicKey(a), "");
  assert.notEqual(cardTopicKey(b), "");
  // 两页讲的是不同的事，键不能撞在一起
  assert.notEqual(cardTopicKey(a), cardTopicKey(b));
});

test("要点贴到片尾时逐条往前收，末条至少留 1.6 秒", () => {
  const sentences = [
    { text: "日活见顶了。", start: 3.2 },
    { text: "广告单价还在往下滑。", start: 6.5 },
    { text: "流量大，但流量不值钱。", start: 27.3 },
  ];
  const beats = [
    { text: "日活见顶", quote: "日活见顶了" },
    { text: "广告单价下滑", quote: "广告单价还在往下滑" },
    { text: "流量不值钱", quote: "流量大，但流量不值钱" },
  ];
  const out = resolveBeats(beats, sentences, 28.5)!;
  assert.ok(out[out.length - 1]!.at <= 28.5 - 1.6, `末条太靠后：${out[out.length - 1]!.at}`);
  // 相邻两条不能挤在一起，否则读起来像同时出现
  for (let i = 1; i < out.length; i++) {
    assert.ok(out[i]!.at - out[i - 1]!.at >= 1.2, `第 ${i} 条跟前一条挤在一起`);
  }
  // 不传时长时保持原始定位，别影响只做定位的场景
  assert.equal(resolveBeats(beats, sentences)![2]!.at, 27.3);
});

test("人物卡的要点要过校验：至少两条、单条有长度上限", () => {
  const draft: DraftInfoCard = {
    template: "PersonCard",
    title: "川普",
    role: "美国总统",
    beats: [
      { text: "亲自出马逐个说服董事会的所有人", quote: "总统亲自下场" },
      { text: "股价也在亏", quote: "手里的股票也在跟着亏钱" },
    ],
  };
  const spec = draftInfoToSpec(draft, ACCENT, 5, 2);
  assert.equal(spec?.beats?.length, 2);
  // 14 字上限，截断时末尾补一个「…」占位，所以实际最多 15 个字符
  assert.ok([...(spec?.beats?.[0]?.text ?? "")].length <= 15, spec?.beats?.[0]?.text ?? "");

  // 只有一条要点：不成立，退回静态的一句判断
  const [firstBeat] = draft.beats ?? [];
  const single = draftInfoToSpec({ ...draft, beats: [firstBeat!] }, ACCENT, 5, 2);
  assert.equal(single?.beats, undefined);

  // 片段太短会误匹配到别的句子，直接丢
  const shortQuote = draftInfoToSpec(
    {
      ...draft,
      beats: [
        { text: "甲", quote: "总" },
        { text: "乙", quote: "股" },
      ],
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(shortQuote?.beats, undefined);
});

test("对比卡两栏的台词定位要落库", () => {
  const spec = draftInfoToSpec(
    {
      ...compareDraft,
      left: { name: "贝森特", stance: "立刻改口", quote: "总统亲自下场" },
      right: { name: "鲁比奥", stance: "选择沉默" },
    },
    ACCENT,
    5,
    3,
  );
  assert.equal(spec?.compare?.left.quote, "总统亲自下场");
  assert.equal(spec?.compare?.right.quote, undefined);
});

test("卡面文案变了，指纹就要变（否则改了没反应）", () => {
  const base = draftInfoToSpec(compareDraft, ACCENT, 5, 2)!;
  const changed = draftInfoToSpec({ ...compareDraft, left: { name: "贝森特", stance: "装作没听见" } }, ACCENT, 5, 2)!;
  const fp = (spec: typeof base) => cardFingerprint(spec, 1080, 1920, 24);
  assert.notEqual(fp(base), fp(changed));
});

test("数据卡的上屏出处进指纹，换了定位台词就要重渲图层", () => {
  const spec = draftInfoToSpec(
    { template: "StatCard", title: "出口数据", stat: { value: "1030.3万辆", quote: "今年一到十一月" } },
    ACCENT,
    5,
    1,
    undefined,
    "今年一到十一月，中国汽车出口一千零三十点三万辆。",
  )!;
  assert.notEqual(
    cardFingerprint(spec, 1080, 1920, 24),
    cardFingerprint({ ...spec, statQuote: "同比增长百分之六十二点四" }, 1080, 1920, 24),
  );
});

// ——— 对比卡两栏的出现时序 ———

const pair = (lq: string, rq: string) => ({
  left: { name: "贝森特", stance: "立刻改口", quote: lq },
  right: { name: "鲁比奥", stance: "选择沉默", quote: rq },
});

test("两栏都对齐上：左栏不晚于右栏", () => {
  const t = compareTimes(pair("总统亲自下场", "跟着亏钱"), SENTENCES);
  assert.equal(t?.left, 0.7);
  assert.equal(t?.right, 8.9);
});

test("模型把两栏台词的顺序写反了：仍按时间先后，不按模型给的左右", () => {
  /*
   * 卡片讲的是「A 却 B」，视觉上必须先亮 A。模型经常把 quote 填反，
   * 照搬会让右栏先出现，读起来是反的。
   */
  const t = compareTimes(pair("跟着亏钱", "总统亲自下场"), SENTENCES);
  assert.equal(t?.left, 0.7);
  assert.equal(t?.right, 8.9);
});

test("只对齐上一栏：另一栏错开 0.4 秒，不重叠", () => {
  const onlyLeft = compareTimes(pair("总统亲自下场", "对不上的台词"), SENTENCES);
  assert.equal(onlyLeft?.left, 0.7);
  assert.equal(onlyLeft?.right, 1.1);

  const onlyRight = compareTimes(pair("对不上的台词", "跟着亏钱"), SENTENCES);
  assert.equal(onlyRight?.right, 8.9);
  assert.equal(onlyRight?.left, 8.5);
});

test("全程对不上：返回 undefined，卡片退回静态版式", () => {
  assert.equal(compareTimes(pair("没有这句", "也没有这句"), SENTENCES), undefined);
  assert.equal(compareTimes(undefined, SENTENCES), undefined);
  assert.equal(compareTimes(pair("总统亲自下场", "跟着亏钱"), []), undefined);
});

/** 硬切补的省略号也占一个字，正文要按 max-1 切 */
test("字数硬切后加上省略号，结果仍不超过上限", () => {
  const long = "一二三四五六七八九十甲乙丙丁戊己庚辛壬癸";
  for (const max of [3, 4, 8, 12, 14]) {
    const out = cleanCardText(long, max);
    const len = [...out].length;
    assert.ok(len <= max, `max=${max} 却输出了 ${len} 字：${out}`);
    assert.ok(out.endsWith("…"), `截断后应带省略号：${out}`);
  }
  // 正好等于上限时不截断，也就不该补省略号
  assert.equal(cleanCardText(long, 20), long);
});

/** 拉丁姓名不能切在词中间，否则「Martin Shkreli」上屏只剩「Martin」 */ test("带空格的名字在词边界截断，不留半截单词", () => {
  // 拉丁按半个汉字算宽度，放不下时才在空格处断开
  const out = cleanCardText("Martin Shkreli 前对冲基金经理以及别的一长串后缀", 18, {
    ellipsisOnWordBreak: false,
  });
  assert.equal(out, "Martin Shkreli");
  assert.ok(!out.includes("…"), "词边界截断不该补省略号");
});

test("其他字段在空格处截断要补省略号，不能假装话说完了", () => {
  assert.equal(cleanCardText("OpenAI 的 GPT-5 与算力军备竞赛", 14), "OpenAI 的 GPT-5…");
});

test("拉丁专有名词按显示宽度算，不被中文字数上限误伤", () => {
  assert.equal(cleanCardText("Martin Shkreli 前对冲基金经理", 18), "Martin Shkreli 前对冲基金经理");
  assert.equal(cleanCardText("Anthropic每月付12.5亿租算力", 14), "Anthropic每月付12.5亿租算力");
});

test("能放下的拉丁全名原样保留", () => {
  assert.equal(cleanCardText("Martin Shkreli", 18), "Martin Shkreli");
  assert.equal(cleanCardText("Dan Roberts", 18), "Dan Roberts");
});

// ——— 溯源校验：卡面内容必须指得回台词 ———

const GROUND_P6 = [
  "那不怕核心机密被带走？",
  "怕，但不许用竞业锁人。",
  "那靠什么防？",
  "靠保密协议和专利。",
  "走法律途径，不锁人。",
  "所以是换了个笼子，门开着。",
  "对，能走，但东西不能拿。",
].join(" ");

test("对比卡两侧都引不到原句时整张丢掉", () => {
  assert.equal(draftInfoToSpec(compareDraft, ACCENT, 5, 6, [], GROUND_P6), null);

  const ok = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "锁人还是锁秘密",
      left: { name: "竞业锁人", stance: "人走不了", quote: "不许用竞业锁人" },
      right: { name: "保密协议与专利", stance: "能走但东西不能拿", quote: "靠保密协议和专利" },
    },
    ACCENT,
    5,
    6,
    [],
    GROUND_P6,
  );
  assert.ok(ok?.compare);
});

test("对比卡只有一侧有出处也不成立", () => {
  const spec = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "两种反应",
      left: { name: "雇主", stance: "纸作废", quote: "不许用竞业锁人" },
      right: { name: "员工", stance: "能告", quote: "这句台词里根本没有" },
    },
    ACCENT,
    5,
    6,
    [],
    GROUND_P6,
  );
  assert.equal(spec, null);
});

test("过短的引用不构成出处", () => {
  const spec = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "两派",
      left: { name: "甲", stance: "甲", quote: "这" },
      right: { name: "乙", stance: "乙", quote: "对" },
    },
    ACCENT,
    5,
    6,
    [],
    GROUND_P6,
  );
  assert.equal(spec, null);
});

test("时间线节点指不回原句的被剔除，剩不到两条整张丢弃", () => {
  const ground = "五七年他八个手下集体跑路。出去创办了仙童。仙童后来分裂，跑出了Intel和AMD。";

  const oneLeft = draftInfoToSpec(
    {
      template: "TimelineCard",
      title: "从肖克利到Intel",
      timeline: [
        { time: "1957", text: "八人出走", quote: "五七年他八个手下集体跑路" },
        { time: "编的", text: "编的节点", quote: "这句话台词里没有" },
      ],
    },
    ACCENT,
    5,
    3,
    [],
    ground,
  );
  assert.equal(oneLeft, null, "只剩一条节点构不成先后，整张退回实拍");

  const two = draftInfoToSpec(
    {
      template: "TimelineCard",
      title: "从肖克利到Intel",
      timeline: [
        { time: "1957", text: "八人出走", quote: "五七年他八个手下集体跑路" },
        { time: "之后", text: "创办仙童", quote: "出去创办了仙童" },
      ],
    },
    ACCENT,
    5,
    3,
    [],
    ground,
  );
  assert.equal(two?.timeline?.length, 2);
});

test("时间线节点保留 quote，合成阶段才能按台词点亮", () => {
  const ground = "二零二九年前中资持股上限两成，二零三零年起收成一成五。结果奔驰差点没进来。";
  const spec = draftInfoToSpec(
    {
      template: "TimelineCard",
      title: "中资持股禁令时间线",
      timeline: [
        { time: "2029年前", text: "上限两成", quote: "二零二九年前中资持股上限两成" },
        { time: "2030年起", text: "收成一成五", quote: "二零三零年起收成一成五" },
      ],
    },
    ACCENT,
    5,
    2,
    [],
    ground,
  );
  assert.ok(spec?.timeline);
  assert.equal(spec.timeline[0]?.quote, "二零二九年前中资持股上限两成");
  assert.equal(spec.timeline[1]?.quote, "二零三零年起收成一成五");
});

test("人物卡没有能对上原句的判断，整张不出", () => {
  const ground = "好家伙，裂变出半个芯片业。整条链子七十年没断过。";

  assert.equal(
    draftInfoToSpec(
      { template: "PersonCard", title: "黄仁勋", role: "英伟达 CEO", line: "亲自出马" },
      ACCENT,
      5,
      4,
      [],
      ground,
    ),
    null,
  );

  const ok = draftInfoToSpec(
    { template: "PersonCard", title: "黄仁勋", role: "英伟达 CEO", line: "亲自出马", lineQuote: "裂变出半个芯片业" },
    ACCENT,
    5,
    4,
    [],
    ground,
  );
  assert.ok(ok, "有能对上的出处就应当通过");
});

test("要点里指不回原句的那条被丢掉，剩一条就整组不上屏", () => {
  const ground = "总统亲自下场，一个一个去说服董事会里的人。股市跌成那样，他自己手里的股票也在跟着亏钱。";
  const spec = draftInfoToSpec(
    {
      template: "PersonCard",
      title: "川普",
      role: "美国总统",
      line: "亲自出马",
      lineQuote: "总统亲自下场",
      beats: [
        { text: "亲自出马", quote: "总统亲自下场" },
        { text: "编的要点", quote: "这句话台词里没有" },
      ],
    },
    ACCENT,
    5,
    1,
    [],
    ground,
  );
  assert.equal(spec?.beats, undefined);
});

test("不传 ground 时行为不变：历史和测试调用不受影响", () => {
  assert.ok(draftInfoToSpec(compareDraft, ACCENT, 5, 2));
});

/** 两张卡正文不同但标题都叫「两种反应」时，上屏就是同一句话发两遍 */
test("标题键按去标点后的文案判重，不同的对比卡也能撞标题", () => {
  const a = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "两种反应",
      left: { name: "门店实卖", stance: "十块就卖", quote: "门店吃十块" },
      right: { name: "平台原价", stance: "标到二十四", quote: "原价标二十四" },
    },
    ACCENT,
    5,
    2,
  )!;
  const b = draftInfoToSpec(
    {
      template: "CompareCard",
      title: "两种反应。",
      left: { name: "大店", stance: "砸钱买排名", quote: "连锁有预算砸" },
      right: { name: "十元店", stance: "只够生活", quote: "十元店只够生活" },
    },
    ACCENT,
    5,
    3,
  )!;
  // 主题不同，所以才需要单独的标题键
  assert.notEqual(cardTopicKey(a), cardTopicKey(b));
  assert.equal(cardTitleKey(a), cardTitleKey(b));
});

test("信息卡在最后一条内容之后退场，不再整段常驻", () => {
  // 最后一条要点 14.2s，段长 21.6s：14.2 + 2.8 = 17.0s 淡出
  assert.equal(infoCardExitSec({ startSec: 0, durationSec: 21.6, lastContentSec: 14.2 }), 17);
  // 对比卡右栏 8s 亮完，段长 22s → 10.8s 收
  assert.equal(infoCardExitSec({ startSec: 2, durationSec: 22, lastContentSec: 8 }), 10.8);
  // 内容已经贴近段尾：不值得做一次淡出，留到段尾
  assert.equal(infoCardExitSec({ startSec: 0, durationSec: 33.7, lastContentSec: 30.5 }), undefined);
  // 没有任何分时内容的静态卡，展示 7 秒后收起
  assert.equal(infoCardExitSec({ startSec: 1, durationSec: 25 }), 8);
  // 段落本身比静态展示时长还短：整段保留，别刚出现就收
  assert.equal(infoCardExitSec({ startSec: 0, durationSec: 5 }), undefined);
  // 无效时长不计算退场
  assert.equal(infoCardExitSec({ startSec: 0, durationSec: 0 }), undefined);
});

test("数据卡退场：大数字念完只把退场往后推，不会让静态卡比原来的 7 秒展示更早收", () => {
  // 静态卡（没有要点）第 5 秒上屏、段长 20 秒：原规则 5 + 7 = 12 秒收
  const base = infoCardExitSec({ startSec: 5, durationSec: 20 });
  assert.equal(base, 12);
  // 数字 8.5 秒才念完：念完 + 2.8 = 11.3，比原退场 12 早 → 取 12，不退更早
  assert.equal(statCardExitSec({ startSec: 5, durationSec: 20, baseExit: base, valueAtSec: 8.5 }), 12);
  // 数字 13 秒才念完：13 + 2.8 = 15.8，晚于原退场 → 推到 15.8，数字念完还有 2.8 秒可读
  assert.equal(statCardExitSec({ startSec: 5, durationSec: 20, baseExit: base, valueAtSec: 13 }), 15.8);
  // 定位不到大数字 / 原规则决定留到段尾：保持原样
  assert.equal(statCardExitSec({ startSec: 5, durationSec: 20, baseExit: base }), 12);
  assert.equal(statCardExitSec({ startSec: 5, durationSec: 20, baseExit: undefined, valueAtSec: 13 }), undefined);
  // 数字念完已贴近段尾（20 - (18 + 2.8) < 0）：退回原规则，不产生半个淡出
  assert.equal(statCardExitSec({ startSec: 5, durationSec: 20, baseExit: base, valueAtSec: 18 }), 12);
});

/**
 * 数据卡等大数字被念到才上屏，此前说过的要点不能在上屏那一刻「补课」式地一起弹出来
 * （P1 里 1.87s / 3.07s 说的两条被夹到 7.65s 上屏时同时出现，一屏扎堆的旧话）。
 */
test("数据卡要点：上屏前早已讲过的丢掉，刚说完的宽限内夹到上屏时刻，晚于上屏的原样保留", () => {
  const resolved = [
    { text: "12年烧了40个亿", at: 1.87 },
    { text: "突然说不造了", at: 3.07 },
    { text: "平均一年不到两台", at: 12.56 },
  ];
  // 上屏 7.65s：前两条早已讲完 → 丢；只留 12.56s 那条，不早于上屏时刻
  assert.deepEqual(clampStatBeats(resolved, 7.65), [{ text: "平均一年不到两台", at: 12.56 }]);

  // 宽限 0.8s：上屏前 0.5s 刚说完的那条保留，并夹到上屏时刻；1.2s 之前的丢
  const near = [
    { text: "刚说完的", at: 6.85 },
    { text: "晚一点的", at: 9.2 },
    { text: "太早的", at: 6.45 },
  ];
  assert.deepEqual(clampStatBeats(near, 7.65), [
    { text: "刚说完的", at: 7.65 },
    { text: "晚一点的", at: 9.2 },
  ]);

  // 恰好落在宽限边界的光滑处理：等于 start - 0.8 保留，再早 0.01 丢
  assert.deepEqual(clampStatBeats([{ text: "边界", at: 6.85 }], 7.65), [{ text: "边界", at: 7.65 }]);
  assert.equal(clampStatBeats([{ text: "过界", at: 6.84 }], 7.65), undefined);

  // 段首上屏（start=0）不可能有更早的要点 → 全部保留
  assert.deepEqual(
    clampStatBeats(
      [
        { text: "A", at: 0 },
        { text: "B", at: 4.2 },
      ],
      0,
    ),
    [
      { text: "A", at: 0 },
      { text: "B", at: 4.2 },
    ],
  );

  // 全部是旧话 → 整组不要（不要为了凑数留一条）
  assert.equal(
    clampStatBeats(
      [
        { text: "旧1", at: 0.4 },
        { text: "旧2", at: 1.2 },
      ],
      7.65,
    ),
    undefined,
  );
  assert.equal(clampStatBeats(undefined, 7.65), undefined);
  assert.equal(clampStatBeats([], 7.65), undefined);
});

test("数据卡：三条要点里两条是旧话时，过滤放在 resolveBeats 之后才不会整组丢失", () => {
  // 对应 P1：resolveBeats 看到 3 条（≥2）会保留；先过滤成 1 条再交回 resolveBeats 就会整组丢
  const sentences = [
    { text: "贾跃亭造车12年，烧了40个亿，突然说不造了。", start: 0.5, duration: 3.672 },
    { text: "突然？FF 91定价30.9万美元，到现在才交付20台左右。", start: 4.372, duration: 5.856 },
    { text: "对，平均一年不到两台。", start: 12.332, duration: 2.064 },
  ];
  const beats = [
    { text: "12年烧了40个亿", quote: "烧了40个亿" },
    { text: "突然说不造了", quote: "突然说不造了" },
    { text: "平均一年不到两台", quote: "平均一年不到两台" },
  ];
  const resolved = resolveBeats(beats, sentences, 14.896);
  assert.equal(resolved?.length, 3);
  const kept = clampStatBeats(resolved, 7.65);
  assert.deepEqual(kept, [{ text: "平均一年不到两台", at: 12.56 }]);
});

test("清单卡：标题 + 至少两条要点才成立", () => {
  const good: DraftInfoCard = {
    template: "ListCard",
    title: "留不住人的原因",
    beats: [
      { text: "钱给得少", quote: "工资太低" },
      { text: "活太累", quote: "天天加班" },
    ],
  };
  const spec = draftInfoToSpec(good, ACCENT, 12, 2, undefined, "工资太低，天天加班。");
  assert.ok(spec);
  assert.equal(spec.compositionId, "ListCard");
  assert.equal(spec.kind, "info");
  assert.equal(spec.beats?.length, 2);
  // 只有一条要点：整张丢掉
  assert.equal(draftInfoToSpec({ ...good, beats: [good.beats![0]!] }, ACCENT, 12, 2), null);
  // 缺标题：丢掉
  assert.equal(draftInfoToSpec({ ...good, title: "" }, ACCENT, 12, 2), null);
});

test("字幕联动关键词：长句含短词时只留短的，要点台词都保留", () => {
  const statSpec = draftInfoToSpec(
    {
      template: "StatCard",
      title: "营收结构",
      stat: { value: "249.8万美元", quote: "今年前三季度营收249.8万美元" },
      beats: [
        { text: "机器人卖了817台", quote: "机器人累计卖了817台" },
        { text: "股价跌超99%", quote: "股价跌了99%以上" },
      ],
    },
    ACCENT,
    20,
    2,
    undefined,
    "今年前三季度营收249.8万美元，机器人累计卖了817台，股价跌了99%以上。",
  )!;
  const patterns = cardHighlightPatterns(statSpec);
  // statQuote 已包含大数字，只保留「249.8万美元」本身
  assert.ok(patterns.includes("249.8万美元"));
  assert.ok(!patterns.includes("今年前三季度营收249.8万美元"));
  // 要点台词保留；重复项去重
  assert.ok(patterns.includes("机器人累计卖了817台"));
  assert.equal(patterns.filter((item) => item === "股价跌了99%以上").length, 1);
});

test("resolveQuote 优先用词级时间戳：词起点与词内字位插值", () => {
  const words = [
    { text: "FF", start: 0.1, end: 0.637 },
    { text: "干", start: 0.65, end: 0.825 },
    { text: "了", start: 0.825, end: 0.9 },
    { text: "十二", start: 0.9125, end: 1.2625 },
    { text: "年", start: 1.2625, end: 1.6 },
    { text: "烧", start: 1.8, end: 2.0375 },
    { text: "了", start: 2.0375, end: 2.1125 },
    { text: "四十", start: 2.1375, end: 2.5 },
    { text: "个", start: 2.5, end: 2.6 },
    { text: "亿", start: 2.6, end: 2.875 },
  ];
  const sentences = [
    {
      text: "FF干了十二年，烧了四十个亿。",
      start: 2,
      duration: 3.337,
      words,
    },
  ];
  // 「十二年」从「十二」这个词的起点开始 → 2 + 0.9125 = 2.91
  assert.equal(resolveQuote("十二年", sentences), 2.91);
  // 「二年」从「十二」词中间开始：半个词时长 → 2 + 1.0875 = 3.09
  assert.equal(resolveQuote("二年", sentences), 3.09);
  // 按字位估算会给出 3.0x，结果与词时间明显不同，证明不是走旧逻辑
  assert.notEqual(resolveQuote("烧了四十个亿", sentences), Math.round((2 + (3.337 * 5) / 13) * 100) / 100);
});

test("resolveQuote：词文本拼不回正文且长度不同时退回字位估算", () => {
  const sentences = [
    {
      text: "涨了40%，很猛。",
      start: 1,
      duration: 4,
      // 词文本和正文拼不回同一串（TTS 规范化数字等），长度也对不上
      words: [
        { text: "涨", start: 0.1, end: 0.3 },
        { text: "了", start: 0.3, end: 0.5 },
      ],
    },
  ];
  // 退回旧逻辑：去标点正文「涨了40%很猛」共 7 字，「很猛」在第 5 字 → 1 + 4 × 5/7
  assert.equal(resolveQuote("很猛", sentences), 3.86);
});

// ——— 数据卡大数字滚动对齐台词（statValueEndSec） ———

/** 造一张带 statQuote 的数据卡（只测定位，不走 draft 清洗） */
const statSpecOf = (value: string, statQuote: string | undefined): CardSpec =>
  ({
    id: "info-1-1-StatCard",
    kind: "info",
    compositionId: "StatCard",
    paragraph: 1,
    title: "数据",
    label: "数据",
    accent: ACCENT,
    durationSec: 10,
    stat: { value },
    ...(statQuote ? { statQuote } : {}),
  }) as CardSpec;

test("statValueEndSec：取大数字最后一个字所在词的结束时刻（词级时间戳）", () => {
  const sentences = [
    {
      text: "韩国出版协会刚做了摸底：121家受访出版社里，28家承认近三年收过这种单。",
      start: 15.01,
      duration: 7.848,
      words: [
        { text: "韩国", start: 0.096, end: 0.432 },
        { text: "出版", start: 0.444, end: 0.779 },
        { text: "协会", start: 0.791, end: 1.242 },
        { text: "刚", start: 1.265, end: 1.45 },
        { text: "做", start: 1.45, end: 1.566 },
        { text: "了", start: 1.566, end: 1.636 },
        { text: "摸底", start: 1.647, end: 2.099 },
        { text: "121家", start: 2.388, end: 3.314 },
        { text: "受访", start: 3.337, end: 3.673 },
        { text: "出版社", start: 3.673, end: 4.24 },
        { text: "里", start: 4.24, end: 4.425 },
        { text: "28家", start: 4.641, end: 5.278 },
        { text: "承认", start: 5.289, end: 5.729 },
        { text: "近", start: 5.81, end: 6.018 },
        { text: "三", start: 6.019, end: 6.25 },
        { text: "年", start: 6.25, end: 6.482 },
        { text: "收", start: 6.505, end: 6.678 },
        { text: "过", start: 6.678, end: 6.771 },
        { text: "这种", start: 6.782, end: 7.083 },
        { text: "单", start: 7.083, end: 7.315 },
      ],
    },
  ];
  const spec = statSpecOf("28家", "121家受访出版社里，28家承认近三年收过这种单");
  // 15.01 + 5.278 = 20.288 → 20.29（不是引用起点 15.01，也不是「121家」念完的 18.32）
  assert.equal(statValueEndSec(spec, sentences), 20.29);
});

test("statValueEndSec：大数字跨两个词时取末端那个词的 end（10万种 → 种）", () => {
  // 真实句子的词级时间戳：10万 与 种 是两个词，value「10万种」的终点是「种」念完
  const sentences = [
    {
      text: "韩国连锁书店教保文库，今年以来就接到约10家美英企业的询盘，最高一张单，要10万种书目。",
      start: 38.45,
      duration: 9.0,
      words: [
        { text: "韩国", start: 0.1, end: 0.43 },
        { text: "连锁", start: 0.44, end: 0.79 },
        { text: "书店", start: 0.8, end: 1.15 },
        { text: "教保", start: 1.17, end: 1.45 },
        { text: "文库", start: 1.46, end: 1.91 },
        { text: "今年", start: 2.24, end: 2.54 },
        { text: "以来", start: 2.55, end: 2.98 },
        { text: "就", start: 3.07, end: 3.21 },
        { text: "接到", start: 3.22, end: 3.52 },
        { text: "约", start: 3.54, end: 3.7 },
        { text: "10家", start: 3.71, end: 4.11 },
        { text: "美", start: 4.14, end: 4.3 },
        { text: "英", start: 4.3, end: 4.46 },
        { text: "企业", start: 4.47, end: 4.76 },
        { text: "的", start: 4.76, end: 4.83 },
        { text: "询盘", start: 4.84, end: 5.35 },
        { text: "最高", start: 5.55, end: 5.93 },
        { text: "一", start: 5.94, end: 6.06 },
        { text: "张", start: 6.06, end: 6.25 },
        { text: "单", start: 6.25, end: 6.45 },
        { text: "要", start: 6.66, end: 6.83 },
        { text: "10万", start: 6.84, end: 7.27 },
        { text: "种", start: 7.27, end: 7.41 },
        { text: "书目", start: 7.42, end: 7.86 },
      ],
    },
  ];
  assert.equal(statValueEndSec(statSpecOf("10万种", "最高一张单，要10万种书目"), sentences), 45.86);
  // 只念到「10万」不算完：「10万种」的终点必须是 种 的结束
  assert.notEqual(statValueEndSec(statSpecOf("10万种", "最高一张单，要10万种书目"), sentences), 45.72);
});

test("statValueEndSec：只在 statQuote 片段内定位，不会误配到同句更早的另一个数字", () => {
  const sentences = [
    {
      text: "航运记录保守统计，至少31批，约851吨。",
      start: 15.43,
      duration: 6.4,
      words: [
        { text: "航运", start: 0.1, end: 0.48 },
        { text: "记录", start: 0.49, end: 0.82 },
        { text: "保守", start: 0.85, end: 1.15 },
        { text: "统计", start: 1.16, end: 1.64 },
        { text: "至少", start: 1.89, end: 2.26 },
        { text: "31", start: 2.28, end: 2.76 },
        { text: "批", start: 2.76, end: 3.06 },
        { text: "约", start: 3.29, end: 3.46 },
        { text: "851吨", start: 3.48, end: 4.48 },
      ],
    },
  ];
  // quote 是「至少31批，约851吨」，value「851吨」落在 quote 内 → 15.43 + 4.48
  assert.equal(statValueEndSec(statSpecOf("851吨", "至少31批，约851吨"), sentences), 19.91);
  // value 写的数不在 quote 里：返回 undefined，不猜
  assert.equal(statValueEndSec(statSpecOf("41.4万册", "至少31批，约851吨"), sentences), undefined);
});

test("statValueEndSec：没有词时间戳时按句内字位比例估算；没有时长就不猜", () => {
  const sentences = [{ text: "收到单子的28家呢？", start: 10, duration: 2 }];
  const spec = statSpecOf("28家", "收到单子的28家呢");
  // 去标点 9 字（收到单子的28家呢），value 末字落在第 8 字 → 10 + 2 × 8/9 = 11.78
  assert.equal(statValueEndSec(spec, sentences), 11.78);
  // 连句子时长都没有（老调用方）：返回 undefined，组件回落旧版固定节奏
  assert.equal(statValueEndSec(spec, [{ text: "收到单子的28家呢？", start: 10 }]), undefined);
});

test("statValueEndSec：文案与 TTS 读法对不上（阿拉伯数字 vs 中文读法）时返回 undefined，不瞎对齐", () => {
  const sentences = [
    {
      text: "今年一到十一月，中国汽车出口一千零三十点三万辆。",
      start: 3,
      duration: 5,
      words: [{ text: "一千零三十点三万辆", start: 1.2, end: 2.4 }],
    },
  ];
  assert.equal(statValueEndSec(statSpecOf("1030.3万辆", "中国汽车出口一千零三十点三万辆"), sentences), undefined);
  // 非数据卡 / 没有 statQuote / 没有 value 一律不参与
  assert.equal(statValueEndSec(statSpecOf("28家", undefined), sentences), undefined);
  assert.equal(
    statValueEndSec({ ...statSpecOf("28家", "收到单子的28家呢"), compositionId: "StatementCard" }, sentences),
    undefined,
  );
});

test("数据卡图表：chart.kind=line/pie 保留并清洗 points（标签、数值、单位）；缺省 points 复用 bars；非法 kind 丢弃", () => {
  const line = draftInfoToSpec(
    {
      template: "StatCard",
      title: "营收一路走高",
      stat: {
        value: "74万",
        chart: {
          kind: "line",
          points: [
            { label: "3月", value: 24, hint: "万" },
            { label: "4月", value: "32", hint: "万" },
            { label: "5月", value: 29.5, hint: "万" },
          ],
        },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(line?.stat?.chart?.kind, "line");
  assert.deepEqual(
    line?.stat?.chart?.points?.map((p) => [p.label, p.value, p.hint]),
    [
      ["3月", 24, "万"],
      ["4月", 32, "万"],
      ["5月", 29.5, "万"],
    ],
  );
  // 饼图：百分比合计 100
  const pie = draftInfoToSpec(
    {
      template: "StatCard",
      title: "时间都去哪了",
      stat: {
        value: "42%",
        chart: {
          kind: "PIE",
          points: [
            { label: "专注工作", value: 42, hint: "%" },
            { label: "开会", value: 26, hint: "%" },
            { label: "规划", value: 18, hint: "%" },
            { label: "琐事", value: 14, hint: "%" },
          ],
        },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(pie?.stat?.chart?.kind, "pie");
  assert.equal(pie?.stat?.chart?.points?.length, 4);
  assert.equal(pie?.stat?.chart?.points?.[0]?.label, "专注工作");

  // points 缺省 → 复用 bars
  const reuse = draftInfoToSpec(
    {
      template: "StatCard",
      title: "用户结构",
      stat: {
        value: "32%",
        bars: [
          { label: "股票", value: 32, hint: "%" },
          { label: "房产", value: 28, hint: "%" },
        ],
        chart: { kind: "pie" },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(reuse?.stat?.chart?.kind, "pie");
  assert.deepEqual(
    reuse?.stat?.chart?.points?.map((p) => p.label),
    ["股票", "房产"],
  );
  assert.equal(reuse?.stat?.chart?.points?.[0]?.value, 32);

  // 非法 kind → 不画图表，柱子仍照旧
  const bogus = draftInfoToSpec(
    {
      template: "StatCard",
      title: "用户结构",
      stat: {
        value: "32%",
        bars: [
          { label: "股票", value: 32 },
          { label: "房产", value: 28 },
        ],
        chart: { kind: "donut" },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(bogus?.stat?.chart, undefined);
  assert.equal(bogus?.stat?.bars?.length, 2);
});

test("数据卡图表：量纲不一致 / 单位混用（万 / 元）/ 点太少时不画图（只留大数字与原有柱子）；超上限截前 6 个", () => {
  const base = {
    template: "StatCard" as const,
    title: "数据",
    stat: {
      value: "32%",
      bars: [
        { label: "股票", value: 32 },
        { label: "房产", value: 28 },
      ],
    },
  };
  // 单位混用（万 / 元）→ 图表不画
  const mixed = draftInfoToSpec(
    {
      ...base,
      stat: {
        ...base.stat,
        chart: {
          kind: "line",
          points: [
            { label: "A", value: 3, hint: "万" },
            { label: "B", value: 4, hint: "元" },
            { label: "C", value: 5, hint: "元" },
          ],
        },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(mixed?.stat?.chart, undefined);
  assert.equal(mixed?.stat?.bars?.length, 2);
  // 只有一个有效点 → 不画折线
  const single = draftInfoToSpec(
    {
      ...base,
      stat: {
        ...base.stat,
        chart: {
          kind: "line",
          points: [
            { label: "A", value: 3 },
            { label: "B", value: 0 },
            { label: "C", value: -2 },
          ],
        },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(single?.stat?.chart, undefined);
  // 超过 6 个点 → 保留前 6 个（与柱子上限一致）
  const many = Array.from({ length: 9 }, (_, i) => ({ label: `M${i + 1}`, value: 10 + i }));
  const capped = draftInfoToSpec(
    { ...base, stat: { ...base.stat, chart: { kind: "line", points: many } } },
    ACCENT,
    5,
    2,
  );
  assert.equal(capped?.stat?.chart?.points?.length, 6);
  assert.deepEqual(
    capped?.stat?.chart?.points?.map((p) => p.label),
    ["M1", "M2", "M3", "M4", "M5", "M6"],
  );
  // 量级差 100 倍以上 → 不画图（短的那根会小到看不见）
  const skew = draftInfoToSpec(
    {
      ...base,
      stat: {
        ...base.stat,
        chart: {
          kind: "pie",
          points: [
            { label: "A", value: 1000 },
            { label: "B", value: 5 },
          ],
        },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(skew?.stat?.chart, undefined);
  // 缺 label 的点被丢掉
  const noLabel = draftInfoToSpec(
    {
      ...base,
      stat: {
        ...base.stat,
        chart: {
          kind: "pie",
          points: [
            { label: "", value: 50 },
            { label: "B", value: 30 },
            { label: "C", value: 20 },
          ],
        },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.deepEqual(
    noLabel?.stat?.chart?.points?.map((p) => p.label),
    ["B", "C"],
  );
});

test("数据卡图表：超过 6 个点时先截前 6 个再校验，第 7 个及以后的离群值 / 混用单位不会把整张图丢掉", () => {
  const base = {
    template: "StatCard" as const,
    title: "数据",
    stat: {
      value: "32%",
      bars: [
        { label: "股票", value: 32 },
        { label: "房产", value: 28 },
      ],
    },
  };
  // 前 6 个点合法，第 7 个是另一个量纲（元）+ 负面值 → 只保留前 6，不该整张图消失
  const outlierTail = draftInfoToSpec(
    {
      ...base,
      stat: {
        ...base.stat,
        chart: {
          kind: "line",
          points: [
            { label: "M1", value: 10, hint: "万" },
            { label: "M2", value: 12, hint: "万" },
            { label: "M3", value: 14, hint: "万" },
            { label: "M4", value: 16, hint: "万" },
            { label: "M5", value: 18, hint: "万" },
            { label: "M6", value: 20, hint: "万" },
            { label: "M7", value: 999999, hint: "元" },
            { label: "M8", value: -5 },
          ],
        },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(outlierTail?.stat?.chart?.kind, "line");
  assert.deepEqual(
    outlierTail?.stat?.chart?.points?.map((p) => p.label),
    ["M1", "M2", "M3", "M4", "M5", "M6"],
  );
  // 无效点（缺 label / 0 / 负数）在截断前就被过滤：第 7 个有效点之后才截断
  const invalidBeforeValid = draftInfoToSpec(
    {
      ...base,
      stat: {
        ...base.stat,
        chart: {
          kind: "pie",
          points: [
            { label: "", value: 99 },
            { label: "A", value: 10 },
            { label: "B", value: 20 },
            { label: "C", value: 30 },
            { label: "D", value: 40 },
            { label: "E", value: 50 },
            { label: "F", value: 60 },
            { label: "G", value: 70 },
          ],
        },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(invalidBeforeValid?.stat?.chart?.points?.length, 6);
  assert.deepEqual(
    invalidBeforeValid?.stat?.chart?.points?.map((p) => p.label),
    ["A", "B", "C", "D", "E", "F"],
  );
});

test("数据卡图表：单位必须完全一致——有单位与没单位混用（万 / 空）折线与饼图都不画；量级差 100 倍只拦饼图，折线按数据范围自适应照画", () => {
  const base = {
    template: "StatCard" as const,
    title: "数据",
    stat: {
      value: "32%",
      bars: [
        { label: "股票", value: 32 },
        { label: "房产", value: 28 },
      ],
    },
  };
  // 有单位 + 没单位混用：旧实现 filter(Boolean) 会丢掉空 hint，只看到 1 种单位而误放行
  for (const kind of ["line", "pie"] as const) {
    const mixedHint = draftInfoToSpec(
      {
        ...base,
        stat: {
          ...base.stat,
          chart: {
            kind,
            points: [
              { label: "A", value: 30, hint: "万" },
              { label: "B", value: 40 },
            ],
          },
        },
      },
      ACCENT,
      5,
      2,
    );
    assert.equal(mixedHint?.stat?.chart, undefined, `${kind}: 有单位与无单位混用应整图不画`);
    assert.equal(mixedHint?.stat?.bars?.length, 2);
    // 全部没写单位：同一量纲，可以画
    const allUnitless = draftInfoToSpec(
      {
        ...base,
        stat: {
          ...base.stat,
          chart: {
            kind,
            points: [
              { label: "A", value: 30 },
              { label: "B", value: 40 },
            ],
          },
        },
      },
      ACCENT,
      5,
      2,
    );
    assert.equal(allUnitless?.stat?.chart?.kind, kind, `${kind}: 全部无单位应保留`);
    // 单位一致（都是 万）：可以画
    const allHinted = draftInfoToSpec(
      {
        ...base,
        stat: {
          ...base.stat,
          chart: {
            kind,
            points: [
              { label: "A", value: 30, hint: "万" },
              { label: "B", value: 40, hint: "万" },
            ],
          },
        },
      },
      ACCENT,
      5,
      2,
    );
    assert.equal(allHinted?.stat?.chart?.kind, kind, `${kind}: 单位一致应保留`);
  }
  // 1000 / 5 的真实跨度：折线纵轴按数据范围自适应、不要求零起点 → 照画，不因量级差整张丢掉
  const lineSpread = draftInfoToSpec(
    {
      ...base,
      stat: {
        ...base.stat,
        chart: {
          kind: "line",
          points: [
            { label: "A", value: 1000 },
            { label: "B", value: 5 },
          ],
        },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(lineSpread?.stat?.chart?.kind, "line");
  assert.deepEqual(
    lineSpread?.stat?.chart?.points?.map((p) => p.value),
    [1000, 5],
  );
  // 同一组数据画饼图仍拦截（小扇区几乎不可见、占比易误导），只留大数字 / 柱子
  const pieSpread = draftInfoToSpec(
    {
      ...base,
      stat: {
        ...base.stat,
        chart: {
          kind: "pie",
          points: [
            { label: "A", value: 1000 },
            { label: "B", value: 5 },
          ],
        },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(pieSpread?.stat?.chart, undefined);
  assert.equal(pieSpread?.stat?.bars?.length, 2);
});

test("数据卡图表：饼图允许单个正数点（占 100% 的整圆，与渲染侧 chartMinPoints 一致）；折线单点仍不画", () => {
  const base = {
    template: "StatCard" as const,
    title: "数据",
    stat: {
      value: "100%",
      bars: [{ label: "唯一来源", value: 100, hint: "%" }],
    },
  };
  // 饼图：显式 points 只有 1 个正数点 → 保留为 kind=pie，点原样带单位
  const pieSingle = draftInfoToSpec(
    {
      ...base,
      stat: {
        ...base.stat,
        chart: { kind: "pie", points: [{ label: "唯一来源", value: 100, hint: "%" }] },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(pieSingle?.stat?.chart?.kind, "pie");
  assert.deepEqual(
    pieSingle?.stat?.chart?.points?.map((p) => [p.label, p.value, p.hint]),
    [["唯一来源", 100, "%"]],
  );
  // 饼图：points 缺省、只有一个有效柱（其余为 0 / 负数 / 缺 label）→ 过滤后仍剩 1 个正数点 → 保留
  const pieFromBars = draftInfoToSpec(
    {
      ...base,
      stat: {
        value: "100%",
        bars: [
          { label: "唯一来源", value: 100, hint: "%" },
          { label: "为零", value: 0, hint: "%" },
          { label: "", value: 50, hint: "%" },
        ] as { label: string; value: number; hint?: string }[],
        chart: { kind: "pie" },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(pieFromBars?.stat?.chart?.kind, "pie");
  assert.deepEqual(
    pieFromBars?.stat?.chart?.points?.map((p) => p.label),
    ["唯一来源"],
  );
  // 折线：同样的单个有效点没有趋势可画 → 整张图不画（只留大数字 / 柱子）
  const lineSingle = draftInfoToSpec(
    {
      ...base,
      stat: {
        ...base.stat,
        chart: { kind: "line", points: [{ label: "唯一来源", value: 100, hint: "%" }] },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(lineSingle?.stat?.chart, undefined);
  // 原来的一组 bars 也只有 1 根（单柱不构成对比，柱子同样不画），大数字仍在
  assert.equal(lineSingle?.stat?.bars, undefined);
  assert.equal(lineSingle?.stat?.value, "100%");
  // 一个正数点都没有：饼图也不成立
  const pieNone = draftInfoToSpec(
    {
      ...base,
      stat: {
        value: "0%",
        bars: [{ label: "为零", value: 0, hint: "%" }],
        chart: { kind: "pie" },
      },
    },
    ACCENT,
    5,
    2,
  );
  assert.equal(pieNone?.stat?.chart, undefined);
});

test("数据卡图表进指纹：同一组数字换 kind（柱状 / 折线 / 饼图）必须换指纹；chart 参与第 27 版指纹的对象比较", () => {
  const bars = [
    { label: "A", value: 10 },
    { label: "B", value: 20 },
    { label: "C", value: 30 },
  ];
  const base = draftInfoToSpec({ template: "StatCard", title: "趋势", stat: { value: "30", bars } }, ACCENT, 5, 2)!;
  const line = draftInfoToSpec(
    { template: "StatCard", title: "趋势", stat: { value: "30", bars, chart: { kind: "line" } } },
    ACCENT,
    5,
    2,
  )!;
  const pie = draftInfoToSpec(
    { template: "StatCard", title: "趋势", stat: { value: "30", bars, chart: { kind: "pie" } } },
    ACCENT,
    5,
    2,
  )!;
  const fp = (spec: typeof base) => cardFingerprint(spec, 1080, 1920, 24);
  assert.notEqual(fp(base), fp(line));
  assert.notEqual(fp(base), fp(pie));
  assert.notEqual(fp(line), fp(pie));
  // 同输入两次生成指纹一致（确定性）
  assert.equal(
    fp(line),
    fp(
      draftInfoToSpec(
        { template: "StatCard", title: "趋势", stat: { value: "30", bars, chart: { kind: "line" } } },
        ACCENT,
        5,
        2,
      )!,
    ),
  );
});

/* ───────────── 图示卡（漏斗 / 金字塔 / 循环 / 矩阵） ───────────── */

const funnelDraft: DraftInfoCard = {
  template: "FunnelCard",
  title: "报价环节逐层筛人",
  diagram: [
    { label: "询盘", text: "121家出版社" },
    { label: "问过", text: "51家" },
    { label: "接单", text: "28家" },
  ],
};

test("漏斗卡：节点按顺序保留、字段完整，title 与节点重名时清空", () => {
  const spec = draftInfoToSpec(funnelDraft, ACCENT, 20, 2)!;
  assert.equal(spec.compositionId, "FunnelCard");
  assert.equal(spec.title, "报价环节逐层筛人");
  assert.deepEqual(
    spec.diagram?.map((n) => [n.label, n.text]),
    [
      ["询盘", "121家出版社"],
      ["问过", "51家"],
      ["接单", "28家"],
    ],
  );
  // title 与某个节点同名时不重复，直接清掉让标题不再复述
  const dup = draftInfoToSpec({ ...funnelDraft, title: "询盘" }, ACCENT, 20, 2)!;
  assert.equal(dup.title, "");
});

test("图示卡节点数校验：漏斗 3~5、金字塔 3~4、循环 3~4、矩阵必须 4 格，不足的丢掉", () => {
  const base = (template: string, n: number) => ({
    template,
    title: "测试",
    diagram: Array.from({ length: n }, (_, i) => ({ label: "节点" + (i + 1), text: "说明" + (i + 1) })),
  });
  assert.ok(draftInfoToSpec(base("FunnelCard", 3) as DraftInfoCard, ACCENT, 20, 1));
  assert.ok(draftInfoToSpec(base("FunnelCard", 5) as DraftInfoCard, ACCENT, 20, 1));
  assert.equal(draftInfoToSpec(base("FunnelCard", 2) as DraftInfoCard, ACCENT, 20, 1), null);
  assert.ok(draftInfoToSpec(base("PyramidCard", 3) as DraftInfoCard, ACCENT, 20, 1));
  assert.ok(draftInfoToSpec(base("PyramidCard", 4) as DraftInfoCard, ACCENT, 20, 1));
  assert.equal(draftInfoToSpec(base("PyramidCard", 5) as DraftInfoCard, ACCENT, 20, 1)?.diagram?.length, 4);
  assert.ok(draftInfoToSpec(base("CycleCard", 3) as DraftInfoCard, ACCENT, 20, 1));
  assert.equal(draftInfoToSpec(base("CycleCard", 2) as DraftInfoCard, ACCENT, 20, 1), null);
  assert.ok(draftInfoToSpec(base("MatrixCard", 4) as DraftInfoCard, ACCENT, 20, 1));
  assert.equal(draftInfoToSpec(base("MatrixCard", 3) as DraftInfoCard, ACCENT, 20, 1), null);
});

test("图示卡：空标签 / 同名节点被剔除；无出处的节点整段拒绝", () => {
  const bad = draftInfoToSpec(
    {
      template: "FunnelCard",
      title: "测试",
      diagram: [
        { label: "询盘", text: "121家" },
        { label: "", text: "空标签" },
        { label: "询盘", text: "同名" },
        { label: "问过", text: "51家" },
        { label: "接单", text: "28家" },
      ],
    },
    ACCENT,
    20,
    1,
  )!;
  assert.deepEqual(
    bad.diagram?.map((n) => n.label),
    ["询盘", "问过", "接单"],
  );
  // 有 ground 时每个节点都必须能溯源
  const ground = "询盘121家 问过51家 接单28家";
  const grounded = draftInfoToSpec(
    {
      template: "FunnelCard",
      title: "报价环节",
      diagram: [
        { label: "询盘", quote: "询盘121家" },
        { label: "问过", quote: "问过51家" },
        { label: "接单", quote: "接单28家" },
      ],
    },
    ACCENT,
    20,
    1,
    [],
    ground,
  )!;
  assert.ok(grounded);
  assert.equal(
    draftInfoToSpec(
      {
        template: "FunnelCard",
        title: "报价环节",
        diagram: [
          { label: "询盘", quote: "询盘121家" },
          { label: "问过", quote: "没这句" },
          { label: "接单", quote: "接单28家" },
        ],
      },
      ACCENT,
      20,
      1,
      [],
      ground,
    ),
    null,
  );
});

test("图示卡节点没写出处时用整卡 diagramQuote 兜底；矩阵四个节点各有出处", () => {
  const spec = draftInfoToSpec(
    {
      template: "CycleCard",
      title: "循环",
      diagramQuote: "一年之后",
      diagram: [{ label: "A" }, { label: "B" }, { label: "C" }],
    },
    ACCENT,
    20,
    1,
  )!;
  assert.ok(spec.diagram?.every((n) => n.quote === "一年之后"));
  const matrix = draftInfoToSpec(
    {
      template: "MatrixCard",
      title: "谁在买",
      diagram: [
        { label: "个人", quote: "读者自己" },
        { label: "机构", quote: "大学预约" },
        { label: "转卖", quote: "转手卖" },
        { label: "囤积", quote: "囤书" },
      ],
    },
    ACCENT,
    20,
    1,
  )!;
  assert.equal(matrix.diagram?.length, 4);
  assert.equal(matrix.diagram?.[3]!.label, "囤积");
});

test("图示卡节点文本超长会截断到上限；字段进指纹（换模板/换节点都变）", () => {
  const long = draftInfoToSpec(
    {
      template: "PyramidCard",
      title: "层级",
      diagram: [
        { label: "这是一个非常非常长的层级名称超过十个字", text: "说明也非常非常长超过十六个字了这里还要继续写" },
        { label: "第二层" },
        { label: "第三层" },
      ],
    },
    ACCENT,
    20,
    1,
  )!;
  assert.ok(Array.from(long.diagram![0]!.label).length <= 10);
  assert.ok(Array.from(long.diagram![0]!.text ?? "").length <= 16);
  const a = cardFingerprint(draftInfoToSpec(funnelDraft, ACCENT, 20, 2)!, 1080, 1920, 24);
  const b = cardFingerprint(
    draftInfoToSpec({ ...funnelDraft, diagram: [{ label: "X" }, { label: "Y" }, { label: "Z" }] }, ACCENT, 20, 2)!,
    1080,
    1920,
    24,
  );
  assert.notEqual(a, b);
});

/* 图示卡模板在信息卡白名单里，提示词也列出了它们（漏一个模型就不会选） */
test("图示卡模板在信息卡白名单里，提示词也列出了它们", () => {
  for (const id of ["FunnelCard", "PyramidCard", "CycleCard", "MatrixCard"]) {
    assert.ok(isTemplateFor("info", id), id + " 必须在 info 模板白名单里");
    assert.ok(CARD_TEMPLATES.info.some((t) => t.id === id));
  }
  const prompt = JSON.parse(
    fs.readFileSync(new URL("../../assets/prompts/card_info.json", import.meta.url), "utf8"),
  ) as { prompt_user: string };
  for (const id of ["FunnelCard", "PyramidCard", "CycleCard", "MatrixCard"]) {
    assert.ok(prompt.prompt_user.includes(id), "card_info 提示词缺少 " + id);
  }
});
