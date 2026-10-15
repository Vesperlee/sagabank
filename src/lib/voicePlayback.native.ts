import { createAudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';

export function createSpeechPlayer() {
  let closed = false;
  let current: ReturnType<typeof createAudioPlayer> | null = null;
  return {
    async prepare() { /* TRTC owns the native audio session and microphone routing. */ },
    async play(base64: string, signal: AbortSignal) {
      signal.throwIfAborted();
      if (closed) throw new Error('Speech playback stopped.');
      const file = new File(Paths.cache, `saga-speech-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`);
      let player: ReturnType<typeof createAudioPlayer> | null = null;
      try {
        file.write(base64, { encoding: 'base64' });
        player = createAudioPlayer(file.uri, { updateInterval: 100 });
        current = player;
        await new Promise<void>((resolve, reject) => {
          const finish = (error?: Error) => {
            clearTimeout(timer); signal.removeEventListener('abort', abort); subscription.remove();
            if (error) reject(error); else resolve();
          };
          const abort = () => { player?.pause(); finish(new Error('Speech playback stopped.')); };
          const timer = setTimeout(() => finish(new Error('Speech playback timed out.')), 180000);
          const subscription = player!.addListener('playbackStatusUpdate', status => {
            if (status.error) finish(new Error('Could not play the spoken reply.'));
            else if (status.didJustFinish) finish();
          });
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) { abort(); return; }
          try { player!.play(); } catch { finish(new Error('Could not play the spoken reply.')); }
        });
      } finally { player?.remove(); current = null; if (file.exists) file.delete(); }
    },
    close() { closed = true; current?.pause(); },
  };
}
