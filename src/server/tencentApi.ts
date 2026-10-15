import { createHash, createHmac } from 'node:crypto';

type ApiOptions = {
  service: 'trtc'; action: string; version: string;
  secretId: string; secretKey: string; region: string;
  fetch?: typeof fetch; signal?: AbortSignal;
};

export class TencentApiError extends Error {
  constructor(public code: string) { super(`Tencent service error (${code})`); }
}

export function signedHeaders(payload: string, options: ApiOptions, timestamp: number) {
  const { service, action, secretId, secretKey, region, version } = options;
  const host = `${service}.intl.tencentcloudapi.com`;
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const scope = `${date}/${service}/tc3_request`;
  // Match Tencent's official Node SDK canonical headers exactly.
  const signed = 'content-type;host';
  const canonical = `POST\n/\n\ncontent-type:application/json; charset=utf-8\nhost:${host}\n\n${signed}\n${hash(payload)}`;
  const dayKey = createHmac('sha256', `TC3${secretKey}`).update(date).digest();
  const serviceKey = createHmac('sha256', dayKey).update(service).digest();
  const signingKey = createHmac('sha256', serviceKey).update('tc3_request').digest();
  const signature = createHmac('sha256', signingKey).update(`TC3-HMAC-SHA256\n${timestamp}\n${scope}\n${hash(canonical)}`).digest('hex');
  return {
    'Content-Type': 'application/json; charset=utf-8', Host: host,
    'X-TC-Action': action, 'X-TC-Version': version, 'X-TC-Region': region,
    'X-TC-Timestamp': String(timestamp),
    Authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
  };
}

export async function callTencent<T>(payload: object, options: ApiOptions): Promise<T> {
  const body = JSON.stringify(payload);
  const headers = signedHeaders(body, options, Math.floor(Date.now() / 1000));
  const response = await (options.fetch ?? fetch)(`https://${headers.Host}`, {
    method: 'POST', headers, body,
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new TencentApiError(`HTTP${response.status}`);
  const data = await response.json() as { Response?: T & { Error?: { Code?: string } } };
  if (data.Response?.Error) throw new TencentApiError(data.Response.Error.Code ?? 'Unknown');
  if (!data.Response) throw new TencentApiError('InvalidResponse');
  return data.Response;
}

export function voiceJson(body: object, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

/** "saga-bank" for saga-bank.expo.app and its deployment URLs (saga-bank--abc123.expo.app). */
function easProject(hostname: string | null | undefined) {
  return /^([a-z0-9-]+?)(?:--[a-z0-9-]+)?\.expo\.app$/.exec(hostname ?? '')?.[1];
}

function hostnameOf(value: string | null | undefined) {
  try { return value ? new URL(value.includes('://') ? value : `https://${value}`).hostname : undefined; } catch { return undefined; }
}

/**
 * Voice is allowed from the address the page was opened on, from APP_ORIGIN,
 * and from any address of the same EAS Hosting project (the production alias
 * saga-bank.expo.app and deployment URLs saga-bank--abc123.expo.app).  EAS
 * Hosting routes the alias to a deployment, so Origin, Host and request.url
 * can name different addresses of that one project.  Other sites, including
 * other *.expo.app projects, are refused.  Requests without an Origin header
 * (the native app) are allowed; every voice route also requires a signed-in session.
 */
export function allowedVoiceOrigin(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const url = new URL(request.url);
  const host = request.headers.get('host');
  const isLocalDevelopment = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const appOrigin = process.env.APP_ORIGIN?.trim() || '';
  const allowed = [appOrigin, url.origin, host ? `${isLocalDevelopment ? url.protocol : 'https:'}//${host}` : ''];
  if (allowed.includes(origin)) return true;
  if (!origin.startsWith('https://')) return false;
  const originProject = easProject(hostnameOf(origin));
  if (!originProject) return false;
  return [appOrigin, url.hostname, host].some(address => easProject(hostnameOf(address)) === originProject);
}

export async function voiceBody(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Error('Invalid content type');
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Missing body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 40000) { await reader.cancel(); throw new Error('Body too large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid body');
  return data as Record<string, unknown>;
}
