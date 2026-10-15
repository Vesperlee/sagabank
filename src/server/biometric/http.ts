/// <reference types="node" />
/**
 * HTTP handlers for the biometric gateway (Expo Router API routes).
 *
 * All POST routes need X-Session-Token, and the body's userId must be the
 * session's user (401 unauthenticated / 403 session_user_mismatch).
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
 *   UPSTASH_REDIS_REST_URL +
 *   UPSTASH_REDIS_REST_TOKEN   both set -> Upstash Redis stores (required on EAS Hosting)
 *   BIOMETRIC_STORE            optional: 'redis' (require Redis; refuse if missing)
 *                              or 'local' (force local stores).  Default: auto.
 *   BIOMETRIC_KEYSTORE_PATH    local only: JSON file for public keys (default .data/biometric-device-keys.json)
 *   BIOMETRIC_AUDIT_PATH       local only: JSONL audit file (default .data/biometric-audit.jsonl)
 */
import { authenticateRequest, unauthenticated, type Authenticated } from '../auth/http';
import { ConsoleFileAuditLog, type AuditLog } from './audit';
import { createBiometricGateway, type BiometricGateway, type GatewayFailure } from './gateway';
import { RedisAuditLog, RedisDeviceKeyStore, RedisEphemeralStore, type RedisLike } from './redisStores';
import { createUpstashClient } from './upstashClient';
import { checkStockOrder, quoteSecret } from '../market/quotes';
import {
  JsonFileDeviceKeyStore, MemoryEphemeralStore, StoreUnavailableError,
  type DeviceKeyStore, type EphemeralStore,
} from './stores';

const MAX_BODY_BYTES = 16 * 1024;

export const isMockBiometricEnabled = () => process.env.DEMO_MOCK_BIOMETRIC === 'true';

export type StoreKind = 'redis' | 'local' | 'unavailable';
type Stores = { kind: StoreKind; keys: DeviceKeyStore; ephemeral: EphemeralStore; audit: AuditLog };

/** Every call fails: used when the configuration says Redis but it is not usable. */
const unavailable = () => { throw new StoreUnavailableError('Biometric store is not configured.'); };
const UNAVAILABLE_STORES: Omit<Stores, 'kind'> = {
  keys: { get: async () => unavailable(), put: async () => unavailable() },
  ephemeral: {
    putChallenge: async () => unavailable(), takeChallenge: async () => unavailable(),
    putReceipt: async () => unavailable(), takeReceipt: async () => unavailable(), invalidateDevice: async () => unavailable(),
  },
  audit: { record: () => unavailable() },
};

/**
 * Pick the stores from the environment.  Never silently falls back to local
 * stores when Redis was asked for: a half-set or forced-but-missing Redis
 * config makes every biometric request fail closed instead.
 */
export function selectStores(env: Record<string, string | undefined> = process.env, makeRedis?: (url: string, token: string) => RedisLike): Stores {
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  const mode = env.BIOMETRIC_STORE?.trim().toLowerCase();
  const local = (): Stores => ({
    kind: 'local',
    keys: new JsonFileDeviceKeyStore(env.BIOMETRIC_KEYSTORE_PATH || '.data/biometric-device-keys.json'),
    ephemeral: new MemoryEphemeralStore(),
    audit: new ConsoleFileAuditLog(env.BIOMETRIC_AUDIT_PATH || '.data/biometric-audit.jsonl'),
  });
  if (mode === 'local') return local();
  if (url && token) {
    const redis = (makeRedis ?? createUpstashClient)(url, token);
    return { kind: 'redis', keys: new RedisDeviceKeyStore(redis), ephemeral: new RedisEphemeralStore(redis), audit: new RedisAuditLog(redis) };
  }
  if (mode === 'redis' || url || token) return { kind: 'unavailable', ...UNAVAILABLE_STORES };
  return local();
}

// Each API route is bundled separately; keep ONE gateway (and so one challenge
// and receipt store) per server process by hanging it off globalThis.
const holder = globalThis as typeof globalThis & { __sagabankBiometricGateway?: { gateway: BiometricGateway; mock: boolean; store: StoreKind } };

/** Process-wide gateway built from env.  Rebuilt if DEMO_MOCK_BIOMETRIC changes. */
export function defaultGateway(): BiometricGateway {
  const mock = isMockBiometricEnabled();
  if (!holder.__sagabankBiometricGateway || holder.__sagabankBiometricGateway.mock !== mock) {
    const { kind, keys, ephemeral, audit } = selectStores();
    // Store TYPE only: never the URL or token.
    console.info(JSON.stringify({ level: 'info', event: 'biometric_store_selected', store: kind, mockBiometric: mock }));
    const gateway = createBiometricGateway({
      keys, ephemeral, audit, allowMock: mock, allowSimulated: false,
      // A stock order's signed quote and market hours are checked before Face ID and before settlement.
      checkDraft: (draft, phase, at) => draft.type === 'prepare_stock_order' ? checkStockOrder(draft.order, phase, at, quoteSecret()) : null,
    });
    holder.__sagabankBiometricGateway = { gateway, mock, store: kind };
  }
  return holder.__sagabankBiometricGateway.gateway;
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

function statusFor(reason: GatewayFailure) {
  if (reason === 'store_unavailable') return 503;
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

/**
 * Every action needs a signed-in user (X-Session-Token), and the request's
 * userId must be that user: nobody can enroll, revoke or sign for someone else.
 */
export function createBiometricHandler(
  action: Action,
  getGateway: () => BiometricGateway = defaultGateway,
  authenticate: (request: Request) => Promise<Authenticated | null> = authenticateRequest,
) {
  return async function POST(request: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await readBody(request);
    } catch {
      return json({ ok: false, reason: 'invalid_request' }, 400);
    }
    try {
      const auth = await authenticate(request);
      if (!auth) return unauthenticated();
      if ((body as { userId?: unknown } | null)?.userId !== auth.userId) return json({ ok: false, reason: 'session_user_mismatch' }, 403);
      const gateway = getGateway();
      const b = body as never;
      const result = action === 'enroll' ? await gateway.enroll(b)
        : action === 'revoke' ? await gateway.revoke(b)
          : action === 'challenge' ? await gateway.issueChallenge(b)
            : action === 'execute' ? await gateway.execute(b)
              : await gateway.redeem(b);
      return result.ok ? json(result) : json(result, statusFor(result.reason as GatewayFailure));
    } catch (err) {
      // Fail closed: an unexpected error is a rejection, never a pass.
      return err instanceof StoreUnavailableError
        ? json({ ok: false, reason: 'store_unavailable' }, 503)
        : json({ ok: false, reason: 'internal_error' }, 500);
    }
  };
}

export function biometricConfigHandler() {
  return async function GET(): Promise<Response> {
    return json({ mockBiometric: isMockBiometricEnabled() });
  };
}
