import { callTencent } from './tencentApi';

type Options = { secretId: string; secretKey: string; region: string; voiceType: string; fetch?: typeof fetch; signal?: AbortSignal };

/** 420 UTF-8 bytes stays below the 500-letter / 150-Chinese-character limit. */
export function speechChunks(text: string): string[] {
  const chunks: string[] = [];
  let chunk = '';
  for (const character of text.replace(/\s+/g, ' ').trim()) {
    if (Buffer.byteLength(chunk + character, 'utf8') > 420) { chunks.push(chunk); chunk = ''; }
    chunk += character;
  }
  if (chunk.trim()) chunks.push(chunk);
  return chunks;
}

export async function synthesizeSpeech(text: string, options: Options) {
  const result = await callTencent<{ Audio?: string; SessionId?: string }>({
    Text: text, SessionId: `digi_${Date.now()}`, ModelType: 1,
    VoiceType: Number(options.voiceType), SampleRate: 16000, Codec: 'mp3', Speed: 0, Volume: 0,
  }, { ...options, service: 'tts', action: 'TextToVoice', version: '2019-08-23' });
  if (!result.Audio) throw new Error('Tencent returned no speech audio.');
  return { audioBase64: result.Audio, sessionId: result.SessionId ?? '' };
}

export async function synthesizeLongSpeech(text: string, options: Options) {
  const chunks: string[] = [];
  for (const chunk of speechChunks(text)) {
    options.signal?.throwIfAborted();
    chunks.push((await synthesizeSpeech(chunk, options)).audioBase64);
  }
  return chunks;
}
