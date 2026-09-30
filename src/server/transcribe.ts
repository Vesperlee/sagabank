/// <reference types="node" />
import { createHash, timingSafeEqual } from 'node:crypto';

type HandlerOptions = {
  apiKey?: () => string | undefined;
  accessCode?: () => string | undefined;
  appOrigin?: () => string | undefined;
  allowLocalWithoutAccessCode?: boolean;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
};

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_BODY_BYTES = MAX_FILE_BYTES + 16 * 1024;
const MODEL = 'whisper-1';
const AUDIO_TYPES: Record<string, readonly string[]> = {
  mp3: ['audio/mpeg', 'audio/mp3'],
  mp4: ['audio/mp4', 'video/mp4'],
  mpeg: ['audio/mpeg', 'video/mpeg'],
  mpga: ['audio/mpeg'],
  m4a: ['audio/mp4', 'audio/m4a', 'audio/x-m4a'],
  wav: ['audio/wav', 'audio/wave', 'audio/x-wav'],
  webm: ['audio/webm', 'video/webm'],
};

function json(body: { text: string } | { error: string }, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}

/** Cap the raw multipart stream before asking the runtime to allocate and parse its fields. */
async function readAudioForm(request: Request, contentType: string): Promise<FormData> {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) throw new RangeError();
  const reader = request.body?.getReader();
  if (!reader) throw new TypeError();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new RangeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  // This file runs only on the server; Expo's ambient Response also includes React Native's narrower FormData type.
  const form = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData();
  return form as unknown as FormData;
}

export function createTranscriptionHandler(options: HandlerOptions = {}) {
  const fetchProvider = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const apiKey = options.apiKey ?? (() => process.env.NANOGPT_API_KEY);
  const accessCode = options.accessCode ?? (() => process.env.DEMO_ACCESS_CODE);
  const appOrigin = options.appOrigin ?? (() => process.env.APP_ORIGIN);
  const allowLocalWithoutAccessCode = options.allowLocalWithoutAccessCode ?? process.env.NODE_ENV !== 'production';
  let windowStart = now();
  let requests = 0;
  let active = 0;

  return async function POST(request: Request): Promise<Response> {
    if (request.method !== 'POST') return json({ error: 'Use POST to transcribe a recording.' }, 405, { Allow: 'POST' });
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    const host = request.headers.get('host');
    const allowedOrigin = appOrigin()?.trim() || (host ? `https://${host}` : url.origin);
    const isExpoApp = origin ? /https:\/\/[a-z0-9-]+\.expo\.app$/.test(origin) : false;
    if (origin && origin !== allowedOrigin && !isExpoApp) return json({ error: 'Please record from the banking app.' }, 403);
    const expectedCode = accessCode()?.trim();
    const localDevelopment = allowLocalWithoutAccessCode && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (!expectedCode && !localDevelopment) return json({ error: 'Voice input is awaiting its demo access configuration.' }, 503);
    if (expectedCode) {
      if (expectedCode.length < 16) return json({ error: 'Voice input is awaiting its demo access configuration.' }, 503);
      const suppliedCode = request.headers.get('X-Digi-Access-Code')?.trim() ?? '';
      const hash = (value: string) => createHash('sha256').update(value).digest();
      if (suppliedCode.length > 128 || !timingSafeEqual(hash(suppliedCode), hash(expectedCode))) {
        return json({ error: 'Enter the demo access code to use voice input.' }, 401);
      }
    }
    const contentType = request.headers.get('content-type') ?? '';
    if (contentType.split(';')[0].trim().toLowerCase() !== 'multipart/form-data') {
      return json({ error: 'Send the recording as a multipart audio file.' }, 415);
    }
    let form: FormData;
    try {
      form = await readAudioForm(request, contentType);
    } catch (error) {
      return error instanceof RangeError
        ? json({ error: 'This recording is too large. Record a shorter message under 5 MB.' }, 413)
        : json({ error: 'The recording could not be read. Please record again.' }, 400);
    }
    const entries = [...form.entries()];
    const file = form.get('file');
    if (entries.length !== 1 || entries[0][0] !== 'file' || !file || typeof file === 'string' || file.size === 0) {
      return json({ error: 'Send one non-empty audio recording.' }, 400);
    }
    if (file.size > MAX_FILE_BYTES) return json({ error: 'This recording is too large. Record a shorter message under 5 MB.' }, 413);
    const extension = file.name.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? '';
    const mime = file.type.split(';')[0].trim().toLowerCase();
    if (!Object.hasOwn(AUDIO_TYPES, extension) || !AUDIO_TYPES[extension].includes(mime)) {
      return json({ error: 'Use an MP3, MP4, MPEG, MPGA, M4A, WAV or WebM audio recording.' }, 415);
    }
    const key = apiKey()?.trim();
    if (!key) return json({ error: 'Voice input needs a NanoGPT API key in the server configuration.' }, 503);
    if (now() - windowStart >= 60_000) { requests = 0; windowStart = now(); }
    if (requests >= 10 || active >= 2) {
      return json({ error: 'Voice input is busy. Please wait a minute and try again.' }, 429, { 'Retry-After': '60' });
    }
    requests += 1;
    active += 1;
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.signal.addEventListener('abort', abort, { once: true });
    if (request.signal.aborted) controller.abort();
    const timeout = setTimeout(abort, options.timeoutMs ?? 45_000);
    try {
      const upload = new FormData();
      upload.set('file', file, `recording.${extension}`);
      upload.set('model', MODEL);
      const result = await fetchProvider('https://api.nanogpt.com/v1/audio/transcriptions', {
        method: 'POST',
        // The runtime supplies the multipart boundary. Neither the key nor demo access code enters the body.
        headers: { Authorization: `Bearer ${key}` },
        body: upload,
        signal: controller.signal,
      });
      if (!result.ok) {
        // Provider diagnostics can contain credentials or internal details. Never forward their bodies.
        if (result.status === 401) return json({ error: 'NanoGPT rejected the API key. Update the server key and try again.' }, 503);
        if (result.status === 403 || result.status === 404) return json({ error: 'This API project does not have access to transcription. Check model access with your provider.' }, 503);
        if (result.status === 429) return json({ error: 'NanoGPT usage or rate limit reached. Check API billing and quota, or try again shortly.' }, 429);
        if (result.status === 400 || result.status === 415) return json({ error: 'The speech service could not read this audio. Please record again.' }, 422);
        return json({ error: 'The speech service could not respond. Please try again shortly.' }, 502);
      }
      const data: unknown = await result.json();
      if (!data || typeof data !== 'object' || !('text' in data) || typeof data.text !== 'string' || !data.text.trim()) {
        return json({ error: 'No speech was recognized. Please record again or type your message.' }, 502);
      }
      const text = data.text.trim();
      if (text.length > 2000) return json({ error: 'The transcript is too long. Please record a shorter message.' }, 422);
      // A transcript is a draft, never a chat submission or an approval.
      return json({ text });
    } catch {
      return controller.signal.aborted
        ? json({ error: 'Transcription took too long. Please try again.' }, 504)
        : json({ error: 'Unable to reach the speech service. Check the connection and try again.' }, 502);
    } finally {
      clearTimeout(timeout);
      request.signal.removeEventListener('abort', abort);
      active -= 1;
    }
  };
}
