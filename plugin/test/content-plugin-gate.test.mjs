// content-plugin 裁剪回归（0.5.0）：两条线。
//
//   §a  §1.14 适配语义（index.js 装配约定）：opencode 2.6.x 的 JS 钩子失败通道 =
//       promise rejection（引擎 `Effect.tryPromise` 只捕 reject，返回值被
//       `.then(() => {})` 丢弃）。所以 plan-gate 的 before 按 ES 惯例**返回**错误对象后，
//       装配层必须把返回的 Error 转为 **throw**——本文件钉住这个通道：无判决 →
//       execute.before 回调必须 throw 且 error.planGate.decision === 'deny'；
//       种上 pass 判决 → 同一回调不得抛。
//
//   §b  打包门禁：裁剪后插件的静态形状 —— src/ 无 engine/、gate/ 目录；
//       agents/ 恰 4 份 md 且零模型绑定（无 ^model: / ^hidden: 行）；skills/review/
//       恰 64 份 rubric；provision.json 过 schema；plan-gate.js 不再引用已删模块词汇。
//
//   node plugin/test/content-plugin-gate.test.mjs

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import plugin from '../src/index.js'
import { canonicalPlanHash, freshStoreRecord, makeStoreIo, writeStore } from '../src/plan-gate.js'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = dirname(here) // .../plugin

let passed = 0
const ok = (label) => {
  passed += 1
  console.log(`  ✓ ${label}`)
}

// ═════════════════════════════════════════════════════════════════════════════
// §a  §1.14 适配语义：返回的 deny Error 必须被装配层转成 throw
// ═════════════════════════════════════════════════════════════════════════════
{
  const home = mkdtempSync(join(tmpdir(), 'reeve-content-plugin-'))
  const storeDir = join(home, 'store')
  const planPath = join(home, 'PLAN.md')
  mkdirSync(storeDir, { recursive: true })
  writeFileSync(planPath, '# PLAN\n- step one\n', 'utf8')

  // 假 ctx：tool.hook 捕获回调；agent/skill/session 的 transform/hook 为空实现
  const hooks = {}
  const ctx = {
    options: { planGate: { enabled: true, storeDir, planPath } },
    tool: { hook: async (name, fn) => { hooks[name] = fn } },
    agent: { transform: async () => {} },
    skill: { transform: async () => {} },
    session: { hook: async () => {} },
  }

  try {
    const summary = await plugin.setup(ctx)
    assert.equal(summary.planGate, true, 'setup 后 plan-gate 必须处于 enabled')
    assert.equal(typeof hooks['execute.before'], 'function', 'execute.before 回调被挂上')
    const before = hooks['execute.before']

    // 种一条**无判决**记录（planPath 指向临时 PLAN.md，verdicts 为空）
    const io = makeStoreIo(storeDir)
    writeStore(io, 'ses_t', freshStoreRecord({ planPath, now: 0 }))

    // 无判决 → 回调必须 **throw**（引擎 promise-rejection 失败通道；返回错误对象会被引擎丢弃）
    let denyError = null
    try {
      await before({ tool: 'shell', sessionID: 'ses_t', id: 'c1', input: {} })
    } catch (error) {
      denyError = error
    }
    assert.ok(denyError instanceof Error, '无判决的 shell 必须被 throw 拒绝，而不是返回错误对象')
    assert.equal(denyError.planGate?.decision, 'deny', 'error.planGate.decision === "deny"')
    assert.ok(denyError.message.includes('PLAN-GATE DENY'), `文案带 deny 方向: ${denyError.message}`)

    // 种 pass 判决（绑盘上现字节的 canonicalPlanHash）→ 同一回调不得抛
    const record = freshStoreRecord({ planPath, now: 0 })
    record.verdicts.push({ hash: canonicalPlanHash(readFileSync(planPath)), round: 1, decision: 'pass', ts: 0 })
    writeStore(io, 'ses_t', record)

    let passError = null
    try {
      const out = await before({ tool: 'shell', sessionID: 'ses_t', id: 'c1', input: {} })
      assert.equal(out, undefined, '放行时回调返回 undefined')
    } catch (error) {
      passError = error
    }
    assert.equal(passError, null, 'pass 判决且哈希相符 → 同一回调不得抛')

    ok('§1.14 适配语义：无判决 → execute.before 回调 throw 且 planGate.decision=deny；种 pass 判决后不抛')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// §b  打包门禁：裁剪后的静态形状
// ═════════════════════════════════════════════════════════════════════════════
{
  // ── src/ 下不存在 engine/ 与 gate/ 目录（且不再有任何子目录）──
  const srcDir = join(pluginRoot, 'src')
  assert.equal(existsSync(join(srcDir, 'engine')), false, 'src/engine/ 必须已删除')
  assert.equal(existsSync(join(srcDir, 'gate')), false, 'src/gate/ 必须已删除')
  const subDirs = readdirSync(srcDir, { withFileTypes: true }).filter((e) => e.isDirectory())
  assert.deepEqual(subDirs.map((e) => e.name), [], 'src/ 不再带任何子目录')
  ok('打包：src/ 无 engine/ 与 gate/ 目录（仅剩四个平铺模块）')

  // ── plugin/agents/ 恰 4 份 md，无一含 ^model: 或 ^hidden: 行（零模型绑定）──
  const agentsDir = join(pluginRoot, 'agents')
  const agentFiles = readdirSync(agentsDir).filter((f) => f.endsWith('.md')).sort()
  assert.deepEqual(agentFiles, ['advisor.md', 'critic.md', 'foreman.md', 'reviewer.md'], 'agents/ 恰 4 份 md')
  const offenders = []
  const modes = {}
  for (const f of agentFiles) {
    const lines = readFileSync(join(agentsDir, f), 'utf8').split(/\r?\n/)
    if (lines.some((l) => /^model:/.test(l))) offenders.push(`${f}: ^model:`)
    if (lines.some((l) => /^hidden:/.test(l))) offenders.push(`${f}: ^hidden:`)
    const modeLine = lines.find((l) => /^mode:/.test(l))
    modes[f.replace(/\.md$/, '')] = modeLine ? modeLine.replace(/^mode:\s*/, '').trim() : undefined
  }
  assert.deepEqual(offenders, [], `agents md 不得含 ^model: / ^hidden: 行：${offenders.join(' | ')}`)
  assert.deepEqual(
    modes,
    { advisor: 'subagent', critic: 'subagent', foreman: 'primary', reviewer: 'all' },
    'frontmatter mode 钉死：critic/advisor=subagent，foreman=primary，reviewer=all（0.6.0 防回退）',
  )
  ok('打包：agents/ 恰 4 份 md（advisor/critic/foreman/reviewer），零 ^model: / ^hidden: 行；mode= advisor·critic subagent / foreman primary / reviewer all')

  // ── plugin/skills/review/ 恰 64 份 rubric md（SKILL.md 与 UPSTREAM.sha256 除外计数）──
  const reviewDir = join(pluginRoot, 'skills', 'review')
  const entries = readdirSync(reviewDir)
  assert.ok(entries.includes('SKILL.md'), 'SKILL.md 在位')
  assert.ok(entries.includes('UPSTREAM.sha256'), 'UPSTREAM.sha256 在位')
  const rubrics = entries.filter((f) => f.endsWith('.md') && f !== 'SKILL.md')
  assert.equal(rubrics.length, 64, `rubric md 恰 64 份（实际 ${rubrics.length}）`)
  ok(`打包：skills/review/ 恰 64 份 rubric（SKILL.md 与 UPSTREAM.sha256 不计入）`)

  // ── provision.json 过 schema 校验 ──
  const provision = JSON.parse(readFileSync(join(pluginRoot, 'provision.json'), 'utf8'))
  assert.equal(provision.schema, 1, 'schema === 1')
  assert.ok(typeof provision.name === 'string' && provision.name.length > 0, 'name 非空字符串')
  assert.ok(typeof provision.version === 'string' && provision.version.length > 0, 'version 非空字符串')
  assert.equal(provision.enginePlugin?.spec, '@bd7pil/reeve@0.6.0', 'enginePlugin.spec === @bd7pil/reeve@0.6.0')
  assert.ok(!('extension' in provision), '无 extension 键（随 engine/ 退役）')
  assert.ok(!('configSync' in provision), '无 configSync 键（随 engine/ 退役）')
  ok('打包：provision.json 过 schema（schema=1 / name / version / spec=@bd7pil/reeve@0.6.0 / 无 extension·configSync）')

  // ── plan-gate.js 不再引用已删模块词汇 ──
  const gateSource = readFileSync(join(pluginRoot, 'src', 'plan-gate.js'), 'utf8')
  const banned = ['engine/pgate', 'constants.js', 'TOOL_NAMESPACE', 'registerSession']
  const hits = banned.filter((s) => gateSource.includes(s))
  assert.deepEqual(hits, [], `plan-gate.js 不得出现已删模块词汇：${hits.join(' | ')}`)
  ok('打包：plan-gate.js 无 engine/pgate / constants.js / TOOL_NAMESPACE / registerSession 字样')
}

console.log(`\n结果：${passed} 通过 / 0 失败`)
