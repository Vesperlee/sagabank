import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BankProvider } from '../context/BankContext';
import { ChatProvider } from '../context/ChatContext';
import { BiometricProvider } from '../context/BiometricContext';
// ── TEMP_VALIDATOR: Live-test provider for the validator API key ──
import { ValidatorKeyProvider } from '../lib/validatorClient';

export default function RootLayout() {
  // ── TEMP_VALIDATOR: wrap app in ValidatorKeyProvider ──
  return <SafeAreaProvider><BankProvider><ChatProvider><BiometricProvider><ValidatorKeyProvider><StatusBar style="dark" /><Stack screenOptions={{ headerShown: false, animation: 'none' }} /></ValidatorKeyProvider></BiometricProvider></ChatProvider></BankProvider></SafeAreaProvider>;
}
