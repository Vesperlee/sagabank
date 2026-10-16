/// <reference types="node" />
/**
 * Conversation audit trail (DBS requirement).
 *
 * One entry is saved for every critical-action request (transfer, recurring
 * transfer, card change, stock order) and every blocked input, and one more
 * when the user approves or rejects the draft on the approval screen.  All
 * entries for one request share an `auditId`, which /api/chat returns with
 * the draft and the approval screen sends back with the decision.
 *
 * Entry kinds:
 *   critical_action    timestamp, sessionId, userId, input mode, raw text or
 *                      transcript, the planner's tool call (JSON draft), the
 *                      validator verdict with field checks, the final draft
 *                      and what happened to it
 *   blocked_input      raw text, the layer that blocked it and why
 *   approval_decision  approved / rejected / expired, and the ledger result
 *
 * Storage: the Upstash Redis list `dcta:conversation-audit` (newest first,
 * capped at 1000 entries) when UPSTASH_REDIS_REST_URL and _TOKEN are set,
 * otherwise a local JSONL file (CONVERSATION_AUDIT_PATH, default
 * .data/conversation-audit.jsonl), capped the same way.
 *
 * Privacy: free text and every string field go through redactSensitive, so
 * account and card numbers (6+ digits) and key-like strings are masked.
 * Fields that hold keys or tokens (the signed stock quote, signatures,
 * receipts) are dropped.  No audio is ever stored, only the transcript.
 *
 * Auditing never decides anything: a failed write logs a warning and chat
 * carries on (recordConversationAudit).
 *
 * GET /api/conversation-audit lists the signed-in user's own recent entries
 * for the web log viewer (Settings, "(Admin show logs)").
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getSessionId, redactSensitive } from '../lib/security';
import { authenticateRequest, unauthenticated, type Authenticated } from './auth/http';
import { AUDIT_MAX_ENTRIES, DEFAULT_KEY_PREFIX, guard, parseJson, type RedisLike } from './biometric/redisStores';
import { StoreUnavailableError } from './biometric/stores';
import { createUpstashClient } from './biometric/upstashClient';

export const CONVERSATION_AUDIT_KEY = `${DEFAULT_KEY_PREFIX}conversation-audit`;
export const CONVERSATION_AUDIT_MAX_ENTRIES = AUDIT_MAX_ENTRIES;
const DEFAULT_FILE_PATH = '.data/conversation-audit.jsonl';
// Short: the audit write is awaited inside the chat request.
const REDIS_TIMEOUT_MS = 1500;
const MAX_TEXT_LENGTH = 2000;

export type FieldCheck = { field: string; match: boolean; plannerValue: unknown; validatorValue: unknown };

type EntryBase = { auditId: string; timestamp: string; sessionId: string; userId: string };

export type CriticalActionResult =
  | 'awaiting_approval'      // final draft sent to the approval screen
  | 'refused'                // validator froze or denied it; no draft offered
  | 'already_applied'        // card already in the requested state; no draft offered
  | 'rejected_by_checks'     // the planner's draft failed the app's own checks
  | 'invalid_planner_output' // the planner's tool call could not be read
  | 'timed_out';             // reviewed, but the request ran out of time

export type CriticalActionAudit = EntryBase & {
  kind: 'critical_action';
  inputMode: 'text' | 'voice';
  rawText: string;
  plannerDraft: { tool: string; arguments: unknown };
  /** null when the validator was not reached (the planner draft failed its checks first). */
  validator: { verdict: string; outcome: string; fieldChecks: FieldCheck[]; reviewerReading: unknown; details: unknown } | null;
  finalDraft: unknown;
  result: CriticalActionResult;
  reply: string;
};

export type BlockedInputAudit = EntryBase & {
  kind: 'blocked_input';
  inputMode: 'text' | 'voice';
  rawText: string;
  layer: 'input_sanitization' | 'scope_enforcement';
  reason: string;
  patterns?: string[];
  reply: string;
};

export type ApprovalDecision = 'approved' | 'rejected' | 'expired';
export type ApprovalStatus = 'completed' | 'failed' | 'expired' | 'rejected';

export type ApprovalDecisionAudit = EntryBase & {
  kind: 'approval_decision';
  decision: ApprovalDecision;
  status: ApprovalStatus;
};

export type ConversationAuditEntry = CriticalActionAudit | BlockedInputAudit | ApprovalDecisionAudit;

export interface ConversationAuditStore {
  append(entry: ConversationAuditEntry): Promise<void>;
  /** Every entry with this auditId, oldest first. */
  find(auditId: string): Promise<ConversationAuditEntry[]>;
  /** The newest `limit` entries recorded for this user, newest first. */
  recent(userId: string, limit: number): Promise<ConversationAuditEntry[]>;
}

/** Keys whose values are credentials or signed tokens: never stored. */
const SECRET_KEYS = new Set(['quote', 'signature', 'token', 'sessiontoken', 'secret', 'apikey', 'api_key', 'authorization', 'password', 'pin', 'otp', 'nonce', 'receipt', 'receiptid', 'publickey']);

/** A copy that is safe to store: strings redacted, secret fields dropped.  Numbers (amounts in cents) are kept. */
export function auditSafe(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redactSensitive(value, MAX_TEXT_LENGTH);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value === undefined || depth > 8) return null;
  if (Array.isArray(value)) return value.slice(0, 50).map(v => auditSafe(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = SECRET_KEYS.has(key.toLowerCase()) ? '[REDACTED]' : auditSafe(v, depth + 1);
    }
    return out;
  }
  return null;
}

/**
 * Field-by-field comparison of the planner's draft and the validator's own
 * reading of the request.  Compared before redaction, so a masked account
 * number still reports a real match or mismatch.
 */
export function compareFields(planner: Record<string, unknown> | undefined, reviewer: Record<string, unknown> | undefined): FieldCheck[] {
  if (!planner || !reviewer) return [];
  const fields = [...new Set([...Object.keys(planner), ...Object.keys(reviewer)])];
  return fields.map(field => ({
    field,
    match: JSON.stringify(planner[field]) === JSON.stringify(reviewer[field]),
    plannerValue: planner[field] ?? null,
    validatorValue: reviewer[field] ?? null,
  }));
}

export function newAuditId(): string {
  return globalThis.crypto.randomUUID();
}

export class MemoryConversationAuditStore implements ConversationAuditStore {
  readonly entries: ConversationAuditEntry[] = [];
  constructor(private readonly maxEntries = CONVERSATION_AUDIT_MAX_ENTRIES) {}
  async append(entry: ConversationAuditEntry) {
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) this.entries.splice(0, this.entries.length - this.maxEntries);
  }
  async find(auditId: string) {
    return this.entries.filter(e => e.auditId === auditId);
  }
  async recent(userId: string, limit: number) {
    return this.entries.filter(e => e.userId === userId).slice(-limit).reverse();
  }
}

/** Newest first, capped, like the biometric audit list (dcta:audit). */
export class RedisConversationAuditStore implements ConversationAuditStore {
  private readonly call: ReturnType<typeof guard>;
  constructor(private readonly redis: RedisLike, private readonly opts: { key?: string; maxEntries?: number; timeoutMs?: number } = {}) {
    this.call = guard(opts.timeoutMs ?? REDIS_TIMEOUT_MS);
  }
  private get key() { return this.opts.key ?? CONVERSATION_AUDIT_KEY; }
  async append(entry: ConversationAuditEntry) {
    const max = this.opts.maxEntries ?? CONVERSATION_AUDIT_MAX_ENTRIES;
    await this.call(() => this.redis.lpush(this.key, JSON.stringify(entry)));
    await this.call(() => this.redis.ltrim(this.key, 0, max - 1));
  }
  private async all(): Promise<ConversationAuditEntry[]> {
    const raw = await this.call(() => this.redis.lrange(this.key, 0, -1));
    if (!Array.isArray(raw)) throw new StoreUnavailableError('Audit store returned an unexpected value.');
    return raw.map(v => parseJson<ConversationAuditEntry>(v)).filter((e): e is ConversationAuditEntry => !!e && typeof e === 'object');
  }
  async find(auditId: string) {
    return (await this.all()).filter(e => e.auditId === auditId).reverse();
  }
  async recent(userId: string, limit: number) {
    return (await this.all()).filter(e => e.userId === userId).slice(0, limit);
  }
}

/** Local development: one JSON line per entry, oldest first, capped. */
export class FileConversationAuditStore implements ConversationAuditStore {
  constructor(private readonly filePath: string, private readonly maxEntries = CONVERSATION_AUDIT_MAX_ENTRIES) {}
  private lines(): string[] {
    return existsSync(this.filePath) ? readFileSync(this.filePath, 'utf8').split('\n').filter(Boolean) : [];
  }
  async append(entry: ConversationAuditEntry) {
    const lines = [...this.lines(), JSON.stringify(entry)].slice(-this.maxEntries);
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  }
  private all(): ConversationAuditEntry[] {
    return this.lines().flatMap(line => {
      try {
        return [JSON.parse(line) as ConversationAuditEntry];
      } catch {
        return [];
      }
    });
  }
  async find(auditId: string) {
    return this.all().filter(e => e.auditId === auditId);
  }
  async recent(userId: string, limit: number) {
    return this.all().filter(e => e.userId === userId).slice(-limit).reverse();
  }
}

const unavailable = (): never => { throw new StoreUnavailableError('Audit store is not configured.'); };

/** Same selection rules as the biometric and auth stores. */
export function selectConversationAuditStore(
  env: Record<string, string | undefined> = process.env,
  makeRedis?: (url: string, token: string) => RedisLike,
): { kind: 'redis' | 'local' | 'unavailable'; store: ConversationAuditStore } {
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  const mode = env.BIOMETRIC_STORE?.trim().toLowerCase();
  const local = () => ({ kind: 'local' as const, store: new FileConversationAuditStore(env.CONVERSATION_AUDIT_PATH || DEFAULT_FILE_PATH) });
  if (mode === 'local') return local();
  if (url && token) {
    return { kind: 'redis', store: new RedisConversationAuditStore((makeRedis ?? ((u, t) => createUpstashClient(u, t, REDIS_TIMEOUT_MS)))(url, token)) };
  }
  if (mode === 'redis' || url || token) return { kind: 'unavailable', store: { append: async () => unavailable(), find: async () => unavailable(), recent: async () => unavailable() } };
  return local();
}

const holder = globalThis as typeof globalThis & { __sagabankConversationAudit?: ConversationAuditStore };

/** One store per server process. */
export function defaultConversationAuditStore(): ConversationAuditStore {
  holder.__sagabankConversationAudit ??= selectConversationAuditStore().store;
  return holder.__sagabankConversationAudit;
}

/** Save an entry; a failure is logged as a warning and never thrown. */
export async function recordConversationAudit(store: ConversationAuditStore, entry: ConversationAuditEntry): Promise<boolean> {
  try {
    await store.append(entry);
    return true;
  } catch (err) {
    // The message never holds the Redis URL or token (guard() replaces provider errors).
    console.warn(JSON.stringify({ level: 'audit', error: 'conversation_audit_write_failed', kind: entry.kind, auditId: entry.auditId, detail: (err as Error).message }));
    return false;
  }
}

// ── POST /api/conversation-audit: the approval screen reports the decision ──

const AUDIT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DECISION_STATUSES: Record<ApprovalDecision, readonly ApprovalStatus[]> = {
  approved: ['completed', 'failed', 'expired'],
  rejected: ['rejected'],
  expired: ['expired'],
};
const MAX_DECISION_BYTES = 1024;

type DecisionHandlerOptions = {
  authenticate?: (request: Request) => Promise<Authenticated | null>;
  audit?: () => ConversationAuditStore;
  now?: () => number;
};

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

/**
 * Records the user's decision on the approval screen.  It only writes an
 * audit entry: approval and the ledger are unchanged and never wait for it.
 * The auditId is a random UUID known only to the user's own app; the entry
 * also records the signed-in user, so the trail shows who decided.
 */
export function createConversationAuditHandler(options: DecisionHandlerOptions = {}) {
  const authenticate = options.authenticate ?? authenticateRequest;
  const audit = options.audit ?? defaultConversationAuditStore;
  const now = options.now ?? Date.now;
  return async function POST(request: Request): Promise<Response> {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    let auth: Authenticated | null;
    try {
      auth = await authenticate(request);
    } catch {
      return json({ error: 'Your sign-in could not be checked. Please try again shortly.' }, 503);
    }
    if (!auth) return unauthenticated();
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return json({ error: 'Send JSON.' }, 415);
    let body: unknown;
    try {
      const text = await request.text();
      if (text.length > MAX_DECISION_BYTES) return json({ error: 'Request too large.' }, 413);
      body = JSON.parse(text);
    } catch {
      return json({ error: 'The request could not be read.' }, 400);
    }
    const b = (body ?? {}) as Record<string, unknown>;
    const decision = b.decision as ApprovalDecision;
    if (typeof b.auditId !== 'string' || !AUDIT_ID.test(b.auditId) || !Object.hasOwn(DECISION_STATUSES, String(decision)) ||
      !DECISION_STATUSES[decision].includes(b.status as ApprovalStatus)) {
      return json({ error: 'Send an auditId, decision and status.' }, 400);
    }
    const tracedId = getSessionId(request);
    const sessionId = tracedId === 'anonymous' ? auth.userId : tracedId;
    const recorded = await recordConversationAudit(audit(), {
      kind: 'approval_decision',
      auditId: b.auditId,
      timestamp: new Date(now()).toISOString(),
      sessionId,
      userId: auth.userId,
      decision,
      status: b.status as ApprovalStatus,
    });
    return json({ recorded });
  };
}

// ── GET /api/conversation-audit: the web log viewer lists recent entries ──

const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 200;

/**
 * Lists the signed-in user's own audit entries, newest first, for the log
 * viewer in Settings.  Read-only.  Entries are already redacted when saved.
 * `?limit=` caps the count (default 100, at most 200).
 */
export function createConversationAuditListHandler(options: Omit<DecisionHandlerOptions, 'now'> = {}) {
  const authenticate = options.authenticate ?? authenticateRequest;
  const audit = options.audit ?? defaultConversationAuditStore;
  return async function GET(request: Request): Promise<Response> {
    if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
    let auth: Authenticated | null;
    try {
      auth = await authenticate(request);
    } catch {
      return json({ error: 'Your sign-in could not be checked. Please try again shortly.' }, 503);
    }
    if (!auth) return unauthenticated();
    const asked = Number.parseInt(new URL(request.url).searchParams.get('limit') ?? '', 10);
    const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, MAX_LIST_LIMIT) : DEFAULT_LIST_LIMIT;
    try {
      return json({ entries: await audit().recent(auth.userId, limit) });
    } catch (err) {
      console.warn(JSON.stringify({ level: 'audit', error: 'conversation_audit_read_failed', detail: (err as Error).message }));
      return json({ error: 'The audit log could not be read. Please try again shortly.' }, 503);
    }
  };
}
