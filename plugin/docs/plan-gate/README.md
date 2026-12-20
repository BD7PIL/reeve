# plan-gate（P1 ZCode 适配器）

> **0.5.0 起退役**：reeve 0.5.0 起不再带 ZCode 适配器五件（`capture-pending.mjs` /
> `capture-verdict.mjs` / `gate-exit-plan.mjs` / `gate-cli.mjs` / `hook-lib.mjs`）及
> `config-hooks.fragment.json`。reeve 侧的 plan-gate 改为引擎插件适配层
> （reeve 仓 `plugin/src/plan-gate.js`：四 transition 映射到 execute.before/after 引擎挂点，
> 人工解锁走 `overrideSession()`——无 hook 薄壳、无人工 CLI、无 hooks 配置块）。
> 本文整体保留作 P1 ZCode 适配器的规格与部署实录，正文按退役时形态原样收录；
> 核心层（[SPEC.md](SPEC.md) + [gate-core.mjs](gate-core.mjs)）不受影响，仍为权威语义。

门禁循环：**裁判可以是模型，判决执行必须是代码**。评审（critic）的判决经 hook 观测落 store，
`ExitPlanMode` 交接触发 gate-check：判决绑盘上方案文件字节哈希（D1），改过方案、没评审过、
轮次耗尽都拦；唯一解锁 = 人工 override。

- **语义单源**：[SPEC.md](SPEC.md)（核心层，宿主无关）+ reeve 仓
  `plugin/test/fixtures/decision-matrix.json`（权威决策矩阵，SPEC 头部 pin 其 sha256）。
- **核心**：[gate-core.mjs](gate-core.mjs)（纯函数，零 IO）。
- **适配器**：三个 hook 薄壳 + 人工 CLI + [hook-lib.mjs](hook-lib.mjs)（本目录，宿主词只在此层）。

## 文件

| 文件 | 是什么 |
| --- | --- |
| `capture-pending.mjs` | PreToolUse(Agent) 薄壳：识别评审派发（字段容错 `subagent_type ?? agent ?? input.agent`），按 `sessionId:toolCallId` 记当时盘上方案哈希为 pending（D2，TTL 30min），并原子补写派发 prompt 哈希 `promptHash`（结算侧退化配对键） |
| `capture-verdict.mjs` | **Stop 结算薄壳**（F9 通道变更：PostToolUse 平台不触发）：先查 store.pending（空则 exit 0 不读 transcript），再解析 transcript 的 critic 记录按 D2 键逐个配对（主路径调用 id 命中；退化 prompt 哈希命中），逐条走 `observeVerdict`（SPEC §4 双通道解析、D3 机制原样）；结算末清删未配对孤儿 + 跨会话按 updatedAt 整体过期；只采集、永不请求续接 |
| `gate-exit-plan.mjs` | PreToolUse(ExitPlanMode) 薄壳：只拦根会话（`parentToolCallId`/`agentType`/`agentId`/`sess_subagent_*` 形态判别，子会话直接放行）；对 planPath 现值重哈希 → `decide()` → allow exit 0 / deny·escalate exit 2 + ASCII 文案 |
| `gate-cli.mjs` | 人工解锁：`node gate-cli.mjs override --session <id> --decision pass\|reject [--plan <路径>]`，reason=human-override，rounds 归零，torn/缺失 store 唯一合法重建者 |
| `hook-lib.mjs` | 适配器公共库：stdin JSON 读取、容错字段表、store IO（tmp+rename）、transcript 容错解析（`criticCandidatesFromTranscript`）、fail-closed 出口 |
| `config-hooks.fragment.json` | hooks 配置块片段（部署源，见下；capture-verdict 挂 Stop、无 matcher） |
| `tests/core.test.mjs` | 核心表驱动测试（矩阵逐行 + 端到端回路，46 项） |
| `tests/regression.run.mjs` | 一键回归（14 场景，全合成 + 真实录制重放，见下） |

store：`~/.zcode/plan-gate/<rootSessionId>.json`（schema 见 SPEC §6），根目录可用
`ZCODE_PLAN_GATE_HOME` 覆盖（测试隔离硬要求，回归 harness 即靠它）。

其他环境变量：`ZCODE_PLAN_GATE_PLAN_PATH`（钉死方案文件路径；缺省约定 = 项目根 `PLAN.md`，
也可 payload.cwd 推导）、`ZCODE_PLAN_GATE_REVIEWERS`（逗号分隔，缺省 `critic`）。

## ⚠ 部署 —— 按计划「暂不部署」

**部署路径策略按 P0#8 探针结论定，暂不部署。** process 型钩子的 `args` 不经 shell、
Windows 不展开参数内变量（`%USERPROFILE%` 等），模板变量白名单也未含它——三个脚本路径
只能按机器写绝对路径（正斜杠），是否可换变量形式待 P0#8 实测。

OpenCodeConfig 仓内**没有**管理 `~/.zcode/cli/config.json` 的源文件（2026-11-21 全仓
Glob/Grep 核实：本仓软链管理的是 `~/.config/opencode/*`；`.zcode/` 下只有
`sync-agents.cmd`/`sync-skills.cmd` 复制流，真实 `~/.zcode/cli/config.json` 现只有
plugins 块）→ 按计划落 fragment：[config-hooks.fragment.json](config-hooks.fragment.json)。

装法（二选一）：

1. **workspace 级（计划推荐的激活域 = 项目级 opt-in）**：把 fragment 的 `hooks` 块放进
   `<项目>/.zcode/config.json` 顶层。无钩子的项目零影响（天然 dormant），旧会话不被拦。
2. **用户级**：把 `hooks` 块合并进 `~/.zcode/cli/config.json` 顶层。**计划明示用户域不装**。

要点：`hooks.enabled: true` 必须显式（配置钩子默认禁用，diagnosing-hooks SKILL §2）；
matcher 是大小写敏感正则（`Agent|Task` 因别名，`ExitPlanMode` 精确名）；**Stop 钩子不写
matcher**（该事件无工具名，省略即全匹配）；`type:"process"`
只收 `command`/`args`/`timeoutMs`/`statusMessage`；`node` 用裸名（PATH 解析）。

## Stop 通道与 transcript 形状核验（2026-11-22 前置核验，F9 通道变更依据）

**PostToolUse 平台不触发**（探针 2026-11-21：全程零记录，含插件钩子；两份日志 PostToolUse
零行）→ capture-verdict 改挂 **Stop** 结算。挂点源码核验（本机 ZCode 源 checkout
`Temp/goal-research/zcode`，commit fec97590，sync 自 ZCode source v3.18.2；与探针
captures.jsonl 的 stdin 字段形状逐字段吻合）：

- 结算负载（`packages/contracts/src/hooks/index.ts:147-153` StopHookInput）只带
  `sessionId`/`responsePreview`/`responseText`/`stopHookActive`/`toolCallCount`——**无任何
  工具调用记录字段**。
- transcript.jsonl 写入器（`packages/core/src/hooks/configured-runner-input.ts:142-159`
  formatTranscript）：结算事件**只写一行**根会话最终散文
  `{"message":{"content":[{"text":<responseText>,"type":"text"}],"role":"assistant"}}`；
  PreToolUse/PostToolUse 等事件写空文件；hook 跑完 `rm -rf` 整个临时目录（:25,64-66——探针
  的 `zcode-hook-*` Temp 目录因此全部消失，未存档）。
- **核验结论（细则「退化」路径生效）**：transcript 中不存在 critic 记录——toolCallId 与
  result 全文都不可提取 → 按计划退化 **prompt 哈希配对**（capture-pending 记
  `pending.promptHash`，capture-verdict 对无调用 id 的记录按 prompt 哈希配对，SPEC §5 D2
  补充②）。且在该平台版本上**判决文本源同样缺失**：结算负载与 transcript 都不含 critic
  的 result → 配对不成立 → 不落判决 → gate 按「无判决 deny」收敛（fail-closed 正确方向），
  唯一解锁 = 人工 override。解析器按容错形状前向兼容：平台未来把工具记录写进 transcript
  （如会话库投影形状 `parts[].{toolCallId, toolName, input, output}`）即自动恢复主路径。
- 防自报：根会话最终散文**永远不是判决源**（SPEC §2 被评审方不得自报）——transcript 行文本
  只有在携带 critic 识别特征（类型 ∈ 评审名单 ∨ 调用 id 命中 pending ∨ prompt 哈希命中）
  时才进入判决解析；一行散文形状零候选。回归场景 `stop channel edges` 用嵌了完整 pass 判决
  的散文夹具钉死此立场。
- 单次结算候选上限 64、节点深度限 6（防病态/巨型 transcript）；torn 行跳过。

## 已知边界（防漂移口径，逐条有出处）

- **防漂移不防对抗**：门禁目标是防意外漂移，不假设被蓄意对抗。store 是本机明文 JSON，
  伪造 store = 改判决（签名/HMAC 留 v2 按需）。
- **崩溃方向待 P0#5 实测定论**：薄壳设计为未知错误一律 exit 2（fail-closed，宁可错拦）；
  但 7 天运行日志证明钩子 `outcome:failed` 后工具照常执行（1,893/1,894 条 PreToolUse
  failed → `tool.call.started`），且日志不含钩子进程 exit code——exit 1 放行、exit 2 真拦
  与否，需探针 5/6 故意失败实测。若 exit 2 不真拦，门禁退化为「记分 + 文案提醒」而非硬拦。
- **Stop 退路已启用、强度受平台现实约束**：capture-verdict 已改挂 Stop 结算（F9）；但
  当前平台版本的 Stop 负载与 transcript 不含 critic result（见上节核验结论）→ 结算落不下
  判决 → gate 表现为「一律 deny（无判决可依）」+ 人工 override 解锁——fail-closed 正确
  方向，但会拦住正常退出 plan，直至平台把 PostToolUse 修活或把工具记录写进 Stop transcript。
- **verdict 经 Stop 结算，晚于同回合 gate-check 一拍**：判决在轮末结算才落 store，同回合内
  的 gate-check 看不到它——模型首次 ExitPlanMode 收 deny（「无判决可依」）、重试即过，
  **属设计而非 bug**（计划 0.3 细则④钉死此口径）。capture-verdict 在 Stop 上只采集、
  永不请求续接（stdout 恒空、观测路径恒 exit 0、`stop_hook_active` 不读不判）。
- **exit 2 的 reason 通道未证实**（P0#6）：当前 deny/escalate 文案走 stderr（ASCII），
  exit 2；模型实际收到什么（stdout JSON 键 / stderr）、中文编码往返均待实测。因此全部
  文案钉死 ASCII，换语言前必须实测编码往返（SPEC §9）。
- **payload 字段容错 + 真字段核验**：PreToolUse 真字段已核验（探针 P0#2：camel/snake 双份、
  `subagent_type` 在 `toolInput` 内）——容错表保留作防御（`hook-lib.mjs` 的
  `SESSION_KEYS`/`CALL_KEYS`/`REVIEWER_KEYS`/`RESULT_KEYS`/`PROMPT_KEYS`/`TRANSCRIPT_KEYS`）。
  派发 payload 不带评审类型时 capture-pending 不记账（探针时代 79 条派发 76 条无类型；
  真机已证实类型在 `toolInput.subagent_type`）→ gate 按无判决 deny，fail-closed 方向。
- **结算侧 result 形状容错**：capture-verdict 对判决文本做 string/array/object 钻取容错
  （`extractText`），截断文本会导致双通道解析失败 → rounds+1（D3 兜底，不误绑判决）。
- **cap 钉死默认 3**：SPEC §9「创建 store 时可改写」；本 P1 未开配置口（改默认 = 核心变更，
  走 SPEC §9 变更纪律：同步改 fixture + 重算哈希 + 两侧测试）。

## 停用与清理

- **停用**：`hooks.enabled: false` 或删掉对应钩子条目——按计划断言无需重启会话
  （配置钩子按触发读取；若实测发现需重启，以此为准更正 README）。
- **清理**：删 store 目录（`~/.zcode/plan-gate/`，或 `ZCODE_PLAN_GATE_HOME` 指向处）。
  旧 store 残留不会误拦——gate 只在钩子还在时装配。
- gate 拦下时模型会在 stderr 文案里看到人工解锁命令：
  `node "<本目录>/gate-cli.mjs" override --session <id> --decision pass|reject`。

## 一键回归

```bash
node D:/develop/agent-infra/AgentConfig/plan-gate/tests/regression.run.mjs   # 14 场景（全合成 + 真实录制重放）
node --test D:/develop/agent-infra/AgentConfig/plan-gate/tests/core.test.mjs # 核心 46 项
```

回归首步 = R2-1 共享规格校验：重算本机 reeve 仓 `plugin/test/fixtures/decision-matrix.json`
的 sha256 与 SPEC.md 头部 pin 比对，不一致即红（fixture 变了而 SPEC 没跟 = 规格漂移）。
harness 全程经 `ZCODE_PLAN_GATE_HOME` 把 store 指到临时目录，**绝不碰真实 `~/.zcode`**
（含防呆断言）；数据全合成，无模型、无真机。

## 手工清单（P1 收尾前必须真人做完）

### P0 真机探针 1–8（计划 P0 节，样本落 `D:\develop\OpenCodeConfig\fixtures\hook-payload\`，另录一套完整事件序列 `sequence-<日期>/`）

每个样本一个 `.json` 文件，信封格式（录完即被 `tests/regression.run.mjs` 末步「real-payload
replay」自动纳入，断言薄壳对真实字节只落 0/2 两出口；目录缺席时该步响亮 SKIP）：

```json
{"script": "pending|verdict|gate", "stdin": {"...原始捕获的 hook stdin 全文...": ""}, "note": "P0#2 capture <日期>"}
```

1. **PreToolUse(ExitPlanMode) payload**：input 有无 plan 全文；与盘上方案文件字节 diff
   （定 D1 哈希源；预期不等 → 哈希绑盘上文件）。
2. **Pre/PostToolUse(Agent)**：子代理字段真名与取值；result 是否截断；payload 是否带调用 id
   （D2 pending 键依赖）。装 `'cat > 文件'` 采集真实 stdin 全文。
3. **plan 模式派 subagent**：真实 plan 会话派一次 critic；不可派 → Stop 退路（提醒强度）。
4. **子会话 sessionId 归属**：子代理上下文的 hook stdin 里 sessionId 给哪个
   （独立 sess_subagent_* vs SendMessage resume 时用根会话 id——两种形态日志都有实证）。
5. **exit 1 崩溃语义**：故意失败的 PreToolUse 钩子，工具是否仍执行（定门禁失败方向）。
6. **exit 2 reason 通道与编码**：模型实际收到什么；中文是否乱码（定文案语言）。
7. **钩子成功日志事件名**：7 天日志 0 条成功记录；确认成功时 runner 是否写行、事件名。
8. **%USERPROFILE% 展开**：args 含变量的 process 钩子实测（定部署路径策略，解除「暂不部署」）。

### T1.4(b) 一次性人工里程碑（两条真会话）

临时仓库 + workspace 级 `.zcode/config.json`（隔离用户域）→
① 放行会话：派 critic → 双通道一致 pass → ExitPlanMode 放行；
② deny 会话：改盘上方案文件 → ExitPlanMode 被拦、文案可见。
转录 + 日志行归档 `D:\develop\OpenCodeConfig\evidence\p1\`。

### live sync（部署解除冻结后）

fragment `hooks` 块合入目标 config → 真会话核对三钩子触发（PreToolUse×2 + Stop）→ 用日志 grep 模板验收
（7 天日志实证过的模板，`LOG=~/.zcode/cli/log/zcode-$(date +%Y-%m-%d).jsonl`）：

```bash
grep -n '"event":"hook.run.failed"' "$LOG"                                   # ① 失败钩子（成功无行，见 P0#7）
grep -n '"event":"hook.run.failed"' "$LOG" | grep '"hookEventName":"PreToolUse"' | grep '"source":"plugin.video2code@'
grep -nE '"source":"plugin\.[A-Za-z0-9_-]+@[A-Za-z0-9_-]+\.[A-Za-z]+\.[0-9]+\.[0-9]+"' "$LOG"
grep -nE '"phase":"(session_start_hooks|user_prompt_hooks)"' "$LOG"          # ④ 成功钩子唯一痕迹 = 批次外沿
grep -n '"event":"hook.session_start_context.resolved"' "$LOG"
grep -n '"hookEventName":"PreToolUse"' "$LOG" -A2 | grep '"event":"tool.call.started"'  # ⑥ 失败后工具照跑
```

配置钩子的 `source` 形态与插件不同（非 `plugin.*`），验收时按实测取值补充本清单。

## 语义速查（详见 SPEC）

| gate-check 现象 | 结果 |
| --- | --- |
| 双通道一致 pass + 哈希匹配（rounds≥cap 也放行：收敛越过 cap） | allow |
| 哈希不匹配（判决后方案被改） | deny + 重审文案；rounds≥cap → escalate |
| 无记录 / store torn | deny（无记录不建 store；torn 原样保留） |
| 双通道不一致（任一极性） | 按 reject 落判决 |
| 坏 JSON / 单通道可解析 | rounds+1、pending 保留、重派恰一次；第二次 → escalate 交人 |
| reject 未到 cap / 到 cap | deny / escalate 交人文案 |
| 结算孤儿（transcript 无配对记录） | 观测忽略、pending 整体清删；gate 无判决 deny |
| pending 超 TTL（派发到结算跨 30min 窗） | 观测忽略、条目清除；gate 无判决 deny |
| 跨会话孤儿（他会话 updatedAt 超 30min） | 他会话 pending 整体清空、verdicts 保留 |
| transcript 缺席/不可读 | 结算中止、pending 存活至下一次结算 |
| 人工 override | 写 human-override verdict、rounds 归零；下一查按该判决 |
