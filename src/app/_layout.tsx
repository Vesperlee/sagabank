import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BankProvider } from '../context/BankContext';
import { ChatProvider } from '../context/ChatContext';
import { BiometricProvider } from '../context/BiometricContext';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { useEffect } from 'react';

/**
 * Auth gate: redirects to /login when the user is not authenticated, and
 * to / when they are.  Uses useSegments() so it works with Expo Router.
 */
function AuthGate({ children }: { children: React.ReactNode }) {
  const { status } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (status === 'loading') return;
    const inAuthGroup = segments[0] === 'login';
    if (status === 'unauthenticated' && !inAuthGroup) {
      router.replace('/login');
    } else if (status === 'authenticated' && inAuthGroup) {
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
