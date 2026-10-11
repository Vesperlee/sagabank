import { getTencentConfig } from '../../server/tencentSig';
import { synthesizeLongSpeech } from '../../server/tencentTts';

/**
 * POST /api/tts
 *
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
