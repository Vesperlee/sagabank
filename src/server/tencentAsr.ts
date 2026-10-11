/// <reference types="node" />
import { WebSocket, type RawData } from 'ws';
import { createHmac } from 'node:crypto';

/**
 * Tencent Cloud real-time ASR via WebSocket.
 *
 * This module connects to Tencent's streaming ASR WebSocket endpoint,
 * sends raw PCM audio, and collects the transcription result.
 *
 * Unlike the Cloud API (TC3-HMAC-SHA256), the WebSocket endpoint uses
 * UserSig authentication (HMAC-SHA256 with the TRTC SecretKey), so it
 * works with the same credentials already configured for TRTC.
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
}

/**
 * Generate a TRTC UserSig for ASR authentication.
 * Uses the same HMAC-SHA256 algorithm as tencentSig.ts.
 */
function genUserSig(sdkAppId: string, secretKey: string, userId: string): string {
  const currentTime = Math.floor(Date.now() / 1000);
  const expire = currentTime + 60 * 60 * 24;
  const content = `TLS.identifier:${userId}\nTLS.sdkappid:${sdkAppId}\nTLS.time:${currentTime}\nTLS.expire:${expire}\nTLS.sig:`;
  const sig = createHmac('sha256', secretKey).update(content).digest();
  const sigBase64 = sig.toString('base64');
  const sigContent = content + sigBase64;
  return Buffer.from(sigContent).toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * MIME type → Tencent VoiceFormat code mapping.
 *
 * For the WebSocket ASR, voice-format is a string:
 * "1" = raw PCM, "wav" = WAV, "mp3" = MP3, etc.
 */
const FORMAT_MAP: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'mp4',
  'video/mp4': 'mp4',
  'audio/wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'mp3', // treat webm/opus as MP3 for Tencent
  'video/webm': 'mp3',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
};

/**
 * Connect to Tencent ASR WebSocket, send an audio file, and collect
 * the full transcript.
 *
 * @param audioBase64  - Base64-encoded audio data (unused for WebSocket;
 *                       we send raw binary)
 * @param audioBuffer  - Raw audio bytes to stream
 * @param mimeType     - MIME type of the audio
 * @param options      - Tencent credentials
 * @returns            - The recognised text
 */
export async function transcribeAudio(
  audioBuffer: Buffer,
  mimeType: string,
  options: {
    sdkAppId: string;
    secretKey: string;
    fetch?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<{ text: string }> {
  if (!options.sdkAppId || !options.secretKey) {
    throw new Error('Tencent ASR is not configured. Set TENCENT_SDK_APP_ID and TENCENT_SECRET_KEY.');
  }

  const voiceFormat = FORMAT_MAP[mimeType.toLowerCase()] ?? 'mp3';
  const userId = `asr_${Math.random().toString(36).slice(2, 10)}`;
  const userSig = genUserSig(options.sdkAppId, options.secretKey, userId);

  const params = new URLSearchParams({
    userid: userId,
    usersig: userSig,
    'engine-model-type': '16k_en',
    'voice-format': voiceFormat,
    'needvad': '1',
    'filter-dirty': '0',
    'filter-pinyin': '0',
    'convert_num_mode': '1',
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
      // The ASR engine processes it and returns results.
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
      // If we got any text, return it even if the connection closed
      // without an explicit final flag
      if (finalText.trim()) {
        finish(() => resolve({ text: finalText.trim() }));
      } else {
        finish(() => reject(new Error('ASR connection closed with no result.')));
      }
    });
  });
}
