/**
 * App-side calls to the biometric gateway.  Every failure (network, HTTP,
 * malformed reply) comes back as { ok: false }: nothing here ever reports a
 * success it did not receive from the server.
 */
import { apiUrl } from '../apiBase';
import { reportUnauthorized, sessionHeaders } from '../auth/sessionToken';
import type {
  BiometricConfig, ChallengeRequest, ChallengeResponse, EnrollRequest, ExecuteRequest,
  ExecuteResponse, GatewayReceipt, RedeemRequest, RedeemResponse,
} from './protocol';

type Fail = { ok: false; reason: string };

async function post<T extends { ok: boolean }>(path: string, body: unknown): Promise<T | Fail> {
  try {
    const res = await fetch(apiUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json', ...sessionHeaders() }, body: JSON.stringify(body) });
    reportUnauthorized(res);
    const data = await res.json().catch(() => null) as (T | Fail | null);
    if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') return { ok: false, reason: `http_${res.status}` };
    if (!res.ok && data.ok) return { ok: false, reason: `http_${res.status}` };
    return data;
  } catch {
    return { ok: false, reason: 'network_error' };
  }
}

export async function getBiometricConfig(): Promise<BiometricConfig> {
  try {
    const res = await fetch(apiUrl('/api/biometric/config'));
    const data = await res.json() as Partial<BiometricConfig>;
    return { mockBiometric: res.ok && data.mockBiometric === true };
  } catch {
    return { mockBiometric: false };
  }
}

export const enrollDevice = (req: EnrollRequest) => post<{ ok: true; keyVersion: number }>('/api/biometric/enroll', req);
export const revokeDevice = (req: { userId: string; deviceId: string }) => post<{ ok: true }>('/api/biometric/revoke', req);
export const requestChallenge = (req: ChallengeRequest) => post<{ ok: true } & ChallengeResponse>('/api/gateway/challenge', req);
export const executeSigned = (req: ExecuteRequest) => post<Extract<ExecuteResponse, { ok: true }>>('/api/gateway/execute', req);
export const redeemReceipt = (req: RedeemRequest) => post<Extract<RedeemResponse, { ok: true }>>('/api/gateway/redeem', req);

export function isReceipt(value: unknown): value is GatewayReceipt {
  const r = value as GatewayReceipt;
  return !!r && typeof r === 'object' && typeof r.receiptId === 'string' && typeof r.draftHash === 'string'
    && typeof r.userId === 'string' && typeof r.deviceId === 'string' && typeof r.expiresAt === 'number';
}

/** Plain-language text for gateway failure codes. */
export function describeGatewayFailure(reason: string): string {
  const map: Record<string, string> = {
    device_not_enrolled: 'This device is not registered for biometric signing.',
    device_revoked: 'This device\'s signing key was revoked. Register it again.',
    mock_signer_disabled: 'Demo biometric mode is off on the server.',
    signer_kind_not_allowed: 'This signer is not allowed by the server.',
    challenge_expired: 'The verification took too long and expired.',
    challenge_already_used: 'This verification was already used.',
    draft_mismatch: 'The transaction changed after it was signed.',
    signature_invalid: 'The biometric signature could not be verified.',
    key_rotated: 'The device key changed during verification.',
    receipt_expired: 'The approval receipt expired.',
    receipt_already_used: 'The approval receipt was already used.',
    network_error: 'The bank server could not be reached.',
    unauthenticated: 'Your session has ended. Please log in again.',
    quote_invalid: 'The stock price for this order could not be verified.',
    quote_expired: 'The held stock price expired. Refresh the price and try again.',
    market_closed: 'The US stock market is closed. Check the Invest screen for when it reopens.',
    session_user_mismatch: 'This request does not belong to the signed-in user.',
    store_unavailable: 'The bank\'s security service is temporarily unavailable. Please try again shortly.',
    unknown_challenge: 'This verification expired or is no longer valid.',
    unknown_receipt: 'The approval receipt expired or is no longer valid.',
  };
  return `${map[reason] ?? 'Verification failed.'} Nothing was changed.`;
}
