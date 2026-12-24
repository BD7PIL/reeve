// subagent 名册 —— 注入到 `subagent` 工具的描述里。
//
// 为什么需要它：0.5.0 的三个评审/顾问人格里，critic/advisor 至今是 `mode: subagent`
// （前台 agent 选择器与宿主 @ 提及列表不列它们）；reviewer 自 0.6.0 起改为 `mode: all`
// ——前台可选择（agent 选择器 / OpenChamber 审查槽），subagent 工具执行只拦 `mode:"primary"`，
// foreman 编排派遣不受影响（opencode 2.6.6 bundle 实证）。人格 md 自 0.5.0 起零
// `^model:` / `^hidden:` 行（打包门禁钉死），可见性语义全由 mode 表达。→ 由本插件把
// 名册**补回工具描述**：subagent 派遣面上，模型看得见全量人格清单。
//
// 这份名册与 `agents/*.md` 一一对应（名字必须逐字一致，否则 subagent 工具会回
// "Unknown agent"）。测试盯着"名字不漂移"。foreman 是主位（mode: primary），不在名册。

export const ROSTER_MARKER = 'REEVE 名册'

/** name = agents/<name>.md 的文件名；duty 与那些文件的 description 同义。 */
export const SUBAGENT_ROSTER = Object.freeze([
  { name: 'critic', duty: '计划评审：多轮 × 多角度，默认立场是不通过。只读' },
  { name: 'advisor', duty: '对抗性顾问：找出方案最可能失败的那个假设与代价。只读' },
  { name: 'reviewer', duty: '代码 diff 审查：五维结构化评论（severity/category/path/行号/锚点）。只读' },
])

/**
 * 生成要追加到 `subagent` 工具描述后面的段落。
 * @param {ReadonlyArray<{name:string,duty:string}>} roster
 */
export function buildSubagentRoster(roster = SUBAGENT_ROSTER) {
  const lines = roster.map((r) => `- ${r.name}: ${r.duty}`)
  return [``, ROSTER_MARKER, ...lines].join('\n')
}

/**
 * 追加名册（幂等：已有标记就不重复追加）。
 * @param {string|undefined} description 现有工具描述
 * @returns {string} 新描述
 */
export function withRoster(description) {
  const base = typeof description === 'string' ? description : ''
  if (base.includes(ROSTER_MARKER)) return base
  return base + buildSubagentRoster()
}
