// ── TEMP: Live-test API key gate ──
// This entire file is a temporary add-on for live testing the validator
// service. When the key is moved server-side, delete this file and remove
// all references to it (search for "TEMP_VALIDATOR" across the codebase).
//
// The modal prompts the user for their NanoGPT API key, which is then passed
// to the validator service so GLM-5.3 Thinking can independently re-interpret
// the transcript before a critical action (transfer / card change) proceeds.

import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';

export type ApiKeyGateProps = {
  visible: boolean;
  onSubmit: (key: string) => void;
  onSkip: () => void;
};

export default function ApiKeyGate({ visible, onSubmit, onSkip }: ApiKeyGateProps) {
  const [key, setKey] = useState('');

  const submit = () => {
    const trimmed = key.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    setKey('');
  };

  const skip = () => {
    setKey('');
    onSkip();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={skip} statusBarTranslucent>
      <SafeAreaView style={styles.frame}>
        <View style={styles.overlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={skip} accessibilityRole="button" accessibilityLabel="Dismiss" />
          <View style={styles.modal} accessibilityViewIsModal>
            <View style={styles.header}>
              <View style={styles.iconBadge}>
                <Ionicons name="key-outline" size={24} color="#e52032" />
              </View>
              <View style={styles.headerCopy}>
                <Text style={styles.eyebrow}>LIVE TEST · TEMPORARY</Text>
                <Text style={styles.title}>Validator API key</Text>
              </View>
              <Pressable onPress={skip} style={styles.closeButton} accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={20} color="#778087" />
              </Pressable>
            </View>

            <View style={styles.body}>
              <Text style={styles.description}>
                This action will be independently verified by the Validator (GLM-5.3 Thinking) before it can proceed.
                Enter your NanoGPT API key to run the validator for this session.
              </Text>
              <Text style={styles.warning}>
                This is a temporary live-test feature. Your key is sent only to the local validator service and is not stored.
              </Text>
              <TextInput
                style={styles.input}
                value={key}
                onChangeText={setKey}
                placeholder="sk-..."
                placeholderTextColor="#9ba3a7"
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                accessibilityLabel="NanoGPT API key"
                returnKeyType="done"
                onSubmitEditing={submit}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Submit API key"
                accessibilityState={{ disabled: !key.trim() }}
                disabled={!key.trim()}
                onPress={submit}
                style={({ pressed }) => [styles.primaryButton, (!key.trim() || pressed) && styles.pressed]}
              >
                <Text style={styles.primaryText}>Run validator</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Skip validation and proceed without key"
                onPress={skip}
                style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              >
                <Text style={styles.secondaryText}>Skip — proceed without validation</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, backgroundColor: 'rgba(15, 25, 33, 0.5)' },
  overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  modal: { width: '100%', maxWidth: 460, backgroundColor: '#ffffff', borderRadius: 24, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 22, borderBottomColor: '#eef0f2', borderBottomWidth: 1 },
  iconBadge: { height: 43, width: 43, borderRadius: 14, backgroundColor: '#fff0f1', alignItems: 'center', justifyContent: 'center' },
  headerCopy: { flex: 1 },
  eyebrow: { color: '#8b9499', fontSize: 9, fontWeight: '700', letterSpacing: 1.5, marginBottom: 4 },
  title: { color: '#1c2930', fontSize: 18, fontWeight: '700' },
  closeButton: { height: 38, width: 38, borderRadius: 19, backgroundColor: '#f5f6f7', alignItems: 'center', justifyContent: 'center' },
  body: { padding: 24 },
  description: { fontSize: 13, lineHeight: 20, color: '#525d66', marginBottom: 10 },
  warning: { fontSize: 11, lineHeight: 17, color: '#8b3743', backgroundColor: '#fff3f4', borderWidth: 1, borderColor: '#f3d3d7', borderRadius: 10, padding: 12, marginBottom: 18 },
  input: { borderWidth: 1, borderColor: '#e2e6e9', borderRadius: 12, paddingVertical: 14, paddingHorizontal: 16, fontSize: 14, color: '#1c2930', backgroundColor: '#fafbfc', minHeight: 52, marginBottom: 16 },
  primaryButton: { backgroundColor: '#e52032', minHeight: 50, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingVertical: 14 },
  primaryText: { color: '#ffffff', fontSize: 14, fontWeight: '700' },
  secondaryButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  secondaryText: { color: '#69767f', fontSize: 12, fontWeight: '600' },
  pressed: { opacity: 0.65 },
});
