import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl } from './apiBase';
import { reportUnauthorized, sessionHeaders } from './auth/sessionToken';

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
/* Tencent WebSocket ASR client                                       */
/* ------------------------------------------------------------------ */

/**
 * Direct WebSocket client for Tencent Cloud ASR (speech recognition).
 *
 * This connects to Tencent's real-time ASR WebSocket endpoint, streams
 * raw PCM audio from the microphone, and receives streaming transcription
 * results. No TRTC SDK or server-side relay is needed.
 *
 * @see https://cloud.tencent.com/document/product/1093/48982
 */

const ASR_WS_URL = 'wss://asr.cloud.tencent.com/asr/v2';

interface AsrConfig {
  sdkAppId: string;
  secretId: string;
  timestamp: number;
  expired: number;
  signature: string;
  voiceId: string;
  engineModelType: string;
  voiceFormat: string;
  sampleRate: number;
  needVad: number;
}

class TencentAsrClient {
  private ws: WebSocket | null = null;
  private audioContext: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private onResult: (text: string, isFinal: boolean) => void;
  private onError: (msg: string) => void;
  private onClose: () => void;
  private stopped = false;

  constructor(
    config: AsrConfig,
    callbacks: {
      onResult: (text: string, isFinal: boolean) => void;
      onError: (msg: string) => void;
      onClose: () => void;
    },
  ) {
    this.onResult = callbacks.onResult;
    this.onError = callbacks.onError;
    this.onClose = callbacks.onClose;
    this.ws = this.createWs(config);
  }

  private createWs(config: AsrConfig): WebSocket {
    const params = new URLSearchParams({
      secretid: config.secretId,
      timestamp: String(config.timestamp),
      expired: String(config.expired),
      voice_id: config.voiceId,
      engine_model_type: config.engineModelType,
      voice_format: config.voiceFormat,
      needvad: String(config.needVad),
      filter_dirty: '0',
      filter_pinyin: '0',
      convert_num_mode: '1',
    });
    // signature must be appended after URLSearchParams (which would encode it)
    const url = `${ASR_WS_URL}/${config.sdkAppId}?${params.toString()}&signature=${encodeURIComponent(config.signature)}`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      // Start capturing and streaming audio once the WebSocket is open
      void this.startAudio();
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(typeof event.data === 'string' ? event.data : '{}') as {
          result?: string;
          final?: number;
          code?: number;
          message?: string;
          type?: string;
        };
        if (data.code !== undefined && data.code !== 0) {
          this.onError(`ASR error ${data.code}: ${data.message ?? ''}`);
          return;
        }
        const text = data.result ?? '';
        const isFinal = data.final === 1;
        if (text) this.onResult(text, isFinal);
      } catch {
        // not JSON, ignore
      }
    };

    ws.onerror = () => {
      if (!this.stopped) this.onError('ASR WebSocket connection failed. Check network and Tencent credentials.');
    };

    ws.onclose = () => {
      if (!this.stopped) this.onClose();
    };

    return ws;
  }

  private async startAudio(): Promise<void> {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });

      this.audioContext = new AudioContext({ sampleRate: 16000 });
      const source = this.audioContext.createMediaStreamSource(this.stream);

      // ScriptProcessorNode to capture raw PCM
      // 4096 buffer = 4096 samples * 2 bytes (16-bit) = 8192 bytes per chunk
      const processor = this.audioContext.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (e) => {
        if (this.stopped || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        const input = e.inputBuffer.getChannelData(0);
        // Convert Float32 (-1.0 to 1.0) to Int16 PCM
        const pcm = new Int16Array(input.length);
        for (let i = 0; i < input.length; i++) {
          const s = Math.max(-1, Math.min(1, input[i]));
          pcm[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }
        // Send the raw PCM buffer to the ASR WebSocket
        this.ws.send(pcm.buffer);
      };
      source.connect(processor);
      processor.connect(this.audioContext.destination);
      this.processor = processor;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.onError(`Microphone access failed: ${msg}`);
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.processor) {
      this.processor.disconnect();
      this.processor = null;
    }
    if (this.audioContext) {
      try { void this.audioContext.close(); } catch { /* noop */ }
      this.audioContext = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) this.ws.close();
      } catch { /* noop */ }
      this.ws = null;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Hook                                                                */
/* ------------------------------------------------------------------ */

/**
 * Live voice conversation hook using Tencent Cloud ASR for
 * speech-to-text and Tencent Cloud TTS for text-to-speech.
 *
 * ASR connects directly to Tencent's WebSocket ASR endpoint — no
 * TRTC SDK or server-side relay needed.  The mic audio is streamed
 * as raw 16 kHz PCM, and streaming transcription results arrive
 * via the same WebSocket.
 *
 * TTS calls our /api/tts server route which proxies to Tencent's
 * TextToVoice API.
 *
 * Falls back to browser SpeechRecognition / speechSynthesis when
 * Tencent credentials are not configured.
 */
export function useTencentLiveSpeech({ onFinalTranscript, lang = 'en-US' }: Options): LiveSpeechHook {
  const [state, setState] = useState<LiveSpeechState>('idle');
  const [interimTranscript, setInterim] = useState('');
  const [error, setError] = useState('');

  const asrRef = useRef<TencentAsrClient | null>(null);
  const ttsPlayerRef = useRef<TtsPlayer | null>(null);
  const onFinalRef = useRef(onFinalTranscript);
  const wantListeningRef = useRef(false);
  const speakingRef = useRef(false);
  type TencentCreds = {
    sdkAppId: string;
    secretId: string;
    timestamp: number;
    expired: number;
    signature: string;
    voiceId: string;
  };

  // Fallback: browser SpeechRecognition (used when Tencent isn't configured)
  const recognitionRef = useRef<unknown>(null);

  // Ref to startAsr so the onClose callback can restart without circular dep
  const startAsrRef = useRef<() => Promise<boolean>>(async () => false);

  useEffect(() => { onFinalRef.current = onFinalTranscript; }, [onFinalTranscript]);

  /** Fetch RTASR credentials (Cloud API signature) from the server. */
  const fetchCreds = useCallback(async (): Promise<TencentCreds | null> => {
    // Always fetch fresh — the signature has a 1-minute expiry
    try {
      const res = await fetch(apiUrl('/api/trtc-sig'), { method: 'POST', headers: sessionHeaders() });
      reportUnauthorized(res.status);
      if (!res.ok) return null;
      const body = await res.json() as TencentCreds;
      if (!body?.sdkAppId || !body?.signature) return null;
      return body;
    } catch {
      return null;
    }
  }, []);

  /** Start mic recognition via Tencent WebSocket ASR. */
  const startAsr = useCallback(async (): Promise<boolean> => {
    setError('');
    setInterim('');
    wantListeningRef.current = true;

    const creds = await fetchCreds();
    if (!creds) {
      // No Tencent credentials — use browser fallback
      return false;
    }

    try {
      const asr = new TencentAsrClient(
        {
          sdkAppId: creds.sdkAppId,
          secretId: creds.secretId,
          timestamp: creds.timestamp,
          expired: creds.expired,
          signature: creds.signature,
          voiceId: creds.voiceId,
          // 16k_en = English model; use 16k_zh for Chinese
          engineModelType: lang.startsWith('zh') ? '16k_zh' : '16k_en',
          voiceFormat: '1', // raw PCM
          sampleRate: 16000,
          needVad: 1, // enable voice activity detection
        },
        {
          onResult: (text, isFinal) => {
            if (speakingRef.current || !wantListeningRef.current) return;
            if (isFinal) {
              const trimmed = text.trim();
              if (trimmed) {
                setInterim('');
                onFinalRef.current(trimmed);
              }
            } else {
              setInterim(text);
            }
          },
          onError: (msg) => {
            setError(msg);
            wantListeningRef.current = false;
            setState('idle');
          },
          onClose: () => {
            if (wantListeningRef.current && !speakingRef.current) {
              // WebSocket closed unexpectedly — try to restart
              // (browser may have temporarily lost connection)
              setTimeout(() => {
                if (wantListeningRef.current && !speakingRef.current) {
                  void startAsrRef.current();
                }
              }, 1000);
            }
          },
        },
      );
      asrRef.current = asr;
      setState('listening');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`ASR connection failed: ${msg}`);
      wantListeningRef.current = false;
      setState('idle');
      return false;
    }
  }, [fetchCreds, lang]);

  // Keep the ref updated so onClose can restart without circular deps
  useEffect(() => { startAsrRef.current = startAsr; }, [startAsr]);

  /** Stop ASR. */
  const stopAsr = useCallback(() => {
    wantListeningRef.current = false;
    if (asrRef.current) {
      asrRef.current.stop();
      asrRef.current = null;
    }
    setState('idle');
    setInterim('');
  }, []);

  /** TTS via Tencent Cloud — calls our /api/tts endpoint. */
  const speak = useCallback(async (text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;

    speakingRef.current = true;
    stopAsr();
    setState('processing');

    try {
      const res = await fetch(apiUrl('/api/tts'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...sessionHeaders() },
        body: JSON.stringify({ text: clean }),
      });
      reportUnauthorized(res.status);

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ error: 'TTS failed' }));
        throw new Error(errBody.error ?? `TTS HTTP ${res.status}`);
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
            void startAsr();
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
        void startAsr();
      } else {
        setState('idle');
      }
    }
  }, [startAsr, stopAsr]);

  const stopSpeaking = useCallback(() => {
    if (ttsPlayerRef.current) {
      ttsPlayerRef.current.stop();
      ttsPlayerRef.current = null;
    }
    speakingRef.current = false;
  }, []);

  const start = useCallback(() => {
    void (async () => {
      const ok = await startAsr();
      if (ok) return;
      // ── Fallback: browser SpeechRecognition ──
      if (typeof window === 'undefined') return;
      const Ctor = ('SpeechRecognition' in window ? SpeechRecognition : undefined)
        ?? ('webkitSpeechRecognition' in window ? webkitSpeechRecognition : undefined);
      if (!Ctor) {
        setError('Live voice is not supported in this browser. Configure Tencent ASR or try Chrome.');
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
  }, [startAsr, lang]);

  const stop = useCallback(() => {
    wantListeningRef.current = false;
    // Stop Tencent ASR
    if (asrRef.current) {
      stopAsr();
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
  }, [stopAsr, stopSpeaking]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      wantListeningRef.current = false;
      if (asrRef.current) {
        asrRef.current.stop();
        asrRef.current = null;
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

  return { supported: true, state, interimTranscript, error, start, stop, speak, stopSpeaking };
}
