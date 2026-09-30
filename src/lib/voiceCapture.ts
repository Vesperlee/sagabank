export type VoicePhase = 'idle' | 'preparing' | 'recording' | 'transcribing' | 'cancelling';
export type VoiceState = { phase: VoicePhase; seconds: number; error: string };
export const INITIAL_VOICE_STATE: VoiceState = { phase: 'idle', seconds: 0, error: '' };

export class VoiceInputError extends Error {
  constructor(message: string, readonly needsAccessCode = false) { super(message); }
}

type VoiceOptions = {
  active: boolean;
  disabled: boolean;
  accessCode: string;
  onTranscript: (text: string) => void;
  onBusyChange?: (busy: boolean) => void;
  onAccessRequired?: () => void;
};

type VoiceDependencies = {
  requestPermission: () => Promise<boolean>;
  setRecordingMode: (enabled: boolean) => Promise<void>;
  prepare: () => Promise<void>;
  record: () => void;
  stop: () => Promise<void>;
  getUri: () => string | null;
  discard: (uri: string | null) => void;
  transcribe: (uri: string, accessCode: string, signal: AbortSignal) => Promise<string>;
  onState: (state: VoiceState) => void;
  now?: () => number;
  schedule?: (callback: () => void, delay: number) => () => void;
  every?: (callback: () => void, delay: number) => () => void;
};

/** Serializes microphone ownership and ignores all results from cancelled sessions. */
export function createVoiceCapture(dependencies: VoiceDependencies) {
  const now = dependencies.now ?? Date.now;
  const schedule = dependencies.schedule ?? ((callback, delay) => { const timer = setTimeout(callback, delay); return () => clearTimeout(timer); });
  const every = dependencies.every ?? ((callback, delay) => { const timer = setInterval(callback, delay); return () => clearInterval(timer); });
  let options: VoiceOptions = { active: false, disabled: false, accessCode: '', onTranscript: () => {} };
  let state = INITIAL_VOICE_STATE;
  let disposed = false;
  let generation = 0;
  let job: Promise<void> = Promise.resolve();
  let request: AbortController | null = null;
  let stopDeadline: (() => void) | undefined;
  let stopTicker: (() => void) | undefined;

  const publish = (next: VoiceState) => {
    const changedBusy = (state.phase !== 'idle') !== (next.phase !== 'idle');
    state = next;
    if (!disposed) dependencies.onState(next);
    if (changedBusy) options.onBusyChange?.(next.phase !== 'idle');
  };
  const current = (ticket: number) => !disposed && ticket === generation && options.active;
  const clearTimers = () => { stopDeadline?.(); stopTicker?.(); stopDeadline = undefined; stopTicker = undefined; };
  const stopSafely = async () => {
    try { await dependencies.stop(); } catch { /* No recording may exist yet. */ }
    try { await dependencies.setRecordingMode(false); } catch { /* Recorder cleanup still proceeds. */ }
  };
  const finishError = (error: unknown, fallback: string) => {
    if (error instanceof VoiceInputError && error.needsAccessCode) options.onAccessRequired?.();
    publish({ phase: 'idle', seconds: 0, error: error instanceof VoiceInputError ? error.message : fallback });
  };

  const finish = (): Promise<void> => {
    if (state.phase !== 'recording') return job;
    const ticket = generation;
    const accessCode = options.accessCode;
    clearTimers();
    publish({ ...state, phase: 'transcribing', error: '' });
    const controller = new AbortController();
    request = controller;
    const stopTimeout = schedule(() => controller.abort(), 55_000);
    job = (async () => {
      let transcript: string | undefined;
      let failure: unknown;
      try {
        await dependencies.stop();
        await dependencies.setRecordingMode(false);
        if (!current(ticket)) return;
        const uri = dependencies.getUri();
        if (!uri) throw new VoiceInputError('No recording was captured. Please try again.');
        const text = (await dependencies.transcribe(uri, accessCode, controller.signal)).trim();
        if (!current(ticket)) return;
        if (!text) throw new VoiceInputError('No speech was detected. Please try again.');
        if (text.length > 2000) throw new VoiceInputError('That recording is too long for one message. Please record a shorter message.');
        transcript = text;
      } catch (error) {
        failure = error;
      } finally {
        stopTimeout();
        await stopSafely();
        dependencies.discard(dependencies.getUri());
        if (request === controller) request = null;
      }
      if (!current(ticket)) return;
      if (transcript !== undefined) {
        options.onTranscript(transcript);
        publish({ phase: 'idle', seconds: 0, error: '' });
      } else {
        finishError(failure, controller.signal.aborted ? 'Transcription took too long. Please try again.' : 'Could not transcribe this recording. Please try again.');
      }
    })();
    return job;
  };

  const start = (): Promise<void> => {
    if (disposed || !options.active || options.disabled || state.phase !== 'idle') return job;
    const ticket = ++generation;
    publish({ phase: 'preparing', seconds: 0, error: '' });
    job = (async () => {
      try {
        const granted = await dependencies.requestPermission();
        if (!current(ticket)) return;
        if (!granted) throw new VoiceInputError('Microphone access is blocked. Allow it in your browser or device settings, then try again.');
        await dependencies.setRecordingMode(true);
        if (!current(ticket)) return;
        await dependencies.prepare();
        if (!current(ticket)) return;
        dependencies.record();
        const started = now();
        publish({ phase: 'recording', seconds: 0, error: '' });
        stopTicker = every(() => {
          if (current(ticket) && state.phase === 'recording') publish({ ...state, seconds: Math.min(60, Math.floor((now() - started) / 1000)) });
        }, 250);
        stopDeadline = schedule(() => { if (current(ticket)) void finish(); }, 60_000);
      } catch (error) {
        await stopSafely();
        dependencies.discard(dependencies.getUri());
        if (current(ticket)) finishError(error, 'Could not start the microphone. Check your microphone connection and permissions.');
      }
    })();
    return job;
  };

  const cancel = (): Promise<void> => {
    if (state.phase === 'idle') return job;
    if (state.phase === 'cancelling') return job;
    ++generation;
    request?.abort();
    clearTimers();
    publish({ ...state, phase: 'cancelling', error: '' });
    // Permission prompts and recorder preparation cannot be aborted. Wait for
    // them before releasing the microphone, and never record after cancellation.
    job = job.finally(async () => {
      await stopSafely();
      dependencies.discard(dependencies.getUri());
      publish({ phase: 'idle', seconds: 0, error: '' });
    });
    return job;
  };

  return {
    start, finish, cancel,
    configure(next: VoiceOptions) { options = next; if (!next.active) void cancel(); },
    dispose() { disposed = true; void cancel(); },
  };
}
