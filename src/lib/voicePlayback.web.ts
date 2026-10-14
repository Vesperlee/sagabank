/** Prepare synchronously from the user's Start tap to unlock browser audio. */
export function createSpeechPlayer() {
  let context: AudioContext | null = null;
  let source: AudioBufferSourceNode | null = null;
  let closed = false;
  return {
    async prepare() {
      context = new AudioContext();
      await context.resume();
    },
    async play(base64: string, signal: AbortSignal) {
      signal.throwIfAborted();
      if (!context || closed) throw new Error('Speech playback stopped.');
      if (context.state !== 'running') throw new Error('Audio is paused by your browser. Stop and start live conversation to enable sound.');
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const buffer = await context.decodeAudioData(bytes.buffer);
      signal.throwIfAborted();
      if (closed) throw new Error('Speech playback stopped.');
      const current = context.createBufferSource();
      source = current;
      current.buffer = buffer;
      current.connect(context.destination);
      try {
        await new Promise<void>((resolve, reject) => {
          const finish = (error?: Error) => {
            clearTimeout(timer); signal.removeEventListener('abort', abort); current.onended = null;
            if (error) reject(error); else resolve();
          };
          const abort = () => { try { current.stop(); } catch { /* Not started. */ } finish(new Error('Speech playback stopped.')); };
          const timer = setTimeout(() => { try { current.stop(); } catch { /* Ended. */ } finish(new Error('Speech playback timed out.')); }, 180000);
          current.onended = () => finish();
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) { abort(); return; }
          try { current.start(); } catch { finish(new Error('Could not play the spoken reply.')); }
        });
      } finally { current.disconnect(); if (source === current) source = null; }
    },
    close() {
      closed = true;
      try { source?.stop(); } catch { /* Already stopped. */ }
      if (context && context.state !== 'closed') void context.close().catch(() => {});
    },
  };
}
