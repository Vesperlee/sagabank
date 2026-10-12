/// <reference types="node" />
/**
 * HTTP handlers for the biometric gateway (Expo Router API routes).
 *
 *   GET  /api/biometric/config   -> { mockBiometric }
 *   POST /api/biometric/enroll   EnrollRequest       -> { ok, keyVersion } | { ok:false, reason }
 *   POST /api/biometric/revoke   { userId, deviceId } -> { ok } | { ok:false, reason }
 *   POST /api/gateway/challenge  ChallengeRequest    -> ChallengeResponse & { ok:true } | { ok:false, reason }
 *   POST /api/gateway/execute    ExecuteRequest      -> ExecuteResponse
 *   POST /api/gateway/redeem     RedeemRequest       -> RedeemResponse
 *
 * Environment:
 *   DEMO_MOCK_BIOMETRIC=true   accept the browser demo's software key (default: false)
 *   BIOMETRIC_KEYSTORE_PATH    JSON file for enrolled public keys (default .data/biometric-device-keys.json)
 *   BIOMETRIC_AUDIT_PATH       JSONL audit file (default .data/biometric-audit.jsonl)
 */
import { ConsoleFileAuditLog } from './audit';
import { createBiometricGateway, type BiometricGateway, type GatewayFailure } from './gateway';
import { JsonFileDeviceKeyStore, MemoryEphemeralStore } from './stores';

const MAX_BODY_BYTES = 16 * 1024;

export const isMockBiometricEnabled = () => process.env.DEMO_MOCK_BIOMETRIC === 'true';

// Each API route is bundled separately; keep ONE gateway (and so one challenge
// and receipt store) per server process by hanging it off globalThis.
const holder = globalThis as typeof globalThis & { __digibankBiometricGateway?: { gateway: BiometricGateway; mock: boolean } };

/** Process-wide gateway built from env.  Rebuilt if DEMO_MOCK_BIOMETRIC changes. */
export function defaultGateway(): BiometricGateway {
  const mock = isMockBiometricEnabled();
  if (!holder.__digibankBiometricGateway || holder.__digibankBiometricGateway.mock !== mock) {
    const gateway = createBiometricGateway({
      keys: new JsonFileDeviceKeyStore(process.env.BIOMETRIC_KEYSTORE_PATH || '.data/biometric-device-keys.json'),
      ephemeral: new MemoryEphemeralStore(),
      audit: new ConsoleFileAuditLog(process.env.BIOMETRIC_AUDIT_PATH || '.data/biometric-audit.jsonl'),
      allowMock: mock,
      allowSimulated: false,
    });
    holder.__digibankBiometricGateway = { gateway, mock };
  }
  return holder.__digibankBiometricGateway.gateway;
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

function statusFor(reason: GatewayFailure) {
  if (reason === 'internal_error') return 500;
  if (reason === 'invalid_request' || reason === 'invalid_draft' || reason === 'invalid_public_key') return 400;
  return 403;
}

async function readBody(request: Request): Promise<unknown> {
  if (request.method !== 'POST') throw new RangeError('method');
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new RangeError('size');
  return JSON.parse(text);
}

type Action = 'enroll' | 'revoke' | 'challenge' | 'execute' | 'redeem';

export function createBiometricHandler(action: Action, getGateway: () => BiometricGateway = defaultGateway) {
  return async function POST(request: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await readBody(request);
    } catch {
      return json({ ok: false, reason: 'invalid_request' }, 400);
    }
    try {
      const gateway = getGateway();
      const b = body as never;
      const result = action === 'enroll' ? await gateway.enroll(b)
        : action === 'revoke' ? await gateway.revoke(b)
          : action === 'challenge' ? await gateway.issueChallenge(b)
            : action === 'execute' ? await gateway.execute(b)
              : await gateway.redeem(b);
      return result.ok ? json(result) : json(result, statusFor(result.reason as GatewayFailure));
    } catch {
      // Fail closed: an unexpected error is a rejection, never a pass.
      return json({ ok: false, reason: 'internal_error' }, 500);
    }
  };
}

export function biometricConfigHandler() {
  return async function GET(): Promise<Response> {
    return json({ mockBiometric: isMockBiometricEnabled() });
  };
}
