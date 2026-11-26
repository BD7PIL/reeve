// E1 引擎 run_if 条件表达式（R2.2；蓝图 next-round-plan-v5.md §2 R2.2）。
//
// 职责：run_if 字符串的词法切分、递归下降解析、资源上限、引用收集与求值——纯函数，无时钟
// 无 IO 无随机（§6）。依赖方向：declaration.js（编译校验：文法/资源/引用存在/闭包）与
// scheduler.js（运行期求值：前置条件把门后调 evaluateRunIf）都只进不出本模块——判定与求值
// 共用同一 parser（单一事实来源，编译过的表达式运行期不可能解析失败）。
//
// 文法（写死；运算符优先级 ! > && > ||，支持括号）：
//   expr    := or
//   or      := and ( '||' and )*
//   and     := unary ( '&&' unary )*
//   unary   := '!' unary | primary
//   primary := '(' expr ')' | operand
//   operand := stepId ( ':' state )?        state := done | failed | skipped | superseded
// 词法：表达式内引用的 stepId 禁含 ':'（':' 是状态标签分隔符——声明级 stepId 允许 ':'，
// 但 run_if 里无法引用它们，编译错收口）；操作数字符 = 除空白与 ! ( ) & | 外任意
// （stepId 的 '.'/'}' 禁令是声明级规则，照常在 stepId 词法检查里报，本模块不重复）。
// bare 操作数语义：`A` ≡ 到达终态且未被跳过（∈ done/failed/superseded）——等价 `!A:skipped`，
// 仅在求值前置条件（全部引用步已终态，scheduler 侧把门）前提下成立。
//
// 资源上限（LLM-authored 字段的资源安全；超限一律编译错，防递归下降求值器被超深表达式打成
// 栈溢出）：表达式 ≤256 字节（UTF-8）、AST 节点数 ≤64、括号深度 ≤8。'!' 链与括号嵌套的解析
// 递归都在节点数/深度上限内收敛，先超限先报错，不会先炸栈。
//
// 求值语义（scheduler 侧调用；这里只做纯布尔归约）：
//   ref 节点：带状态标签 → stateOf(stepId) === 标签；bare → 终态且非 skipped。
//   调用方契约：求值前必须保证全部引用步已终态（scheduler.runIfVerdict 的 wait 门）——
//   未终态步的 bare/标签读数是未定义态，本模块不替调用方兜（「非终态引用=延迟求值，不是 false」）。
/** run_if 表达式 UTF-8 字节上限。 */
export const RUN_IF_MAX_BYTES = 256
/** run_if AST 节点数上限（操作数/!/&&/|| 各计一节点；括号不计数）。 */
export const RUN_IF_MAX_NODES = 64
/** run_if 括号嵌套深度上限。 */
export const RUN_IF_MAX_DEPTH = 8
/** 状态标签全集（bare 之外可写的四种终态；declared/running/dispatching 不是终态，无标签可写）。 */
export const RUN_IF_STATES = Object.freeze(['done', 'failed', 'skipped', 'superseded'])

const isOperandChar = (ch) => !/\s/.test(ch) && ch !== '!' && ch !== '(' && ch !== ')' && ch !== '&' && ch !== '|'
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** 词法切分：token = {type: 'or'|'and'|'not'|'lparen'|'rparen'|'operand'|'bad', text?}。 */
function tokenize(expr) {
  const tokens = []
  let i = 0
  while (i < expr.length) {
    const ch = expr[i]
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (expr.startsWith('&&', i)) {
      tokens.push({ type: 'and', text: '&&' })
      i += 2
      continue
    }
    if (expr.startsWith('||', i)) {
      tokens.push({ type: 'or', text: '||' })
      i += 2
      continue
    }
    if (ch === '!' || ch === '(' || ch === ')') {
      tokens.push({ type: ch === '!' ? 'not' : ch === '(' ? 'lparen' : 'rparen', text: ch })
      i += 1
      continue
    }
    if (ch === '&' || ch === '|') {
      tokens.push({ type: 'bad', text: ch })
      i += 1
      continue
    }
    let j = i
    while (j < expr.length && isOperandChar(expr[j])) j += 1
    tokens.push({ type: 'operand', text: expr.slice(i, j) })
    i = j
  }
  return tokens
}

/** 操作数 → {stepId, state}（bare 为 state:null）或 {error}。':' 是标签分隔符：首个后必须恰为四终态之一。 */
function parseOperand(text) {
  const colon = text.indexOf(':')
  if (colon === -1) return { stepId: text, state: null }
  const stepId = text.slice(0, colon)
  const state = text.slice(colon + 1)
  if (stepId.length === 0) return { error: `操作数 "${text}"：状态标签前必须有 stepId（":done" 独占形不收）` }
  if (state.includes(':')) return { error: `操作数 "${text}"：stepId 含 ":"（":" 是状态标签分隔符——run_if 引用的 stepId 禁含 ":"）` }
  if (!RUN_IF_STATES.includes(state)) return { error: `操作数 "${text}"：未知状态标签 ":${state}"（允许 :${RUN_IF_STATES.join(' / :')}）` }
  return { stepId, state }
}

/** 内部控制流用：资源/文法破坏即抛，parseRunIf 收敛为 {ok:false}。 */
class RunIfParseError extends Error {}

/**
 * 解析 run_if 表达式（纯函数不抛）。
 * @param {string} expr run_if 字符串（任意输入不抛）
 * @returns {{ok: true, ast: object, refs: {stepId: string, state: string|null}[]}} |
 *          {{ok: false, errors: string[]}}
 *   ast = {kind:'ref', stepId, state} | {kind:'not', arg} | {kind:'and'|'or', left, right}；
 *   refs 按首见序去重（stepId 粒度——求值前置条件只需要「引用了谁」）。
 */
export function parseRunIf(expr) {
  try {
    if (typeof expr !== 'string' || expr.trim().length === 0) {
      return { ok: false, errors: ['表达式为空（run_if 必须是非空条件表达式）'] }
    }
    const bytes = Buffer.byteLength(expr, 'utf8')
    if (bytes > RUN_IF_MAX_BYTES) {
      return { ok: false, errors: [`表达式 ${bytes} 字节超上限 ${RUN_IF_MAX_BYTES}（资源上限防深度递归——拆成多步或简化条件）`] }
    }
    const tokens = tokenize(expr)
    if (tokens.length === 0) return { ok: false, errors: ['表达式为空（run_if 必须是非空条件表达式）'] }

    let pos = 0
    let nodes = 0
    const refs = []
    const seenRefs = new Set()
    const peek = () => tokens[pos]
    const take = () => tokens[pos++]
    const addNode = () => {
      nodes += 1
      if (nodes > RUN_IF_MAX_NODES) throw new RunIfParseError(`AST 节点数 ${nodes} 超上限 ${RUN_IF_MAX_NODES}（资源上限防深度递归——拆成多步或简化条件）`)
    }
    const addRef = (stepId, state) => {
      if (!seenRefs.has(stepId)) {
        seenRefs.add(stepId)
        refs.push({ stepId, state })
      }
    }

    const parsePrimary = (depth) => {
      const tok = peek()
      if (tok === undefined) throw new RunIfParseError('缺操作数（表达式在此结束）')
      if (tok.type === 'lparen') {
        take()
        const nextDepth = depth + 1
        if (nextDepth > RUN_IF_MAX_DEPTH) throw new RunIfParseError(`括号嵌套深度 ${nextDepth} 超上限 ${RUN_IF_MAX_DEPTH}（资源上限防深度递归）`)
        const inner = parseOr(nextDepth)
        const closing = take()
        if (closing === undefined || closing.type !== 'rparen') throw new RunIfParseError('缺右括号（"(" 未闭合）')
        return inner
      }
      if (tok.type === 'operand') {
        take()
        const operand = parseOperand(tok.text)
        if (operand.error) throw new RunIfParseError(operand.error)
        addNode()
        addRef(operand.stepId, operand.state)
        return { kind: 'ref', stepId: operand.stepId, state: operand.state }
      }
      throw new RunIfParseError(
        tok.type === 'bad' ? `不认识 "${tok.text}"（逻辑与/或是双字符 "&&" / "||"）` : tok.type === 'rparen' ? '缺操作数（多余的 ")"）' : `缺操作数（遇到 "${tok.text}"）`,
      )
    }
    const parseUnary = (depth) => {
      const tok = peek()
      if (tok !== undefined && tok.type === 'not') {
        take()
        addNode()
        return { kind: 'not', arg: parseUnary(depth) }
      }
      return parsePrimary(depth)
    }
    const parseAnd = (depth) => {
      let left = parseUnary(depth)
      while (peek()?.type === 'and') {
        take()
        addNode()
        left = { kind: 'and', left, right: parseUnary(depth) }
      }
      return left
    }
    const parseOr = (depth) => {
      let left = parseAnd(depth)
      while (peek()?.type === 'or') {
        take()
        addNode()
        left = { kind: 'or', left, right: parseAnd(depth) }
      }
      return left
    }

    const ast = parseOr(0)
    const leftover = peek()
    if (leftover !== undefined) {
      throw new RunIfParseError(
        leftover.type === 'rparen'
          ? '多余的 ")"（右括号没有配对的 "("）'
          : leftover.type === 'operand'
            ? `操作数 "${leftover.text}" 相邻（缺 "&&" / "||" 连接）`
            : leftover.type === 'bad'
              ? `不认识 "${leftover.text}"（逻辑与/或是双字符 "&&" / "||"）`
              : `多余的 "${leftover.text ?? leftover.type}"`,
      )
    }
    return { ok: true, ast, refs }
  } catch (error) {
    if (error instanceof RunIfParseError) return { ok: false, errors: [error.message] }
    throw error // 非受控异常如实上抛（程序错误语义）
  }
}

/**
 * 求值（纯布尔归约）。调用方契约：全部引用步已终态（scheduler 侧 wait 门把住）——
 * bare = 终态且非 skipped；带标签 = 步态恰为该标签。
 * @param {object} ast parseRunIf 产物
 * @param {(stepId: string) => string|null|undefined} stateOf 步态读数（scheduler 的镜像态）
 * @returns {boolean}
 */
export function evaluateRunIf(ast, stateOf) {
  if (!isPlainObject(ast)) return false
  switch (ast.kind) {
    case 'or':
      return evaluateRunIf(ast.left, stateOf) || evaluateRunIf(ast.right, stateOf)
    case 'and':
      return evaluateRunIf(ast.left, stateOf) && evaluateRunIf(ast.right, stateOf)
    case 'not':
      return !evaluateRunIf(ast.arg, stateOf)
    case 'ref': {
      const st = stateOf(ast.stepId)
      if (ast.state === null) return st === 'done' || st === 'failed' || st === 'superseded' // bare ≡ !:skipped（终态前提）
      return st === ast.state
    }
    default:
      return false
  }
}
