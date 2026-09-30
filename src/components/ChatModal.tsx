import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

export type ChatModalProps = {
  visible: boolean;
  onClose: () => void;
  balanceCents: number;
  onOpenTransfer: () => void;
};

type Message = {
  id: number;
  role: 'assistant' | 'user';
  text: string;
  transferAction?: boolean;
  failed?: boolean;
};

type ChatRequest = {
  messages: { role: Message['role']; content: string }[];
  balanceCents: number;
};

type FailedRequest = {
  userId: number;
  text: string;
  request: ChatRequest;
  error: string;
  needsAccessCode: boolean;
};

const suggestions = [
  'What is my balance?',
  'How do I transfer?',
  'Help me save',
];

const welcome: Message = {
  id: 0,
  role: 'assistant',
  text: 'Hi Clara! I’m your digi assistant. A little help with your everyday banking, right here.',
};

function requestHistory(messages: Message[]): ChatRequest['messages'] {
  let history = messages
    .filter((message) => message.id !== welcome.id && !message.failed)
    .slice(-19)
    .map((message) => ({ role: message.role, content: message.text }));
  if (history[0]?.role === 'assistant') history = history.slice(1);
  while (history.length > 1 && history.reduce((total, message) => total + message.content.length, 0) > 24000) {
    history = history.slice(2);
  }
  return history;
}

export default function ChatModal({
  visible,
  onClose,
  balanceCents,
  onOpenTransfer,
}: ChatModalProps) {
  const { width, height } = useWindowDimensions();
  const isWide = width >= 720;
  const [messages, setMessages] = useState<Message[]>([welcome]);
  const [draft, setDraft] = useState('');
  const [accessCode, setAccessCode] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [failedRequest, setFailedRequest] = useState<FailedRequest | null>(null);
  const sequence = useRef(1);
  const scrollRef = useRef<ScrollView>(null);
  const sendingRef = useRef(false);
  const requestRef = useRef<AbortController | null>(null);
  const canSend = draft.trim().length > 0 && draft.trim().length <= 2000 && !isSending;
  const canRetry = !isSending && (!failedRequest?.needsAccessCode || accessCode.trim().length > 0);

  useEffect(() => () => {
    const request = requestRef.current;
    requestRef.current = null;
    request?.abort();
  }, []);

  async function requestReply(userId: number, text: string, request: ChatRequest) {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setIsSending(true);
    setFailedRequest(null);
    const controller = new AbortController();
    requestRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 55000);
    let failure = 'Couldn’t reach the assistant. Check your connection and try again.';
    let needsAccessCode = false;

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessCode.trim() ? { 'X-Digi-Access-Code': accessCode.trim() } : {}),
        },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      const data: unknown = await response.json();
      if (!response.ok) {
        needsAccessCode = response.status === 401;
        failure = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
          ? data.error.slice(0, 500)
          : 'The assistant is unavailable right now. Please try again.';
        throw new Error('Chat request failed');
      }
      if (!data || typeof data !== 'object' || !('reply' in data) || typeof data.reply !== 'string' || !data.reply.trim()) {
        failure = 'The assistant returned an empty response. Please try again.';
        throw new Error('Invalid chat response');
      }
      if (requestRef.current !== controller) return;
      const reply: Message = {
        id: sequence.current++,
        role: 'assistant',
        text: data.reply.trim(),
        transferAction: /\b(transfer|transfers|send money|send funds|paynow|payment|payments)\b/i.test(text),
      };
      setMessages((current) => [
        ...current.map((message) => message.id === userId ? { ...message, failed: false } : message),
        reply,
      ]);
    } catch {
      if (requestRef.current !== controller) return;
      if (controller.signal.aborted) failure = 'The assistant took too long to respond. Please try again.';
      setMessages((current) => current.map((message) => message.id === userId ? { ...message, failed: true } : message));
      setFailedRequest({ userId, text, request, error: failure, needsAccessCode });
    } finally {
      clearTimeout(timeout);
      if (requestRef.current === controller) {
        requestRef.current = null;
        sendingRef.current = false;
        setIsSending(false);
      }
    }
  }

  function sendMessage(value: string) {
    const text = value.trim();
    if (!text || text.length > 2000 || sendingRef.current) return;
    const userId = sequence.current++;
    const nextMessages: Message[] = [...messages, { id: userId, role: 'user', text }];
    setMessages(nextMessages);
    setDraft('');
    void requestReply(userId, text, { messages: requestHistory(nextMessages), balanceCents });
  }

  function retryLastMessage() {
    if (!failedRequest || !canRetry) return;
    void requestReply(failedRequest.userId, failedRequest.text, {
      ...failedRequest.request,
      balanceCents,
    });
  }

  function startNewChat() {
    if (sendingRef.current) return;
    setMessages([welcome]);
    setDraft('');
    setFailedRequest(null);
  }

  function openTransfer() {
    onClose();
    onOpenTransfer();
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      presentationStyle="overFullScreen"
    >
      <SafeAreaProvider style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessible={false}
        />
        <KeyboardAvoidingView
          pointerEvents="box-none"
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={[styles.frame, isWide ? styles.frameWide : styles.frameMobile]}
        >
          <View
            accessibilityViewIsModal
            style={[
              styles.panel,
              { maxHeight: Math.min(height - (isWide ? 48 : 40), 720) },
              isWide ? styles.panelWide : styles.panelMobile,
            ]}
          >
            {!isWide && <View style={styles.handle} />}
            <View style={styles.header}>
              <View style={styles.assistantIcon}>
                <Ionicons name="sparkles" size={22} color="#e52032" />
              </View>
              <View style={styles.headerCopy}>
                <Text style={styles.title}>digi assistant</Text>
                <View style={styles.statusRow}>
                  <View style={styles.statusDot} />
                  <Text style={styles.statusText}>A little help, whenever you need it</Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Start a new chat"
                accessibilityState={{ disabled: isSending }}
                disabled={isSending}
                onPress={startNewChat}
                style={({ pressed }) => [styles.newChatButton, isSending && styles.pressed, pressed && styles.pressed]}
              >
                <Ionicons name="create-outline" size={21} color="#607078" />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close digi assistant"
                hitSlop={4}
                onPress={onClose}
                style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
              >
                <Ionicons name="close" size={23} color="#607078" />
              </Pressable>
            </View>

            <ScrollView
              ref={scrollRef}
              style={styles.conversation}
              contentContainerStyle={styles.conversationContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
            >
              <View style={styles.datePill}>
                <Text style={styles.dateText}>YOUR EVERYDAY BANKING COMPANION</Text>
              </View>
              {messages.map((message) => (
                <View
                  key={message.id}
                  style={[styles.messageRow, message.role === 'user' && styles.userRow]}
                >
                  {message.role === 'assistant' && (
                    <View style={styles.messageAvatar}>
                      <Ionicons name="sparkles" size={13} color="#e52032" />
                    </View>
                  )}
                  <View style={styles.messageGroup}>
                    <Text style={[styles.sender, message.role === 'user' && styles.userSender]}>
                      {message.role === 'assistant' ? 'digi assistant' : message.failed ? 'You · Not answered' : 'You'}
                    </Text>
                    <View style={[styles.bubble, message.role === 'user' && styles.userBubble]}>
                      <Text style={[styles.messageText, message.role === 'user' && styles.userText]}>
                        {message.text}
                      </Text>
                      {message.transferAction && (
                        <Pressable
                          accessibilityRole="button"
                          onPress={openTransfer}
                          style={({ pressed }) => [styles.transferButton, pressed && styles.pressed]}
                        >
                          <Text style={styles.transferText}>Start a transfer</Text>
                          <Ionicons name="arrow-forward" size={16} color="#e52032" />
                        </Pressable>
                      )}
                    </View>
                  </View>
                </View>
              ))}
              {isSending && (
                <View style={styles.pending} accessibilityRole="text" accessibilityLiveRegion="polite" accessibilityLabel="digi assistant is thinking">
                  <ActivityIndicator size="small" color="#e52032" />
                  <Text style={styles.pendingText}>digi is thinking…</Text>
                </View>
              )}
              {failedRequest && (
                <View style={styles.errorPanel}>
                  <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.errorText}>{failedRequest.error}</Text>
                  {failedRequest.needsAccessCode && (
                    <View style={styles.accessCodeSection}>
                      <Text style={styles.accessCodeLabel}>Demo access code</Text>
                      <Text style={styles.accessCodeHint}>Use the code shared by your demo host.</Text>
                      <TextInput
                        value={accessCode}
                        onChangeText={setAccessCode}
                        accessibilityLabel="Demo access code"
                        accessibilityHint="Enter the code shared by your demo host, then unlock chat to retry your message."
                        placeholder="Enter access code"
                        placeholderTextColor="#8b949a"
                        secureTextEntry
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="off"
                        editable={!isSending}
                        returnKeyType="go"
                        onSubmitEditing={retryLastMessage}
                        submitBehavior="submit"
                        selectionColor="#e52032"
                        style={styles.accessCodeInput}
                      />
                    </View>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={failedRequest.needsAccessCode ? 'Unlock chat and retry last message' : 'Retry last message'}
                    accessibilityState={{ disabled: !canRetry }}
                    disabled={!canRetry}
                    onPress={retryLastMessage}
                    style={({ pressed }) => [styles.retryButton, (!canRetry || pressed) && styles.pressed]}
                  >
                    <Ionicons name={failedRequest.needsAccessCode ? 'lock-open-outline' : 'refresh-outline'} size={15} color="#e52032" />
                    <Text style={styles.retryText}>{failedRequest.needsAccessCode ? 'Unlock chat' : 'Try again'}</Text>
                  </Pressable>
                </View>
              )}
              {messages.length === 1 && (
                <View style={styles.suggestions}>
                  <Text style={styles.suggestionLabel}>A few things you can ask</Text>
                  {suggestions.map((suggestion) => (
                    <Pressable
                      key={suggestion}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: isSending }}
                      disabled={isSending}
                      onPress={() => sendMessage(suggestion)}
                      style={({ pressed }) => [styles.suggestion, pressed && styles.suggestionPressed]}
                    >
                      <Text style={styles.suggestionText}>{suggestion}</Text>
                      <Ionicons name="arrow-up-outline" size={15} color="#899298" />
                    </Pressable>
                  ))}
                </View>
              )}
            </ScrollView>

            <SafeAreaView edges={['bottom']} style={styles.composerSafe}>
              <View style={styles.composerSection}>
                <View style={styles.inputRow}>
                  <TextInput
                    value={draft}
                    onChangeText={setDraft}
                    placeholder="Ask about your banking…"
                    placeholderTextColor="#8b949a"
                    accessibilityLabel="Message digi assistant"
                    style={styles.input}
                    maxLength={2000}
                    returnKeyType="send"
                    onSubmitEditing={() => sendMessage(draft)}
                    submitBehavior="submit"
                    selectionColor="#e52032"
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Send message"
                    accessibilityState={{ disabled: !canSend, busy: isSending }}
                    disabled={!canSend}
                    onPress={() => sendMessage(draft)}
                    style={({ pressed }) => [
                      styles.sendButton,
                      !canSend && styles.sendDisabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    {isSending
                      ? <ActivityIndicator size="small" color="#8b949a" />
                      : <Ionicons name="arrow-up" size={21} color={canSend ? '#ffffff' : '#9ba3a7'} />}
                  </Pressable>
                </View>
                <View style={styles.demoNote}>
                  <Ionicons name="flask-outline" size={11} color="#92999e" />
                  <Text style={styles.demoNoteText}>Messages and demo balance are sent to OpenAI. AI can make mistakes.</Text>
                </View>
              </View>
            </SafeAreaView>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(17, 31, 39, 0.36)' },
  frame: { flex: 1, alignItems: 'flex-end' },
  frameWide: { padding: 24, justifyContent: 'center' },
  frameMobile: { paddingTop: 40, justifyContent: 'flex-end' },
  panel: {
    flex: 1,
    width: '100%',
    maxWidth: 440,
    overflow: 'hidden',
    backgroundColor: '#ffffff',
    shadowColor: '#17232b',
    shadowOpacity: 0.16,
    shadowOffset: { width: 0, height: 12 },
    shadowRadius: 40,
    elevation: 16,
  },
  panelWide: { borderRadius: 24 },
  panelMobile: { maxWidth: undefined, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: '#dce0e3', alignSelf: 'center', marginTop: 10 },
  header: { flexDirection: 'row', alignItems: 'center', padding: 20, paddingHorizontal: 22, borderBottomWidth: 1, borderBottomColor: '#edf0f2' },
  assistantIcon: { width: 46, height: 46, borderRadius: 16, backgroundColor: '#fff0f1', alignItems: 'center', justifyContent: 'center' },
  headerCopy: { flex: 1, marginLeft: 12 },
  title: { fontSize: 19, fontWeight: '700', color: '#1c2930', letterSpacing: -0.5 },
  statusRow: { flexDirection: 'row', alignItems: 'center', marginTop: 5 },
  statusDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#3a9876', marginRight: 6 },
  statusText: { flexShrink: 1, color: '#7a858c', fontSize: 10 },
  newChatButton: { width: 36, height: 44, justifyContent: 'center', alignItems: 'center' },
  closeButton: { width: 40, height: 44, justifyContent: 'center', alignItems: 'center', marginRight: -8 },
  conversation: { flex: 1, backgroundColor: '#f7f8fa' },
  conversationContent: { padding: 22, paddingBottom: 26 },
  datePill: { alignItems: 'center', marginBottom: 28, marginTop: 3 },
  dateText: { color: '#97a0a5', fontSize: 9, fontWeight: '600', letterSpacing: 1.15, textAlign: 'center' },
  messageRow: { flexDirection: 'row', alignItems: 'flex-end', marginBottom: 22, paddingRight: 14 },
  userRow: { justifyContent: 'flex-end', paddingRight: 0, paddingLeft: 42 },
  messageAvatar: { width: 27, height: 27, borderRadius: 10, backgroundColor: '#ffecef', alignItems: 'center', justifyContent: 'center', marginRight: 8, marginBottom: 1 },
  messageGroup: { flexShrink: 1 },
  sender: { fontSize: 10, color: '#98a0a6', marginBottom: 7, marginLeft: 2 },
  userSender: { textAlign: 'right', marginRight: 2 },
  bubble: { backgroundColor: '#ffffff', borderRadius: 17, borderBottomLeftRadius: 5, borderWidth: 1, borderColor: '#e9edef', padding: 15 },
  userBubble: { backgroundColor: '#e52032', borderColor: '#e52032', borderBottomLeftRadius: 17, borderBottomRightRadius: 5 },
  messageText: { color: '#42515a', fontSize: 13, lineHeight: 21 },
  userText: { color: '#ffffff' },
  pending: { flexDirection: 'row', alignItems: 'center', gap: 9, marginLeft: 35, marginBottom: 22 },
  pendingText: { color: '#7a858c', fontSize: 12 },
  errorPanel: { marginLeft: 35, marginBottom: 22, padding: 14, borderWidth: 1, borderColor: '#f3d3d7', borderRadius: 14, backgroundColor: '#fff3f4' },
  errorText: { color: '#8b3743', fontSize: 12, lineHeight: 18 },
  accessCodeSection: { marginTop: 14 },
  accessCodeLabel: { color: '#42515a', fontSize: 12, fontWeight: '700' },
  accessCodeHint: { color: '#7a858c', fontSize: 11, lineHeight: 17, marginTop: 4, marginBottom: 9 },
  accessCodeInput: { minHeight: 46, borderWidth: 1, borderColor: '#e2e6e9', borderRadius: 10, backgroundColor: '#ffffff', color: '#1c2930', fontSize: 12, paddingHorizontal: 12, paddingVertical: 10 },
  retryButton: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, alignSelf: 'flex-start', paddingRight: 12, marginBottom: -7 },
  retryText: { color: '#e52032', fontSize: 12, fontWeight: '700' },
  transferButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 13, marginTop: 11, borderTopWidth: 1, borderTopColor: '#f1e9eb', minHeight: 44 },
  transferText: { color: '#e52032', fontWeight: '700', fontSize: 12 },
  suggestions: { marginLeft: 35, marginTop: 2 },
  suggestionLabel: { color: '#919ba1', fontSize: 10, marginBottom: 12 },
  suggestion: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, minHeight: 45, borderWidth: 1, borderColor: '#e3e8eb', backgroundColor: '#ffffff', borderRadius: 11, marginBottom: 8 },
  suggestionText: { color: '#4e5d65', fontWeight: '500', fontSize: 12 },
  suggestionPressed: { backgroundColor: '#fff0f2', borderColor: '#f6ced3' },
  composerSafe: { backgroundColor: '#ffffff', borderTopWidth: 1, borderTopColor: '#edf0f2' },
  composerSection: { paddingTop: 16, paddingHorizontal: 20, paddingBottom: 16 },
  inputRow: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#e2e6e9', borderRadius: 15, paddingLeft: 14, paddingRight: 5, backgroundColor: '#fafbfc', minHeight: 54 },
  input: { flex: 1, minWidth: 0, minHeight: 50, paddingVertical: 12, paddingRight: 8, color: '#1c2930', fontSize: 12 },
  sendButton: { width: 42, height: 42, borderRadius: 12, backgroundColor: '#e52032', alignItems: 'center', justifyContent: 'center' },
  sendDisabled: { backgroundColor: '#eceff1' },
  demoNote: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 12, gap: 5 },
  demoNoteText: { flexShrink: 1, textAlign: 'center', fontSize: 9, lineHeight: 14, color: '#92999e' },
  pressed: { opacity: 0.65 },
});
