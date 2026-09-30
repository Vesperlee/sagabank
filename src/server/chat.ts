/// <reference types="node" />
import { createHash, timingSafeEqual } from 'node:crypto';

type ChatMessage = { role: 'user' | 'assistant'; content: string };
type ChatInput = { messages: ChatMessage[]; balanceCents: number };
type HandlerOptions = {
  apiKey?: () => string | undefined;
  accessCode?: () => string | undefined;
  appOrigin?: () => string | undefined;
  allowLocalWithoutAccessCode?: boolean;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
};

const MAX_BODY_BYTES = 105_000;
const MODEL = 'gpt-6-luna';

function json(body: { reply: string } | { error: string }, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}

function isChatInput(value: unknown): value is ChatInput {
  if (!value || typeof value !== 'object') return false;
  const input = value as Partial<ChatInput>;
  if (!Number.isSafeInteger(input.balanceCents) || input.balanceCents! < 0) return false;
  if (!Array.isArray(input.messages) || !input.messages.length || input.messages.length > 19) return false;
  let total = 0;
  for (const [index, message] of input.messages.entries()) {
    if (!message || typeof message !== 'object' ||
      message.role !== (index % 2 === 0 ? 'user' : 'assistant') ||
      typeof message.content !== 'string' || !message.content.trim() || message.content.length > 8000 ||
      (message.role === 'user' && message.content.length > 2000)) return false;
    total += message.content.length;
  }
  return total <= 24_000 && input.messages.at(-1)?.role === 'user';
}

async function readInput(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) throw new RangeError();
  const reader = request.body?.getReader();
  if (!reader) return null;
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
  return JSON.parse(new TextDecoder().decode(bytes));
}

function getReply(response: unknown): string {
  if (!response || typeof response !== 'object') return '';
  const data = response as { status?: string; output?: { type?: string; content?: { type?: string; text?: string; refusal?: string }[] }[] };
  if (data.status !== 'completed' || !Array.isArray(data.output)) return '';
  return data.output
    .filter((item) => item.type === 'message' && Array.isArray(item.content))
    .flatMap((item) => item.content!)
    .map((part) => part.type === 'output_text' ? part.text : part.type === 'refusal' ? part.refusal : '')
    .filter((text): text is string => typeof text === 'string')
    .join('\n').trim();
}

export function createChatHandler(options: HandlerOptions = {}) {
  const fetchOpenAI = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const apiKey = options.apiKey ?? (() => process.env.OPENAI_API_KEY);
  const accessCode = options.accessCode ?? (() => process.env.DEMO_ACCESS_CODE);
  const appOrigin = options.appOrigin ?? (() => process.env.APP_ORIGIN);
  const allowLocalWithoutAccessCode = options.allowLocalWithoutAccessCode ?? process.env.NODE_ENV !== 'production';
  let windowStart = now();
  let requests = 0;
  let active = 0;

  return async function POST(request: Request): Promise<Response> {
    if (request.method !== 'POST') return json({ error: 'Use POST to send a chat message.' }, 405, { Allow: 'POST' });
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    // Hosted requests may use an internal proxy URL; accept only our configured public origin.
    if (origin && origin !== (appOrigin()?.trim() || url.origin)) return json({ error: 'Please use chat from the banking app.' }, 403);
    const expectedCode = accessCode()?.trim();
    const localDevelopment = allowLocalWithoutAccessCode && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (!expectedCode && !localDevelopment) {
      return json({ error: 'AI chat is awaiting its demo access configuration.' }, 503);
    }
    if (expectedCode) {
      if (expectedCode.length < 16) return json({ error: 'AI chat is awaiting its demo access configuration.' }, 503);
      const suppliedCode = request.headers.get('X-Digi-Access-Code')?.trim() ?? '';
      const hash = (value: string) => createHash('sha256').update(value).digest();
      if (suppliedCode.length > 128 || !timingSafeEqual(hash(suppliedCode), hash(expectedCode))) {
        return json({ error: 'Enter the demo access code to use AI chat.' }, 401);
      }
    }
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      return json({ error: 'Send a JSON chat request.' }, 415);
    }

    let input: unknown;
    try {
      input = await readInput(request);
    } catch (error) {
      return error instanceof RangeError
        ? json({ error: 'This conversation is too long. Please start a new chat.' }, 413)
        : json({ error: 'The chat request could not be read. Please try again.' }, 400);
    }
    if (!isChatInput(input)) return json({ error: 'Please send a valid message and demo balance.' }, 400);
    const key = apiKey()?.trim();
    if (!key) return json({ error: 'AI chat needs an OpenAI API key in the server configuration.' }, 503);

    if (now() - windowStart >= 60_000) { requests = 0; windowStart = now(); }
    // A small per-process budget for the local demo; public hosting also needs authentication.
    if (requests >= 30 || active >= 3) {
      return json({ error: 'Chat is busy. Please wait a minute and try again.' }, 429, { 'Retry-After': '60' });
    }
    requests += 1;
    active += 1;
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.signal.addEventListener('abort', abort, { once: true });
    if (request.signal.aborted) controller.abort();
    const timeout = setTimeout(abort, options.timeoutMs ?? 45_000);

    try {
      const result = await fetchOpenAI('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: MODEL,
          store: false,
          reasoning: { effort: 'none' },
          max_output_tokens: 1000,
          instructions: [
            'You are digi, a friendly, concise banking assistant in an independent hackathon demo, not an official DBS service.',
            'Answer the user and use the conversation for follow-up questions. Prefer short paragraphs and plain text.',
            'All banking data is fictional. You cannot access real accounts, execute transfers, freeze cards, or take any action.',
            'Never claim to have completed an action. Direct transfers to the app Send money form where the user reviews and confirms.',
            'Never request passwords, PINs, OTPs, full card numbers, or credentials. Do not invent account facts, interest rates, or bank policies.',
            'For personalized investment, legal, or tax decisions, explain your limitations and suggest an appropriate qualified professional.',
            `The current user-supplied fictional demo balance is SGD ${(input.balanceCents / 100).toFixed(2)}. It is illustrative, not a verified bank balance.`,
          ].join('\n'),
          input: input.messages.map(({ role, content }) => ({ role, content })),
        }),
      });
      if (!result.ok) {
        // Never return provider error bodies, which can include credential fragments.
        if (result.status === 401) return json({ error: 'OpenAI rejected the API key. Update the server key and try again.' }, 503);
        if (result.status === 403 || result.status === 404) return json({ error: 'This API project does not have access to GPT-6 Luna. Check model access in OpenAI.' }, 503);
        if (result.status === 429) return json({ error: 'OpenAI usage or rate limit reached. Check API billing and quota, or try again shortly.' }, 429);
        return json({ error: 'The AI service could not respond. Please try again shortly.' }, 502);
      }
      const reply = getReply(await result.json());
      if (!reply || reply.length > 8000) return json({ error: 'The AI service did not finish a reply. Please try again.' }, 502);
      return json({ reply });
    } catch {
      return controller.signal.aborted
        ? json({ error: 'The reply took too long. Please try again.' }, 504)
        : json({ error: 'Unable to reach the AI service. Check the connection and try again.' }, 502);
    } finally {
      clearTimeout(timeout);
      request.signal.removeEventListener('abort', abort);
      active -= 1;
    }
  };
}
