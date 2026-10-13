// Old clients must upgrade; never issue the former invalid ASR signatures.
export const POST = () => Response.json({ error: 'Please reload or update the app to use Tencent TRTC voice.' }, { status: 410 });
