import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { VoicePhase } from '../lib/trtcTypes';

type Props = {
  active: boolean; disabled: boolean; phase: VoicePhase; transcript: string;
  onStart: () => void; onStop: () => void; onCancel: () => void;
};
export default function VoiceInputButton({ active, disabled, phase, transcript, onStart, onStop, onCancel }: Props) {
  const recording = phase === 'listening';
  const busy = phase !== 'idle';
  const waiting = busy && !recording;
  const unavailable = !active || (!busy && disabled) || waiting;
  const status = recording ? (transcript || 'Listening… tap stop when finished. Maximum 60 seconds.')
    : phase === 'connecting' ? 'Connecting microphone…'
      : phase === 'stopping' ? 'Finishing transcript…' : 'Voice to text · review before sending';
  return <View style={styles.container}>
    <View style={styles.controls}>
      <Pressable accessibilityRole="button" accessibilityLabel={recording ? 'Stop and use transcript' : 'Record a voice message'}
        accessibilityState={{ disabled: unavailable }} disabled={unavailable} onPress={recording ? onStop : onStart}
        style={[styles.microphone, recording && styles.recording, unavailable && styles.disabled]}>
        {waiting ? <ActivityIndicator size="small" color="#e52032" /> : <Ionicons name={recording ? 'stop' : 'mic-outline'} size={19} color={recording ? '#ffffff' : '#e52032'} />}
      </Pressable>
      <Text accessibilityLiveRegion="polite" style={styles.status}>{status}</Text>
      {busy && phase !== 'stopping' && <Pressable accessibilityRole="button" accessibilityLabel="Cancel voice input" onPress={onCancel} style={styles.cancel}><Text style={styles.cancelText}>Cancel</Text></Pressable>}
    </View>
  </View>;
}
const styles = StyleSheet.create({
  container: { gap: 5, marginTop: 9 }, controls: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  microphone: { width: 37, height: 37, borderRadius: 12, backgroundColor: '#fff0f1', alignItems: 'center', justifyContent: 'center' },
  recording: { backgroundColor: '#e52032' }, status: { flex: 1, fontSize: 10, lineHeight: 15, color: '#75818a' },
  cancel: { paddingVertical: 10, paddingHorizontal: 5 }, cancelText: { fontSize: 11, fontWeight: '600', color: '#d82435' },
  disabled: { opacity: 0.5 },
});
