import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BankProvider } from '../context/BankContext';

export default function RootLayout() {
  return <SafeAreaProvider><BankProvider><StatusBar style="dark" /><Stack screenOptions={{ headerShown: false, animation: 'none' }} /></BankProvider></SafeAreaProvider>;
}
