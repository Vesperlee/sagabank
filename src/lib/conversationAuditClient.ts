/**
 * Reports the user's decision on the approval screen to the conversation
 * audit trail (POST /api/conversation-audit, see src/server/conversationAudit.ts),
 * and reads the user's recent entries for the web log viewer (GET).
 *
 * Fire and forget: approval and the ledger never wait for it, and a failed
 * report changes nothing for the user.
 */
import { apiUrl } from './apiBase';
import { reportUnauthorized, sessionHeaders } from './auth/sessionToken';

export type ApprovalDecision = 'approved' | 'rejected' | 'expired';
export type ApprovalStatus = 'completed' | 'failed' | 'expired' | 'rejected';

/** Accepts only the server's auditId format (a random UUID). */
export function isAuditId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

export function reportApprovalDecision(auditId: string | undefined, decision: ApprovalDecision, status: ApprovalStatus): void {
  if (!isAuditId(auditId)) return;
  void fetch(apiUrl('/api/conversation-audit'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...sessionHeaders() },
    body: JSON.stringify({ auditId, decision, status }),
  }).catch(() => undefined);
}

/** One stored audit entry as the server returns it (see ConversationAuditEntry on the server). */
export type AuditLogEntry = {
  kind: 'critical_action' | 'blocked_input' | 'approval_decision';
  auditId: string;
  timestamp: string;
  sessionId: string;
  userId: string;
  inputMode?: 'text' | 'voice';
  rawText?: string;
  plannerDraft?: { tool: string; arguments: unknown };
  validator?: {
    verdict: string;
    outcome: string;
    fieldChecks: { field: string; match: boolean; plannerValue: unknown; validatorValue: unknown }[];
    reviewerReading: unknown;
    details: unknown;
  } | null;
  finalDraft?: unknown;
  result?: string;
  reply?: string;
  layer?: string;
  reason?: string;
  patterns?: string[];
  decision?: ApprovalDecision;
  status?: ApprovalStatus;
};

/** The signed-in user's recent audit entries, newest first.  Throws with a readable message on failure. */
export async function fetchAuditLogs(limit = 100): Promise<AuditLogEntry[]> {
  const response = await fetch(apiUrl(`/api/conversation-audit?limit=${limit}`), { headers: sessionHeaders() });
  reportUnauthorized(response);
  const body = await response.json().catch(() => null) as { entries?: unknown; error?: unknown } | null;
  if (!response.ok || !Array.isArray(body?.entries)) {
    throw new Error(typeof body?.error === 'string' ? body.error : 'The audit log could not be loaded.');
  }
  return body.entries as AuditLogEntry[];
}
