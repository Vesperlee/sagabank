/// <reference types="node" />
import { createHmac, createHash } from 'node:crypto';

/**
 * Tencent Cloud TTS (TextToVoice) server-side proxy.
 *
 * The client never sees the SecretId/SecretKey. The client posts text to
 * `/api/tts`, this module signs a request to the Tencent Cloud TextToVoice
 * API, and returns base64-encoded audio the browser can play via an
 * <audio> element or AudioContext.
 *
 * @see https://cloud.tencent.com/document/product/1073/37995 (TextToVoice API)
 */

const TTS_ENDPOINT = 'tts.tencentcloudapi.com';
const TTS_SERVICE = 'tts';
const TTS_VERSION = '2019-08-23';
const TTS_ACTION = 'TextToVoice';

export interface TtsResult {
  audioBase64: string;
  sessionId: string;
}

/**
 * Generate the TC3-HMAC-SHA256 signature for Tencent Cloud API v3.
 *
 * @see https://cloud.tencent.com/document/api/213/30654
 */
function buildSignedHeaders(
  payload: string,
  secretId: string,
  secretKey: string,
  region: string,
  timestamp: number,
): Record<string, string> {
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const service = TTS_SERVICE;

  // 1. Canonical request
  const canonicalUri = '/';
  const canonicalQueryString = '';
  const canonicalHeaders = `content-type:application/json; charset=utf-8\n` +
    `host:${TTS_ENDPOINT}\n` +
    `x-tc-action:${TTS_ACTION.toLowerCase()}\n`;
  const signedHeaders = 'content-type;host;x-tc-action';
  const hashedPayload = createHash('sha256').update(payload).digest('hex');
  const canonicalRequest = `${TTS_ACTION}\n${canonicalUri}\n${canonicalQueryString}\n${canonicalHeaders}\n${signedHeaders}\n${hashedPayload}`;

  // 2. String to sign
  const credentialScope = `${date}/${service}/tc3_request`;
  const hashedCanonicalRequest = createHash('sha256').update(canonicalRequest).digest('hex');
  const stringToSign = `TC3-HMAC-SHA256\n${timestamp}\n${credentialScope}\n${hashedCanonicalRequest}`;

  // 3. Signature
  const secretDate = createHmac('sha256', `TC3${secretKey}`).update(date).digest();
  const secretService = createHmac('sha256', secretDate).update(service).digest();
  const secretSigning = createHmac('sha256', secretService).update('tc3_request').digest();
  const signature = createHmac('sha256', secretSigning).update(stringToSign).digest('hex');

  // 4. Authorization header
  const authorization = `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    'Content-Type': 'application/json; charset=utf-8',
    'X-TC-Action': TTS_ACTION,
    'X-TC-Version': TTS_VERSION,
    'X-TC-Timestamp': String(timestamp),
    'X-TC-Region': region,
    'Authorization': authorization,
    'Host': TTS_ENDPOINT,
  };
}

/**
 * Call Tencent Cloud TextToVoice API and return base64-encoded MP3 audio.
 */
export async function synthesizeSpeech(
  text: string,
  options: {
    secretId: string;
    secretKey: string;
    region: string;
    voiceType: string;
    fetch?: typeof fetch;
  },
): Promise<TtsResult> {
  const fetchProvider = options.fetch ?? fetch;

  // Truncate to Tencent's 150-character limit per call
  const truncated = text.slice(0, 150);

  const payload = JSON.stringify({
    Text: truncated,
    SessionId: `digibank_${Date.now()}`,
    ModelType: 1,
    Volume: 0,
    Speed: 0,
    VoiceType: parseInt(options.voiceType, 10) || 1010,
    PrimaryLanguage: 1,
    SampleRate: 16000,
    Codec: 'mp3',
    EnableSubtitle: false,
  });

  const timestamp = Math.floor(Date.now() / 1000);
  const headers = buildSignedHeaders(payload, options.secretId, options.secretKey, options.region, timestamp);

  const response = await fetchProvider(`https://${TTS_ENDPOINT}`, {
    method: 'POST',
    headers,
    body: payload,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Tencent TTS HTTP ${response.status}: ${errText.slice(0, 200)}`);
  }

  const body = await response.json() as {
    Response?: {
      Audio?: string;
      SessionId?: string;
      Error?: { Code?: string; Message?: string };
    };
  };

  const data = body.Response;
  if (!data) throw new Error('Tencent TTS: malformed response');
  if (data.Error) {
    throw new Error(`Tencent TTS error: ${data.Error.Code ?? 'unknown'} — ${data.Error.Message ?? ''}`);
  }
  if (!data.Audio) throw new Error('Tencent TTS: no audio in response');

  return { audioBase64: data.Audio, sessionId: data.SessionId ?? '' };
}

/**
 * Synthesize speech, splitting long text into chunks (max 150 chars each)
 * and concatenating the resulting base64 audio segments sequentially.
 */
export async function synthesizeLongSpeech(
  text: string,
  options: {
    secretId: string;
    secretKey: string;
    region: string;
    voiceType: string;
    fetch?: typeof fetch;
  },
): Promise<string[]> {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  // Split on sentence boundaries, then group into <=150-char chunks
  const sentences = clean.match(/[^.!?]+[.!?]*/g) ?? [clean];
  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if ((current + sentence).length > 150) {
      if (current) chunks.push(current);
      // If a single sentence is >150 chars, hard-split it
      if (sentence.length > 150) {
        for (let i = 0; i < sentence.length; i += 150) {
          chunks.push(sentence.slice(i, i + 150));
        }
        current = '';
      } else {
        current = sentence.trim();
      }
    } else {
      current += sentence;
    }
  }
  if (current) chunks.push(current);

  // Synthesize each chunk sequentially
  const results: string[] = [];
  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const result = await synthesizeSpeech(trimmed, options);
    results.push(result.audioBase64);
  }
  return results;
}
