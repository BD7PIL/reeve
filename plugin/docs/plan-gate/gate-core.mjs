// plan-gate 核心层：宿主无关纯函数模块（SPEC §1 词汇纪律——本文不含任何宿主交互面词汇）。
//
// 权威语义落点：reeve 仓 plugin/test/fixtures/decision-matrix.json（路径钉死，R2-1）。
// SPEC.md 头部 pin 该文件的 sha256；本模块逐行复现矩阵含义，不在此复制任何行文本。
//
// 零真实 IO / 零 CLI / 零宿主 API：store 读写经注入接口
//   io = { read(sessionId) -> string|null, write(sessionId, wholeFileContent) }
// io.write 由薄壳实现 tmp+rename 原子替换（SPEC §6）；io 抛出的写异常向上传播，
// 由薄壳按 §7 fail-closed 收敛（方向恒为拦）。唯一依赖：node:crypto。

import { createHash } from 'node:crypto';

/** §3 门禁迁移四值闭集。扩展枚举 = 核心变更。 */
export const TRANSITIONS = Object.freeze([
  'dispatch-review',
  'verdict-observed',
  'gate-check',
  'human-override',
]);

/** verdict 合法值（SPEC §2）。 */
export const VERDICT_DECISIONS = Object.freeze(['pass', 'reject']);

/** §9 可调参数默认值：cap 默认 3、pendingTtlMinutes 默认 30。调整任一 = 核心变更。 */
export const DEFAULT_CAP = 3;
export const PENDING_TTL_MS = 30 * 60 * 1000;

/**
 * D1：规范哈希 = artifact 盘上现字节的 sha256（hex 小写）。
 * 只绑盘上字节，绝不哈希呈现给评审方的转述文本。
 * 入参：Uint8Array/Buffer，或按 UTF-8 编码的 string。
 */
export function canonicalPlanHash(bytes) {
  const hash = createHash('sha256');
  hash.update(typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes);
  return hash.digest('hex');
}

/**
 * D2：pending 逻辑键 = `<rootSessionId>:<toolCallId>`。
 * store 一根会话一文件，物理 pending 对象以 toolCallId 单独作键（会话 id 在文件名里）。
 */
export function pendingKey(sessionId, toolCallId) {
  return `${sessionId}:${toolCallId}`;
}

/**
 * D2：pending TTL 判定。距派发时刻超过 TTL 即过期；恰好等于 TTL 未过期。
 * 条目缺失或 ts 非数 → 按过期（fail-closed）。
 */
export function isPendingExpired(entry, nowMs, ttlMs = PENDING_TTL_MS) {
  if (!entry || typeof entry !== 'object' || !Number.isFinite(entry.ts)) return true;
  return nowMs - entry.ts > ttlMs;
}

/** §6 store 全字段记录的初始形态（文件缺失时的无记录基线）。 */
export function freshStoreRecord({ planPath = '', cap = DEFAULT_CAP, now = 0 } = {}) {
  return {
    planPath,
    pending: {},
    verdicts: [],
    rounds: 0,
    parseFailures: 0,
    cap: Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_CAP,
    updatedAt: now,
  };
}

/**
 * §6 顶层形状校验（顶层字段缺失或类型不符 = 无记录；深层字段不在此校验）。
 * 合法返回原值，否则返回 null。
 */
export function validateStoreRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.planPath !== 'string') return null;
  if (!value.pending || typeof value.pending !== 'object' || Array.isArray(value.pending)) return null;
  if (!Array.isArray(value.verdicts)) return null;
  if (!Number.isFinite(value.rounds) || value.rounds < 0) return null;
  if (!Number.isFinite(value.parseFailures) || value.parseFailures < 0) return null;
  if (!Number.isFinite(value.cap) || value.cap <= 0) return null;
  if (!Number.isFinite(value.updatedAt)) return null;
  return value;
}

/**
 * 注入读：io.read(sessionId) 返回文件全文或 null（缺失）。
 * - 缺失 → {ok:true, record:fresh, fresh:true}（「无记录」基线，不视为 torn；调用方可借 fresh 吵日志）
 * - JSON 解析失败 / 形状不过 → {ok:false, ...}（torn；自动化迁移绝不重建，唯一可重建者 = 人工 override）
 * - io.read 抛错 → {ok:false, reason:'read-error'}（§7 未知错误朝拦截方向收敛）
 */
export function readStore(io, sessionId, { cap } = {}) {
  let raw;
  try {
    raw = io.read(sessionId);
  } catch (error) {
    return { ok: false, reason: 'read-error', error };
  }
  if (raw == null) return { ok: true, record: freshStoreRecord({ cap }), fresh: true };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'unparseable' };
  }
  const record = validateStoreRecord(parsed);
  if (!record) return { ok: false, reason: 'shape-invalid' };
  return { ok: true, record };
}

/**
 * 注入写：每次变更整文件重写（原子替换语义由 io.write 薄壳承担），调用前刷新 updatedAt。
 * record 不过形状校验 → 抛 TypeError（程序错误，不是运行期容错对象）。
 */
export function writeStore(io, sessionId, record) {
  if (!validateStoreRecord(record)) {
    throw new TypeError('writeStore: record fails the store schema');
  }
  io.write(sessionId, JSON.stringify(record, null, 2));
}

// ── §4 verdict 双通道解析契约 ────────────────────────────────────────────────

function fenceBlocks(text) {
  const re = /```[ \t]*(?:json)?[ \t]*\n?([\s\S]*?)```/g;
  return Array.from(text.matchAll(re), (m) => m[1]);
}

/**
 * JSON 通道：尾部围栏代码块内的结构化 JSON；```json 与裸 ``` 均接受，块前后允许散文。
 * decision 非 pass|reject 合法值 → 解析失败。planPath/round/findings 仅审计，不参与门禁判定。
 */
export function parseJsonChannel(text) {
  if (typeof text !== 'string' || text.length === 0) return { ok: false, error: 'no-text' };
  const blocks = fenceBlocks(text);
  if (blocks.length === 0) return { ok: false, error: 'no-fenced-block' };
  let obj;
  try {
    obj = JSON.parse(blocks[blocks.length - 1]);
  } catch {
    return { ok: false, error: 'json-parse-failed' };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'not-an-object' };
  const { decision } = obj;
  if (decision !== 'pass' && decision !== 'reject') return { ok: false, error: 'decision-not-legal' };
  return { ok: true, decision };
}

/**
 * 散文通道：最后一段散文的末行解析为 pass / reject（围栏块内不算散文）。
 * 判词双语言：英文 pass/reject + critic 契约的中文末行判词「通过 / 不通过」（critic.md 三节）。
 * reject / 不通过 先判（「不通过」含「通过」子串）；末行同时含两判词按 reject（fail-closed）；
 * 解析不出 → 解析失败。
 */
export function parseProseChannel(text) {
  if (typeof text !== 'string' || text.trim().length === 0) return { ok: false, error: 'no-text' };
  const stripped = text.replace(/```[ \t]*(?:json)?[ \t]*\n?[\s\S]*?```/g, '\n');
  const lines = stripped
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return { ok: false, error: 'no-prose-line' };
  const last = lines[lines.length - 1].toLowerCase();
  if (/(^|[^a-z])reject([^a-z]|$)/.test(last) || last.includes('不通过')) return { ok: true, decision: 'reject' };
  if (/(^|[^a-z])pass([^a-z]|$)/.test(last) || last.includes('通过')) return { ok: true, decision: 'pass' };
  return { ok: false, error: 'prose-line-unresolvable' };
}

/**
 * 双通道合议（§4 判定规则）：一致采之；不一致按 reject；任一通道解析失败
 * （含只有单通道可解析）→ 解析失败，走 D3 机制。
 */
export function resolveReviewOutput(text) {
  const json = parseJsonChannel(text);
  const prose = parseProseChannel(text);
  if (json.ok && prose.ok) {
    const disagree = json.decision !== prose.decision;
    return {
      kind: 'verdict',
      decision: disagree ? 'reject' : json.decision,
      channels: { json: json.decision, prose: prose.decision },
      disagree,
    };
  }
  return {
    kind: 'parse-failure',
    channels: { json: json.ok ? json.decision : null, prose: prose.ok ? prose.decision : null },
    errors: [json.ok ? null : json.error, prose.ok ? null : prose.error].filter(Boolean),
  };
}

// ── 四个 transition ──────────────────────────────────────────────────────────

/**
 * dispatch-review：派发评审被观测到，记 pending。
 * input = { toolCallId, artifactPath, artifactHash, now }
 * artifactHash = 派发时点盘上字节的 canonicalPlanHash；路径不可解析 / 不可读时传 null（D1 的读盘责任在薄壳）。
 */
export function dispatchReview(io, sessionId, input) {
  const base = { transition: 'dispatch-review' };
  const read = readStore(io, sessionId);
  if (!read.ok) {
    // torn store：不记 pending，绝不重建，撕裂文件原样保留
    return {
      ...base,
      decision: 'ignore',
      reason: 'store unreadable; pending not recorded; only a human override may rebuild the store',
      wrote: false,
    };
  }
  const { toolCallId, artifactPath, artifactHash, now } = input;
  const artifactUsable =
    typeof artifactPath === 'string' &&
    artifactPath.length > 0 &&
    typeof artifactHash === 'string' &&
    artifactHash.length > 0;
  if (!artifactUsable) {
    // artifact 在派发时点不可解析：什么都不记（下一次 gate-check 将按无判决 deny）
    return {
      ...base,
      decision: 'ignore',
      reason: 'artifact unreadable at dispatch; nothing recorded; the next gate check denies as no-verdict-on-file',
      wrote: false,
    };
  }
  const record = read.record;
  const hadOtherPending = Object.keys(record.pending).length > 0;
  record.planPath = artifactPath;
  record.pending[toolCallId] = { hash: artifactHash, ts: now };
  record.updatedAt = now;
  writeStore(io, sessionId, record);
  return {
    ...base,
    decision: 'record',
    reason: hadOtherPending
      ? 'parallel dispatches are isolated by pending key'
      : 'pending recorded against current artifact bytes',
    wrote: true,
    record,
  };
}

/**
 * verdict-observed：评审真实结果被观测到，解析并落 store。
 * input = { toolCallId, output, now }；output = 评审输出全文（双通道解析是核心语义，不是薄壳责任）。
 * 检查顺序：torn → 无 pending → TTL 过期 → 双通道解析。判决只绑对应 pending 的 hash（派发时点字节）。
 */
export function observeVerdict(io, sessionId, input) {
  const base = { transition: 'verdict-observed' };
  const read = readStore(io, sessionId);
  if (!read.ok) {
    return {
      ...base,
      decision: 'ignore',
      reason: 'store unreadable; verdict ignored; only a human override may rebuild the store',
      wrote: false,
    };
  }
  const record = read.record;
  const { toolCallId, output, now } = input;
  const entry = record.pending ? record.pending[toolCallId] : undefined;
  if (!entry || typeof entry !== 'object') {
    // 无 pending 的观测：忽略，绝不绑定判决
    return {
      ...base,
      decision: 'ignore',
      reason: 'no pending entry for this call; the verdict is ignored',
      wrote: false,
    };
  }
  if (isPendingExpired(entry, now)) {
    // TTL 过期：孤儿清理（删条目），判决不得绑定
    delete record.pending[toolCallId];
    record.updatedAt = now;
    writeStore(io, sessionId, record);
    return {
      ...base,
      decision: 'ignore',
      reason: 'pending entry is older than the TTL; the verdict is ignored',
      wrote: true,
      record,
    };
  }
  const parsed = resolveReviewOutput(output);
  if (parsed.kind === 'parse-failure') {
    // D3 解析失败机制：rounds+1、pending 保留、重派恰一次；会话级连续第二次 → escalate
    record.rounds += 1;
    record.parseFailures += 1;
    record.updatedAt = now;
    writeStore(io, sessionId, record);
    return {
      ...base,
      decision: 'no-verdict',
      reason:
        record.parseFailures >= 2
          ? 'verdict unreadable on retry; escalate to a human'
          : 'verdict unreadable; exactly one re-dispatch of the review is allowed',
      wrote: true,
      record,
    };
  }
  // 落判决：verdict 绑 pending 的 hash；rounds+1；parseFailures 清零；删 pending
  const round = record.rounds + 1;
  record.verdicts.push({ hash: entry.hash, round, decision: parsed.decision, ts: now });
  record.rounds = round;
  record.parseFailures = 0;
  delete record.pending[toolCallId];
  record.updatedAt = now;
  writeStore(io, sessionId, record);
  return {
    ...base,
    decision: 'record',
    reason: parsed.disagree
      ? 'verdict channels disagree; recorded as reject'
      : `verdict recorded: ${parsed.decision}`,
    wrote: true,
    record,
  };
}

function firstPositiveNumber(...values) {
  for (const value of values) {
    if (Number.isFinite(value) && value > 0) return value;
  }
  return undefined;
}

/**
 * gate-check 决策纯函数：被看护迁移将要发生，按矩阵产出 allow/deny/escalate。
 * store = readStore 的返回（{ok:true,record}|{ok:false,...}），或直接传 record 对象（便捷形态）。
 * planHash = gate-check 时点盘上现字节的 canonicalPlanHash（D1：此刻重读，比对 verdict 绑定的哈希）。
 * cap：入参只在 record 未带 cap 时生效——会话生效上限以 store 为准。
 * 行序按矩阵 gate-check 节数组序、首中即胜；收敛越过 cap（pass+hash 相同 → 即使 rounds≥cap 也 allow）。
 * 根会话判别在适配器：非根上下文根本不该调进本函数（见 decideIfApplicable）。
 */
export function decide(store, planHash, cap) {
  const base = { transition: 'gate-check' };
  let record = null;
  if (store && typeof store === 'object') {
    if (typeof store.ok === 'boolean') record = store.ok ? store.record ?? null : null;
    else record = store;
  }
  if (!record || typeof record !== 'object') {
    // torn store = 无记录 = deny
    return {
      ...base,
      decision: 'deny',
      reason: 'gate store unreadable; treated as no verdict on file; run the review first',
    };
  }
  const parseFailures = Number.isFinite(record.parseFailures) ? record.parseFailures : 0;
  const rounds = Number.isFinite(record.rounds) ? record.rounds : 0;
  const verdicts = Array.isArray(record.verdicts) ? record.verdicts : [];
  const effCap = firstPositiveNumber(record.cap, cap) ?? DEFAULT_CAP;
  if (parseFailures >= 2) {
    return { ...base, decision: 'escalate', reason: 'verdict was unreadable twice; human decision required' };
  }
  if (parseFailures === 1) {
    return { ...base, decision: 'deny', reason: 'verdict unreadable; re-dispatch the review exactly once' };
  }
  if (verdicts.length === 0) {
    return { ...base, decision: 'deny', reason: 'no verdict on file; run the review first' };
  }
  const latest = verdicts[verdicts.length - 1];
  if (!latest || typeof latest !== 'object') {
    // store 深层损坏成不可判定 → 拦截方向
    return { ...base, decision: 'deny', reason: 'no verdict on file; run the review first' };
  }
  const matchesDisk = latest.hash === planHash;
  const atCap = rounds >= effCap;
  if (!matchesDisk) {
    return atCap
      ? { ...base, decision: 'escalate', reason: 'artifact changed and the review round cap is reached; human decision required' }
      : { ...base, decision: 'deny', reason: 'artifact changed since the verdict was recorded; re-run the review' };
  }
  if (latest.decision === 'reject') {
    return atCap
      ? { ...base, decision: 'escalate', reason: 'latest verdict is reject and the review round cap is reached; human decision required' }
      : { ...base, decision: 'deny', reason: 'latest verdict is reject; revise the artifact and re-run the review' };
  }
  if (latest.decision === 'pass') {
    return {
      ...base,
      decision: 'allow',
      reason: atCap
        ? 'verdict pass matches the current artifact; gate open; convergence outranks the round cap'
        : 'verdict pass matches the current artifact; gate open',
    };
  }
  // 判决值非法 → 不可判定 → 拦截方向
  return { ...base, decision: 'deny', reason: 'no verdict on file; run the review first' };
}

/**
 * gate-check#0：非根上下文不适用门禁（无 store 询问）；根判别责任在适配器。
 * 核心以本包装表达「不适用即放行、且根本不碰 store」；根上下文 → 原样进 decide。
 */
export function decideIfApplicable({ resolvedSessionId, rootSessionId, store, planHash, cap } = {}) {
  if (resolvedSessionId !== rootSessionId) {
    return {
      transition: 'gate-check',
      decision: 'allow',
      reason: 'non-root context is out of gate scope; no store consult',
      applied: false,
    };
  }
  return { ...decide(store, planHash, cap), applied: true };
}

/**
 * human-override：人为写入判决并重置轮次。唯一可重建 torn/缺失 store 的写者。
 * input = { decision: 'pass'|'reject', artifactHash, now }；artifactHash = override 时点盘上现字节哈希（薄壳读盘）。
 */
export function humanOverride(io, sessionId, input) {
  const base = { transition: 'human-override' };
  const { decision, artifactHash, now } = input;
  if (
    (decision !== 'pass' && decision !== 'reject') ||
    typeof artifactHash !== 'string' ||
    artifactHash.length === 0
  ) {
    return {
      ...base,
      decision: 'ignore',
      reason: 'override requires decision pass|reject and the current artifact hash; nothing recorded',
      wrote: false,
    };
  }
  const read = readStore(io, sessionId);
  // 任何前态（torn / 缺失 / cap 耗尽）都可落：torn 或缺失时以全新记录重建
  const record = read.ok ? read.record : freshStoreRecord({ now });
  record.verdicts.push({ hash: artifactHash, round: 0, decision, ts: now, reason: 'human-override' });
  record.rounds = 0;
  record.parseFailures = 0;
  record.pending = {};
  record.updatedAt = now;
  writeStore(io, sessionId, record);
  return {
    ...base,
    decision: 'record',
    reason: 'human override recorded; rounds reset',
    wrote: true,
    record,
  };
}
