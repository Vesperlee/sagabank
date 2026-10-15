import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useBiometric, type BiometricAuthResult } from '../context/BiometricContext';
import type { GatewayDraft } from '../lib/biometric/protocol';
import { startCamera, stopCamera, type CameraResult } from '../lib/biometric/webCamera';

/**
 * Biometric challenge modal.
 *
 * Shows a Face ID verification screen before any critical action (transfer,
 * card change) can proceed.  The modal:
 *
 *   1. Displays the action being authorised (e.g. "Transfer SGD 500.00").
 *   2. Triggers the biometric challenge-response cycle.
 *   3. Shows the cryptographic flow: challenge → Face ID → private key →
 *      signature → verification.
 *   4. Returns the result to the caller via `onResult`.
 */

export type BiometricChallengeModalProps = {
  visible: boolean;
  /** Human-readable description of the action being authorised. */
  actionLabel: string;
  /** The exact draft being authorised; the server binds the challenge to it. */
  draft: GatewayDraft | null;
  /** Called with the biometric auth result when the cycle completes. */
  onResult: (result: BiometricAuthResult) => void;
  /** Called when the user dismisses the modal (cancel). */
  onClose: () => void;
};

// Web has no Face ID hardware: 'camera' turns on the webcam first (a demo face
// check, no recognition), and the request is signed as soon as it is on.
// 'cameraFailed' is shown when the camera is blocked or missing (fail closed).
const IS_WEB = Platform.OS === 'web';
type Stage = 'camera' | 'cameraFailed' | 'scanning' | 'success' | 'failed';
const INITIAL_STAGE: Stage = IS_WEB ? 'camera' : 'scanning';
/** Web: how long the camera "scans" before signing (presentation only; no recognition runs). */
export const WEB_FACE_SCAN_MS = 5000;

type StatusStep = { label: string; done: boolean; active: boolean };

const INITIAL_STEPS: StatusStep[] = [
  { label: 'Challenge issued for this transaction', done: false, active: false },
  { label: IS_WEB ? 'Face check: camera on' : 'Biometric verification', done: false, active: false },
  { label: 'Challenge signed on this device', done: false, active: false },
  { label: 'Signature verified by the bank', done: false, active: false },
  { label: 'Single-use receipt issued', done: false, active: false },
];

export default function BiometricChallengeModal({ visible, actionLabel, draft, onResult, onClose }: BiometricChallengeModalProps) {
  const { height, width } = useWindowDimensions();
  const { authenticate, mode } = useBiometric();
  const [stage, setStage] = useState<Stage>(INITIAL_STAGE);
  const [result, setResult] = useState<BiometricAuthResult | null>(null);
  const [statusSteps, setStatusSteps] = useState<StatusStep[]>(INITIAL_STEPS);
  const ranRef = useRef(false);
  // Web camera: the live stream (ref for cleanup, state for the preview).
  const streamRef = useRef<MediaStream | null>(null);
  const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState('');
  const turnCameraOff = useCallback(() => {
    stopCamera(streamRef.current);
    streamRef.current = null;
    setPreviewStream(null);
  }, []);

  const runBiometricCycle = useCallback(async () => {
    // Animate the status steps for visual feedback of the crypto flow.
    const steps = [...INITIAL_STEPS];

    // Step 1: Challenge generated
    steps[0] = { ...steps[0], active: true };
    setStatusSteps([...steps]);
    await delay(300);
    steps[0] = { ...steps[0], active: false, done: true };
    setStatusSteps([...steps]);

    // Step 2: Face ID verification (this is where the biometric gate happens)
    steps[1] = { ...steps[1], active: true };
    setStatusSteps([...steps]);

    // Run the actual biometric authentication.
    // On native this triggers the real Face ID / fingerprint scanner.
    // On web the authenticate function resolves after the user interacts.
    // Fail closed: no draft means nothing to sign.
    // Web: hold on the camera preview for a few seconds so the face check
    // reads as a scan.  The challenge is requested after this, so the wait
    // doesn't use up its lifetime.
    if (IS_WEB) await delay(WEB_FACE_SCAN_MS);
    const authResult: BiometricAuthResult = draft
      ? await authenticate(actionLabel, draft)
      : { success: false, reason: 'Nothing to verify. Nothing was changed.', receipt: null, mock: false };

    steps[1] = { ...steps[1], active: false, done: authResult.success };
    setStatusSteps([...steps]);

    if (!authResult.success) {
      // Face ID failed — no private key can be derived.
      setResult(authResult);
      setStage('failed');
      // Give the user time to see the failure before returning.
      setTimeout(() => {
        onResult(authResult);
      }, 2500);
      return;
    }

    // Step 3: Private key derived (only after Face ID passes)
    steps[2] = { ...steps[2], active: true };
    setStatusSteps([...steps]);
    await delay(300);
    steps[2] = { ...steps[2], active: false, done: true };
    setStatusSteps([...steps]);

    // Step 4: Signature created (private key + challenge)
    steps[3] = { ...steps[3], active: true };
    setStatusSteps([...steps]);
    await delay(300);
    steps[3] = { ...steps[3], active: false, done: true };
    setStatusSteps([...steps]);

    // Step 5: Signature verified
    steps[4] = { ...steps[4], active: true };
    setStatusSteps([...steps]);
    await delay(300);
    steps[4] = { ...steps[4], active: false, done: authResult.success };
    setStatusSteps([...steps]);

    setResult(authResult);
    setStage('success');

    // Auto-close after showing success.
    setTimeout(() => {
      onResult(authResult);
    }, 1200);
  }, [authenticate, actionLabel, draft, onResult]);

  // Web: once the browser grants a live camera, sign at once; the camera goes
  // off when signing ends.  A blocked or missing camera signs nothing.
  const onCamera = useCallback((camera: CameraResult) => {
    if (!camera.ok) {
      ranRef.current = false;
      setCameraError(camera.message);
      setStage('cameraFailed');
      return;
    }
    if (!ranRef.current) { stopCamera(camera.stream); return; } // closed while the browser was asking
    streamRef.current = camera.stream;
    setPreviewStream(camera.stream);
    setStage('scanning');
    void runBiometricCycle().finally(turnCameraOff);
  }, [runBiometricCycle, turnCameraOff]);

  // Native: run the cycle when the modal becomes visible (the system Face ID
  // prompt is the gate).  Web: ask for the camera first.
  useEffect(() => {
    if (!visible || ranRef.current) return;
    ranRef.current = true;
    if (IS_WEB) void startCamera().then(onCamera);
    else void Promise.resolve().then(runBiometricCycle);
  }, [visible, runBiometricCycle, onCamera]);

  const retryCamera = () => {
    if (ranRef.current) return;
    ranRef.current = true;
    setStage('camera');
    void startCamera().then(onCamera);
  };

  // The camera never outlives the modal.
  useEffect(() => () => { stopCamera(streamRef.current); streamRef.current = null; }, []);

  // Reset state when modal is hidden.
  useEffect(() => {
    if (!visible) {
      ranRef.current = false;
      stopCamera(streamRef.current);
      streamRef.current = null;
      // Defer state resets to avoid synchronous setState in effect body.
      requestAnimationFrame(() => {
        setStage(INITIAL_STAGE);
        setResult(null);
        setStatusSteps(INITIAL_STEPS);
        setPreviewStream(null);
        setCameraError('');
      });
    }
  }, [visible]);

  const close = () => {
    if (stage === 'scanning') return; // Can't cancel mid-scan
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <SafeAreaProvider style={styles.frame}>
        <SafeAreaView style={styles.safeArea}>
          <View style={[styles.overlay, width < 600 && styles.compactOverlay]}>
            <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityRole="button" accessibilityLabel="Dismiss biometric verification" />
            <View style={[styles.modal, { maxHeight: height * 0.92 }]} accessibilityViewIsModal>
              {/* Header */}
              <View style={styles.header}>
                <View style={styles.headerHeading}>
                  <View style={[styles.headerIcon, stage === 'failed' ? styles.headerIconError : stage === 'success' ? styles.headerIconSuccess : null]}>
                    <Ionicons name={stage === 'failed' ? 'alert-circle-outline' : stage === 'success' ? 'checkmark-circle-outline' : 'scan-outline'} size={24} color={stage === 'failed' ? '#e52032' : stage === 'success' ? '#28886a' : '#e52032'} />
                  </View>
                  <View style={styles.flex}>
                    <View style={styles.eyebrowRow}>
                      <Text style={styles.eyebrow}>BIOMETRIC VERIFICATION</Text>
                      {(mode === 'mock' || result?.mock) && (
                        <View style={styles.mockBadge} accessibilityLabel="Mock biometric: demo software key, not hardware">
                          <Text style={styles.mockBadgeText}>MOCK</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.headerTitle}>
                      {stage === 'success' ? 'Face ID verified' : stage === 'failed' ? 'Verification failed' : 'Verify Face ID'}
                    </Text>
                  </View>
                </View>
                {stage !== 'scanning' && (
                  <Pressable onPress={close} style={styles.close} accessibilityRole="button" accessibilityLabel="Close biometric verification">
                    <Ionicons name="close" size={21} color="#778087" />
                  </Pressable>
                )}
              </View>

              {/* Content */}
              <View style={styles.content}>
                {/* Action label */}
                <View style={styles.actionCard}>
                  <Ionicons name="lock-closed-outline" size={18} color="#778087" />
                  <Text style={styles.actionText}>{actionLabel}</Text>
                </View>

                {/* Web: waiting for the browser's camera permission */}
                {stage === 'camera' && (
                  <View style={styles.scanContainer}>
                    <View style={styles.scanHalo}>
                      <View style={styles.scanCircle}>
                        <Ionicons name="videocam-outline" size={46} color="#e52032" />
                      </View>
                    </View>
                    <Text style={styles.scanTitle}>Turning on your camera…</Text>
                    <Text style={styles.scanSubtitle}>Allow camera access when your browser asks, to verify your face for this request.</Text>
                    <Text style={styles.demoCameraNote}>Demo face check: camera only, no face recognition. No images are saved or sent.</Text>
                    <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Cancel verification" style={styles.cancelLink}>
                      <Text style={styles.cancelText}>Cancel</Text>
                    </Pressable>
                  </View>
                )}

                {/* Web: the camera could not be turned on (fail closed) */}
                {stage === 'cameraFailed' && (
                  <View style={styles.scanContainer}>
                    <View style={styles.failHalo}>
                      <View style={styles.failCircle}>
                        <Ionicons name="videocam-off-outline" size={36} color="#ffffff" />
                      </View>
                    </View>
                    <Text style={styles.failTitle}>Camera not available</Text>
                    <Text style={styles.failSubtitle}>{cameraError}</Text>
                    <Pressable onPress={retryCamera} accessibilityRole="button" accessibilityLabel="Try the camera again"
                      style={({ pressed }) => [styles.confirmButton, pressed && styles.confirmPressed]}>
                      <Ionicons name="videocam-outline" size={17} color="#ffffff" />
                      <Text style={styles.confirmText}>Try again</Text>
                    </Pressable>
                    <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Cancel verification" style={styles.cancelLink}>
                      <Text style={styles.cancelText}>Cancel</Text>
                    </Pressable>
                  </View>
                )}

                {/* Web: live preview while the request is signed */}
                {stage === 'scanning' && previewStream && (
                  <View style={styles.scanContainer}>
                    <View style={styles.previewFrame}>
                      {React.createElement('video', {
                        ref: (el: HTMLVideoElement | null) => { if (el && el.srcObject !== previewStream) el.srcObject = previewStream; },
                        autoPlay: true, muted: true, playsInline: true,
                        'aria-label': 'Your camera preview',
                        style: { width: '100%', height: '100%', objectFit: 'cover', transform: 'scaleX(-1)' },
                      })}
                    </View>
                    <Text style={styles.scanTitle}>Scanning your face…</Text>
                    <Text style={styles.scanSubtitle}>Keep your face in the frame.</Text>
                    <Text style={styles.demoCameraNote}>Demo face check: camera only, no face recognition. No images are saved or sent.</Text>
                  </View>
                )}

                {/* Face ID animation (native: the system prompt is shown over it) */}
                {stage === 'scanning' && !previewStream && (
                  <View style={styles.scanContainer}>
                    <View style={styles.scanHalo}>
                      <View style={styles.scanCircle}>
                        <Ionicons name="scan" size={48} color="#e52032" />
                      </View>
                    </View>
                    <Text style={styles.scanTitle}>Scanning your face…</Text>
                    <Text style={styles.scanSubtitle}>Look at the front camera to verify your identity.</Text>
                  </View>
                )}

                {stage === 'success' && (
                  <View style={styles.scanContainer}>
                    <View style={styles.successHalo}>
                      <View style={styles.successCircle}>
                        <Ionicons name="checkmark" size={42} color="#ffffff" />
                      </View>
                    </View>
                    <Text style={styles.successTitle}>Identity verified</Text>
                    <Text style={styles.scanSubtitle}>Your signature has been verified. Proceeding with the transfer.</Text>
                  </View>
                )}

                {stage === 'failed' && (
                  <View style={styles.scanContainer}>
                    <View style={styles.failHalo}>
                      <View style={styles.failCircle}>
                        <Ionicons name="close" size={38} color="#ffffff" />
                      </View>
                    </View>
                    <Text style={styles.failTitle}>Verification denied</Text>
                    <Text style={styles.failSubtitle}>{result?.reason ?? 'Face ID verification failed. The transfer has been denied.'}</Text>
                  </View>
                )}

                {/* Crypto flow steps */}
                <View style={styles.stepsContainer}>
                  <Text style={styles.stepsLabel}>CRYPTOGRAPHIC VERIFICATION FLOW</Text>
                  {statusSteps.map((step, index) => (
                    <View key={index} style={styles.stepRow}>
                      <View style={styles.stepIndicator}>
                        {step.done ? (
                          <Ionicons name="checkmark-circle" size={18} color="#28886a" />
                        ) : step.active ? (
                          <ActivityIndicator size="small" color="#e52032" />
                        ) : (
                          <View style={styles.stepPending} />
                        )}
                      </View>
                      <Text style={[styles.stepText, step.done && styles.stepDone, step.active && styles.stepActive]}>{step.label}</Text>
                    </View>
                  ))}
                </View>

                {/* Receipt details (no secrets: the receipt only references a draft hash) */}
                {result?.receipt && (
                  <View style={styles.cryptoDetails}>
                    <View style={styles.cryptoRow}>
                      <Text style={styles.cryptoLabel}>Draft hash</Text>
                      <Text style={styles.cryptoValueMono} numberOfLines={1}>{result.receipt.draftHash.slice(0, 24)}…</Text>
                    </View>
                    <View style={styles.cryptoRow}>
                      <Text style={styles.cryptoLabel}>Signer</Text>
                      <Text style={styles.cryptoValue}>{result.receipt.signerKind === 'keystore' ? 'Device hardware key' : 'MOCK software key (demo)'}</Text>
                    </View>
                  </View>
                )}

                <Text style={styles.securityNote}>
                  <Ionicons name="shield-checkmark-outline" size={12} color="#90989d" />  Your fingerprint or face unlocks a signing key that never leaves this device. The bank checks the signature against this exact transaction before anything changes.
                </Text>
              </View>
            </View>
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const styles = StyleSheet.create({
  frame: { flex: 1, backgroundColor: 'rgba(15, 25, 33, 0.55)' },
  safeArea: { flex: 1 },
  overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  compactOverlay: { padding: 14 },
  modal: { width: '100%', maxWidth: 500, flexShrink: 1, backgroundColor: '#ffffff', borderRadius: 24, overflow: 'hidden', shadowColor: '#14242e', shadowOpacity: 0.2, shadowRadius: 30, elevation: 20 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 22, borderBottomColor: '#eef0f2', borderBottomWidth: 1 },
  headerHeading: { flexDirection: 'row', gap: 12, alignItems: 'center', flex: 1 },
  headerIcon: { height: 43, width: 43, borderRadius: 14, backgroundColor: '#fff0f1', alignItems: 'center', justifyContent: 'center' },
  headerIconSuccess: { backgroundColor: '#edf7f1' },
  headerIconError: { backgroundColor: '#fff0f1' },
  flex: { flex: 1 },
  eyebrow: { color: '#8b9499', fontSize: 9, fontWeight: '700', letterSpacing: 1.5, marginBottom: 5 },
  eyebrowRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mockBadge: { marginBottom: 5, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, backgroundColor: '#fff4d6', borderWidth: 1, borderColor: '#e0b44a' },
  mockBadgeText: { color: '#8a6100', fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  headerTitle: { color: '#1c2930', fontSize: 18, fontWeight: '700' },
  close: { height: 38, width: 38, borderRadius: 19, backgroundColor: '#f5f6f7', alignItems: 'center', justifyContent: 'center' },
  content: { padding: 24 },
  actionCard: { flexDirection: 'row', gap: 10, alignItems: 'center', backgroundColor: '#f7f8fa', borderRadius: 12, padding: 14, marginBottom: 28 },
  actionText: { fontSize: 13, fontWeight: '600', color: '#28343c', flex: 1 },
  scanContainer: { alignItems: 'center', marginBottom: 28 },
  scanHalo: { height: 120, width: 120, borderRadius: 60, backgroundColor: '#fff0f1', justifyContent: 'center', alignItems: 'center', marginBottom: 18 },
  scanCircle: { height: 80, width: 80, borderRadius: 40, backgroundColor: '#ffffff', justifyContent: 'center', alignItems: 'center', shadowColor: '#e52032', shadowOpacity: 0.15, shadowRadius: 12, elevation: 6 },
  scanTitle: { fontSize: 17, fontWeight: '700', color: '#1c2930', marginBottom: 6 },
  scanSubtitle: { fontSize: 12, color: '#7b858d', textAlign: 'center', lineHeight: 18, paddingHorizontal: 20 },
  confirmButton: { marginTop: 18, backgroundColor: '#e52032', borderRadius: 12, minHeight: 46, paddingHorizontal: 22, flexDirection: 'row', alignItems: 'center', gap: 8 },
  confirmPressed: { opacity: 0.85 },
  confirmText: { fontSize: 13, fontWeight: '700', color: '#ffffff' },
  cancelLink: { paddingTop: 12, paddingHorizontal: 12 },
  demoCameraNote: { fontSize: 10, color: '#8b9499', textAlign: 'center', lineHeight: 15, paddingHorizontal: 24, marginTop: 8 },
  previewFrame: { width: 220, height: 165, borderRadius: 16, overflow: 'hidden', backgroundColor: '#1c2930', marginBottom: 16, borderWidth: 3, borderColor: '#e52032' },
  cancelText: { fontSize: 12, fontWeight: '600', color: '#727e87' },
  successHalo: { height: 120, width: 120, borderRadius: 60, backgroundColor: '#edf7f1', justifyContent: 'center', alignItems: 'center', marginBottom: 18 },
  successCircle: { height: 80, width: 80, borderRadius: 40, backgroundColor: '#28886a', justifyContent: 'center', alignItems: 'center' },
  successTitle: { fontSize: 17, fontWeight: '700', color: '#1c2930', marginBottom: 6 },
  failHalo: { height: 120, width: 120, borderRadius: 60, backgroundColor: '#fff0f1', justifyContent: 'center', alignItems: 'center', marginBottom: 18 },
  failCircle: { height: 80, width: 80, borderRadius: 40, backgroundColor: '#e52032', justifyContent: 'center', alignItems: 'center' },
  failTitle: { fontSize: 17, fontWeight: '700', color: '#e52032', marginBottom: 6 },
  failSubtitle: { fontSize: 12, color: '#7b858d', textAlign: 'center', lineHeight: 18, paddingHorizontal: 20 },
  stepsContainer: { backgroundColor: '#f7f8fa', borderRadius: 14, padding: 16, marginBottom: 20 },
  stepsLabel: { fontSize: 8, fontWeight: '700', letterSpacing: 1.3, color: '#9ba3a8', marginBottom: 14 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 28 },
  stepIndicator: { width: 20, height: 20, justifyContent: 'center', alignItems: 'center' },
  stepPending: { width: 10, height: 10, borderRadius: 5, borderWidth: 1.5, borderColor: '#d5dadd' },
  stepText: { fontSize: 12, color: '#7b858d', fontWeight: '500' },
  stepDone: { color: '#28886a', fontWeight: '600' },
  stepActive: { color: '#e52032', fontWeight: '600' },
  cryptoDetails: { borderWidth: 1, borderColor: '#e9ecee', borderRadius: 12, padding: 14, marginBottom: 20, gap: 10 },
  cryptoRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  cryptoLabel: { fontSize: 10, fontWeight: '600', color: '#8b9499', letterSpacing: 0.5 },
  cryptoValue: { fontSize: 10, color: '#45515a', textAlign: 'right', flex: 1 },
  cryptoValueMono: { fontSize: 9, color: '#55606a', textAlign: 'right', flex: 1, fontFamily: 'monospace' },
  securityNote: { fontSize: 10, color: '#90989d', lineHeight: 16, textAlign: 'center' },
});
