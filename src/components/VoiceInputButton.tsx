import { Ionicons } from '@expo/vector-icons';
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { createVoiceCapture, INITIAL_VOICE_STATE, VoiceInputError } from '../lib/voiceCapture';
import { createWebVoiceRecorder } from '../lib/webVoiceRecorder';

export type VoiceInputButtonProps = {
  active: boolean;
  disabled: boolean;
  accessCode: string;
  onTranscript: (text: string) => void;
  onBusyChange?: (busy: boolean) => void;
  onAccessRequired?: () => void;
};

async function transcribe(uri: string, accessCode: string, signal: AbortSignal): Promise<string> {
  const body = new FormData();
  if (Platform.OS === 'web') {
    const audio = await (await fetch(uri, { signal })).blob();
    if (!audio.size) throw new VoiceInputError('The recording is empty. Please try again.');
    if (audio.size > 5 * 1024 * 1024) throw new VoiceInputError('This recording is too large. Please record a shorter message.');
    const type = audio.type.split(';')[0].toLowerCase();
    const extension = type.includes('mp4') ? 'mp4' : type.includes('wav') ? 'wav' : 'webm';
    body.append('file', audio, `voice.${extension}`);
  } else {
    // React Native's FormData accepts a local file descriptor; DOM's type only lists Blob.
    body.append('file', { uri, name: 'voice.m4a', type: 'audio/mp4' } as unknown as Blob);
  }
  const response = await fetch('/api/transcribe', {
    method: 'POST', body, signal,
    headers: accessCode.trim() ? { 'X-Digi-Access-Code': accessCode.trim() } : {},
  });
  const data: unknown = await response.json();
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
      ? data.error.slice(0, 500) : 'Voice transcription is unavailable. Please try again.';
    throw new VoiceInputError(message, response.status === 401);
  }
  if (!data || typeof data !== 'object' || !('text' in data) || typeof data.text !== 'string') {
    throw new VoiceInputError('No transcript was returned. Please try again.');
  }
  return data.text;
}

export default function VoiceInputButton(props: VoiceInputButtonProps) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const capture = useRef<ReturnType<typeof createVoiceCapture> | null>(null);
  const [state, setState] = useState(INITIAL_VOICE_STATE);

  useEffect(() => {
    const web = Platform.OS === 'web' ? createWebVoiceRecorder() : null;
    const session = createVoiceCapture({
      requestPermission: web?.requestPermission ?? (async () => (await AudioModule.requestRecordingPermissionsAsync()).granted),
      setRecordingMode: enabled => Platform.OS === 'web' ? Promise.resolve() : setAudioModeAsync({ allowsRecording: enabled, playsInSilentMode: true, allowsBackgroundRecording: false, shouldPlayInBackground: false }),
      prepare: web?.prepare ?? (() => recorder.prepareToRecordAsync()),
      record: web?.record ?? (() => recorder.record()),
      stop: web?.stop ?? (() => recorder.stop()),
      getUri: web?.getUri ?? (() => { try { return recorder.uri; } catch { return null; } }),
      discard: web?.discard ?? (() => {}),
      transcribe,
      onState: setState,
    });
    capture.current = session;
    const listener = AppState.addEventListener('change', status => { if (status === 'background') void session.cancel(); });
    return () => {
      capture.current = null;
      listener.remove();
      session.dispose();
    };
  }, [recorder]);

  const { active, disabled, accessCode, onTranscript, onBusyChange, onAccessRequired } = props;
  useEffect(() => { capture.current?.configure({ active, disabled, accessCode, onTranscript, onBusyChange, onAccessRequired }); }, [active, disabled, accessCode, onTranscript, onBusyChange, onAccessRequired]);

  const busy = state.phase !== 'idle';
  const recording = state.phase === 'recording';
  const waiting = busy && !recording;
  const unavailable = !active || (!busy && disabled) || waiting;
  const label = recording ? 'Stop recording and transcribe' : 'Record a voice message';
  const status = recording ? `Recording ${state.seconds}s / 60s. Tap stop to transcribe.`
    : state.phase === 'preparing' ? 'Opening microphone…'
      : state.phase === 'transcribing' ? 'Transcribing your voice…'
        : state.phase === 'cancelling' ? 'Cancelling recording…' : 'Voice to text · review before sending';

  return <View style={styles.container}>
    <View style={styles.controls}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: unavailable }} disabled={unavailable}
        onPress={() => { if (recording) void capture.current?.finish(); else void capture.current?.start(); }}
        style={({ pressed }) => [styles.microphone, recording && styles.recording, unavailable && styles.disabled, pressed && styles.pressed]}>
        {waiting ? <ActivityIndicator size="small" color="#e52032" /> : <Ionicons name={recording ? 'stop' : 'mic-outline'} size={19} color={recording ? '#ffffff' : '#e52032'} />}
      </Pressable>
      <Text accessibilityLiveRegion="polite" style={styles.status}>{status}</Text>
      {busy && <Pressable accessibilityRole="button" accessibilityLabel="Cancel voice input" disabled={state.phase === 'cancelling'} onPress={() => { void capture.current?.cancel(); }} style={styles.cancel}><Text style={styles.cancelText}>Cancel</Text></Pressable>}
    </View>
    {!!state.error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>{state.error}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  container: { gap: 5, marginTop: 9 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  microphone: { width: 37, height: 37, borderRadius: 12, backgroundColor: '#fff0f1', alignItems: 'center', justifyContent: 'center' },
  recording: { backgroundColor: '#e52032' },
  status: { flex: 1, fontSize: 10, lineHeight: 15, color: '#75818a' },
  cancel: { paddingVertical: 10, paddingHorizontal: 5 },
  cancelText: { fontSize: 11, fontWeight: '600', color: '#d82435' },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.75 },
  error: { fontSize: 11, lineHeight: 16, color: '#bf2736' },
});
