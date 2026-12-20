// subagent 名册 —— 注入到 `subagent` 工具的描述里。
//
// 为什么需要它：0.5.0 的三个评审/顾问人格（critic/advisor/reviewer）是 `mode: subagent`
// 且带 `hidden: true`（前台不可见、宿主的 @ 提及列表也不列它们）。代价是**引擎自己的
// "Available subagents:" 宣传段也会把它们滤掉**（v2 的 subagent 工具 context 钩子只列
// `!agent.hidden`）。→ 由本插件把名册**补回工具描述**：人看不见，模型看得见。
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
