import { synthesizeSpeech } from '../src/server/tencentTts';
import { readFileSync } from 'node:fs';

const c = readFileSync('.env.local', 'utf8');
const getV = (k: string) => {
  const m = c.match(new RegExp('^' + k + '=(.+)$', 'm'));
  return m ? m[1].trim() : '';
};

const secretId = getV('TENCENT_SECRET_ID');
const secretKey = getV('TENCENT_SECRET_KEY');
const region = getV('TENCENT_REGION');

console.log('=== Testing Tencent TTS (Cloud API v3) ===');
console.log('SecretId:', secretId.slice(0, 10) + '...');
console.log('SecretKey:', secretKey.slice(0, 4) + '...');
console.log('Region:', region);

try {
  const result = await synthesizeSpeech('Hello test', {
    secretId,
    secretKey,
    region,
    voiceType: '1010',
  });
  console.log('✅ TTS succeeded! Audio base64 length:', result.audioBase64.length);
} catch (err) {
  console.error('❌ TTS error:', err instanceof Error ? err.message : String(err));
}
