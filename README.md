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
npm install -g @bd7pil/reeve@0.6.0
```

### Engine config

Add the plugin to `~/.config/opencode/opencode.jsonc` (or `opencode.json`):

```jsonc
{
  "plugins": ["@bd7pil/reeve@0.6.0"]
}
```

Or with options (the shape below also enables the plan gate for every project
that opts in at project level — see [plan-gate](#plan-gate)):

```jsonc
{
  "plugins": [
    {
      "package": "@bd7pil/reeve@0.6.0",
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

## ZCode plugin

The same content also ships as a ZCode plugin under `zcode/` (marketplace
catalog: root `marketplace.json`). It bundles the three reeve subagent personas
in ZCode form (`advisor` / `critic` / `ocr-reviewer`) and the `ocr-review`
skill (64 rubrics under `references/`). No plan-gate and no foreman (ZCode's
primary agent is not replaceable).

Install: Plugin Marketplace → Add → Add Plugin Marketplace → paste the GitHub
repo `BD7PIL/reeve` → Personal → `reeve` → Install. A new session shows the
`reeve:<name>` subagents and the `ocr-review` skill.
Packaging gate: `node scripts/check-zcode-pack.mjs`.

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

## 与 deep-memory 0.17 共存

[deep-memory](https://github.com/BD7PIL/opencode-deep-memory) 0.17 registers
hooks on the same faces this plugin uses. Hooks execute **in registration
order** (opencode `packages/core/src/plugin/hooks.ts:81-107`), and each hook
sees the bytes the previous hook produced. Register deep-memory **after**
reeve:

```jsonc
// opencode.json (v2)
{ "plugins": ["<reeve>", "<deep-memory>"] }  // ← order matters
```

| Face | Who sees the original bytes | Who produces the final bytes |
|---|---|---|
| `tool.execute.after` (v2) / `tool.execute.after` (v1) | reeve, first (raw tool result) | deep-memory, last — its capped bytes are what gets persisted and sent |
| `context` (v2) / `messages.transform` (v1) | reeve, first | deep-memory, last — its idempotent transforms produce the request bytes |

Byte-passing semantics (mirror of deep-memory's README「与 reeve 共存」,
H9-Q17 两侧声明, 2026-12-22):

- **`tool.execute.after`**: all mutations — reeve's rewrites and deep-memory's
  caps — happen before the result is normalized/persisted and before the next
  request. The provider never sees the pre-mutation bytes either way, so hook
  order does not change the cache outcome; it changes *whose* bytes are final.
  With deep-memory last, its cap is the final word and its `.tool-outputs`
  dump + `deep_expand` hash refer to bytes that match what was actually
  persisted.
- **If the order is inverted** (deep-memory before reeve): reeve's rewrite can
  overwrite deep-memory's capped bytes — the cap becomes void and the CCR
  original no longer matches the persisted text. That is a recovery-fidelity
  regression on deep-memory's side, **not** a cache regression (still zero
  pre-persistence rewrites).
- **`context` hook**: deep-memory's transforms are idempotent per class on a
  FIXED message array EXCEPT G9's per-pass quota: while more than 2 matching
  CCR hashes remain unannotated on the target user message, later passes
  (after the throttle) append the remaining already-matched hashes one batch
  per pass even with no new CCR entry or message; a pass with no unannotated
  match changes nothing. As the session grows, every new event is still a
  one-time prefix break: a newly aging-out error (path 4), a newly aging-out
  injected message (path 2), a new duplicate call (path 6), or a newly matched
  CCR entry (G9) each changes bytes once (see the CACHE DISCIPLINE list). G9's
  annotation marker is per (message, hash): one pass may append up to 2
  different-hash annotations to the target user message (the last user message
  carrying text), later passes append newly matched or quota-leftover hashes
  (not a one-time global cost), and every append rewrites bytes from the
  target user message position onward when assistant/tool messages trail it.
  Running last therefore costs at most one re-prefill per mutation pass/EVENT
  as the session grows, not a permanent 0. reeve rewriting after deep-memory
  would similarly re-order whose bytes are final without changing the cache
  mechanics.
- **`compaction` hook**: deep-memory only appends one stable handoff line (the
  checkpoint index); reeve never replaces the compaction prompt either, so the
  two compose cleanly — ordering only affects the sequence of appended
  strings.

Authoritative wording lives on both sides in identical terms: deep-memory
`README.md`「与 reeve 共存」and this section. Where they drift, fix both in the
same change.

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

## A note on repository history

On 2026-12-27 the repository history was cleaned up. This repository has
always published as a history-less export: `main` carries a single snapshot
commit of each release (no development history), and the public-tree gate
(`scripts/check-public-tree.mjs`) keeps internal working files out of it.
Older refs violated that model, so they were removed:

- Development branches (`content-plugin`, `master`, `reeve`, stale
  dependabot branches) were deleted. Development stays out of this
  repository; only `main` is published here.
- All historical tags pointed at internal development commits that were
  never meant to be public, so they were deleted. `v0.6.0` was re-pointed
  at the published 0.6.0 export commit so the tag matches the tree that
  the npm 0.6.0 package was built from. Release records for earlier
  versions are retained in the repository's release archive, but as
  maintainer-only drafts (GitHub turns a release into a draft when its
  tag is deleted), so they are no longer publicly listed. The npm
  registry keeps every published version publicly downloadable.
- `refs/pull/*` entries are GitHub-internal, read-only remnants of
  historical pull requests. They cannot be deleted by repository
  maintainers and are not part of this project's published refs.
- The npm package `@bd7pil/reeve` is unaffected: registry versions,
  tarballs, and dist-tags are exactly as published.

## License

REEVE is MIT. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md) for the two
pieces of outside material (MIT ledger implementation; Apache-2.0 review rules).
No code or prompt literal from `oh-my-openagent` (SUL-1.0) is included.

## Coexistence notes (pilot fixture)

The deep-memory coexistence workflow is documented in the section above.
Reference placeholder: https://example.invalid/reeve-coexistence-notes
