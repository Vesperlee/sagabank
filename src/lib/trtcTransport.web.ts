import type { VoiceTransport } from './trtcTypes';

export function createTransport(): VoiceTransport {
  let client: import('trtc-sdk-v5').default | null = null;
  let closed = false;
  return {
    async open(credentials, onMessage, onError) {
      if (!globalThis.isSecureContext) throw new Error('Voice needs HTTPS or localhost.');
      const { default: TRTC } = await import('trtc-sdk-v5');
      if (closed) return;
      client = TRTC.create();
      client.on(TRTC.EVENT.CUSTOM_MESSAGE, event => {
        if (!closed && event.cmdId === 1 && event.userId === credentials.botId) onMessage(new TextDecoder().decode(event.data));
      });
      client.on(TRTC.EVENT.ERROR, () => { if (!closed) onError('Tencent voice disconnected. Please start again.'); });
      await client.enterRoom({ sdkAppId: credentials.sdkAppId, userId: credentials.userId, userSig: credentials.userSig, strRoomId: credentials.roomId });
      if (closed) return;
      await client.startLocalAudio();
      await client.updateLocalAudio({ mute: true });
    },
    async mute(mute) { if (client && !closed) await client.updateLocalAudio({ mute }); },
    async close() {
      closed = true;
      if (!client) return;
      try { await client.stopLocalAudio(); } catch { /* Already stopped. */ }
      try { await client.exitRoom(); } finally { client.destroy(); client = null; }
    },
  };
}
