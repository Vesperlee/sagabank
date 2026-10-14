import { authenticateRequest } from '../../server/auth/http';
import { getTencentConfig } from '../../server/tencentSig';
import { synthesizeLongSpeech } from '../../server/tencentTts';

// A small per-process budget, like /api/chat and /api/transcribe.
const MAX_REQUESTS_PER_MINUTE = 20;
let windowStart = Date.now();
let requests = 0;

/**
 * POST /api/tts
 *
 * Requires X-Session-Token (paid Tencent usage).
 * Body: { text: string }
 * Response: { audio: string[] }  (array of base64-encoded MP3 chunks)
 *
 * The client plays each chunk sequentially via an Audio element.
 * The SecretId/SecretKey never leave the server.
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
    return Response.json({ error: 'Speech is busy. Please wait a minute and try again.' }, { status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });
  }
  requests += 1;

  const config = getTencentConfig();
  if (!config || !config.secretId || !config.cloudSecretKey) {
    return Response.json(
      { error: 'Tencent TTS is not configured. Set TENCENT_SECRET_ID and TENCENT_CLOUD_SECRET_KEY in .env.local' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  let body: { text?: unknown };
  try {
    body = await request.json() as { text?: unknown };
  } catch {
    return Response.json({ error: 'Invalid JSON.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > 2000) {
    return Response.json({ error: 'Provide text (1–2000 characters).' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }

  try {
    const audio = await synthesizeLongSpeech(text, {
      secretId: config.secretId,
      secretKey: config.cloudSecretKey,
      region: config.region,
      voiceType: config.ttsVoiceType,
    });
    return Response.json(
      { audio },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return Response.json(
      { error: 'Text-to-speech failed. Please try again.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
};
