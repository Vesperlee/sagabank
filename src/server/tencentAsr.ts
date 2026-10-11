/// <reference types="node" />
import { WebSocket, type RawData } from 'ws';
import { createHmac } from 'node:crypto';

/**
 * Tencent Cloud Real-Time ASR (RTASR) via WebSocket.
 *
 * This module connects to Tencent's streaming ASR WebSocket endpoint,
 * sends audio data, and collects the transcription result.
 *
 * Authentication uses the Cloud API SecretId/SecretKey pair — NOT UserSig.
 * The signature is: base64(hmac-sha256(secretKey,
 *   "secretid={secretId}&timestamp={ts}&expired={expired}"))
 *
 * @see https://cloud.tencent.com/document/product/1093/48982
 */

const ASR_WS_URL = 'wss://asr.cloud.tencent.com/asr/v2';

interface AsrMessage {
  code?: number;
  message?: string;
  result?: string;
  final?: number;
  slice_type?: number;
  voice_id?: string;
  message_id?: number;
}

/**
 * Generate the RTASR WebSocket signature.
 *
 * signature = base64(hmac-sha256(secretKey,
 *   "secretid={secretId}&timestamp={ts}&expired={expired}"))
 *
 * The signature uses the raw (un-encoded) values in the signing string.
 * The resulting base64 signature must be URL-encoded when placed in the
 * query string.
 */
export function genAsrSignature(
  secretId: string,
  secretKey: string,
  timestamp: number,
  expired: number,
): string {
  const signString = `secretid=${secretId}&timestamp=${timestamp}&expired=${expired}`;
  return createHmac('sha256', secretKey).update(signString).digest('base64');
}

/**
 * MIME type → numeric VoiceFormat code for RTASR.
 *
 * 1 = raw PCM (16-bit, 16kHz, mono)
 * 4 = WAV
 * 6 = speex
 * 8 = AMR
 * 10 = MP3
 * 12 = M4A
 */
const FORMAT_MAP: Record<string, string> = {
  'audio/mpeg': '10',
  'audio/mp3': '10',
  'audio/mp4': '12',
  'video/mp4': '12',
  'audio/wav': '4',
  'audio/wave': '4',
  'audio/x-wav': '4',
  'audio/webm': '10',
  'video/webm': '10',
  'audio/m4a': '12',
  'audio/x-m4a': '12',
};

/**
 * Connect to Tencent RTASR WebSocket, send an audio file, and collect
 * the full transcript.
 *
 * @param audioBuffer  - Raw audio bytes to send
 * @param mimeType     - MIME type of the audio (determines voice_format)
 * @param options      - Tencent Cloud API credentials
 * @returns            - The recognised text
 */
export async function transcribeAudio(
  audioBuffer: Buffer,
  mimeType: string,
  options: {
    secretId: string;
    cloudSecretKey: string;
    sdkAppId: string;
    signal?: AbortSignal;
  },
): Promise<{ text: string }> {
  if (!options.secretId || !options.cloudSecretKey) {
    throw new Error('Tencent ASR is not configured. Set TENCENT_SECRET_ID and TENCENT_CLOUD_SECRET_KEY.');
  }

  const voiceFormat = FORMAT_MAP[mimeType.toLowerCase()] ?? '10';
  const timestamp = Math.floor(Date.now() / 1000);
  const expired = timestamp + 60;
  const signature = genAsrSignature(options.secretId, options.cloudSecretKey, timestamp, expired);
  const voiceId = `asr_${Math.random().toString(36).slice(2, 10)}`;

  const params = new URLSearchParams({
    secretid: options.secretId,
    timestamp: String(timestamp),
    expired: String(expired),
    voice_id: voiceId,
    engine_model_type: '16k_en',
    voice_format: voiceFormat,
    needvad: '1',
    filter_dirty: '0',
    filter_pinyin: '0',
    convert_num_mode: '1',
    signature: signature,
  });

  const url = `${ASR_WS_URL}/${options.sdkAppId}?${params.toString()}`;

  return new Promise<{ text: string }>((resolve, reject) => {
    let finalText = '';
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch { /* noop */ }
      fn();
    };

    const timeout = setTimeout(() => {
      finish(() => reject(new Error('ASR timed out. Please try again.')));
    }, 30_000);

    const onAbort = () => {
      clearTimeout(timeout);
      finish(() => reject(new Error('Transcription was cancelled.')));
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) { onAbort(); return; }

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      clearTimeout(timeout);
      reject(new Error(`ASR connection failed: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }

    ws.on('open', () => {
      // Send the entire audio file as a single binary message.
      ws.send(audioBuffer);
    });

    ws.on('message', (data: RawData) => {
      try {
        const msg = JSON.parse(data.toString()) as AsrMessage;
        if (msg.code !== undefined && msg.code !== 0) {
          clearTimeout(timeout);
          finish(() => reject(new Error(`ASR error ${msg.code}: ${msg.message ?? ''}`)));
          return;
        }
        if (msg.result) {
          finalText = msg.result;
          if (msg.final === 1) {
            clearTimeout(timeout);
            finish(() => resolve({ text: finalText.trim() }));
          }
        }
      } catch {
        // not JSON, ignore
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timeout);
      finish(() => reject(new Error(`ASR WebSocket error: ${err.message}`)));
    });

    ws.on('close', () => {
      clearTimeout(timeout);
      if (finalText.trim()) {
        finish(() => resolve({ text: finalText.trim() }));
      } else {
        finish(() => reject(new Error('ASR connection closed with no result.')));
      }
    });
  });
}
