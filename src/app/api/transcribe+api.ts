// Recordings now stream through TRTC on every platform. Old clients must update.
export const POST = () => Response.json(
  { error: 'Please reload or update the app to use live Tencent transcription.' },
  { status: 410, headers: { 'Cache-Control': 'no-store' } },
);
