// 插件入口装配层（src/index.js）的单元验证。
//
// 0.5.0 的装配面只有两件事（plan §1.2）：
//   ① 注册：4 个人格（foreman/critic/advisor/reviewer）+ 1 个 skill（review），
//      全部从插件包注入（register.js）；subagent 名册补进工具描述（roster.js）。
//   ② plan-gate 挂载：options.planGate.enabled === true 才挂 execute.before/after
//      （缺省 dormant：一个字节不记、一个调用不拦）。
// 0.5.2 补第三件：名册钩子三域同挂（context + compaction + generate）——压缩请求
// 走 compaction 域，只挂 context 会在 tools 段与已缓存前缀断裂（cacheRead=0% 实测）。
// ctx 是捕获式 fake —— 注册了什么、hook 挂在哪，实测不符就红。§1.14 的 deny-必抛
// 语义钉在 plan-gate.mjs（T2.2 4a）与 content-plugin-gate.test.mjs（§a）。
//   node plugin/test/entry.mjs

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import plugin from '../src/index.js'
import { loadAgents, loadSkills, toAgentInfo, parseFrontmatter } from '../src/register.js'
import { ROSTER_MARKER, SUBAGENT_ROSTER, buildSubagentRoster, withRoster } from '../src/roster.js'

let passed = 0
const ok = (label) => {
  passed += 1
  console.log(`  ✓ ${label}`)
}

/** 捕获式 fake ctx：每个挂载点都记下"装了什么"。0.5.0 装配面只碰 agent/skill/session/tool 四个挂点。 */
function makeCtx({ options: optionOverrides = {} } = {}) {
  const captured = { toolHooks: [], sessionHooks: [], agentUpdates: [], skillsAdded: [] }
  const ctx = {
    options: { ...optionOverrides },
    tool: { hook: async (name, handler) => { captured.toolHooks.push([name, handler]) } },
    session: { hook: async (name, handler) => { captured.sessionHooks.push([name, handler]) } },
    agent: {
      transform: async (fn) => {
        fn({ get: () => undefined, update: (id, f) => { const a = {}; f(a); captured.agentUpdates.push(id) } })
      },
    },
    skill: { transform: async (fn) => { fn({ get: () => undefined, add: (s) => captured.skillsAdded.push(s.id) }) } },
  }
  return { ctx, captured }
}

// ---- 1. 默认导出的形状 ----
assert.equal(typeof plugin.setup, 'function', 'setup 必须是函数')
assert.equal(typeof plugin.id, 'string')
assert.ok(plugin.id.length > 0, 'id 非空')
ok(`默认导出 {id, setup} 形状（id=${plugin.id}）`)

// ---- 2. dormant 装配面（缺省）：注册照常、零 tool hook、返回注册清单 ----
{
  const { ctx, captured } = makeCtx()
  const summary = await plugin.setup(ctx)

  assert.deepEqual(summary.agents.sort(), ['advisor', 'critic', 'foreman', 'reviewer'], '恰 4 个人格注册')
  assert.deepEqual(summary.skills, ['review'], '恰 1 个 skill 注册')
  assert.equal(summary.planGate, false, '缺省 dormant：planGate:false')

  assert.deepEqual(captured.toolHooks, [], 'dormant：不挂任何 tool hook')
  assert.deepEqual(
    captured.sessionHooks.map(([n]) => n),
    ['context', 'compaction', 'generate'],
    '三域同挂：主请求 context 域 + 压缩请求 compaction 域 + generate 域（0.5.2 缓存对称）',
  )

  // 铁律：绝不写 agents.*.model（与宿主面板抢配置）——注册出去的 agent 信息里不许有 model 键
  const bundled = await loadAgents()
  assert.equal(bundled.length, 4)
  for (const info of bundled) assert.ok(!('model' in info), `${info.id} 不得带 model 键（模型选择属宿主配置层）`)
  ok('dormant 装配面：4 agent + review skill 注册 / 零 tool hook / 三域钩子挂上 / 无 model 键（铁律）')
}

// ---- 3. enabled 装配面：execute.before/after 成对挂上（吸收 smoke-setup 的装配断言）----
{
  const home = mkdtempSync(join(tmpdir(), 'reeve-entry-'))
  try {
    const { ctx, captured } = makeCtx({ options: { planGate: { enabled: true, storeDir: join(home, 'store') } } })
    const summary = await plugin.setup(ctx)

    assert.deepEqual(captured.toolHooks.map(([n]) => n).sort(), ['execute.after', 'execute.before'], 'enabled：before/after 成对')
    assert.equal(summary.planGate, true, 'enabled：planGate:true')
    // smoke-setup 的清单断言：foreman + critic/advisor（subagent 向）+ reviewer（0.6.0 起 mode:all）+ review skill + 三处挂点
    for (const a of ['foreman', 'critic', 'advisor', 'reviewer']) {
      assert.ok(summary.agents.includes(a), `${a} 必须注册`)
    }
    assert.ok(summary.skills.includes('review'), 'review skill 必须注册')
    ok('enabled 装配面：before/after 成对 + planGate:true + foreman/critic/advisor/reviewer + review')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

// ---- 4. context 钩子补名册：注入、幂等、重建后再注入、非字符串描述不炸、访问异常被兜底 ----
{
  const { ctx, captured } = makeCtx()
  await plugin.setup(ctx)
  const contextHook = captured.sessionHooks.find(([n]) => n === 'context')[1]
  const tool = { description: '引擎自己的描述' }
  const event = { tools: { subagent: tool } }
  await contextHook(event)
  assert.ok(tool.description.includes(ROSTER_MARKER), '名册标记必须进 subagent 描述')
  const once = tool.description
  await contextHook(event)
  assert.equal(tool.description, once, '幂等：第二次不改动')
  tool.description = '被重建过的描述' // 模拟宿主重建工具描述 → 再注入一次
  await contextHook(event)
  assert.ok(tool.description.includes(ROSTER_MARKER), '重建后再注入')

  // 名册与人格一一对应（roster.js 的"名字不漂移"）：名册 = 除 foreman 外的注册人格
  const bundled = await loadAgents()
  const agentIds = bundled.map((a) => a.id).sort()
  assert.deepEqual([...SUBAGENT_ROSTER].map((r) => r.name).sort(), agentIds.filter((id) => id !== 'foreman'), '名册名字 = critic/advisor/reviewer，与 agents/ 一一对应')

  // mode 语义钉死（0.6.0 防回退）：reviewer=all（前台可选/审查槽，编排派遣不受影响），
  // critic/advisor=subagent（仅编排向），foreman=primary。loadAgents 出的是运行时注册面。
  const modes = Object.fromEntries(bundled.map((a) => [a.id, a.mode]))
  assert.deepEqual(modes, { advisor: 'subagent', critic: 'subagent', foreman: 'primary', reviewer: 'all' }, 'loadAgents mode：critic/advisor=subagent，foreman=primary，reviewer=all')

  // buildSubagentRoster / withRoster 纯函数面
  const text = buildSubagentRoster([{ name: 'x', duty: 'y' }])
  assert.ok(text.startsWith('\n') && text.includes(ROSTER_MARKER) && text.includes('- x: y'))
  assert.equal(withRoster('base'), `base${buildSubagentRoster()}`, '追加在描述之后')
  assert.equal(withRoster(`base${buildSubagentRoster()}`), `base${buildSubagentRoster()}`, '已有标记不重复追加')
  assert.equal(withRoster(undefined), buildSubagentRoster(), '非字符串描述按空串处理')

  // 没有 subagent 工具 / 描述不是字符串 / 访问 tools 就抛 —— 都不炸
  await contextHook({ tools: {} })
  const weird = { description: null }
  await contextHook({ tools: { subagent: weird } })
  assert.ok(weird.description.includes(ROSTER_MARKER), 'null 描述也能接（withRoster 容错）')
  const evil = {}
  Object.defineProperty(evil, 'tools', { get() { throw new Error('tools 访问炸了') } })
  await contextHook(evil)
  ok('context 钩子：注入/幂等/重建后再注入 + 名册名字不漂移 + 缺工具/异形描述/访问异常不炸')
}

// ---- 4b. 0.5.2 三域对称：compaction / generate 域同样注入名册（幂等）----
//
// 缺陷考古：opencode 2.6.x 请求钩子按域分表，主请求走 context 域、压缩请求走
// compaction 域。只挂 context 时压缩请求的 tools 段没有名册后缀，与 primary
// 已缓存前缀在 tools 段断裂（实测压缩摘要调用 cacheRead=0%）。本节钉住：
// 三域都注册了钩子，且 compaction 域回调对 event.tools[subagent].description
// 应用名册、重复触发不重复追加。
{
  const { ctx, captured } = makeCtx()
  await plugin.setup(ctx)

  const domains = captured.sessionHooks.map(([n]) => n)
  assert.deepEqual(domains.sort(), ['compaction', 'context', 'generate'], 'context/compaction/generate 三域各注册一次')
  const byDomain = Object.fromEntries(captured.sessionHooks)
  for (const d of domains) assert.equal(typeof byDomain[d], 'function', `${d} 域回调是函数`)

  // compaction 域回调：注入名册 + 幂等
  const tool = { description: '引擎自己的描述' }
  const event = { tools: { subagent: tool } }
  await byDomain.compaction(event)
  assert.ok(tool.description.includes(ROSTER_MARKER), 'compaction 域：名册标记进 subagent 描述')
  const afterCompaction = tool.description
  await byDomain.compaction(event)
  assert.equal(tool.description, afterCompaction, 'compaction 域：幂等，第二次不改动')

  // generate 域回调：同一描述上不重复追加（跨域共享 withRoster 的幂等性）
  await byDomain.generate(event)
  assert.equal(tool.description, afterCompaction, 'generate 域：已带标记的描述不重复追加')
  await byDomain.context(event)
  assert.equal(tool.description, afterCompaction, 'context 域：已带标记的描述不重复追加')

  // 各域回调对"引擎重建过的裸描述"都能再注入（与 context 域同行为）
  const freshTool = { description: '重建后的描述' }
  const freshEvent = { tools: { subagent: freshTool } }
  for (const d of domains) {
    freshTool.description = '重建后的描述' // 模拟宿主重建工具描述
    await byDomain[d](freshEvent)
    assert.ok(freshTool.description.includes(ROSTER_MARKER), `${d} 域：重建后再注入`)
  }
  ok('三域对称：context/compaction/generate 各挂一次；compaction 域注入名册且幂等；跨域不重复追加；重建后各域可再注入')
}

// ---- 5. 注册单元：toAgentInfo / parseFrontmatter / loadAgents / loadSkills（含配置优先）----
{
  const dir = mkdtempSync(join(tmpdir(), 'reeve-register-'))
  try {
    // parseFrontmatter：数组项只认"单行三元组"（- action: resource: effect）——多行 YAML 项
    // 的续行会落回顶层键（捆包 md 正是多行写法 → permissions 落空，已作为 src 缺陷上报，不在测试里固化）。
    const fm = parseFrontmatter('---\ndescription:  "带引号的值"\nmode: primary\npermissions:\n  - read: "*.env": ask\n---\n正文第一行\n')
    assert.deepEqual(fm.data, { description: '带引号的值', mode: 'primary', permissions: [{ action: 'read', resource: '*.env', effect: 'ask' }] })
    assert.equal(fm.body, '正文第一行\n')
    const bare = parseFrontmatter('没有 frontmatter 的文本')
    assert.deepEqual([bare.data, bare.body], [{}, '没有 frontmatter 的文本'])

    // toAgentInfo：hidden/permissions 映射；非法 mode 落 subagent
    const info = toAgentInfo('ghost', '---\ndescription: d\nmode: subagent\nhidden: "true"\npermissions:\n  - "*": "*": allow\n  - broken: x\n---\n系统提示词')
    assert.deepEqual(
      { id: info.id, name: info.name, mode: info.mode, hidden: info.hidden, system: info.system },
      { id: 'ghost', name: 'ghost', mode: 'subagent', hidden: true, system: '系统提示词' },
    )
    assert.deepEqual(info.permissions, [{ action: '*', resource: '*', effect: 'allow' }], '残缺权限条目被滤掉')
    assert.equal(toAgentInfo('plain', '---\ndescription: d\nmode: 顶层怪值\n---\n').mode, 'subagent')

    // loadAgents / loadSkills：读合成目录 + 插件包真目录
    writeFileSync(join(dir, 'zeta.md'), '---\ndescription: z\nmode: primary\n---\nZ')
    writeFileSync(join(dir, 'alpha.md'), '---\ndescription: a\n---\nA')
    writeFileSync(join(dir, 'notes.txt'), 'not md')
    const agents = await loadAgents({ dir })
    assert.deepEqual(agents.map((a) => a.id), ['alpha', 'zeta'], '只认 .md 且按名排序')

    const skillDir = join(dir, 'myskill')
    mkdirSync(skillDir)
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname:  My Skill \ndescription: does things\n---\n步骤正文')
    const skills = await loadSkills({ dir })
    assert.equal(skills.length, 1)
    assert.equal(skills[0].id, 'myskill')
    assert.equal(skills[0].name, 'My Skill')
    assert.ok(skills[0].path.endsWith(join('myskill', 'SKILL.md')), 'path 指向 SKILL.md')
    assert.ok(skills[0].content.includes(skillDir), 'content 塞进真实绝对路径（rubric 靠它定位）')
    assert.ok(skills[0].content.includes('步骤正文'))

    // 目录读不到：空数组返回（宁可少注册，不把插件加载搞崩）
    assert.deepEqual(await loadAgents({ dir: join(dir, 'nope') }), [])
    assert.deepEqual(await loadSkills({ dir: join(dir, 'nope') }), [])

    ok('注册单元：parseFrontmatter/toAgentInfo（hidden·permissions·mode 兜底）/ loadAgents·loadSkills / 缺目录容错')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log(`\n结果：${passed} 通过 / 0 失败`)
