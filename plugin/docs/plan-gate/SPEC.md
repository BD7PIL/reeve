# plan-gate 共享规格（核心层语义，宿主无关）

**权威 fixture 哈希 = 20f4ae0b93ae00ac75830fbdf80f99e7656f7c32565e10d3676a53f434b7522c**

> 该 sha256 由 node -e crypto 对 fixture 文件全文计算。权威决策矩阵的唯一落点 = reeve 仓
> `plugin/test/fixtures/decision-matrix.json`（路径钉死，R2-1）。**本文件只引用它，不复制它的任何行**；
> 任何行级语义分歧以 fixture 为唯一权威。一键回归脚本首步 = 重算本机 reeve 仓 fixture 的 sha256
> 并与上行比对，不一致即红（R2-1 共享规格机制）。矩阵覆盖计划条目 T1.1 要求的全部行，
> 并补齐闭合回路所需的邻接行（torn store、并行派发隔离、根会话适用性）。

## 0.5.0 差异（先读）

- **review_gate register / check 工具已退役**（0.5.0）。入域唯一路径 = **评审派发**：
  dispatch-review 首次写入 store 即视为该根会话入域；「缺文件 = 未入域 = allow-dormant」
  语义不变（§7 附注）。
- **overrideSession 仍为人工解锁入口**（human-override 迁移）：只给人用、不经任何 agent
  可达路径；也是 torn / 缺失 store 的唯一重建者（§6）。
- 项目级 opt-in = 插件 options `planGate.enabled === true`（§7 附注 0.5.0 段）。

## 1. 词汇纪律（宿主无关）

本文与权威 fixture 属核心层：任何宿主交互面词汇——宿主的方案呈现动作名、模式名、挂点事件名、
宿主产品名——一律不得出现（架构分层裁决）。宿主词只允许出现在各宿主仓的适配器章节；
「适配器事件 → transition」的映射表属适配器代码，由各适配器自己的夹具覆盖（T1.2 / T2.2）。

## 2. 实体三元组

一切门禁语义只由三个宿主无关实体构成：

| 实体 | 定义 |
| --- | --- |
| **artifact（工件）** | 方案文件路径 + 该文件**当前盘上字节**的 sha256。哈希只绑盘上文件现值（D1），绝不绑转述文本。 |
| **verdict（判决）** | `pass` \| `reject`。只允许来自**真实评审工具结果**的观测（capture 通道）；评审执行方与被评审方都不得自报判决——这是两个适配器共享的对抗面立场。 |
| **gate-transition（门禁迁移）** | 抽象枚举，四值闭集，见 §3。 |

## 3. transition 枚举集（钉死）

```
dispatch-review    派发评审        —— 评审派发被观测到，记 pending
verdict-observed   判决观测        —— 评审真实结果被观测到，解析并落 store
gate-check         交接触发校验    —— 被看护的迁移将要发生，查 store 定 allow/deny/escalate
human-override     人工解锁        —— 人为写入判决并重置轮次
```

四值闭集，SPEC 与 fixture 的行键只用这四值；扩展枚举 = 核心变更（走 §9 变更纪律）。
human-override 落地时除写入判决并重置轮次外，同时清空 pending、parseFailures 清零，
且是 torn/缺失 store 的唯一重建者（§6）；reeve 侧人工解锁入口 = `overrideSession()`（见「0.5.0 差异」）。

## 4. verdict 解析契约（双通道）

评审输出契约 = 尾部**结构化 JSON 块** + **散文末行**，双通道并存：

1. **JSON 块**：`{"decision":"pass|reject","planPath":"...","round":N,"findings":[...]}`，
   处于尾部围栏代码块内；fence 容错——```json 与裸 ``` 均接受，块前后允许散文。
2. **散文末行**：剔除围栏块后，最后一段散文的末行按判词解析为 pass / reject（末行判词契约，F3）。
   判词双语言：英文 `pass`/`reject` + 中文「通过 / 不通过」；`reject`/「不通过」先判
   （「不通过」含「通过」子串），末行同时含两判词按 reject（fail-closed）；解析不出 → 解析失败。

判定规则（按序）：

1. 双通道都解析成功且**一致** → 采该 decision 落判决。
2. 双通道都解析成功但**不一致** → **按 reject 落判决**（T1.1；两侧夹具各测两个极性）。
3. 任一通道解析失败、decision 非 `pass|reject` 合法值、或**只有单通道可解析** → 走 §5 D3 解析失败机制
   （不落判决、rounds+1、重派恰一次）。
4. JSON 块中的 `planPath` / `round` / `findings` 仅审计用途，**不参与门禁判定**——哈希绑定（D1）才是权威。

判决记录绑定的哈希 = 对应 pending 的 hash（即派发时点的盘上字节），见 §5 D1 / §6 store。

## 5. 核心裁决 D1 / D2 / D3

- **D1 规范哈希字节源 = 盘上方案文件（artifact）**。
  派发评审时点（dispatch-review）取**当时盘上字节**哈希入 pending；verdict 只绑该哈希；
  gate-check 时点**重读盘上现值**比对。任何时点都不哈希呈现给评审方的转述文本——
  转述文本与盘上文件字节必然不等，这正是绑盘上文件的原因。
  副作用即防篡改（TOCTOU）：落判决后、交接触发前文件被改 → 哈希不等 → deny（矩阵 gate-check#5）。

- **D2 pending 键 = `sessionId:toolCallId`，TTL 30 分钟**。
  `sessionId` 恒为**根会话** id；根会话判别责任在适配器（运行日志已证实评审执行方自身上下文
  能发起被看护迁移动作，F2），非根上下文直接放行（矩阵 gate-check#0）。
  采集进程间无共享内存态 → 落盘是唯一状态载体，整文件**原子写（tmp+rename）**。
  并行派发靠键天然隔离（矩阵 dispatch-review#2）；TTL 过期的 pending 不得绑定任何后续判决
  （孤儿清理，矩阵 verdict-observed#8）。

- **D2 补充：结算通道的 pending 生命周期（适配器层调度，核心语义逐条不变）**。
  **0.5.0 注**：轮末结算批量通道——含下②的 promptHash 退化配对、③的跨会话孤儿清理——
  属 0.5.0 起退役的 ZC 适配器的调度方式；reeve 适配器为逐派发实时观测（评审结果每次返回
  即逐条走 verdict-observed），不做轮末结算，其 pending 仅 `{hash, ts}` 无附加字段（§6）。
  判决观测可由适配器在轮末结算点批量执行——每次观测仍是 verdict-observed 迁移、逐条走
  §5 D3 原语义，**不得另造轮次回填逻辑**。结算义务：
  ① store 无 pending → 结算直接退出，不读宿主结算负载；
  ② 从结算负载的评审记录提取调用 id，按 D2 键**逐个配对**（覆盖本轮全部评审调用，非仅
     最近一次）；调用 id 不可提取时**退化按派发 prompt 哈希配对**（pending 值的
     `promptHash` 附加字段，§6；记录无调用 id 也无 prompt 时配对不成立）；无 pending
     配对的评审记录忽略并吵日志；
  ③ pending 存活至**同会话下一次结算**：结算末清删未配对孤儿（配对但解析失败者按 D3
     保留）；**跨会话孤儿按 store.updatedAt 整体过期**清理（窗口复用 `pendingTtlMinutes`
     常量，verdicts/rounds 永不清——判决是 gate 的长期证据）；单条目 30min 绑定校验仍在
     核心（矩阵 verdict-observed#8）——派发到结算跨窗即拒绝绑定，方向 fail-closed；
  ④ 结算只采集判决、**永不驱动被看护迁移**；宿主最终散文不是判决源（§2：被评审方不得
     自报判决）。
  结算负载中评审记录与判决文本皆不可得的宿主版本：不落任何判决 → gate 按无判决 deny
  （§7），唯一解锁 = 人工 override；解析器按容错形状前向兼容，宿主实测实录落各适配器章节。

- **D3 轮次会话累计，仅人工 override 重置；解析失败机制**。
  `rounds` 按会话累计：每个**被处理的评审观测**——落 pass、落 reject（含双通道不一致按 reject）、
  解析失败——各使 rounds+1；**只有人工 override 把 rounds 重置为 0**。
  `cap` 默认 3、可配（需与评审方自身收敛维度对齐时可取该维度数，如 5）；
  rounds≥cap 且回路未收敛 → escalate 交人文案。
  **解析失败机制**：解析失败 → rounds+1、pending 保留、gate-check 返「重派**恰一次**」文案；
  连续第二次解析失败（会话级 `parseFailures`≥2）→ escalate 交人，防坏 JSON 无限空转；
  `parseFailures` 在任何成功落判决或人工 override 时清零。

## 6. store schema（全字段）

每根会话一个文件，文件名 = `<rootSessionId>.json`；目录选址属适配器部署细节
（reeve 适配器落在 `~/.reeve/plan-gate/`；0.5.0 起退役的 ZC 适配器曾落在用户主目录下
`plan-gate/` 目录），核心不感知具体路径。
核心通过接口注入读写（核心零真实 IO），薄壳负责落盘。

| 字段 | 类型 | 语义 |
| --- | --- | --- |
| `planPath` | string | artifact 路径（派发契约钉死；即实体三元组的 artifact 路径） |
| `pending` | object | 键 = `toolCallId`（物理键；逻辑键 = `sessionId:toolCallId`，会话 id 在文件名里）；值 = `{hash, ts, …}`：hash = 派发时点盘上字节 sha256，ts = 派发时刻；适配器可附加自有字段（0.5.0 起退役的 ZC 适配器曾附加 `promptHash` = 派发 prompt 文本 sha256，供结算侧退化配对；reeve 适配器不附加自有字段——矩阵钉写的 `{hash, ts}` 由核心写出，附加字段由适配器原子补写；核心只校验顶层形状，不校验 pending 深层字段） |
| `verdicts` | array | 每项 = `{hash, round, decision, ts, reason?}`：hash = 被评审字节哈希（= 对应 pending 的 hash）；round = 落判决时的会话轮值；decision ∈ `pass\|reject`；`reason` 仅人工 override 写、值固定 `"human-override"` |
| `rounds` | number | 会话累计轮值（D3） |
| `parseFailures` | number | 会话级连续解析失败计数（D3） |
| `cap` | number | 本会话生效轮次上限（创建 store 时写入，默认 3；此后以 store 为准） |
| `updatedAt` | number | 末次写入时刻 |

**写入**：每次变更整文件重写，tmp+rename 原子替换，刷新 `updatedAt`。
**读取容错**：文件缺失 / JSON 解析失败 / 形状校验不过（顶层字段缺失或类型不符）→ 一律按
「无记录 + 吵日志」处理，不抛异常。自动化迁移**不重建**损坏 store（矩阵 dispatch-review#4 /
verdict-observed#9）；唯一可重建者 = 人工 override（矩阵 human-override#1/#2）。

## 7. fail-closed 立场

- **裁判可以是评审方，判决执行必须是代码**——所有 allow/deny/escalate 由 `decide()` 纯函数按矩阵产出。
- 采集与门禁的**任何未知错误** → 按拦截方向处理并吵日志。运行日志已证实：评审管线崩溃后宿主照常继续
  （F1），故拦截薄壳必须自带兜底；失败出口的具体形态（退出码、文案通道）属适配器，**方向恒为拦**。
- store 不可读 = 无记录 = deny（矩阵 gate-check#1）；一切不可判定状态都朝拦截方向收敛。
- 单通道判决 = 解析失败 → rounds+1、重派恰一次 → 再失败交人（不无限空转）。
- TTL 过期 / 无 pending 的观测 = 忽略，**绝不绑定判决**；无 pending 配对的结算观测同理
  （§5 D2 补充②）。
- 被评审方的最终散文（含结算负载携带的全文）**不是判决源**——判决只来自评审记录
  （§2 对抗面立场）；结算负载里评审记录与判决文本皆不可得 → 不落判决 → gate 按无判决 deny。
- 结算负载不可读（无路径 / 读盘失败）→ 结算中止、pending 原样存活至下一次结算；
  torn store 上结算同样中止、不碰不重建。
- 非根会话上下文不适用门禁（gate-check#0）；根会话判别责任在适配器（F2）。
- 激活域 = 项目级显式 opt-in；域外 dormant——不记录、不拦，旧会话不受影响。
- 附注（0.4 双侧分叉，「store 缺失」行不进共享矩阵）：激活模型不同——ZC 适配器 = 钩子注册即
  opt-in（store 缺失只能是「首派评审前的 gate-check」或「store 被删/截断」，都该 deny，
  T1.1/T1.3，fail-closed）；reeve 适配器 = 运行时 register 即 opt-in（缺文件 = 未入域 =
  allow-dormant）。两侧期望相反，故各以本地测试钉死（ZC：core.test store 缺失用例 +
  regression 场景 store-missing；reeve：本地 dormant 测试），共享 fixture 与本文件头部哈希不动。
  **0.5.0 起**：ZC 适配器退役，上句钩子口径仅作 0.4 历史记录；reeve 适配器的 review_gate
  register/check 工具同批退役，opt-in = 插件 options `planGate.enabled === true`，store 由评审
  派发（dispatch-review）首次写入，人工解锁走 `overrideSession()`——「缺文件 = 未入域 =
  allow-dormant」语义不变。
- 边界：**防漂移不防对抗**——门禁目标是防意外漂移，不假设被蓄意对抗。

## 8. 给 openchamber / pi 版适配器的扩展指引

把宿主的「派发评审 / 观测评审结果 / 交接触发 / 人工解锁」四类事件映射到 §3 的 transition 枚举，
实现 capture / gate / store 三接口（store 含 tmp+rename 原子写语义），逐行复现权威 fixture，
不触核心语义——这就是第四适配器（openchamber pi 版）的全部接入方式。

## 9. 可调参数与变更纪律

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `pendingTtlMinutes` | 30 | pending 单条目绑定校验窗口（D2，矩阵 verdict-observed#8）；同一常量复用为跨会话孤儿清理的 store.updatedAt 整体过期窗口（§5 D2 补充③；该复用属退役
  ZC 适配器口径，reeve 侧此常量只作单条目 TTL）。调大收敛更慢、调大孤儿窗口 |
| `cap` | 3 | 会话轮次上限（D3）；创建 store 时可改写 |

二者同时出现在 fixture `globals` 与本文件；**调整任一默认值 = 核心变更**：同步改 fixture
（重算 sha256、更新本文件头部哈希行）+ 两侧测试（T1.1 / T2.1）。reason 文案语言可换
（矩阵现为 ASCII），换前必须实测编码往返；决策语义不依赖文案措辞。
