import { useCallback, useEffect, useRef, useState } from 'react';

export type LiveSpeechState = 'idle' | 'listening' | 'processing';

export type LiveSpeechHook = {
  supported: boolean;
  state: LiveSpeechState;
  interimTranscript: string;
  error: string;
  start: () => void;
  stop: () => void;
  /** Speak text aloud using speechSynthesis. Resolves when done. */
  speak: (text: string) => Promise<void>;
  /** Stop any ongoing TTS. */
  stopSpeaking: () => void;
};

type Options = {
  /** Called with the final recognised transcript when the user pauses. */
  onFinalTranscript: (text: string) => void;
  /** Called when the live session is told to pause (e.g. while TTS speaks). */
  lang?: string;
};

/**
 * Wraps the browser SpeechRecognition API for continuous live transcription
 * and speechSynthesis for text-to-speech — no API keys, fully client-side.
 *
 * On the user's side: continuous recognition runs, interim results are surfaced,
 * and when a final result arrives `onFinalTranscript` fires.
 * On the agent's side: call `speak(text)` to read the reply aloud. Recognition
 * is automatically paused during playback and resumed afterwards.
 */
export function useLiveSpeech({ onFinalTranscript, lang = 'en-US' }: Options): LiveSpeechHook {
  const [supported] = useState(() => {
    if (typeof window === 'undefined') return false;
    return 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window;
  });
  const [state, setState] = useState<LiveSpeechState>('idle');
  const [interimTranscript, setInterim] = useState('');
  const [error, setError] = useState('');

  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const onFinalRef = useRef(onFinalTranscript);
  const wantListeningRef = useRef(false);
  const speakingRef = useRef(false);

  useEffect(() => { onFinalRef.current = onFinalTranscript; }, [onFinalTranscript]);

  /** Pause recognition so TTS audio isn't captured as input. */
  const pauseRecognition = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      try { rec.stop(); } catch { /* not started */ }
    }
  }, []);

  /** Resume recognition after TTS finishes, if the user still wants to listen. */
  const resumeRecognition = useCallback(() => {
    if (!wantListeningRef.current) return;
    const rec = recognitionRef.current;
    if (!rec) return;
    try { rec.start(); } catch { /* already started */ }
  }, []);

  const createRecognition = useCallback((): SpeechRecognition | null => {
    if (typeof window === 'undefined') return null;
    const Ctor = ('SpeechRecognition' in window ? SpeechRecognition : undefined)
      ?? ('webkitSpeechRecognition' in window ? webkitSpeechRecognition : undefined);
    if (!Ctor) return null;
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
        setError('Microphone access is blocked. Allow it in your browser settings, then try again.');
        wantListeningRef.current = false;
        setState('idle');
      } else {
        setError(`Voice recognition error: ${event.error}`);
      }
    };

    rec.onend = () => {
      // If TTS is speaking, don't restart yet — we'll resume after it finishes.
      if (speakingRef.current) return;
      // Auto-restart for continuous listening (browser stops on silence).
      if (wantListeningRef.current) {
        try { rec.start(); } catch { /* already running */ }
      } else {
        setState('idle');
        setInterim('');
      }
    };

    return rec;
  }, [lang]);

  const start = useCallback(() => {
    if (!supported) {
      setError('Live voice is not supported in this browser. Try Chrome, Edge, or Safari.');
      return;
    }
    setError('');
    setInterim('');
    wantListeningRef.current = true;

    if (!recognitionRef.current) {
      recognitionRef.current = createRecognition();
    }
    const rec = recognitionRef.current;
    if (!rec) return;
    try { rec.start(); } catch { /* already started */ }
    setState('listening');
  }, [supported, createRecognition]);

  const stop = useCallback(() => {
    wantListeningRef.current = false;
    const rec = recognitionRef.current;
    if (rec) {
      try { rec.stop(); } catch { /* not started */ }
    }
    // Cancel any ongoing TTS.
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    speakingRef.current = false;
    setState('idle');
    setInterim('');
  }, []);

  const speak = useCallback(async (text: string) => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return;
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;

    // Pause mic while speaking so the TTS audio doesn't loop back.
    speakingRef.current = true;
    pauseRecognition();
    setState('processing');

    return new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.lang = lang;
      utterance.rate = 1.05;

      utterance.onend = () => {
        speakingRef.current = false;
        if (wantListeningRef.current) {
          resumeRecognition();
          setState('listening');
        } else {
          setState('idle');
        }
        resolve();
      };
      utterance.onerror = () => {
        speakingRef.current = false;
        if (wantListeningRef.current) {
          resumeRecognition();
          setState('listening');
        } else {
          setState('idle');
        }
        resolve();
      };

      window.speechSynthesis.cancel(); // clear queued utterances
      window.speechSynthesis.speak(utterance);
    });
  }, [lang, pauseRecognition, resumeRecognition]);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    speakingRef.current = false;
  }, []);

  useEffect(() => {
    return () => {
      wantListeningRef.current = false;
      const rec = recognitionRef.current;
      if (rec) {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        try { rec.abort(); } catch { /* noop */ }
        recognitionRef.current = null;
      }
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  return { supported, state, interimTranscript, error, start, stop, speak, stopSpeaking };
}
