/**
 * Reports the user's decision on the approval screen to the conversation
 * audit trail (POST /api/conversation-audit, see src/server/conversationAudit.ts).
 *
 * Fire and forget: approval and the ledger never wait for it, and a failed
 * report changes nothing for the user.
 */
import { apiUrl } from './apiBase';
import { sessionHeaders } from './auth/sessionToken';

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
