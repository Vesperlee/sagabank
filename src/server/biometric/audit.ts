/// <reference types="node" />
/**
 * Audit log for the biometric gateway.
 *
 * Every entry: timestamp, event, userId, deviceId, draftHash, result,
 * failureReason.  Never recorded: signatures, public keys, nonces,
 * challenges, receipt ids, API keys, or any draft content (so no account
 * numbers, amounts or names).  The draft hash identifies the transaction
 * without revealing it.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export type AuditEvent = 'enroll' | 'revoke' | 'challenge' | 'execute' | 'redeem';

export type AuditEntry = {
  timestamp: string;
  event: AuditEvent;
  userId: string;
  deviceId: string;
  draftHash: string | null;
  result: 'success' | 'failure';
  failureReason: string | null;
};

export interface AuditLog {
  record(entry: Omit<AuditEntry, 'timestamp'>): void;
}

export class MemoryAuditLog implements AuditLog {
  readonly entries: AuditEntry[] = [];
  constructor(private readonly now: () => number = Date.now) {}
  record(entry: Omit<AuditEntry, 'timestamp'>) {
    this.entries.push({ timestamp: new Date(this.now()).toISOString(), ...entry });
  }
}

/** One JSON line per entry to stdout, and appended to a JSONL file when a path is given. */
export class ConsoleFileAuditLog implements AuditLog {
  constructor(private readonly filePath?: string) {}
  record(entry: Omit<AuditEntry, 'timestamp'>) {
    const line = JSON.stringify({ level: 'audit', timestamp: new Date().toISOString(), ...entry });
    console.info(line);
    if (!this.filePath) return;
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true });
      appendFileSync(this.filePath, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
      // An unwritable audit file must be visible, but logging never decides a transaction.
      console.warn(JSON.stringify({ level: 'audit', error: 'audit_file_write_failed', detail: (err as Error).message }));
    }
  }
}
