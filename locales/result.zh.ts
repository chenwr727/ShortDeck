/** result 命名空间的中文字典，也是这一组键的真源。 */
export const result = {
  again: "新建一条",
  bgmToggle: "插入背景音乐（不勾选则不混入 BGM）",
  bgmVolume: "BGM 音量（0–2，默认 0.1）",
  customMusic: "自定义音乐",
  download: "下载成片",
  downloadCover: "下载封面",
  fontHint:
    "字号按画面宽度算好（{n}px，当前 {w}×{h}），可以直接改。改字号会重新渲染分段片段，只改 BGM 则复用片段、仅重跑合并与混音。",
  hint: "成片已生成，每段用的就是下面的素材。只想换某一段就点它的「换一个」；整批换来源才需要「重新生成」。",
  hintFinal: "成片已生成。想换素材请点「返回上一步」；只改字幕或背景音乐，改完点「重新生成」即可，配音与素材会复用。",
  noOutput: "还没有生成成片。",
  noTask: "还没有任务，请先生成剧本并完成素材确认。",
  revealFailed: "打开文件位置失败",
  showInFolder: "在文件夹中显示",
  title: "成片预览",
  qualityTitle: "成片验收",
  qualityPass: "通过",
  qualityWarn: "通过（有提醒）",
  qualityFail: "未通过",
  qualityCounts: "{pass} 项通过 · {warn} 项提醒 · {fail} 项未通过",
  qualityNoReport: "这一版成片还没有验收报告，重新生成成片后会自动补上。",
  qualityMore: "展开验收明细",
  qualityLess: "收起验收明细",
  qualityNote: "验收只如实记录结果，不通过也不会自动删除成片。",
} satisfies Record<string, string>;

export type ResultKey = keyof typeof result;
