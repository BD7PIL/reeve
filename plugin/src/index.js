// REEVE 0.5.0 —— 内容+门禁插件入口（opencode v2）。
//
// 装配层只做两件事（0.5.0 裁定，plan §1.2）：
//   ① 注册：4 个人格（foreman 主位 + critic/advisor 编排向 subagent + reviewer 自
//      0.6.0 起 mode:all 前台可选）与 1 个 skill（review，64 份 rubric），全部从
//      插件包注入（register.js）；subagent 名册补进 `subagent` 工具描述（roster.js）。
//   ② plan-gate 挂载（plan-gate.js）：execute.before 拦 exec 类工具 + dispatch-review
//      观测、execute.after 采集评审判决。激活 = options.planGate.enabled === true
//      （缺省 dormant：一个字节不记、一个调用不拦）。
//
// **§1.14 适配器约定（2026-12-21 K1 实测发现，E9）**：opencode 2.6.x 的 JS 钩子失败
// 通道 = promise rejection（引擎适配层 `Effect.tryPromise` 只捕 reject，返回值被
// `.then(() => {})` 丢弃）。plan-gate 的 `before` 按 ES 惯例**返回**错误对象——装配层
// 必须把返回的 Error 转为 **throw**，否则 deny 判决静默失效、工具照跑。fail-closed：
// 未知错误一律转为 deny 抛出。
//
// 铁律：**本插件绝不写 `agents.*.model`** —— 那是与宿主面板抢配置
// （openchamber#3881：面板保存 agent 会静默压掉预设）。模型选择属于宿主配置层。

import { createPlanGate } from './plan-gate.js'
import { loadAgents, loadSkills } from './register.js'
import { SUBAGENT_ROSTER, withRoster } from './roster.js'

const SUBAGENT_TOOL = 'subagent'
const PLUGIN_ID = 'reeve'

function makeLogger() {
  return {
    debug: (msg) => {
      // 走 stderr；`opencode run --print-logs`（配合 --standalone）能看到
      console.error(`[reeve] ${String(msg)}`)
    },
    warn: (msg) => {
      console.error(`⚠️  [reeve] ${String(msg)}`)
    },
  }
}

export default {
  id: PLUGIN_ID,

  async setup(ctx) {
    const logger = makeLogger()
    const options = ctx.options ?? {}

    // ---- ① 注册：人格 + skill（配置优先，只补缺） ----
    const registeredAgents = []
    const registeredSkills = []
    try {
      const bundledAgents = await loadAgents()
      const bundledSkills = await loadSkills()
      await ctx.agent.transform((editor) => {
        for (const info of bundledAgents) {
          if (editor.get(info.id)) continue // 配置优先
          editor.update(info.id, (agent) => {
            Object.assign(agent, info)
          })
        }
      })
      await ctx.skill.transform((editor) => {
        for (const skill of bundledSkills) {
          if (editor.get(skill.id)) continue
          editor.add(skill)
        }
      })
      registeredAgents.push(...bundledAgents.map((a) => a.id))
      registeredSkills.push(...bundledSkills.map((s) => s.id))
      logger.debug(`注册：agent ${registeredAgents.length} 个、skill ${registeredSkills.length} 个（配置里已有的不动）`)
    } catch (err) {
      logger.warn(`注册失败（忽略，不影响门禁）：${String(err)}`)
    }

    // ---- 名册补进 `subagent` 工具描述（人看不见，模型看得见） ----
    //
    // 三域同挂（0.5.2）：opencode 2.6.x 的请求钩子按域分表（key=(domain,name)），
    // 主请求触发 `session.context` 域，压缩请求触发 `session.compaction` 域——
    // 只挂 context 时，压缩请求的 tools 段没有名册后缀，与 primary 已缓存的
    // 前缀在 tools 段断裂（工具定义属于前缀；实测压缩摘要调用 cacheRead=0%）。
    // 对齐上游内置件的三域同挂实践（context + compaction + generate）；
    // withRoster 幂等，重复触发安全。
    let rosterLogged = false
    const injectRoster = async (event) => {
      try {
        const tool = event?.tools?.[SUBAGENT_TOOL]
        if (!tool) return
        const before = tool.description
        tool.description = withRoster(before)
        if (tool.description !== before && !rosterLogged) {
          rosterLogged = true
          logger.debug(`名册已注入 subagent 工具描述（${SUBAGENT_ROSTER.length} 个）`)
        }
      } catch {
        /* 描述补不上不影响任何一次真实调用 */
      }
    }
    await ctx.session.hook('context', injectRoster)
    await ctx.session.hook('compaction', injectRoster)
    await ctx.session.hook('generate', injectRoster)

    // ---- ② plan-gate（项目级 opt-in；缺省 dormant） ----
    const planGate = createPlanGate({
      options: options.planGate ?? null,
      ledger: null, // 0.5.0 无台账：所有会话按根会话判别（gate 的激活域由 store 存在性决定）
      logger,
      directory: process.cwd(),
    })
    if (!planGate.enabled) {
      logger.debug('plan-gate dormant（options.planGate.enabled !== true）：不挂任何钩子')
    } else {
      const rejectOrPass = async (event) => {
        try {
          const out = await planGate.before(event)
          if (out instanceof Error) throw out // §1.14：返回的 Error 必须转为 throw 才能拒绝调用
          return out
        } catch (error) {
          if (error?.planGate) throw error
          logger.debug(`plan-gate unknown error; fail-closed: ${String(error).slice(0, 200)}`)
          const fc = new Error('PLAN-GATE DENY: plan-gate internal error; the guarded action is blocked (fail-closed)')
          fc.planGate = { decision: 'deny', reason: 'internal error' }
          throw fc
        }
      }
      await ctx.tool.hook('execute.before', async (event) => rejectOrPass(event))
      // execute.after：采集评审判决（永不失败、永不拦——失败通道只属于 execute.before）
      await ctx.tool.hook('execute.after', async (event) => {
        try {
          await planGate.after(event)
        } catch {
          /* 采集未知错误 → 不落任何记录（往"无判决"方向收敛），绝不抛 */
        }
      })
      logger.debug(
        `[reeve][plan-gate] 已启用：拦 [${planGate.matchers.join('/')}]，评审 [${planGate.reviewers.join('/')}]，` +
          `store ${planGate.storeDir}，artifact 缺省 ${planGate.defaultPlanPath}`,
      )
    }

    return {
      agents: registeredAgents,
      skills: registeredSkills,
      planGate: planGate.enabled,
    }
  },
}
