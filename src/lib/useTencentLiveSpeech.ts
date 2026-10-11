import { useCallback, useEffect, useRef, useState } from 'react';

export type LiveSpeechState = 'idle' | 'listening' | 'processing';

export type LiveSpeechHook = {
  supported: boolean;
  state: LiveSpeechState;
  interimTranscript: string;
  error: string;
  start: () => void;
  stop: () => void;
  /** Speak text aloud via Tencent TTS. Resolves when done. */
  speak: (text: string) => Promise<void>;
  /** Stop any ongoing TTS. */
  stopSpeaking: () => void;
};

type Options = {
  /** Called with the final recognised transcript when the user pauses. */
  onFinalTranscript: (text: string) => void;
  /** Language code (default: en-US). */
  lang?: string;
};

/* ------------------------------------------------------------------ */
/* TRTC Web SDK types (loaded dynamically — not bundled)              */
/* ------------------------------------------------------------------ */

interface TRTCInstance {
  enterRoom: (params: {
    sdkAppId: number;
    userId: string;
    userSig: string;
    roomId: number;
    autoReceiveAudio: boolean;
    enableAutoAudioMixing?: boolean;
  }) => Promise<void>;
  exitRoom: () => void;
  startLocalAudio: (quality: string) => Promise<void>;
  stopLocalAudio: () => void;
  on: (event: string, handler: (...args: unknown[]) => void) => void;
  off: (event: string, handler: (...args: unknown[]) => void) => void;
  destroy: () => void;
}

interface TRTCCallbackMessage {
  cmd?: string;
  data?: string;
  userId?: string;
}

/* ------------------------------------------------------------------ */
/* Tencent TTS audio player                                           */
/* ------------------------------------------------------------------ */

class TtsPlayer {
  private audio: HTMLAudioElement | null = null;
  private chunks: string[] = [];
  private index = 0;
  private onDone: (() => void) | null = null;
  private stopped = false;

  async play(base64Chunks: string[], done: () => void): Promise<void> {
    this.chunks = base64Chunks;
    this.index = 0;
    this.onDone = done;
    this.stopped = false;
    await this.playNext();
  }

  private async playNext(): Promise<void> {
    if (this.stopped || this.index >= this.chunks.length) {
      this.cleanup();
      this.onDone?.();
      return;
    }
    const b64 = this.chunks[this.index];
    this.index++;
    this.audio = new Audio(`data:audio/mp3;base64,${b64}`);
    this.audio.onended = () => { void this.playNext(); };
    this.audio.onerror = () => { void this.playNext(); };
    try {
      await this.audio.play();
    } catch {
      void this.playNext();
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.audio) {
      this.audio.pause();
      this.audio = null;
    }
    this.cleanup();
  }

  private cleanup(): void {
    this.chunks = [];
    this.audio = null;
  }
}

/* ------------------------------------------------------------------ */
/* Hook                                                                */
/* ------------------------------------------------------------------ */

/**
 * Live voice conversation hook using Tencent Cloud TRTC for ASR
 * (streaming speech-to-text) and Tencent Cloud TTS for text-to-speech.
 *
 * Requires the following environment variables on the server:
 *   - TENCENT_SDK_APP_ID
 *   - TENCENT_SECRET_KEY
 *   - TENCENT_SECRET_ID
 *   - TENCENT_REGION
 *
 * Falls back to browser SpeechRecognition / speechSynthesis when
 * Tencent credentials are not configured.
 */
export function useTencentLiveSpeech({ onFinalTranscript, lang = 'en-US' }: Options): LiveSpeechHook {
  const [state, setState] = useState<LiveSpeechState>('idle');
  const [interimTranscript, setInterim] = useState('');
  const [error, setError] = useState('');

  const trtcRef = useRef<TRTCInstance | null>(null);
  const ttsPlayerRef = useRef<TtsPlayer | null>(null);
  const onFinalRef = useRef(onFinalTranscript);
  const wantListeningRef = useRef(false);
  const speakingRef = useRef(false);
  const credRef = useRef<{ sdkAppId: string; userId: string; userSig: string } | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);

  // Fallback: browser SpeechRecognition (used when TRTC isn't configured)
  const recognitionRef = useRef<unknown>(null);

  useEffect(() => { onFinalRef.current = onFinalTranscript; }, [onFinalTranscript]);

  /** Fetch TRTC credentials (UserSig) from the server. */
  const fetchCreds = useCallback(async (): Promise<typeof credRef.current> => {
    if (credRef.current) return credRef.current;
    const res = await fetch('/api/trtc-sig', { method: 'POST' });
    if (!res.ok) return null;
    const body = await res.json() as { sdkAppId: string; userId: string; userSig: string };
    if (!body.sdkAppId || !body.userSig) return null;
    credRef.current = body;
    return body;
  }, []);

  /** Start mic recognition via TRTC SDK. */
  const startTrtc = useCallback(async () => {
    setError('');
    setInterim('');
    wantListeningRef.current = true;

    const creds = await fetchCreds();
    if (!creds) {
      setError('Tencent TRTC is not configured. Using browser voice instead.');
      return false; // signal fallback
    }

    try {
      // Dynamically import the TRTC SDK (loaded only when needed)
      const TRTCModule = await import('trtc-sdk-v5');
      const TRTC = (TRTCModule as unknown as {
        default?: { new(): TRTCInstance } | (() => TRTCInstance);
        create?: () => TRTCInstance;
        createClient?: () => TRTCInstance;
      });
      const Ctor = TRTC.default ?? TRTC;
      const trtc: TRTCInstance | null = typeof Ctor === 'function'
        ? 'prototype' in Ctor
          ? new (Ctor as { new(): TRTCInstance })()
          : (Ctor as () => TRTCInstance)()
        : Ctor.create?.() ?? Ctor.createClient?.() ?? null;

      if (!trtc) throw new Error('Failed to create TRTC instance');

      trtcRef.current = trtc;

      // Listen for ASR results (the TRTC recording bot sends custom messages)
      const onMessage = (event: unknown) => {
        if (speakingRef.current || !wantListeningRef.current) return;
        // The ASR bot sends results via custom message or callback
        // Format: { cmd: 'asr_result', data: '{"text":"...","isFinal":true}' }
        const msg = (event as { data?: TRTCCallbackMessage })?.data as TRTCCallbackMessage | undefined;
        if (!msg?.data) return;

        try {
          const asrData = JSON.parse(msg.data) as { text?: string; isFinal?: boolean };
          if (asrData.isFinal) {
            const text = asrData.text?.trim();
            if (text) {
              setInterim('');
              onFinalRef.current(text);
            }
          } else if (asrData.text) {
            setInterim(asrData.text);
          }
        } catch {
          // not JSON, ignore
        }
      };

      trtc.on('onReceiveCustomMessage', onMessage);

      // Enter room — use a random room ID
      const roomId = Math.floor(Math.random() * 100000) + 1000;
      await trtc.enterRoom({
        sdkAppId: parseInt(creds.sdkAppId, 10),
        userId: creds.userId,
        userSig: creds.userSig,
        roomId,
        autoReceiveAudio: true,
      });

      // Start local microphone
      await trtc.startLocalAudio('standard');

      setState('listening');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`TRTC connection failed: ${msg}`);
      wantListeningRef.current = false;
      setState('idle');
      return false;
    }
  }, [fetchCreds]);

  /** Stop TRTC. */
  const stopTrtc = useCallback(() => {
    wantListeningRef.current = false;
    const trtc = trtcRef.current;
    if (trtc) {
      try {
        trtc.off('onReceiveCustomMessage', () => {});
        trtc.stopLocalAudio();
        trtc.exitRoom();
        trtc.destroy();
      } catch { /* noop */ }
      trtcRef.current = null;
    }
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach(t => t.stop());
      audioStreamRef.current = null;
    }
    setState('idle');
    setInterim('');
  }, []);

  /** TTS via Tencent Cloud — calls our /api/tts endpoint. */
  const speak = useCallback(async (text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;

    speakingRef.current = true;
    stopTrtc();
    setState('processing');

    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: clean }),
      });

      if (!res.ok) {
        throw new Error(`TTS failed: ${res.status}`);
      }

      const body = await res.json() as { audio: string[] };
      if (!body.audio || body.audio.length === 0) {
        throw new Error('TTS returned no audio');
      }

      await new Promise<void>((resolve) => {
        const player = new TtsPlayer();
        ttsPlayerRef.current = player;
        player.play(body.audio, () => {
          speakingRef.current = false;
          ttsPlayerRef.current = null;
          if (wantListeningRef.current) {
            void startTrtc();
          } else {
            setState('idle');
          }
          resolve();
        });
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`TTS error: ${msg}`);
      speakingRef.current = false;
      if (wantListeningRef.current) {
        void startTrtc();
      } else {
        setState('idle');
      }
    }
  }, [startTrtc, stopTrtc]);

  const stopSpeaking = useCallback(() => {
    if (ttsPlayerRef.current) {
      ttsPlayerRef.current.stop();
      ttsPlayerRef.current = null;
    }
    speakingRef.current = false;
  }, []);

  const start = useCallback(() => {
    void (async () => {
      const ok = await startTrtc();
      if (ok) return;
      // ── Fallback: browser SpeechRecognition ──
      if (typeof window === 'undefined') return;
      const Ctor = ('SpeechRecognition' in window ? SpeechRecognition : undefined)
        ?? ('webkitSpeechRecognition' in window ? webkitSpeechRecognition : undefined);
      if (!Ctor) {
        setError('Live voice is not supported in this browser. Configure Tencent TRTC or try Chrome.');
        return;
      }
      const rec = new Ctor();
      rec.lang = lang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      rec.onresult = (event: SpeechRecognitionEvent) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const transcript = result[0]?.transcript ?? '';
          if (result.isFinal) {
            const text = transcript.trim();
            if (text) {
              setInterim('');
              onFinalRef.current(text);
            }
          } else {
            interim += transcript;
          }
        }
        if (interim) setInterim(interim);
      };

      rec.onerror = (event: SpeechRecognitionErrorEvent) => {
        if (event.error === 'no-speech' || event.error === 'aborted') return;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setError('Microphone access is blocked. Allow it in your browser settings.');
          wantListeningRef.current = false;
          setState('idle');
        } else {
          setError(`Voice recognition error: ${event.error}`);
        }
      };

      rec.onend = () => {
        if (speakingRef.current) return;
        if (wantListeningRef.current) {
          try { rec.start(); } catch { /* already running */ }
        } else {
          setState('idle');
          setInterim('');
        }
      };

      recognitionRef.current = rec;
      wantListeningRef.current = true;
      setError('');
      setInterim('');
      try { rec.start(); } catch { /* already started */ }
      setState('listening');
    })();
  }, [startTrtc, lang]);

  const stop = useCallback(() => {
    wantListeningRef.current = false;
    // Stop TRTC
    if (trtcRef.current) {
      stopTrtc();
    }
    // Stop fallback SpeechRecognition
    const rec = recognitionRef.current as SpeechRecognition | null;
    if (rec) {
      try { rec.stop(); } catch { /* noop */ }
      recognitionRef.current = null;
    }
    // Stop TTS
    stopSpeaking();
    setState('idle');
    setInterim('');
  }, [stopTrtc, stopSpeaking]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      wantListeningRef.current = false;
      if (trtcRef.current) {
        try { trtcRef.current.destroy(); } catch { /* noop */ }
        trtcRef.current = null;
      }
      const rec = recognitionRef.current as SpeechRecognition | null;
      if (rec) {
        try { rec.abort(); } catch { /* noop */ }
        recognitionRef.current = null;
      }
      if (ttsPlayerRef.current) {
        ttsPlayerRef.current.stop();
        ttsPlayerRef.current = null;
      }
    };
  }, []);

  // We can't know if TRTC is configured until we fetch credentials,
  // so we report supported = true (fallback covers unsupported cases).
  return { supported: true, state, interimTranscript: interimTranscript, error, start, stop, speak, stopSpeaking };
}
