# REEVE for ZCode

ZCode plugin packaging of REEVE 0.5.0 content: the three reeve subagent
personas (critic / advisor / ocr-reviewer) and the 64-rubric review skill, as
one installable plugin. Pure reeve — nothing else.

Not included here (by design):

- **plan-gate** — opencode-only in 0.5.0; no gate ships in ZCode.
- **foreman** — ZCode's primary agent is not replaceable; workflows and plan
  mode cover orchestration.

## Contents

```
.zcode-plugin/plugin.json   ZCode manifest (name: reeve)
agents/                     advisor / critic / ocr-reviewer
skills/ocr-review/          64 rule docs under references/ + SKILL.md
```

The agent files are the ZCode-adapted versions (frontmatter: `model: inherit`,
`thoughtLevel`, `tools`), not the opencode-format `plugin/agents/*.md`.
`ocr-reviewer` is the ZCode name of the `reviewer` persona (it pairs with the
`ocr-review` skill). `skills/ocr-review/` is the ZCode fork of
`plugin/skills/review/` (same 64 upstream rule docs, verified by
`scripts/check-zcode-pack.mjs`).

## Install (ZCode)

1. Plugin Marketplace → Add → Add Plugin Marketplace → paste the GitHub repo
   `BD7PIL/reeve` (`marketplace.json` sits at the repo root).
2. Personal → `reeve` → REEVE → Install.
3. New session: subagents appear as `reeve:<name>` (plus bare names when no
   user-level agent claims them); the skill appears as `ocr-review`.

Plugin agents are namespaced by the plugin name (`reeve:critic`,
`reeve:advisor`, `reeve:ocr-reviewer`). The plugin is the single source:
remove the user-level copies under `~/.zcode/agents/` and
`~/.zcode/skills/ocr-review/` after install so bare names also come from the
plugin.

## Files and state

| Path | What |
|---|---|
| `../marketplace.json` | marketplace catalog (repo root) |
| `../scripts/check-zcode-pack.mjs` | packaging gate (manifest/catalog/frontmatter/SHA256SUMS) |
