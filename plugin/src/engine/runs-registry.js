// W1.1 engine.runs 注册表（蓝图 .zcode/plans/next-round-plan-v5.md §2 W1.1）：
// 引擎运行的**常驻进程内台账**——scheduler.run 在启动/步迁移/run 终局三点记账，
// index.js 把它投影进快照的 engine 段（projectEngineRuns），面板步卡由此读数。
//
// 为什么是模块级单例：生产接线点在插件进程内只有一个（快照一份），scheduler.run 的每次
// 调用都要记账进同一份表——模块实例即单例（ESM 同一 import URL 只实例化一次）。
// 测试隔离用 createRunsRegistry() 造新实例（重灌用例的「新 registry」即此）。
//
// ⚠️ known-limitation（蓝图 W1.1④「模块实例共享未核实——开窗前一次性探针」）：模块级单例的
// 生命周期 = **一个模块实例**。宿主源码 ESM 装载下，若 harness（或第二个插件加载路径）与
// 插件解析出不同的模块实例，两边各自持有自己的注册表、互不可见（单例只在实例内单）。
// 挂载窗开窗前须用一次性探针核实「宿主装载的插件模块与测试/harness 引用的是同一实例」；
// 若不是同实例，本文件的进程内记账面不变，但「跨加载路径共享」不成立——届时按探针结论
// 把生产接线收敛到单一加载路径，而不是把注册表改成外部存储（快照文件才是跨进程面）。
//
// 记账面（scheduler.run 三点，scheduler.js 经 opts.engineRuns 注入、缺省本单例）：
//   启动   begin({ runId, kind, steps, ... })——步骤元数据**从声明读**（deps/description），
//          续跑现场带入 journal 已终态步（done/skipped）与 attempts；status='running'。
//   步迁移 recordStep(runId, { stepId, state, attempts })——journal.appendStepState 成功才记
//          （先落盘再记账，journal 是唯一真相；镜像不抢跑）。八态全集都会经过这里：
//          declared/dispatching/running/done/failed/blocked/superseded/skipped。
//   终局   finish(runId, { status })——status ∈ completed|failed|blocked（scheduler.finish 口径）。
// 注册表只是**视图**：任何记账调用绝不回滚引擎事实；scheduler 侧对每个记账点 swallow
// （视图炸了不拖 run——snapshot.js「记账的正确性绝不依赖这个文件」同哲学）。
//
// 重启 = 终态 journal 重灌（W1.1③）：index.js 启动时扫 journal root 的 `*.journal.json`，
// 逐份 validateJournalRecord + salvage 六码（salvage-report.js runStatusCode），**0/1/2/3 fold
// 进注册表**（completed/failed/blocked-escalation→blocked/interrupted）；4 journal-torn 与
// 5 unknown 不 fold（撕裂真相不可信、脚本路径无步记账无可显示）。
// 「mid-flight 不显示」的口径（本文件钉死，验收按此断言）：**重灌永不产生 status='running'
// 的条目**——上一进程死在半途的 run 在新进程里的如实读法是 3 interrupted（不是 running：
// 没有任何东西会推进它，画成活的 running 卡是谎报）；其步卡保留盘上步态原样（dispatching/
// running 照画，但 run 级徽标是 interrupted/中性），半途现场的深挖归 salvage 报告通道
// （writeSalvageReport 的 markdown 面）。
//
// 重灌口径依赖 salvage 六码正确性（R2.3 清单 11 已修）：skipped 干净 run 必须落 0 completed
// （全 skipped 误判 3 interrupted 会把「不需要」的 run 灌成 interrupted——本文件的单测钉死）。
//
// known-limitation（重灌的信息损失，诚实记档不掩饰）：
//   1. journal 不存声明内容——fold 出的条目 steps 无 deps/description（D 线 DAG 视图退回步卡
//      行）、kind 恒 'declaration'（脚本路径 record 无步记账 → 六码 5 → 本就不 fold）；
//   2. journal 不存 run 起点——startedAt 恒 null（面板「缺了不画」，绝不拿 updatedAt 冒充，
//      snapshot.js projectEngineRuns 同款纪律）；
//   3. 重灌只在插件 setup 时做一次；进程内后续只反映本进程的 run。旧进程的 run 若在盘上仍是
//      半途态，重灌后就是 interrupted 档——它不会「自己好起来」，续跑由 resume 接线另起 run
//      记账（matchAmend/resume 是新的 begin）。
//
// 形状对齐：条目形状 = snapshot.js projectEngineRuns 的入参形状（单一事实来源在彼处的 JSDoc）：
//   { runId, kind:'declaration'|'script', status, startedAt, updatedAt,
//     steps:[{stepId, state, attempts, deps, description}], phases, summary, commands, forks }
// status ∈ 'running'|'completed'|'failed'|'blocked'|'interrupted'（前四种同投影文档；
// 'interrupted' 是 W1.1 重灌的第五种——面板 RUN_STATUS_TONE 缺席即中性，不谎报不扩表）。
// ⚠️ 警告去向边界（蓝图 R2.5⑤）：console 警告不进注册表、不进快照（注册表只记账步态/终局，
// 不复述 run 之外的一切）。
import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { validateJournalRecord } from './journal.js'
import { RUN_STATUS_CODES, runStatusCode } from './salvage-report.js'

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** 六码 → 注册表 run 级状态（W1.1③ 口径；4/5 不 fold——条目缺位即不显示）。 */
const CODE_TO_STATUS = Object.freeze({
  [RUN_STATUS_CODES.completed]: 'completed',
  [RUN_STATUS_CODES.failed]: 'failed',
  [RUN_STATUS_CODES['blocked-escalation']]: 'blocked',
  [RUN_STATUS_CODES.interrupted]: 'interrupted',
})

/** 注册表 run 级状态全集（投影文档前四种 + 重灌的 interrupted）。 */
export const REGISTRY_RUN_STATUSES = Object.freeze(['running', 'completed', 'failed', 'blocked', 'interrupted'])

const cleanDescription = (v) => (typeof v === 'string' && v.length > 0 ? v : null)
const cleanStrings = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string' && s.length > 0) : [])
const cleanNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * 造一个注册表实例（测试隔离用；生产用模块单例 engineRuns）。
 * 实例零 I/O、零内建依赖（时钟由调用方以 `at` 注入——scheduler 传 journal 同款时间戳，
 * 缺省 Date.now 兜底）；onChange 槽位供 index.js 挂「记账变了就刷快照」（ledger.onChange 同款）。
 */
export function createRunsRegistry() {
  /** runId → 条目（插入序 = 注册序：重灌的旧 run 在前、本进程的 run 在后，时间线自然）。 */
  const runs = new Map()
  const now = () => Date.now()

  const api = {
    /** onChange：任一次成功记账（begin/recordStep/finish/fold）后回调恰一次；抛错只吞掉。 */
    onChange: null,

    /**
     * run 启动记账。steps 元数据从声明读（deps/description）；state/attempts 缺省 declared/0，
     * 续跑现场由 scheduler 传 journal 盘上真值（done/skipped + attempts）。重复 begin（同 runId
     * 二次 run——resume/amend 续跑）= **原地换身**：保留首注册的 startedAt（run 的真实起点），
     * status 回 'running'、steps 按本次给的重建（hole 交接新增步由此进表）。
     */
    begin({ runId, kind = 'declaration', steps = [], phases, summary, commands, forks, at } = {}) {
      if (typeof runId !== 'string' || runId.length === 0) throw new TypeError('runs-registry.begin: runId 必须是非空字符串')
      const kindNorm = kind === 'script' ? 'script' : 'declaration'
      const prev = runs.get(runId)
      const atMs = cleanNum(at) ?? now()
      const entry = {
        runId,
        kind: kindNorm,
        status: 'running',
        startedAt: prev && cleanNum(prev.startedAt) !== null ? prev.startedAt : atMs,
        updatedAt: atMs,
        steps: (Array.isArray(steps) ? steps : [])
          .filter((s) => isPlainObject(s) && typeof s.stepId === 'string' && s.stepId.length > 0)
          .map((s) => ({
            stepId: s.stepId,
            state: typeof s.state === 'string' && s.state.length > 0 ? s.state : 'declared',
            attempts: Number.isInteger(s.attempts) && s.attempts > 0 ? s.attempts : 0,
            deps: cleanStrings(s.deps),
            description: cleanDescription(s.description),
          })),
        phases: cleanStrings(phases),
        summary: cleanDescription(summary),
        commands: cleanStrings(commands),
        forks: cleanStrings(forks),
      }
      runs.set(runId, entry)
      notify()
      return { ok: true, runId }
    },

    /**
     * 步迁移记账（scheduler.move 单入口的下游——journal 落盘成功才调）。runId 未知（begin 前/
     * finish 后的迟到调用）或步形状垃圾 → {ok:false} 不抛（视图不制造引擎错误）；
     * 未知 stepId（hole 交接新增步）→ 就地追加（deps/description 无声明可读 → 空/null，
     * 头注 known-limitation 1）。
     */
    recordStep(runId, { stepId, state, attempts, at } = {}) {
      const entry = runs.get(runId)
      if (!entry || entry.status !== 'running') return { ok: false, reason: entry ? 'not-running' : 'unknown-run' }
      if (typeof stepId !== 'string' || stepId.length === 0) return { ok: false, reason: 'shape' }
      if (typeof state !== 'string' || state.length === 0) return { ok: false, reason: 'shape' }
      let step = entry.steps.find((s) => s.stepId === stepId)
      if (!step) {
        step = { stepId, state, attempts: 0, deps: [], description: null }
        entry.steps.push(step)
      } else {
        step.state = state
      }
      if (Number.isInteger(attempts) && attempts > step.attempts) step.attempts = attempts
      entry.updatedAt = cleanNum(at) ?? now()
      notify()
      return { ok: true, runId, stepId }
    },

    /**
     * run 终局记账（scheduler.finish 口径：completed|failed|blocked）。终局单调：终态条目的
     * 二次 finish 不改判（ledger.commitTerminal 同哲学）；未知 runId / 已终态 → {ok:false}。
     */
    finish(runId, { status, at } = {}) {
      const entry = runs.get(runId)
      if (!entry) return { ok: false, reason: 'unknown-run' }
      if (entry.status !== 'running') return { ok: false, reason: 'already-terminal', status: entry.status }
      if (!['completed', 'failed', 'blocked'].includes(status)) {
        throw new TypeError(`runs-registry.finish: status 必须是 completed|failed|blocked（得到 ${String(status)}）`)
      }
      entry.status = status
      entry.updatedAt = cleanNum(at) ?? now()
      notify()
      return { ok: true, runId, status }
    },

    /** 单条读数（浅拷贝语义不必——调用方只读；返回注册序中的原条目或 undefined）。 */
    get(runId) {
      return runs.get(runId)
    },

    /** 全量读数（插入序；条目与 steps 数组浅拷贝——投影侧拿到的快照不被后续记账原地改写）。 */
    all() {
      return [...runs.values()].map((entry) => ({ ...entry, steps: entry.steps.map((s) => ({ ...s })) }))
    },

    /** 重灌：一份**盘上 journal record**（validateJournalRecord 产物或同形状）fold 进注册表。 */
    fold(record) {
      if (!isPlainObject(record) || typeof record.runId !== 'string' || record.runId.length === 0) {
        return { ok: false, reason: 'shape' }
      }
      const code = runStatusCode(record) // 4/5 在此判出（torn 由调用方 validate 兜底；unknown=无步记账）
      const status = CODE_TO_STATUS[code]
      if (status === undefined) return { ok: false, reason: 'not-foldable', code }
      const existing = runs.get(record.runId)
      if (existing && existing.status === 'running') return { ok: false, reason: 'live-run', code } // 本进程活账优先
      const steps = isPlainObject(record.steps) ? record.steps : {}
      const entry = {
        runId: record.runId,
        kind: 'declaration', // 头注 known-limitation 1：脚本路径 record 无步记账（六码 5），到不了这里
        status,
        startedAt: null, // 头注 known-limitation 2：journal 不存 run 起点——null，面板不画耗时
        updatedAt: cleanNum(record.updatedAt),
        steps: Object.entries(steps)
          .filter(([, step]) => isPlainObject(step) && typeof step.state === 'string' && step.state.length > 0)
          .map(([stepId, step]) => ({
            stepId,
            state: step.state,
            attempts: Number.isInteger(step.attempts) && step.attempts > 0 ? step.attempts : 0,
            deps: [], // 头注 known-limitation 1：journal 不存 deps
            description: null, // 头注 known-limitation 1：journal 不存 description
          })),
        phases: [],
        summary: null,
        commands: [],
        forks: [],
      }
      runs.set(record.runId, entry)
      notify()
      return { ok: true, runId: record.runId, status, code }
    },
  }

  function notify() {
    if (typeof api.onChange !== 'function') return
    try {
      api.onChange()
    } catch {
      /* 监听方异常不回滚记账（journal 广播同款） */
    }
  }

  return api
}

/** 模块级单例：生产进程的引擎运行台账（scheduler.run 缺省记账目标 + index.js 快照数据源）。 */
export const engineRuns = createRunsRegistry()

/** journal root 缺省值（REEVE 自己的目录，与快照缺省 `~/.reeve/ledger.json` 一处；index.js 的
 * options.engineJournalRoot 可覆盖）。makeJournalStorage(root, runId) 的 root 与此一致时重灌即命中。 */
export function defaultJournalRoot() {
  return join(homedir(), '.reeve', 'journals')
}

const JOURNAL_SUFFIX = '.journal.json'

/**
 * 终态 journal 重灌（W1.1③ 的扫描半边）：扫 root 下 `*.journal.json`，逐份
 * read → JSON.parse → validateJournalRecord（撕裂/形状坏 → 跳过，如实计数）→ registry.fold
 * （六码 0/1/2/3 fold，4/5 跳过）。单文件读失败不中断扫描（errors 逐条带文件名，尽力多灌）；
 * root 不存在/不可读 = 从未跑过引擎的正常现场，零 fold 静默返回（不报错）。
 * @param {object} opts
 *   - root: journal root 目录（缺省 defaultJournalRoot()）
 *   - registry: 目标实例（缺省模块单例 engineRuns；测试注入新实例）
 * @returns {{root, scanned, folded, skipped, errors: string[]}} scanned=找到的 journal 文件数；
 *   folded=成功 fold 数；skipped=找到但未 fold（torn/形状坏/六码 4/5/live-run）；errors=单文件
 *   硬失败（读盘/遍历）的人话清单。
 */
export function rehydrateTerminalJournals({ root, registry = engineRuns } = {}) {
  const dir = typeof root === 'string' && root.length > 0 ? root : defaultJournalRoot()
  const target = registry ?? engineRuns
  const result = { root: dir, scanned: 0, folded: 0, skipped: 0, errors: [] }
  let names = []
  try {
    names = readdirSync(dir).filter((name) => typeof name === 'string' && name.endsWith(JOURNAL_SUFFIX))
  } catch {
    return result // 目录不存在/不可读：零 journal 可灌，正常现场
  }
  for (const name of names) {
    result.scanned += 1
    let record = null
    try {
      record = validateJournalRecord(JSON.parse(readFileSync(join(dir, name), 'utf8')))
    } catch (error) {
      result.errors.push(`${name}: 读盘/解析失败（${String(error?.message ?? error).slice(0, 120)}）`)
      result.skipped += 1
      continue
    }
    if (record === null) {
      // 撕裂/形状坏：六码 4 口径——真相不可信，不 fold（salvage-report runStatusCli 同序）。
      result.skipped += 1
      continue
    }
    const folded = target.fold(record)
    if (folded.ok) result.folded += 1
    else {
      result.skipped += 1
      if (folded.reason === 'live-run') result.errors.push(`${name}: 本进程已有同 runId 的活账（running）——重灌让位`)
    }
  }
  return result
}
