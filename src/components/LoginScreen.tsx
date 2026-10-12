/**
 * Login screen.
 *
 * Two paths:
 *   1. User ID + password form — sent to the auth server for identity check,
 *      passkey verification, and rate limiting.
 *   2. Fingerprint biometric login — the server issues a challenge, the device
 *      signs it with its private key after the fingerprint scanner passes,
 *      and the server verifies the signature against the enrolled public key.
 *
 * After successful login, the session token and userId are available through
 * AuthContext.  Every subsequent critical action (transfer, card change) goes
 * through the biometric transaction gateway, which binds its challenges to the
 * SAME userId that was verified here.
 */
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useAuth } from '../context/AuthContext';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

const C = { red: '#e52032', ink: '#1c2930', muted: '#78828a', border: '#eceef0', bg: '#f7f8fa', pink: '#fff0f1', green: '#278368' };

function Logo() {
  return (
    <View style={s.logo}>
      <View style={s.brandMark}>
        <Ionicons name="add" color="white" size={33} />
      </View>
      <Text style={s.brandName}>DPS</Text>
      <View style={s.brandDivider} />
      <Text style={s.digi}>digibank</Text>
    </View>
  );
}

export default function LoginScreen() {
  const { login, loginWithFingerprint, enrollBiometric } = useAuth();
  const insets = useSafeAreaInsets();
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [bioLoading, setBioLoading] = useState(false);
  const [bioEnrolled, setBioEnrolled] = useState(false);

  const handlePasswordLogin = useCallback(async () => {
    if (!userId.trim() || !password) {
      setError('Please enter your user ID and password.');
      return;
    }
    setLoading(true);
    setError(null);
    const result = await login(userId.trim(), password);
    setLoading(false);
    if (!result.ok) {
      setError(result.error ?? 'Login failed. Please try again.');
    }
    // On success, AuthContext updates status and the auth gate in _layout.tsx
    // will redirect to the banking app.
  }, [userId, password, login]);

  const handleFingerprintLogin = useCallback(async () => {
    if (!userId.trim()) {
      setError('Please enter your user ID first.');
      return;
    }
    setBioLoading(true);
    setError(null);
    const result = await loginWithFingerprint(userId.trim());
    setBioLoading(false);
    if (!result.ok) {
      setError(result.error ?? 'Fingerprint login failed. Please try again.');
    }
  }, [userId, loginWithFingerprint]);

  const handleEnrollBiometric = useCallback(async () => {
    setBioLoading(true);
    setError(null);
    const result = await enrollBiometric();
    setBioLoading(false);
    if (result.ok) {
      setBioEnrolled(true);
      setError(null);
    } else {
      setError(result.error ?? 'Could not enroll fingerprint login. Please try again.');
    }
  }, [enrollBiometric]);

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
          {/* Brand */}
          <View style={s.brandRow}>
            <Logo />
          </View>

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
            <Text style={s.heroLabel}>SECURE DIGITAL BANKING</Text>
            <Text style={s.heroTitle}>Sign in to your account</Text>
            <Text style={s.heroSubtitle}>
              Your identity is verified by the bank's authentication server. Every
              transfer and card change requires a second biometric check.
            </Text>
          </LinearGradient>

          {/* Login form */}
          <View style={s.formCard}>
            {/* User ID */}
            <Text style={s.label}>USER ID</Text>
            <View style={s.inputWrap}>
              <Ionicons name="person-outline" size={20} color={C.muted} />
              <TextInput
                accessibilityLabel="User ID"
                placeholder="Enter your user ID"
                placeholderTextColor={C.muted}
                value={userId}
                onChangeText={setUserId}
                autoCapitalize="none"
                autoCorrect={false}
                style={s.input}
                returnKeyType="next"
              />
            </View>

            {/* Password */}
            <Text style={[s.label, { marginTop: 20 }]}>PASSWORD</Text>
            <View style={s.inputWrap}>
              <Ionicons name="lock-closed-outline" size={20} color={C.muted} />
              <TextInput
                accessibilityLabel="Password"
                placeholder="Enter your password"
                placeholderTextColor={C.muted}
                value={password}
                onChangeText={setPassword}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                style={s.input}
                returnKeyType="go"
                onSubmitEditing={handlePasswordLogin}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                onPress={() => setShowPassword(v => !v)}
                style={s.eyeButton}
              >
                <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={20} color={C.muted} />
              </Pressable>
            </View>

            {/* Error message */}
            {error && (
              <View style={s.errorBox}>
                <Ionicons name="alert-circle-outline" size={16} color={C.red} />
                <Text style={s.errorText}>{error}</Text>
              </View>
            )}

            {/* Login button */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Log in with password"
              onPress={handlePasswordLogin}
              disabled={loading}
              style={({ pressed }) => [s.loginButton, pressed && { opacity: 0.85 }]}
            >
              {loading ? (
                <ActivityIndicator color="white" size="small" />
              ) : (
                <>
                  <Ionicons name="log-in-outline" size={20} color="white" />
                  <Text style={s.loginButtonText}>Log in</Text>
                </>
              )}
            </Pressable>

            {/* Divider */}
            <View style={s.divider}>
              <View style={s.dividerLine} />
              <Text style={s.dividerText}>OR</Text>
              <View style={s.dividerLine} />
            </View>

            {/* Fingerprint login */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Log in with fingerprint"
              onPress={handleFingerprintLogin}
              disabled={bioLoading}
              style={({ pressed }) => [s.fingerprintButton, pressed && { opacity: 0.85 }]}
            >
              {bioLoading ? (
                <ActivityIndicator color={C.red} size="small" />
              ) : (
                <>
                  <Ionicons name="finger-print-outline" size={22} color={C.red} />
                  <Text style={s.fingerprintText}>Log in with Fingerprint</Text>
                </>
              )}
            </Pressable>

            {/* Enroll biometric (after password login) */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Enable fingerprint login"
              onPress={handleEnrollBiometric}
              disabled={bioLoading}
              style={s.enrollLink}
            >
              <Ionicons name="finger-print" size={14} color={C.muted} />
              <Text style={s.enrollText}>
                {bioEnrolled ? 'Fingerprint login enabled' : 'Enable fingerprint login'}
              </Text>
            </Pressable>
          </View>

          {/* Security note */}
          <View style={s.securityNote}>
            <Ionicons name="shield-checkmark-outline" size={14} color="#a0a8ae" />
            <Text style={s.securityText}>
              Your password and fingerprint are verified by the bank's authentication
              server with rate limiting. All transactions require a separate Face ID
              verification and a cryptographic signature bound to your session.
            </Text>
          </View>

          {/* Demo hint */}
          <View style={s.demoHint}>
            <Text style={s.demoHintText}>
              Demo: user ID <Text style={s.demoBold}>demo-user</Text>, password{' '}
              <Text style={s.demoBold}>demo1234</Text>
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
  brandRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 28 },
  logo: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  brandMark: { width: 32, height: 32, backgroundColor: C.red, borderRadius: 8, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '45deg' }], marginRight: 5 },
  brandName: { fontSize: 28, fontWeight: '800', letterSpacing: -1.2, color: C.ink },
  brandDivider: { width: 1, height: 21, backgroundColor: '#dce0e3', marginHorizontal: 5 },
  digi: { fontSize: 19, color: '#525d66', letterSpacing: -0.7 },
  heroCard: { width: '100%', maxWidth: 460, borderRadius: 16, padding: 27, overflow: 'hidden', marginBottom: 24 },
  heroCircle: { position: 'absolute', height: 480, width: 480, borderRadius: 240, backgroundColor: 'rgba(255,255,255,0.055)', top: -160, right: -230 },
  heroCircleTwo: { position: 'absolute', height: 380, width: 380, borderRadius: 190, backgroundColor: 'rgba(255,255,255,0.045)', bottom: -290, left: 40 },
  heroIcon: { width: 29, height: 29, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.13)', alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  heroLabel: { color: '#ffe8eb', fontSize: 9, fontWeight: '700', letterSpacing: 1.5, marginBottom: 8 },
  heroTitle: { color: '#fff', fontSize: 24, fontWeight: '700', letterSpacing: -0.8, marginBottom: 10 },
  heroSubtitle: { color: '#ffcbd1', fontSize: 12, lineHeight: 19 },
  formCard: { width: '100%', maxWidth: 460, backgroundColor: '#fff', borderRadius: 16, borderWidth: 1, borderColor: '#eaedf0', padding: 26 },
  label: { fontSize: 9, fontWeight: '700', letterSpacing: 1.4, color: '#9ba3a8', marginBottom: 10 },
  inputWrap: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, backgroundColor: C.bg, borderWidth: 1, borderColor: C.border, borderRadius: 12 },
  input: { flex: 1, paddingVertical: 15, fontSize: 14, color: C.ink },
  eyeButton: { width: 36, height: 36, justifyContent: 'center', alignItems: 'center' },
  errorBox: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: C.pink, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, marginTop: 16 },
  errorText: { flex: 1, fontSize: 12, color: C.red, lineHeight: 18 },
  loginButton: { flexDirection: 'row', gap: 10, height: 50, backgroundColor: C.red, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 22 },
  loginButtonText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  divider: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 24, marginBottom: 24 },
  dividerLine: { flex: 1, height: 1, backgroundColor: C.border },
  dividerText: { fontSize: 10, color: C.muted, fontWeight: '600', letterSpacing: 1 },
  fingerprintButton: { flexDirection: 'row', gap: 10, height: 50, borderWidth: 1.5, borderColor: '#f7dfe2', backgroundColor: '#fff4f5', borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  fingerprintText: { color: C.red, fontSize: 14, fontWeight: '600' },
  enrollLink: { flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center', marginTop: 16, minHeight: 28 },
  enrollText: { fontSize: 12, color: C.muted, fontWeight: '500' },
  securityNote: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', marginTop: 24, paddingHorizontal: 8 },
  securityText: { flex: 1, fontSize: 10, color: '#a1a8ae', lineHeight: 16 },
  demoHint: { marginTop: 16, backgroundColor: '#f7f8fa', borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10 },
  demoHintText: { fontSize: 11, color: C.muted, textAlign: 'center' },
  demoBold: { fontWeight: '700', color: C.ink },
});
