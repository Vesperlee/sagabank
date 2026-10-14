export type VoiceCredentials = {
  sdkAppId: number; roomId: string; userId: string; userSig: string; botId: string; token: string;
};
export type VoiceTransport = {
  open: (credentials: VoiceCredentials, onMessage: (text: string) => void, onError: (message: string) => void) => Promise<void>;
  mute: (muted: boolean) => Promise<void>;
  close: () => Promise<void>;
};
export type VoicePhase = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'stopping';
export type VoiceMode = 'dictation' | 'conversation';
export type VoiceState = { phase: VoicePhase; mode: VoiceMode | null; transcript: string; error: string };

/** Only accept captions for this speaker, with a stable identity to discard duplicate finals. */
export function parseCaption(raw: string, userId: string) {
  if (raw.length > 40000) return null;
  try {
    const message = JSON.parse(raw);
    const p = message?.payload;
    if (message?.type !== 10000 || message.sender !== userId || !p || typeof p.text !== 'string' || typeof p.end !== 'boolean') return null;
    const text = p.text.trim();
    if (!text) return null;
    const id = p.roundid ?? p.start_time ?? p.start_time_ms;
    if (typeof id !== 'string' && typeof id !== 'number') return null;
    return { text, final: p.end, id: String(id) };
  } catch { return null; }
}
