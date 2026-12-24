# Changelog

Newest first. Versions follow the plugin package (`plugin/package.json`); the
archived panel extension keeps its own historical tags (`reeve-<version>`).

## 0.6.0 — 2026-12-24

**Reviewer goes foreground-selectable (`mode: all`).**

- **`plugin/agents/reviewer.md` frontmatter: `mode: subagent` → `mode: all`**
  (`hidden` semantics unchanged — the persona files carry zero `^hidden:`
  lines since 0.5.0, enforced by the pack gate). Semantic effect: the reviewer
  moves from "orchestration-internal only" to "selectable in the foreground
  (agent picker / OpenChamber review-slot dialog) **and** dispatchable by the
  foreman orchestration". Evidence from the opencode 2.6.6 bundle: subagent
  tool execution only intercepts `mode === "primary"` ("Agent X cannot run as
  a subagent"), so `mode: "all"` agents remain dispatchable through the
  `subagent` tool, while OpenChamber's review dialog accepts
  mode ∈ {primary, all} for its reviewer slot. critic/advisor stay
  `mode: subagent` — this change touches only the reviewer, whose user-facing
  scenario is the OpenChamber review slot.
- **Roster untouched, comments truthful.** `src/roster.js` still injects the
  persona roster into the `subagent` tool description and `reviewer` stays in
  it; the header comment no longer claims a `hidden: true` frontmatter key
  that 0.5.0 removed from all persona files (the pack gate has banned
  `^model:` / `^hidden:` lines ever since) — visibility semantics are now
  expressed purely through `mode`.
- **Regression guards.** New assertions pin the modes: gate test checks each
  persona's frontmatter (`reviewer: all`, `critic`/`advisor: subagent`,
  `foreman: primary`); `entry.mjs` pins the same at runtime through
  `loadAgents()`.
- **Version closure 0.5.2 → 0.6.0** (behavior change ⇒ minor): plugin
  `package.json` + `package-lock.json` (both fields), `provision.json`
  (version + `enginePlugin.spec` + comment), `zcode/.zcode-plugin/plugin.json`,
  root `marketplace.json`, README / README.zh-CN Install-section current
  version. `zcode/` content unchanged (the ZCode agent system has no
  `mode` semantics; only its version closes).

## 0.5.2 — 2026-12-24

**Compaction-domain roster symmetry.**

- **Roster injection now hooks all three request domains.** opencode 2.6.x
  files request hooks per domain (`key = (domain, name)`): a primary request
  fires the `session.context` domain while a compaction request fires
  `session.compaction` (`model-request.ts` wires "context" | "compaction" |
  "generate"). Registering only `context` left compaction requests' tools
  segment without the roster suffix, breaking the already-cached primary
  prefix at the tools segment (tool definitions are part of the prefix;
  measured: compaction summary calls reported cacheRead = 0%). The callback
  is now a named `injectRoster` registered on `context`, `compaction`, and
  `generate` alike — mirroring upstream built-ins — and `withRoster` stays
  idempotent, so repeat firings across domains are safe.
- **Hook-domain alignment note.** Plugins that append to request surfaces
  should register the same callback on all three domains the way reeve now
  does: a single-domain hook covers only primary requests and quietly
  re-pays the full input price on every compaction call.

## 0.5.1 — 2026-12-24

**ZCode plugin packaging.**

- **`zcode/` + root `marketplace.json`.** The same REEVE 0.5.0 content now
  ships as a ZCode plugin: the three reeve subagent personas in ZCode form
  (`advisor` / `critic` / `ocr-reviewer`) under `zcode/agents/` and the
  `ocr-review` skill (64 rubrics under `references/`) under
  `zcode/skills/ocr-review/`. Pure reeve: no plan-gate and no foreman (ZCode's
  primary agent is not replaceable).
- **Packaging gate.** `scripts/check-zcode-pack.mjs` asserts the marketplace
  entry and manifest agree, component paths stay inside the plugin root, agent
  frontmatter names match file stems, `references/SHA256SUMS` verifies, and the
  ZCode rubric copies match `plugin/skills/review/` byte-for-byte. Wired into CI.
- **Version closure + SKILL.md notice fix.** `plugin/package.json`,
  `plugin/provision.json` (version + `enginePlugin.spec`), the npm lockfile,
  `zcode/.zcode-plugin/plugin.json`, and root `marketplace.json` move to
  0.5.1 so installed ZCode copies refresh the version-keyed cache. The
  `zcode/skills/ocr-review/SKILL.md` notice no longer claims a sibling
  `review-map.json` ships with the skill: it now says the file itself is MIT
  and the mapping table below is inlined from
  `plugin/skills/review/review-map.json`, which is not part of the ZCode
  package.

## 0.5.0 — 2026-12-21

**Trimmed to a content + gate plugin.** Everything that was routing or
machinery is gone; what ships is personas, a review skill, and the plan gate.

- **Trimmed to content + gate.** The engine (`plugin/src/engine/`), the GATE
  proxy (`plugin/src/gate/`, `src/models.js`, `src/ledger.js`, concurrency /
  snapshot / stats / supervisor / terminal-gate), and the OpenChamber
  orchestration panel (`extensions/reeve`) are all removed. What remains: four
  flat modules (`src/index.js`, `src/register.js`, `src/roster.js`,
  `src/plan-gate.js`), 4 agent files, the `review` skill with its 64 rubrics,
  and the plan-gate core. Zero runtime dependencies; the npm pack gate
  (`scripts/check-plugin-pack.mjs`) still holds.
- **Four personas, zero model binding.** foreman (primary, orchestrator),
  critic (plan review), advisor (adversarial advisor), reviewer (code diff
  review) — none carries a `model` key, ever. Model selection belongs to the
  host configuration layer; the plugin only registers behavior. The three
  hidden subagents get their roster injected back into the `subagent` tool
  description (`src/roster.js`) so the model can see them.
- **plan-gate adapter fix (§1.14).** On opencode 2.6.x the JS-hook failure
  channel is a promise rejection — an error merely *returned* from
  `execute.before` is dropped by the engine (`Effect.tryPromise` catches only
  rejects), so a deny verdict would silently let the tool run. The assembly
  layer now re-throws returned errors; unknown gate errors are converted to
  deny (fail-closed) and thrown as well.
- **provision trimmed.** `plugin/provision.json` drops the extension and
  configSync sections: no binary artifact, no extension, no config sync — the
  package injects 4 personas + 1 skill + the plan gate at runtime.
- **`extensions/reeve` archived.** Moved verbatim to `archive/reeve` (git mv,
  history preserved). The panel build/audit CI legs and the
  `reeve-extension` / `upstream-models` workflows are retired; CI is now lint +
  plugin tests + review-map / public-tree gates, and `publish.yml` continues
  to ship the plugin on `v*` tags.

## 0.4.2 — 2026-11-26

**Declarations learn conditional control flow, escalations learn to be
refused, and dry runs cost nothing.** The v5 round (plan
`next-round-plan-v5.md`) ships the R2/E/D batches on top of the 0.4.1
engine:

- **Trigger rules and cascade-aware joins (R2.1)**: steps take an optional
  `trigger_rule` — `all-succeeded` (default, byte-for-byte the old
  behavior), `any-succeeded`, or `all-done`; a non-enum value or either
  non-default rule with empty deps is a compile error. The unconditional
  `supersedeDescendants` sweep is replaced by a single "terminal reached →
  dependents re-evaluated" queue: failure cascade only supersedes
  `all-succeeded` dependents (the other two stay declared waiting for their
  join), skip cascade recursively marks `all-succeeded` dependents
  `skipped`, every cascade/skip producer carries a `!claimed` guard so a
  step in the dispatch window can never be written `skipped`, and hole-drop
  stays outside the re-evaluation queue by declaration. Verified against
  the diamond join (`fetch → {a-fail, b-done} → join`) in all three rules,
  including the a-fails-before-b-done order variant, plus a 19-row truth
  table shared by all three write sites.
- **run_if conditional execution (R2.2)**: a step-level `run_if` expression
  reads step states only (no data-dependent branching), compile-time forced
  to 256 bytes / 64 AST nodes / depth 8 so nothing expensive hides in a
  condition; the evaluated table appears in dry-run output.
- **SKIPPED as a terminal state (R2.3)**: the journal grows the eighth
  state — skipped steps list in the salvage/pending shapes, never count as
  failures, never block run close, and panel/visualize/i18n mirrors carry
  the bucket everywhere (all 24 consumer sites from the plan checklist).
- **Compensation cleanup steps (R2.4)**: `all-done` joins make the
  cleanup-after-partial-failure pattern declarative — the cleanup step runs
  regardless of upstream success.
- **Trivial-declaration economy gate (R2.5)**: a one-step run is a smell;
  the engine warns (advisory, non-blocking) that single-step work belongs
  in direct dispatch unless it needs hole/escalation/deterministic gating.
- **Escalation hardening (E1)**: structured answers are schema-validated
  (`invalid` replies are capped at 3, counted from the event stream with
  same-(question, answer) dedup, exhaustion is terminal — E1.1); REJECT is
  a first-class structured channel with case-insensitive text reserved-word
  fallback for compatibility, so "wanted to refuse" can no longer be
  silently swallowed into "continue" (E1.2).
- **Dry-run preview (D1.1)**:
  `node plugin/src/engine/declaration.js --dry-run <decl> [--journal <p>]
  [--full]` prints the plan skeleton — steps, joins, run_if evaluation
  table, economy-gate verdict line — with stdout discipline: injection
  payloads only with `--full`; `--journal` validates the resume point and
  degrades a torn journal instead of lying about it.
- **engine.runs wiring (W1.1)**: a runs registry (`runs-registry.js`)
  rehydrates terminal journals at startup (six-code salvage fold), and the
  snapshot gains an `engine` section so the panel's run cards finally show
  real data. Mid-flight runs never display as running across restarts —
  they land as `interrupted`, and deep-dive goes through the salvage
  report.
- **Wall-clock criteria normalization (W1.3)**: acceptance verdicts now key
  on per-step `detectOverheadMs = terminalAt − last-artifact-mtime`
  (bounded 0…30s, negative = P1.1 regression signal → FAIL); total wall
  clock is a recorded metric, no longer an exit-code input.
- **Coverage runner split out**: `npm run test:coverage` now goes through
  `scripts/run-plugin-coverage.mjs` (two explicit steps: `NODE_V8_COVERAGE`
  over `npm test`, then `c8 report`). Same artifact shape as before; the
  wrapped single step produced Windows EPERM snapshot races that silently
  truncated engine coverage — the summary could claim scheduler.js MISSING
  and a fake 61% global.

Panel write-back ships in the same commit: seven run buckets (declared/
running/done/failed/blocked/superseded/skipped) with the skipped legend,
real run-card data from the registry, bilingual i18n, and the full audit
screenshot pass re-shot (new 52-runs-seven-skipped shots).

The real-machine windows (1a/1b R2 semantic chain + panel, 2 dataplane
rerun) and the verdict gate are still pending — tag/publish deferred per
plan §3.7, same as 0.4.1.

## 0.4.1 — 2026-11-26

**The pilot pain fixes land, and steps can hand data to each other.** The
v4.3 round (plan `next-round-plan-v4.md`) ships five workstreams on top of
the 0.4.0 engine:

- **Real done criteria (P1.1)**: a v2 step only counts as done when the host
  context shows an idle convergence entry after the last assistant text
  (P1.0 measurement, `evidence/m4/`) — mid-run narration no longer
  masquerades as a terminal state, and running steps are never re-dispatched
  (waiting is the cost of judging "running", never repeated side effects).
- **Declared-step output validation (P1.2)**: `step.schema` is now wired —
  replies are validated through `validateValue` in the `pollAll` done branch
  before the running→done move — and `step.outputs` must exist on disk as
  files (`~/` is expanded by the engine through an injected fs face,
  `fs-face.js`). Only schema/outputs failures are retryable (fixed cooldown,
  default 30s; no exponential backoff — subagent costs are minutes, not
  milliseconds); steps in `pendingRetry` are non-terminal so a run cannot
  close while a leaf step cools down, and a circuit-breaker close during
  cooldown reports `consecutive-failures` with the pending step marked
  `retry-pending`. Journal records gain a `version: 1` field (old records
  without it still load, with a warn).
- **Step data plane, phase 1 (R)**: steps with a schema persist structured
  output in the journal (`payload.output`, 32 KiB write cap →
  `output-over-limit`, non-retryable). Downstream prompts reference it with
  `{{outputs.<stepId>}}` or `{{outputs.<stepId>.<key>}}` — strict two-form
  lexer (no whitespace tolerance, dotted stepIds rejected at the source,
  literal `{{` is a compile error), three compile-time reference checks
  (exists / within the deps transitive closure / has a schema) with
  Did-you-mean candidates, render-time 32 KiB injection cap
  (`injection-over-limit`, non-retryable; rendered prompts are exempt from
  the 8000-char schema cap by design), and `renderPrompt` exported as a pure
  function (the future `dry_run` consumer). Amend fingerprints gain a third
  dimension — an imported downstream requires all referenced upstreams
  imported with their old outputs recoverable, and an upstream change
  cascades along reference closures (non-referencing steps keep the old
  per-step semantics). Hole handoffs that would strand referenced upstreams
  under done downstreams are rejected (fail-closed).
- **lightflow absorption (Q)**: unknown stepId references suggest the
  nearest candidate by edit distance (threshold `max(2, ⌈len/2⌉)`; Q1);
  escalation answers carry a `source` (`harness`/`api`/`panel`, `unknown`
  for legacy shapes) and `answerFor` accepts the legacy bare string again
  (Q3); salvage gains a machine-readable `runStatusCode` six-code mapping
  (0 completed / 1 failed / 2 blocked-escalation / 3 interrupted /
  4 journal-torn / 5 unknown) with a `--status <journalPath>` CLI entry that
  exits with the code (Q4); declarations accept `description` and
  `metadata` labels (Q5; `secret_keys` deliberately not provided).
- **Patch context (P3)**: `buildPatchContext({ storage, runId, scriptPath })`
  is a library-level export returning the failure point (reason/site/
  bodyOffset), completed asks, and the base script fingerprint, so a host
  caller can compose a patch; `registerSession` carries `baseExecution`
  into review context. The host-side caller is still missing and declared as
  such.
- **TypeScript script front-end (P4)**: `.ts` workflow scripts are stripped
  type-only via esbuild 0.28.2 (new plugin dependency) and fed to the same
  vm sandbox through a byte-identical wrapper (`script-wrap.js`, single
  source of truth shared with the JS path); the sole coordinate system is
  the .ts source text, captured before transform; a missing esbuild platform
  package fails with an explicit error. The JS path is untouched.

SKILL.md write-backs cover all of the above (§6 report contract, §9 done
semantics, §11 outputs/retry/data-plane grammar, §12.3 patch context).
Tag/publish deferred until the P2 verdict (plan gate).

## 0.4.0 — 2026-11-23

**The orchestration engine ships: declarative runs, sandboxed workflow
scripts, and the plan-gate review loop, all in one plugin.** reeve stops being
"provider gate + review skill" and becomes a dynamic-workflow host: long
multi-step jobs run as real engine runs with a journal, a salvage path when
they fail, and a code-enforced review gate before any plan/script executes.

- **Declarative runs** (`plugin/src/engine/`): jobs are pure-data declarations
  (`runId` + `steps[{stepId, prompt, deps, schema?, ...}]`, validated by
  `declaration.schema.json`); the scheduler dispatches ready steps concurrently
  (deps are the only control flow), every transition lands in an on-disk
  journal, and failed/interrupted runs still produce a salvage report (all ask
  results, the failure point, a mermaid graph with a red tail) rendered from
  the journal alone.
- **Production session driver** (`driver-session.js`): steps run as real host
  sessions (`create` → `wait` → `context`, timeouts, interrupts) — no mocks.
- **Workflow scripts** (`script-runner.js`): a bare ESM function body wrapped
  as `async function main(F){…}` and executed in a whitelisted vm sandbox
  (deterministic by construction — no `Date`/`Math.random`/`fetch`/timers;
  violations fail closed). The facade exposes six members: `ask` (schema
  validation with a 3-attempt repair loop), `run` (literal commands, statically
  scanned into review), `phase`, `hole`/`escalate` (suspend-for-answer), `log`.
- **Resume with prefix import**: reruns replay finished asks from the journal
  when the call-site position, prompt hash and prefix hash all match (v2
  call-site matching — edit the tail, keep the prefix; edit the head, rerun
  from there). Side effects are never cached: "zero ask reruns" does not mean
  "zero side-effect re-execution".
- **Script patching** (`script-patch.js`): mechanical post-failure amendment —
  `applyPatch` writes the patched file alongside the untouched base, journals a
  `patch` event (base→patched fingerprints, anchor, call-seq position), and the
  rerun classifies failures inside the patched segment as `patch-failed`.
- **Plan gate** (`plan-gate.js`, `review_gate` tool): plans, engine-run
  declarations and workflow scripts register with the gate; verdicts from
  review sessions bind to the exact file bytes (round 1 can open the gate,
  changing a byte closes it again — fail-closed); root-session-only
  registration; human override stays a separate face. Decision behavior is
  pinned by a 26-row decision matrix fixture.
- **Creation skill ships in-pack**: `skills/declarative-workflows/` is the
  full authoring contract for both frontends (script path + declarative path),
  translated/adapted from ZCode's bundled `dynamic-workflows` skill
  (Apache-2.0; attribution in the skill's `THIRD-PARTY.md`), kept byte-identical
  with the OpenCodeConfig sync copy.
- **Panel** (`extensions/reeve`): run ledger with four-state step cards (一眼
  可辨 done/running/failed/blocked), a DAG view (declarations render
  steps+deps as mermaid; scripts render phase timelines), and approval cards
  showing script summary, scanned command literals and phase lists. The
  deterministic audit harness grows to 51 checks across locales and dark mode.
- `provision.json`: version 0.4.0, `enginePlugin.spec` realigned (it had
  drifted back to 0.3.0).

## 0.3.0 — 2026-11-12

**The review skill now ships every upstream rule doc (7 → 64), not a hand-picked
subset.** The previous snapshot was pinned at `alibaba/open-code-review` v1.13.1
with 7 rubrics chosen by language. Re-checking today: upstream is at **v1.13.8**
(64 docs, 324,004 bytes) and our 7 files are byte-identical to that tag, as is
the `Category`/`Severity` enum file — so the snapshot was stable, but the
selection was not: it missed the **domain** rules (`github_workflows.md`,
`github_config.md`) that cover the 9 workflows and 4 `.github` configs in
reeve + ocrc, and `yaml.md` was only 86 bytes ("check key spelling").

- `skills/review/` now carries all 64 upstream rule docs as verbatim copies,
  plus `UPSTREAM.sha256` (per-file hash pinned to a commit, not a tag).
- New `skills/review/review-map.json`: extension → rule selection table
  (REEVE-authored; upstream's internal mapping was never copied). The table in
  `SKILL.md` is **generated** from it, not hand-maintained.
- New `scripts/check-review-map.mjs`: `--write` regenerates the table,
  `--check` fails when the table is stale, a rubric is unlisted, two rules claim
  the same glob, or the representative path cases resolve to the wrong file.
- `scripts/check-plugin-pack.mjs` now also asserts
  `provision.json`'s `enginePlugin.spec === <name>@<version>`, that the packed
  rubric set matches `UPSTREAM.sha256` byte-for-byte, that
  `skills/review/` has no subdirectories, and accepts `--pkg-dir` so negative
  tests run against a throwaway copy.
- New `.gitattributes` pins `plugin/skills/review/*.md` (and the hash manifest)
  to LF; without it a Windows checkout rewrites line endings and the sha256
  gate fails on every Windows CI leg.
- `provision.json`: version 0.3.0, `enginePlugin.spec` caught up from 0.2.8
  (it had drifted since 0.2.9), `enginePlugin.entry` corrected to the real
  unpack layout (`.../components/reeve/package`).
- Notices updated: `NOTICE.md` and the in-package `THIRD-PARTY.md` both list
  all 64 files; upstream verified to have no `NOTICE` file of its own.

## 0.2.12 — 2026-10-28

**Contract-only release.** Adds `pluginOptions` (`agents.hideBuiltins=false`)
to `provision.json` so ocrc-driven peer installs register the plugin as an
object entry carrying the option — 0.2.11 shipped the feature but left the
contract field out, so peers kept the plain-string entry and native agents
stayed hidden there. No code changes.

## 0.2.11 — 2026-10-28

**Native agents can stay visible; foreman gets a shape-based fast lane.**

- New plugin option `agents.hideBuiltins` (default `true`, current behavior):
  when `false`, the engine's native `build` / `plan` / `general` / `explore`
  agents keep their config visibility and appear in the composer picker.
  Direct small tasks can then run on the native single-agent path (1× token
  cost) while foreman keeps handling orchestrated ones — the manual mode
  switch that every mainstream coding agent converged on, backed by the
  multi-agent overhead data (Anthropic's research system reports ~15× token
  usage vs a chat) and the SWE-bench gold-patch distribution (median 1–2
  files touched).
- `agents/foreman.md` dispatch judgment rewritten from task **type** to task
  **shape**: three questions (parallelizable subtasks? needs a boundary-locking
  doc? needs independent review?). All "no" → fast lane: one-sentence task
  straight to `executor`, personal verification, **no** planner/critic/reviewer;
  any "yes" → full pipeline. The old dispatch-gate ceremony (written
  justification required to skip planning) is retired — it made the 1–2-file
  majority of real work pay the orchestration tax by default. The ≤3-file
  hint is a calibration default, to be revisited against real dispatch
  ledger data, not a law.

## 0.2.10 — 2026-10-27

**Bare model names route to the pool instead of the paid default chain.** The
engine addresses models by bare id (`glm-5.3-flash-free`, no `provider/`
prefix) whenever its provider baseURL is overridden — and GATE's bare-name
fallthrough sent those requests to `default_chain`, silently serving them from
a **paid** candidate (observed live 2026-10-27: `glm-5.3-flash-free` landed on
zhipu). Now a bare name that matches a discovered free-pool model is routed as
an explicit direct (passthrough) target. Chain names and `chain_for_model`
keep their precedence; unknown bare names still fall to the default chain.

**Free-pool ordering matches reality.** `prefer` now leads with the two
openrouter candidates that actually hold quota through GATE (`nvidia/
nemotron-3.5-super-vl:free` 1M-context vision, `dots-studio/dots-3-note-
preview:free`), with the zen pair (`glm-5.3-flash-free`, `mimo-v2.6-flash-
free`) following; `opencode/deepseek-v4.1-flash-free` is denied by default —
it returned 429 on every attempt observed, including on days when its zen
siblings served 87% of traffic.

Diagnostic note from the same investigation: synthetic probes against
`opencode.ai/zen/v1` always answer 429 with `FreeUsageLimitError` regardless
of credentials or headers — that endpoint is not the one GATE uses
(`opencode.ai/inference/openai/v1`). Never judge pool health from probes;
judge from real-traffic ledger rows.

## 0.2.9 — 2026-10-27

**First-byte failover for streaming.** Live incident on 2026-10-26: zhipuai
answered `HTTP 200`, opened the SSE stream, then went silent — zero bytes for
~45s and counting. The 0.2.8 stream guard can only cool the model *after*
`finish`: response headers are already committed, so the turn is unsavable and
every concurrent subagent dies with it. The streaming branch is now a
**single-consumer pump** (one `for await` is the only reader — the previous
attempt at this deadlocked by mixing `pipe` with manual reads, and was
reverted):

- **Headers are not committed until the first byte arrives.** Before that
  point the chain can still move: a stalled or reset upstream is recorded as
  `error/stalled` (or `stream error`) in the ledger, cooled in the session and
  free-lane accounts, and the next candidate serves the request.
- **Real timers on silence, never on total duration.** `stream_first_byte_ms`
  (default 45s) guards the wait for the first byte; after that the window
  widens to `stream_idle_ms` (default 120s). A reasoning model that keeps
  producing is never touched — only silence is. A timer firing mid-stream
  aborts the upstream and truncates the response (headers are already out;
  nothing else is possible), recording exactly one failure — the `finish`
  empty-probe yields via the settled flag, so accounts are never
  double-booked. Client disconnects before the first byte clean up silently
  and are **not** charged to the provider.
- Two latent 0.2.8 defects fixed en route: the `pipe` never forwarded upstream
  errors (a stream reset before the first chunk left the client hanging — now
  it fails over), and the probe decoded chunks with `chunk.toString('utf8')`,
  which degrades to comma-separated decimal garbage on runtimes where
  `Readable.fromWeb` yields bare `Uint8Array` (every real stream would have
  been judged empty); decoding now goes through `TextDecoder`.
- Policy keys: `stream_first_byte_ms` / `stream_idle_ms` (exposed in
  `/gate/version` and the snapshot); the never-wired `first_prompt_watchdog_ms`
  default was removed.

## 0.2.8 — 2026-10-26

**Empty-response guard.** Some free models answer `HTTP 200` with no content —
observed live on 2026-10-26: a `nemotron:free` 200-with-empty-body made the
engine record an empty assistant message and go idle, killing the turn in
place (and, because the half-finished tool pairing stayed in the message list,
poisoning later turns with `Messages with role 'tool' must be a response to a
preceding message with 'tool_calls'` errors). Two layers now:

- **Non-stream responses** (`content-type` is not `text/event-stream`): the
  body is checked for real-content evidence (non-empty
  `content`/`reasoning`/`tool_calls`) before it is forwarded. Empty → recorded
  as `error/empty` in the ledger and the chain moves to the next candidate —
  the request survives.
- **Streaming responses**: forwarding is untouched (still pipe, zero
  buffering). At `finish`, the forwarded bytes are scanned; a response with no
  real content counts as a free-pool failure → escalating cooldown (0.2.7)
  keeps the model out of the next requests. The turn itself is already spent —
  the guard is that every subsequent request skips the model. The success
  bookkeeping for free-pool candidates also moved to `finish`, so a
  post-hoc-empty response is no longer wiped out by a premature `noteAttempt(true)`
  (that ordering bug made the guard ineffective: every failure count was
  immediately reset).

Plugin-only release — panel untouched.

## 0.2.7 — 2026-10-26

**Free-pool cooldowns now escalate instead of resetting.** A free model that
keeps failing used to re-enter a fixed 600 s cooldown and — worse — when a
cooldown expired the whole record was deleted, handing the model a fresh
failure budget. A persistently rate-limited upstream (429 all day) therefore
burned 3 doomed attempts every ~10 minutes, forever (observed: two dead models
burned 12 attempts in 40 minutes). Now each model's consecutive-offense count
is remembered when a cooldown expires (the entry stays, `fails` resets, one
probe attempt is allowed); failing again re-enters cooldown at
`failure_cooldown_seconds × 2^(offenses−1)`, capped by the new
`free.cooldown_cap_seconds` (default 86400). One successful attempt clears the
record entirely, so a recovered upstream returns to the base cooldown. The
`/gate/free` runtime snapshot reports `offenses` per cooling ref so the panel
can show "how many times has this model re-entered cooldown". Config gains
`free.cooldown_cap_seconds` (60–604800); everything else is unchanged.
Plugin-only release — the panel extension is untouched.

## 0.2.6 — 2026-10-25

**Tier metadata now follows the chain — no manual upkeep.** The composer's
model popover used to show dashes for cost and release date, and (worse) a
fabricated `1M` context on `reeve/free`. GATE now exposes
`GET /gate/model-meta`: per-tier cost (input/output/cache read+write),
context/output limits, and release date, computed from the **first target of
the chain each tier maps to** — so editing a chain in the panel updates the
popover data too (GATE hot-reloads; the plugin refreshes on its existing
state poll and calls `provider.reload()` when the data changes, on engines
that expose it — older engines degrade to "next rebuild/restart"). The data
source is the models.dev payload GATE already fetches (6h TTL, zero new
outbound traffic); provider names are resolved through three levels
(exact key → `canonical_model_id` → globally unique model id). Anything the
catalog does not know is **omitted entirely** rather than guessed — the free
pool's popular models have no entries today, so `reeve/free` cost is $0 (free
by definition) with context falling back to the new `free.context_floor`
(default 131072), which stops the engine from letting sessions grow past what
the pool can actually serve. `buildTierModel` ships the same numbers as
cold-start fallback (`STATIC_TIER_META`); values written by hand under
`providers.reeve.models.*` in opencode.jsonc are never touched.

## 0.2.5 — 2026-10-25

**New tier `reeve/free`: the free-pool-only chain.** `default-fallback.json`
gains a `free-only` chain whose only target is `@free`, and `chain_for_model`
maps the new fifth tier `reeve/free` to it. The guarantee is structural: the
chain has no paid candidates, so when the free pool is disabled, empty, or every
candidate fails, the request ends in a 502 — it never falls through to a paid
target. Three new free-pool tests pin the success path (free candidates only,
zero paid upstream calls), the exhausted path (502, zero paid calls), and the
pool-disabled path (empty plan 502 with no upstream request). A unit test now
pins the bundled mapping to exactly the five tier keys.

**Panel (extension 0.1.15).** The `chain_for_model` editor shows a row for
`reeve/free`; the `free-only` chain card renders like any chain (its `@free`
row shows「免费模型池」). New audit item 45 pins the dedicated-chain card.

**Upgrade note.** The user-level `fallback.jsonc` replaces the bundled default
 wholesale (no per-key merge). Machines that already have one must add the two
keys by hand — `chains["free-only"] = { "targets": ["@free"] }` and
`chain_for_model["reeve/free"] = "free-only"` — or selecting `reeve/free`
returns 404.

## 0.2.4 — 2026-10-24

**Tier models expose reasoning-effort variants.** Every reeve tier
(`flash`/`standard`/`pro`/`multimodal`) now registers five variants —
`low`/`medium`/`high`/`xhigh`/`max` (`settings.reasoningEffort`), the same shape
the engine already accepts for configured providers. The composer shows the
variant submenu on `REEVE *` models; the engine translates the selection into a
`reasoning_effort` request field, and GATE keeps passing the body through
untouched except for `model` (asserted in tests). Upstreams that do not
understand a value fall through to the next chain candidate as usual.

**Dormant direct-model aliases removed from the bundled config.**
`default-fallback.json` no longer maps `zhipuai-coding-plan/glm-5.3` →
`reasoning` and `zhipuai-coding-plan/glm-5.3-flash` → `standard` in
`chain_for_model`; only the four `reeve/*` tiers remain. Those aliases could
only fire if a request naming the raw provider model reached GATE, which the
current topology never does (direct provider selection bypasses GATE). A unit
test pins the bundled mapping to exactly the four tier keys. Existing machine
configs that still carry the two keys keep working — the panel shows them as
read-only "other mappings" and preserves them on save; delete them from
`~/.config/opencode/reeve/fallback.jsonc` to drop the rows.

**Terminology (extension 0.1.14).** The Chinese UI no longer calls the free
pool「免费车道」(a literal "free lane") — it is now「免费模型池」with English
"Free pool"; audit and host-audit assertions, README and docs updated to match.
GATE's provider `lane` concept is 通道 in Chinese docs, no longer 车道.

## 0.2.3 — 2026-10-23

**Skill descriptions are real text again.** The review skill's frontmatter used
YAML folded scalars (`description: >`), but the tiny frontmatter parser only
understood single-line values, so the engine (and the host's skill list) saw the
literal string `>`. The parser is unchanged; both descriptions are now
single-line. Added a unit test that fails if any bundled agent/skill description
is missing, a placeholder, or not localized (English host → `description_en`,
Chinese host → `description`).

## 0.2.2 — 2026-10-23

**The panel follows OpenChamber's language now.** Every host-visible string in the
panel comes from one catalog (`en` source + `zh-CN` translation) keyed on
`ctx.locale`; technical identifiers (chain names, agent/provider/tier IDs,
`provider/model`, config keys, `@free`) are never translated. There is no
"English shell with Chinese errors" mode left: validation errors carry codes and
are rendered in the host language, and the HTML `lang` attribute follows the
host. Unknown locales fall back to English.

**Host-style layout (extension 0.1.13).** Section cards are gone — sections are
divider bands and only chains are raised cards. The type scale is 14/13/12.5/11.5,
model rows are single-line (provider ID hidden at 306px width, full ref kept in
`title`), controls size to their content (numeric 5.5rem, selects 14rem), booleans
are checkbox rows, and the save bar is page-level so switching to Stats/Tasks
never loses an unsaved edit. Stats rows stack into two lines at 306px; the
task filter bar and free-lane provider status use host tokens and status dots.
Fixed a `[hidden]`-vs-`display:flex` bug that showed inactive tabs, a collapsed
tier-mapping select (percentage width resolved against a shrink-to-fit parent),
and a first-paint race that could render the free lane as "runtime not ready".

**Plugin-visible strings follow the same locale.** GATE config problems, config
read errors, free-lane discovery errors, ledger read errors, endpoint bootstrap
details and the manual-tier migration warning are localized from
`options.locale` (default `auto`): OpenChamber `settings.json` → `REEVE_LOCALE` /
`OPENCODE_LOCALE` / `LANG` → English. Agent and skill descriptions use
`description_en` when the host is English; prompt bodies stay unchanged. Upstream
provider errors are still passed through verbatim.

Extension 0.1.13 finishes the localization sweep: the free-lane "max" input
placeholder ("default 3") now comes from the catalog, and `check.mjs` rejects
hard-coded `placeholder` / `ariaLabel` / `aria-label` strings in panel sources.
Extension 0.1.12 fixed one label: a failed refresh reads "Refresh failed"
instead of "Panel failed to start".

## 0.2.1 — 2026-10-23

English tier labels and panel identity. The four engine-visible model names are now
`REEVE flash`, `REEVE standard`, `REEVE pro`, and `REEVE multimodal` (no
Chinese parentheticals), and the OpenChamber panel is titled `REEVE` instead of
`REEVE 编排`. Panel extension 0.1.10 also switches to a card-based layout matching
OpenChamber's settings pages (surface cards, compact rows, chain cards, advanced
diagnostics folded away). No routing behavior change.

## 0.2.0 — 2026-10-23

**Breaking: the `reeve/manual` tier is removed.** The composer's model picker
already selects any model per session, so a fixed single-target tier added
nothing: it pinned one model (zhipu glm-5.3-flash) with no fallback and turned
any provider failure into a bare 502. Four tiers remain — `reeve/flash`,
`reeve/standard`, `reeve/pro`, `reeve/multimodal`. The top-level default is now
`reeve/standard`; `foreman` no longer pins a model and follows the session
selection; the bundled config drops the `manual` chain, `agents.foreman`, and
the `chain_for_model["reeve/manual"]` entry. The plugin logs a warning when it
still sees a stale manual registration. Migrate: change
`"model": "reeve/manual"` to `reeve/standard` and remove the manual entries
from your `fallback.jsonc`.

**Tier context limits are real now.** All tiers were hardcoded to
200k context / 32k output while every paid chain candidate (GLM-5.3(-flash),
DeepSeek V4 Flash, LMUAI GLM) is 1M context; the picker showed 200k for a tier
whose direct-connect model shows 1M, triggering compaction far too early.
Tiers now declare 1,000,000 / 131,072 — the minimum across paid candidates
(the dynamic free pool does not participate in static limits).

Panel extension 0.1.9 (same release): full redesign to OpenChamber's settings
language — the panel UI is English; technical identifiers (chains, agents, providers,
tier models) keep their original IDs so the panel matches the config; chain cards, an editable `chain_for_model` surface replacing
the non-functional `agent → chain` section, advanced fields folded away, a
diagnostics disclosure, and save-fidelity fixes (unknown policy/chain keys are
preserved, only changed sections are rewritten, `chain_for_model` is compared
on apply, chain deletion refuses to silently drop tier mappings).

## 0.1.15 — 2026-10-23

**Open-source release readiness: documentation, CI reliability, and release notes.**
No runtime behavior change. The public READMEs now describe 0.1.14/0.1.15
accurately (five tiers, `reeve/manual`, GATE image routing, dynamic models.dev
free filtering, 9 agents/8 subagents), and no longer link to development records
that are excluded from the public tree. `plugin/README.md` was rewritten for the
current GATE architecture (no Bifrost/proxy/chain.json). CI retries only the
known CDP-startup flake, publishes create a GitHub Release from this changelog,
and the extension release (0.1.6) carries its license, a checksum, and release
notes; extension/pack releases no longer take the repository "Latest" badge.

## 0.1.14 — 2026-10-23

**Free image filtering is dynamic now, not a static allowlist.** `free.require_image`
uses `free.modality_url` (default `https://models.dev/api.json`) to read each
candidate's `modalities.input`; only image-capable free models are expanded.
The metadata is cached for `modality_ttl_seconds` (default 6h), a failed refresh
keeps the last good map, and if no map was ever fetched the free lane falls back
to paid instead of guessing. This removes the hand-maintained `free.image_models`
list from 0.1.13. OpenCode Zen's `/models` only returns IDs (no modalities), which
is why the previous implementation needed a static list; models.dev and
OpenRouter have the metadata.

## 0.1.13 — 2026-10-22

**Five tiers, image routing, image-only free pool.** The plugin now registers
`reeve/flash`, `reeve/standard`, `reeve/pro`, `reeve/manual`, and
`reeve/multimodal`; all declare image input. GATE detects image parts in the
request body and routes `reasoning` image requests to the `vision` chain for
that request only — the session model and composer selection do not change.
`reeve/manual` is a single-target chain for foreman (no automatic fallback).
The free pool now requires image-capable models (`free.require_image` +
`free.image_models`), so text-only free models such as `big-pickle` never enter
the pool. Added a hidden `looker` subagent on `reeve/multimodal` for images/PDFs
on disk; pasted images are handled by the GATE route. Chains: standard cost-first
(zhipu → lmuai → @free → deepseek), reasoning reliability-first (zhipu → deepseek
→ lmuai → @free), free-first (@free → zhipu → lmuai → deepseek), manual
(zhipu glm-5.3-flash only), vision (same as standard). xxyapi-deepseek, nvidia,
xiaomi, and alibaba-cn are removed from the production fallback config.

## 0.1.12 — 2026-10-22

**Fix the deployable artifact: `provision.json` still pinned 0.1.10.** The
0.1.11 npm package carried the four-tier code but its `provision.json` still said
`0.1.10`, so `ocrc remote apply --with-components` installed the old component.
`provision.json` is now 0.1.12, and `plugin/test/unit.mjs` asserts its version and
`enginePlugin.spec` match `package.json` so this cannot drift silently again.

## 0.1.11 — 2026-10-22

**Four tiers with cost-appropriate agent allocation; chain names are strategies.**
The plugin now registers `reeve/flash`, `reeve/coding`, `reeve/pro`, and
`reeve/multimodal`. The fallback chains were renamed from legacy `tier1`/`tier2a`
to `reasoning` / `coding` / `free-first` / `vision` / `fallback`. Bundled agents
now split work by cost: planner/advisor/critic use `reeve/pro` (strong reasoning),
foreman/executor/reviewer use `reeve/coding` (mid-tier), and scout/librarian use
`reeve/flash` (free-first). The top-level default model is `reeve/coding`, so bare
runs and the composer no longer fall into the strongest reasoning chain. The
bundled fallback config and the user config are updated together; engine configs
must remove per-agent `model` overrides so the plugin's allocation applies.

## 0.1.10 — 2026-10-22

**Fix: the panel's "已生效" waited on the 60-second stats cadence.** The
snapshot's gate section was only refreshed by the stats loop (60s), so a
real-host save (GATE hot-reloaded in ~1s) showed "没生效" after the panel's 30s
timeout — the preview harness' echoed write hid it. A lightweight gate-state
refresh now polls the in-process snapshot (or loopback `/gate/version` for a
reused GATE) every 2s and flushes the snapshot only when the signature changes.
The new real-host safe save test (`scripts/host-audit.mjs --save`) caught this:
backup → add a temp chain in the panel → save → assert GATE `chain_targets`
changed → restore in `finally` with a sha256 check.

## 0.1.9 — 2026-10-22

**Fix: OpenRouter/NVIDIA providers pointed at a doubled "/v1".** Their base URLs
already end in `/v1`, but the provider blocks did not set `path`, so GATE called
`https://openrouter.ai/api/v1/v1/chat/completions` (404). The bundled default now
sets `"path": "/chat/completions"` for both; the user config was updated in the
same commit. Ops: the extension is 0.1.4 (306px host-sidebar layout: secondary row
meta is hidden so the `@free` title/badge stay one line).

## 0.1.8 — 2026-10-22

**Fix: a 400 from zen meaning "model unavailable" is now a failover, not a caller error.**
Zen answers unknown free models with HTTP 400 + `Model is unavailable.`; the
classifier treated any 400 as non-retryable, so a dead free candidate aborted the
request instead of falling through to paid. The always-retry patterns now cover
`Model is unavailable` / `model does not exist` (and the ALWAYS table is a
`[regex, reason]` pair list so inserting a rule cannot shift the reasons).
The real-host acceptance step ② is honest about the passthrough shape gate:
a non-engine caller gets 403 from the free tier, so ② now asserts the free lane
was attempted and the chain fell through to paid; the engine-side free success is
proven by ③f.

## 0.1.7 — 2026-10-22

**GATE grows a native free lane (`@free`) and 9router is retired.** Chains can
now write `@free`; GATE expands it at request time into the currently
discoverable, non-cooling, keyed free candidates. The chain file no longer
stores a list that rots, and there is no sidecar daemon to keep alive.

- **Free lane** (`plugin/src/gate/free.js`): discovery from the public
  OpenCode Zen list (`-free`/`big-pickle`, minus `deepseek-v4-flash-free`) and
  the OpenRouter catalog (`:free`), plus a static whitelist for NVIDIA (its
  free tier is account quota, not a model marker). TTL cache; a failed refresh
  keeps the last good list and reports the error. Expansion order: `prefer`
  (full ref or bare model id) → provider/discovery order; `deny` never
  expands. Free attempts are capped at `min(free.max, max_fallback_attempts-1)`
  so a paid fallback always gets one slot (default 3 free + 1 paid). Failed
  free models cool down globally (3 consecutive failures → 600s); when every
  free candidate is cooling/unkeyed/unavailable the request goes straight to
  paid. Dynamic chains do not use the index-based sticky pointer; per-ref
  cooldowns carry the state instead.
- **`/gate/free`** exposes the runtime picture (providers, discovery errors,
  current expansion, cooldowns) and the plugin projects it into the snapshot;
  `GET /v1/models` now includes discovered free models so the panel's picker
  can pin them. `/gate/version` carries the `free` config block for the
  panel's applied check.
- **9router retired**: provider/targets removed from the shared fallback
  config, `setup-9router.mjs` deleted, autostart removed on both machines,
  acceptance steps rewritten around the direct free lane. MiMo Code Free
  (`mmf/mimo-auto`) was the one zero-config provider that came with 9router;
  it is intentionally dropped.
- **Panel** (`extensions/reeve` 0.1.3): a 免费车道 card (enable, slot count
  with the budget rule, discovery providers + key/readiness, prefer/deny,
  NVIDIA whitelist, refresh/failure knobs, live expansion), `@free` rendered
  as an automatic row in chains, and the applied check now compares
  `chain_targets` + `policy` + `free` against what was saved (the old
  name-only check reported "applied" even when candidate edits never reached
  GATE). Fixes from the multimodal review: light-mode selected-row contrast,
  shared right edge for controls, narrow-viewport stacking, dark input
  surfaces, ledger row affordances/hairlines, per-section dirty markers,
  free-lane error banner, snapshot/config error recovery.
- **Verification**: 15 free-lane tests, 26 gate tests (new concurrency cases:
  40 parallel requests, one-advance dedupe, abort isolation), a two-round
  soak script (`scripts/soak-gate.mjs`: no second-round heap growth), an
  isolated-engine lifecycle acceptance (`scripts/accept-lifecycle.mjs`:
  workspace eviction no longer closes GATE), a 39-item UI audit with
  programmatic assertions (console/overflow/tokens/contrast/a11y) wired into
  CI with headless Chrome, and a daily upstream-catalog sentinel.
- **Docs**: `docs/FREE-LANE.md`, `docs/GATE.md` rewritten for 0.1.7,
  rollback manual updated with the 9router removal steps.

## 0.1.6 — 2026-10-22

**Fix: the proxy no longer disappears with the workspace that started it.** GATE
is an engine-level service, but it used to be closed by the plugin instance that
started it. The engine loads plugins **per workspace** and evicts idle locations
(`location services evicted`); on both machines that silently took port 18080
down while the engine kept running, so any *other* live workspace would get
connection-refused from then on (its plugin instance had reused the GATE and
never re-probed — permanent until an engine restart). Unloading now calls
`detach()`: the listener and the config watcher stay, already-idle keep-alive
sockets are swept, and the listening handle is `unref`ed so one-shot processes
(`opencode run`) still exit at once — a child-process regression test pins both
halves. `dispose()` remains the explicit stop used by tests and upgrades.

**Fix: the reported plugin version could lie.** `PLUGIN_VERSION` was a hand-copied
constant next to `package.json`'s `version`; 0.1.5 shipped with the constant still
saying `0.1.4`, so both ends' snapshots (and the panel's version reading) reported
the old number. The constant is now **derived from `package.json`** at load time,
with a unit test that fails if the two ever diverge again.

## 0.1.5 — 2026-10-22

**Bifrost retired; the proxy layer is now GATE only — plain JS inside the
plugin (no binary, no separate service, no platform pins).** One delivery:
retire + native proxy + panel UI.

- **Removed**: `src/proxy.js` (Bifrost pins/fetch/spawn/converge/supervise),
  `src/chain.js` (chain file ↔ `routing_rules`), `default-chain.json`,
  `proxy/` (Bifrost app config), `scripts/bifrost-sync-config.sh`,
  `scripts/served-model.*`, and their tests. `provision.json` loses the
  `bifrost` artifact and its `verify` entry (`host.os` gains `win32`: no
  platform binary any more).
- **Stats** now read the GATE ledger (`~/.reeve/gate.jsonl`, JSONL, one row per
  attempt) instead of `/api/logs`: request/attempt two-level rollups, fallback
  hops, per-chain/per-provider/per-model attribution. Ledger rows gained `req`
  (call id) and `n` (attempt ordinal) so fallback depth is visible.
- **GATE reuse**: the engine loads plugins per workspace, so one machine can
  have several plugin instances. `probeGate` checks `/gate/version` first —
  healthy GATE is reused (`reused: true`) instead of racing for the port and
  reporting a false "not ready"; only the instance that started it disposes it.
  `/gate/version` now carries the full runtime picture (`chain_targets`,
  `agents`, `chain_for_model`, `default_chain`, `policy`, `port`).
- **Panel** (`extensions/reeve` 0.1.2): the chain editor now edits the GATE
  config (`~/.config/opencode/reeve/fallback.jsonc`) — per-chain candidate
  order, agent→chain mapping, policy, add/remove chain — and **only rewrites
  the sections it changed**, keeping hand-written comments and layout
  (`fallback-edit.js`, unit-tested; write-time self-check refuses bad JSON).
  Stats tab shows GATE attribution. New `preview/` harness renders the real
  panel against a fake host (read = real snapshot/config, write = memory by
  default) for local visual review.
- **Tests**: `test/wiring.mjs` (gate really starts / snapshot gate section /
  stats read the ledger / busy port reported / reuse / ≤5s hot reload),
  `test/runtime.mjs` (terminal-state attribution incl. wall-clock `timedOut`,
  tool-result paths, endpoint bootstrap, hydrate truncation), `test/guard.mjs`
  (static guard against Bifrost coming back), rewritten `test/stats.mjs`, plus
  classify/lanes edge cases. Coverage ratchets up: global 95.7/79.5/96.5.
- `scripts/accept-gate.sh`: real-host acceptance ①–⑨ (9router health → direct
  free call → GATE surface → engine through GATE → fault-injection downgrade →
  per-session stickiness → cooldown bookkeeping → ≤5s hot reload → paid direct
  call → **Bifrost process count = 0**). `scripts/setup-9router.mjs` installs/
  supervises 9router (pinned) **without any console window** (Windows: hidden
  spawn + logon VBS; Linux: `--unit-print`).

## 0.1.4 — 2026-10-21

- The self-hosted proxy is now **per platform**: `BIFROST_PINS` carries
  `linux-x64` (values unchanged) and `win32-x64` (Bifrost 2.3.0, downloaded and
  started live on a Windows dev machine — `/api/version` 200). `proxyPaths` /
  `ensureBinary` / `startOwnedProxy` thread the platform pin; an unpinned
  platform makes the proxy layer report itself unavailable instead of
  installing a foreign binary.
- New tests: platform pin selection and shape, pin pass-through into `spawn`
  and the binary filename, a `startOwnedProxy` smoke test (launch / reuse /
  unsupported-platform degradation), and a drift guard binding
  `provision.json`'s Bifrost artifact — plus `version`, `enginePlugin.spec` and
  `constants.js`'s `PLUGIN_VERSION` — to the package version.
- Fix: `dispose` threw whenever the chain-watch / supervisor timers were armed
  (`clearInterval` returns `undefined`, so `.catch` on it failed) — cleanup is
  best-effort per entry now, so one failing cleanup no longer skips the rest.
- Coverage ratchet in the same commit: `startOwnedProxy` now actually runs in
  tests (it previously never did, so v8 did not count its branches at all), and
  the newly-honest denominator is covered to 89% branches — the floors move to
  95/89/93 for `plugin/src/proxy.js` and 89/78/89 globally.
- No behaviour change on Linux: pin values, paths and spawn arguments are
  byte-for-byte identical to 0.1.3.

## 0.1.3 — 2026-10-20

- Open-source hygiene: English `README.md` (the Chinese original is
  `README.zh-CN.md`), `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`,
  this changelog, issue/PR templates and Dependabot.
- Biome lint-only gate (`npm run lint`) in CI; formatting is not enforced.
- No runtime behaviour change: the plugin, agents, skills and extension are the
  same code as 0.1.2.

## 0.1.2 — 2026-10-20

- `plugin/provision.json`: the installation contract read by ocrc — plugin
  spec and directory fallback, Bifrost artifact (v2.3.0, sha256, destination),
  extension zip, and post-install verification.
- Public tree export and the `reeve-0.1.1` / `reeve-latest` extension release
  (`reeve.zip` plus the `reeve` branch for self-updating installs).
- Docs scrubbed for the public tree; any `omo` prompt literal replaced by a
  paraphrase.

## 0.1.1 — 2026-10-19

- First CI-published release with npm Trusted Publishing (OIDC) and SLSA
  provenance.
- Plugin tests grew to 135; the engine config sample gained a validation gate;
  the extension build is checked byte-for-byte against `src/`.

## 0.1.0 — 2026-10-18

- First publish (manual, bootstrap of the Trusted Publisher): plugin, agents,
  review skill, ledger/ledger gates, Bifrost proxy chain, openchamber console.
