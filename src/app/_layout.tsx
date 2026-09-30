import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BankProvider } from '../context/BankContext';
import { ChatProvider } from '../context/ChatContext';

export default function RootLayout() {
  return <SafeAreaProvider><BankProvider><ChatProvider><StatusBar style="dark" /><Stack screenOptions={{ headerShown: false, animation: 'none' }} /></ChatProvider></BankProvider></SafeAreaProvider>;
}
