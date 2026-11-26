// E1 引擎声明校验器 T3.1（施工规格 .zcode/plans/e1-construction-spec.md §4-S1 / §5-T3.1）。
//
// 表驱动内联：矩阵行 = 缺依赖（缺 deps 字段 / deps 指向不存在的 stepId）/ 环 / 自指 /
// 重复 stepId / 未知字段（顶层·步级·model 三层）/ 超长 prompt / 数值边界
// （maxAttempts 整数 ≥1、timeoutMs 整数 ≥1000、prompt 非空 ≤8000）/ model 编码
// {providerID, id, variant?}。夹具全合成（无 fixtures 引用；replay 录制件属 S7a，前序不得引用）。
//
// 期望逐行来自规格矩阵；实现与规格冲突时改实现，不改这里的期望。
// 另有一节把规格数字（8000 / 1 / 1000 / 默认 3 / 默认 900000）钉在 schema 上，
// 并用动态长度行证明校验器确实从 schema 取约束（依赖方向 declaration.js ← schema）。
//
// 运行：node plugin/test/engine-declaration.test.mjs（assert 失败即抛、非零退出；成功自然退出）
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { DECLARATION_DEFAULTS, DECLARATION_FIELDS, DECLARATION_SCHEMA, STEP_FIELDS, TRIVIAL_DECLARATION_WARNING, dryRunCli, isEngineOutputsPath, nearestStepId, validateDeclaration, validateStep, validateValue } from '../src/engine/declaration.js'

let passed = 0
const ok = (label) => {
  passed += 1
  console.log(`  ✓ ${label}`)
}

// ---- 有效声明基座（全合成；按需变异）----
const PROMPT_MAX = DECLARATION_SCHEMA.properties.steps.items.properties.prompt.maxLength

const base = () => ({
  runId: 'run-t31',
  steps: [
    { stepId: 'read', prompt: '第一步：读材料', deps: [] },
    {
      stepId: 'critic',
      prompt: '第二步：出判词',
      deps: ['read'],
      agent: 'reeve-critic',
      model: { providerID: 'zhipuai', id: 'glm-5.3', variant: 'role-critic' },
      maxAttempts: 3,
      timeoutMs: 900_000,
    },
    { stepId: 'write', prompt: '第三步：落笔', deps: ['read', 'critic'], schema: { type: 'object' } },
  ],
})

const mutate = (fn) => () => {
  const d = base()
  fn(d)
  return d
}

// ---- T3.1 矩阵（表驱动内联：期望逐行来自规格）----
const CASES = [
  // —— 通过行 ——
  { name: '通过：全字段有效声明', accept: true, make: base },
  {
    name: '通过：最小声明（每步只有 stepId/prompt/deps）',
    accept: true,
    make: () => ({ runId: 'r', steps: [{ stepId: 'only', prompt: 'p', deps: [] }] }),
  },
  { name: '通过：model 无 variant（可选）', accept: true, make: mutate((d) => { delete d.steps[1].model.variant }) },
  { name: '通过：空 steps 数组（空 run 平凡完成）', accept: true, make: mutate((d) => { d.steps = [] }) },
  { name: '通过：prompt 恰 8000 字符（上限边界）', accept: true, make: mutate((d) => { d.steps[0].prompt = 'x'.repeat(PROMPT_MAX) }) },
  { name: '通过：maxAttempts=1（下界边界）', accept: true, make: mutate((d) => { d.steps[1].maxAttempts = 1 }) },
  { name: '通过：timeoutMs=1000（下界边界）', accept: true, make: mutate((d) => { d.steps[2].timeoutMs = 1000 }) },

  // —— 缺依赖 ——
  { name: '拒绝：缺 deps 字段', make: mutate((d) => { delete d.steps[0].deps }), match: [/steps\[0\]: 缺失必填字段 "deps"/] },
  { name: '拒绝：deps 指向不存在的 stepId', make: mutate((d) => { d.steps[2].deps.push('ghost') }), match: [/deps\[2\]: 未知引用 "ghost"/] },
  { name: '拒绝：deps 非数组', make: mutate((d) => { d.steps[0].deps = 'read' }), match: [/steps\[0\].deps: 必须是数组（得到 string）/] },
  { name: '拒绝：deps 元素非字符串', make: mutate((d) => { d.steps[0].deps = [42] }), match: [/steps\[0\].deps\[0\]: 必须是字符串（得到 number）/] },

  // —— 环 / 自指 ——
  { name: '拒绝：两步环 a→b→a', make: () => ({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: ['b'] }, { stepId: 'b', prompt: 'p', deps: ['a'] }] }), match: [/deps 环 a → b → a/] },
  {
    name: '拒绝：三步环 a→b→c→a',
    make: () => ({
      runId: 'r',
      steps: [
        { stepId: 'a', prompt: 'p', deps: ['b'] },
        { stepId: 'b', prompt: 'p', deps: ['c'] },
        { stepId: 'c', prompt: 'p', deps: ['a'] },
      ],
    }),
    match: [/deps 环 a → b → c → a/],
  },
  { name: '拒绝：自指（deps 含自己）', make: mutate((d) => { d.steps[0].deps = ['read'] }), match: [/steps\[0\].deps\[0\]: 自引用 "read"/] },

  // —— 重复 stepId ——
  {
    name: '拒绝：重复 stepId（三处同名，逐处报）',
    make: () => ({ runId: 'r', steps: [{ stepId: 'dup', prompt: 'p', deps: [] }, { stepId: 'dup', prompt: 'p', deps: [] }, { stepId: 'dup', prompt: 'p', deps: [] }] }),
    match: [/steps\[1\].stepId: 重复 "dup"/, /steps\[2\].stepId: 重复 "dup"/],
  },

  // —— 未知字段（三层 additionalProperties:false）——
  { name: '拒绝：顶层未知字段', make: mutate((d) => { d.tier = 'pro' }), match: [/declaration: 未知字段 "tier"/, /允许：runId, steps/] },
  { name: '拒绝：步级未知字段', make: mutate((d) => { d.steps[1].when = 'now' }), match: [/steps\[1\]: 未知字段 "when"/] },
  { name: '拒绝：model 未知字段', make: mutate((d) => { d.steps[1].model.temperature = 0.7 }), match: [/steps\[1\].model: 未知字段 "temperature"/] },

  // —— 超长 prompt / 非空 ——
  { name: '拒绝：prompt 超 8000 字符', make: mutate((d) => { d.steps[0].prompt = 'x'.repeat(PROMPT_MAX + 1) }), match: [/长度 8001 超过上限 8000/] },
  { name: '拒绝：prompt 空串', make: mutate((d) => { d.steps[0].prompt = '' }), match: [/steps\[0\].prompt: 不能为空/] },
  { name: '拒绝：prompt 非字符串', make: mutate((d) => { d.steps[0].prompt = 123 }), match: [/steps\[0\].prompt: 必须是字符串（得到 number）/] },

  // —— 数值边界（maxAttempts 整数 ≥1；timeoutMs 整数 ≥1000）——
  { name: '拒绝：maxAttempts=0（低于下界）', make: mutate((d) => { d.steps[1].maxAttempts = 0 }), match: [/maxAttempts: 必须 ≥ 1（得到 0）/] },
  { name: '拒绝：maxAttempts=1.5（非整数）', make: mutate((d) => { d.steps[1].maxAttempts = 1.5 }), match: [/maxAttempts: 必须是整数（得到 1\.5）/] },
  { name: '拒绝：maxAttempts 字符串（类型不符）', make: mutate((d) => { d.steps[1].maxAttempts = '3' }), match: [/maxAttempts: 必须是整数（得到 string）/] },
  { name: '拒绝：timeoutMs=999（低于下界）', make: mutate((d) => { d.steps[2].timeoutMs = 999 }), match: [/timeoutMs: 必须 ≥ 1000（得到 999）/] },
  { name: '拒绝：timeoutMs=999.5（非整数）', make: mutate((d) => { d.steps[2].timeoutMs = 999.5 }), match: [/timeoutMs: 必须是整数（得到 999\.5）/] },

  // —— model 编码 {providerID, id, variant?} ——
  { name: '拒绝：model 缺 providerID', make: mutate((d) => { d.steps[1].model = { id: 'glm-5.3' } }), match: [/steps\[1\].model: 缺失必填字段 "providerID"/] },
  { name: '拒绝：model 缺 id', make: mutate((d) => { d.steps[1].model = { providerID: 'zhipuai' } }), match: [/steps\[1\].model: 缺失必填字段 "id"/] },
  { name: '拒绝：model 非对象', make: mutate((d) => { d.steps[1].model = 42 }), match: [/steps\[1\].model: 必须是对象（得到 number）/] },
  { name: '拒绝：model.providerID 非字符串', make: mutate((d) => { d.steps[1].model.providerID = 7 }), match: [/model\.providerID: 必须是字符串（得到 number）/] },
  { name: '拒绝：model.variant null（可选但出现必须合法）', make: mutate((d) => { d.steps[1].model.variant = null }), match: [/model\.variant: 必须是字符串（得到 null）/] },

  // —— Q5 三字段：description（顶层+步级）/ metadata（string→string）——
  {
    name: '通过：description/metadata 全挂（顶层+步级）',
    accept: true,
    make: () => ({
      runId: 'r',
      description: '三步导读计划',
      metadata: { owner: 'bd7pil', tier: 'pilot' },
      steps: [{ stepId: 'a', prompt: 'p', deps: [], description: '读材料', metadata: { lane: 'io' } }],
    }),
  },
  { name: '通过：metadata 空对象（可选键挂了但没内容）', accept: true, make: mutate((d) => { d.steps[0].metadata = {} }) },
  { name: '拒绝：顶层 description 非字符串', make: mutate((d) => { d.description = 42 }), match: [/^description: 必须是字符串（得到 number）$/] },
  { name: '拒绝：顶层 description 空串', make: mutate((d) => { d.description = '' }), match: [/^description: 不能为空$/] },
  {
    name: '拒绝：步级 description 越界（200+1）',
    make: mutate((d) => { d.steps[1].description = 'x'.repeat(201) }),
    match: [/steps\[1\]\.description: 长度 201 超过上限 200/],
  },
  { name: '拒绝：metadata 非对象（数组）', make: mutate((d) => { d.steps[0].metadata = ['x'] }), match: [/steps\[0\]\.metadata: 必须是对象（得到 array）/] },
  { name: '拒绝：metadata 值非字符串（数值）', make: mutate((d) => { d.metadata = { depth: 3 } }), match: [/^metadata\.depth: 必须是字符串（得到 number）$/] },
  { name: '拒绝：metadata 值非字符串（嵌套对象）', make: mutate((d) => { d.steps[0].metadata = { lane: { deep: true } } }), match: [/steps\[0\]\.metadata\.lane: 必须是字符串（得到 object）/] },

  // —— 结构垃圾（校验器不抛，返形状良好的结果）——
  { name: '拒绝：声明为 null', make: () => null, match: [/declaration: 必须是对象（得到 null）/] },
  { name: '拒绝：声明为 undefined', make: () => undefined, match: [/declaration: 必须是对象（得到 undefined）/] },
  { name: '拒绝：声明为字符串', make: () => 'nope', match: [/declaration: 必须是对象（得到 string）/] },
  { name: '拒绝：声明为数组', make: () => [], match: [/declaration: 必须是对象（得到 array）/] },
  { name: '拒绝：声明为数值', make: () => 42, match: [/declaration: 必须是对象（得到 number）/] },
  { name: '拒绝：steps 非数组', make: mutate((d) => { d.steps = {} }), match: [/steps: 必须是数组（得到 object）/] },
  { name: '拒绝：steps 元素非对象', make: mutate((d) => { d.steps[1] = 42 }), match: [/steps\[1\]: 必须是对象（得到 number）/] },
  { name: '拒绝：缺 runId', make: mutate((d) => { delete d.runId }), match: [/declaration: 缺失必填字段 "runId"/] },
  { name: '拒绝：缺 steps', make: mutate((d) => { delete d.steps }), match: [/declaration: 缺失必填字段 "steps"/] },
  { name: '拒绝：缺 stepId', make: mutate((d) => { delete d.steps[0].stepId }), match: [/steps\[0\]: 缺失必填字段 "stepId"/] },
  { name: '拒绝：缺 prompt', make: mutate((d) => { delete d.steps[0].prompt }), match: [/steps\[0\]: 缺失必填字段 "prompt"/] },

  // —— 累积（一次报全，不首错即停）——
  {
    name: '拒绝：五处错误一次报全（缺失/空串/未知字段/数值/未知引用）',
    make: () => ({
      steps: [
        { stepId: 's0', prompt: '', deps: [] },
        { stepId: 's1', prompt: 'p', deps: ['ghost'], when: 'now', maxAttempts: 0 },
      ],
    }),
    match: [
      /declaration: 缺失必填字段 "runId"/,
      /steps\[0\].prompt: 不能为空/,
      /steps\[1\]: 未知字段 "when"/,
      /steps\[1\].maxAttempts: 必须 ≥ 1（得到 0）/,
      /steps\[1\].deps\[0\]: 未知引用 "ghost"/,
    ],
  },
]

// ---- 1. 表驱动逐行 ----
console.log('T3.1 矩阵（表驱动内联）')
let multiErrorRow = null
for (const c of CASES) {
  const r = validateDeclaration(c.make())
  const joined = r.errors.join('\n')
  assert.ok(r.errors.every((e) => typeof e === 'string'), `${c.name}：errors 应全为字符串`)
  assert.equal(r.ok, r.errors.length === 0, `${c.name}：ok 必须等于 (errors.length === 0)`)
  if (c.accept) {
    assert.equal(r.ok, true, `${c.name}：应通过，却拒绝：\n${joined}`)
    assert.deepEqual(r.errors, [], `${c.name}：通过时 errors 应为空`)
  } else {
    assert.equal(r.ok, false, `${c.name}：应拒绝，却通过`)
    assert.ok(r.errors.length > 0, `${c.name}：拒绝时 errors 不应为空`)
    for (const re of c.match) assert.ok(r.errors.some((e) => re.test(e)), `${c.name}：错误里找不到 ${re}\n实际：\n${joined}`)
  }
  if (c.name.includes('五处错误')) {
    assert.equal(r.errors.length, 5, `${c.name}：应恰好 5 条（累积且无多余），实际 ${r.errors.length}：\n${joined}`)
    multiErrorRow = r
  }
  ok(c.name)
}
ok(`矩阵 ${CASES.length} 行全过${multiErrorRow ? '（含 5 错累积行）' : ''}`)

// ---- 2. 重复 stepId 报告计数（首见不报、其后逐处报）----
{
  const decl = { runId: 'r', steps: [{ stepId: 'dup', prompt: 'p', deps: [] }, { stepId: 'dup', prompt: 'p', deps: ['dup'] }, { stepId: 'dup', prompt: 'p', deps: [] }] }
  const r = validateDeclaration(decl)
  assert.equal(r.ok, false, '重复 stepId 必须拒')
  const dupErrors = r.errors.filter((e) => e.includes('重复 "dup"'))
  assert.equal(dupErrors.length, 2, `首见 steps[0] 不报，其后各报一条；实际：\n${r.errors.join('\n')}`)
  assert.ok(r.errors.some((e) => e.includes('steps[1].stepId')), `报错应指向重复出现的下标：\n${r.errors.join('\n')}`)
  ok('重复 stepId：首见不报、其后逐处报（2 条）')
}

// ---- 3. 规格数字钉在 schema 上（依赖方向 declaration.js ← schema 的证据）----
{
  const stepProps = DECLARATION_SCHEMA.properties.steps.items.properties
  assert.equal(stepProps.prompt.maxLength, 8000, '规格 §3：prompt ≤ 8000 字符')
  assert.equal(stepProps.prompt.minLength, 1, '规格 §3：prompt 非空')
  assert.equal(stepProps.maxAttempts.type, 'integer', 'maxAttempts 必须整数')
  assert.equal(stepProps.maxAttempts.minimum, 1, '规格 §3：maxAttempts ≥ 1')
  assert.equal(stepProps.maxAttempts.default, 3, 'maxAttempts 默认 3（含初派的总尝试上限）')
  assert.equal(stepProps.timeoutMs.type, 'integer', 'timeoutMs 必须整数')
  assert.equal(stepProps.timeoutMs.minimum, 1000, '规格 §3：timeoutMs ≥ 1000')
  assert.equal(stepProps.timeoutMs.default, 900000, 'timeoutMs 默认 900000')
  assert.deepEqual(DECLARATION_DEFAULTS, { maxAttempts: 3, timeoutMs: 900000, triggerRule: 'all-succeeded', escalationInvalidLimit: 3 }, 'DECLARATION_DEFAULTS：schema 取默认值（R2.1 triggerRule）+ E1.1 invalid 上限 3（同处）')
  assert.deepEqual([...DECLARATION_FIELDS], ['runId', 'steps', 'description', 'metadata'], '顶层允许字段（Q5 增 description/metadata）')
  assert.deepEqual([...STEP_FIELDS], ['stepId', 'prompt', 'deps', 'trigger_rule', 'run_if', 'schema', 'answer_schema', 'outputs', 'agent', 'model', 'maxAttempts', 'timeoutMs', 'description', 'metadata'], '步级允许字段（P1.2 增 outputs；Q5 增 description/metadata；R2.1 增 trigger_rule；R2.2 增 run_if；E1.1 增 answer_schema）')
  // 动态长度行：约束真从 schema 读——改 schema 上限，校验器跟着走。
  const long = { runId: 'r', steps: [{ stepId: 'a', prompt: 'x'.repeat(stepProps.prompt.maxLength), deps: [] }] }
  assert.equal(validateDeclaration(long).ok, true, `长度恰为 schema 上限（${stepProps.prompt.maxLength}）应通过`)
  const tooLong = { runId: 'r', steps: [{ stepId: 'a', prompt: 'x'.repeat(stepProps.prompt.maxLength + 1), deps: [] }] }
  const r = validateDeclaration(tooLong)
  assert.equal(r.ok, false, `超过 schema 上限（${stepProps.prompt.maxLength + 1}）应拒绝`)
  assert.ok(r.errors.some((e) => e.includes(`超过上限 ${stepProps.prompt.maxLength}`)), `报错应引用 schema 上限：\n${r.errors.join('\n')}`)
  // 未知字段的"允许"清单与导出常量一致。
  const stray = validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], oops: 1 }] })
  assert.ok(stray.errors.some((e) => e.includes(`允许：${[...STEP_FIELDS].join(', ')}`)), `未知字段报错应列出步级允许字段：\n${stray.errors.join('\n')}`)
  ok('规格数字钉在 schema；校验器约束动态取自 schema（8000/1/1000/默认 3/900000）')
}

// ---- 4. P1.2 outputs 字段（类型/项数 schema 层；路径形式判据在 declaration.js 代码——单一事实来源）----
{
  // 通过行：四类形式全收（盘符正斜杠/盘符反斜杠/UNC/POSIX 根/home 相对）+ 恰 8 项边界。
  const allForms = ['C:/out/a.json', 'C:\\out\\b.json', '//srv/share/c.json', '/abs/posix/d.json', '~/home/e.json']
  const passDecl = { runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], outputs: allForms }] }
  assert.equal(validateDeclaration(passDecl).ok, true, `四类路径形式全收：\n${JSON.stringify(passDecl)}`)
  const eight = Array.from({ length: 8 }, (_, i) => `/out/f${i}.json`)
  assert.equal(validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], outputs: eight }] }).ok, true, '恰 8 项（上限边界）')
  assert.equal(validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], outputs: ['/one.json'] }] }).ok, true, '恰 1 项（下界边界）')
  // 单步面（validateStep 同一判据；报错前缀 step）。
  const stepVerdict = validateStep({ stepId: 'a', prompt: 'p', deps: [], outputs: ['/abs/x.json'] })
  assert.equal(stepVerdict.ok, true, 'validateStep：绝对路径通过')
  const stepBad = validateStep({ stepId: 'a', prompt: 'p', deps: [], outputs: ['rel.json'] })
  assert.equal(stepBad.ok, false, 'validateStep：相对路径拒')
  assert.ok(stepBad.errors.some((e) => e.startsWith('step.outputs[0]:')), `单步报错前缀 step：\n${stepBad.errors.join('\n')}`)
  // 越界：0 项 / 9 项（walkSchema 无 minItems/maxItems，项数由代码报）。
  const zero = validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], outputs: [] }] })
  assert.ok(zero.errors.some((e) => e.includes('steps[0].outputs: 项数必须 1-8（得到 0）')), `0 项报错：\n${zero.errors.join('\n')}`)
  const nine = validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], outputs: Array.from({ length: 9 }, (_, i) => `/f${i}.json`) }] })
  assert.ok(nine.errors.some((e) => e.includes('steps[0].outputs: 项数必须 1-8（得到 9）')), `9 项报错：\n${nine.errors.join('\n')}`)
  // 类型错：非数组 / 元素非字符串 / 空串（schema 层 minLength）。
  const notArr = validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], outputs: '/one.json' }] })
  assert.ok(notArr.errors.some((e) => e.includes('steps[0].outputs: 必须是数组（得到 string）')), `非数组报错：\n${notArr.errors.join('\n')}`)
  const notStr = validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], outputs: [42] }] })
  assert.ok(notStr.errors.some((e) => e.includes('steps[0].outputs[0]: 必须是字符串（得到 number）')), `元素非字符串：\n${notStr.errors.join('\n')}`)
  const empty = validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], outputs: [''] }] })
  assert.ok(empty.errors.some((e) => e.includes('steps[0].outputs[0]: 不能为空')), `空串报 schema minLength：\n${empty.errors.join('\n')}`)
  // 形式拒：相对路径与其余一切形式（~user、file://、盘符无分隔等）——逐形式断言判据函数与报错。
  const rejects = ['rel.json', './rel.json', '../up.json', '~user/x.json', 'file:///x.json', 'C: noslash.json', ' out/x.json']
  for (const p of rejects) {
    assert.equal(isEngineOutputsPath(p), false, `判据拒形式：${JSON.stringify(p)}`)
    const v = validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], outputs: ['/ok.json', p] }] })
    assert.equal(v.ok, false, `声明含形式 ${JSON.stringify(p)} 必须拒`)
    assert.ok(
      v.errors.some((e) => e.includes(`steps[0].outputs[1]: 必须是绝对路径或 ~/ 前缀`)),
      `形式 ${JSON.stringify(p)} 报错指到逐项下标：\n${v.errors.join('\n')}`,
    )
  }
  // 逐形式接受面（判据函数直测）。
  for (const p of allForms) assert.equal(isEngineOutputsPath(p), true, `判据收形式：${JSON.stringify(p)}`)
  // schema 文件带 outputs 约束（1-8 项、元素字符串）——声明面与 schema 注释互指的落点核对。
  const node = DECLARATION_SCHEMA.properties.steps.items.properties.outputs
  assert.deepEqual([node.type, node.minItems, node.maxItems], ['array', 1, 8], 'schema outputs 1-8 项')
  assert.equal(node.items.type, 'string', 'schema outputs 元素字符串')
  ok('P1.2 outputs：四类形式收（盘符/UNC/POSIX 根/~/）+ 1-8 项边界 + 类型/空串 schema 层报 + 相对路径与其余形式逐项拒 + validateStep 同判据')
}

// ---- 5. Q1 Did-you-mean：deps 未知引用报错附最近候选（纯函数 nearestStepId）----
{
  // 错拼 → 候选正确（deps 消费场景；消息形如「未知引用 "betaa"（……——最近候选 "beta"？）」）。
  const typo = validateDeclaration({
    runId: 'r',
    steps: [
      { stepId: 'alpha', prompt: 'p', deps: [] },
      { stepId: 'beta', prompt: 'p', deps: ['betaa'] },
    ],
  })
  assert.equal(typo.ok, false, '错拼声明必须拒')
  assert.ok(
    typo.errors.some((e) => e.includes(`steps[1].deps[0]: 未知引用 "betaa"（不在任何 stepId 里——最近候选 "beta"？）`)),
    `错拼→候选正确：\n${typo.errors.join('\n')}`,
  )
  // 无近邻 → 不附（报错保持旧形状——防无关建议噪声）。
  const far = validateDeclaration({
    runId: 'r',
    steps: [
      { stepId: 'alpha', prompt: 'p', deps: ['zzzzzzzz'] },
    ],
  })
  assert.equal(far.ok, false, '无近邻声明必须拒')
  assert.ok(
    far.errors.some((e) => e === 'steps[0].deps[0]: 未知引用 "zzzzzzzz"（不在任何 stepId 里）'),
    `无近邻→不附（逐字符旧形状）：\n${far.errors.join('\n')}`,
  )
  // 正确声明零影响：全对声明零报错（矩阵通过行的同口径重复断言，钉住「建议逻辑不误伤」）。
  assert.deepEqual(validateDeclaration(base()).errors, [], '正确声明零影响（errors 逐项为空）')
  // 纯函数面：算法三要素（最小距离 / 并列字典序首 / max(2, ⌈len/2⌉) 阈值）。
  assert.equal(nearestStepId('betaa', ['alpha', 'beta']), 'beta', '最小距离候选')
  assert.equal(nearestStepId('aab', ['aad', 'aac', 'caa', 'zzz']), 'aac', '并列距离取字典序首（aac/aad 均 d=1 → aac）')
  assert.equal(nearestStepId('abcd', ['abxy']), 'abxy', '距离恰等于阈值（len 4 → 阈值 2，d=2）仍附')
  assert.equal(nearestStepId('abcd', ['axyz']), null, '距离超阈值 1（d=3 > 2）不附')
  assert.equal(nearestStepId('a', ['x']), 'x', '短串阈值下限 2（len 1 → max(2, 1)），d=2 仍附')
  assert.equal(nearestStepId('ghost', ['read', 'critic', 'write']), null, '阈值外整簇不附（矩阵 ghost 行同口径）')
  assert.equal(nearestStepId('step.1', ['step1', 'step2']), 'step1', '含点号 stepId 同获候选（R.1 词法/引用三查消费面就绪）')
  assert.equal(nearestStepId('betaa', []), null, '候选空 → null')
  assert.equal(nearestStepId('betaa', [42, null, 'beta']), 'beta', '候选非字符串逐项跳过')
  assert.equal(nearestStepId('', ['beta']), null, '未知串空 → null')
  assert.equal(nearestStepId(42, ['beta']), null, '未知串非字符串 → null（纯函数不抛）')
  ok('Q1 Did-you-mean：错拼→候选正确 / 无近邻→不附 / 字典序并列 / 阈值 max(2,⌈len/2⌉) 边界 / 含点号候选面就绪 / 正确声明零影响')
}

// ---- 6. Q5 三字段细节：metadata 经 schema additionalProperties 逐键校验（walkSchema 扩展面）----
{
  const stepProps = DECLARATION_SCHEMA.properties.steps.items.properties
  // schema 是约束的单一事实来源：description 上限从 schema 读，校验器跟着走。
  assert.equal(stepProps.description.maxLength, 200, '步级 description 上限 200')
  assert.equal(DECLARATION_SCHEMA.properties.description.maxLength, 200, '顶层 description 上限 200')
  assert.equal(stepProps.metadata.additionalProperties.type, 'string', 'metadata 值域 string→string（schema 层）')
  // additionalProperties-as-schema 真的在校验（不是静默放行）：非字符串值逐键报、键名进报错 path。
  const badValue = validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'p', deps: [], metadata: { k1: 'ok', k2: 9 } }] })
  assert.equal(badValue.ok, false, 'metadata 混合值域必须拒')
  assert.ok(
    badValue.errors.some((e) => e === 'steps[0].metadata.k2: 必须是字符串（得到 number）'),
    `逐键校验且只报坏键：\n${badValue.errors.join('\n')}`,
  )
  assert.equal(badValue.errors.length, 1, `好键 k1 零报错（只报坏键一条）：\n${badValue.errors.join('\n')}`)
  // validateStep / validateValue 同一 walkSchema 子集：单步面同判据；用户 schema 的 additionalProperties 同样生效。
  const stepVerdict = validateStep({ stepId: 'a', prompt: 'p', deps: [], metadata: { x: 1 } })
  assert.ok(stepVerdict.errors.some((e) => e === 'step.metadata.x: 必须是字符串（得到 number）'), `validateStep 同判据：\n${stepVerdict.errors.join('\n')}`)
  const userSchema = { type: 'object', additionalProperties: { type: 'integer' } }
  const valueOk = validateValue({ n: 3 }, userSchema)
  const valueBad = validateValue({ n: 'x' }, userSchema)
  assert.equal(valueOk.ok, true, 'validateValue：additionalProperties-as-schema 合法值放行')
  assert.ok(valueBad.errors.some((e) => e.includes('n: 必须是整数（得到 string）')), `validateValue：additionalProperties-as-schema 坏值报（用户 schema 面）：\n${valueBad.errors.join('\n')}`)
  // additionalProperties: true / 缺省仍放行（walkSchema 扩展不收紧旧面）。
  assert.equal(validateValue({ anything: [1, 2] }, { type: 'object', additionalProperties: true }).ok, true, 'additionalProperties: true 放行')
  assert.equal(validateValue({ anything: 1 }, { type: 'object' }).ok, true, '无 additionalProperties 声明放行')
  ok('Q5：description/metadata 三态（合法/类型错/越界）+ metadata 逐键校验只报坏键 + validateStep/validateValue 同子集')
}

// ---- R2.2 run_if 条件执行：文法五态 + 资源三限 + 引用存在/闭包（蓝图 next-round-plan-v5.md §2 R2.2）----
console.log('R2.2 run_if 编译校验')
{
  // 基座：p → u → a 链（a 引用 p 是**传递**闭包成员；引用非上游 t 在闭包外）。
  const declOf = (run_if, deps = ['u']) => ({
    runId: 'run-r22',
    steps: [
      { stepId: 'p', prompt: 'x', deps: [] },
      { stepId: 'u', prompt: 'x', deps: ['p'] },
      { stepId: 't', prompt: 'x', deps: [] },
      { stepId: 'a', prompt: 'x', deps, ...(run_if !== undefined ? { run_if } : {}) },
    ],
  })
  const runIfErrors = (d) => d.errors.filter((e) => e.includes('.run_if'))
  // 合法面：bare / 状态标签 / ! / && / || / 括号嵌套 / 传递闭包引用；缺省（无 run_if）过编译。
  for (const expr of ['u', 'u:done', '!u:skipped', 'u:failed && p:done', 'u || p:skipped', '(u:done || !p:skipped) && u:superseded']) {
    assert.equal(validateDeclaration(declOf(expr)).ok, true, `合法表达式 "${expr}" 过编译`)
  }
  assert.equal(validateDeclaration(declOf(undefined)).ok, true, '缺省（无 run_if 字段）过编译——零影响')
  // 文法五态（每态一条编译错，附定位 label steps[i].run_if）：
  // ①空表达式；②单 & / 单 |；③悬空/相邻（缺操作数、缺连接）；④括号不平衡；⑤操作数形状坏。
  const grammarCases = [
    ['   ', '表达式为空', '①空表达式'],
    ['u & p', '不认识 "&"', '②单 &'],
    ['u | p', '不认识 "|"', '②单 |'],
    ['u &&', '缺操作数', '③悬空右操作数'],
    ['! ', '缺操作数', '③悬空 !'],
    ['u p:done', '相邻', '③操作数相邻'],
    ['(u || p', '缺右括号', '④未闭合'],
    ['u) || p', '多余的 ")"', '④多余右括号'],
    ['u:running', '未知状态标签 ":running"', '⑤非法状态标签'],
    ['u:done:x', 'stepId 含 ":"', '⑤stepId 含冒号'],
    [':done', '状态标签前必须有 stepId', '⑤无 stepId 标签'],
  ]
  for (const [expr, fragment, name] of grammarCases) {
    const r = validateDeclaration(declOf(expr))
    assert.equal(r.ok, false, `${name}："${expr}" 拒`)
    const msgs = runIfErrors(r)
    assert.ok(msgs.length > 0 && msgs[0].startsWith('steps[3].run_if:') && msgs[0].includes(fragment), `${name} 报错带定位与释义：\n${msgs.join('\n')}`)
  }
  ok('R2.2 文法五态：空 / 单 & | / 悬空·相邻 / 括号不平衡 / 操作数形状（非法标签·stepId 含冒号·无 id）逐态编译错')
  // 资源三限（含边界：恰 256 字节 / 64 节点 / 深度 8 过，越一即拒）。
  {
    const r257 = validateDeclaration(declOf('u'.repeat(257)))
    assert.ok(runIfErrors(r257)[0].includes('257 字节超上限 256'), `字节超限：\n${runIfErrors(r257).join('\n')}`)
    const exact256 = Array(30).fill('u:done||').join('') + '(u:done||u:done)' // 30×8 + 16 = 256 字节；63 节点；深度 1——三项资源全在界内
    assert.equal(exact256.length, 256, '构造恰 256 字节')
    assert.equal(validateDeclaration(declOf(exact256)).ok, true, '恰 256 字节过（引用合法，纯字节边界）')
    const n65 = Array(33).fill('u').join('&&') // 97 字节 ≤256——孤立验证节点上限（33 操作数+32 && = 65 节点）
    const n64 = Array(32).fill('u').join('&&') // 94 字节，63 节点
    assert.ok(runIfErrors(validateDeclaration(declOf(n65)))[0].includes('超上限 64'), '节点超限（33 操作数+32 && = 65 节点）')
    assert.equal(validateDeclaration(declOf(n64)).ok, true, '恰边界内过（32 操作数+31 && = 63 节点 ≤ 64）')
    assert.ok(runIfErrors(validateDeclaration(declOf('('.repeat(9) + 'u' + ')'.repeat(9))))[0].includes('深度 9 超上限 8'), '深度超限')
    assert.equal(validateDeclaration(declOf('('.repeat(8) + 'u:done' + ')'.repeat(8))).ok, true, '恰 8 层括号过')
  }
  ok('R2.2 资源三限：256 字节 / 64 AST 节点 / 括号深度 8，边界值过、越界编译错')
  // 引用存在（Q1 候选）与闭包（复用 closureOf BFS）：闭包外拒、传递闭包内过、自引用非闭包拒。
  {
    const unknown = validateDeclaration(declOf('uu:done'))
    const unknownMsgs = runIfErrors(unknown)
    assert.equal(unknown.ok, false, '未知 stepId 拒')
    assert.ok(unknownMsgs[0].includes('引用未知 stepId "uu"') && unknownMsgs[0].includes('最近候选 "u"'), `未知引用附 Q1 候选：\n${unknownMsgs.join('\n')}`)
    const outside = validateDeclaration(declOf('t:done'))
    assert.ok(runIfErrors(outside)[0].includes('引用 "t" 不在本步 deps 传递闭包内'), `闭包外拒：\n${runIfErrors(outside).join('\n')}`)
    const self = validateDeclaration(declOf('a:done'))
    assert.ok(runIfErrors(self)[0].includes('不在本步 deps 传递闭包内'), '自引用非闭包（run_if 不能看自己）')
    assert.equal(validateDeclaration(declOf('p:done || u:skipped')).ok, true, '直接上游+传递上游都在闭包内过')
  }
  ok('R2.2 闭包语义：未知引用附 Q1 候选、闭包外/自引用拒、传递闭包内过（closureOf BFS 复用）')
  // validateStep（ask 单步路径）：只带解析级查（文法/资源）；引用存在/闭包是声明级不查。
  {
    const r = validateStep({ stepId: 'a', prompt: 'p', deps: ['z'], run_if: '(x' })
    assert.ok(r.errors.some((e) => e === 'step.run_if: 缺右括号（"(" 未闭合）'), `单步解析级查：\n${r.errors.join('\n')}`)
    const okStep = validateStep({ stepId: 'a', prompt: 'p', deps: [], run_if: 'ghost:done' })
    assert.ok(!okStep.errors.some((e) => e.includes('run_if')), '单步不查引用存在/闭包（声明级性质）')
  }
  ok('R2.2 validateStep 分轨：单步带解析级查、声明级（引用/闭包）不查（ask 不求值 run_if）')
}

// ---- R2.5 平凡声明经济门禁：warnings 数组三态（蓝图 §2 R2.5；不捕获 console——打印归消费方）----
console.log('R2.5 平凡声明经济门禁')
{
  // 平凡 → warnings 恰一条，且文本逐字等于导出常量（两落点共用：dry-run 判读行取同一原料）。
  const trivial = { runId: 'r', steps: [{ stepId: 'a', prompt: 'x', deps: [] }] }
  const rTrivial = validateDeclaration(trivial)
  assert.equal(rTrivial.ok, true, '平凡声明本身合法')
  assert.equal(rTrivial.warnings.length, 1, '平凡 → warnings 恰一条')
  assert.equal(rTrivial.warnings[0], TRIVIAL_DECLARATION_WARNING, '警告语逐字 = TRIVIAL_DECLARATION_WARNING')
  assert.ok(rTrivial.warnings[0].includes('单步直线任务建议直接 driver 派发') && rTrivial.warnings[0].includes('若确需 hole/escalation/门禁可忽略本警告'), '警告语含建议与豁免出口两段')
  // 抑制元五件任一在场（或多步）→ warnings 空：
  assert.deepEqual(validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'x', deps: [] }, { stepId: 'b', prompt: 'y', deps: ['a'] }] }).warnings, [], '多步 → 空')
  assert.deepEqual(validateDeclaration({ runId: 'r', steps: [{ stepId: 's', prompt: 'x', deps: ['p'] }, { stepId: 'p', prompt: 'y', deps: [] }] }).warnings, [], '有 deps → 空')
  assert.deepEqual(validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'x', deps: [], schema: { type: 'object' } }] }).warnings, [], '有 schema → 空')
  assert.deepEqual(validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'x', deps: [], outputs: ['/tmp/x'] }] }).warnings, [], '有 outputs → 空')
  assert.deepEqual(validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'x', deps: [], run_if: 'a:done' }] }).warnings, [], '有 run_if → 空')
  // E1.1 合入窗：第六抑制元「有 answer_schema」→ 空（合法单步 escalation 不吃经济门禁误警）。
  assert.deepEqual(validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: 'x', deps: [], answer_schema: { type: 'object' } }] }).warnings, [], '有 answer_schema → 空（E1.1 第六抑制元）')
  // timeoutMs/maxAttempts（与 agent/model/metadata/description 纯标注）不抑制——平凡照警。
  const withBudgets = { runId: 'r', steps: [{ stepId: 'a', prompt: 'x', deps: [], timeoutMs: 5000, maxAttempts: 2 }] }
  assert.equal(validateDeclaration(withBudgets).warnings.length, 1, 'timeoutMs/maxAttempts 不抑制（ask 路径同样吃预算）')
  const withLabels = { runId: 'r', description: '单步', steps: [{ stepId: 'a', prompt: 'x', deps: [], agent: 'reeve-critic', metadata: { k: 'v' } }] }
  assert.equal(validateDeclaration(withLabels).warnings.length, 1, 'agent/model/metadata/description 纯标注不抑制')
  // 不通过只给 errors（advisory 只在校验通过时判读）；返回形状恒带 warnings 键（{ok,errors} 既有消费方零破坏）。
  const invalid = validateDeclaration({ runId: 'r', steps: [{ stepId: 'a', prompt: '', deps: [] }] })
  assert.equal(invalid.ok, false, '不合法声明照旧 not-ok')
  assert.deepEqual(invalid.warnings, [], '不通过 → warnings 空（advisory 只在通过时判读）')
  assert.deepEqual(validateDeclaration('garbage').warnings, [], '垃圾输入 warnings 恒为数组（形状良好）')
  // validateStep（ask 单步路径）不警：返回形状不变、零 warnings 键。
  const stepVerdict = validateStep({ stepId: 'a', prompt: 'x', deps: [] })
  assert.equal(stepVerdict.warnings, undefined, 'validateStep 不带 warnings（单步是 ask 常态，必不警）')
  ok('R2.5 经济门禁：平凡恰一条（逐字常量）/抑制元六件+多步→空（第六件 answer_schema 随 E1.1）/预算与纯标注不抑制/不通过只给 errors/validateStep 不警')
}

// ---- D1.1 dry-run 干跑预览 CLI（批次 C；蓝图 §2 D1.1 + R2.5 落点2；io 注入直测 + 真 spawn 抽查）----
console.log('D1.1 dry-run CLI')
{
  // io 注入直测（不走 console、不碰真实 stdout——§6 注入纪律；真 spawn 只抽查 INVOKED_AS_CLI 守卫）。
  const runCli = (argv) => {
    let out = ''
    let errText = ''
    const code = dryRunCli(argv, { out: { write: (s) => { out += s } }, err: { write: (s) => { errText += s } } })
    return { code, out, err: errText }
  }
  const dir = mkdtempSync(join(tmpdir(), 'reeve-d1.1-dryrun-'))
  const writeFixture = (name, value) => {
    const path = join(dir, name)
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value), 'utf8')
    return path
  }
  // v2 journal 夹具：done 迁移链（含可选 output payload）。
  const doneEntry = (output) => ({
    state: 'done',
    attempts: 1,
    history: [
      { from: null, to: 'declared', at: 1 },
      { from: 'declared', to: 'dispatching', at: 2 },
      { from: 'dispatching', to: 'running', at: 3 },
      { from: 'running', to: 'done', at: 4, ...(output !== undefined ? { payload: { output } } : {}) },
    ],
  })
  const journalRecord = (runId, steps) => ({ version: 2, runId, updatedAt: 1, steps, engineSessions: [], events: [] })
  const lines = (out) => out.split('\n').filter((l) => l.length > 0)

  // 1) 平凡声明：规模行四数 + 判读行（R2.5 落点2 钉死文案）+ advisory 载 TRIVIAL 常量（第二个打印点）。
  const trivialPath = writeFixture('trivial.json', { runId: 'run-dryrun', steps: [{ stepId: 'only', prompt: '单步直派。', deps: [] }] })
  const trivialRun = runCli(['--dry-run', trivialPath])
  assert.equal(trivialRun.code, 0, '平凡声明 → 报告产出（advisory 不是错误）')
  const trivialLines = lines(trivialRun.out)
  assert.equal(trivialLines[0], '规模：1 步 · 最大深度 1 · 分支 0 处 · 数据面引用 0 处', '首行规模判读行（R2.5 落点2 逐字）')
  assert.ok(trivialLines[1].startsWith('判读：直线单步：建议不起 run，直接派发'), '平凡 → 判读行钉死文案')
  assert.ok(trivialLines[1].includes(TRIVIAL_DECLARATION_WARNING), '判读行载 warnings 原料（R2.5 落点1 第二打印点）')
  assert.ok(trivialLines.some((l) => l === 'advisory：（无）'), '可跳闭包引用 advisory 段无物时如实报（无）')
  // E1.1 第六抑制元：带 answer_schema 的单步 → 编排形状合理（不误警）。
  const askRun = runCli(['--dry-run', writeFixture('ask.json', { runId: 'run-dryrun', steps: [{ stepId: 'ask1', prompt: '问句步', deps: [], answer_schema: { type: 'object' } }] })])
  assert.equal(askRun.code, 0, 'answer_schema 单步合法')
  assert.equal(lines(askRun.out)[1], '判读：编排形状合理', '第六抑制元在场 → 非平凡判读')

  // 2) 规模行形状数：fan-out（s 被 2 步依赖）+ fan-in（j 依赖 2 步）各计一处，深度 = 最长链层数。
  const shapeRun = runCli(['--dry-run', writeFixture('shape.json', {
    runId: 'run-dryrun',
    steps: [
      { stepId: 's', prompt: '源', deps: [] },
      { stepId: 'a', prompt: '左', deps: ['s'] },
      { stepId: 'b', prompt: '右', deps: ['s'] },
      { stepId: 'j', prompt: '汇', deps: ['a', 'b'] },
    ],
  })])
  assert.equal(lines(shapeRun.out)[0], '规模：4 步 · 最大深度 3 · 分支 2 处 · 数据面引用 0 处', 'fan-out + fan-in 各计一处，D=最长链 3 层')

  // 3) journal 回放：renderPrompt 复用——注入字节 = stringify 口径；默认 stdout 不含注入全文（stdout 纪律）。
  const output = { note: 'D1.1 上游产出样例文本', count: 2 }
  const replayDecl = writeFixture('replay.json', {
    runId: 'run-dryrun',
    steps: [
      { stepId: 'src', prompt: '产出源', deps: [], schema: { type: 'object' } },
      { stepId: 'sink', prompt: '收到：{{outputs.src}}', deps: ['src'] },
    ],
  })
  const replayJournal = writeFixture('replay.journal.json', journalRecord('run-dryrun', { src: doneEntry(output) }))
  const expectedBytes = Buffer.byteLength(JSON.stringify(output), 'utf8')
  const replayRun = runCli(['--dry-run', replayDecl, '--journal', replayJournal])
  assert.equal(replayRun.code, 0, '回放报告产出')
  assert.ok(replayRun.out.includes(`注入段 ${expectedBytes} 字节 · 32KiB 判定 PASS（${expectedBytes} ≤ 32768）`), '注入段字节数 + 32KiB 判定（renderPrompt 同一口径）')
  assert.ok(replayRun.out.includes('求值 可渲染'), '上游 done → 可渲染')
  assert.ok(!replayRun.out.includes('D1.1 上游产出样例文本'), 'stdout 纪律：默认不落注入全文（上游产出不进 stdout）')
  const fullRun = runCli(['--dry-run', replayDecl, '--journal', replayJournal, '--full'])
  assert.ok(fullRun.out.includes('含上游数据'), '--full 横幅标注含上游数据')
  assert.ok(fullRun.out.includes('--- full-prompt begin: sink ---'), '--full 渲染块 begin 标记')
  assert.ok(fullRun.out.includes(JSON.stringify(output)), '--full 才落注入全文')

  // 4) 32KiB FAIL：超限 → FAIL 判定 + injection-over-limit 不可渲染（运行期步 failed 不可重试）。
  const bigOutput = { blob: 'x'.repeat(40000) }
  const overJournal = writeFixture('over.journal.json', journalRecord('run-dryrun', { src: doneEntry(bigOutput) }))
  const overRun = runCli(['--dry-run', replayDecl, '--journal', overJournal, '--full'])
  assert.equal(overRun.code, 0, '超限是如实报不是工具失败')
  assert.ok(overRun.out.includes('32KiB 判定 FAIL'), '超限 FAIL 判定行')
  assert.ok(overRun.out.includes('injection-over-limit'), '超限如实报 reason')
  assert.ok(!overRun.out.includes('--- full-prompt begin: sink ---'), '超限步 --full 无渲染块（不可渲染不假装）')

  // 5) 求值表三降级：dead（failed/superseded/skipped）→ 不可渲染；未终态 → 取决于运行时；
  //    done 但无 output payload → missing-output 如实报。
  const multiDecl = writeFixture('multi.json', {
    runId: 'run-dryrun',
    steps: [
      { stepId: 'd', prompt: '死上游', deps: [], schema: { type: 'object' } },
      { stepId: 'u', prompt: '活上游', deps: [], schema: { type: 'object' } },
      { stepId: 'n', prompt: '无产上游', deps: [], schema: { type: 'object' } },
      { stepId: 'sinkDead', prompt: '{{outputs.d}}', deps: ['d'] },
      { stepId: 'sinkUndecided', prompt: '{{outputs.u}}', deps: ['u'] },
      { stepId: 'sinkNoOutput', prompt: '{{outputs.n}}', deps: ['n'] },
    ],
  })
  const failEntry = (state) => ({ state, attempts: 1, history: [{ from: null, to: 'declared', at: 1 }, { from: 'declared', to: 'dispatching', at: 2 }, { from: 'dispatching', to: 'running', at: 3 }, { from: 'running', to: state, at: 4 }] })
  const multiJournal = writeFixture('multi.journal.json', journalRecord('run-dryrun', {
    d: failEntry('failed'),
    u: { state: 'running', attempts: 1, history: [{ from: null, to: 'declared', at: 1 }, { from: 'declared', to: 'dispatching', at: 2 }, { from: 'dispatching', to: 'running', at: 3 }] },
    n: doneEntry(undefined),
  }))
  const multiRun = runCli(['--dry-run', multiDecl, '--journal', multiJournal])
  assert.equal(multiRun.code, 0, '降级是如实报不是工具失败')
  assert.ok(multiRun.out.includes('求值 不可渲染——上游无产出："d"（journal failed）'), 'dead 上游 → 不可渲染如实报')
  assert.ok(multiRun.out.includes('求值 取决于运行时'), '未终态上游 → 取决于运行时')
  assert.ok(multiRun.out.includes('无产出记录'), 'done 无 output → missing-output 如实报')

  // 6) journal torn 三态 + 只读：报 torn（reason）+ 求值降级 + 不消费半截数据（撕裂件里截剩的
  //    上游文本不出现在 stdout——--full 也不出现）+ EXIT=0 不 crash。
  const tornRawFull = JSON.stringify(journalRecord('run-dryrun', { src: doneEntry(output) }))
  const tornRaw = tornRawFull.slice(0, tornRawFull.length - 8) // 撕裂 JSON（mid 形态：截尾 8 字符，output 文本仍在截剩段内）
  assert.ok(tornRaw.includes('D1.1 上游产出样例文本'), '撕裂夹具确实含半截数据（前置自证）')
  const tornRun = runCli(['--dry-run', replayDecl, '--journal', writeFixture('torn.json', tornRaw), '--full'])
  assert.equal(tornRun.code, 0, 'torn → 不 crash')
  assert.ok(tornRun.out.includes('journal torn（unparseable）'), '报 torn（reason）')
  assert.ok(tornRun.out.includes('求值 取决于运行时（journal torn'), '求值表降级')
  assert.ok(!tornRun.out.includes('D1.1 上游产出样例文本'), '不消费半截数据（--full 也不落）')
  assert.ok(tornRun.out.includes('--- full-prompt skip: sink'), 'torn 步 --full 无渲染块')
  const shapeRun2 = runCli(['--dry-run', replayDecl, '--journal', writeFixture('bad-shape.json', { runId: 'run-dryrun' })])
  assert.ok(shapeRun2.out.includes('journal torn（shape-invalid）'), '形状坏 → torn（shape-invalid）')
  const mismatchJournal = writeFixture('mismatch.journal.json', journalRecord('run-other', { src: doneEntry(output) }))
  const mismatchRun = runCli(['--dry-run', replayDecl, '--journal', mismatchJournal])
  assert.ok(mismatchRun.out.includes('journal torn（run-mismatch）'), 'runId 不符 → torn（run-mismatch）')
  assert.equal(runCli(['--dry-run', replayDecl, '--journal', join(dir, 'absent.json')]).code, 1, '--journal 文件不存在 → 用法错 1（不按 torn 降级）')

  // 7) 只读纪律：CLI 跑过之后 journal 与声明文件字节分毫未动（零写入面；v1 旧形状也不升戳）。
  const before = readFileSync(replayJournal, 'utf8')
  runCli(['--dry-run', replayDecl, '--journal', replayJournal])
  assert.equal(readFileSync(replayJournal, 'utf8'), before, 'journal 字节分毫未动（零写入）')

  // 8) 可跳闭包引用 → advisory 非错误（R2.3-13）：三条显式可跳路径各自点名；干净链不警。
  const advDecl = writeFixture('adv.json', {
    runId: 'run-dryrun',
    steps: [
      { stepId: 'base', prompt: '基座', deps: [] },
      { stepId: 'g', prompt: '门步', deps: ['base'], run_if: 'base:failed', schema: { type: 'object' } },
      { stepId: 'mid', prompt: '中间', deps: ['g'], schema: { type: 'object' } },
      { stepId: 'consumer', prompt: '用：{{outputs.mid}}', deps: ['mid'] },
      { stepId: 'gSink', prompt: '用：{{outputs.g}}', deps: ['g'] },
      { stepId: 'srcAny', prompt: '任意档上游', deps: ['base'], trigger_rule: 'any-succeeded', schema: { type: 'object' } },
      { stepId: 'anySink', prompt: '用：{{outputs.srcAny}}', deps: ['srcAny'] },
    ],
  })
  const advRun = runCli(['--dry-run', advDecl])
  assert.equal(advRun.code, 0, '可跳闭包引用是 advisory 不是编译错（引用三查不新增可跳禁引用错）')
  assert.ok(advRun.out.includes('引用 "mid"——显式可跳路径（deps 闭包含 run_if 步 "g"'), '闭包含 run_if → 级联可跳 advisory')
  assert.ok(advRun.out.includes('引用 "g"——显式可跳路径（自带 run_if'), '自带 run_if → 自跳 advisory')
  assert.ok(advRun.out.includes('引用 "srcAny"——显式可跳路径（trigger_rule any-succeeded'), 'any-succeeded 全失败档 advisory（判据在被引用步）')
  assert.ok(!advRun.out.includes('编译不过'), 'advisory 不阻断')
  const cleanRun = runCli(['--dry-run', writeFixture('clean.json', {
    runId: 'run-dryrun',
    steps: [
      { stepId: 'p', prompt: '前', deps: [], schema: { type: 'object' } },
      { stepId: 'q', prompt: '用：{{outputs.p}}', deps: ['p'] },
    ],
  })])
  assert.ok(cleanRun.out.includes('advisory：（无）'), '干净引用链零 advisory（基线失败风险不警——outputs-missing 语义既有）')

  // 9) 退出码面：编译不过 → 2（errors 全列 stderr）；用法错 → 1（usage 含「含上游数据」标注）。
  const garbageRun = runCli(['--dry-run', writeFixture('garbage.json', { steps: 42 })])
  assert.equal(garbageRun.code, 2, '编译不过 → 2')
  assert.ok(garbageRun.err.includes('编译不过') && garbageRun.err.includes('runId'), 'errors 全列 stderr')
  assert.equal(garbageRun.out, '', '编译不过不产报告骨架（stdout 干净）')
  const usageRun = runCli([])
  assert.equal(usageRun.code, 1, '无参 → 用法错 1')
  assert.ok(usageRun.err.includes('含上游数据'), 'usage 标注「含上游数据」（--full 纪律）')
  assert.ok(usageRun.err.includes('--journal'), 'usage 含 --journal 面')
  assert.equal(runCli(['--dry-run', trivialPath, '--wat']).code, 1, '未知旗标 → 1')
  assert.equal(runCli(['--dry-run', trivialPath, '--journal']).code, 1, '--journal 缺值 → 1')
  assert.equal(runCli(['--dry-run', trivialPath, 'extra.json']).code, 1, '多余位置参数 → 1')
  assert.equal(runCli(['--dry-run', join(dir, 'no-such-decl.json')]).code, 1, '声明文件不存在 → 1')

  // 10) 真 spawn 抽查：INVOKED_AS_CLI 守卫成立（退出码出得来）；本文件 import 不触发（能跑到这里即是证）。
  const cliPath = fileURLToPath(new URL('../src/engine/declaration.js', import.meta.url))
  const spawned = spawnSync(process.execPath, [cliPath, '--dry-run', trivialPath], { encoding: 'utf8' })
  assert.equal(spawned.status, 0, '真 CLI：node declaration.js --dry-run <declPath> → 0')
  assert.ok(spawned.stdout.startsWith('规模：1 步'), '真 CLI stdout 首行规模判读行')

  rmSync(dir, { recursive: true, force: true })
  ok('D1.1 dry-run CLI：规模判读行/判读两态（第六抑制元）/renderPrompt 复用回放（字节数+32KiB PASS）/超限 FAIL/torn 三态+不消费半截数据+只读/求值三降级/可跳闭包 advisory 非错误/退出码 0-1-2/真 spawn 守卫')
}

console.log(`\n引擎声明校验测试（T3.1）：${passed} 项全过`)
