/// <reference types="node" />
import { getTencentConfig } from './tencentSig';
import { transcribeAudio } from './tencentAsr';
import { authenticateRequest, type Authenticated } from './auth/http';

type TranscribeFn = typeof transcribeAudio;

type HandlerOptions = {
  /** Tencent config provider (override for tests). */
  config?: () => ReturnType<typeof getTencentConfig>;
  /** Override the transcribe function (for testing). */
  transcribe?: TranscribeFn;
  appOrigin?: () => string | undefined;
  /** Resolves the signed-in user; defaults to the X-Session-Token check. */
  authenticate?: (request: Request) => Promise<Authenticated | null>;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
};

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_BODY_BYTES = MAX_FILE_BYTES + 16 * 1024;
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
  const now = options.now ?? Date.now;
  const getConfig = options.config ?? getTencentConfig;
  const transcribe = options.transcribe ?? transcribeAudio;
  const appOrigin = options.appOrigin ?? (() => process.env.APP_ORIGIN);
  const authenticate = options.authenticate ?? authenticateRequest;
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
    // Paid provider calls are for signed-in users only.
    let auth: Authenticated | null;
    try {
      auth = await authenticate(request);
    } catch {
      return json({ error: 'Your sign-in could not be checked. Please try again shortly.' }, 503);
    }
    if (!auth) return json({ error: 'Please log in again.' }, 401);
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

    // Read Tencent credentials — need secretId + cloudSecretKey for RTASR
    const config = getConfig();
    if (!config || !config.secretId || !config.cloudSecretKey || !config.sdkAppId) {
      return json({ error: 'Tencent ASR is not configured. Set TENCENT_SECRET_ID and TENCENT_CLOUD_SECRET_KEY in .env.local' }, 503);
    }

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
      // Read file bytes for Tencent WebSocket ASR
      const fileBlob = file as Blob;
      const arrayBuffer = await fileBlob.arrayBuffer();
      const audioBuffer = Buffer.from(arrayBuffer);

      const result = await transcribe(audioBuffer, mime, {
        secretId: config.secretId,
        cloudSecretKey: config.cloudSecretKey,
        sdkAppId: config.sdkAppId,
        signal: controller.signal,
      });

      const text = result.text.trim();
      if (!text) {
        return json({ error: 'No speech was recognized. Please record again or type your message.' }, 502);
      }
      if (text.length > 2000) return json({ error: 'The transcript is too long. Please record a shorter message.' }, 422);
      // A transcript is a draft, never a chat submission or an approval.
      return json({ text });
    } catch (error) {
      if (controller.signal.aborted) {
        return json({ error: 'Transcription took too long. Please try again.' }, 504);
      }
      // Never leak Tencent credentials or internal error details
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('not configured')) {
        return json({ error: 'Tencent ASR is not configured. Set TENCENT_SECRET_ID and TENCENT_CLOUD_SECRET_KEY in .env.local' }, 503);
      }
      return json({ error: 'Unable to reach the speech service. Check the connection and try again.' }, 502);
    } finally {
      clearTimeout(timeout);
      request.signal.removeEventListener('abort', abort);
      active -= 1;
    }
  };
}
