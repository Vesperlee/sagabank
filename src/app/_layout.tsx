import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BankProvider } from '../context/BankContext';
import { ChatProvider } from '../context/ChatContext';
import { BiometricProvider } from '../context/BiometricContext';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { useEffect } from 'react';

/**
 * Auth gate: redirects to /login when the user is not authenticated, to
 * /verify when the account is frozen (too many failed logins), and to /
 * when they are authenticated.  Uses useSegments() so it works with
 * Expo Router.
 */
function AuthGate({ children }: { children: React.ReactNode }) {
  const { status } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (status === 'loading') return;
    const inAuthGroup = segments[0] === 'login';
    const inVerifyGroup = segments[0] === 'verify';
    if (status === 'unauthenticated' && !inAuthGroup) {
      router.replace('/login');
    } else if (status === 'frozen' && !inVerifyGroup) {
      router.replace('/verify');
    } else if (status === 'authenticated' && (inAuthGroup || inVerifyGroup)) {
      router.replace('/');
    }
  }, [status, segments, router]);

  if (status === 'loading') {
    return null; // Or a splash/loading screen
  }

  return <>{children}</>;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <AuthGate>
          <BankProvider>
            <ChatProvider>
              <BiometricProvider>
                <StatusBar style="dark" />
                <Stack screenOptions={{ headerShown: false, animation: 'none' }} />
              </BiometricProvider>
            </ChatProvider>
          </BankProvider>
        </AuthGate>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
