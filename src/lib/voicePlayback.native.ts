import { createAudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';

export async function playSpeech(chunks: string[], signal: AbortSignal) {
  for (const chunk of chunks) {
    if (signal.aborted) throw new Error('Playback stopped.');
    const file = new File(Paths.cache, `digi-speech-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`);
    file.write(chunk, { encoding: 'base64' });
    const player = createAudioPlayer(file.uri, { updateInterval: 100 });
    try {
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timeout); signal.removeEventListener('abort', abort); subscription.remove();
          if (error) reject(error); else resolve();
        };
        const abort = () => finish(new Error('Playback stopped.'));
        const timeout = setTimeout(() => finish(new Error('Speech playback timed out.')), 60000);
        const subscription = player.addListener('playbackStatusUpdate', status => { if (status.didJustFinish) finish(); });
        signal.addEventListener('abort', abort, { once: true });
        player.play();
      });
    } finally { player.remove(); if (file.exists) file.delete(); }
  }
}
