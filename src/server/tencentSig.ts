/// <reference types="node" />
import { createHmac } from 'node:crypto';

/**
 * Generate a Tencent TRTC UserSig using HMAC-SHA256.
 *
 * UserSig is a cryptographic signature that authenticates a client to the
 * TRTC backend. It MUST be generated server-side (never expose the
 * SecretKey to the client) and passed to the TRTC client SDK alongside
 * the SDKAppID and a user identifier.
 *
 * @see https://cloud.tencent.com/document/product/647/17275
 */

const SIG_EXPIRY_SECONDS = 60 * 60 * 24; // 24 hours

function base64UrlSafe(input: string | Buffer): string {
  return Buffer.from(input).toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Generate a TRTC UserSig.
 *
 * @param sdkAppId  - The SDKAppID from the TRTC console (numeric string)
 * @param secretKey - The SecretKey from the TRTC console
 * @param userId    - A unique identifier for this user (arbitrary string)
 * @returns The UserSig string
 */
export function genUserSig(
  sdkAppId: string,
  secretKey: string,
  userId: string,
): { sdkAppId: string; userId: string; userSig: string; expire: number } {
  if (!sdkAppId || !secretKey || !userId) {
    throw new Error('Missing required TRTC parameters');
  }

  const currentTime = Math.floor(Date.now() / 1000);
  const expire = currentTime + SIG_EXPIRY_SECONDS;

  // The raw signature string, per Tencent's spec:
  //   "TLS.identifier:{userId}\nTLS.sdkappid:{sdkAppId}\nTLS.time:{currentTime}\nTLS.expire:{expire}\n"
  const content = `TLS.identifier:${userId}\nTLS.sdkappid:${sdkAppId}\nTLS.time:${currentTime}\nTLS.expire:${expire}\nTLS.sig:`;

  // HMAC-SHA256 with the raw content + signature
  const sig = createHmac('sha256', secretKey).update(content).digest();
  const sigBase64 = sig.toString('base64');

  // The final signature string includes the content + the HMAC
  const sigContent = content + sigBase64;

  // The UserSig is the URL-safe base64 of the JSON-like content
  // Tencent's spec: base64(sigContent) but URL-safe
  const userSig = base64UrlSafe(sigContent);

  return { sdkAppId, userId, userSig, expire };
}

/**
 * Read Tencent credentials from the environment.
 *
 * Two key pairs are used:
 *  - TRTC SecretKey (TENCENT_SECRET_KEY)       — for UserSig generation
 *  - Cloud API SecretKey (TENCENT_CLOUD_SECRET_KEY) — for TC3-HMAC-SHA256
 *    signing (TTS) and RTASR WebSocket signatures (ASR).
 *
 * If TENCENT_CLOUD_SECRET_KEY is not set, falls back to TENCENT_SECRET_KEY
 * (works only when the same key is used for both TRTC and Cloud API).
 *
 * Returns null if the essential credentials are not configured.
 */
export function getTencentConfig(): {
  sdkAppId: string;
  secretKey: string;
  cloudSecretKey: string;
  secretId: string;
  region: string;
  ttsVoiceType: string;
} | null {
  const sdkAppId = process.env.TENCENT_SDK_APP_ID?.trim();
  const secretKey = process.env.TENCENT_SECRET_KEY?.trim();
  const cloudSecretKey = process.env.TENCENT_CLOUD_SECRET_KEY?.trim() || secretKey || '';
  const secretId = process.env.TENCENT_SECRET_ID?.trim();
  const region = process.env.TENCENT_REGION?.trim() || 'ap-singapore';
  const ttsVoiceType = process.env.TENCENT_TTS_VOICE_TYPE?.trim() || '1010';
  if (!sdkAppId || !secretKey) return null;
  return { sdkAppId, secretKey, cloudSecretKey, secretId: secretId || '', region, ttsVoiceType };
}
