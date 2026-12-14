import assert from "node:assert/strict";
import { test } from "node:test";
import { contentWordsOf, isUnusableBackdrop, relevanceOf, relevanceScore, tagWordsOf } from "./material.js";

/**
 * 素材贴合度打分。
 *
 * 这组用例取自一条真实成片：讲的是红果短剧，第 2、3 段却配上了佛像
 * 与耶稣受难画面，第 5 段配了荷兰乡间公路。原因不在选片模型，
 * 而在打分把画幅词当成了内容命中 —— Pixabay 的标签几乎条条带
 * `vertical video`，等于白送一个命中，跑题素材因此排到了候选池最前。
 */

test("画幅词不算内容命中，佛像素材不会被判成「短剧」", () => {
  const tags =
    "buddhism, peace, conscience, meditation, zen, meditate, smartphone video, energy, vertical video, face, woman";
  assert.equal(relevanceOf(tags, "vertical short drama"), 0);
  // `vertical phone watching` 里只剩 phone 是内容词，标签里没有它 → 仍算跑题
  assert.equal(relevanceOf(tags, "vertical phone watching"), 0);
});

test("完全没有交集时报跑题", () => {
  assert.equal(
    relevanceOf("road, trees, forest, sunrise, haze, asphalt, netherlands, vertical", "vertical film crew"),
    0,
  );
});

test("auto plant 不能命中植物标签", () => {
  // 实测讲「中资持股/奔驰」的段落被配上了水边野燕麦，标签里的 plant 被当成汽车工厂
  const botanical = "wild oat, grass, seedhead, stalk, plant, sea, water, wave, turquoise, sunlight";
  assert.equal(relevanceOf(botanical, "vertical auto plant"), 0);
  assert.equal(relevanceScore(botanical, "vertical auto plant"), 0);

  // 真正的工厂标签同时带 auto / factory 语境，照常判贴合
  assert.equal(
    relevanceOf("auto plant, car factory, assembly line, manufacturing, industrial", "vertical auto plant"),
    2,
  );

  // 检索词自己没给汽车语境时，plant 仍按普通词匹配
  assert.equal(relevanceOf(botanical, "vertical plant"), 1);
});

test("画幅词与载体词都不进内容词", () => {
  assert.deepEqual(contentWordsOf("vertical short drama"), ["short", "drama"]);
  assert.deepEqual(contentWordsOf("portrait stock chart"), ["stock", "chart"]);
  assert.deepEqual(contentWordsOf("vertical mobile video"), []);
});

test("整词只剩画幅与载体词时只算次档，不进贴切候选", () => {
  // 实测花朵、历史建筑就是靠 `vertical mobile video` 以满分混进「短剧」段的
  assert.equal(relevanceOf("blossoms, mountain nature, spring, iran nature", "vertical mobile video"), 1);
  assert.equal(relevanceOf("anything, at, all", "vertical"), 1);
});

test("至少两个内容词命中才算贴合", () => {
  const tags = "short drama series, vertical, streaming app, smartphone";
  assert.equal(relevanceOf(tags, "vertical short drama"), 2);
  assert.equal(relevanceOf(tags, "vertical short volcano"), 1);
});

test("成对的泛主题词不计入贴合", () => {
  /*
   * `social media` 这两个词几乎总是一起出现在标签里，命中其一必然命中其二。
   * 实测便利店、绿幕数字、油管 logo 就是靠它俩凑满「两个内容词」，
   * 成了「手机刷短视频」那一段的贴切候选。
   */
  // 便利店那条的完整标签带 social media，实测就是靠这两个词拿的满分
  assert.equal(
    relevanceOf("ai generated, anime, lofi, convenience store, late, social media, scrolling", "vertical social media"),
    1,
  );
  assert.equal(relevanceOf("bell, youtube, subscribe, notification, icon, social, media", "vertical social media"), 1);
});

test("只剩一个内容词时命中也不算贴合", () => {
  // `vertical phone watching` 剔掉 phone 只剩 watching，靠 bird watching 蒙中
  assert.equal(relevanceOf("bird, blue tit, plumage, bird watching, wildlife", "vertical phone watching"), 1);
  // `vertical app store` 只剩 store，靠 book store 蒙中
  assert.equal(relevanceOf("books, book store, library, reading, education", "vertical app store"), 1);
});

test("多词标签同时能整词命中，smart phone 与 smartphone 等价", () => {
  const tags = "smart phone, mobile phone, scrolling, night, social media";
  // smartphone 是载体词，剔掉后不剩内容词 → 次档；但整词命中本身要成立
  assert.ok(tagWordsOf("smart phone").includes("smartphone"));
  assert.equal(relevanceOf(tags, "vertical smartphone"), 1);
});

test("shorts 是载体词，佛像我靠它蹭不到短剧", () => {
  /*
   * 图库里所有竖屏短视频都挂 `shorts` 标签，它跟画面拍的是什么无关。
   * 它还是 `short` 的复数，`sameWord` 认这条词形变化 ——
   * `vertical short drama` 的发佛素材本来标签全是 buddha / meditation / religion，
   * 却因为末尾那个 `shorts` 白捡一个「短剧」命中，从跑题升成了可用次档。
   */
  const buddha =
    "ai generated, buddha, meditation, buddhism, statue, religion, temple, asia, japan, zen, monk, shiva, sculpture, india, buddhist, culture, history, spiritual, religious, prayer, faith, worship, loop, shorts";
  assert.equal(relevanceOf(buddha, "vertical short drama"), 0);
  assert.equal(relevanceScore(buddha, "vertical short drama"), 0);

  // 真的拍了短剧的素材不受影响：`short drama` 里的 short 仍是实义词
  assert.equal(relevanceOf("short drama, tv series, vertical", "vertical short drama"), 2);
  // 只有 drama 命中一个强词时仍是次档，这个口径没有被这次改动放松
  assert.equal(relevanceOf("drama, series, vertical, streaming", "vertical short drama"), 1);
});

test("载体词单独命中不构成贴合", () => {
  // 耶稣受难素材：标签里有 smartphone video，但画面跟手机应用无关
  const tags = "to cross, faith, religion, jesus, christianity, light, smartphone video, vertical, lent";
  // phone/app 都是载体词，剔完不剩内容词 → 次档而不是跑题
  assert.equal(relevanceOf(tags, "vertical phone app"), 1);
  assert.equal(relevanceOf("jesus, christianity, faith", "vertical smartphone user"), 0);
});

test("没有标签时按贴合处理，交给选片模型", () => {
  // Pexels 不返回标签，只能靠看图
  assert.equal(relevanceOf("", "vertical short drama"), 2);
});

test("命中强度只数强词，供同档位内排序", () => {
  const social = "bell, youtube, subscribe, social, media, icon";
  assert.equal(relevanceScore(social, "vertical social media"), 0);
  assert.equal(relevanceScore("short drama, vertical, tv series", "vertical short drama"), 2);
});

test("真实的 3D 动画素材仍能判成贴合", () => {
  // 第 3 段稿子讲数字人、3D 动画，这一段的两条候选确实对得上
  assert.equal(relevanceOf("skull, eyes, bones, fear, horror, 3d, animation, skeleton", "vertical 3d animation"), 2);
});

test("影视工业词不算内容命中，自然空镜蹭不到商誉减值", () => {
  // 自然纪录片标签里带 video production，不能让 `film production` 靠它凑成贴合
  const nature =
    "low altitude flight, video production, nature documentary, spring photos, landscape shots, field, plant world, film sequence, nature experience, landscape film, natural scenery, spring landscape, film project, video art";
  assert.equal(relevanceOf(nature, "vertical film production"), 1);
  assert.equal(relevanceOf(nature, "vertical tv drama"), 0);
  // 内容词本身仍然有效
  assert.equal(relevanceOf("short drama series, vertical, streaming app, smartphone", "vertical short drama"), 2);
});

/**
 * 当不了底的画面：贴不贴合都不该进候选。
 *
 * 这类素材不是「和台词对不上」，而是「就算对上了也不能用」——
 * 它们被压暗后垫在信息卡下面，越抢眼越让卡片读不清。
 * 实测一次成片里 6 段有 4 段踩中：绿幕科技模板、绿幕手机、股票图表、烟花。
 */
test("绿幕素材直接判跑题，连次档都不给", () => {
  // p1「日活破亿」实配素材：整块荧光绿，压暗后仍和橙色点缀撞色
  const greenTech =
    "green screen, technology, framework, borders, futuristic, vertical animation, vertical, profile, smartphone";
  assert.equal(isUnusableBackdrop(greenTech), true);
  assert.equal(relevanceOf(greenTech, "vertical short drama"), 0);

  // p2 实配素材：手机屏上是绿幕，抠像布本身没画面内容
  const greenPhone = "phone, green screen, scroll, scrolling";
  assert.equal(isUnusableBackdrop(greenPhone), true);
  assert.equal(relevanceOf(greenPhone, "vertical scrolling phone"), 0);
});

test("green 与 screen 要同时出现才算绿幕，单独的 screen 不算", () => {
  // 手机屏、电脑屏都带 screen，是正常素材
  assert.equal(isUnusableBackdrop("laptop, screen, coding, desk"), false);
  assert.equal(isUnusableBackdrop("green, forest, leaves, nature"), false);
});

test("烟花庆典当不了底，字幕会被高光糊掉", () => {
  // p6「监管收紧」实配素材：靠标签里的 meeting 撞上 vertical advertiser meeting
  const fireworks = "fireworks, celebration, night, light, beautiful wallpaper, vacation, fire, meeting, festival";
  assert.equal(isUnusableBackdrop(fireworks), true);
  assert.equal(relevanceOf(fireworks, "vertical advertiser meeting"), 0);
});

test("单复数都要拦住（标签是 fireworks，清单写 firework）", () => {
  assert.equal(isUnusableBackdrop("fireworks"), true);
  assert.equal(isUnusableBackdrop("firework"), true);
  assert.equal(isUnusableBackdrop("fireworks, new year, sky"), true);
});

test("信息图的素材会和卡片自己的图表打架", () => {
  assert.equal(isUnusableBackdrop("data, infographic, statistics, numbers"), true);
  assert.equal(isUnusableBackdrop("flow, diagram, arrows, process"), true);
});

/**
 * 清单必须窄。`background`、`wallpaper`、`presentation` 在 Pixabay 里
 * 几乎什么都能挂上：海景带 background、真实会议带 presentation。
 * 第一版把它们算进来，实测拦掉 20% 候选，大半是误杀。
 */
test("泛用标签不拦，否则会误杀真实画面", () => {
  // 真实海景：只因为标签带 background / wallpaper
  assert.equal(
    isUnusableBackdrop("sea, ocean, waves, sky, trip, holiday, sunny, spring, daytime, background, wet, drop"),
    false,
  );
  // 真实会议：只因为标签带 presentation
  assert.equal(
    isUnusableBackdrop("meeting, conference, talk, blur, bokeh, business, people, corporate, group, presentation"),
    false,
  );
  assert.equal(isUnusableBackdrop("texture, marble, surface, pattern"), false);
  assert.equal(isUnusableBackdrop("chart, data, finance"), false);
});

test("正常实拍素材不受影响", () => {
  assert.equal(isUnusableBackdrop("office, business, computer, work, desk, meeting, teamwork, laptop"), false);
  assert.equal(isUnusableBackdrop("chocolate hills, bohol, rice fields, landscape, drone view"), false);
  assert.equal(isUnusableBackdrop("person, walking, street, city, daylight"), false);
});

test("Pexels 没有标签时不拦，交给视觉选片看真画面", () => {
  // 没有标签就无从判断，宁可放行 —— 看图比任何标签规则都准
  assert.equal(isUnusableBackdrop(""), false);
  assert.equal(relevanceOf("", "vertical stock chart"), 2);
});
