# REEVE

> **以英文版 README 为准，本文件可能滞后。**

**OpenCode v2 的内容+门禁插件。** 四个人格、64 份 review rubric、一道 plan 门禁——
只管注册与纪律，不管模型路由。

（shire reeve → sheriff：监督并管账的地方官。）

[English](README.md)

## 它是什么

REEVE 是一个 OpenCode v2 插件。它只带三种内容与一道门禁，别无其它：

```
4 个人格     foreman（主位）+ critic / advisor / reviewer（隐藏 subagent）
1 个 skill   review——64 份语言/框架 rubric，配一张机器校验的规则映射
plan-gate    方案评审门禁，拦 exec 类工具（纯 JS，opt-in）
```

**没有代理层、没有模型路由、没有回退链、没有面板**——engine、GATE、编排面板已在
0.5.0 一并退役。本插件也**绝不写 `agents.*.model`**：模型选择属于宿主配置层。人格只
是行为，指向哪台模型由你自己定。

## 装法

要求：Node.js **>= 22**，OpenCode v2。

### npm 包

```sh
npm install -g @bd7pil/reeve@0.5.2
```

### 引擎配置

把插件加进 `~/.config/opencode/opencode.jsonc`（或 `opencode.json`）：

```jsonc
{
  "plugins": ["@bd7pil/reeve@0.5.2"]
}
```

或带 options（下面这份同时把 plan 门禁的总开关打开——是否对项目生效见
[plan-gate](#plan-gate)）：

```jsonc
{
  "plugins": [
    {
      "package": "@bd7pil/reeve@0.5.2",
      "options": {
        "agents": { "hideBuiltins": false },
        "planGate": { "enabled": true }
      }
    }
  ]
}
```

四个人格与 review skill 由插件自行注册（宿主已有配置优先——注册只补缺），不动你的
`model` 行。

## ZCode 插件

同样的内容也以 ZCode 插件形式放在 `zcode/`（市场目录清单：根 `marketplace.json`）。它带
三个 reeve 子代理人格的 ZCode 版（`advisor` / `critic` / `ocr-reviewer`）与
`ocr-review` 技能（64 份 rubric 在 `references/` 下）。纯 reeve：不含 plan-gate 与
foreman（ZCode 主 agent 不可替换）。

装法：插件市场 → 添加 → 添加插件市场 → 粘贴 GitHub 仓库 `BD7PIL/reeve` → 个人 →
`reeve` → 安装。新会话里子代理显示为 `reeve:<名字>`，技能为 `ocr-review`。
包装校验：`node scripts/check-zcode-pack.mjs`。

## 四个人格的分工

| 人格 | 模式 | 职责 |
|---|---|---|
| **foreman** | primary | 缺省主位编排者。每条消息先过意图闸门；小任务走快车道（自己动手、自己验收）；大任务走 grill → plan → review → delegate → verify。 |
| **critic** | 隐藏 subagent | 计划评审。多轮 × 多角度，默认立场是不通过。只读。 |
| **advisor** | 隐藏 subagent | 对抗性顾问。方案看似定局时，找出它最可能失败的那个假设与代价。只读。 |
| **reviewer** | 隐藏 subagent | 代码审查。只审 diff（不审方案），返回结构化评论（severity / category / path / 行号 / 锚点）。只读。 |

三个 subagent 是 `hidden`（宿主界面与 `@` 提及列表都不列），插件把名册补回
`subagent` 工具描述——人看不见，模型看得见（`plugin/src/roster.js`）。

**模型在宿主侧配置。** 插件不给任何 agent 写 `model` 键；给人格派哪台模型，写在你
自己的 OpenCode / OpenChamber 配置里。

## review skill

一个 skill（`review`），64 份 rubric——每种语言/框架/配置格式一份——配一张机器校验
的规则映射（`plugin/skills/review/review-map.json`）。CI 有门禁
（`scripts/check-review-map.mjs --check`）：映射里列的文件都在、盘上的 rubric 都在映射里、
自动选择的 glob 不冲突、`SKILL.md` 里的生成表与映射一致。

## plan-gate

横在「方案评审过」与「exec 类工具可跑」之间的一道门。裁判可以是模型，判决执行必须是代码。

- **项目级 opt-in。** 缺省 **dormant**：`options.planGate.enabled` 不是字面 `true` →
  一个钩子都不挂、一个调用都不拦、一个字节都不记。
- **入域。** 会话因评审派发而入域：观测到向评审 agent（缺省 `critic`）的 `subagent`
  派发时，把方案文件当时盘上字节的哈希写进 store。从不派评审的会话永不被拦——项目
  opt-in 不会锁死不需要方案评审的活。
- **门。** exec 类工具（matchers，缺省 `["shell", "execute"]`，`options.planGate.matchers`
  可覆盖）在 `execute.before` 被拦。此刻重读方案文件重哈希（TOCTOU）：哈希与一条
  **pass** 判决对上 → 放行；字节变过、没有判决、轮次耗尽（cap 3）、解析失败 → deny，
  fail-closed。
- **判决只采集，不自报。** 派发的真实结果由 `execute.after` 采集；评审方与被评审方都
  报不了判决。唯一的人工解锁是 override（重建 store + rounds 归零），不经任何 agent
  可达路径。
- **状态。** store：`~/.reeve/plan-gate/<rootSessionId>.json`。一根会话一个文件；文件
  存在即该会话已入域。pending 条目 30 分钟过期。

`options.planGate` 选项：

| 选项 | 缺省 | 含义 |
|---|---|---|
| `enabled` | `false` | 必须字面 `true` 才挂任何钩子 |
| `matchers` | `["shell", "execute"]` | 要拦的 exec 类工具名 |
| `reviewers` | `["critic"]` | 派发给谁算评审 |
| `planPath` | 项目根 `PLAN.md` | 缺省 artifact 路径 |
| `storeDir` | `~/.reeve/plan-gate` | store 目录（测试用它隔离） |

门禁侧未知错误 → deny（fail-closed）；采集侧未知错误 → 不落记录、吵日志。deny 通过
`execute.before` **抛出**送达——opencode 2.6.x 的钩子失败通道是 promise rejection，
仅返回的错误对象会被引擎静默丢弃（`plugin/src/index.js` 适配注记 §1.14）。

## 文件与状态

| 路径 | 是什么 |
|---|---|
| `~/.config/opencode/opencode.jsonc` | 引擎配置（plugins 数组） |
| `~/.reeve/plan-gate/<rootSessionId>.json` | plan-gate store（一根会话一个） |
| 项目根 `PLAN.md` | 被评审的方案文件（缺省） |

## 开发

```bash
npm install
npm run lint                                              # biome（范围见 biome.json）
npm --prefix plugin test                                  # 插件测试（纯 node，零依赖）
node scripts/check-review-map.mjs --check                 # review rubric 映射门禁
node scripts/check-public-tree.mjs --root . --exclude docs --exclude .zcode   # 公开树门禁
```

CI（`.github/workflows/ci.yml`）只跑这四样：biome lint、插件套件（node 22 + 24）、两道
门禁。发布由 `.github/workflows/publish.yml` 在 `v*` tag 触发，走 npm Trusted
Publishing（OIDC）+ SLSA provenance。发布说明见 [CHANGELOG.md](CHANGELOG.md)。

原编排扩展已归档到 `archive/reeve`（原样保留，只作历史）。

## 许可证

REEVE 是 MIT。见 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)（两份外部材料：MIT 台账
实现；Apache-2.0 审查规则）。不含 `oh-my-openagent`（SUL-1.0）的任何代码或提示词原文。
