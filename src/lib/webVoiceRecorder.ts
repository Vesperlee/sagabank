import { VoiceInputError } from './voiceCapture';

/** Own the browser stream so cancelling during permission/preparation releases every track. */
export function createWebVoiceRecorder() {
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let uri: string | null = null;
  let chunks: Blob[] = [];
  let recordingError = false;

  const releaseTracks = () => { stream?.getTracks().forEach(track => track.stop()); stream = null; };
  const discard = () => { if (uri) URL.revokeObjectURL(uri); uri = null; chunks = []; };

  return {
    async requestPermission() {
      if (globalThis.isSecureContext === false) throw new VoiceInputError('Microphone recording needs HTTPS or localhost. Open the secure version of this app.');
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new VoiceInputError('This browser does not support microphone recording. Try a recent Chrome, Edge, or Safari browser.');
      }
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); return true; }
      catch (error) {
        if (error instanceof Error && ['NotAllowedError', 'PermissionDeniedError'].includes(error.name)) return false;
        throw new VoiceInputError('The microphone is unavailable. Check that it is connected and not in use by another app.');
      }
    },
    async prepare() {
      if (!stream) throw new VoiceInputError('The microphone is unavailable. Please try again.');
      discard();
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new VoiceInputError('This browser cannot record a supported audio format. Please try another browser.');
      recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 128000 });
      recordingError = false;
      recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
      recorder.addEventListener('error', () => { recordingError = true; releaseTracks(); });
    },
    record() { if (!recorder) throw new Error('Recorder is unavailable'); recorder.start(); },
    async stop() {
      const recording = recorder;
      recorder = null;
      if (!recording || recording.state === 'inactive') { releaseTracks(); return; }
      try {
        const stopped = new Promise<void>((resolve, reject) => {
          recording.addEventListener('stop', () => {
            if (recordingError) { reject(new VoiceInputError('Recording was interrupted. Please try again.')); return; }
            uri = URL.createObjectURL(new Blob(chunks, { type: recording.mimeType }));
            resolve();
          }, { once: true });
        });
        recording.stop();
        releaseTracks();
        await stopped;
      } finally { releaseTracks(); }
    },
    getUri: () => uri,
    discard,
  };
}
