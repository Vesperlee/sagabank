import { WebSocket } from 'ws';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

const c = readFileSync('.env.local', 'utf8');
const getV = (k: string) => {
  const m = c.match(new RegExp('^' + k + '=(.+)$', 'm'));
  return m ? m[1].trim() : '';
};

const sdkAppId = getV('TENCENT_SDK_APP_ID');
const secretId = getV('TENCENT_SECRET_ID');
const secretKey = getV('TENCENT_SECRET_KEY');

const userId = `u_${Math.random().toString(36).slice(2, 10)}`;
const timestamp = Math.floor(Date.now() / 1000);
const expired = timestamp + 60;

// Per Tencent RTASR docs:
// https://cloud.tencent.com/document/product/1093/48982
//
// signature = base64(hmac-sha256(secretkey, signString))
// where signString = "secretid=XXX&timestamp=XXX&expired=XXX"
// (sorted alphabetically, URL-encoded values)
//
// The signature param should be URL-encoded in the final URL.

const signString = `secretid=${secretId}&timestamp=${timestamp}&expired=${expired}`;
const signature = createHmac('sha256', secretKey).update(signString).digest('base64');
const encodedSig = encodeURIComponent(signature);

const params = new URLSearchParams({
  secretid: secretId,
  timestamp: String(timestamp),
  expired: String(expired),
  voice_id: userId,
  engine_model_type: '16k_en',
  voice_format: '1',
  needvad: '1',
});

const url = `wss://asr.cloud.tencent.com/asr/v2/${sdkAppId}?${params.toString()}&signature=${encodedSig}`;

console.log('=== Testing RTASR with URL-encoded signature ===');
console.log('signString:', signString);
console.log('signature (raw):', signature);
console.log('signature (encoded):', encodedSig.slice(0, 60));

const ws = new WebSocket(url);

const timeout = setTimeout(() => {
  console.log('TIMEOUT');
  ws.close();
  process.exit(1);
}, 15000);

ws.on('open', () => {
  console.log('✅ WebSocket OPEN');
  const pcm = Buffer.alloc(32000);
  ws.send(pcm);
  console.log('Sent 1s of silent PCM.');
  setTimeout(() => {
    ws.close();
    process.exit(0);
  }, 5000);
});

ws.on('message', (data) => {
  console.log('Message:', data.toString().slice(0, 300));
});

ws.on('error', (err) => {
  clearTimeout(timeout);
  console.error('❌ Error:', err.message);
  process.exit(1);
});

ws.on('unexpected-response', (req, res) => {
  clearTimeout(timeout);
  console.error(`❌ HTTP ${res.statusCode}`);
  let body = '';
  res.on('data', (chunk) => body += chunk);
  res.on('end', () => {
    console.error('Body:', body.slice(0, 500));
    process.exit(1);
  });
});

ws.on('close', (code, reason) => {
  clearTimeout(timeout);
  console.log(`Closed: code=${code}`);
  process.exit(0);
});
