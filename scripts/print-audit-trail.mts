/**
 * Print the full conversation audit trail for one auditId:
 *
 *   npm run audit:trail -- <auditId>
 *
 * Reads the Upstash list dcta:conversation-audit when UPSTASH_REDIS_REST_URL
 * and UPSTASH_REDIS_REST_TOKEN are set in the environment or .env.local,
 * otherwise the local file (CONVERSATION_AUDIT_PATH, default
 * .data/conversation-audit.jsonl).  Read-only.  Never prints either
 * credential.  Entries are already redacted when they are saved.
 */
import { existsSync, readFileSync } from 'node:fs';
import { selectConversationAuditStore, type ConversationAuditEntry } from '../src/server/conversationAudit';

const auditId = process.argv[2]?.trim();
if (!auditId) {
  console.error('Usage: npm run audit:trail -- <auditId>');
  process.exit(1);
}

/** Environment, with Redis settings filled in from .env.local when not already set. */
function loadEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  if (existsSync('.env.local')) {
    for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(UPSTASH_REDIS_REST_URL|UPSTASH_REDIS_REST_TOKEN|BIOMETRIC_STORE|CONVERSATION_AUDIT_PATH)\s*=\s*(.*?)\s*$/);
      if (m && !env[m[1]]?.trim()) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return env;
}

const { kind, store } = selectConversationAuditStore(loadEnv());
if (kind === 'unavailable') {
  console.error('Redis is only partly configured (URL or token missing), so the audit trail cannot be read.');
  process.exit(1);
}

let entries: ConversationAuditEntry[];
try {
  entries = await store.find(auditId);
} catch (err) {
  console.error(`Could not read the audit trail from ${kind === 'redis' ? 'Upstash Redis' : 'the local file'}: ${(err as Error).message}`);
  process.exit(1);
}

console.log(`Audit trail ${auditId} (${kind === 'redis' ? 'Upstash Redis' : 'local file'}): ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`);
if (!entries.length) {
  console.log('Nothing found. Only the newest 1000 entries are kept.');
  process.exit(0);
}

const owner = entries.find(e => e.kind !== 'approval_decision')?.userId;
for (const [i, entry] of entries.entries()) {
  console.log(`\n── ${i + 1}. ${entry.kind} at ${entry.timestamp} ──`);
  if (owner && entry.userId !== owner) console.log(`WARNING: recorded by ${entry.userId}, but the request belongs to ${owner}.`);
  console.log(JSON.stringify(entry, null, 2));
}
