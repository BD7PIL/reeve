// W1.1 engine.runs 注册表测试（蓝图 .zcode/plans/next-round-plan-v5.md §2 W1.1 验收单）：
//   ① 注册表随迁移更新单测——scheduler.run 启动/步迁移/run 终局三点记账，八态迁移逐态进表
//     （done / failed+superseded 级联 / skipped via run-if / 续跑 begin 保 startedAt）；
//   ② 快照 engine 段形状断言——buildSnapshot(..., {engine}) 的 engine 段 = projectEngineRuns
//     输出（index.js:build 的接线契约）；注册表条目逐字段过投影不丢；
//   ③ 终态 journal 重灌用例——真跑 scheduler.run 造盘上终局 journal（含 skipped 步 → salvage
//     六码 0 completed；R2.3 清单 11 的口径钉死）→ 新 registry rehydrate → fold 断言 completed；
//     另覆盖 failed/blocked-escalation/interrupted fold 与 torn(4)/unknown(5) 不 fold、
//     mid-flight 不显示（重灌永不产生 running 条目）、live-run 让位；
//   ④ 模块级单例 sanity（跨加载路径共享属蓝图 W1.1④ 开窗前探针，不在单测可达范围）。
//
// 运行：node plugin/test/engine-runs-registry.test.mjs（assert 失败即抛、非零退出；成功自然退出）
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createJournal, makeJournalStorage, validateJournalRecord } from '../src/engine/journal.js'
import { createDriver } from '../src/engine/driver.js'
import { RUN_STATUS_CODES, runStatusCode } from '../src/engine/salvage-report.js'
import { createRunsRegistry, defaultJournalRoot, engineRuns, rehydrateTerminalJournals } from '../src/engine/runs-registry.js'
import { run } from '../src/engine/scheduler.js'
import { buildSnapshot, projectEngineRuns } from '../src/snapshot.js'

let passed = 0
const ok = (label) => {
  passed += 1
  console.log(`  ✓ ${label}`)
}

// ---- 夹具基座（engine-scheduler.test.mjs 同款：内存/真盘 storage、可控时钟、mock driver）----
const memStorage = () => {
  let text = null
  return { read: () => text, write: (t) => (text = t) }
}
const manualClock = (start = 10_000) => {
  let t = start
  const now = () => t
  now.advance = (ms) => {
    t += ms
    return t
  }
  return now
}
const P = (id) => `任务 ${id}`
const step = (id, deps = [], extra = {}) => ({ stepId: id, prompt: P(id), deps, ...extra })
const sc = (id, result, extra = {}) => ({ name: id, match: { prompt: P(id) }, result, ...extra })
const idleEv = () => ({ type: 'session.idle' })
const tick = () => new Promise((r) => setTimeout(r, 0))
const settle = (p, ms = 8000) => {
  let timer = null
  const watchdog = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('run() 未在时限内终局')), ms)
  })
  return Promise.race([p, watchdog]).finally(() => clearTimeout(timer))
}
/** 可喂事件的 AsyncIterable（engine-scheduler.test.mjs 同款；scheduler 无事件不轮询——完成靠喂）。 */
const makeEvents = () => {
  const queue = []
  const waiters = []
  return {
    feed: (ev) => {
      const wake = waiters.shift()
      if (wake) wake({ value: ev, done: false })
      else queue.push(ev)
    },
    events: {
      [Symbol.asyncIterator]: () => ({
        next: () => (queue.length > 0 ? Promise.resolve({ value: queue.shift(), done: false }) : new Promise((resolve) => waiters.push(resolve))),
      }),
    },
  }
}
/** 喂 idle 事件驱轮询（pollAll 只在事件到达时跑），再等终局。 */
const drive = async (p, bus, pump = 12) => {
  for (let i = 0; i < pump; i += 1) {
    bus.feed(idleEv())
    await tick()
  }
  return settle(p)
}
/** 一套 run 装具：注入新 registry（测试隔离；缺省单例是生产语义，单测不污染）。 */
const rig = ({ runId, steps, scenarios, storage = memStorage(), now = manualClock(), registry }) => {
  const journal = createJournal({ storage, runId, now })
  const driver = createDriver('mock', { scenarios, now })
  const bus = makeEvents()
  const p = run({ runId, steps }, { journal, driver, now, events: bus.events, engineRuns: registry })
  return { p, bus, journal, driver, storage }
}

// ---- 1. createRunsRegistry 基础记账面：begin 元数据从声明读 / recordStep 迁移 / finish 终局 ----
{
  const reg = createRunsRegistry()
  const notes = []
  reg.onChange = () => notes.push(reg.all().length)

  reg.begin({
    runId: 'run-a',
    kind: 'declaration',
    at: 100,
    steps: [
      { stepId: 'fetch', state: 'declared', attempts: 0, deps: [], description: '抓取列表' },
      { stepId: 'report', state: 'declared', attempts: 0, deps: ['fetch'], description: '汇总报告' },
      { stepId: 'junk' }, // 无 state → 缺省 declared；缺 deps/description → 空/null
    ],
  })
  const entry = reg.get('run-a')
  assert.equal(entry.kind, 'declaration')
  assert.equal(entry.status, 'running')
  assert.equal(entry.startedAt, 100)
  assert.equal(entry.updatedAt, 100)
  assert.deepEqual(
    entry.steps.map((s) => [s.stepId, s.state, s.attempts, s.deps, s.description]),
    [
      ['fetch', 'declared', 0, [], '抓取列表'],
      ['report', 'declared', 0, ['fetch'], '汇总报告'],
      ['junk', 'declared', 0, [], null],
    ],
  )
  // script 形状字段（phases/summary/commands/forks）——脚本前端的记账面齐备
  reg.begin({ runId: 'run-s', kind: 'script', at: 100, steps: [], phases: ['collect', 'analyze'], summary: '聚合夜审', commands: ['node a.mjs'], forks: ['失败 → 跳过发布'] })
  const script = reg.get('run-s')
  assert.equal(script.kind, 'script')
  assert.deepEqual(script.phases, ['collect', 'analyze'])
  assert.equal(script.summary, '聚合夜审')
  assert.deepEqual(script.commands, ['node a.mjs'])
  assert.deepEqual(script.forks, ['失败 → 跳过发布'])
  // 迁移：状态/attempts/updatedAt 跟着走（时间戳由调用方注入——journal 同款时钟纪律）
  assert.equal(reg.recordStep('run-a', { stepId: 'fetch', state: 'dispatching', attempts: 1, at: 110 }).ok, true)
  assert.equal(reg.recordStep('run-a', { stepId: 'fetch', state: 'running', attempts: 1, at: 111 }).ok, true)
  assert.equal(reg.recordStep('run-a', { stepId: 'fetch', state: 'done', attempts: 1, at: 120 }).ok, true)
  assert.equal(reg.get('run-a').updatedAt, 120)
  assert.equal(reg.get('run-a').steps[0].state, 'done')
  // 未知 runId（begin 前/finish 后）与垃圾形状 → {ok:false} 不抛（视图不制造引擎错误）
  assert.equal(reg.recordStep('no-such', { stepId: 'x', state: 'done' }).ok, false)
  assert.equal(reg.recordStep('run-a', { stepId: 'bad', state: 42 }).ok, false)
  // 未知 stepId → 就地追加（hole 交接新增步；deps/description 无声明可读 → 空/null）
  reg.recordStep('run-a', { stepId: 'hole-add', state: 'declared', attempts: 0, at: 121 })
  assert.deepEqual(reg.get('run-a').steps.find((s) => s.stepId === 'hole-add'), { stepId: 'hole-add', state: 'declared', attempts: 0, deps: [], description: null })
  // 终局：单调（二次 finish 不改判）；坏 status 在 running 条目上 TypeError（程序错误 fail-fast）
  reg.finish('run-a', { status: 'completed', at: 130 })
  assert.equal(reg.get('run-a').status, 'completed')
  assert.equal(reg.get('run-a').updatedAt, 130)
  assert.equal(reg.finish('run-a', { status: 'failed' }).ok, false)
  assert.equal(reg.finish('no-such', { status: 'failed' }).ok, false)
  assert.throws(() => reg.finish('run-s', { status: 'weird' }), TypeError)
  // 重复 begin（resume 续跑）= 原地换身：保留首注册 startedAt，status 回 running
  reg.begin({ runId: 'run-a', kind: 'declaration', at: 900, steps: [{ stepId: 'fetch', state: 'done', attempts: 2, deps: [], description: '抓取列表' }] })
  assert.equal(reg.get('run-a').status, 'running')
  assert.equal(reg.get('run-a').startedAt, 100, '续跑保留 run 的真实起点')
  assert.deepEqual(reg.get('run-a').steps.map((s) => [s.stepId, s.state, s.attempts]), [['fetch', 'done', 2]], 'steps 按本次给的重建')
  assert.equal(notes.length >= 8, true, `onChange 随每次成功记账触发恰一次（实际 ${notes.length} 次；失败调用不触发）`)
  // all() 深拷贝：改返回值不污染注册表
  const snapshotCopy = reg.all()
  snapshotCopy[0].status = 'failed'
  snapshotCopy[0].steps[0].state = 'failed'
  assert.equal(reg.get('run-a').status, 'running')
  assert.equal(reg.get('run-a').steps[0].state, 'done')
  ok('基础记账：begin 声明元数据 / recordStep 迁移 / finish 单调终局 / onChange / all 拷贝')
}

// ---- 2. 注册表随迁移更新（真跑 scheduler.run——W1.1 验收①）----
{
  const reg = createRunsRegistry()
  const scenarios = [
    sc('a1', [{ status: 'failed', errorPart: 'boom' }]),
    sc('b2', [{ status: 'done', text: 'b2 ok' }]),
    sc('a2', [{ status: 'running' }, { status: 'done', text: 'a2 ok' }]),
    sc('b1', [{ status: 'done', text: 'never dispatched' }]), // a1 失败级联：b1 未派先废
  ]
  const { p, bus } = rig({
    runId: 'run-cascade',
    registry: reg,
    scenarios,
    steps: [
      step('a1'),
      step('b1', ['a1']), // 缺省 all-succeeded：a1 failed → b1 superseded
      step('a2'),
      step('b2', ['a2']),
    ],
  })
  const result = await drive(p, bus, 16)
  assert.equal(result.status, 'failed')
  const entry = reg.get('run-cascade')
  assert.equal(entry.status, 'failed', 'run 级终局进注册表（scheduler.finish 同口径）')
  const stateOf = (id) => entry.steps.find((s) => s.stepId === id)
  assert.deepEqual([stateOf('a1').state, stateOf('a1').attempts], ['failed', 1])
  assert.equal(stateOf('b1').state, 'superseded', '失败级联（未派先废）进注册表')
  assert.deepEqual([stateOf('a2').state, stateOf('a2').attempts], ['done', 1])
  assert.equal(stateOf('b2').state, 'done')
  assert.equal(stateOf('b2').attempts, 1)
  assert.deepEqual(stateOf('b2').deps, ['a2'], 'deps 从声明读')
  assert.ok(entry.startedAt >= 10_000 && entry.updatedAt >= entry.startedAt)
  ok('随迁移更新：failed/superseded 级联与终局进注册表（八态迁移逐态记账）')
}

// ---- 3. skipped 迁移进注册表 + run completed（skipped 是终态不算失败——R2.3）----
{
  const reg = createRunsRegistry()
  const scenarios = [sc('main', [{ status: 'done', text: 'main ok' }]), sc('cleanup', [{ status: 'done', text: 'never dispatched' }])]
  const { p, bus } = rig({
    runId: 'run-skip',
    registry: reg,
    scenarios,
    steps: [step('main'), step('cleanup', ['main'], { trigger_rule: 'all-done', run_if: 'main:failed' })], // 门关 → skipped
  })
  const result = await drive(p, bus, 8)
  assert.equal(result.status, 'completed')
  const entry = reg.get('run-skip')
  assert.equal(entry.status, 'completed', 'done+skipped 收口 completed——注册表不谎报 failed')
  assert.deepEqual(entry.steps.map((s) => [s.stepId, s.state]), [['main', 'done'], ['cleanup', 'skipped']], 'skipped 迁移（via run-if）进注册表')
  ok('随迁移更新：skipped（run_if 门关）进注册表；done+skipped run completed')
}

// ---- 4. 快照 engine 段形状断言（= projectEngineRuns 输出——index.js:build 的接线契约，验收②）----
{
  const reg = createRunsRegistry()
  reg.begin({ runId: 'run-live', kind: 'declaration', at: 100, steps: [{ stepId: 'a', state: 'done', attempts: 1, deps: [], description: '步骤 A' }, { stepId: 'b', state: 'running', attempts: 1, deps: ['a'], description: '步骤 B' }] })
  reg.begin({ runId: 'run-script', kind: 'script', at: 100, steps: [], phases: ['collect'], summary: '摘要', commands: ['node x.mjs'], forks: ['fork note'] })
  reg.finish('run-script', { status: 'completed', at: 200 })
  reg.fold({
    version: 2,
    runId: 'run-folded',
    updatedAt: 500,
    steps: { a: { state: 'running', attempts: 1, history: [{ from: null, to: 'declared', at: 400 }, { from: 'declared', to: 'dispatching', at: 401 }, { from: 'dispatching', to: 'running', at: 402 }] } },
    engineSessions: [],
    events: [],
  })

  const engine = projectEngineRuns(reg.all())
  const snap = buildSnapshot([], { engine, now: 999 })
  assert.equal(snap.engine, engine, 'buildSnapshot 的 engine 段 = projectEngineRuns 输出（同一引用原样带上）')
  assert.deepEqual(snap.engine, projectEngineRuns(reg.all()))
  // 注册表条目逐字段过投影不丢（条目形状 = 投影入参形状，runs-registry.js 头注的单一事实来源）
  const [live, script, folded] = snap.engine.runs
  assert.deepEqual(
    live.steps.map((s) => [s.stepId, s.state, s.attempts, s.deps, s.description]),
    [['a', 'done', 1, [], '步骤 A'], ['b', 'running', 1, ['a'], '步骤 B']],
  )
  assert.equal(live.status, 'running')
  assert.equal(script.kind, 'script')
  assert.equal(script.status, 'completed')
  assert.deepEqual(script.phases, ['collect'])
  assert.equal(script.summary, '摘要')
  assert.deepEqual(script.commands, ['node x.mjs'])
  assert.deepEqual(script.forks, ['fork note'])
  assert.equal(folded.status, 'interrupted')
  assert.equal(folded.startedAt, null, '重灌条目无起点——投影也不冒充')
  assert.equal(folded.updatedAt, 500)
  ok('快照 engine 段形状 = projectEngineRuns 输出；注册表条目逐字段过投影不丢')
}

// ---- 5. 终局 journal 重灌（验收③）：真跑造盘上 journal（含 skipped 步）→ 新 registry fold completed ----
{
  const dir = await mkdtemp(join(tmpdir(), 'reeve-registry-'))
  try {
    // (a) skipped 干净 run：run_if 门关 → done+skipped → 六码 0 completed（R2.3 清单 11 口径）
    const rootA = join(dir, 'journals-a')
    await mkdir(rootA, { recursive: true })
    const nowA = manualClock()
    const storageA = makeJournalStorage(rootA, 'run-skipped-clean')
    const journalA = createJournal({ storage: storageA, runId: 'run-skipped-clean', now: nowA })
    const driverA = createDriver('mock', { scenarios: [sc('main', [{ status: 'done', text: 'ok' }]), sc('cleanup', [{ status: 'done', text: 'x' }])], now: nowA })
    const busA = makeEvents()
    const resA = await drive(
      run(
        { runId: 'run-skipped-clean', steps: [step('main'), step('cleanup', ['main'], { trigger_rule: 'all-done', run_if: 'main:failed' })] },
        { journal: journalA, driver: driverA, now: nowA, events: busA.events, engineRuns: createRunsRegistry() },
      ),
      busA,
      8,
    )
    assert.equal(resA.status, 'completed')
    // 盘上 journal 的六码先自证（重灌口径依赖 salvage 六码正确性——R2.3 修复过的判定）
    assert.equal(runStatusCode(validateJournalRecord(JSON.parse(storageA.read()))), RUN_STATUS_CODES.completed, '盘上 skipped 干净 run 六码=0（R2.3）')
    // 新 registry 重灌 → fold 断言 completed（验收原文：造终局 journal 含 skipped run → 新 registry → fold）
    const fresh = createRunsRegistry()
    const scan = rehydrateTerminalJournals({ root: rootA, registry: fresh })
    assert.equal(scan.scanned, 1)
    assert.equal(scan.folded, 1)
    const folded = fresh.get('run-skipped-clean')
    assert.equal(folded.status, 'completed', 'skipped 干净 run fold 为 completed（不漂 interrupted）')
    assert.equal(folded.kind, 'declaration')
    assert.equal(folded.startedAt, null, 'journal 不存 run 起点——startedAt null（面板不画，不冒充）')
    assert.ok(Number.isFinite(folded.updatedAt))
    assert.deepEqual(folded.steps.map((s) => [s.stepId, s.state]), [['main', 'done'], ['cleanup', 'skipped']])
    assert.deepEqual(folded.steps.map((s) => [s.deps, s.description]), [[[], null], [[], null]], 'journal 不存声明元数据——如实空（known-limitation）')

    // (b) failed run：a 失败 → b superseded → 六码 1 → fold failed
    const rootB = join(dir, 'journals-b')
    await mkdir(rootB, { recursive: true })
    const nowB = manualClock()
    const storageB = makeJournalStorage(rootB, 'run-failed-clean')
    const journalB = createJournal({ storage: storageB, runId: 'run-failed-clean', now: nowB })
    const driverB = createDriver('mock', { scenarios: [sc('a', [{ status: 'failed', errorPart: 'boom' }]), sc('b', [{ status: 'done', text: 'x' }])], now: nowB })
    const busB = makeEvents()
    await drive(
      run({ runId: 'run-failed-clean', steps: [step('a'), step('b', ['a'])] }, { journal: journalB, driver: driverB, now: nowB, events: busB.events, engineRuns: null }),
      busB,
      8,
    )
    const scanB = rehydrateTerminalJournals({ root: rootB, registry: fresh })
    assert.equal(scanB.folded, 1)
    assert.equal(fresh.get('run-failed-clean').status, 'failed')

    // (c) 撕裂/垃圾/unknown 不 fold；单文件坏不拖全目录
    const rootC = join(dir, 'journals-c')
    await mkdir(rootC, { recursive: true })
    const okRecord = {
      version: 2,
      runId: 'run-interrupted',
      updatedAt: 100,
      steps: { a: { state: 'running', attempts: 1, history: [{ from: null, to: 'declared', at: 90 }, { from: 'declared', to: 'dispatching', at: 91 }, { from: 'dispatching', to: 'running', at: 92 }] } },
      engineSessions: [],
      events: [],
    }
    await writeFile(join(rootC, 'run-interrupted.journal.json'), JSON.stringify(okRecord), 'utf8')
    await writeFile(join(rootC, 'torn.journal.json'), '{"version":2,"runId":"torn","updatedAt":1,"steps":{', 'utf8') // 撕裂半截
    await writeFile(join(rootC, 'shape.journal.json'), JSON.stringify({ runId: 'shape-bad', updatedAt: 1, steps: { a: { state: 'nope', attempts: -1, history: [] }, }, engineSessions: [], events: [] }, null, 2), 'utf8')
    await writeFile(join(rootC, 'script-unknown.journal.json'), JSON.stringify({ version: 2, runId: 'script-run', updatedAt: 1, steps: {}, engineSessions: ['s1'], events: [{ type: 'ask', at: 2, payload: { value: 'v' } }] }), 'utf8') // 脚本路径：无步记账 → 六码 5
    await writeFile(join(rootC, 'unrelated.txt'), 'not a journal', 'utf8') // 非 journal 后缀：不扫
    const scanC = rehydrateTerminalJournals({ root: rootC, registry: createRunsRegistry() })
    assert.equal(scanC.scanned, 4, '只扫 *.journal.json')
    assert.equal(scanC.folded, 1)
    assert.equal(scanC.skipped, 3)
    const regC = createRunsRegistry()
    rehydrateTerminalJournals({ root: rootC, registry: regC })
    const interrupted = regC.get('run-interrupted')
    assert.equal(interrupted.status, 'interrupted')
    assert.notEqual(interrupted.status, 'running', 'mid-flight 不显示：重灌永不产生 running 条目（死进程的在飞步如实落 interrupted）')
    assert.deepEqual(interrupted.steps.map((s) => s.state), ['running'], '步卡保留盘上步态原样；深挖走 salvage 报告通道')
    assert.equal(regC.get('script-run'), undefined, '六码 5 unknown（脚本路径无步记账）不 fold')
    assert.equal(regC.get('torn'), undefined, '六码 4 torn 不 fold')

    // (d) blocked-escalation fold → blocked（escalated 无 answered 配对的事件级判据）
    const blockedRecord = {
      version: 2,
      runId: 'run-hung',
      updatedAt: 200,
      steps: { q: { state: 'blocked', attempts: 1, history: [{ from: null, to: 'declared', at: 150 }, { from: 'declared', to: 'dispatching', at: 151 }, { from: 'dispatching', to: 'running', at: 152 }, { from: 'running', to: 'blocked', at: 153 }] } },
      engineSessions: ['s1'],
      events: [{ type: 'escalated', at: 160, payload: { stepId: 'q', question: '继续?' } }],
    }
    assert.equal(runStatusCode(blockedRecord), RUN_STATUS_CODES['blocked-escalation'])
    const regD = createRunsRegistry()
    const foldedD = regD.fold(blockedRecord)
    assert.deepEqual(foldedD, { ok: true, runId: 'run-hung', status: 'blocked', code: RUN_STATUS_CODES['blocked-escalation'] })
    assert.equal(regD.get('run-hung').status, 'blocked')

    // (e) live-run 让位：本进程活账（running）优先于重灌——同 runId 的终局 journal fold 被拒
    const regE = createRunsRegistry()
    regE.begin({ runId: 'run-skipped-clean', at: 1, steps: [{ stepId: 'main', state: 'running', attempts: 1, deps: [], description: null }] })
    const refold = regE.fold({ ...okRecord, runId: 'run-skipped-clean' })
    assert.equal(refold.ok, false)
    assert.equal(refold.reason, 'live-run')
    assert.equal(regE.get('run-skipped-clean').status, 'running', '活账不被重灌改写')

    // (f) root 不存在：零 fold 静默返回（从未跑过引擎的正常现场，不报错）
    const scanF = rehydrateTerminalJournals({ root: join(dir, 'nope'), registry: createRunsRegistry() })
    assert.deepEqual(scanF, { root: join(dir, 'nope'), scanned: 0, folded: 0, skipped: 0, errors: [] })
    ok('重灌用例：skipped run→completed fold + failed/interrupted/blocked + torn/unknown 不 fold + live-run 让位 + 缺目录静默')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// ---- 6. 续跑 begin 保 startedAt（重启语义：真起点不因重跑漂移）----
{
  const reg = createRunsRegistry()
  const now = manualClock()
  const scenarios = [sc('solo', [{ status: 'done', text: 'ok' }])]
  const first = rig({ runId: 'run-resume', registry: reg, now, scenarios, steps: [step('solo')] })
  await drive(first.p, first.bus, 6)
  assert.equal(reg.get('run-resume').status, 'completed')
  const firstStart = reg.get('run-resume').startedAt
  now.advance(60_000) // 时钟越过一段——同 journal 二次 run（resume 口径：全 done 零 create）
  const second = rig({ runId: 'run-resume', registry: reg, now, scenarios, steps: [step('solo')] })
  await drive(second.p, second.bus, 2)
  assert.equal(reg.get('run-resume').status, 'completed')
  assert.equal(reg.get('run-resume').startedAt, firstStart, '重复 begin 保留首注册起点')
  ok('续跑：重复 begin 保 startedAt；终局改判随新 episode（completed→running→completed）')
}

// ---- 7. 模块级单例 sanity + 缺省 root 形状（跨加载路径共享 = 蓝图 W1.1④ 开窗前探针，单测不可达）----
{
  assert.equal(typeof engineRuns.begin, 'function')
  assert.equal(typeof engineRuns.all, 'function')
  assert.equal(typeof engineRuns.fold, 'function')
  const root = defaultJournalRoot()
  assert.equal(typeof root, 'string')
  assert.ok(root.endsWith('journals'), `缺省 journal root 在 REEVE 目录下（${root}）`)
  // 缺省目标 = 单例：对真机缺省目录重灌必须容错（目录不存在/空目录都零 fold，不抛）
  const scan = rehydrateTerminalJournals({})
  assert.equal(typeof scan.scanned, 'number')
  assert.equal(typeof scan.folded, 'number')
  ok('模块单例与缺省 root：接口齐备、缺省重灌容错')
}

console.log(`\nruns-registry 测试：${passed} 项全过`)
