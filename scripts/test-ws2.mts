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

// Try multiple signature algorithms
const signString = `secretid=${secretId}&timestamp=${timestamp}&expired=${expired}`;

// Method 1: HMAC-SHA256 -> base64
const sig1 = createHmac('sha256', secretKey).update(signString).digest('base64');

// Method 2: HMAC-SHA256 -> hex
const sig2 = createHmac('sha256', secretKey).update(signString).digest('hex');

// Method 3: Maybe the signString needs to include all params?
// Try with engine_model_type, voice_format, needvad too
const signStringFull = `secretid=${secretId}&timestamp=${timestamp}&expired=${expired}&voice_id=${userId}&engine_model_type=16k_en&voice_format=1&needvad=1`;
const sig3 = createHmac('sha256', secretKey).update(signStringFull).digest('base64');

// Method 4: Maybe need to URL-encode the values in the signString too
const signStringEncoded = `secretid=${encodeURIComponent(secretId)}&timestamp=${timestamp}&expired=${expired}`;
const sig4 = createHmac('sha256', secretKey).update(signStringEncoded).digest('base64');

const signatures = [
  { name: 'hmac-base64', sig: sig1 },
  { name: 'hmac-hex', sig: sig2 },
  { name: 'hmac-full-params', sig: sig3 },
  { name: 'hmac-encoded', sig: sig4 },
];

for (const { name, sig } of signatures) {
  console.log(`\n=== Testing signature method: ${name} ===`);

  const result = await new Promise<string>((resolve) => {
    const params = new URLSearchParams({
      secretid: secretId,
      timestamp: String(timestamp),
      expired: String(expired),
      voice_id: userId,
      engine_model_type: '16k_en',
      voice_format: '1',
      needvad: '1',
      signature: sig,
    });

    const url = `wss://asr.cloud.tencent.com/asr/v2/${sdkAppId}?${params.toString()}`;
    const ws = new WebSocket(url);

    const t = setTimeout(() => {
      ws.close();
      resolve('TIMEOUT');
    }, 5000);

    ws.on('message', (data) => {
      clearTimeout(t);
      const msg = data.toString();
      ws.close();
      resolve(msg);
    });

    ws.on('error', (err) => {
      clearTimeout(t);
      resolve('ERROR: ' + err.message);
    });

    ws.on('unexpected-response', (req, res) => {
      clearTimeout(t);
      resolve(`HTTP ${res.statusCode}`);
    });
  });

  console.log('Result:', result.slice(0, 200));
}

process.exit(0);
