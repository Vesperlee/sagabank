/**
 * The device's own biometric prompt (Face ID / fingerprint) via
 * expo-local-authentication.
 *
 * Native: shows the system prompt.  Fails CLOSED: no biometric hardware,
 * nothing enrolled, a missing module or any error returns false.
 * Web: a browser has no biometric hardware, so this returns true and the
 * caller must gate the action with an explicit user tap instead (see
 * BiometricChallengeModal's confirm step and the login screen's button).
 */
import { Platform } from 'react-native';

type LocalAuthentication = {
  hasHardwareAsync(): Promise<boolean>;
  isEnrolledAsync(): Promise<boolean>;
  authenticateAsync(options: { promptMessage: string; cancelLabel?: string; fallbackLabel?: string; disableDeviceFallback?: boolean }): Promise<{ success: boolean }>;
};

export async function promptDeviceBiometric(promptMessage: string, fallbackLabel = 'Use Passcode'): Promise<boolean> {
  if (Platform.OS === 'web') return true;
  try {
    const auth = await import('expo-local-authentication' as string) as unknown as LocalAuthentication;
    if (!(await auth.hasHardwareAsync()) || !(await auth.isEnrolledAsync())) return false;
    const result = await auth.authenticateAsync({ promptMessage, cancelLabel: 'Cancel', fallbackLabel, disableDeviceFallback: false });
    return result.success === true;
  } catch {
    return false;
  }
}
