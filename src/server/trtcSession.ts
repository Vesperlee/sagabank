import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { genUserSig, getTencentConfig } from './tencentSig';
import { allowedVoiceOrigin, callTencent, TencentApiError, voiceBody, voiceJson } from './tencentApi';
import { authenticateRequest, sessionCheckUnavailable, unauthenticated, type Authenticated } from './auth/http';

type Session = { roomId: string; userId: string; botId: string; expires: number; taskId?: string };
function sign(session: Session, key: string) {
  const body = Buffer.from(JSON.stringify(session)).toString('base64url');
  return `${body}.${createHmac('sha256', key).update(`voice:${body}`).digest('base64url')}`;
}
function verify(token: unknown, key: string): Session | null {
  if (typeof token !== 'string' || token.length > 6000) return null;
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra) return null;
  const expected = createHmac('sha256', key).update(`voice:${body}`).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(body, 'base64url').toString()) as Session;
    return session.expires > Date.now() ? session : null;
  } catch { return null; }
}

export function createTrtcSessionHandler(options: {
  config?: typeof getTencentConfig; fetch?: typeof fetch;
  /** Resolves the signed-in user; defaults to the X-Session-Token check. */
  authenticate?: (request: Request) => Promise<Authenticated | null>;
} = {}) {
  let windowStart = Date.now();
  let count = 0;
  let active = 0;
  return async (request: Request) => {
    if (request.method !== 'POST') return voiceJson({ error: 'Use POST.' }, 405);
    if (!allowedVoiceOrigin(request)) return voiceJson({ error: 'Open voice from the banking app.' }, 403);
    // Paid Tencent usage is for signed-in users only.
    try {
      if (!(await (options.authenticate ?? authenticateRequest)(request))) return unauthenticated();
    } catch {
      return sessionCheckUnavailable();
    }
    let body: Record<string, unknown>;
    try { body = await voiceBody(request); } catch { return voiceJson({ error: 'Invalid voice request.' }, 400); }
    if (!['credentials', 'start', 'stop'].includes(String(body.action))) return voiceJson({ error: 'Invalid voice action.' }, 400);
    const config = (options.config ?? getTencentConfig)();
    if (!config?.secretId || !config.cloudSecretKey) return voiceJson({ error: 'Tencent voice is not configured on the server.' }, 503);
    if (Date.now() - windowStart >= 60000) { windowStart = Date.now(); count = 0; }
    if (body.action !== 'stop' && (count >= 30 || active >= 3)) return voiceJson({ error: 'Voice is busy. Please try again in a minute.' }, 429);
    const api = { service: 'trtc' as const, version: '2019-07-22', secretId: config.secretId, secretKey: config.cloudSecretKey, region: config.region, fetch: options.fetch };
    if (body.action === 'credentials') {
      count++;
      const id = randomBytes(12).toString('hex');
      const session: Session = { roomId: `voice_${id}`, userId: `u_${id}`, botId: `b_${id}`, expires: Date.now() + 15 * 60000 };
      return voiceJson({ ...genUserSig(config.sdkAppId, config.secretKey, session.userId), sdkAppId: Number(config.sdkAppId), roomId: session.roomId, botId: session.botId, token: sign(session, config.cloudSecretKey) });
    }
    const session = verify(body.token, config.cloudSecretKey);
    if (!session) return voiceJson({ error: 'Voice session expired. Start again.' }, 401);
    active++;
    try {
      if (body.action === 'stop') {
        if (!session.taskId) return voiceJson({ error: 'Invalid voice session.' }, 400);
        await callTencent({ TaskId: session.taskId }, { ...api, action: 'StopAITranscription' });
        return voiceJson({ stopped: true });
      }
      if (session.taskId) return voiceJson({ error: 'Voice session already started.' }, 400);
      count++;
      const result = await callTencent<{ TaskId: string }>({
        SdkAppId: Number(config.sdkAppId), RoomId: session.roomId, RoomIdType: 1, SessionId: session.roomId,
        TranscriptionParams: {
          UserId: session.botId, UserSig: genUserSig(config.sdkAppId, config.secretKey, session.botId).userSig,
          MaxIdleTime: 60, TranscriptionMode: 1, TargetUserId: session.userId,
        },
        RecognizeConfig: { Language: process.env.TENCENT_STT_LANGUAGE?.trim() || 'en', VadSilenceTime: 1000 },
      }, { ...api, action: 'StartAITranscription' });
      if (!result.TaskId) throw new TencentApiError('MissingTaskId');
      if (request.signal.aborted) {
        await callTencent({ TaskId: result.TaskId }, { ...api, action: 'StopAITranscription' });
        return voiceJson({ error: 'Voice session cancelled.' }, 409);
      }
      return voiceJson({ token: sign({ ...session, taskId: result.TaskId }, config.cloudSecretKey) });
    } catch (error) {
      const code = error instanceof TencentApiError ? error.code : '';
      if (body.action === 'stop' && /TaskNotExist|TaskNotFound/.test(code)) return voiceJson({ stopped: true });
      const message = /NotAbility|NotAllowed|RequestRejection/.test(code)
        ? 'Enable TRTC speech-to-text and check the Tencent account quota.'
        : /AuthFailure|UserSig|SdkAppId/.test(code)
          ? 'Tencent authentication failed. Check the TRTC app key and Cloud API key pair on the server.'
          : 'Tencent voice could not connect. Please try again.';
      return voiceJson({ error: message }, 502);
    } finally { active--; }
  };
}
