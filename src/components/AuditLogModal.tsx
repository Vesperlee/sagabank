import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { fetchAuditLogs, type AuditLogEntry } from '../lib/conversationAuditClient';

/**
 * Web log viewer for the conversation audit trail (Settings, "(Admin show logs)").
 * Shows the signed-in user's recent entries, one card per auditId: what was
 * asked, the planner's draft, the validator's checks and the user's decision.
 * Read-only; the entries are already redacted on the server.
 */

type Props = { onClose: () => void };
type Group = { auditId: string; entries: AuditLogEntry[] };
type Tone = 'green' | 'red' | 'amber' | 'grey';

const LIMIT = 200;
const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });
const RESULT_LABELS: Record<string, [string, Tone]> = {
  awaiting_approval: ['Awaiting approval', 'amber'],
  refused: ['Refused by validator', 'red'],
  already_applied: ['Already applied', 'grey'],
  rejected_by_checks: ['Failed app checks', 'red'],
  invalid_planner_output: ['Invalid planner output', 'red'],
  timed_out: ['Timed out', 'grey'],
};
const TONES: Record<Tone, { bg: string; fg: string }> = {
  green: { bg: '#e8f5ef', fg: '#278368' },
  red: { bg: '#fff0f1', fg: '#b32c3c' },
  amber: { bg: '#fcf3e8', fg: '#9a6a2c' },
  grey: { bg: '#f0f2f4', fg: '#56626b' },
};

/** Entries grouped by auditId: newest request first, each group oldest entry first. */
function groupEntries(entries: AuditLogEntry[]): Group[] {
  const groups = new Map<string, AuditLogEntry[]>();
  for (const entry of entries) groups.set(entry.auditId, [...(groups.get(entry.auditId) ?? []), entry]);
  return [...groups].map(([auditId, list]) => ({ auditId, entries: [...list].sort((a, b) => a.timestamp.localeCompare(b.timestamp)) }));
}

function statusOf(group: Group): [string, Tone] {
  const decision = [...group.entries].reverse().find(e => e.kind === 'approval_decision');
  if (decision) {
    if (decision.decision === 'approved') {
      return decision.status === 'completed' ? ['Approved · completed', 'green'] : decision.status === 'expired' ? ['Approved · expired', 'grey'] : ['Approved · failed', 'red'];
    }
    return decision.decision === 'rejected' ? ['Rejected by user', 'red'] : ['Expired', 'grey'];
  }
  if (group.entries.some(e => e.kind === 'blocked_input')) return ['Blocked', 'red'];
  const request = group.entries.find(e => e.kind === 'critical_action');
  return RESULT_LABELS[request?.result ?? ''] ?? [request?.result ?? 'Unknown', 'grey'];
}

function when(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? timestamp : date.toLocaleString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function show(value: unknown): string {
  if (value === null || value === undefined) return '—';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function Row({ label, value }: { label: string; value: unknown }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text selectable style={styles.rowValue}>{show(value)}</Text>
    </View>
  );
}

function Fields({ value }: { value: unknown }) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return <Text selectable style={styles.rowValue}>{show(value)}</Text>;
  return <View style={styles.fields}>{Object.entries(value).map(([k, v]) => <Row key={k} label={k} value={v} />)}</View>;
}

function EntryDetails({ entry }: { entry: AuditLogEntry }) {
  if (entry.kind === 'approval_decision') {
    return (
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>User decision · {when(entry.timestamp)}</Text>
        <Row label="Decision" value={entry.decision} />
        <Row label="Result" value={entry.status} />
      </View>
    );
  }
  return (
    <>
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Request · {when(entry.timestamp)}</Text>
        <Row label={entry.inputMode === 'voice' ? 'Said (transcript)' : 'Typed'} value={entry.rawText} />
        <Row label="Session" value={entry.sessionId} />
      </View>
      {entry.kind === 'blocked_input' ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Blocked</Text>
          <Row label="Layer" value={entry.layer} />
          <Row label="Reason" value={entry.reason} />
          {!!entry.patterns?.length && <Row label="Patterns" value={entry.patterns.join(', ')} />}
        </View>
      ) : (
        <>
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Planner draft · {entry.plannerDraft?.tool ?? '—'}</Text>
            <Fields value={entry.plannerDraft?.arguments} />
          </View>
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Validator</Text>
            {entry.validator ? (
              <>
                <Row label="Verdict" value={entry.validator.verdict} />
                <Row label="Outcome" value={entry.validator.outcome} />
                {entry.validator.fieldChecks.map(check => (
                  <View key={check.field} style={styles.check}>
                    <Ionicons name={check.match ? 'checkmark-circle' : 'alert-circle'} size={16} color={check.match ? '#278368' : '#b32c3c'} />
                    <Text selectable style={styles.checkText}>
                      <Text style={styles.checkField}>{check.field}</Text>
                      {check.match ? `  matched: ${show(check.plannerValue)}` : `  planner ${show(check.plannerValue)} → validator ${show(check.validatorValue)}`}
                    </Text>
                  </View>
                ))}
              </>
            ) : <Text style={styles.muted}>Not reached: the draft failed the app&apos;s own checks first.</Text>}
          </View>
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Final draft</Text>
            <Fields value={entry.finalDraft} />
            <Row label="Result" value={entry.result} />
          </View>
        </>
      )}
      {!!entry.reply && <View style={styles.section}><Text style={styles.sectionTitle}>Reply shown</Text><Text selectable style={styles.rowValue}>{entry.reply}</Text></View>}
    </>
  );
}

function GroupCard({ group }: { group: Group }) {
  const [raw, setRaw] = useState(false);
  const [label, tone] = statusOf(group);
  const first = group.entries[0];
  const request = group.entries.find(e => e.kind !== 'approval_decision');
  const title = request?.kind === 'blocked_input' ? 'Blocked message' : request?.plannerDraft?.tool ?? 'Approval decision';
  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={styles.cardTitle}>{title}</Text>
          <Text style={styles.muted}>{when(first.timestamp)}{request?.inputMode ? ` · ${request.inputMode === 'voice' ? 'voice' : 'typed'}` : ''}</Text>
        </View>
        <View style={[styles.badge, { backgroundColor: TONES[tone].bg }]}><Text style={[styles.badgeText, { color: TONES[tone].fg }]}>{label}</Text></View>
      </View>
      <Text selectable style={styles.auditId}>auditId {group.auditId}</Text>
      {group.entries.map((entry, i) => <EntryDetails key={`${entry.kind}-${i}`} entry={entry} />)}
      <Pressable accessibilityRole="button" onPress={() => setRaw(v => !v)} style={styles.rawToggle}>
        <Ionicons name={raw ? 'chevron-up' : 'code-slash-outline'} size={15} color="#e52032" />
        <Text style={styles.rawToggleText}>{raw ? 'Hide raw JSON' : 'Show raw JSON'}</Text>
      </Pressable>
      {raw && <Text selectable style={styles.raw}>{JSON.stringify(group.entries, null, 2)}</Text>}
    </View>
  );
}

export default function AuditLogModal({ onClose }: Props) {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Bumped by Refresh / Retry; each value loads the log once.
  const [request, setRequest] = useState(0);

  useEffect(() => {
    let current = true;
    fetchAuditLogs(LIMIT).then(entries => {
      if (!current) return;
      setCount(entries.length);
      setGroups(groupEntries(entries));
    }, (err: unknown) => {
      if (current) setError(err instanceof Error ? err.message : 'The audit log could not be loaded.');
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [request]);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    setRequest(n => n + 1);
  }, []);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} presentationStyle="overFullScreen">
      <SafeAreaProvider style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <SafeAreaView style={styles.safeArea} pointerEvents="box-none">
          <View style={styles.frame} pointerEvents="box-none">
            <View accessibilityViewIsModal style={styles.panel}>
              <View style={styles.header}>
                <View style={styles.icon}><Ionicons name="document-text-outline" size={24} color="#e52032" /></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.title}>Audit logs</Text>
                  <Text style={styles.muted}>Admin view for reviewers</Text>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="Refresh audit logs" onPress={load} disabled={loading} style={styles.close}>
                  <Ionicons name="refresh" size={22} color={loading ? '#c3c9ce' : '#78828a'} />
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel="Close audit logs" onPress={onClose} style={styles.close}>
                  <Ionicons name="close" size={24} color="#78828a" />
                </Pressable>
              </View>
              <ScrollView contentContainerStyle={styles.content}>
                <Text style={styles.description}>
                  Every money-moving request, blocked message and approval decision for this account, newest first. Entries sharing an auditId
                  are shown together. Account numbers are masked and keys, tokens and signatures are never stored.
                </Text>
                {loading && !groups && <ActivityIndicator style={{ marginTop: 32 }} color="#e52032" />}
                {!!error && (
                  <View style={styles.errorBox}>
                    <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
                    <Pressable accessibilityRole="button" onPress={load} style={styles.retry}><Text style={styles.rawToggleText}>Retry</Text></Pressable>
                  </View>
                )}
                {groups && !groups.length && !error && <Text style={[styles.muted, { marginTop: 24, textAlign: 'center' }]}>No entries yet. Ask Saga to make a transfer to create one.</Text>}
                {groups && !!groups.length && <Text style={[styles.muted, { marginTop: 14 }]}>{count} entries in {groups.length} requests{count >= LIMIT ? ` (newest ${LIMIT} shown)` : ''}</Text>}
                {groups?.map(group => <GroupCard key={group.auditId} group={group} />)}
              </ScrollView>
            </View>
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(18,29,38,0.42)' },
  safeArea: { flex: 1 },
  frame: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16 },
  panel: { width: '100%', maxWidth: 760, maxHeight: '100%', borderRadius: 23, backgroundColor: '#fff', overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', padding: 18, gap: 10, borderBottomWidth: 1, borderBottomColor: '#eceef0' },
  icon: { height: 42, width: 42, borderRadius: 14, backgroundColor: '#fff0f1', alignItems: 'center', justifyContent: 'center' },
  title: { color: '#1c2930', fontWeight: '700', fontSize: 21 },
  close: { height: 44, width: 44, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 20, paddingBottom: 32 },
  description: { color: '#78828a', fontSize: 12, lineHeight: 20 },
  muted: { color: '#78828a', fontSize: 12 },
  card: { marginTop: 14, borderWidth: 1, borderColor: '#eceef0', borderRadius: 14, padding: 16, gap: 10 },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  cardTitle: { color: '#1c2930', fontWeight: '700', fontSize: 15 },
  badge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  auditId: { fontFamily: MONO, fontSize: 11, color: '#56626b' },
  section: { backgroundColor: '#f7f8fa', borderRadius: 10, padding: 12, gap: 6 },
  sectionTitle: { color: '#46535d', fontSize: 12, fontWeight: '700', marginBottom: 2 },
  fields: { gap: 6 },
  row: { flexDirection: 'row', gap: 12, flexWrap: 'wrap' },
  rowLabel: { width: 120, color: '#78828a', fontSize: 12 },
  rowValue: { flex: 1, minWidth: 140, color: '#1c2930', fontSize: 12, lineHeight: 18 },
  check: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
  checkText: { flex: 1, color: '#1c2930', fontSize: 12, lineHeight: 18 },
  checkField: { fontWeight: '700' },
  rawToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 32 },
  rawToggleText: { color: '#e52032', fontSize: 12, fontWeight: '600' },
  raw: { fontFamily: MONO, fontSize: 11, lineHeight: 16, color: '#1c2930', backgroundColor: '#f7f8fa', borderRadius: 10, padding: 12 },
  errorBox: { marginTop: 20, padding: 14, borderRadius: 10, backgroundColor: '#fff0f1', gap: 8 },
  error: { color: '#b32c3c', fontSize: 12, lineHeight: 18 },
  retry: { alignSelf: 'flex-start', minHeight: 32, justifyContent: 'center' },
});
