import { createHmac } from 'node:crypto';
import { deflateSync } from 'node:zlib';

/** Tencent TLS 2.0 uses a duration, compressed JSON, and a custom Base64 alphabet. */
export function genUserSig(sdkAppId: string, secretKey: string, userId: string) {
  if (!/^\d+$/.test(sdkAppId) || !secretKey || !/^[\w-]{1,32}$/.test(userId)) throw new Error('Invalid TRTC parameters');
  const time = Math.floor(Date.now() / 1000);
  const duration = 900;
  const content = `TLS.identifier:${userId}\nTLS.sdkappid:${sdkAppId}\nTLS.time:${time}\nTLS.expire:${duration}\n`;
  const doc = {
    'TLS.ver': '2.0', 'TLS.identifier': userId, 'TLS.sdkappid': Number(sdkAppId),
    'TLS.time': time, 'TLS.expire': duration,
    'TLS.sig': createHmac('sha256', secretKey).update(content).digest('base64'),
  };
  const userSig = deflateSync(JSON.stringify(doc)).toString('base64')
    .replace(/\+/g, '*').replace(/\//g, '-').replace(/=/g, '_');
  return { sdkAppId, userId, userSig, expire: time + duration };
}

export function getTencentConfig() {
  const sdkAppId = process.env.TENCENT_SDK_APP_ID?.trim() ?? '';
  const secretKey = process.env.TENCENT_SECRET_KEY?.trim() ?? '';
  const cloudSecretKey = process.env.TENCENT_CLOUD_SECRET_KEY?.trim() ?? '';
  const secretId = process.env.TENCENT_SECRET_ID?.trim() ?? '';
  if (!/^\d+$/.test(sdkAppId) || !secretKey) return null;
  return {
    sdkAppId, secretKey, cloudSecretKey, secretId,
    region: process.env.TENCENT_REGION?.trim() || 'ap-singapore',
    ttsVoiceType: process.env.TENCENT_TTS_VOICE_TYPE?.trim() || '1050',
  };
}
