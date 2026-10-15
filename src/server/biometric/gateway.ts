/// <reference types="node" />
/**
 * Biometric signature gateway: the server-side authority for critical actions.
 *
 *   enroll     device sends ONLY its public key (no biometric data, ever)
 *   revoke     device key can no longer authorise anything
 *   challenge  one-time challenge bound to THIS validated draft, 2 min expiry
 *   execute    verifies the signature against the enrolled key; on success
 *              issues a single-use receipt bound to the draft hash
 *   redeem     the app's ledger exchanges the receipt (once) before it changes
 *              anything; the draft it is about to apply must hash-match
 *
 * Fail closed: every check that cannot be completed is a rejection, and a
 * challenge is consumed by its FIRST execute attempt, valid or not.
 *
 * This module does not know which signer the device used (Android Keystore,
 * WebCrypto mock, or the Node simulator); it only sees a public key, an
 * algorithm tag and a signature.  'mock' keys are honoured only when
 * DEMO_MOCK_BIOMETRIC=true.
 *
 * ── LEAST PRIVILEGE ──
 * Issues receipts only.  It cannot change the ledger, and the planner,
 * validator and chat handler do not import it.
 */
import { createHash, createPublicKey, randomBytes, verify, constants, type KeyObject } from 'node:crypto';
import {
  CHALLENGE_PURPOSE, CHALLENGE_TTL_MS, PROTOCOL_VERSION, RECEIPT_TTL_MS, SIGNATURE_ALGORITHMS,
  canonicalJson, isGatewayDraft, isIdentifier,
  type ChallengeResponse, type EnrollRequest, type ExecuteRequest, type ExecuteResponse,
  type GatewayDraft, type GatewayReceipt, type RedeemRequest, type RedeemResponse, type SignatureAlgorithm, type SignerKind,
} from '../../lib/biometric/protocol';
import type { AuditLog } from './audit';
import { StoreUnavailableError, type DeviceKeyStore, type EphemeralStore } from './stores';

export type GatewayFailure =
  | 'invalid_request' | 'invalid_draft' | 'invalid_public_key' | 'signer_kind_not_allowed'
  | 'device_not_enrolled' | 'device_revoked' | 'key_rotated' | 'mock_signer_disabled'
  | 'unknown_challenge' | 'challenge_already_used' | 'challenge_expired' | 'challenge_device_mismatch'
  | 'draft_mismatch' | 'signature_invalid'
  | 'unknown_receipt' | 'receipt_already_used' | 'receipt_expired' | 'receipt_device_mismatch'
  | 'quote_invalid' | 'quote_expired' | 'market_closed'
  | 'store_unavailable'
  | 'internal_error';

export type GatewayOptions = {
  keys: DeviceKeyStore;
  ephemeral: EphemeralStore;
  audit: AuditLog;
  /** DEMO_MOCK_BIOMETRIC: accept software 'mock' keys from the browser demo. Default false. */
  allowMock?: boolean;
  /** Accept 'simulated' (Node test) keys.  Tests only; never enabled by the HTTP routes. */
  allowSimulated?: boolean;
  /**
   * Extra business check for a draft, run before a challenge is issued and
   * again before a receipt is redeemed (e.g. a stock order's signed quote and
   * market hours).  Returns a failure to refuse, or null.
   */
  checkDraft?: (draft: GatewayDraft, phase: 'challenge' | 'redeem', now: number) => GatewayFailure | null;
  now?: () => number;
  challengeTtlMs?: number;
  receiptTtlMs?: number;
};

type Result<T> = ({ ok: true } & T) | { ok: false; reason: GatewayFailure };

export const sha256Hex = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const base64url = (buf: Buffer) => buf.toString('base64url');

/** Hash that identifies a draft in receipts and the audit log. */
export function draftHash(draft: GatewayDraft): string {
  return sha256Hex(canonicalJson(draft));
}

/** The exact challenge string a device signs (see protocol.ts). */
export function computeChallenge(fields: { userId: string; deviceId: string; draft: GatewayDraft; nonce: string; expiresAt: number }): string {
  const input = canonicalJson({ v: PROTOCOL_VERSION, purpose: CHALLENGE_PURPOSE, ...fields });
  return base64url(createHash('sha256').update(input, 'utf8').digest());
}

function parsePublicKey(publicKey: string, algorithm: SignatureAlgorithm): KeyObject | null {
  try {
    const der = Buffer.from(publicKey.replace(/\s+/g, ''), 'base64');
    if (der.length < 32) return null;
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (algorithm === 'ecdsa-p256-sha256') {
      return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
    }
    return key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 ? key : null;
  } catch {
    return null;
  }
}

function verifySignature(key: KeyObject, algorithm: SignatureAlgorithm, challenge: string, signature: string): boolean {
  try {
    const sig = Buffer.from(signature.replace(/\s+/g, ''), 'base64');
    if (sig.length === 0) return false;
    const message = Buffer.from(challenge, 'utf8');
    return algorithm === 'ecdsa-p256-sha256'
      ? verify('sha256', message, { key, dsaEncoding: 'der' }, sig)
      : verify('sha256', message, { key, padding: constants.RSA_PKCS1_PADDING }, sig);
  } catch {
    return false;
  }
}

export function createBiometricGateway(options: GatewayOptions) {
  const { keys, ephemeral, audit } = options;
  const now = options.now ?? Date.now;
  const challengeTtl = options.challengeTtlMs ?? CHALLENGE_TTL_MS;
  const receiptTtl = options.receiptTtlMs ?? RECEIPT_TTL_MS;

  /** Failure-path audit: best effort (the request is already being rejected). */
  const auditFailure = async (entry: Parameters<AuditLog['record']>[0]) => {
    try { await audit.record(entry); } catch { /* store down: still rejecting */ }
  };
  /** Success-path audit: must be written, or the request is rejected. */
  const auditSuccess = (entry: Parameters<AuditLog['record']>[0]) => audit.record(entry);
  const errorReason = (err: unknown): GatewayFailure => err instanceof StoreUnavailableError ? 'store_unavailable' : 'internal_error';

  const kindAllowed = (kind: SignerKind) =>
    kind === 'keystore' || (kind === 'mock' && !!options.allowMock) || (kind === 'simulated' && !!options.allowSimulated);

  async function enroll(req: EnrollRequest): Promise<Result<{ keyVersion: number }>> {
    const userId = isIdentifier(req?.userId) ? req.userId : 'invalid';
    const deviceId = isIdentifier(req?.deviceId) ? req.deviceId : 'invalid';
    const fail = async (reason: GatewayFailure): Promise<Result<never>> => {
      await auditFailure({ event: 'enroll', userId, deviceId, draftHash: null, result: 'failure', failureReason: reason });
      return { ok: false, reason };
    };
    if (userId === 'invalid' || deviceId === 'invalid' || typeof req.publicKey !== 'string'
      || !(SIGNATURE_ALGORITHMS as readonly string[]).includes(req.algorithm)) return fail('invalid_request');
    if (!['keystore', 'mock', 'simulated'].includes(req.signerKind) || !kindAllowed(req.signerKind)) return fail('signer_kind_not_allowed');
    if (!parsePublicKey(req.publicKey, req.algorithm)) return fail('invalid_public_key');
    try {
      // Demo note: a real bank must authenticate the user before (re-)enrolling a device.
      const existing = await keys.get(userId, deviceId);
      const keyVersion = (existing?.keyVersion ?? 0) + 1;
      await ephemeral.invalidateDevice(userId, deviceId);
      await keys.put({
        userId, deviceId, algorithm: req.algorithm, publicKey: req.publicKey.replace(/\s+/g, ''),
        signerKind: req.signerKind, keyVersion, enrolledAt: now(), revokedAt: null,
      });
      await auditSuccess({ event: 'enroll', userId, deviceId, draftHash: null, result: 'success', failureReason: existing ? `re-enrolled (key v${keyVersion})` : null });
      return { ok: true, keyVersion };
    } catch (err) {
      return fail(errorReason(err));
    }
  }

  async function revoke(req: { userId: string; deviceId: string }): Promise<Result<object>> {
    if (!isIdentifier(req?.userId) || !isIdentifier(req?.deviceId)) return { ok: false, reason: 'invalid_request' };
    const { userId, deviceId } = req;
    try {
      const existing = await keys.get(userId, deviceId);
      if (!existing) {
        await auditFailure({ event: 'revoke', userId, deviceId, draftHash: null, result: 'failure', failureReason: 'device_not_enrolled' });
        return { ok: false, reason: 'device_not_enrolled' };
      }
      await ephemeral.invalidateDevice(userId, deviceId);
      await keys.put({ ...existing, revokedAt: now() });
      await auditSuccess({ event: 'revoke', userId, deviceId, draftHash: null, result: 'success', failureReason: null });
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: errorReason(err) };
    }
  }

  /** Looks up an active, permitted key for a device. */
  async function activeKey(userId: string, deviceId: string) {
    const record = await keys.get(userId, deviceId);
    if (!record) return { ok: false as const, reason: 'device_not_enrolled' as const };
    if (record.revokedAt !== null) return { ok: false as const, reason: 'device_revoked' as const };
    if (!kindAllowed(record.signerKind)) return { ok: false as const, reason: 'mock_signer_disabled' as const };
    const key = parsePublicKey(record.publicKey, record.algorithm);
    if (!key) return { ok: false as const, reason: 'invalid_public_key' as const };
    return { ok: true as const, record, key };
  }

  async function issueChallenge(req: { userId: string; deviceId: string; draft: unknown }): Promise<Result<ChallengeResponse>> {
    const userId = isIdentifier(req?.userId) ? req.userId : 'invalid';
    const deviceId = isIdentifier(req?.deviceId) ? req.deviceId : 'invalid';
    const fail = async (reason: GatewayFailure, hash: string | null = null): Promise<Result<never>> => {
      await auditFailure({ event: 'challenge', userId, deviceId, draftHash: hash, result: 'failure', failureReason: reason });
      return { ok: false, reason };
    };
    if (userId === 'invalid' || deviceId === 'invalid') return fail('invalid_request');
    if (!isGatewayDraft(req.draft)) return fail('invalid_draft');
    const hash = draftHash(req.draft);
    const refused = options.checkDraft?.(req.draft, 'challenge', now());
    if (refused) return fail(refused, hash);
    try {
      const active = await activeKey(userId, deviceId);
      if (!active.ok) return fail(active.reason, hash);
      const nonce = base64url(randomBytes(32));
      const expiresAt = now() + challengeTtl;
      const challenge = computeChallenge({ userId, deviceId, draft: req.draft, nonce, expiresAt });
      const challengeId = `ch_${base64url(randomBytes(18))}`;
      await ephemeral.putChallenge({ challengeId, challenge, userId, deviceId, keyVersion: active.record.keyVersion, draftHash: hash, nonce, expiresAt, used: false });
      await auditSuccess({ event: 'challenge', userId, deviceId, draftHash: hash, result: 'success', failureReason: null });
      return { ok: true, challengeId, challenge, expiresAt, draftHash: hash };
    } catch (err) {
      return fail(errorReason(err), hash);
    }
  }

  async function execute(req: ExecuteRequest): Promise<ExecuteResponse> {
    const userId = isIdentifier(req?.userId) ? req.userId : 'invalid';
    const deviceId = isIdentifier(req?.deviceId) ? req.deviceId : 'invalid';
    let auditHash: string | null = null;
    const fail = async (reason: GatewayFailure): Promise<ExecuteResponse> => {
      await auditFailure({ event: 'execute', userId, deviceId, draftHash: auditHash, result: 'failure', failureReason: reason });
      return { ok: false, reason };
    };
    try {
      if (typeof req?.challengeId !== 'string' || typeof req.signature !== 'string') return fail('invalid_request');
      // Consumed here, before any other check: a challenge gets exactly one attempt.
      const challenge = await ephemeral.takeChallenge(req.challengeId);
      if (!challenge) return fail('unknown_challenge');
      auditHash = challenge.draftHash || null;
      if (challenge.used) return fail('challenge_already_used');
      if (challenge.userId !== userId || challenge.deviceId !== deviceId) return fail('challenge_device_mismatch');
      if (now() >= challenge.expiresAt) return fail('challenge_expired');
      if (!isGatewayDraft(req.draft)) return fail('invalid_draft');
      if (draftHash(req.draft) !== challenge.draftHash) return fail('draft_mismatch');
      const recomputed = computeChallenge({ userId, deviceId, draft: req.draft, nonce: challenge.nonce, expiresAt: challenge.expiresAt });
      if (recomputed !== challenge.challenge) return fail('draft_mismatch');
      const active = await activeKey(userId, deviceId);
      if (!active.ok) return fail(active.reason);
      if (active.record.keyVersion !== challenge.keyVersion) return fail('key_rotated');
      if (!verifySignature(active.key, active.record.algorithm, challenge.challenge, req.signature)) return fail('signature_invalid');

      const issuedAt = now();
      const receipt: GatewayReceipt = {
        receiptId: `rc_${base64url(randomBytes(18))}`,
        draftHash: challenge.draftHash,
        userId, deviceId,
        signerKind: active.record.signerKind,
        issuedAt,
        expiresAt: issuedAt + receiptTtl,
      };
      await ephemeral.putReceipt({ receiptId: receipt.receiptId, userId, deviceId, draftHash: receipt.draftHash, expiresAt: receipt.expiresAt, redeemed: false });
      await auditSuccess({ event: 'execute', userId, deviceId, draftHash: auditHash, result: 'success', failureReason: null });
      return { ok: true, receipt };
    } catch (err) {
      return fail(errorReason(err));
    }
  }

  async function redeem(req: RedeemRequest): Promise<RedeemResponse> {
    const userId = isIdentifier(req?.userId) ? req.userId : 'invalid';
    const deviceId = isIdentifier(req?.deviceId) ? req.deviceId : 'invalid';
    let auditHash: string | null = null;
    const fail = async (reason: GatewayFailure): Promise<RedeemResponse> => {
      await auditFailure({ event: 'redeem', userId, deviceId, draftHash: auditHash, result: 'failure', failureReason: reason });
      return { ok: false, reason };
    };
    try {
      if (typeof req?.receiptId !== 'string') return fail('invalid_request');
      const receipt = await ephemeral.takeReceipt(req.receiptId);
      if (!receipt) return fail('unknown_receipt');
      auditHash = receipt.draftHash || null;
      if (receipt.redeemed) return fail('receipt_already_used');
      if (receipt.userId !== userId || receipt.deviceId !== deviceId) return fail('receipt_device_mismatch');
      if (now() >= receipt.expiresAt) return fail('receipt_expired');
      if (!isGatewayDraft(req.draft) || draftHash(req.draft) !== receipt.draftHash) return fail('draft_mismatch');
      const refused = options.checkDraft?.(req.draft, 'redeem', now());
      if (refused) return fail(refused);
      await auditSuccess({ event: 'redeem', userId, deviceId, draftHash: auditHash, result: 'success', failureReason: null });
      return { ok: true };
    } catch (err) {
      return fail(errorReason(err));
    }
  }

  return { enroll, revoke, issueChallenge, execute, redeem };
}

export type BiometricGateway = ReturnType<typeof createBiometricGateway>;
