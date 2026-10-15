/**
 * Biometric transaction-signing protocol: shared types and wire format.
 *
 * Imported by BOTH the app and the server, so it must stay free of Node and
 * React Native imports.
 *
 * ── SIGNATURE FORMAT THE SERVER EXPECTS ──────────────────────────────────
 *
 *  Public key (enrollment)
 *    X.509 SubjectPublicKeyInfo, DER, standard base64 (whitespace ignored).
 *    This is what Android's `PublicKey.getEncoded()` returns.
 *
 *  Algorithms (tagged at enrollment, fixed per device key)
 *    'ecdsa-p256-sha256'  ECDSA on NIST P-256 with SHA-256
 *                         (Android `KeyProperties.KEY_ALGORITHM_EC` +
 *                         `Signature.getInstance("SHA256withECDSA")`).
 *                         Signature: ASN.1 DER SEQUENCE{r,s}, standard base64.
 *                         This is the primary path (local Expo module).
 *    'rsa-pkcs1-sha256'   RSASSA-PKCS1-v1_5 with SHA-256 ("SHA256withRSA"),
 *                         standard base64.  Kept for the react-native-biometrics
 *                         fallback.
 *
 *  Signed message
 *    The UTF-8 bytes of the `challenge` STRING exactly as the server sent it
 *    (base64url text, 43 chars).  The signer does NOT decode it first.  The
 *    algorithm's own SHA-256 is applied by the signer, as usual for
 *    SHA256withECDSA / SHA256withRSA.
 *    Chosen because react-native-biometrics' createSignature({ payload })
 *    signs a payload string, so both device paths sign the same bytes.
 *
 *  Challenge
 *    challenge = base64url( SHA-256( UTF-8( canonicalJson({
 *        v: 1, purpose: 'digibank-tx', userId, deviceId,
 *        draft, nonce, expiresAt }) ) ) )
 *    nonce = 32 random bytes, base64url.  expiresAt = issue time + 2 min (ms).
 *    The draft is the server-validated draft; userId/deviceId bind the
 *    challenge to one enrolled device.
 *
 *  Canonical JSON
 *    Object keys sorted by UTF-16 code unit order, recursively; no
 *    whitespace; strings escaped as JSON.stringify does; numbers must be
 *    finite (all money is integer cents).  `undefined` and functions are
 *    rejected rather than dropped.
 *
 * ── NOT YET CONFIRMED ON A REAL DEVICE ───────────────────────────────────
 *   * That react-native-biometrics (fallback) signs `payload` as UTF-8 and
 *     returns standard base64 without line breaks.  The server strips
 *     whitespace, but the payload encoding is unverified.
 *   * That its Android keys are RSA-2048 / SHA256withRSA (believed, unverified).
 *   * The local Expo module is not written yet; its output must be checked
 *     against this format with a real fingerprint before relying on it.
 */

import { isStockOrderPayload, type StockOrderPayload } from '../market';

export const PROTOCOL_VERSION = 1;
export const CHALLENGE_PURPOSE = 'digibank-tx';
export const CHALLENGE_TTL_MS = 2 * 60 * 1000;
export const RECEIPT_TTL_MS = 60 * 1000;

/** Demo prototype has no login: every request acts for this user. */
export const DEMO_USER_ID = 'demo-user';

export const SIGNATURE_ALGORITHMS = ['ecdsa-p256-sha256', 'rsa-pkcs1-sha256'] as const;
export type SignatureAlgorithm = (typeof SIGNATURE_ALGORITHMS)[number];

/** Which kind of signer produced a key.  'mock' keys are only honoured when DEMO_MOCK_BIOMETRIC=true. */
export type SignerKind = 'keystore' | 'mock' | 'simulated';

/**
 * Anything that can change the ledger must be one of these drafts.
 * `reset_demo` restores the starting balance and goes through the same
 * signature gateway as a transfer, so nothing changes the ledger without a receipt.
 */
export type GatewayDraft =
  | { type: 'prepare_transfer'; transfer: { recipient: string; account: string; amountCents: number; note: string } }
  | { type: 'prepare_recurring_transfer'; transfer: { recipient: string; account: string; amountCents: number; note: string; recurrence: string; nextDate: string } }
  | { type: 'prepare_card_change'; frozen: boolean }
  | { type: 'prepare_stock_order'; order: StockOrderPayload }
  | { type: 'reset_demo' };

/** Issued by the server only after a signature verifies.  Single-use, short-lived. */
export type GatewayReceipt = {
  receiptId: string;
  draftHash: string;
  userId: string;
  deviceId: string;
  signerKind: SignerKind;
  issuedAt: number;
  expiresAt: number;
};

export type EnrollRequest = {
  userId: string;
  deviceId: string;
  publicKey: string;
  algorithm: SignatureAlgorithm;
  signerKind: SignerKind;
};

export type ChallengeRequest = { userId: string; deviceId: string; draft: GatewayDraft };
export type ChallengeResponse = { challengeId: string; challenge: string; expiresAt: number; draftHash: string };

export type ExecuteRequest = { challengeId: string; userId: string; deviceId: string; draft: GatewayDraft; signature: string };
export type ExecuteResponse = { ok: true; receipt: GatewayReceipt } | { ok: false; reason: string };

export type RedeemRequest = { receiptId: string; userId: string; deviceId: string; draft: GatewayDraft };
export type RedeemResponse = { ok: true } | { ok: false; reason: string };

export type BiometricConfig = { mockBiometric: boolean };

const IDENT = /^[A-Za-z0-9_-]{1,64}$/;
export function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENT.test(value);
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}

/** Strict structural validation of a draft at the gateway boundary. */
export function isGatewayDraft(value: unknown): value is GatewayDraft {
  if (!value || typeof value !== 'object' || !('type' in value)) return false;
  const v = value as Record<string, unknown>;
  if (v.type === 'reset_demo') return hasExactKeys(v, ['type']);
  if (v.type === 'prepare_card_change') return hasExactKeys(v, ['type', 'frozen']) && typeof v.frozen === 'boolean';
  if (v.type === 'prepare_stock_order') return hasExactKeys(v, ['type', 'order']) && isStockOrderPayload(v.order);
  // Regular transfer
  if (v.type === 'prepare_transfer') {
    if (!hasExactKeys(v, ['type', 'transfer'])) return false;
    return isValidTransferFields(v.transfer);
  }
  // Recurring transfer
  if (v.type !== 'prepare_recurring_transfer' || !hasExactKeys(v, ['type', 'transfer'])) return false;
  const t = v.transfer;
  return hasExactKeys(t, ['recipient', 'account', 'amountCents', 'note', 'recurrence', 'nextDate']) &&
    typeof t.recipient === 'string' && t.recipient.trim().length > 0 && t.recipient.length <= 60 &&
    typeof t.account === 'string' && /^\d{6,18}$/.test(t.account) &&
    typeof t.amountCents === 'number' && Number.isSafeInteger(t.amountCents) && t.amountCents > 0 &&
    typeof t.note === 'string' && t.note.length <= 120 &&
    typeof t.recurrence === 'string' && ['weekly', 'biweekly', 'monthly'].includes(t.recurrence) &&
    typeof t.nextDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.nextDate);
}

/** Shared transfer field validation used by both prepare_transfer and prepare_recurring_transfer. */
function isValidTransferFields(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const t = value as Record<string, unknown>;
  return hasExactKeys(t, ['recipient', 'account', 'amountCents', 'note']) &&
    typeof t.recipient === 'string' && t.recipient.trim().length > 0 && t.recipient.length <= 60 &&
    typeof t.account === 'string' && /^\d{6,18}$/.test(t.account) &&
    typeof t.amountCents === 'number' && Number.isSafeInteger(t.amountCents) && t.amountCents > 0 &&
    typeof t.note === 'string' && t.note.length <= 120;
}

/** Deterministic JSON (see header).  Throws on values that have no canonical form. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string': return JSON.stringify(value);
    case 'boolean': return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('canonicalJson: non-finite number');
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj).sort();
      return `{${keys.map(k => {
        if (obj[k] === undefined) throw new TypeError(`canonicalJson: undefined at "${k}"`);
        return `${JSON.stringify(k)}:${canonicalJson(obj[k])}`;
      }).join(',')}}`;
    }
    default:
      throw new TypeError(`canonicalJson: unsupported ${typeof value}`);
  }
}
