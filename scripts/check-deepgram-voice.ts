import { writeFileSync } from 'node:fs';
import { createDeepgramTtsHandler } from '../src/server/deepgramTts';

// A synthetic greeting only; no banking data or credentials are printed.
async function main() {
  const response = await createDeepgramTtsHandler()(new Request('http://localhost/api/tts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Hello. I am Saga, your banking assistant. How can I help you today?' }),
  }));
  const data = await response.json();
  if (!response.ok) { console.error(`Deepgram speech check: HTTP ${response.status}. ${data.error}`); process.exitCode = 1; return; }
  const audio = Buffer.from(data.audio, 'base64');
  if (process.argv[2]) writeFileSync(process.argv[2], audio);
  console.log(`Deepgram speech check passed: ${audio.length} MP3 bytes.`);
}
void main().catch(() => { console.error('Deepgram speech check failed.'); process.exitCode = 1; });
