/**
 * Verification code screen.
 *
 * Displayed when the user's account is frozen after 3+ failed login
 * attempts.  The user must enter a 6-digit verification code sent to
 * the phone number on file.  On success, the account is unfrozen and
 * the user is logged in.
 *
 * In the demo, the code is shown on screen (simulating an SMS).  In
 * production, the code would only be sent via SMS and never returned
 * to the client.
 */
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';

const C = { red: '#e52032', ink: '#1c2930', muted: '#78828a', border: '#eceef0', bg: '#f7f8fa', pink: '#fff0f1', green: '#278368' };

export default function VerifyCodeScreen() {
  const { userId, maskedPhone, demoCode, requestCode, verifyCode, resetFrozen } = useAuth();
  const insets = useSafeAreaInsets();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);

  const handleVerify = useCallback(async () => {
    if (!userId) {
      setError('No account selected. Please go back to login.');
      return;
    }
    if (!code.trim()) {
      setError('Please enter the 6-digit verification code.');
      return;
    }
    setLoading(true);
    setError(null);
    const result = await verifyCode(userId, code.trim());
    setLoading(false);
    if (!result.ok) {
      setError(result.error ?? 'Verification failed. Please try again.');
    }
    // On success, AuthContext updates status to 'authenticated' and the
    // AuthGate redirects to the main app.
  }, [userId, code, verifyCode]);

  const handleResend = useCallback(async () => {
    if (!userId) return;
    setResendLoading(true);
    setError(null);
    const result = await requestCode(userId);
    setResendLoading(false);
    if (!result.ok) {
      setError(result.error ?? 'Could not resend code. Please try again.');
    }
  }, [userId, requestCode]);

  const handleBack = useCallback(() => {
    resetFrozen();
  }, [resetFrozen]);

  return (
    <SafeAreaView style={s.screen} edges={['top', 'left', 'right']}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={s.flex}
      >
        <ScrollView
          style={s.flex}
          contentContainerStyle={[s.content, { paddingTop: 40 + insets.top }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Back link */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back to login"
            onPress={handleBack}
            style={s.backLink}
          >
            <Ionicons name="arrow-back" size={20} color={C.muted} />
            <Text style={s.backText}>Back to login</Text>
          </Pressable>

          {/* Hero card */}
          <LinearGradient
            colors={['#cf152a', '#ee3342']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0.9 }}
            style={s.heroCard}
          >
            <View style={s.heroCircle} />
            <View style={s.heroCircleTwo} />
            <View style={s.heroIcon}>
              <Ionicons name="lock-closed-outline" color="white" size={18} />
            </View>
            <Text style={s.heroLabel}>ACCOUNT SECURED</Text>
            <Text style={s.heroTitle}>Verify your identity</Text>
            <Text style={s.heroSubtitle}>
              For your security, your account has been temporarily frozen after too many
              failed login attempts. Enter the verification code sent to your phone to
              unfreeze your account and continue.
            </Text>
          </LinearGradient>

          {/* Verification form */}
          <View style={s.formCard}>
            {/* Phone display */}
            {maskedPhone && (
              <View style={s.phoneBox}>
                <Ionicons name="phone-portrait-outline" size={18} color={C.muted} />
                <Text style={s.phoneText}>
                  Code sent to {maskedPhone}
                </Text>
              </View>
            )}

            {/* Demo code display (demo mode only) */}
            {demoCode && (
              <View style={s.demoCodeBox}>
                <Ionicons name="information-circle-outline" size={16} color={C.green} />
                <Text style={s.demoCodeText}>
                  Demo code: <Text style={s.demoCodeBold}>{demoCode}</Text>
                </Text>
              </View>
            )}

            {/* Code input */}
            <Text style={s.label}>VERIFICATION CODE</Text>
            <View style={s.inputWrap}>
              <Ionicons name="keypad-outline" size={20} color={C.muted} />
              <TextInput
                accessibilityLabel="Verification code"
                placeholder="Enter 6-digit code"
                placeholderTextColor={C.muted}
                value={code}
                onChangeText={setCode}
                keyboardType="number-pad"
                maxLength={6}
                style={s.input}
                returnKeyType="go"
                onSubmitEditing={handleVerify}
              />
            </View>

            {/* Error message */}
            {error && (
              <View style={s.errorBox}>
                <Ionicons name="alert-circle-outline" size={16} color={C.red} />
                <Text style={s.errorText}>{error}</Text>
              </View>
            )}

            {/* Verify button */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Verify code"
              onPress={handleVerify}
              disabled={loading}
              style={({ pressed }) => [s.verifyButton, pressed && { opacity: 0.85 }]}
            >
              {loading ? (
                <ActivityIndicator color="white" size="small" />
              ) : (
                <>
                  <Ionicons name="shield-checkmark-outline" size={20} color="white" />
                  <Text style={s.verifyButtonText}>Verify & Log in</Text>
                </>
              )}
            </Pressable>

            {/* Resend code */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Resend verification code"
              onPress={handleResend}
              disabled={resendLoading}
              style={s.resendLink}
            >
              {resendLoading ? (
                <ActivityIndicator color={C.muted} size="small" />
              ) : (
                <Text style={s.resendText}>Resend code</Text>
              )}
            </Pressable>
          </View>

          {/* Security note */}
          <View style={s.securityNote}>
            <Ionicons name="shield-checkmark-outline" size={14} color="#a0a8ae" />
            <Text style={s.securityText}>
              Your account was frozen after 3 unsuccessful login attempts. This is a
              security measure to protect your account. Enter the verification code sent
              to your registered phone number to unfreeze and access your account.
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fff' },
  flex: { flex: 1 },
  content: { alignItems: 'center', paddingHorizontal: 24, paddingBottom: 40 },
  backLink: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', marginBottom: 28, minHeight: 36, paddingHorizontal: 4 },
  backText: { fontSize: 14, color: C.muted, fontWeight: '500' },
  heroCard: { width: '100%', maxWidth: 460, borderRadius: 16, padding: 27, overflow: 'hidden', marginBottom: 24 },
  heroCircle: { position: 'absolute', height: 480, width: 480, borderRadius: 240, backgroundColor: 'rgba(255,255,255,0.055)', top: -160, right: -230 },
  heroCircleTwo: { position: 'absolute', height: 380, width: 380, borderRadius: 190, backgroundColor: 'rgba(255,255,255,0.045)', bottom: -290, left: 40 },
  heroIcon: { width: 29, height: 29, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.13)', alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  heroLabel: { color: '#ffe8eb', fontSize: 9, fontWeight: '700', letterSpacing: 1.5, marginBottom: 8 },
  heroTitle: { color: '#fff', fontSize: 24, fontWeight: '700', letterSpacing: -0.8, marginBottom: 10 },
  heroSubtitle: { color: '#ffcbd1', fontSize: 12, lineHeight: 19 },
  formCard: { width: '100%', maxWidth: 460, backgroundColor: '#fff', borderRadius: 16, borderWidth: 1, borderColor: '#eaedf0', padding: 26 },
  phoneBox: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: C.bg, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 16 },
  phoneText: { flex: 1, fontSize: 13, color: C.ink, fontWeight: '500' },
  demoCodeBox: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: '#e8f5e9', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 20 },
  demoCodeText: { fontSize: 13, color: '#2e7d32' },
  demoCodeBold: { fontWeight: '800', fontSize: 16 },
  label: { fontSize: 9, fontWeight: '700', letterSpacing: 1.4, color: '#9ba3a8', marginBottom: 10 },
  inputWrap: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, backgroundColor: C.bg, borderWidth: 1, borderColor: C.border, borderRadius: 12 },
  input: { flex: 1, paddingVertical: 15, fontSize: 18, fontWeight: '600', color: C.ink, letterSpacing: 4 },
  errorBox: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: C.pink, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, marginTop: 16 },
  errorText: { flex: 1, fontSize: 12, color: C.red, lineHeight: 18 },
  verifyButton: { flexDirection: 'row', gap: 10, height: 50, backgroundColor: C.red, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 22 },
  verifyButtonText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  resendLink: { alignItems: 'center', justifyContent: 'center', marginTop: 16, minHeight: 28 },
  resendText: { fontSize: 13, color: C.muted, fontWeight: '500' },
  securityNote: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', marginTop: 24, paddingHorizontal: 8 },
  securityText: { flex: 1, fontSize: 10, color: '#a1a8ae', lineHeight: 16 },
});
