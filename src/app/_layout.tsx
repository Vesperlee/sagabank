import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BankProvider } from '../context/BankContext';
import { ChatProvider } from '../context/ChatContext';
import { BiometricProvider } from '../context/BiometricContext';

export default function RootLayout() {
  return <SafeAreaProvider><BankProvider><ChatProvider><BiometricProvider><StatusBar style="dark" /><Stack screenOptions={{ headerShown: false, animation: 'none' }} /></BiometricProvider></ChatProvider></BankProvider></SafeAreaProvider>;
}
