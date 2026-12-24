#!/usr/bin/env node
// Gate for the ZCode plugin packaging (zcode/ + root marketplace.json).
//
//   node scripts/check-zcode-pack.mjs
//
// What it asserts:
//   1. root marketplace.json parses and lists the `reeve` plugin, sourced from
//      ./zcode, and the entry name matches the plugin manifest name
//   2. zcode/.zcode-plugin/plugin.json parses; name is valid; agents/ and
//      skills/ paths stay inside the plugin root and exist
//   3. agents/ is exactly the pure-reeve set (advisor, critic, ocr-reviewer),
//      and every *.md carries frontmatter with a name matching its file stem
//      and a description
//   4. skills/ocr-review/SKILL.md carries frontmatter name/description
//   5. every sha256 in references/SHA256SUMS matches the file on disk, and the
//      listed set is exactly the rubric files present
//   6. the ZCode rubric copies match plugin/skills/review byte-for-byte (same
//      set, same sha256) so the two distributions cannot drift
//
// Exit 1 on any violation.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MARKETPLACE = join(ROOT, "marketplace.json");
const PLUGIN_DIR = join(ROOT, "zcode");
const MANIFEST = join(PLUGIN_DIR, ".zcode-plugin", "plugin.json");
const CANONICAL_RULES = join(ROOT, "plugin", "skills", "review");

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
// Pure reeve: the three subagent personas in ZCode form. Nothing else ships.
const EXPECTED_AGENTS = ["advisor.md", "critic.md", "ocr-reviewer.md"];
const failures = [];

function fail(message) {
  failures.push(message);
}

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function insideRoot(root, target) {
  const rel = relative(root, resolve(target));
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && rel !== "..");
}

function readJson(path, label) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    fail(`${label}: cannot read ${path}`);
    return null;
  }
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      fail(`${label}: not a JSON object`);
      return null;
    }
    return value;
  } catch (error) {
    fail(`${label}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
    return null;
  }
}

function frontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return null;
  const out = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

function checkAgents(root, manifest) {
  const declared = typeof manifest.agents === "string" ? manifest.agents : "./agents";
  const dir = resolve(root, declared);
  if (!insideRoot(root, dir)) {
    fail(`agents path escapes the plugin root: ${declared}`);
    return;
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    fail(`agents directory missing: ${declared}`);
    return;
  }
  const files = readdirSync(dir).filter((name) => name.endsWith(".md")).sort();
  if (files.length === 0) fail("agents directory has no .md files");
  if (files.join(",") !== EXPECTED_AGENTS.join(",")) {
    fail(`agents must be exactly ${EXPECTED_AGENTS.join(" / ")} (got ${files.join(" / ") || "none"})`);
  }
  for (const name of files) {
    const stem = name.slice(0, -3);
    const text = readFileSync(join(dir, name), "utf8");
    const fm = frontmatter(text);
    if (!fm) {
      fail(`agent ${name}: missing frontmatter`);
      continue;
    }
    if (fm.name !== stem) fail(`agent ${name}: frontmatter name '${fm.name ?? ""}' does not match file stem '${stem}'`);
    if (!fm.description) fail(`agent ${name}: missing frontmatter description`);
  }
}

function checkSkill(root, manifest) {
  const declared = typeof manifest.skills === "string" ? manifest.skills : "./skills";
  const skillsDir = resolve(root, declared);
  if (!insideRoot(root, skillsDir)) {
    fail(`skills path escapes the plugin root: ${declared}`);
    return;
  }
  const skillDir = join(skillsDir, "ocr-review");
  const skillFile = join(skillDir, "SKILL.md");
  if (!existsSync(skillFile)) {
    fail("skills/ocr-review/SKILL.md is missing");
    return;
  }
  const fm = frontmatter(readFileSync(skillFile, "utf8"));
  if (!fm) fail("skills/ocr-review/SKILL.md: missing frontmatter");
  else {
    if (fm.name !== "ocr-review") fail(`skills/ocr-review/SKILL.md: frontmatter name '${fm.name ?? ""}' != 'ocr-review'`);
    if (!fm.description) fail("skills/ocr-review/SKILL.md: missing frontmatter description");
  }

  const refsDir = join(skillDir, "references");
  const sumsFile = join(refsDir, "SHA256SUMS");
  if (!existsSync(sumsFile)) {
    fail("skills/ocr-review/references/SHA256SUMS is missing");
    return;
  }
  const listed = new Map();
  for (const line of readFileSync(sumsFile, "utf8").split(/\r?\n/)) {
    const match = line.match(/^([a-f0-9]{64})\s+\*?(.+)$/);
    if (match) listed.set(match[2].trim(), match[1]);
  }
  const disk = readdirSync(refsDir).filter((name) => name.endsWith(".md")).sort();
  if (disk.length === 0) fail("skills/ocr-review/references has no rubric files");
  if (listed.size !== disk.length) fail(`SHA256SUMS lists ${listed.size} files, references/ has ${disk.length}`);
  for (const name of disk) {
    const expected = listed.get(name);
    if (!expected) {
      fail(`SHA256SUMS: ${name} is not listed`);
      continue;
    }
    const actual = sha256(readFileSync(join(refsDir, name)));
    if (actual !== expected) fail(`SHA256SUMS: ${name} hash mismatch`);
    const canonical = join(CANONICAL_RULES, name);
    if (!existsSync(canonical)) fail(`plugin/skills/review/${name} is missing (parity with zcode skill)`);
    else if (sha256(readFileSync(canonical)) !== actual) fail(`zcode skill ${name} differs from plugin/skills/review/${name}`);
  }
  const canonical = readdirSync(CANONICAL_RULES).filter((name) => name.endsWith(".md") && name !== "SKILL.md");
  for (const name of canonical) {
    if (!disk.includes(name)) fail(`plugin/skills/review/${name} is missing from zcode skill`);
  }
}

const marketplace = readJson(MARKETPLACE, "marketplace.json");
const manifest = readJson(MANIFEST, "zcode/.zcode-plugin/plugin.json");

if (marketplace) {
  if (typeof marketplace.name !== "string" || marketplace.name.trim().length === 0) {
    fail("marketplace.json: missing name");
  }
  const entry = Array.isArray(marketplace.plugins)
    ? marketplace.plugins.find((item) => item && item.name === "reeve")
    : undefined;
  if (!entry) {
    fail("marketplace.json: no plugin entry named 'reeve'");
  } else if (entry.source !== "./zcode") {
    fail(`marketplace.json: reeve entry source should be './zcode' (got ${JSON.stringify(entry.source)})`);
  }
}

if (manifest) {
  if (typeof manifest.name !== "string" || !NAME_RE.test(manifest.name)) {
    fail(`plugin.json: invalid name ${JSON.stringify(manifest.name)}`);
  }
  if (typeof manifest.version !== "string" || manifest.version.trim().length === 0) {
    fail("plugin.json: missing version");
  }
  const entry = Array.isArray(marketplace?.plugins)
    ? marketplace.plugins.find((item) => item && item.name === "reeve")
    : undefined;
  if (entry && entry.name !== manifest.name) {
    fail(`marketplace entry name '${entry.name}' != plugin manifest name '${manifest.name}'`);
  }
  checkAgents(PLUGIN_DIR, manifest);
  checkSkill(PLUGIN_DIR, manifest);
}

if (failures.length > 0) {
  console.error(`zcode pack gate failed: ${failures.length} problem(s)`);
  for (const message of failures) console.error(`  ${message}`);
  process.exit(1);
}
console.log("zcode pack gate: clean (marketplace.json + zcode/ agents + ocr-review skill)");
