// E1 引擎 escalation（P4-E；蓝图 unified-run-plan-p0-p5.md §P4「escalation 分支暂停/兄弟继续，
// T4.1 门」，E1 规格 .zcode/plans/e1-construction-spec.md §3「escalation 走 onEscalate 回调，
// P4 接面板，E1 先落 journal blocked + 台账」）。
//
// 职责：问句产出的识别 + 恢复派发 prompt 的组装 + E1.1 答复 invalid 计数的事件流推导——
// 纯函数，无时钟、无 IO、无 journal 面（时钟/fault/回调注入面都在消费方 scheduler.js 的
// 构造参数里，§6 纪律；escalationInvalidCount 只吃纯数据数组，不触 journal 对象）。
//
// 「步产出问句」判定口径（P4-E 约定，全引擎唯一事实来源）：result.status === 'done' 且
// text 是合法 JSON **对象**、且对象带非空字符串 `question` 字段。其余一切 done 产出都不是
// 问句（E1「done 即产出」口径不变；escalation 选项缺省时调度器根本不做本判定）。问句之外
// 的对象键原样保留在 output 里（面板可读，引擎不解释、不校验）。
//
// 调度侧语义（scheduler.js 消费，T4.1）：
//   问句 → 步 running→blocked（台账记 blocked，payload 带 question）+ journal 记 escalated
//   审计事件 + onEscalate 恰一次；依赖闭包内的未派步停在 declared（挂起——readySteps 要求
//   deps 全 done，天然不派），无依赖的兄弟步照常派发与完成（只暂停依赖分支）。
//   答复 → answerFor 非阻塞拉到答复（Q3 契约：非空字符串旧形状按 {operator:null,
//   source:'unknown'} 兼容归一；或 {answer, operator?, source?, reject?} 对象——source ∈
//   harness/api/panel，面板现无用户标识概念，真 operator 归档登记二期）：journal 记
//   escalation-answered（payload 带 answer/operator/source）、blocked→dispatching
//   （P4-E 在 journal 状态机新增的唯一恢复重入边，attempts/lastDispatchAt 照 dispatching 语义
//   刷新——超时窗口重开），以 escalationPrompt 组装的「原 prompt + 问句 + 答复」重派新会话。
//   拒绝（E1.2）→ 结构化通道为主：对象形状带 reject:true 即拒绝（面板/脚本走字段不走魔法词）；
//   文本保留字 ESCALATION_REJECT_KEYWORD（trim 后整词、大小写不敏感）只降级为纯字符串旧形状的
//   兼容面——对象形状不带 reject 字段时 answer 即正当数据（恰为 "REJECT" 也不误触）。拒绝
//   先于 answer_schema 校验（「REJECT」不是合法 JSON，无优先级则配了 schema 的步永远拒绝不了）：
//   journal 记 escalation-answered（payload 增 reject:true——salvage 的挂起配对销账靠它）→
//   blocked→failed（stamp rejected-by-operator）→ 不计熔断（专用终局路径，不走 terminalFailure
//   的 consecutiveFailures+1）→ 下游按 trigger_rule 级联；run failed，finish 记 rejected 源头 stepId。
/** 问句判定键（步产出 JSON 对象里标识问句的字段名）。 */
export const ESCALATION_QUESTION_KEY = 'question'

/** 答复来源枚举（escalation-answered payload 的 source 域；'unknown' = 纯字符串旧形状/不可判定）。 */
export const ESCALATION_SOURCES = Object.freeze(['harness', 'api', 'panel'])

/**
 * 文本保留字（E1.2 落地）：normalizeAnswer 对**纯字符串旧形状**（兼容面）做 trim 后整词
 * 大小写不敏感比对，命中 = 操作员拒绝。负例只留 REJECTED（reject/空白变体随大小写不敏感
 * 与 trim 一并消解）；对象形状（结构化主通道）不走魔法词——正当数据恰为 "REJECT" 时经
 * 结构化通道不误触（蓝图 §2 E1.2 验收行）。调度器侧判定位置在 answer_schema 校验之前
 * （scheduler.js resumeEscalations——「REJECT」不是合法 JSON，无优先级则配了 schema 的步
 * 永远拒绝不了）。
 */
export const ESCALATION_REJECT_KEYWORD = 'REJECT'

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * 判定一份 done 产出是不是问句。不是 → null；是 → { question, output }
 * （question = 问句字符串；output = 解析后的完整对象，深含义由调用方自担——本函数不深拷贝，
 * JSON.parse 产物天然独占）。任何解析失败/形状不符都安静地返 null（问句识别永不抛错）。
 */
export function parseQuestion(text) {
  if (typeof text !== 'string') return null
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isPlainObject(parsed)) return null
  const question = parsed[ESCALATION_QUESTION_KEY]
  if (typeof question !== 'string' || question.length === 0) return null
  return { question, output: parsed }
}

/**
 * 恢复派发的 prompt：原 prompt + 问句 + 人工答复（与 ask.js retryPrompt 同风格：确定性模板，
 * 测试按本函数算 mock 场景的 match.prompt，再断言实际 create 的 prompt 逐字符相等）。
 * E1.2 传播面：加保留字告知一行——重派会话与下游都知道答复通道有保留字、正当数据恰为
 * "REJECT" 须走结构化通道（reject 字段）不被误触。
 */
export function escalationPrompt(prompt, question, answer) {
  const notice = `[reeve escalation] 本步上一轮产出了一个待裁决问句（步已挂起等待人工答复）。以下是人工答复，请依据答复继续完成本步并给出最终产出。\n（答复通道保留字：纯文本全词 REJECT（大小写不敏感）= 操作员拒绝本步；正当数据恰为该词时走结构化通道的 reject 字段，不按保留字解释。）\n问句：${question}\n答复：${answer}`
  return `${prompt}\n\n${notice}`
}

/**
 * answerFor 返回值归一（Q3 来源归档 + E1.2 拒绝通道；纯函数不抛）。
 * 收 `非空字符串 | { answer, operator?, source?, reject? } | null|undefined`——
 *   纯字符串（旧形状，兼容面）：trim 后非空才收（空白串 = 未答）；trim 后整词等于
 *   ESCALATION_REJECT_KEYWORD（大小写不敏感）→ 带 `reject: true`（文本保留字降级识别）；
 *   对象形状（结构化主通道）：answer trim 后非空字符串才收；operator 仅非空字符串才收
 *   （否则 null）；source 仅 harness/api/panel 才收，越界/缺失一律 'unknown'；reject 仅
 *   严格 === true 才收（其余一律视为未拒——面板/脚本走字段不走魔法词，answer 恰为
 *   "REJECT" 是正当数据，不误触）。
 * 两形状的 answer 都 trim（E1.2 修「不 trim」现状：payload/重派 prompt 吃归一后的答案）。
 * 其余一切（null/undefined/空串/纯空白/answer 缺失或非字符串/非对象垃圾）→ null = 本轮未答，
 * 调度器照旧跳过（与抛错/非字符串同口径）。
 */
export function normalizeAnswer(value) {
  if (typeof value === 'string') {
    const answer = value.trim()
    if (answer.length === 0) return null
    if (answer.toUpperCase() === ESCALATION_REJECT_KEYWORD) {
      return { answer, reject: true, operator: null, source: 'unknown' }
    }
    return { answer, operator: null, source: 'unknown' }
  }
  if (!isPlainObject(value)) return null
  const { answer: rawAnswer, operator, source, reject } = value
  if (typeof rawAnswer !== 'string' || rawAnswer.trim().length === 0) return null
  return {
    answer: rawAnswer.trim(),
    operator: typeof operator === 'string' && operator.length > 0 ? operator : null,
    source: ESCALATION_SOURCES.includes(source) ? source : 'unknown',
    ...(reject === true ? { reject: true } : {}),
  }
}

/**
 * E1.1 invalid 计数（critic A4 三悬空项的定义落地；蓝图 §2 E1.1）：该 stepId 自最近一次
 * escalation-answered 事件起的 escalation-invalid 事件条数。
 *
 * 纯函数——events 是 journal record.events 形状的纯数据数组（{type, at?, payload?}，payload
 * 带 stepId；调度器经 journal.listEvents() 读数），本函数不触 journal/IO。计数从事件流推导
 * 而非内存累加：盘上事件是跨进程真相，重启后新进程读同一事件流得同数（重启天然不丢）。
 * 倒序扫到本步最近一次 escalation-answered 即停（语义 = 成功答复清零）；无答复历史 = 全量。
 * 事件缺可用 stepId 的不归属任何步（调度器落盘必带 stepId，此分支纯防御）。
 */
export function escalationInvalidCount(events, stepId) {
  if (!Array.isArray(events)) return 0
  let count = 0
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (!isPlainObject(event)) continue
    const owner = isPlainObject(event.payload) && event.payload.stepId === stepId
    if (!owner) continue
    if (event.type === 'escalation-answered') break // 最近一次成功答复即清零线
    if (event.type === 'escalation-invalid') count += 1
  }
  return count
}
