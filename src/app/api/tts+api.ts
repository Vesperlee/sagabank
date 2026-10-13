import { getTencentConfig } from '../../server/tencentSig';
import { synthesizeLongSpeech } from '../../server/tencentTts';
import { allowedVoiceOrigin, voiceBody, voiceJson } from '../../server/tencentApi';

let active = 0;
let requests = 0;
let windowStart = Date.now();
export async function POST(request: Request): Promise<Response> {
  if (!allowedVoiceOrigin(request)) return voiceJson({ error: 'Open voice from the banking app.' }, 403);
  let body: Record<string, unknown>;
  try { body = await voiceBody(request); } catch { return voiceJson({ error: 'Invalid speech request.' }, 400); }
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > 8000) return voiceJson({ error: 'Provide text between 1 and 8,000 characters.' }, 400);
  const config = getTencentConfig();
  if (!config?.secretId || !config.cloudSecretKey) return voiceJson({ error: 'Tencent speech playback is not configured.' }, 503);
  if (Date.now() - windowStart >= 60000) { windowStart = Date.now(); requests = 0; }
  if (active >= 2 || requests >= 20) return voiceJson({ error: 'Speech playback is busy. Please try again shortly.' }, 429);
  requests++; active++;
  try {
    const audio = await synthesizeLongSpeech(text, {
      secretId: config.secretId, secretKey: config.cloudSecretKey, region: config.region,
      voiceType: config.ttsVoiceType, signal: AbortSignal.any([request.signal, AbortSignal.timeout(60000)]),
    });
    return voiceJson({ audio });
  } catch {
    return voiceJson({ error: 'Tencent speech playback failed. Your reply is still available in chat.' }, 502);
  } finally { active--; }
}
