/**
 * Recurring transfer modal.
 *
 * Lets the user set up a recurring (weekly / biweekly / monthly) transfer.
 *
 * ── SECURITY ──
 * Setting up a recurring transfer is a CRITICAL action — it schedules
 * repeated debits from the user's account.  The same biometric
 * challenge-sign-verify gateway is used as for a regular transfer:
 *
 *   1. The draft (recipient, account, amount, note, recurrence, nextDate)
 *      is validated client-side.
 *   2. BiometricChallengeModal is opened with a
 *      `{ type: 'prepare_recurring_transfer', transfer }` draft.
 *   3. The server issues a challenge bound to the draft hash, the device
 *      signs it, the server verifies the signature, and issues a single-use
 *      receipt.
 *   4. The ledger (commitWithReceipt) redeems the receipt before the
 *      recurring transfer is stored and the first payment is deducted.
 *
 * No money moves and no recurring schedule is stored without a verified
 * biometric signature.  Cancelling an existing recurring transfer is a
 * metadata-only operation (marks it inactive) and does not require
 * biometric verification.
 */
import React, { useRef, useState } from 'react';
import {
  KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet,
  Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  formatMoney, validateRecurringTransfer,
  RECURRENCE_TYPES, RECURRENCE_LABELS,
  type RecurringTransferDraft, type RecurringTransferErrors, type RecurringTransferPayload,
} from '../lib/banking';
import BiometricChallengeModal from './BiometricChallengeModal';
import type { BiometricAuthResult } from '../context/BiometricContext';
import { useLedger, useBank } from '../context/BankContext';
import type { GatewayDraft } from '../lib/biometric/protocol';

type RecurringTransferModalProps = {
  visible: boolean;
  onClose: () => void;
  balanceCents: number;
};

const EMPTY_DRAFT: RecurringTransferDraft = {
  recipient: '', account: '', amount: '', note: '',
  recurrence: 'monthly', nextDate: '',
};

const RECIPIENTS = [
  { name: 'Alex Tan', initials: 'AT', account: '025183746', color: '#f6eae2' },
  { name: 'Sarah Lim', initials: 'SL', account: '038274619', color: '#e7edfa' },
  { name: 'Mum', initials: 'M', account: '018456920', color: '#e9f1e8' },
];

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function RecurringTransferModal(props: RecurringTransferModalProps) {
  return props.visible ? <RecurringSession {...props} /> : null;
}

function RecurringSession({ visible, onClose, balanceCents }: RecurringTransferModalProps) {
  const { commitWithReceipt } = useLedger();
  const bank = useBank();
  const { width, height } = useWindowDimensions();
  const compact = width < 600;
  const [stage, setStage] = useState<'form' | 'review' | 'success'>('form');
  const [draft, setDraft] = useState<RecurringTransferDraft>({ ...EMPTY_DRAFT, nextDate: todayISO() });
  const [errors, setErrors] = useState<RecurringTransferErrors>({});
  const [reviewed, setReviewed] = useState<RecurringTransferPayload | null>(null);
  const [receipt, setReceipt] = useState({ reference: '', time: '' });
  const scrollRef = useRef<ScrollView>(null);
  const recipientRef = useRef<TextInput>(null);
  const accountRef = useRef<TextInput>(null);
  const amountRef = useRef<TextInput>(null);
  const noteRef = useRef<TextInput>(null);
  // ── Biometric challenge state ──
  const [bioVisible, setBioVisible] = useState(false);
  const [bioError, setBioError] = useState<string | null>(null);
  const pendingTransferRef = useRef<RecurringTransferPayload | null>(null);

  const updateField = <K extends keyof RecurringTransferDraft>(key: K, value: RecurringTransferDraft[K]) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setErrors((previous) => ({ ...previous, [key]: undefined }));
  };

  const reviewTransfer = () => {
    const result = validateRecurringTransfer(draft, balanceCents);
    if (!result.valid) {
      setErrors(result.errors);
      if (result.errors.recipient) recipientRef.current?.focus();
      else if (result.errors.account) accountRef.current?.focus();
      else if (result.errors.amount) amountRef.current?.focus();
      else if (result.errors.note) noteRef.current?.focus();
      return;
    }
    setErrors({});
    setReviewed(result.transfer);
    setStage('review');
    setBioError(null);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  // ── Trigger Face ID before setting up the recurring transfer ──
  const confirmSetup = () => {
    if (!reviewed) return;
    const result = validateRecurringTransfer(draft, balanceCents);
    if (!result.valid) {
      setErrors(result.errors);
      setStage('form');
      return;
    }
    pendingTransferRef.current = result.transfer;
    setBioError(null);
    setBioVisible(true);
  };

  // ── Called after the biometric challenge completes ──
  const onBiometricResult = async (bioResult: BiometricAuthResult) => {
    setBioVisible(false);
    const transfer = pendingTransferRef.current;
    if (!transfer) return;

    if (!bioResult.success || !bioResult.receipt) {
      setBioError(bioResult.reason);
      pendingTransferRef.current = null;
      return;
    }

    // Signature verified by the gateway: the ledger redeems the receipt for
    // this exact recurring transfer before any schedule is stored.
    try {
      const outcome = await commitWithReceipt(bioResult.receipt, { type: 'prepare_recurring_transfer', transfer });
      if (!outcome.ok) {
        setErrors({ amount: outcome.reason === 'insufficient_balance_or_invalid'
          ? 'Your balance changed. Please check the amount and try again.'
          : 'The bank could not confirm this verified recurring transfer. Nothing was changed. Please try again.' });
        setStage('form');
        return;
      }
      const now = new Date();
      setReceipt({
        reference: 'DEMO-RCUR-' + now.getTime().toString().slice(-8),
        time: now.toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' }) + ' · ' + now.toLocaleTimeString('en-SG', { hour: '2-digit', minute: '2-digit' }),
      });
      setStage('success');
      scrollRef.current?.scrollTo({ y: 0, animated: false });
    } catch {
      setErrors({ amount: 'We couldn\u2019t complete this recurring transfer. Please try again.' });
      setStage('form');
    } finally {
      pendingTransferRef.current = null;
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <SafeAreaProvider style={styles.safeFrame}>
      <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView behavior="padding" style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close recurring transfers" accessibilityRole="button" />
        <View style={[styles.modal, { maxHeight: height * 0.92 }, compact && styles.compactModal]} accessibilityViewIsModal>
          <View style={styles.header}>
            <View style={styles.headingRow}>
              {stage === 'review' ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Back to recurring transfer details" onPress={() => setStage('form')} style={styles.backButton}>
                  <Ionicons name="arrow-back" size={21} color="#1c2930" />
                </Pressable>
              ) : <View style={styles.headerIcon}><Ionicons name="repeat-outline" size={22} color="#e52032" /></View>}
              <View>
                <Text style={styles.eyebrow}>RECURRING TRANSFERS</Text>
                <Text style={styles.title}>{stage === 'form' ? 'Set up recurring transfer' : stage === 'review' ? 'Review schedule' : 'All done'}</Text>
              </View>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close recurring transfers" onPress={onClose} style={styles.closeButton}>
              <Ionicons name="close" size={22} color="#778087" />
            </Pressable>
          </View>

          <ScrollView ref={scrollRef} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={[styles.content, compact && styles.compactContent]}>
            {stage === 'form' ? (
              <>
                {/* Existing recurring transfers */}
                {bank.recurringTransfers.length > 0 && (
                  <View style={styles.existingSection}>
                    <Text style={styles.sectionLabel}>ACTIVE RECURRING TRANSFERS</Text>
                    {bank.recurringTransfers.map((rt) => (
                      <View key={rt.id} style={styles.recurringItem}>
                        <View style={styles.recurringLeft}>
                          <View style={styles.recurringIcon}><Ionicons name="repeat-outline" size={16} color="#e52032" /></View>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.recurringName}>{rt.recipient}</Text>
                            <Text style={styles.recurringDetail}>{RECURRENCE_LABELS[rt.recurrence]} · SGD {formatMoney(rt.amountCents)} · Next: {rt.nextDate}</Text>
                          </View>
                        </View>
                        {rt.active ? (
                          <Pressable accessibilityRole="button" accessibilityLabel={'Cancel recurring transfer to ' + rt.recipient} onPress={() => bank.cancelRecurringTransfer(rt.id)} style={styles.cancelButton}>
                            <Text style={styles.cancelText}>Cancel</Text>
                          </Pressable>
                        ) : (
                          <Text style={styles.cancelledText}>Cancelled</Text>
                        )}
                      </View>
                    ))}
                  </View>
                )}

                <View style={styles.sourceCard}>
                  <View style={styles.sourceTop}>
                    <View style={styles.sourceIcon}><Ionicons name="wallet-outline" size={20} color="#e52032" /></View>
                    <View style={styles.flex}>
                      <Text style={styles.sourceLabel}>TRANSFER FROM</Text>
                      <Text style={styles.sourceName}>Saga Multiplier</Text>
                      <Text style={styles.sourceAccount}>•••• 6821</Text>
                    </View>
                    <Ionicons name="checkmark-circle" size={20} color="#e52032" />
                  </View>
                  <View style={styles.sourceBottom}>
                    <Text style={styles.muted}>Available balance</Text>
                    <Text style={styles.sourceBalance}>SGD {formatMoney(balanceCents)}</Text>
                  </View>
                </View>

                <Text style={styles.label}>Send to someone familiar</Text>
                <View style={styles.recipients}>
                  {RECIPIENTS.map((person) => {
                    const selected = draft.recipient === person.name && draft.account === person.account;
                    return (
                      <Pressable key={person.name} accessibilityRole="button" accessibilityLabel={'Send to ' + person.name} accessibilityState={{ selected }} onPress={() => {
                        setDraft((previous) => ({ ...previous, recipient: person.name, account: person.account }));
                        setErrors((previous) => ({ ...previous, recipient: undefined, account: undefined }));
                      }} style={[styles.recipient, selected && styles.recipientSelected]}>
                        <View style={[styles.avatar, { backgroundColor: person.color }]}><Text style={styles.initials}>{person.initials}</Text></View>
                        <Text style={styles.recipientName}>{person.name}</Text>
                      </Pressable>
                    );
                  })}
                </View>

                <View style={styles.field}>
                  <Text style={styles.label}>Recipient name</Text>
                  <TextInput ref={recipientRef} accessibilityLabel="Recipient name" placeholder="Enter full name" placeholderTextColor="#9ba1a5" value={draft.recipient} onChangeText={(value) => updateField('recipient', value)} maxLength={60} autoCapitalize="words" autoComplete="off" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => accountRef.current?.focus()} style={[styles.input, !!errors.recipient && styles.inputError]} />
                  {!!errors.recipient && <Text accessibilityLiveRegion="polite" style={styles.error}>{errors.recipient}</Text>}
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Account number</Text>
                  <TextInput ref={accountRef} accessibilityLabel="Account number" placeholder="6–18 digit account number" placeholderTextColor="#9ba1a5" value={draft.account} onChangeText={(value) => updateField('account', value)} maxLength={18} keyboardType="number-pad" autoComplete="off" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => amountRef.current?.focus()} style={[styles.input, !!errors.account && styles.inputError]} />
                  {!!errors.account && <Text accessibilityLiveRegion="polite" style={styles.error}>{errors.account}</Text>}
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Amount per transfer</Text>
                  <View style={[styles.amountBox, !!errors.amount && styles.inputError]}>
                    <Text style={styles.currency}>SGD</Text>
                    <TextInput ref={amountRef} accessibilityLabel="Transfer amount in SGD" placeholder="0.00" placeholderTextColor="#a6aaad" value={draft.amount} onChangeText={(value) => updateField('amount', value)} keyboardType="decimal-pad" maxLength={18} returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => noteRef.current?.focus()} style={styles.amountInput} />
                  </View>
                  {!!errors.amount && <Text accessibilityLiveRegion="polite" style={styles.error}>{errors.amount}</Text>}
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Frequency</Text>
                  <View style={styles.chipsRow}>
                    {RECURRENCE_TYPES.map((type) => (
                      <Pressable key={type} accessibilityRole="button" accessibilityLabel={'Set frequency to ' + RECURRENCE_LABELS[type]} onPress={() => updateField('recurrence', type)} style={[styles.chip, draft.recurrence === type && styles.chipSelected]}>
                        <Text style={[styles.chipText, draft.recurrence === type && styles.redText]}>{RECURRENCE_LABELS[type]}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Start date</Text>
                  <TextInput accessibilityLabel="Start date in YYYY-MM-DD format" placeholder="YYYY-MM-DD" placeholderTextColor="#9ba1a5" value={draft.nextDate} onChangeText={(value) => updateField('nextDate', value)} maxLength={10} keyboardType="default" autoComplete="off" returnKeyType="next" submitBehavior="submit" style={[styles.input, !!errors.nextDate && styles.inputError]} />
                  {!!errors.nextDate && <Text accessibilityLiveRegion="polite" style={styles.error}>{errors.nextDate}</Text>}
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Note <Text style={styles.optional}>(optional)</Text></Text>
                  <TextInput ref={noteRef} accessibilityLabel="Transfer note, optional" placeholder="What's it for?" placeholderTextColor="#9ba1a5" value={draft.note} onChangeText={(value) => updateField('note', value)} maxLength={120} returnKeyType="done" onSubmitEditing={reviewTransfer} style={[styles.input, !!errors.note && styles.inputError]} />
                  {!!errors.note && <Text accessibilityLiveRegion="polite" style={styles.error}>{errors.note}</Text>}
                </View>
                <Pressable accessibilityRole="button" onPress={reviewTransfer} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}>
                  <Text style={styles.primaryText}>Review schedule</Text><Ionicons name="arrow-forward" size={18} color="#ffffff" />
                </Pressable>
              </>
            ) : stage === 'review' && reviewed ? (
              <>
                <Text style={styles.intro}>One last look before you set this up.</Text>
                <View style={styles.reviewAmount}>
                  <Text style={styles.muted}>You&apos;re scheduling</Text>
                  <Text style={styles.largeAmount}><Text style={styles.largeCurrency}>SGD </Text>{formatMoney(reviewed.amountCents)}</Text>
                  <Text style={styles.freqLabel}>{RECURRENCE_LABELS[reviewed.recurrence]} · starting {reviewed.nextDate}</Text>
                </View>
                <View style={styles.receiptCard}>
                  <Detail label="To" value={reviewed.recipient} bold />
                  <Detail label="Account number" value={reviewed.account} />
                  <Detail label="Frequency" value={RECURRENCE_LABELS[reviewed.recurrence]} />
                  <Detail label="Start date" value={reviewed.nextDate} />
                  <View style={styles.divider} />
                  <Detail label="From" value="Saga Multiplier" />
                  <Detail label="Account" value="•••• 6821" />
                  {!!reviewed.note && <Detail label="Note" value={reviewed.note} />}
                  <View style={styles.divider} />
                  <Detail label="Transfer fee" value="SGD 0.00" />
                  <Detail label="First payment" value={'SGD ' + formatMoney(reviewed.amountCents)} bold />
                </View>
                <View style={styles.infoBox}><Ionicons name="information-circle-outline" size={20} color="#737d83" /><Text style={styles.infoText}>The first payment is deducted immediately. Subsequent payments will be scheduled automatically. This is a demo — no real money is moved.</Text></View>
                {bioError && (
                  <View style={styles.bioErrorBox}>
                    <Ionicons name="alert-circle-outline" size={16} color="#e52032" />
                    <Text style={styles.bioErrorText}>{bioError}</Text>
                  </View>
                )}
                <View style={styles.bioShieldNote}>
                  <Ionicons name="scan-outline" size={14} color="#8b9499" />
                  <Text style={styles.bioShieldText}>Face ID will verify your identity before the recurring transfer is set up.</Text>
                </View>
                <Pressable accessibilityRole="button" onPress={confirmSetup} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}>
                  <Ionicons name="scan-outline" size={17} color="#ffffff" /><Text style={styles.primaryText}>Confirm & verify Face ID</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => setStage('form')} style={styles.secondaryButton}><Text style={styles.secondaryText}>Edit details</Text></Pressable>
              </>
            ) : reviewed ? (
              <>
                <View style={styles.successTop}>
                  <View style={styles.successHalo}><View style={styles.successCircle}><Ionicons name="checkmark" size={35} color="#ffffff" /></View></View>
                  <Text style={styles.successTitle}>Recurring transfer set up!</Text>
                  <Text style={styles.successSubtitle}>{RECURRENCE_LABELS[reviewed.recurrence]} transfer scheduled.</Text>
                  <Text style={styles.largeAmount}><Text style={styles.largeCurrency}>SGD </Text>{formatMoney(reviewed.amountCents)}</Text>
                  <Text style={styles.successRecipient}>to {reviewed.recipient} · next: {reviewed.nextDate}</Text>
                </View>
                <View style={styles.receiptCard}>
                  <Detail label="Status" value="Active (demo)" success />
                  <Detail label="Frequency" value={RECURRENCE_LABELS[reviewed.recurrence]} />
                  <Detail label="Account" value={'•••• ' + reviewed.account.slice(-4)} />
                  <Detail label="Date & time" value={receipt.time} />
                  <Detail label="Reference" value={receipt.reference} />
                  {!!reviewed.note && <Detail label="Note" value={reviewed.note} />}
                  <View style={styles.divider} />
                  <Detail label="Available balance" value={'SGD ' + formatMoney(balanceCents)} bold />
                </View>
                <Pressable accessibilityRole="button" onPress={onClose} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}><Text style={styles.primaryText}>Done</Text><Ionicons name="arrow-forward" size={18} color="#ffffff" /></Pressable>
              </>
            ) : null}
            <View style={styles.demoNote}><Ionicons name="shield-checkmark-outline" size={14} color="#90989d" /><Text style={styles.demoNoteText}>Demo experience. No real money is moved. Recurring transfers require Face ID verification.</Text></View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      </SafeAreaView>
      </SafeAreaProvider>
      {/* ── Biometric challenge modal ── */}
      {reviewed && (
        <BiometricChallengeModal
          visible={bioVisible}
          actionLabel={`set up a ${RECURRENCE_LABELS[reviewed.recurrence].toLowerCase()} recurring transfer of SGD ${formatMoney(reviewed.amountCents)} to ${reviewed.recipient}`}
          draft={{ type: 'prepare_recurring_transfer', transfer: reviewed } satisfies GatewayDraft}
          onResult={(result) => { void onBiometricResult(result); }}
          onClose={() => { setBioVisible(false); pendingTransferRef.current = null; }}
        />
      )}
    </Modal>
  );
}

function Detail({ label, value, bold = false, success = false }: { label: string; value: string; bold?: boolean; success?: boolean }) {
  return <View style={styles.detailRow}><Text style={styles.detailLabel}>{label}</Text><Text style={[styles.detailValue, bold && styles.bold, success && styles.successText]}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  safeFrame: { flex: 1, backgroundColor: 'rgba(15, 25, 33, 0.46)' },
  safeArea: { flex: 1 },
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20 },
  modal: { width: '100%', maxWidth: 540, flexShrink: 1, backgroundColor: '#ffffff', borderRadius: 26, overflow: 'hidden', shadowColor: '#14242e', shadowOpacity: 0.16, shadowRadius: 35, elevation: 20 },
  compactModal: { borderRadius: 22 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 26, paddingVertical: 22, borderBottomWidth: 1, borderBottomColor: '#eef0f2' },
  headingRow: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  headerIcon: { height: 45, width: 45, borderRadius: 15, backgroundColor: '#fff0f1', alignItems: 'center', justifyContent: 'center' },
  backButton: { height: 40, width: 34, alignItems: 'center', justifyContent: 'center' },
  closeButton: { height: 38, width: 38, backgroundColor: '#f5f6f7', borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  eyebrow: { color: '#8b9499', fontSize: 9, fontWeight: '700', letterSpacing: 1.6, marginBottom: 4 },
  title: { color: '#1c2930', fontSize: 23, fontWeight: '700', letterSpacing: -0.6 },
  content: { padding: 28, paddingTop: 24 },
  compactContent: { padding: 20 },
  flex: { flex: 1 },
  existingSection: { marginBottom: 24 },
  sectionLabel: { fontSize: 9, fontWeight: '700', letterSpacing: 1.4, color: '#9ba3a8', marginBottom: 12 },
  recurringItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#f0f2f4', gap: 10 },
  recurringLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  recurringIcon: { width: 32, height: 32, borderRadius: 10, backgroundColor: '#fff1f2', alignItems: 'center', justifyContent: 'center' },
  recurringName: { fontSize: 13, fontWeight: '600', color: '#36434d' },
  recurringDetail: { fontSize: 10, color: '#99a0a6', marginTop: 3 },
  cancelButton: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, backgroundColor: '#fff0f1' },
  cancelText: { fontSize: 11, color: '#e52032', fontWeight: '600' },
  cancelledText: { fontSize: 11, color: '#9ba3a8', fontWeight: '500' },
  sourceCard: { backgroundColor: '#faf7f7', borderRadius: 16, borderWidth: 1, borderColor: '#f3e9ea', padding: 17, marginBottom: 25 },
  sourceTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  sourceIcon: { width: 36, height: 36, borderRadius: 11, backgroundColor: '#ffe8ea', alignItems: 'center', justifyContent: 'center' },
  sourceLabel: { fontSize: 9, color: '#8f8184', letterSpacing: 1.2, fontWeight: '700', marginBottom: 4 },
  sourceName: { fontSize: 13, color: '#283238', fontWeight: '600' },
  sourceAccount: { fontSize: 12, color: '#858d93', marginTop: 3 },
  sourceBottom: { borderTopWidth: 1, borderTopColor: '#eee4e5', paddingTop: 13, marginTop: 14, flexDirection: 'row', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  muted: { color: '#7b858d', fontSize: 12 },
  sourceBalance: { color: '#313c43', fontSize: 12, fontWeight: '700' },
  label: { fontSize: 12, fontWeight: '600', color: '#3b454c', marginBottom: 9 },
  recipients: { flexDirection: 'row', gap: 10, marginBottom: 22 },
  recipient: { flex: 1, alignItems: 'center', paddingVertical: 13, paddingHorizontal: 4, borderWidth: 1, borderColor: '#eceef0', borderRadius: 13 },
  recipientSelected: { borderColor: '#e52032', backgroundColor: '#fff7f8' },
  avatar: { height: 36, width: 36, borderRadius: 18, justifyContent: 'center', alignItems: 'center', marginBottom: 7 },
  initials: { fontSize: 11, fontWeight: '700', color: '#59616b' },
  recipientName: { fontSize: 11, fontWeight: '500', color: '#4c555d' },
  field: { marginBottom: 19 },
  input: { borderWidth: 1, borderColor: '#e5e8eb', borderRadius: 12, minHeight: 49, paddingHorizontal: 15, paddingVertical: 13, fontSize: 13, color: '#28343c', backgroundColor: '#ffffff' },
  inputError: { borderColor: '#e52032' },
  error: { fontSize: 11, color: '#d82435', marginTop: 6, lineHeight: 16 },
  amountBox: { minHeight: 65, flexDirection: 'row', alignItems: 'center', borderRadius: 12, borderWidth: 1, borderColor: '#e5e8eb', paddingHorizontal: 15, gap: 12 },
  currency: { fontSize: 14, fontWeight: '600', color: '#69767f' },
  amountInput: { flex: 1, minWidth: 0, fontSize: 28, fontWeight: '600', color: '#1c2930', paddingVertical: 13 },
  chipsRow: { flexDirection: 'row', gap: 8 },
  chip: { borderWidth: 1, borderColor: '#e8ebed', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10 },
  chipSelected: { borderColor: '#f4b9bf', backgroundColor: '#fff4f5' },
  chipText: { fontSize: 11, fontWeight: '500', color: '#747e86' },
  redText: { color: '#e52032' },
  optional: { color: '#959da3', fontWeight: '400' },
  primaryButton: { backgroundColor: '#e52032', borderRadius: 12, minHeight: 51, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 16, marginTop: 5 },
  pressed: { opacity: 0.85 },
  primaryText: { fontSize: 13, fontWeight: '700', color: '#ffffff' },
  secondaryButton: { alignItems: 'center', padding: 16 },
  secondaryText: { color: '#727e87', fontSize: 12, fontWeight: '600' },
  demoNote: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 18 },
  demoNoteText: { fontSize: 10, color: '#90989d', flexShrink: 1 },
  intro: { color: '#7b858d', fontSize: 13, marginBottom: 25 },
  reviewAmount: { alignItems: 'center', marginBottom: 28, paddingTop: 4 },
  largeAmount: { color: '#1c2930', fontSize: 34, letterSpacing: -1.2, fontWeight: '700', marginTop: 10 },
  largeCurrency: { fontSize: 18, fontWeight: '500', color: '#79848b', letterSpacing: 0 },
  freqLabel: { fontSize: 12, color: '#7b858d', marginTop: 8 },
  receiptCard: { borderWidth: 1, borderColor: '#e9ecee', borderRadius: 16, padding: 19, gap: 17, marginBottom: 23 },
  detailRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 18 },
  detailLabel: { color: '#849099', fontSize: 12, flexShrink: 1 },
  detailValue: { color: '#45515a', fontSize: 12, textAlign: 'right', flex: 1, lineHeight: 17 },
  bold: { fontWeight: '700', color: '#26343c' },
  divider: { height: 1, backgroundColor: '#edf0f2' },
  infoBox: { flexDirection: 'row', gap: 9, marginBottom: 20, backgroundColor: '#f6f7f8', padding: 13, borderRadius: 10 },
  infoText: { flex: 1, color: '#79848d', fontSize: 11, lineHeight: 17 },
  successTop: { alignItems: 'center', paddingTop: 8, marginBottom: 30 },
  successHalo: { height: 92, width: 92, borderRadius: 46, backgroundColor: '#ecf7f1', justifyContent: 'center', alignItems: 'center', marginBottom: 23 },
  successCircle: { height: 65, width: 65, borderRadius: 33, backgroundColor: '#409a73', justifyContent: 'center', alignItems: 'center' },
  successTitle: { fontSize: 26, color: '#22313a', fontWeight: '700', letterSpacing: -0.7 },
  successSubtitle: { fontSize: 12, color: '#8a949b', marginTop: 8, marginBottom: 15, textAlign: 'center', lineHeight: 18 },
  successRecipient: { fontSize: 13, color: '#76828a', marginTop: 6 },
  successText: { color: '#39946d', fontWeight: '600' },
  bioErrorBox: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: '#fff0f1', borderRadius: 10, padding: 12, marginBottom: 10 },
  bioErrorText: { fontSize: 11, color: '#c8242f', lineHeight: 17, flex: 1 },
  bioShieldNote: { flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  bioShieldText: { fontSize: 10, color: '#8b9499', fontWeight: '500' },
});
