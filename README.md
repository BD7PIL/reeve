# REEVE

**A content + gate plugin for OpenCode v2.** Four personas, 64 review rubrics,
and a plan gate — registration and discipline only, no model routing.

(shire reeve → sheriff: the official who supervises and keeps the accounts.)

[中文说明](README.zh-CN.md)

## What it is

REEVE is a single OpenCode v2 plugin. It ships three kinds of content and one
gate, and nothing else:

```
4 personas    foreman (primary) + critic / advisor / reviewer (hidden subagents)
1 skill       review — 64 language/framework rubrics with a curated rule map
plan-gate     plan-review gate over exec-class tools (pure JS, opt-in)
```

There is **no proxy, no model routing, no fallback chains, no panel** — the
engine, GATE, and the orchestration panel were retired in 0.5.0. The plugin
also **never writes `agents.*.model`**: model selection belongs to the host
configuration layer. Personas arrive as behavior only; you point them at any
models you like.

## Install

Requirements: Node.js **>= 22**, OpenCode v2.

### npm package

```sh
npm install -g @bd7pil/reeve@0.5.0
```

### Engine config

Add the plugin to `~/.config/opencode/opencode.jsonc` (or `opencode.json`):

```jsonc
{
  "plugins": ["@bd7pil/reeve@0.5.0"]
}
```

Or with options (the shape below also enables the plan gate for every project
that opts in at project level — see [plan-gate](#plan-gate)):

```jsonc
{
  "plugins": [
    {
      "package": "@bd7pil/reeve@0.5.0",
      "options": {
        "agents": { "hideBuiltins": false },
        "planGate": { "enabled": true }
      }
    }
  ]
}
```

The plugin registers the four personas and the review skill itself (existing
host configuration wins — registration only fills gaps). It never touches your
`model` lines.

## The four personas

| Persona | Mode | Role |
|---|---|---|
| **foreman** | primary | The default orchestrator. Runs an intent gate on every message; small tasks take the fast lane (it implements and verifies itself); big tasks follow grill → plan → review → delegate → verify. |
| **critic** | hidden subagent | Plan reviewer. Multiple rounds and angles; defaults to rejecting. Read-only. |
| **advisor** | hidden subagent | Adversarial advisor. When a plan looks settled, finds the assumption it fails on and what that costs. Read-only. |
| **reviewer** | hidden subagent | Code reviewer. Reviews diffs (not plans) and returns structured comments (severity / category / path / line / anchor). Read-only. |

The three subagents are `hidden` (not listed in the host UI or `@` mentions),
so the plugin injects their roster back into the `subagent` tool description —
invisible to humans, visible to the model (`plugin/src/roster.js`).

**Models are configured on the host side.** The plugin never writes a `model`
key on any agent; assign models to the personas in your own OpenCode/OpenChamber
configuration.

## The review skill

One skill (`review`), 64 rubrics — one per language/framework/config format —
with a machine-checked rule map (`plugin/skills/review/review-map.json`).
The map is gated in CI (`scripts/check-review-map.mjs --check`): every rubric
file listed exists, every rubric on disk is listed, auto-selection globs never
collide, and the generated table inside `SKILL.md` matches the map.

## plan-gate

A gate between "a plan was reviewed" and "exec-class tools may run". The judge
may be a model; the verdict enforcement is code.

- **Project-level opt-in.** Default state is **dormant**: `options.planGate.enabled`
  not exactly `true` → no hook is mounted, nothing is intercepted, nothing is
  recorded.
- **Entering scope.** A session enters the gate's scope when a review is
  dispatched — a `subagent` dispatch to a reviewer agent (default `critic`) is
  observed and the plan file's bytes are hashed into the store at that moment.
  Sessions that never dispatch a review are never intercepted, so opting in
  never locks down work that needs no plan review.
- **The gate.** Exec-class tools (matchers, default `["shell", "execute"]`,
  overridable via `options.planGate.matchers`) are intercepted in
  `execute.before`. At that moment the plan file is re-read and re-hashed
  (TOCTOU check): hash matches a **pass** verdict → the call proceeds; changed
  bytes, no verdict, rounds exhausted (cap 3), or parse failure → deny, fail-closed.
- **Verdicts are observed, never self-reported.** The dispatch's real result is
  collected in `execute.after`; neither the reviewer nor the reviewed party can
  declare a verdict. The only human bypass is a manual override (store
  rebuild + rounds reset), which is reachable by no agent path.
- **State.** Store: `~/.reeve/plan-gate/<rootSessionId>.json`. One file per
  root session; its existence is the session's in-scope marker. Pending
  entries expire after 30 minutes.

Options (`options.planGate`):

| Option | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Must be exactly `true` to mount anything |
| `matchers` | `["shell", "execute"]` | Exec-class tool names to intercept |
| `reviewers` | `["critic"]` | Agents whose dispatch marks review |
| `planPath` | project-root `PLAN.md` | Default artifact path |
| `storeDir` | `~/.reeve/plan-gate` | Store directory (tests override this) |

Unknown errors while gating → deny (fail-closed); unknown errors while
collecting → no record, noisy log. The deny is delivered by **throwing** in
`execute.before` — on opencode 2.6.x the hook failure channel is a promise
rejection, and an error merely *returned* is dropped silently
(`plugin/src/index.js` adapter note §1.14).

## Files and state

| Path | What |
|---|---|
| `~/.config/opencode/opencode.jsonc` | engine config (plugins array) |
| `~/.reeve/plan-gate/<rootSessionId>.json` | plan-gate store (one per root session) |
| project root `PLAN.md` | the reviewed artifact (default) |

## Development

```bash
npm install
npm run lint                                              # biome (scope: biome.json)
npm --prefix plugin test                                  # plugin suite (pure node, zero deps)
node scripts/check-review-map.mjs --check                 # review rubric map gate
node scripts/check-public-tree.mjs --root . --exclude docs --exclude .zcode   # public tree gate
```

CI (`.github/workflows/ci.yml`) runs exactly those four: biome lint, the plugin
suite (node 22 + 24), and the two gates. Releases ship from
`.github/workflows/publish.yml` on `v*` tags via npm Trusted Publishing (OIDC)
with SLSA provenance. See [CHANGELOG.md](CHANGELOG.md) for release notes.

The former orchestration extension lives archived under `archive/reeve`
(untouched; kept for history only).

## License

REEVE is MIT. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md) for the two
pieces of outside material (MIT ledger implementation; Apache-2.0 review rules).
No code or prompt literal from `oh-my-openagent` (SUL-1.0) is included.
