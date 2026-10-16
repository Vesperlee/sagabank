import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useBank, useLedger } from '../context/BankContext';
import { formatMoney, RECURRENCE_LABELS } from '../lib/banking';
import { formatFxRate, formatShares, sgdCentsForShares, usdCentsForShares } from '../lib/market';
import type { ActionResult } from '../lib/approval';
import { reportApprovalDecision, type ApprovalDecision, type ApprovalStatus } from '../lib/conversationAuditClient';
import BiometricChallengeModal from './BiometricChallengeModal';
import type { BiometricAuthResult } from '../context/BiometricContext';

/** Mounted by BankApp outside the chat so chat text can never approve an action. */
export default function ActionApprovalModal({ onClose, audit }: { onClose: () => void; audit?: { approvalId: string; auditId: string } | null }) {
  const bank = useBank();
  const ledger = useLedger();
  const { height, width } = useWindowDimensions();
  // Keep the reviewed snapshot and receipt visible after the request is consumed.
  const [request] = useState(bank.pendingAction);
  const [localResult, setLocalResult] = useState<ActionResult | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // ── Biometric challenge state ──
  const [bioVisible, setBioVisible] = useState(false);
  const [bioPendingApprove, setBioPendingApprove] = useState(false);
  const [bioError, setBioError] = useState<string | null>(null);
  const result = localResult ?? (bank.lastActionResult?.id === request?.id ? bank.lastActionResult : null);
  const expired = !!request && now >= request.expiresAt;
  const canApprove = !!request && !result && !expired && bank.pendingAction?.id === request.id;
  // Audit trail: report this request's decision once.  Never awaited; approval does not depend on it.
  const auditId = audit && audit.approvalId === request?.id ? audit.auditId : undefined;
  const reported = useRef(false);
  const reportDecision = useCallback((decision: ApprovalDecision, status: ApprovalStatus) => {
    if (reported.current) return;
    reported.current = true;
    reportApprovalDecision(auditId, decision, status);
  }, [auditId]);
  const reject = (id: string) => {
    const rejected = bank.rejectAction(id);
    if (rejected.status === 'rejected') reportDecision('rejected', 'rejected');
    return rejected;
  };

  useEffect(() => {
    // Ran out of time before a decision (an approval that expires is reported with the approval).
    if (!localResult && result?.status === 'expired') reportDecision('expired', 'expired');
  }, [localResult, result, reportDecision]);

  useEffect(() => {
    if (!request || result) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [request, result]);

  const close = () => {
    if (request && bank.pendingAction?.id === request.id) reject(request.id);
    onClose();
  };
  const title = result?.status === 'completed' ? 'Action completed'
    : result?.status === 'rejected' ? 'Request rejected'
      : result?.status === 'expired' || expired ? 'Approval expired'
        : result ? 'Action not completed' : 'Awaiting your approval';
  const secondsLeft = request ? Math.max(0, Math.ceil((request.expiresAt - now) / 1000)) : 0;
  const transfer = request?.action.type === 'prepare_transfer' ? request.action.transfer : null;
  const recurringTransfer = request?.action.type === 'prepare_recurring_transfer' ? request.action.transfer : null;
  const stockOrder = request?.action.type === 'prepare_stock_order' ? request.action.order : null;
  const stockSgd = stockOrder ? sgdCentsForShares(stockOrder.priceUsdCents, stockOrder.shareUnits, stockOrder.fxRateMicros) : 0;
  const priceSecondsLeft = stockOrder ? Math.max(0, Math.ceil((stockOrder.quoteExpiresAt - now) / 1000)) : 0;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <SafeAreaProvider style={styles.frame}>
        <SafeAreaView style={styles.safeArea}>
          <View style={[styles.overlay, width < 600 && styles.compactOverlay]}>
            <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityRole="button" accessibilityLabel="Dismiss approval request" />
            <View style={[styles.modal, { maxHeight: height * 0.92 }]} accessibilityViewIsModal>
              <View style={styles.header}>
                <View style={styles.headerHeading}>
                  <View style={styles.headerIcon}><Ionicons name="shield-checkmark-outline" size={23} color="#e52032" /></View>
                  <View style={styles.flex}>
                    <Text style={styles.eyebrow}>YOUR APPROVAL</Text>
                    <Text style={styles.headerTitle}>{result ? 'Request status' : 'Review requested action'}</Text>
                  </View>
                </View>
                <Pressable onPress={close} style={styles.close} accessibilityRole="button" accessibilityLabel="Close approval screen"><Ionicons name="close" size={21} color="#778087" /></Pressable>
              </View>
              <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
                <View style={[styles.status, result?.status === 'completed' && styles.successStatus]}>
                  <Ionicons name={result?.status === 'completed' ? 'checkmark-circle-outline' : result ? 'information-circle-outline' : 'lock-closed-outline'} size={24} color={result?.status === 'completed' ? '#28886a' : '#a16629'} />
                  <View style={styles.flex}>
                    <Text accessibilityLiveRegion="polite" style={styles.statusTitle}>{title}</Text>
                    <Text style={styles.statusText}>{result?.message ?? (expired ? 'Nothing was changed. Ask the assistant to prepare a new request.' : 'The assistant prepared this request. Review the details and choose whether to allow it.')}</Text>
                  </View>
                </View>

                {transfer ? <>
                  <Text style={styles.amountLabel}>DEMO TRANSFER</Text>
                  <Text style={styles.amount}>SGD {formatMoney(transfer.amountCents)}</Text>
                  <View style={styles.details}>
                    <Detail label="To" value={transfer.recipient} strong />
                    <Detail label="Recipient account" value={transfer.account} />
                    <View style={styles.divider} />
                    <Detail label="From" value="Saga Multiplier" />
                    <Detail label="Source account" value="•••• 6821" />
                    <Detail label="Note" value={transfer.note || 'No note'} />
                    <View style={styles.divider} />
                    <Detail label="Fee" value="SGD 0.00" />
                    <Detail label="Total" value={`SGD ${formatMoney(transfer.amountCents)}`} strong />
                  </View>
                </> : recurringTransfer ? <>
                  <Text style={styles.amountLabel}>DEMO RECURRING TRANSFER</Text>
                  <Text style={styles.amount}>SGD {formatMoney(recurringTransfer.amountCents)}</Text>
                  <View style={styles.details}>
                    <Detail label="To" value={recurringTransfer.recipient} strong />
                    <Detail label="Recipient account" value={recurringTransfer.account} />
                    <Detail label="Frequency" value={RECURRENCE_LABELS[recurringTransfer.recurrence]} strong />
                    <Detail label="Start date" value={recurringTransfer.nextDate} />
                    <View style={styles.divider} />
                    <Detail label="From" value="Saga Multiplier" />
                    <Detail label="Source account" value="•••• 6821" />
                    <Detail label="Note" value={recurringTransfer.note || 'No note'} />
                    <View style={styles.divider} />
                    <Detail label="Fee" value="SGD 0.00" />
                    <Detail label="First payment" value={`SGD ${formatMoney(recurringTransfer.amountCents)}`} strong />
                  </View>
                </> : stockOrder ? <>
                  <Text style={styles.amountLabel}>DEMO STOCK ORDER · {stockOrder.side === 'buy' ? 'BUY' : 'SELL'}</Text>
                  <Text style={styles.amount}>SGD {formatMoney(stockSgd)}</Text>
                  <View style={styles.details}>
                    <Detail label="Order" value={`${stockOrder.side === 'buy' ? 'Buy' : 'Sell'} ${formatShares(stockOrder.shareUnits)} ${stockOrder.symbol}`} strong />
                    <Detail label="Price per share" value={`USD ${formatMoney(stockOrder.priceUsdCents)}`} />
                    <Detail label="Order value" value={`USD ${formatMoney(usdCentsForShares(stockOrder.priceUsdCents, stockOrder.shareUnits))}`} />
                    <Detail label="Exchange rate" value={`1 USD = ${formatFxRate(stockOrder.fxRateMicros)} SGD`} />
                    <View style={styles.divider} />
                    <Detail label="Fee" value="SGD 0.00" />
                    <Detail label={stockOrder.side === 'buy' ? 'Total cost' : 'Total proceeds'} value={`SGD ${formatMoney(stockSgd)}`} strong />
                    <Detail label="Price held" value={priceSecondsLeft > 0 ? `${priceSecondsLeft} s` : 'Expired: ask Saga again or use Invest'} />
                  </View>
                </> : request?.action.type === 'prepare_card_change' ? <>
                  <Text style={styles.amountLabel}>DEMO CARD CHANGE</Text>
                  <Text style={styles.cardTitle}>{request.action.frozen ? 'Freeze card' : 'Unfreeze card'}</Text>
                  <View style={styles.details}>
                    <Detail label="Card" value="Saga Visa Debit" strong />
                    <Detail label="Card number" value="•••• •••• •••• 4281" />
                    <Detail label="New status" value={request.action.frozen ? 'Frozen' : 'Active'} strong />
                  </View>
                </> : <Text style={styles.statusText}>There is no request awaiting your approval.</Text>}

                {request && <Text style={styles.reference}>Reference: {request.id}</Text>}
                {!result && request && <Text style={styles.expiry}>{expired ? 'This approval has expired.' : `Expires in ${Math.floor(secondsLeft / 60)}:${(secondsLeft % 60).toString().padStart(2, '0')}. Closing this screen rejects the request.`}</Text>}
                {bioError && !result && (
                  <View style={styles.bioErrorBox}>
                    <Ionicons name="alert-circle-outline" size={16} color="#e52032" />
                    <Text style={styles.bioErrorText}>{bioError}</Text>
                  </View>
                )}
                {!result && request && (
                  <View style={styles.bioShield}>
                    <Ionicons name="scan-outline" size={14} color="#8b9499" />
                    <Text style={styles.bioShieldText}>Face ID verification required before approval</Text>
                  </View>
                )}
                {result || !request ? (
                  <Pressable onPress={close} accessibilityRole="button" style={styles.primary}><Text style={styles.primaryText}>Done</Text></Pressable>
                ) : <>
                  <Pressable disabled={!canApprove} accessibilityRole="button" accessibilityState={{ disabled: !canApprove }} onPress={() => { setBioError(null); setBioPendingApprove(true); setBioVisible(true); }} style={[styles.primary, !canApprove && styles.disabled]}>
                    <Ionicons name="scan-outline" size={19} color="#ffffff" /><Text style={styles.primaryText}>{transfer ? 'Verify Face ID & approve' : 'Verify Face ID & approve'}</Text>
                  </Pressable>
                  <Pressable onPress={() => setLocalResult(reject(request.id))} accessibilityRole="button" style={styles.secondary}><Text style={styles.secondaryText}>Reject request</Text></Pressable>
                </>}
                <Text style={styles.demoNote}>Demo experience. No real money is moved.</Text>
              </ScrollView>
            </View>
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
      {/* ── Biometric challenge modal ── */}
      <BiometricChallengeModal
        visible={bioVisible}
        actionLabel={transfer ? `approve transfer of SGD ${formatMoney(transfer.amountCents)} to ${transfer.recipient}` : recurringTransfer ? `approve ${RECURRENCE_LABELS[recurringTransfer.recurrence].toLowerCase()} recurring transfer of SGD ${formatMoney(recurringTransfer.amountCents)} to ${recurringTransfer.recipient}` : stockOrder ? `${stockOrder.side} ${formatShares(stockOrder.shareUnits)} ${stockOrder.symbol} shares for SGD ${formatMoney(stockSgd)}` : 'approve card change'}
        draft={request?.action ?? null}
        onResult={(bioResult: BiometricAuthResult) => {
          setBioVisible(false);
          if (bioResult.success && bioResult.receipt && bioPendingApprove && request) {
            // Gateway verified the signature over this exact request and issued a
            // receipt; the ledger redeems it before changing anything.
            setBioPendingApprove(false);
            void ledger.approveAction(request.id, bioResult.receipt).then(approved => {
              setLocalResult(approved);
              reportDecision('approved', approved.status === 'rejected' ? 'failed' : approved.status);
            });
          } else {
            // Face ID failed or signature mismatch — deny the transfer.
            setBioError(bioResult.reason);
            setBioPendingApprove(false);
          }
        }}
        onClose={() => { setBioVisible(false); setBioPendingApprove(false); }}
      />
    </Modal>
  );
}

function Detail({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <View style={styles.detail}><Text style={styles.detailLabel}>{label}</Text><Text style={[styles.detailValue, strong && styles.strong]}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  frame: { flex: 1, backgroundColor: 'rgba(15, 25, 33, 0.5)' },
  safeArea: { flex: 1 },
  overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  compactOverlay: { padding: 14 },
  modal: { width: '100%', maxWidth: 540, flexShrink: 1, backgroundColor: '#ffffff', borderRadius: 24, overflow: 'hidden', shadowColor: '#14242e', shadowOpacity: 0.17, shadowRadius: 30, elevation: 20 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 22, borderBottomColor: '#eef0f2', borderBottomWidth: 1 },
  headerHeading: { flexDirection: 'row', gap: 12, alignItems: 'center', flex: 1 },
  headerIcon: { height: 43, width: 43, borderRadius: 14, backgroundColor: '#fff0f1', alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  eyebrow: { color: '#8b9499', fontSize: 9, fontWeight: '700', letterSpacing: 1.5, marginBottom: 5 },
  headerTitle: { color: '#1c2930', fontSize: 18, fontWeight: '700' },
  close: { height: 38, width: 38, borderRadius: 19, backgroundColor: '#f5f6f7', alignItems: 'center', justifyContent: 'center' },
  content: { padding: 24 },
  status: { flexDirection: 'row', gap: 11, padding: 16, backgroundColor: '#fff7e9', borderRadius: 14, marginBottom: 24 },
  successStatus: { backgroundColor: '#edf7f1' },
  statusTitle: { color: '#28343c', fontWeight: '700', fontSize: 15, lineHeight: 21 },
  statusText: { color: '#6f777d', fontSize: 12, lineHeight: 18, marginTop: 5 },
  amountLabel: { color: '#7b858d', fontSize: 10, letterSpacing: 1.2, textAlign: 'center', fontWeight: '600' },
  amount: { color: '#1c2930', fontWeight: '700', fontSize: 32, textAlign: 'center', marginTop: 10, marginBottom: 23, letterSpacing: -0.8 },
  cardTitle: { color: '#1c2930', fontWeight: '700', fontSize: 26, textAlign: 'center', marginTop: 10, marginBottom: 23 },
  details: { borderWidth: 1, borderColor: '#e9ecee', borderRadius: 15, padding: 18, gap: 16 },
  detail: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 },
  detailLabel: { fontSize: 12, color: '#7b858d', flexShrink: 1 },
  detailValue: { fontSize: 12, color: '#45515a', textAlign: 'right', flex: 1, lineHeight: 18 },
  strong: { fontWeight: '700', color: '#26343c' },
  divider: { height: 1, backgroundColor: '#edf0f2' },
  reference: { fontSize: 10, color: '#8b9499', marginTop: 16, lineHeight: 16 },
  expiry: { fontSize: 11, color: '#8d754c', lineHeight: 17, marginTop: 9, marginBottom: 8 },
  primary: { backgroundColor: '#e52032', minHeight: 51, borderRadius: 12, flexDirection: 'row', gap: 9, alignItems: 'center', justifyContent: 'center', padding: 14, marginTop: 18 },
  primaryText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  disabled: { opacity: 0.4 },
  secondary: { minHeight: 46, alignItems: 'center', justifyContent: 'center', marginTop: 7 },
  secondaryText: { color: '#69767f', fontSize: 12, fontWeight: '600' },
  demoNote: { color: '#90989d', fontSize: 10, textAlign: 'center', marginTop: 17, lineHeight: 16 },
  bioErrorBox: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: '#fff0f1', borderRadius: 10, padding: 12, marginTop: 10, marginBottom: 4 },
  bioErrorText: { fontSize: 11, color: '#c8242f', lineHeight: 17, flex: 1 },
  bioShield: { flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center', marginTop: 14, marginBottom: 4 },
  bioShieldText: { fontSize: 10, color: '#8b9499', fontWeight: '500' },
});
