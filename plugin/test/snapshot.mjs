// 台账快照：投影正确性 + 原子性 + opt-in。
// 跑法：node test/snapshot.mjs
import assert from 'node:assert/strict'
import { mkdtemp, open, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Ledger } from '../src/ledger.js'
import { SnapshotWriter, buildSnapshot, projectAgentTable, projectEngineRuns } from '../src/snapshot.js'

let passed = 0
const ok = (label) => {
  passed += 1
  console.log(`  ✓ ${label}`)
}
const silent = { debug: () => {} }

const dir = await mkdtemp(join(tmpdir(), 'reeve-snap-'))

// ---- 1. buildSnapshot 的形状与计数 ----
{
  const records = [
    { taskID: 't1', parentSessionID: 'p', childSessionID: 'c1', agent: 'scout', state: 'running', startedAt: 10 },
    { taskID: 't2', parentSessionID: 'p', state: 'completed', startedAt: 20, endedAt: 30, terminalSource: 'tool-result' },
    { taskID: 't3', parentSessionID: 'p', state: 'error', startedAt: 5, timedOut: true },
    { taskID: 't4', parentSessionID: 'p', state: 'stopped', startedAt: 1, statusUncertain: true },
    { taskID: 't5', parentSessionID: 'p', state: 'reconciled', startedAt: 2 },
  ]
  const snap = buildSnapshot(records, { now: 999, version: '0.0.1' })
  assert.equal(snap.generatedAt, 999)
  assert.equal(snap.plugin, 'reeve')
  assert.equal(snap.version, '0.0.1')
  assert.deepEqual(snap.counts, { total: 5, running: 1, completed: 1, error: 1, stopped: 1, reconciled: 1 })
  // 按 startedAt 倒序 —— 面板默认看最近的
  assert.deepEqual(
    snap.tasks.map((t) => t.taskID),
    ['t2', 't1', 't3', 't5', 't4'],
  )
  assert.equal(snap.tasks.find((t) => t.taskID === 't3').timedOut, true)
  assert.equal(snap.tasks.find((t) => t.taskID === 't4').statusUncertain, true)
  ok('buildSnapshot：计数、排序、字段投影')
}

// ---- 2. 写盘是原子的：目标文件永远是完整 JSON，不留 .tmp ----
{
  const path = join(dir, 'ledger.json')
  const w = new SnapshotWriter({ path, logger: silent, debounceMs: 1 })
  w.schedule(() => buildSnapshot([{ taskID: 'a', state: 'running' }], { now: 1 }))
  assert.equal(await w.flush(), true)

  const parsed = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(parsed.tasks.length, 1)
  assert.equal(parsed.tasks[0].taskID, 'a')

  const files = await readdir(dir)
  assert.deepEqual(files.filter((f) => f.endsWith('.tmp')), [])
  ok('写盘原子：内容完整、无残留 .tmp')
}

// ---- 3. flush 幂等：没有变化就不写（免得面板轮询把盘写爆）----
{
  const path = join(dir, 'idempotent.json')
  const w = new SnapshotWriter({ path, logger: silent })
  w.schedule(() => buildSnapshot([]))
  assert.equal(await w.flush(), true)
  assert.equal(await w.flush(), false)
  ok('flush 幂等：无变化不重复写')
}

// ---- 4. 父目录不存在会自动建（部署时不会因为目录缺失而静默不写）----
{
  const path = join(dir, 'deep', 'nested', 'ledger.json')
  const w = new SnapshotWriter({ path, logger: silent })
  w.schedule(() => buildSnapshot([{ taskID: 'deep', state: 'running' }]))
  assert.equal(await w.flush(), true)
  assert.equal(JSON.parse(await readFile(path, 'utf8')).tasks[0].taskID, 'deep')
  ok('自动建父目录')
}

// ---- 5. 写失败不抛（记账的正确性不依赖视图）----
{
  // 用一个"父路径是文件"的路径，制造 EEXIST/ENOTDIR
  const blocker = join(dir, 'blocker')
  await writeFile(blocker, 'x', 'utf8')
  const w = new SnapshotWriter({ path: join(blocker, 'sub', 'ledger.json'), logger: silent })
  w.schedule(() => buildSnapshot([]))
  assert.equal(await w.flush(), false) // 不抛，只是 false
  ok('写失败只返回 false，不抛异常')
}

// ---- 5b. Windows 句柄占用：rename EPERM → 重试一次（2026-11-26 批次 D 门禁实证的失败缝）----
{
  const path = join(dir, 'contended.json')
  await writeFile(path, 'old', 'utf8')
  // (a) 句柄在重试窗（150ms）内关掉：第一次 rename EPERM → 重试成功 → true 且内容到位
  {
    const hold = await open(path, 'r') // Windows 实测：目标被只读句柄持着 → rename EPERM
    const w = new SnapshotWriter({ path, logger: silent, debounceMs: 1 })
    w.schedule(() => buildSnapshot([{ taskID: 'retry-win', state: 'running' }], { now: 1 }))
    const closer = setTimeout(() => void hold.close(), 25) // 25ms 关 << 150ms 重试窗（余量 6×）
    assert.equal(await w.flush(), true, 'EPERM 重试成功（句柄已在窗口内释放）')
    clearTimeout(closer)
    assert.equal(JSON.parse(await readFile(path, 'utf8')).tasks[0].taskID, 'retry-win')
  }
  // (b) 句柄越过重试窗还持着：重试也败 → false、不抛、旧文件分毫未动（失败只记日志的老规矩）
  {
    const pathB = join(dir, 'contended-b.json')
    await writeFile(pathB, 'old', 'utf8')
    const hold = await open(pathB, 'r')
    const w = new SnapshotWriter({ path: pathB, logger: silent, debounceMs: 1 })
    w.schedule(() => buildSnapshot([{ taskID: 'retry-lose', state: 'running' }], { now: 2 }))
    const closer = setTimeout(() => void hold.close(), 600) // 越过 150ms 窗口
    assert.equal(await w.flush(), false, '重试越窗仍败 → 如实 false，不抛')
    clearTimeout(closer)
    assert.equal(await readFile(pathB, 'utf8'), 'old', '失败路径不动旧文件')
  }
  ok('Windows rename EPERM：窗口内释放则重试成功；越窗仍败如实 false（旧内容不动）')
}

// ---- 6. 台账变更会触发 onChange（快照是"变更驱动"，不是轮询）----
{
  const triggers = []
  const ledger = new Ledger({ storage: null, logger: silent })
  ledger.onChange = () => triggers.push(ledger.all().length)

  ledger.create({ taskID: 'x1', parentSessionID: 'p', agent: 'scout' })
  assert.equal(triggers.length, 1)
  ledger.attachChild('x1', 'ses_child')
  assert.equal(triggers.length, 2)
  ledger.commitTerminal('x1', 'completed', { source: 'tool-result' })
  assert.equal(triggers.length, 3)
  // 单调性：第二次落终态被拒。**被拒 = 什么都没变** → 不发通知（视图没有可刷新的东西）。
  ledger.commitTerminal('x1', 'error', { source: 'event' })
  assert.equal(triggers.length, 3)
  assert.equal(ledger.get('x1').state, 'completed')
  ok('台账变更 → onChange；被拒的迟到终态不发通知（没变就不写盘）')
}

// ---- 7. 快照只投影显示字段：不把内部字段漏出去 ----
{
  const snap = buildSnapshot([
    { taskID: 'a', state: 'running', generation: 3, attempts: 2, interruptSent: true, lastActivityAt: 1 },
  ])
  const keys = Object.keys(snap.tasks[0]).sort()
  assert.ok(!keys.includes('generation'), 'generation 不该进快照')
  assert.ok(!keys.includes('attempts'), 'attempts 不该进快照')
  assert.ok(!keys.includes('interruptSent'), 'interruptSent 不该进快照')
  assert.ok(keys.includes('statusUncertain'), 'statusUncertain 要在（面板要显示"不确定"）')
  ok('快照字段是白名单投影')
}

// ---- 8. agent 表投影：前台可见 / 隐藏 / subagent 三分类 ----
{
  const table = projectAgentTable([
    { id: 'foreman', mode: 'primary', hidden: false },
    { id: 'scout', mode: 'subagent', hidden: true },
    { id: 'build', mode: 'primary', hidden: true },
    { id: 'explore', mode: 'subagent', hidden: false },
  ])
  assert.deepEqual(table.visible.map((a) => a.id), ['foreman'], '前台可见只有 foreman')
  assert.deepEqual(table.hidden.map((a) => a.id).sort(), ['build', 'scout'], '隐藏的两人')
  assert.deepEqual(table.subagent.map((a) => a.id), ['explore'], '未被藏起来的 subagent')
  assert.equal(projectAgentTable(null), null, '读不到就 null，不假装知道')

  const snap = buildSnapshot([], { agents: table })
  assert.ok(snap.agentTable && snap.agentTable.visible[0].id === 'foreman', 'agent 表进快照')
  ok('agent 表投影进快照（前台可见 / 隐藏 / subagent）')
}

// ---- 9. GATE / 模型候选 / 统计三节进快照（面板编辑与展示全靠它们） ----
{
  const gateState = {
    port: 18080,
    version: '0.1.0',
    from: '/home/x/.config/opencode/reeve/fallback.jsonc',
    chains: ['reasoning', 'free-first', 'fallback'],
    chain_targets: { reasoning: ['a/m', 'b/n'], 'free-first': ['9router/oc/free'] },
    providers: ['9router', 'zhipuai-coding-plan'],
    policy: { max_fallback_attempts: 3, cooldown_seconds: 60, restore_primary_after_cooldown: false },
    ledger: '/home/x/.reeve/gate.jsonl',
    problems: ['reasoning: 认不出的 target "x"'],
    sessions: { sessions: 2, cooling: 1 },
  }
  const snap = buildSnapshot([], {
    gate: gateState,
    models: { source: 'gate', discovered: 20, candidates: [{ ref: 'a/m', provider: 'a', model: 'm', context: null, sources: ['chain'] }] },
    stats: { generatedAt: 5, source: 'gate.ledger', windowMs: 1000, gate: { requests: 1 }, orchestrate: { totals: { n: 0 }, queue: { active: 1, waiting: 2 } } },
  })
  assert.equal(snap.gate.port, 18080)
  assert.equal(snap.gate.from, '/home/x/.config/opencode/reeve/fallback.jsonc')
  assert.deepEqual(snap.gate.chain_targets.reasoning, ['a/m', 'b/n'], '链的候选原样进快照（面板选择器的候选来源）')
  assert.equal(snap.gate.policy.max_fallback_attempts, 3)
  assert.equal(snap.gate.sessions.cooling, 1)
  assert.equal(snap.gate.problems.length, 1)
  assert.equal(snap.models.candidates[0].ref, 'a/m')
  assert.equal(snap.stats.orchestrate.queue.waiting, 2)

  // 没有 GATE/没有统计时是 null，不假装有
  const bare = buildSnapshot([])
  assert.equal(bare.gate, null)
  assert.equal(bare.models, null)
  assert.equal(bare.stats, null)
  assert.equal(bare.engine, null)
  ok('快照三节：gate（运行态+链候选）/ models / stats，缺席即 null（engine 同款）')
}

// ---- 9b. engine 节：引擎运行投影（M2.5② 面板步卡的数据源） ----
{
  const runs = [
    {
      runId: 'run-ci-demo',
      kind: 'declaration',
      status: 'running',
      updatedAt: 50,
      steps: [
        { stepId: 'fetch', state: 'done', attempts: 1 },
        { stepId: 'analyze', state: 'running', attempts: 1, deps: ['fetch', 42, ''], description: 'Analyze retry hotspots' },
        { stepId: 'report', state: 'failed', attempts: 3, description: 42 }, // 非字符串 → null
      ],
    },
    {
      runId: 'run-ci-script',
      kind: 'script',
      status: 'completed',
      startedAt: 10,
      updatedAt: 60,
      steps: [],
      phases: ['collect', 'analyze'],
      summary: '聚合夜审',
      commands: ['node a.mjs', 42, '', 'node b.mjs'],
      forks: ['失败分支 → 跳过 publish', 7, null],
    },
    // 垃圾条目：非对象 / 缺 runId / 坏字段——投影侧逐项容错，不让一个坏条目拖垮整节
    null,
    { kind: 'declaration' },
    {
      runId: 'run-loose',
      kind: 'weird-kind', // 不认识 → 归 declaration
      status: 42, // 非字符串 → null
      updatedAt: 'x', // 非数字 → null
      startedAt: 'no', // 非数字 → null（耗时没有数据就不画，不拿 updatedAt 冒充）
      steps: [{ stepId: 'ok', state: 'done', attempts: 9 }, 'junk', null, { state: 'done' }], // 缺 stepId 的丢
      phases: ['a', 42, '', 'b'], // 非字符串/空的丢
      summary: 7, // 非字符串 → null
      commands: ['run a', 42, '', 'run b'], // 非字符串/空的丢
      forks: ['note', null, ''], // 非字符串/空的丢
    },
  ]
  const engine = projectEngineRuns(runs)
  assert.equal(engine.runs.length, 3)
  const [decl, script, loose] = engine.runs
  assert.equal(decl.kind, 'declaration')
  assert.deepEqual(decl.steps.map((s) => [s.stepId, s.state, s.attempts]), [['fetch', 'done', 1], ['analyze', 'running', 1], ['report', 'failed', 3]])
  assert.deepEqual(decl.steps[1].deps, ['fetch']) // D 线 DAG 视图的依赖表
  // Q5b：声明步 description 透传；没有/非字符串 → null（面板回退 stepId）
  assert.equal(decl.steps[0].description, null)
  assert.equal(decl.steps[1].description, 'Analyze retry hotspots')
  assert.equal(decl.steps[2].description, null)
  assert.equal(script.kind, 'script')
  assert.deepEqual(script.phases, ['collect', 'analyze'])
  assert.equal(script.startedAt, 10)
  assert.equal(script.summary, '聚合夜审')
  assert.deepEqual(script.commands, ['node a.mjs', 'node b.mjs'])
  assert.deepEqual(script.forks, ['失败分支 → 跳过 publish'])
  assert.equal(loose.kind, 'declaration')
  assert.equal(loose.status, null)
  assert.equal(loose.updatedAt, null)
  assert.equal(loose.startedAt, null)
  assert.deepEqual(loose.steps, [{ stepId: 'ok', state: 'done', attempts: 9, deps: [], description: null }])
  assert.deepEqual(loose.phases, ['a', 'b'])
  assert.equal(loose.summary, null)
  assert.deepEqual(loose.commands, ['run a', 'run b'])
  assert.deepEqual(loose.forks, ['note'])
  // 无 deps 的旧 producer（升级中途的快照）→ deps 缺省为 []，面板退回步卡行
  assert.deepEqual(projectEngineRuns([{ runId: 'r', steps: [{ stepId: 's', state: 'done', attempts: 1 }] }]).runs[0].steps[0].deps, [])
  // 快照里的位置：buildSnapshot(..., {engine}) 原样带上；没有运行 → null（不假装有）
  assert.equal(buildSnapshot([], { engine }).engine.runs.length, 3)
  assert.equal(projectEngineRuns([]), null)
  assert.equal(projectEngineRuns('no'), null)
  ok('engine 节：声明/脚本两类运行投影 + 逐项容错 + 缺席即 null + D 线扩展字段（startedAt/deps/description/summary/commands/forks）')
}

console.log(`\n快照测试：${passed} 项全过`)