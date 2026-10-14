import { allowedVoiceOrigin, voiceBody, voiceJson } from './tencentApi';
import { authenticateRequest, sessionCheckUnavailable, unauthenticated, type Authenticated } from './auth/http';

const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

async function readBounded(response: Response, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty speech response');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) { await reader.cancel(); throw new Error('Speech response too large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  signal.throwIfAborted();
  return Buffer.concat(chunks);
}

function providerError(status: number): Response {
  return voiceJson({ error: status === 429
    ? 'Deepgram speech quota or rate limit reached. Your reply is available in chat.'
    : [400, 401, 402, 403, 404].includes(status)
      ? 'Deepgram speech access was refused. Check the server API key and account allowance. Your reply is available in chat.'
      : 'Deepgram could not generate speech. Your reply is available in chat.' }, status === 429 ? 429 : 502);
}
type Options = {
  apiKey?: () => string | undefined; fetch?: typeof fetch; now?: () => number; timeoutMs?: number;
  /** Resolves the signed-in user; defaults to the X-Session-Token check. */
  authenticate?: (request: Request) => Promise<Authenticated | null>;
};

/** A read-aloud service only: no banking tools, conversation history, or execution. */
export function createDeepgramTtsHandler(options: Options = {}) {
  const now = options.now ?? Date.now;
  let windowStart = now();
  let count = 0;
  let active = 0;
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return voiceJson({ error: 'Use POST.' }, 405);
    if (!allowedVoiceOrigin(request)) return voiceJson({ error: 'Open voice from the banking app.' }, 403);
    // Paid provider calls are for signed-in users only.
    try {
      if (!(await (options.authenticate ?? authenticateRequest)(request))) return unauthenticated();
    } catch {
      return sessionCheckUnavailable();
    }
    let body: Record<string, unknown>;
    try { body = await voiceBody(request); } catch { return voiceJson({ error: 'Invalid speech request.' }, 400); }
    if (Object.keys(body).length !== 1 || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 1000) {
      return voiceJson({ error: 'Provide text between 1 and 1,000 characters.' }, 400);
    }
    const key = (options.apiKey ?? (() => process.env.DEEPGRAM_API_KEY))()?.trim();
    if (!key) return voiceJson({ error: 'Spoken replies need DEEPGRAM_API_KEY on the server. Your reply is available in chat.' }, 503);
    const model = process.env.DEEPGRAM_TTS_MODEL?.trim() || 'aura-2-thalia-en';
    if (!/^aura-(?:2-)?[a-z]{1,40}-[a-z]{2}$/.test(model)) {
      return voiceJson({ error: 'Deepgram speech model configuration is invalid.' }, 503);
    }
    if (now() - windowStart >= 60000) { windowStart = now(); count = 0; }
    if (active >= 2 || count >= 60) return voiceJson({ error: 'Spoken replies are busy. Please try again shortly. Your reply is available in chat.' }, 429);
    active++; count++;
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.signal.addEventListener('abort', abort, { once: true });
    if (request.signal.aborted) abort();
    const timeout = setTimeout(abort, options.timeoutMs ?? 45000);
    let failureCode = 'speech_request_failed';
    try {
      controller.signal.throwIfAborted();
      const providerFetch = options.fetch ?? fetch;
      const response = await providerFetch(`https://api.deepgram.com/v1/speak?model=${model}&encoding=mp3`, {
        // Workers support manual redirects; reject every non-2xx response below
        // so the Authorization header can never follow a redirect to another host.
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Token ${key}` }, signal: controller.signal, redirect: 'manual',
        body: JSON.stringify({ text: body.text }),
      });
      // Provider error bodies can contain sensitive request details. Never forward them.
      if (!response.ok) return providerError(response.status);
      failureCode = 'speech_invalid_content_type';
      if (!/^audio\/(?:mpeg|mp3)(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) throw new Error('Invalid audio type');
      failureCode = 'speech_body_read_failed';
      const mp3 = await readBounded(response, MAX_AUDIO_BYTES, controller.signal);
      failureCode = 'speech_invalid_mp3';
      const hasHeader = mp3.toString('ascii', 0, 3) === 'ID3' || (mp3[0] === 0xff && (mp3[1] & 0xe0) === 0xe0);
      if (mp3.length < 10 || !hasHeader) throw new Error('Invalid MP3');
      return voiceJson({ audio: mp3.toString('base64'), mimeType: 'audio/mpeg' });
    } catch (error) {
      // Only recognize fixed runtime errors; never expose provider or request details.
      if (error instanceof Error && /illegal invocation/i.test(error.message)) failureCode = 'speech_fetch_binding_failed';
      if (error instanceof Error && /redirect/i.test(error.message)) failureCode = 'speech_redirect_failed';
      if (error instanceof Error && /throwIfAborted/i.test(error.message)) failureCode = 'speech_abort_check_failed';
      console.error('Deepgram runtime failure:', error instanceof Error ? error.message.split(key).join('[redacted]').split(body.text).join('[text]').slice(0, 200) : 'Unknown runtime failure');
      return voiceJson({ code: controller.signal.aborted ? 'speech_aborted' : failureCode, error: controller.signal.aborted
        ? 'Speech generation was stopped or timed out. Your reply is available in chat.'
        : 'Deepgram returned no playable speech. Your reply is available in chat.' }, controller.signal.aborted ? 504 : 502);
    } finally { clearTimeout(timeout); request.signal.removeEventListener('abort', abort); active--; }
  };
}
