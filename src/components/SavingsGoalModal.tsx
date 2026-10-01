import React, { useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { formatMoney, parseAmountToCents } from '../lib/banking';
import { savingsGoalProgress, type SavingsGoal, type SavingsGoalUpdate } from '../lib/demoData';

type Props = {
  goal: SavingsGoal;
  hidden: boolean;
  onClose: () => void;
  onSave: (goal: SavingsGoalUpdate) => boolean;
};

export default function SavingsGoalModal({ goal, hidden, onClose, onSave }: Props) {
  const [name, setName] = useState(goal.name);
  const [target, setTarget] = useState(formatMoney(goal.targetCents).replace(/,/g, ''));
  const [errors, setErrors] = useState<{ name?: string; target?: string; save?: string }>({});
  const nameRef = useRef<TextInput>(null);
  const targetRef = useRef<TextInput>(null);
  const progress = savingsGoalProgress(goal);

  function save() {
    const trimmedName = name.trim();
    const targetCents = parseAmountToCents(target);
    const nextErrors: typeof errors = {};
    if (!trimmedName || trimmedName.length > 60) nextErrors.name = 'Enter a goal name with 1–60 characters.';
    if (targetCents === null || targetCents <= 0) nextErrors.target = 'Enter a target greater than SGD 0.00 with up to 2 decimal places.';
    setErrors(nextErrors);
    if (nextErrors.name) { nameRef.current?.focus(); return; }
    if (nextErrors.target || targetCents === null) { targetRef.current?.focus(); return; }
    if (onSave({ name: trimmedName, targetCents })) onClose();
    else setErrors({ save: 'Your goal could not be saved. Check the details and try again.' });
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} presentationStyle="overFullScreen">
      <SafeAreaProvider style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <SafeAreaView style={styles.safeArea} pointerEvents="box-none">
          <KeyboardAvoidingView style={styles.frame} pointerEvents="box-none" behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
            <View accessibilityViewIsModal style={styles.panel}>
              <View style={styles.header}>
                <View style={styles.icon}><Ionicons name="sunny-outline" size={25} color="#ba8544" /></View>
                <Text style={styles.title}>Savings goal</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Close savings goal" onPress={onClose} style={styles.close}>
                  <Ionicons name="close" size={24} color="#78828a" />
                </Pressable>
              </View>
              <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
                <Text style={styles.description}>Adjust your goal and keep your next chapter in sight.</Text>
                <View style={styles.summary}>
                  <Text style={styles.label}>Saved so far</Text>
                  <Text style={styles.saved}>{hidden ? '••••••' : `SGD ${formatMoney(goal.savedCents)}`}</Text>
                  <Text style={styles.description}>{progress.percent}% of your current target · {hidden ? 'Amount hidden' : `SGD ${formatMoney(progress.remainingCents)} to go`}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Goal name</Text>
                  <TextInput ref={nameRef} accessibilityLabel="Goal name" value={name} onChangeText={value => { setName(value); setErrors(previous => ({ ...previous, name: undefined, save: undefined })); }} maxLength={60} returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => targetRef.current?.focus()} style={[styles.input, !!errors.name && styles.inputError]} />
                  {!!errors.name && <Text accessibilityRole="alert" style={styles.error}>{errors.name}</Text>}
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Target amount (SGD)</Text>
                  <TextInput ref={targetRef} accessibilityLabel="Savings target amount" value={target} onChangeText={value => { setTarget(value); setErrors(previous => ({ ...previous, target: undefined, save: undefined })); }} keyboardType="decimal-pad" maxLength={20} returnKeyType="done" onSubmitEditing={save} style={[styles.input, !!errors.target && styles.inputError]} />
                  {!!errors.target && <Text accessibilityRole="alert" style={styles.error}>{errors.target}</Text>}
                </View>
                <Text style={styles.description}>Your saved amount stays the same. This goal is separate from your available demo balance and resets when the demo refreshes.</Text>
                {!!errors.save && <Text accessibilityRole="alert" style={styles.error}>{errors.save}</Text>}
                <Pressable accessibilityRole="button" onPress={save} style={({ pressed }) => [styles.save, pressed && styles.pressed]}>
                  <Text style={styles.saveText}>Save goal</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={onClose} style={styles.cancel}><Text style={styles.cancelText}>Cancel</Text></Pressable>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(18,29,38,0.42)' },
  safeArea: { flex: 1 },
  frame: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  panel: { width: '100%', maxWidth: 480, maxHeight: '100%', borderRadius: 23, backgroundColor: '#fff', overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', padding: 20, gap: 12, borderBottomWidth: 1, borderBottomColor: '#eceef0' },
  icon: { height: 42, width: 42, borderRadius: 14, backgroundColor: '#fcf3e8', alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, color: '#1c2930', fontWeight: '700', fontSize: 21 },
  close: { height: 44, width: 44, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 24 },
  description: { color: '#78828a', fontSize: 12, lineHeight: 20 },
  summary: { marginVertical: 20, padding: 18, backgroundColor: '#f7f8fa', borderRadius: 12, gap: 8 },
  saved: { fontSize: 26, fontWeight: '700', color: '#1c2930' },
  label: { color: '#46535d', fontSize: 12, fontWeight: '600' },
  field: { gap: 8, marginBottom: 20 },
  input: { minHeight: 50, borderWidth: 1, borderColor: '#dce1e5', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, color: '#1c2930', backgroundColor: '#fff' },
  inputError: { borderColor: '#e52032' },
  error: { color: '#b32c3c', fontSize: 12, lineHeight: 18 },
  save: { minHeight: 50, alignItems: 'center', justifyContent: 'center', backgroundColor: '#e52032', borderRadius: 10, marginTop: 24 },
  saveText: { color: '#fff', fontWeight: '600', fontSize: 14 },
  pressed: { opacity: 0.65 },
  cancel: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  cancelText: { color: '#78828a', fontSize: 13, fontWeight: '600' },
});
