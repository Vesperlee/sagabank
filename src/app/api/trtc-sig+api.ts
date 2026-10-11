import { getTencentConfig, genUserSig } from '../../server/tencentSig';

/**
 * Returns a Tencent TRTC UserSig for the current session.
 *
 * The client calls this before entering a TRTC room. The SDKAppID,
 * userId, and userSig are then passed to the TRTC client SDK to
 * establish a connection.
 *
 * The SecretKey never leaves the server.
 */
export const POST = async function POST(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Use POST.' }, { status: 405, headers: { Allow: 'POST' } });
  }

  const config = getTencentConfig();
  if (!config) {
    return Response.json(
      { error: 'Tencent TRTC is not configured. Set TENCENT_SDK_APP_ID and TENCENT_SECRET_KEY in .env.local' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  // Use a random-ish user ID per session (no PII)
  const userId = `u_${Math.random().toString(36).slice(2, 10)}`;

  try {
    const { sdkAppId, userSig, expire } = genUserSig(
      config.sdkAppId,
      config.secretKey,
      userId,
    );
    return Response.json(
      { sdkAppId, userId, userSig, expire },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return Response.json(
      { error: 'Failed to generate TRTC credentials.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
};
