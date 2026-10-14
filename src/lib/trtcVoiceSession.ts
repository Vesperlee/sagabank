import { parseCaption, type VoiceCredentials, type VoiceMode, type VoiceState, type VoiceTransport } from './trtcTypes';
import { speechChunks } from './speechChunks';

export type VoiceSessionOptions = {
  mode: VoiceMode;
  transport: VoiceTransport;
  request: (path: string, body: object, signal?: AbortSignal) => Promise<Record<string, unknown>>;
  playback: { prepare: () => Promise<void>; play: (audio: string, signal: AbortSignal) => Promise<void>; close: () => void };
  onState: (state: VoiceState) => void;
  onTurn: (text: string, signal: AbortSignal) => Promise<string | null>;
  onDraft: (text: string) => void;
  drainMs?: number;
  maxDurationMs?: number;
};

/** Own every resource for one voice session; late results cannot revive a cancelled session. */
export function createTrtcVoiceSession(options: VoiceSessionOptions) {
  const { transport, mode } = options;
  const controller = new AbortController();
  let state: VoiceState = { phase: 'connecting', mode, transcript: '', error: '' };
  let credentials: VoiceCredentials | null = null;
  let taskToken = '';
  let stopped = false;
  let saveRequested = false;
  let opening = Promise.resolve();
  let closing: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let interim = '';
  const sentences: string[] = [];
  const seen = new Set<string>();
  const emit = (patch: Partial<VoiceState>) => { state = { ...state, ...patch }; options.onState(state); };

  const stop = (saveDraft = false, error = ''): Promise<void> => {
    if (closing) {
      if (!saveDraft) saveRequested = false;
      return closing;
    }
    saveRequested = saveDraft;
    stopped = true;
    controller.abort();
    options.playback.close();
    if (timer) clearTimeout(timer);
    emit({ phase: 'stopping', error });
    closing = (async () => {
      await opening.catch(() => {});
      // Mute first, then allow the provider's last caption to arrive for an editable draft.
      await transport.mute(true).catch(() => {});
      if (saveDraft && mode === 'dictation') {
        await new Promise(resolve => setTimeout(resolve, options.drainMs ?? 1500));
        const draft = [...sentences, interim].join(' ').trim();
        if (saveRequested && draft) options.onDraft(draft);
        else if (saveRequested && !error) error = 'No speech was recognized. Please try again.';
      }
      // Leaving the room also triggers Tencent's idle cleanup if the stop request cannot reach it.
      await transport.close().catch(() => {});
      if (taskToken) {
        try { await options.request('/api/trtc-session', { action: 'stop', token: taskToken }); }
        catch { if (!error) error = 'Voice stopped locally. The remote session will close after its idle timeout.'; }
      }
      emit({ phase: 'idle', mode: null, transcript: '', error });
    })();
    return closing;
  };

  const fail = (message: string) => { if (!stopped) void stop(false, message); };
  const turn = async (text: string) => {
    emit({ phase: 'thinking', transcript: text });
    try {
      await transport.mute(true);
      if (stopped) return;
      const reply = await options.onTurn(text, controller.signal);
      if (stopped) return;
      if (!reply) { await stop(); return; }
      for (const chunk of speechChunks(reply)) {
        const audio = await options.request('/api/tts', { text: chunk }, controller.signal);
        if (stopped) return;
        if (audio.mimeType !== 'audio/mpeg' || typeof audio.audio !== 'string' || !audio.audio || audio.audio.length > 12 * 1024 * 1024) {
          throw new Error('No playable speech was returned. Your reply is available in chat.');
        }
        emit({ phase: 'speaking', transcript: '' });
        await options.playback.play(audio.audio, controller.signal);
        if (stopped) return;
      }
      await transport.mute(false);
      if (!stopped) emit({ phase: 'listening', transcript: '' });
    } catch (error) { fail(error instanceof Error ? error.message : 'Voice conversation failed. Please try again.'); }
  };

  const caption = (raw: string) => {
    if (!credentials) return;
    const result = parseCaption(raw, credentials.userId);
    if (!result || seen.has(result.id)) return;
    if (result.final) seen.add(result.id);
    if (mode === 'conversation') {
      if (stopped || state.phase !== 'listening') return;
      if (result.text.length > 2000) { fail('Please use a shorter voice message (up to 2,000 characters).'); return; }
      emit({ transcript: result.text });
      if (result.final) void turn(result.text);
    } else if (state.phase === 'listening' || state.phase === 'stopping') {
      if (result.final) { sentences.push(result.text); interim = ''; }
      else interim = result.text;
      if (!stopped) emit({ transcript: [...sentences, interim].join(' ').trim() });
    }
  };

  return {
    async start() {
      emit({ phase: 'connecting' });
      opening = (async () => {
        // Runs immediately within the Start gesture so browsers allow later playback.
        if (mode === 'conversation') await options.playback.prepare();
        if (stopped) return;
        credentials = await options.request('/api/trtc-session', { action: 'credentials' }) as VoiceCredentials;
        if (stopped) return;
        if (!credentials.token || !credentials.userSig || !credentials.roomId) throw new Error('Invalid voice session response.');
        await transport.open(credentials, caption, fail);
        if (stopped) return;
        // Always receive the start result so a cancellation can still stop the created task.
        const result = await options.request('/api/trtc-session', { action: 'start', token: credentials.token });
        if (typeof result.token !== 'string') throw new Error('Invalid transcription response.');
        taskToken = result.token;
        if (stopped) return;
        await transport.mute(false);
        if (stopped) return;
        emit({ phase: 'listening' });
        timer = setTimeout(() => { void stop(mode === 'dictation'); }, options.maxDurationMs ?? (mode === 'dictation' ? 60000 : 10 * 60000));
      })();
      try { await opening; }
      catch (error) { fail(error instanceof Error ? error.message : 'Voice could not start.'); }
    },
    stop,
  };
}
