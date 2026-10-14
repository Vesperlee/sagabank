import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { VoicePhase } from '../lib/trtcTypes';

export type LiveSpeechButtonProps = {
  supported: boolean;
  state: VoicePhase;
  interimTranscript: string;
  error: string;
  active: boolean;
  disabled: boolean;
  onPress: () => void;
};

export default function LiveSpeechButton(props: LiveSpeechButtonProps) {
  const { supported, state, interimTranscript, error, active, disabled, onPress } = props;

  if (!supported) {
    return (
      <View style={styles.container}>
        <Text style={styles.unavailable}>
          Live voice isn&apos;t supported in this browser. Try Chrome, Edge, or Safari.
        </Text>
      </View>
    );
  }

  const listening = state === 'listening';
  const processing = ['connecting', 'thinking', 'speaking', 'stopping'].includes(state);
  const running = state !== 'idle';
  const unavailable = !active || (!running && disabled) || state === 'stopping';

  const label = running ? 'Stop live conversation' : 'Start live conversation with spoken replies';
  const status = processing
    ? state === 'connecting' ? 'Connecting voice…' : state === 'thinking' ? 'digi is thinking…' : state === 'speaking' ? 'digi is speaking…' : 'Ending voice…'
    : listening
      ? interimTranscript
        ? `"${interimTranscript}"`
        : 'Listening… just start talking.'
      : 'Live conversation — talk and listen';

  return (
    <View style={styles.container}>
      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ disabled: unavailable }}
          disabled={unavailable}
          onPress={onPress}
          style={({ pressed }) => [
            styles.button,
            listening && styles.listening,
            processing && styles.processing,
            unavailable && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          {processing ? (
            <ActivityIndicator size="small" color="#ffffff" />
          ) : (
            <Ionicons
              name={listening ? 'stop' : 'headset-outline'}
              size={19}
              color={listening || processing ? '#ffffff' : '#2563eb'}
            />
          )}
        </Pressable>
        <Text accessibilityLiveRegion="polite" style={styles.status}>
          {status}
        </Text>
      </View>
      {!!error && (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>
          {error}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 5, marginTop: 6 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  button: {
    width: 37,
    height: 37,
    borderRadius: 12,
    backgroundColor: '#eff6ff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  listening: { backgroundColor: '#2563eb' },
  processing: { backgroundColor: '#6366f1' },
  status: { flex: 1, fontSize: 10, lineHeight: 15, color: '#75818a' },
  unavailable: { fontSize: 10, lineHeight: 15, color: '#9ba3a7' },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.75 },
  error: { fontSize: 11, lineHeight: 16, color: '#bf2736' },
});
