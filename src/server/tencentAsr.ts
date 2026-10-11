/// <reference types="node" />
import { createHmac, createHash } from 'node:crypto';

/**
 * Tencent Cloud Flash ASR (一句话识别) server-side proxy.
 *
 * The client never sees the SecretId/SecretKey. The client posts an
 * audio file to `/api/transcribe`, this module signs a request to the
 * Tencent Cloud FlashRecognise API, and returns the recognised text.
 *
 * Flash ASR accepts a complete audio file (up to 60 seconds) and
 * returns the full transcript in one call — ideal for the push-to-talk
 * voice input flow.
 *
 * @see https://cloud.tencent.com/document/product/1093/35637 (Flash ASR)
 */

const ASR_ENDPOINT = 'asr.tencentcloudapi.com';
const ASR_SERVICE = 'asr';
const ASR_VERSION = '2019-06-14';
const ASR_ACTION = 'FlashRecognise';

export interface TencentAsrResult {
  text: string;
}

/**
 * Generate the TC3-HMAC-SHA256 signature for Tencent Cloud API v3.
 *
 * This mirrors the signing logic in tencentTts.ts but targets the ASR
 * service. Keeping it here keeps the module self-contained.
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
  const service = ASR_SERVICE;

  // 1. Canonical request
  const canonicalUri = '/';
  const canonicalQueryString = '';
  const canonicalHeaders = `content-type:application/json; charset=utf-8\n` +
    `host:${ASR_ENDPOINT}\n` +
    `x-tc-action:${ASR_ACTION.toLowerCase()}\n`;
  const signedHeaders = 'content-type;host;x-tc-action';
  const hashedPayload = createHash('sha256').update(payload).digest('hex');
  const canonicalRequest = `${ASR_ACTION}\n${canonicalUri}\n${canonicalQueryString}\n${canonicalHeaders}\n${signedHeaders}\n${hashedPayload}`;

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
    'X-TC-Action': ASR_ACTION,
    'X-TC-Version': ASR_VERSION,
    'X-TC-Timestamp': String(timestamp),
    'X-TC-Region': region,
    'Authorization': authorization,
    'Host': ASR_ENDPOINT,
  };
}

/**
 * MIME type → Tencent VoiceFormat code mapping.
 *
 * Tencent Flash ASR accepts: 1 = raw PCM, 4 = WAV, 6 = Speex,
 * 10 = MP3, 12 = M4A, 14 = MP4.
 */
const FORMAT_MAP: Record<string, number> = {
  'audio/mpeg': 10,
  'audio/mp3': 10,
  'audio/mp4': 12,
  'video/mp4': 14,
  'audio/wav': 4,
  'audio/wave': 4,
  'audio/x-wav': 4,
  'audio/webm': 10, // treat webm/opus as MP3 for Tencent
  'video/webm': 10,
  'audio/m4a': 12,
  'audio/x-m4a': 12,
};

/**
 * Call Tencent Cloud FlashRecognise API with a base64-encoded audio file.
 *
 * @param audioBase64  - Base64-encoded audio data
 * @param mimeType     - MIME type of the audio (used to set VoiceFormat)
 * @param options      - Tencent credentials and region
 * @returns            - The recognised text
 */
export async function transcribeAudio(
  audioBase64: string,
  mimeType: string,
  options: {
    secretId: string;
    secretKey: string;
    region: string;
    fetch?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<TencentAsrResult> {
  const fetchProvider = options.fetch ?? fetch;

  if (!options.secretId || !options.secretKey) {
    throw new Error('Tencent ASR is not configured. Set TENCENT_SECRET_ID and TENCENT_SECRET_KEY.');
  }

  const voiceFormat = FORMAT_MAP[mimeType.toLowerCase()] ?? 10; // default MP3

  const payload = JSON.stringify({
    EngineModelType: '16k_en', // 16k English; use 16k_zh for Chinese
    VoiceFormat: voiceFormat,
    Data: audioBase64,
    SourceDesc: 'digibank-voice-input',
  });

  const timestamp = Math.floor(Date.now() / 1000);
  const headers = buildSignedHeaders(payload, options.secretId, options.secretKey, options.region, timestamp);

  const response = await fetchProvider(`https://${ASR_ENDPOINT}`, {
    method: 'POST',
    headers,
    body: payload,
    signal: options.signal,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Tencent ASR HTTP ${response.status}: ${errText.slice(0, 200)}`);
  }

  const body = await response.json() as {
    Response?: {
      Result?: string;
      AudioDuration?: number;
      Error?: { Code?: string; Message?: string };
    };
  };

  const data = body.Response;
  if (!data) throw new Error('Tencent ASR: malformed response');
  if (data.Error) {
    throw new Error(`Tencent ASR error: ${data.Error.Code ?? 'unknown'} — ${data.Error.Message ?? ''}`);
  }
  if (!data.Result) throw new Error('Tencent ASR: no result text');

  return { text: data.Result };
}
