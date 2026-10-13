export async function playSpeech(chunks: string[], signal: AbortSignal) {
  for (const chunk of chunks) {
    if (signal.aborted) throw new Error('Playback stopped.');
    await new Promise<void>((resolve, reject) => {
      const audio = new Audio(`data:audio/mpeg;base64,${chunk}`);
      const finish = (error?: Error) => {
        clearTimeout(timeout); signal.removeEventListener('abort', abort);
        audio.onended = null; audio.onerror = null; audio.pause(); audio.removeAttribute('src'); audio.load();
        if (error) reject(error); else resolve();
      };
      const abort = () => finish(new Error('Playback stopped.'));
      const timeout = setTimeout(() => finish(new Error('Speech playback timed out.')), 60000);
      signal.addEventListener('abort', abort, { once: true });
      audio.onended = () => finish();
      audio.onerror = () => finish(new Error('Speech audio could not play.'));
      void audio.play().catch(() => finish(new Error('Allow audio playback in your browser, then restart voice.')));
    });
  }
}
