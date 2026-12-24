#!/usr/bin/env node
// 插件覆盖率的两步式跑法（test:coverage 的实现；产物与旧单步 c8 包 npm test 完全同形：
// plugin/coverage/coverage-summary.json + 文本表）。
//
// 为什么不再用 `c8 ... npm test` 单步（2026-11-26 批次 D 门禁红的实证）：
//   1. c8 包装进程在 Windows 上改变了子进程树的时刻结构，wiring.mjs 的快照 rename 撞上
//      句柄占用（EPERM）→ 5s 窗口内快照没跟上 → 断言红 → 测试链在 engine 套件**之前**中断
//      → summary 里整段引擎覆盖缺失（scheduler.js 直接 MISSING，global 假跌到 61%）。
//   2. 显式两步没有这些问题：① `NODE_V8_COVERAGE=<临时目录> npm test`（链条 exit 0，
//      52 份 profile 全部落盘——env 经 npm → cmd → node 逐级继承实测无损失）；
//     ② `c8 report --temp-directory=<同一目录>` 只做合并出报告。
// 测试失败（步骤①非零退出）时如实以测试的退出码退出，不生成遮掩失败的 summary；
// 临时 profile 目录无论如何都清掉。
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugin')
const win = process.platform === 'win32'

const temp = mkdtempSync(join(tmpdir(), 'reeve-cov-'))
process.env.NODE_V8_COVERAGE = temp
try {
  const test = spawnSync('npm', ['test'], { cwd: pluginDir, stdio: 'inherit', shell: win })
  if (test.status !== 0) {
    process.exit(test.status ?? 1)
  }
  // excludes/reporters/产物路径与旧单步完全一致（check:coverage 的读数口径不变）。
  const report = spawnSync(
    'npx',
    [
      'c8', 'report',
      '--temp-directory', temp,
      '--reporter', 'text',
      '--reporter', 'json-summary',
      '--reports-dir', 'coverage',
      '--exclude', 'test/**',
      '--exclude', 'bench.mjs',
    ],
    { cwd: pluginDir, stdio: 'inherit', shell: win },
  )
  process.exit(report.status ?? 1)
} finally {
  try {
    rmSync(temp, { recursive: true, force: true })
  } catch {
    /* 清理失败不掩盖主流程结果 */
  }
}
