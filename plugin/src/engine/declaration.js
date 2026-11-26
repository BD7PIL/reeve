// E1 引擎声明校验器（S1；施工规格 .zcode/plans/e1-construction-spec.md §3 / T3.1）。
//
// 依赖方向：declaration.js ← declaration.schema.json——结构性约束（允许字段、必填、
// 类型、prompt ≤8000、maxAttempts ≥1、timeoutMs ≥1000）从 schema 文件读，本文件不复制数字；
// schema 表达不了的图性质（stepId 唯一、deps 无环/无自指/无未知引用）与 R.1 数据面编译检查
// （stepId 字符约束、占位词法、引用三查——词法判定与渲染共用 prompt-render.js）在这里用代码补。
// validateDeclaration(decl) → { ok, errors[], warnings[] }：纯函数，不抛（任何垃圾输入都返形状良好的
// 结果），错误累积（一次报全，不首错即停）；warnings 是 R2.5 经济门禁建议（advisory，只在 ok
// 时非空——导出纯函数零 console，打印点在消费方：scheduler.run 启动一次 + 本文件尾的 D1.1
// dry-run CLI（第二个打印点，走 io.write 不走 console——纯函数契约不变））。
// 本校验器无时钟/无随机/fault 面——那些注入点属于 journal/scheduler/ask（规格 §6），声明校验是纯数据判定。
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { JOURNAL_RECORD_VERSION, validateJournalRecord } from './journal.js'
import { renderPrompt, scanTemplate, STEP_OUTPUT_LIMIT_BYTES } from './prompt-render.js'
import { parseRunIf } from './run-if.js'

/** schema 文件路径（打包面内，与 declaration.js 同目录）。 */
export const DECLARATION_SCHEMA_PATH = fileURLToPath(new URL('./declaration.schema.json', import.meta.url))
/** 解析后的 schema 文档；下游（driver/scheduler）可复用同一份，别再各自读盘。 */
export const DECLARATION_SCHEMA = JSON.parse(readFileSync(DECLARATION_SCHEMA_PATH, 'utf8'))

const ROOT = Object.freeze({ label: 'declaration' })
const TYPE_LABEL = Object.freeze({ string: '字符串', integer: '整数', object: '对象', array: '数组', boolean: '布尔', null: 'null' })

/** 步级允许字段与默认值——都从 schema 取（单一事实来源），供下游与测试交叉核对。 */
const STEP_FIELDS_SCHEMA = DECLARATION_SCHEMA.properties.steps.items.properties
export const DECLARATION_FIELDS = Object.freeze(Object.keys(DECLARATION_SCHEMA.properties))
export const STEP_FIELDS = Object.freeze(Object.keys(STEP_FIELDS_SCHEMA))
export const DECLARATION_DEFAULTS = Object.freeze({
  maxAttempts: STEP_FIELDS_SCHEMA.maxAttempts.default,
  timeoutMs: STEP_FIELDS_SCHEMA.timeoutMs.default,
  triggerRule: STEP_FIELDS_SCHEMA.trigger_rule.default,
  // E1.1：answer_schema 答复 invalid 重答上限（上限 3 入 DECLARATION_DEFAULTS 同处——蓝图 §2 E1.1）。
  // 答复 schema 不过只记 escalation-invalid（不销账），同 (question,answer) 重复不计数；本步
  // escalation-invalid 计数达上限 → 步 failed（stamp escalation-invalid-exhausted，计熔断）。
  // 计数判定在 scheduler.js（事件流推导），单一数字源在这里。
  escalationInvalidLimit: 3,
})
/** trigger_rule 枚举（R2.1）：join 语义三档，对直接 deps 判就绪。缺省 = all-succeeded（现行为）。 */
export const TRIGGER_RULES = Object.freeze(['all-succeeded', 'any-succeeded', 'all-done'])

const describeValue = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const joinPath = (parent, key) => (parent === null ? key : `${parent}.${key}`)

function matchesType(value, type) {
  switch (type) {
    case 'string':
      return typeof value === 'string'
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'object':
      return isObject(value)
    case 'array':
      return Array.isArray(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    default:
      return true // 未声明的 type 关键字不设限
  }
}

/**
 * 走 schema 子集（本仓用到的关键字：type / required / properties /
 * additionalProperties（false → 未知字段报错；schema 对象 → 未声明键逐键校验，Q5 metadata 用；
 * true/缺省 → 放行）/ items / minLength / maxLength / minimum）。
 * 类型不符即停在当前节点（内层形状留给类型修复后重报），错误累积不中断。
 */
function walkSchema(value, node, path, errors) {
  const type = node.type
  if (type !== undefined && !matchesType(value, type)) {
    if (type === 'integer' && typeof value === 'number') errors.push(`${label(path)}: 必须是整数（得到 ${value}）`)
    else errors.push(`${label(path)}: 必须是${TYPE_LABEL[type] ?? type}（得到 ${describeValue(value)}）`)
    return
  }
  if (isObject(value)) {
    for (const key of node.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`${label(path)}: 缺失必填字段 "${key}"`)
    }
    const props = node.properties
    const additional = node.additionalProperties
    for (const key of Object.keys(value)) {
      const sub = props?.[key]
      if (sub !== undefined) {
        walkSchema(value[key], sub, joinPath(path, key), errors)
        continue
      }
      if (additional === false) {
        if (props !== undefined) errors.push(`${label(path)}: 未知字段 "${key}"（允许：${Object.keys(props).join(', ')}）`)
        continue
      }
      if (isObject(additional)) walkSchema(value[key], additional, joinPath(path, key), errors)
    }
  }
  if (Array.isArray(value) && node.items) {
    value.forEach((el, i) => {
      walkSchema(el, node.items, `${path ?? ''}[${i}]`, errors)
    })
  }
  if (typeof value === 'string') {
    if (node.minLength !== undefined && value.length < node.minLength) {
      errors.push(node.minLength === 1 ? `${label(path)}: 不能为空` : `${label(path)}: 长度 ${value.length} 低于下限 ${node.minLength}`)
    }
    if (node.maxLength !== undefined && value.length > node.maxLength) {
      errors.push(`${label(path)}: 长度 ${value.length} 超过上限 ${node.maxLength}`)
    }
  }
  if (typeof value === 'number' && node.minimum !== undefined && value < node.minimum) {
    errors.push(`${label(path)}: 必须 ≥ ${node.minimum}（得到 ${value}）`)
  }
}

/** 根层报错用 "declaration" 前缀，内层直接 path（steps[0].prompt）。 */
function label(path) {
  return path === null ? ROOT.label : path
}

/** Levenshtein 编辑距离（单字符插入/删除/替换，单位代价；两行 DP，O(len b) 空间）。 */
function editDistance(a, b) {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i]
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

/**
 * 未知 stepId 的最近候选（Q1 Did-you-mean；纯函数不抛）。
 * 算法写死（蓝图 .zcode/plans/next-round-plan-v4.md Q 节 Q1）：取编辑距离最小的候选，
 * 并列取字典序首；最小距离 > `max(2, ⌈unknown 长度/2⌉)` 时返 null 不附（防无关建议噪声）。
 * 消费场景两处：deps 未知引用（本文件 graphErrors）+ R.1 引用三查的未知 stepId
 * （R.1 落地后接本函数——含点号 stepId 的词法编译错同获候选；lightflow compiler.py:71-81 先例）。
 */
export function nearestStepId(unknown, candidates) {
  if (typeof unknown !== 'string' || unknown.length === 0) return null
  const threshold = Math.max(2, Math.ceil(unknown.length / 2))
  let best = null
  let bestDist = Infinity
  for (const candidate of candidates ?? []) {
    if (typeof candidate !== 'string') continue
    const d = editDistance(unknown, candidate)
    if (d < bestDist || (d === bestDist && (best === null || candidate < best))) {
      best = candidate
      bestDist = d
    }
  }
  return best !== null && bestDist <= threshold ? best : null
}

/**
 * deps 传递闭包（BFS，每步缓存；未知引用边已由 graphErrors 单报，这里只沿已知边走）——
 * R.1③ 引用三查与 R2.2 run_if 闭包查共用（蓝图 R2.2「复用现成 closureOf BFS」）。
 */
function makeClosureOf(byId) {
  const closureCache = new Map()
  return (id) => {
    if (closureCache.has(id)) return closureCache.get(id)
    const seen = new Set()
    const queue = (byId.get(id)?.step.deps ?? []).filter((d) => typeof d === 'string' && byId.has(d))
    while (queue.length > 0) {
      const d = queue.shift()
      if (seen.has(d)) continue
      seen.add(d)
      queue.push(...(byId.get(d)?.step.deps ?? []).filter((x) => typeof x === 'string' && byId.has(x)))
    }
    closureCache.set(id, seen)
    return seen
  }
}

/** 图性质：stepId 唯一；deps 无未知引用、无自引用；其余边做环检测（自引用已单报，不进图）。 */
function graphErrors(decl, errors) {
  const steps = decl.steps
  if (!Array.isArray(steps)) return

  const firstSeen = new Map() // stepId → 首见下标
  steps.forEach((step, i) => {
    const id = isObject(step) ? step.stepId : undefined
    if (typeof id !== 'string') return
    if (firstSeen.has(id)) errors.push(`steps[${i}].stepId: 重复 "${id}"（首见 steps[${firstSeen.get(id)}]）`)
    else firstSeen.set(id, i)
  })

  const graph = new Map() // stepId → deps（自引用除外；非字符串/非数组的形状错已由 schema 层报）
  steps.forEach((step, i) => {
    if (!isObject(step) || typeof step.stepId !== 'string' || !Array.isArray(step.deps)) return
    const edges = []
    step.deps.forEach((dep, j) => {
      if (typeof dep !== 'string') return
      if (dep === step.stepId) errors.push(`steps[${i}].deps[${j}]: 自引用 "${dep}"`)
      else {
        if (!firstSeen.has(dep)) {
          const hint = nearestStepId(dep, firstSeen.keys())
          errors.push(`steps[${i}].deps[${j}]: 未知引用 "${dep}"（不在任何 stepId 里${hint ? `——最近候选 "${hint}"？` : ''}）`)
        }
        edges.push(dep)
      }
    })
    graph.set(step.stepId, edges)
  })

  // 环：DFS 灰染，灰边即环；每条灰边报一条（同一 SCC 多个环会各报一次，可接受）。
  const color = new Map() // 0 白 1 灰 2 黑
  const stack = []
  const visit = (id) => {
    color.set(id, 1)
    stack.push(id)
    for (const dep of graph.get(id) ?? []) {
      const c = color.get(dep) ?? 0
      if (c === 1) {
        const at = stack.indexOf(dep)
        errors.push(`steps: deps 环 ${[...stack.slice(at), dep].join(' → ')}`)
      } else if (c !== 2) {
        visit(dep)
      }
    }
    stack.pop()
    color.set(id, 2)
  }
  for (const id of graph.keys()) {
    if ((color.get(id) ?? 0) === 0) visit(id)
  }
}

// ── R2.1 trigger_rule 编译校验（join 三档）──────────────────────────────────────

/**
 * trigger_rule 编译校验（R2.1；schema 层表达不了——walkSchema 子集无 enum 关键字，
 * 枚举成员与「非默认档需要 deps」的单一事实来源在这里）：
 *   ① 非枚举值 → 编译错（附 Q1 Did-you-mean 候选——nearestStepId 对三档枚举取最近）；
 *   ② any-succeeded / all-done 且 deps 为空数组 → 编译错（空 deps 无 join 源——any 永无
 *      done 可数、all-done 恒真会把无依赖步变成语义漂移；要无条件跑就省略 trigger_rule）。
 * ②只查声明级（join 语义归声明；ask 单步路径不 join，validateStep 只带①的形状查）；
 *   deps 缺失/非数组由 schema 层单报，这里不重复判。非字符串值同由 schema 层类型错单报。
 */
function triggerRuleErrors(step, label, errors) {
  const rule = step.trigger_rule
  if (rule === undefined || typeof rule !== 'string') return
  if (!TRIGGER_RULES.includes(rule)) {
    const hint = nearestStepId(rule, TRIGGER_RULES)
    errors.push(`${label}: 不认识 "${rule}"（允许：${TRIGGER_RULES.join(' / ')}；缺省 all-succeeded${hint ? `——最近候选 "${hint}"？` : ''}）`)
    return
  }
  if (rule !== 'all-succeeded' && Array.isArray(step.deps) && step.deps.length === 0) {
    errors.push(`${label}: "${rule}" 需要 deps 至少 1 项（空 deps 无 join 源——要无条件跑就省略 trigger_rule）`)
  }
}

// ── R.1 数据面编译检查（②stepId 字符约束 + 占位词法 + ③引用三查）──────────────

/**
 * stepId 字符约束（R.1②）：被引用 stepId 禁止包含 `.`、`}` 与空白——占位词法
 * `{{outputs.<stepId>[.<key>]}}` 里 stepId 与 key 的边界靠这些字符判定，含点号 stepId
 * 从源头消灭 `a.b` 歧义（含点号 stepId 的编译错同获 Q1 Did-you-mean 候选）。
 */
function stepIdLexiconErrors(steps, errors) {
  const ids = steps.filter((s) => isObject(s) && typeof s.stepId === 'string').map((s) => s.stepId)
  steps.forEach((step, i) => {
    if (!isObject(step) || typeof step.stepId !== 'string') return // 形状错已由 schema 层报
    const id = step.stepId
    if (!/[.}\s]/.test(id)) return
    const hint = nearestStepId(id, ids.filter((x) => x !== id))
    errors.push(
      `steps[${i}].stepId: 含 "."、"}" 或空白的 stepId 不允许（占位词法歧义源头，R.1）："${id}"${hint ? `——最近候选 "${hint}"？` : ''}`,
    )
  })
}

/**
 * 占位词法 + 引用三查（R.1②③；lightflow compiler.py:536-578 对应物）。
 * 词法：prompt 里一切 `{{…}}` 必须匹配两条严格语法（判定与渲染共用 prompt-render.js 的
 * scanTemplate——单一事实来源），不匹配一律编译错。三查逐占位符（引用闭包上游）：
 *   ① 被引用 stepId 存在（未知引用附 Q1 Did-you-mean 候选）；
 *   ② 在本步 deps 的传递闭包内（数据面引用必须沿依赖边——调度序保证注入时上游已 done）；
 *   ③ 被引用步声明了 schema（无 schema 步无结构化产出，无物可引）。
 */
function placeholderCompileErrors(decl, errors) {
  const steps = decl.steps
  if (!Array.isArray(steps)) return

  const byId = new Map() // stepId → { step, index }（重复 stepId 已由 graphErrors 单报，这里取首见）
  steps.forEach((step, i) => {
    if (isObject(step) && typeof step.stepId === 'string' && !byId.has(step.stepId)) byId.set(step.stepId, { step, index: i })
  })
  const closureOf = makeClosureOf(byId)

  steps.forEach((step, i) => {
    if (!isObject(step) || typeof step.prompt !== 'string') return // 形状错已由 schema 层报
    const scan = scanTemplate(step.prompt)
    for (const message of scan.errors) errors.push(`steps[${i}].prompt: ${message}`)
    for (const ref of scan.refs) {
      if (!byId.has(ref)) {
        const hint = nearestStepId(ref, byId.keys())
        errors.push(`steps[${i}].prompt: 占位符引用未知 stepId "${ref}"（不在任何 stepId 里${hint ? `——最近候选 "${hint}"？` : ''}）`)
        continue
      }
      if (!closureOf(step.stepId).has(ref)) {
        errors.push(`steps[${i}].prompt: 占位符引用 "${ref}" 不在本步 deps 传递闭包内（数据面引用必须沿依赖边——把 "${ref}" 加进本步 deps，或改走文件总线）`)
        continue
      }
      if (byId.get(ref).step.schema === undefined) {
        errors.push(`steps[${i}].prompt: 被引用步 "${ref}" 无 schema——该步无结构化产出可引用（给 "${ref}" 声明 schema，或改走文件总线）`)
      }
    }
  })
}

/**
 * run_if 编译校验（R2.2；文法/资源判定与求值共用 run-if.js 的 parser——单一事实来源）：
 *   ① 文法/资源（≤256 字节 / ≤64 AST 节点 / 括号深度 ≤8）不过 → 编译错（runIf 的解析错误原样带出）；
 *   ② 引用 stepId 必须存在（未知 → 编译错 + Q1 Did-you-mean 候选）；
 *   ③ 引用 stepId 必须 ∈ 本步 deps 的传递闭包（run_if 只能看依赖上游的步态——调度序保证
 *      求值时上游已终态；闭包外 → 编译错，附「加进 deps」的行动指引）。
 * ②③是**声明级**性质（要全声明步表与 deps 图）——validateStep（ask 单步路径）只带①的
 * 解析级查（run_if 在 ask 不求值，编译门漏放的运行期兜底归 scheduler）。
 * 非 string 的 run_if 由 schema 层类型错单报，这里不重复。
 */
function runIfCompileErrors(decl, errors) {
  const steps = decl.steps
  if (!Array.isArray(steps)) return
  const byId = new Map() // stepId → { step, index }（首见；重复已由 graphErrors 单报）
  steps.forEach((step, i) => {
    if (isObject(step) && typeof step.stepId === 'string' && !byId.has(step.stepId)) byId.set(step.stepId, { step, index: i })
  })
  const closureOf = makeClosureOf(byId)
  steps.forEach((step, i) => {
    if (!isObject(step) || typeof step.run_if !== 'string') return
    const label = `steps[${i}].run_if`
    const parsed = parseRunIf(step.run_if)
    if (!parsed.ok) {
      for (const message of parsed.errors) errors.push(`${label}: ${message}`)
      return
    }
    const closure = closureOf(step.stepId)
    for (const ref of parsed.refs) {
      if (!byId.has(ref.stepId)) {
        const hint = nearestStepId(ref.stepId, byId.keys())
        errors.push(`${label}: 引用未知 stepId "${ref.stepId}"（不在任何 stepId 里${hint ? `——最近候选 "${hint}"？` : ''}）`)
        continue
      }
      if (!closure.has(ref.stepId)) {
        errors.push(`${label}: 引用 "${ref.stepId}" 不在本步 deps 传递闭包内（run_if 只能看依赖上游的步态——把 "${ref.stepId}" 加进本步 deps）`)
      }
    }
  })
}

/**
 * outputs 路径形式判据（P1.2 第 6 条；平台无关，自写不依赖 path.isAbsolute——
 * Windows 判据要认盘符，POSIX 判据要认 // 与 /，isAbsolute 在两平台语义相反）：
 *   绝对路径 = Windows 盘符（^[A-Za-z]:[\/]）| UNC（^//）| POSIX 根（^/）；
 *   home 相对 = ^~/（引擎以 os.homedir() 展开，其余字面处理）。
 * 其余一切形式（相对路径、~user、file:// 等）都拒——判据单一事实来源在本文件，
 * declaration.schema.json 只约束类型与项数（1-8），两处注释互指。
 */
export function isEngineOutputsPath(s) {
  return typeof s === 'string' && /^([A-Za-z]:[\\/]|\/\/|\/|~\/)/.test(s)
}

/** outputs 数量与逐项形式检查（walkSchema 没有 minItems/maxItems/pattern，这里代码补；label 定报错前缀）。 */
function outputsErrors(outputs, label, errors) {
  if (!Array.isArray(outputs)) return // 类型错已由 schema 层报，这里不重复
  if (outputs.length < 1 || outputs.length > 8) {
    errors.push(`${label}: 项数必须 1-8（得到 ${outputs.length}）`)
  }
  outputs.forEach((p, j) => {
    if (typeof p === 'string' && !isEngineOutputsPath(p)) {
      errors.push(`${label}[${j}]: 必须是绝对路径或 ~/ 前缀（盘符/UNC/POSIX 根；相对路径与其余形式不收——得到 ${JSON.stringify(p)}）`)
    }
  })
}

/** 平凡声明警告语（R2.5 落点1；批次 C 的 dry-run 判读行取同一常量——两落点共用一张表）。 */
export const TRIVIAL_DECLARATION_WARNING =
  '单步直线任务建议直接 driver 派发——起 run 的编排开销（调度器+journal+子会话）通常不划算；若确需 hole/escalation/门禁可忽略本警告'

/**
 * 平凡判据（R2.5 一张表，两落点共用）：平凡 = 单步 && deps 空 && 无 schema && 无 outputs &&
 * 无 run_if && 无 answer_schema（抑制元六件任一在场或多步 → 非平凡，不判读——第六件「无
 * answer_schema」随 E1.1 合入窗落位：合法单步 escalation（问句挂起等人工裁决）吃警告属于
 * 误警，明明可判却不判）。timeoutMs/maxAttempts/agent/model/metadata/description 不抑制
 * （ask 路径同样吃预算/纯标注——ask.js 导入 DECLARATION_DEFAULTS 为证）；trigger_rule 无需
 * 条款（单步非默认档被编译错挡死，R2.1）。返回警告语或 null（纯函数，不打印）。
 */
function trivialityWarning(decl) {
  const steps = decl.steps
  if (!Array.isArray(steps) || steps.length !== 1) return null
  const step = steps[0]
  if (!isObject(step)) return null
  if (!Array.isArray(step.deps) || step.deps.length > 0) return null
  if (step.schema !== undefined) return null
  if (step.outputs !== undefined) return null
  if (step.run_if !== undefined) return null
  if (step.answer_schema !== undefined) return null // E1.1 第六抑制元
  return TRIVIAL_DECLARATION_WARNING
}

/**
 * 校验引擎运行声明。
 * @param {*} decl 任意输入（含垃圾值）——不抛，一律返 { ok, errors, warnings }。
 * @returns {{ ok: boolean, errors: string[], warnings: string[] }} ok === (errors.length === 0)；
 *   warnings 是 R2.5 经济门禁建议（advisory，不阻断）：只在校验通过时判读（平凡声明恰一条，
 *   其余为空）——打印归消费方（scheduler.run 启动一次 + 批次 C dry-run 判读行），本文件零 console。
 */
export function validateDeclaration(decl) {
  const errors = []
  if (!isObject(decl)) {
    errors.push(`${ROOT.label}: 必须是对象（得到 ${describeValue(decl)}）`)
    return { ok: false, errors, warnings: [] }
  }
  walkSchema(decl, DECLARATION_SCHEMA, null, errors)
  graphErrors(decl, errors)
  if (Array.isArray(decl.steps)) {
    stepIdLexiconErrors(decl.steps, errors) // R.1②：stepId 禁 . } 空白（含点号 stepId 同获 Q1 候选）
    placeholderCompileErrors(decl, errors) // R.1②③：占位词法 + 引用三查
    runIfCompileErrors(decl, errors) // R2.2：run_if 文法/资源/引用存在/闭包
    decl.steps.forEach((step, i) => {
      if (isObject(step)) triggerRuleErrors(step, `steps[${i}].trigger_rule`, errors) // R2.1：枚举 + 非默认档 deps 非空
      if (isObject(step) && step.outputs !== undefined) outputsErrors(step.outputs, `steps[${i}].outputs`, errors)
    })
  }
  const ok = errors.length === 0
  const warning = ok ? trivialityWarning(decl) : null // advisory 只在通过时判读（打印点在消费方）
  return { ok, errors, warnings: warning === null ? [] : [warning] }
}

/**
 * 单步形状校验（schema 的 steps.items 子树；报错 path 前缀 "step"）。
 * ask.js 的 step 入参校验用（S5 依赖「schema 校验」）。图性质（stepId 唯一 / deps 环、
 * 自指、未知引用）是**声明级**性质，单步无可查图，这里不查——ask 只执行一步，deps 不归它管。
 * 纯函数不抛，错误累积；与 validateDeclaration 同一 walkSchema 子集（单一事实来源）。
 */
export function validateStep(step) {
  const errors = []
  if (!isObject(step)) {
    errors.push(`step: 必须是对象（得到 ${describeValue(step)}）`)
    return { ok: false, errors }
  }
  walkSchema(step, DECLARATION_SCHEMA.properties.steps.items, 'step', errors)
  // R.1②：占位词法单步也查（ask 路径无渲染器，词法坏形/引用形状的 prompt 会原样漏给子会话）；
  // 引用三查是**声明级**性质（要全声明步表与 deps 图），单步无可查，这里不查。
  if (isObject(step) && typeof step.prompt === 'string') {
    for (const message of scanTemplate(step.prompt).errors) errors.push(`step.prompt: ${message}`)
  }
  if (isObject(step) && typeof step.stepId === 'string' && /[.}\s]/.test(step.stepId)) {
    errors.push(`step.stepId: 含 "."、"}" 或空白的 stepId 不允许（占位词法歧义源头，R.1）："${step.stepId}"`)
  }
  if (isObject(step)) triggerRuleErrors(step, 'step.trigger_rule', errors) // R2.1：枚举形状查（空 deps 判定归声明级，见 triggerRuleErrors 注）
  // R2.2：run_if 解析级查（文法/资源）——引用存在/闭包是声明级性质，单步路径不查（ask 不求值 run_if）
  if (isObject(step) && typeof step.run_if === 'string') {
    const parsed = parseRunIf(step.run_if)
    if (!parsed.ok) for (const message of parsed.errors) errors.push(`step.run_if: ${message}`)
  }
  if (isObject(step) && step.outputs !== undefined) outputsErrors(step.outputs, 'step.outputs', errors)
  return { ok: errors.length === 0, errors }
}

/**
 * 任意值对任意 schema 子树校验（同一 walkSchema 子集；rootLabel 定根层报错前缀）。
 * ask.js 用 step.schema 校验子会话产出（declaration.schema.json：schema 是
 * 「结果 JSON Schema，ask.js 用它校验子会话产出」）。schema 非对象如实报 not-ok
 * （纯函数不抛原则不变；调用方在 validateStep 之后用它，schema 已保证是对象）。
 */
export function validateValue(value, schema, rootLabel = 'value') {
  const errors = []
  if (!isObject(schema)) {
    errors.push(`${rootLabel}.schema: 必须是对象（得到 ${describeValue(schema)}）`)
    return { ok: false, errors }
  }
  walkSchema(value, schema, rootLabel, errors)
  return { ok: errors.length === 0, errors }
}

// ── D1.1 dry-run 干跑预览（批次 C；蓝图 .zcode/plans/next-round-plan-v5.md §2 D1.1 + R2.5 落点2）──
//
// 入口：node plugin/src/engine/declaration.js --dry-run <declPath> [--journal <journalPath>] [--full]
// 退出码：0 = 报告产出（含 advisory / journal torn 降级 / 不可渲染如实报——这些是数据不是工具失败）；
//         1 = 用法错或声明/journal 文件读不到、JSON 解析不过；2 = 声明编译不过（errors 全列 stderr）。
//
// stdout 纪律（critic A7，写死）：默认只出模板骨架——首行规模判读行（R2.5 落点2：`规模：N 步 ·
// 最大深度 D · 分支 B 处 · 数据面引用 R 处` + 判读行，平凡判据两落点共用一张表，原料 =
// validateDeclaration 的 warnings[]）+ 逐步占位符名 + 注入段字节数 + 32KiB 判定 + 求值表 +
// advisory。注入段全文不进 stdout（stdout 常被 CI/日志捕获——--journal 回放时注入段就是上游
// 产出/用户数据）；确需全文加 --full，usage 与输出横幅都标注「含上游数据」。
// journal 读面：--journal 一律先过 validateJournalRecord；torn（解析不过/形状坏/runId 不符/读盘错，
// 与 createJournal 同一四reason词表）→ 报「journal torn（reason）」并把求值表降级「取决于运行时」
// ——不 crash、不消费半截数据；全程只读零写入（v1 旧形状也不升戳——装载升戳是 createJournal
// 写路径语义，dry-run 不写盘）。显式指名的 --journal 文件不存在 = 用法错（1），不按 torn 降级
// （缺文件与撕裂是两回事，混报会掩盖手误）。
// 可跳闭包引用（R2.3 清单 13）→ advisory 非错误：基线失败风险（任何 dep 都可能 failed → 连带
// 作废）是既有 outputs-missing 语义，不警；警的是声明面显式可跳路径——被引用步自带 run_if
// （可求值 false 自跳）/ 其 deps 闭包含 run_if 步（级联可跳，本步连带作废）/ trigger_rule
// any-succeeded（全失败档 → superseded）。
// 渲染求值复用 prompt-render.js renderPrompt 纯函数（R.1④ 预留的二期消费方）——注入口径、字节
// 记账、32KiB 上限判定与调度器 dispatch 期同一份代码，不另造第二套词法/记账。

const DRY_RUN_USAGE =
  '用法：node plugin/src/engine/declaration.js --dry-run <declPath> [--journal <journalPath>] [--full]\n' +
  '  --dry-run  干跑预览：编译校验 + 引用三查 + 逐步渲染求值（复用 prompt-render.js renderPrompt 纯函数）\n' +
  '  --journal  只读回放 journal 结构化产出（先过 validateJournalRecord；torn → 降级报告，不 crash；零写入）\n' +
  '  --full     额外输出渲染后 prompt 全文（含上游数据——stdout 常被 CI/日志捕获，慎用）\n' +
  '  退出码：0 = 报告产出（含 advisory/torn 降级/不可渲染如实报）；1 = 用法或文件读取错误；2 = 声明编译不过'

/**
 * 规模行四数（R2.5 落点2；纯函数）。N = 步数；D = 最长 deps 链层数（无依赖步 = 1）；
 * B = 分支点数（≥2 直接依赖的 fan-in 汇聚 + 被 ≥2 步直接依赖的 fan-out 分叉，同一步兼具计 2）；
 * R = 各步占位符引用数之和（scanTemplate refs，步内首现去重）。调用前提 = 声明已过编译
 * （无未知引用/无环——这里不重复防御，只沿已知边走）。
 */
function dryRunScaleFacts(decl) {
  const steps = Array.isArray(decl.steps) ? decl.steps : []
  const byId = new Map()
  for (const step of steps) {
    if (isObject(step) && typeof step.stepId === 'string' && !byId.has(step.stepId)) byId.set(step.stepId, step)
  }
  const depth = new Map()
  const depthOf = (id) => {
    if (depth.has(id)) return depth.get(id)
    const own = byId.get(id)
    const deps = Array.isArray(own?.deps) ? own.deps.filter((d) => byId.has(d)) : []
    const value = deps.length > 0 ? 1 + Math.max(...deps.map(depthOf)) : 1
    depth.set(id, value)
    return value
  }
  let maxDepth = 0
  let branchCount = 0
  const referrers = new Map() // depId → 直接依赖它的步集合（fan-out 判据）
  for (const [id, step] of byId) {
    maxDepth = Math.max(maxDepth, depthOf(id))
    const deps = Array.isArray(step.deps) ? step.deps : []
    if (deps.length >= 2) branchCount += 1 // fan-in 汇聚点
    for (const dep of deps) {
      if (!byId.has(dep)) continue
      if (!referrers.has(dep)) referrers.set(dep, new Set())
      referrers.get(dep).add(id)
    }
  }
  for (const set of referrers.values()) {
    if (set.size >= 2) branchCount += 1 // fan-out 分叉点
  }
  let dataRefCount = 0
  for (const step of steps) {
    if (isObject(step) && typeof step.prompt === 'string') dataRefCount += scanTemplate(step.prompt).refs.length
  }
  return { stepCount: steps.length, maxDepth, branchCount, dataRefCount }
}

/**
 * 可跳闭包引用 advisory（R2.3 清单 13 的 dry-run 落地面；纯函数，只算不打印）。
 * 返回 [{ stepIndex, ref, why }]——编译错面（未知引用/闭包外）不在这里（validateDeclaration 已挡），
 * 这里只收「引用合法但运行期可能无产出」的显式可跳路径。
 */
function skippableClosureAdvisories(decl) {
  const steps = Array.isArray(decl.steps) ? decl.steps : []
  const byId = new Map()
  steps.forEach((step) => {
    if (isObject(step) && typeof step.stepId === 'string' && !byId.has(step.stepId)) byId.set(step.stepId, { step })
  })
  const closureOf = makeClosureOf(byId)
  const out = []
  steps.forEach((step, i) => {
    if (!isObject(step) || typeof step.prompt !== 'string') return
    for (const ref of scanTemplate(step.prompt).refs) {
      const refStep = byId.get(ref)?.step
      if (!isObject(refStep)) continue // 未知引用是编译错，不是 advisory
      const whys = []
      if (refStep.run_if !== undefined) whys.push('自带 run_if（可求值 false 自跳）')
      for (const cid of closureOf(ref)) {
        if (isObject(byId.get(cid)?.step) && byId.get(cid).step.run_if !== undefined) {
          whys.push(`deps 闭包含 run_if 步 "${cid}"（级联可跳，本步连带作废）`)
          break
        }
      }
      if (refStep.trigger_rule === 'any-succeeded') whys.push('trigger_rule any-succeeded（全失败档 → 步 superseded）')
      if (whys.length > 0) out.push({ stepIndex: i, ref, why: whys.join('；') })
    }
  })
  return out
}

const DRY_RUN_DEAD_STATES = Object.freeze(['failed', 'superseded', 'skipped']) // 终态且无产出
const DRY_RUN_UNDECIDED_STATES = Object.freeze(['declared', 'dispatching', 'running']) // 未终态，产出未定

/**
 * 干跑报告装配（纯函数；IO 归 dryRunCli）。
 * @param {*} decl 已过 validateDeclaration（ok）的声明
 * @param {{kind:'none'}|{kind:'torn', reason:string}|{kind:'ok', outputs:object, states:Map<string,string>, versionNote:string}} journal
 * @param {string[]} warnings validateDeclaration 的 warnings[]（R2.5 原料——判读行是第二个打印点）
 * @returns {{ lines: string[], fullBlocks: Array<{stepId: string, kind: 'full'|'skip', text?: string, reason?: string}> }}
 */
function buildDryRunReport(decl, journal, warnings) {
  const steps = Array.isArray(decl.steps) ? decl.steps : []
  const facts = dryRunScaleFacts(decl)
  const lines = []
  lines.push(`规模：${facts.stepCount} 步 · 最大深度 ${facts.maxDepth} · 分支 ${facts.branchCount} 处 · 数据面引用 ${facts.dataRefCount} 处`)
  if (warnings.length > 0) lines.push(`判读：直线单步：建议不起 run，直接派发（advisory：${warnings.join(' ')}）`)
  else lines.push('判读：编排形状合理')
  if (journal.kind === 'torn') lines.push(`journal torn（${journal.reason}）——求值表降级为「取决于运行时」，不消费半截数据`)
  else if (journal.kind === 'ok') lines.push(`journal（只读回放，零写入；${journal.versionNote}）`)

  const fullBlocks = []
  steps.forEach((step, i) => {
    if (!isObject(step) || typeof step.prompt !== 'string') return // 编译已挡，防御性跳过
    const deps = Array.isArray(step.deps) ? step.deps.join(',') : ''
    const refs = scanTemplate(step.prompt).refs
    const refLabel = refs.length > 0 ? refs.map((r) => `outputs.${r}`).join(',') : '-'
    const prefix = `[${i + 1}/${steps.length}] ${step.stepId}：deps ${deps.length > 0 ? deps : '-'} · 占位符 ${refLabel}`
    let line
    let block
    if (refs.length === 0) {
      line = `${prefix} · 注入段 0 字节 · 32KiB 判定 PASS（0 ≤ ${STEP_OUTPUT_LIMIT_BYTES}）· 求值 模板即全文（无占位符，与运行时无关）`
      block = { stepId: step.stepId, kind: 'full', text: step.prompt }
    } else if (journal.kind === 'torn') {
      line = `${prefix} · 注入段 取决于运行时 · 32KiB 判定 取决于运行时 · 求值 取决于运行时（journal torn——不消费半截数据）`
      block = { stepId: step.stepId, kind: 'skip', reason: '取决于运行时（journal torn）' }
    } else if (journal.kind !== 'ok') {
      line = `${prefix} · 注入段 取决于运行时 · 32KiB 判定 取决于运行时 · 求值 取决于运行时（未提供 --journal）`
      block = { stepId: step.stepId, kind: 'skip', reason: '取决于运行时（未提供 --journal）' }
    } else {
      const dead = refs.filter((r) => DRY_RUN_DEAD_STATES.includes(journal.states.get(r)))
      const undecided = refs.filter((r) => {
        const st = journal.states.get(r)
        return st === undefined || DRY_RUN_UNDECIDED_STATES.includes(st)
      })
      if (dead.length > 0) {
        const detail = dead.map((r) => `"${r}"（journal ${journal.states.get(r)}）`).join('、')
        line = `${prefix} · 求值 不可渲染——上游无产出：${detail}；运行期按 outputs-missing 语义如实失败`
        block = { stepId: step.stepId, kind: 'skip', reason: `不可渲染——上游无产出（${detail}）` }
      } else if (undecided.length > 0) {
        const detail = undecided.map((r) => `"${r}"${journal.states.has(r) ? `（journal ${journal.states.get(r)}）` : '（journal 无该步记录）'}`).join('、')
        line = `${prefix} · 注入段 取决于运行时 · 32KiB 判定 取决于运行时 · 求值 取决于运行时（${detail}——产出未定）`
        block = { stepId: step.stepId, kind: 'skip', reason: `取决于运行时（${detail}）` }
      } else {
        const rendered = renderPrompt(step.prompt, journal.outputs) // 与调度器 dispatch 同一求值面
        if (rendered.ok) {
          line = `${prefix} · 注入段 ${rendered.injectedBytes} 字节 · 32KiB 判定 PASS（${rendered.injectedBytes} ≤ ${STEP_OUTPUT_LIMIT_BYTES}）· 求值 可渲染（journal 产出已回放注入：${refs.map((r) => `${r}=done`).join('、')}）`
          block = { stepId: step.stepId, kind: 'full', text: rendered.prompt }
        } else if (rendered.reason === 'injection-over-limit') {
          line = `${prefix} · 注入段 ${rendered.bytes} 字节 · 32KiB 判定 FAIL（${rendered.bytes} > ${rendered.limit}）· 求值 不可渲染——注入超限（injection-over-limit；运行期步 failed 不可重试）`
          block = { stepId: step.stepId, kind: 'skip', reason: '不可渲染——注入超限（injection-over-limit）' }
        } else {
          const detail =
            rendered.reason === 'missing-key'
              ? `步 "${rendered.stepId}" 的产出上无 key "${rendered.key}"`
              : `步 "${rendered.stepId}" 无产出记录（done 迁移未带 output）`
          line = `${prefix} · 求值 不可渲染——${detail}（${rendered.reason}）；运行期按 outputs-missing 语义如实失败`
          block = { stepId: step.stepId, kind: 'skip', reason: `不可渲染——${detail}` }
        }
      }
    }
    lines.push(line)
    fullBlocks.push(block)
  })

  const advisories = skippableClosureAdvisories(decl).map(
    (a) => `advisory：steps[${a.stepIndex}].prompt 引用 "${a.ref}"——显式可跳路径（${a.why}）可能在运行期无产出（outputs-missing 语义如实失败；advisory 不阻断，R2.3-13）`,
  )
  if (advisories.length > 0) lines.push(...advisories)
  else lines.push('advisory：（无）')
  return { lines, fullBlocks }
}

/**
 * --dry-run 单命令入口（可注入 argv/io 直测；返回退出码，不自己 process.exit——退出码交给
 * 调用方/主守卫设 process.exitCode，stdout 自然冲刷）。CLI 面只做：解析参数 → 读文件 →
 * validateDeclaration（编译+引用三查，R.1③/R2.2 全在这里）→ journal 只读回放（先过
 * validateJournalRecord）→ buildDryRunReport 装配 → io 输出。
 * @param {string[]} argv 命令行参数（缺省 process.argv.slice(2)）
 * @param {{out?: {write: (s: string) => void}, err?: {write: (s: string) => void}}} [io] 输出注入（缺省 stdout/stderr；测试用）
 * @returns {number} 退出码（0 报告产出 / 1 用法或读取错误 / 2 编译不过）
 */
export function dryRunCli(argv = process.argv.slice(2), io = {}) {
  const out = io.out ?? process.stdout
  const err = io.err ?? process.stderr
  const fail = (code, message) => {
    err.write(`${message}\n`)
    return code
  }
  if (!Array.isArray(argv) || argv[0] !== '--dry-run' || argv.length < 2) return fail(1, DRY_RUN_USAGE)
  let declPath = null
  let journalPath = null
  let full = false
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--full') full = true
    else if (arg === '--journal') {
      const next = argv[i + 1]
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('--')) return fail(1, DRY_RUN_USAGE)
      journalPath = next
      i += 1
    } else if (arg.startsWith('--')) return fail(1, DRY_RUN_USAGE)
    else if (declPath === null) declPath = arg
    else return fail(1, DRY_RUN_USAGE)
  }
  if (declPath === null) return fail(1, DRY_RUN_USAGE)
  let decl
  try {
    decl = JSON.parse(readFileSync(declPath, 'utf8'))
  } catch (error) {
    return fail(1, `declaration.js --dry-run：声明文件读取/JSON 解析失败（${declPath}）：${String(error?.message ?? error).slice(0, 200)}\n${DRY_RUN_USAGE}`)
  }
  const verdict = validateDeclaration(decl) // 编译 + 引用三查 + run_if 编译查（全在这里，不另造第二套）
  if (!verdict.ok) {
    err.write(`declaration.js --dry-run：声明编译不过（${verdict.errors.length} 错）——不产报告骨架：\n`)
    for (const message of verdict.errors) err.write(`  ${message}\n`)
    return 2
  }

  // journal 读面（只读）：先过 validateJournalRecord；torn 四 reason 与 createJournal 同词表。
  let journal = { kind: 'none' }
  if (journalPath !== null) {
    let raw = null
    try {
      raw = readFileSync(journalPath, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return fail(1, `declaration.js --dry-run：--journal 文件不存在（${journalPath}）——显式指名的读对象缺位是用法错误，不按 torn 降级`)
      }
      journal = { kind: 'torn', reason: 'read-error' }
    }
    if (journal.kind !== 'torn') {
      let parsed = null
      try {
        parsed = JSON.parse(raw)
      } catch {
        journal = { kind: 'torn', reason: 'unparseable' }
      }
      if (journal.kind !== 'torn') {
        const record = validateJournalRecord(parsed) // 合法返回原值，否则 null（形状坏）
        if (!record) journal = { kind: 'torn', reason: 'shape-invalid' }
        else if (record.runId !== decl.runId) journal = { kind: 'torn', reason: 'run-mismatch' }
        else {
          const outputs = {}
          const states = new Map()
          for (const [stepId, entry] of Object.entries(record.steps)) {
            states.set(stepId, entry.state)
            if (entry.state !== 'done') continue
            const done = [...entry.history].reverse().find((h) => h.to === 'done')
            if (done?.payload?.output !== undefined) outputs[stepId] = done.payload.output
          }
          const versionNote =
            record.version === JOURNAL_RECORD_VERSION
              ? `version ${record.version}`
              : `version ${record.version}（旧形状）按 v${JOURNAL_RECORD_VERSION} 兼容读取`
          journal = { kind: 'ok', outputs, states, versionNote }
        }
      }
    }
  }

  const report = buildDryRunReport(decl, journal, verdict.warnings)
  const outLines = [...report.lines]
  if (full) {
    outLines.push('--full 渲染全文（含上游数据——stdout 常被 CI/日志捕获，勿用于敏感现场）')
    for (const block of report.fullBlocks) {
      if (block.kind === 'full') {
        outLines.push(`--- full-prompt begin: ${block.stepId} ---`)
        outLines.push(block.text)
        outLines.push(`--- full-prompt end: ${block.stepId} ---`)
      } else {
        outLines.push(`--- full-prompt skip: ${block.stepId}（${block.reason}） ---`)
      }
    }
  }
  out.write(`${outLines.join('\n')}\n`)
  return 0
}

// 直跑主守卫（ESM 标准判据，salvage-report.js 同款）：node plugin/src/engine/declaration.js
// --dry-run <declPath> …；被 import（测试/引擎内复用/打包）时不触发。
const INVOKED_AS_CLI = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (INVOKED_AS_CLI) process.exitCode = dryRunCli(process.argv.slice(2))
