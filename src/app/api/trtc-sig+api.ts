import { authenticateRequest } from '../../server/auth/http';
import { getTencentConfig } from '../../server/tencentSig';
import { genAsrSignature } from '../../server/tencentAsr';

// A small per-process budget, like /api/chat and /api/transcribe.
const MAX_REQUESTS_PER_MINUTE = 10;
let windowStart = Date.now();
let requests = 0;

/**
 * POST /api/trtc-sig
 *
 * Returns Tencent RTASR WebSocket credentials for the client to use
 * when connecting to the streaming ASR endpoint.
 *
 * The client receives: sdkAppId, secretId, timestamp, expired, signature,
 * voiceId. The SecretKey never leaves the server.
 *
 * Requires X-Session-Token (paid Tencent usage).
 *
 * Response: {
 *   sdkAppId: string,
 *   secretId: string,
 *   timestamp: number,
 *   expired: number,
 *   signature: string,
 *   voiceId: string,
 * }
 */
export const POST = async function POST(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Use POST.' }, { status: 405, headers: { Allow: 'POST' } });
  }

  try {
    if (!(await authenticateRequest(request))) {
      return Response.json({ error: 'Please log in again.' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }
  } catch {
    return Response.json({ error: 'Your sign-in could not be checked. Please try again shortly.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  if (Date.now() - windowStart >= 60_000) { requests = 0; windowStart = Date.now(); }
  if (requests >= MAX_REQUESTS_PER_MINUTE) {
    return Response.json({ error: 'Voice is busy. Please wait a minute and try again.' }, { status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });
  }
  requests += 1;

  const config = getTencentConfig();
  if (!config || !config.secretId || !config.cloudSecretKey) {
    return Response.json(
      { error: 'Tencent ASR is not configured. Set TENCENT_SECRET_ID and TENCENT_CLOUD_SECRET_KEY in .env.local' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  // Use a random-ish user ID per session (no PII)
  const voiceId = `u_${Math.random().toString(36).slice(2, 10)}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const expired = timestamp + 60; // 1 minute

  try {
    const signature = genAsrSignature(
      config.secretId,
      config.cloudSecretKey,
      timestamp,
      expired,
    );
    return Response.json(
      {
        sdkAppId: config.sdkAppId,
        secretId: config.secretId,
        timestamp,
        expired,
        signature,
        voiceId,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return Response.json(
      { error: 'Failed to generate ASR credentials.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
};
