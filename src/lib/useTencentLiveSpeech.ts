import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { createTransport } from './trtcTransport';
import { createTrtcVoiceSession } from './trtcVoiceSession';
import { createSpeechPlayer } from './voicePlayback';
import { apiUrl } from './apiBase';
import { reportUnauthorized, sessionHeaders } from './auth/sessionToken';
import type { VoiceMode, VoiceState } from './trtcTypes';

const initial: VoiceState = { phase: 'idle', mode: null, transcript: '', error: '' };
type Options = {
  onFinalTranscript: (text: string, signal: AbortSignal) => Promise<string | null>;
  onDraftTranscript: (text: string) => void;
};

async function request(path: string, body: object, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, path === '/api/tts' ? 55000 : 25000);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  try {
    const response = await fetch(apiUrl(path), {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...sessionHeaders() }, body: JSON.stringify(body), signal: controller.signal,
    });
    reportUnauthorized(response);
    const data = await response.json();
    if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Voice service is unavailable.');
    return data;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}

export function useTencentLiveSpeech(options: Options) {
  const [state, setState] = useState(initial);
  const callbacks = useRef(options);
  useEffect(() => { callbacks.current = options; }, [options]);
  const session = useRef<ReturnType<typeof createTrtcVoiceSession> | null>(null);
  const mounted = useRef(true);
  const stop = useCallback((saveDraft = false) => { void session.current?.stop(saveDraft); }, []);
  const start = useCallback((mode: VoiceMode = 'conversation') => {
    if (session.current) return;
    const current = createTrtcVoiceSession({
      mode, transport: createTransport(), request, playback: createSpeechPlayer(),
      onTurn: (text, signal) => callbacks.current.onFinalTranscript(text, signal),
      onDraft: text => { if (mounted.current) callbacks.current.onDraftTranscript(text); },
      onState: next => {
        if (next.phase === 'idle' && session.current === current) session.current = null;
        if (mounted.current) setState(next);
      },
    });
    session.current = current;
    void current.start();
  }, []);
  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener('change', status => { if (status === 'background') stop(); });
    const hide = () => { if (document.visibilityState === 'hidden') stop(); };
    const unload = () => stop();
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', hide);
      window.addEventListener('pagehide', unload);
    }
    return () => {
      mounted.current = false; stop(); subscription.remove();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', hide);
        window.removeEventListener('pagehide', unload);
      }
    };
  }, [stop]);
  return { ...state, supported: true, start, stop };
}
