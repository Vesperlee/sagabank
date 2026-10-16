import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView, Modal, Platform, TextInput, Image, useWindowDimensions, type ViewStyle, type StyleProp } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, usePathname } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBank, useLedger, type Transaction } from '../context/BankContext';
import type { BiometricAuthResult } from '../context/BiometricContext';
import { useAuth } from '../context/AuthContext';
import BiometricChallengeModal from './BiometricChallengeModal';
import { formatMoney } from '../lib/banking';
import { formatShares, sgdCentsForShares } from '../lib/market';
import TransferModal from './TransferModal';
import RecurringTransferModal from './RecurringTransferModal';
import InvestModal from './InvestModal';
import ChatModal from './ChatModal';
import ActionApprovalModal from './ActionApprovalModal';
import SavingsGoalModal from './SavingsGoalModal';
import AuditLogModal from './AuditLogModal';
import SpendingChart from './SpendingChart';
import { isAgentAction, type AgentAction } from '../lib/agent';
import { savingsGoalProgress } from '../lib/demoData';

type IconName = React.ComponentProps<typeof Ionicons>['name'];
const C = { red: '#e52032', ink: '#1c2930', muted: '#78828a', border: '#eceef0', bg: '#f7f8fa', pink: '#fff0f1', green: '#278368' };
function Icon({ name, size = 22, color = C.ink }: { name: IconName; size?: number; color?: string }) { return <Ionicons name={name} size={size} color={color} />; }
function Button({ children, onPress, style, label }: { children: React.ReactNode; onPress: () => void; style?: StyleProp<ViewStyle>; label?: string }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [style, pressed && { opacity: 0.65 }]}>{children}</Pressable>;
}
const SAGA_LOGO = require('../../assets/saga-logo-text.png');
function Logo({ small = false }: { small?: boolean }) {
  const height = small ? 24 : 34;
  return <Image source={SAGA_LOGO} style={{ height, width: Math.round(height * 4.05) }} resizeMode="contain" accessibilityLabel="Saga Bank" />;
}

/** Today's date for the dashboard chip, e.g. "Thu, 15 Oct 2026". */
function todayLabel(): string {
  return new Date().toLocaleDateString('en-SG', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

export default function BankApp() {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const desktop = width >= 1000;
  const columns = width >= 760;
  const narrow = width < 480;
  const path = usePathname();
  const page = path === '/cards' ? 'cards' : path === '/activity' ? 'activity' : 'home';
  const bank = useBank();
  const auth = useAuth();
  const [transferOpen, setTransferOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);
  // The chat request's audit id, kept with the approval it belongs to.
  const [approvalAudit, setApprovalAudit] = useState<{ approvalId: string; auditId: string } | null>(null);
  const [savingsOpen, setSavingsOpen] = useState(false);
  // Web only: the audit log viewer for reviewers, opened from Settings.
  const [auditLogsOpen, setAuditLogsOpen] = useState(false);
  const [recurringOpen, setRecurringOpen] = useState(false);
  const [investOpen, setInvestOpen] = useState(false);
  const [info, setInfo] = useState<{ title: string; body: string; icon: IconName; action?: { label: string; onPress: () => void } } | null>(null);
  // Reset-to-starting-balance also needs a verified signature + receipt.
  const ledger = useLedger();
  const [resetVerifying, setResetVerifying] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All');
  const hasNotification = bank.notifications.some(notification => !notification.read);
  const goalProgress = savingsGoalProgress(bank.savingsGoal);
  const afterChatDismiss = useRef<(() => void) | null>(null);
  const finishChatDismiss = useCallback(() => {
    const action = afterChatDismiss.current;
    afterChatDismiss.current = null;
    action?.();
  }, []);
  useEffect(() => {
    if (chatOpen || Platform.OS === 'ios' || !afterChatDismiss.current) return;
    // iOS uses Modal.onDismiss; Android needs its closing animation to finish first.
    const timeout = setTimeout(finishChatDismiss, Platform.OS === 'android' ? 350 : 0);
    return () => clearTimeout(timeout);
  }, [chatOpen, finishChatDismiss]);
  const closeChatAndRun = (action: () => void) => {
    if (!chatOpen) { action(); return; }
    afterChatDismiss.current = action;
    setChatOpen(false);
  };
  const openInfo = (title: string, body: string, icon: IconName = 'information-circle-outline') => setInfo({ title, body, icon });
  const money = (cents: number) => bank.hidden ? '••••••' : formatMoney(cents);
  const nav = [
    { key: 'home', title: 'Overview', mobile: 'Home', icon: 'grid-outline' as IconName, action: () => router.replace('/') },
    { key: 'transfer', title: 'Pay & transfer', mobile: 'Transfer', icon: 'swap-horizontal-outline' as IconName, action: () => setTransferOpen(true) },
    { key: 'cards', title: 'My cards', mobile: 'Cards', icon: 'card-outline' as IconName, action: () => router.replace('/cards') },
    { key: 'activity', title: 'Activity', mobile: 'Activity', icon: 'receipt-outline' as IconName, action: () => router.replace('/activity') },
  ];
  const accountInfo = () => openInfo('Your Saga Multiplier account', `Account ending 6821\nCurrency: Singapore dollar (SGD)\nAvailable balance: ${bank.hidden ? 'Hidden' : `SGD ${formatMoney(bank.balanceCents)}`}\n\nThis is a demo account. Transfers update your balance for this session; refreshing the app starts a fresh demo.`, 'wallet-outline');
  const showNotifications = () => {
    bank.markNotificationsRead();
    const body = bank.notifications.length
      ? bank.notifications.map(notification => `${notification.title}\n${notification.body}`).join('\n\n')
      : 'You have no notifications.';
    openInfo('Notifications', `${body}\n\nThese are sample notifications for this demo.`, 'notifications-outline');
  };
  const showHelp = () => openInfo('Help & support', 'Ask Saga about your balance, savings goal or notifications, or ask it to open a menu. You can edit your savings goal here or in chat.\n\nTransfers and card changes need your approval on a separate review screen. Saying yes in chat does not approve an action.\n\nEverything uses fictional demo data. AI chat sends your messages and demo account context to NanoGPT.', 'help-buoy-outline');
  const showSettings = () => setInfo({
    title: 'Settings',
    body: `Account holder: ${auth.displayName ?? 'John Doe'}\nUser ID: ${auth.userId ?? '—'}\nCurrency: SGD · Singapore dollar\nAppearance: Light\nBalance visibility: ${bank.hidden ? 'Hidden' : 'Visible'}\n\nUse the eye icon on your balance card to change its visibility.\n\nReset demo restores the SGD 80,000.00 starting balance and clears demo transactions. It needs biometric verification like any transfer.\n\nLog out ends your session and requires re-authentication.`,
    icon: 'settings-outline',
    action: { label: 'Reset demo to starting balance', onPress: () => { setInfo(null); setResetVerifying(true); } },
  });
  const onResetVerified = async (result: BiometricAuthResult) => {
    setResetVerifying(false);
    if (!result.success || !result.receipt) {
      openInfo('Reset not completed', result.reason, 'alert-circle-outline');
      return;
    }
    const outcome = await ledger.commitWithReceipt(result.receipt, { type: 'reset_demo' });
    openInfo(outcome.ok ? 'Demo reset' : 'Reset not completed', outcome.ok
      ? `Your demo balance is back to SGD ${formatMoney(8_000_000)} and demo transactions were cleared.`
      : 'The bank could not confirm this verified reset. Nothing was changed.', outcome.ok ? 'refresh-outline' : 'alert-circle-outline');
  };
  const handleAgentAction = (action: AgentAction, auditId?: string): { message: string; approvalId?: string } => {
    if (!isAgentAction(action)) return { message: 'This action is not supported. Nothing was changed.' };
    if (action.type === 'update_savings_goal') {
      if (!bank.updateSavingsGoal(action.goal)) return { message: 'Your savings goal could not be updated. Check the goal name and target amount, then try again.' };
      return { message: `Updated your savings goal “${action.goal.name}” to SGD ${formatMoney(action.goal.targetCents)}. Your saved amount remains SGD ${formatMoney(bank.savingsGoal.savedCents)}.` };
    }
    if (action.type !== 'open_page') {
      const pending = bank.proposeAction(action);
      if (!pending) return { message: 'This action could not be prepared. Check the details and available balance, then try again. Nothing was changed.' };
      setApprovalAudit(auditId ? { approvalId: pending.id, auditId } : null);
      closeChatAndRun(() => setApprovalOpen(true));
      return {
        message: action.type === 'prepare_transfer'
          ? `Prepared a demo transfer of SGD ${formatMoney(action.transfer.amountCents)} to ${action.transfer.recipient}. Awaiting your approval on the separate review screen. No money has moved.`
          : action.type === 'prepare_recurring_transfer'
          ? `Prepared a ${action.transfer.recurrence} recurring transfer of SGD ${formatMoney(action.transfer.amountCents)} to ${action.transfer.recipient}, starting ${action.transfer.nextDate}. Awaiting your approval on the separate review screen. No recurring transfer has been set up.`
          : action.type === 'prepare_stock_order'
          ? `Prepared an order to ${action.order.side} ${formatShares(action.order.shareUnits)} ${action.order.symbol} shares for about SGD ${formatMoney(sgdCentsForShares(action.order.priceUsdCents, action.order.shareUnits, action.order.fxRateMicros))}. Approve it on the separate review screen within 2 minutes, while the price is held. Nothing has been ${action.order.side === 'buy' ? 'bought' : 'sold'}.`
          : `Prepared a request to ${action.frozen ? 'freeze' : 'unfreeze'} your demo card. Awaiting your approval on the separate review screen. The card has not changed.`,
        approvalId: pending.id,
      };
    }
    closeChatAndRun(() => { switch (action.page) {
      case 'overview': router.replace('/'); break;
      case 'activity': router.replace('/activity'); break;
      case 'cards': router.replace('/cards'); break;
      case 'transfer': setTransferOpen(true); break;
      case 'recurring': setRecurringOpen(true); break;
      case 'invest': setInvestOpen(true); break;
      case 'notifications': showNotifications(); break;
      case 'account': accountInfo(); break;
      case 'help': showHelp(); break;
      case 'preferences': showSettings(); break;
      case 'savings': setSavingsOpen(true); break;
    } });
    const labels = { overview: 'Overview', activity: 'Activity', cards: 'My cards', transfer: 'Pay & transfer', recurring: 'Recurring transfers', invest: 'Invest', notifications: 'Notifications', account: 'Account details', help: 'Help & support', preferences: 'Settings', savings: 'Savings goal' };
    return { message: `Opened ${labels[action.page]}.` };
  };
  const filteredTransactions = bank.transactions.filter(t => `${t.name} ${t.category}`.toLowerCase().includes(query.toLowerCase()) && (filter === 'All' || (filter === 'Money in' ? t.cents > 0 : t.cents < 0)));

  function renderCard({ large = false }: { large?: boolean } = {}) {
    return <LinearGradient colors={['#344049', '#18242b']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[s.bankCard, large && { minHeight: 228, padding: 26 }, bank.frozen && { opacity: 0.65 }]}>
      <View pointerEvents="none" style={s.cardArc} /><View pointerEvents="none" style={[s.cardArc, { right: -100, top: -15 }]} />
      <View style={s.between}><Text style={s.cardBrand}>SAGA <Text style={{ fontWeight: '400', fontSize: 12 }}> VISA DEBIT</Text></Text><Icon name={bank.frozen ? 'snow-outline' : 'wifi-outline'} color="#e1e5e7" size={20} /></View>
      <View style={s.chip}><View style={s.chipLine} /><View style={[s.chipLine, { transform: [{ rotate: '90deg' }] }]} /></View>
      <Text style={s.cardNumber}>••••   ••••   ••••   4281</Text>
      <View style={s.between}><Text style={s.cardHolder}>JOHN DOE</Text><Text style={s.visa}>VISA</Text></View>
    </LinearGradient>;
  }

  function renderTransactions({ expanded = false }: { expanded?: boolean } = {}) {
    const items = expanded ? filteredTransactions : bank.transactions.slice(0, 4);
    return <View style={[s.panel, { paddingBottom: 4 }]}>
      <View style={[s.between, { marginBottom: 20 }]}><View><Text style={s.panelTitle}>{expanded ? 'Your transactions' : 'Recent activity'}</Text>{expanded && <Text style={[s.muted, { marginTop: 6 }]}>A little clarity on where your money goes.</Text>}</View>{!expanded && <Button style={s.inlineButton} onPress={() => router.replace('/activity')}><Text style={s.redLink}>View all</Text><Icon name="arrow-forward" size={16} color={C.red} /></Button>}</View>
      {expanded && <View style={{ gap: 16, marginBottom: 16 }}><View style={s.search}><Icon name="search-outline" color={C.muted} size={20} /><TextInput accessibilityLabel="Search transactions" placeholder="Search transactions" placeholderTextColor={C.muted} value={query} onChangeText={setQuery} style={s.searchInput} /></View><View style={s.row}>{['All', 'Money in', 'Money out'].map(f => <Button key={f} onPress={() => setFilter(f)} style={[s.filter, filter === f && s.filterActive]}><Text style={[s.filterText, filter === f && { color: C.red }]}>{f}</Text></Button>)}</View></View>}
      {!narrow && <View style={[s.transaction, { paddingVertical: 7, borderBottomWidth: 0 }]}><Text style={[s.tableLabel, { flex: 1 }]}>TRANSACTION</Text><Text style={[s.tableLabel, { width: 146 }]}>DATE</Text><Text style={[s.tableLabel, { width: 110, textAlign: 'right' }]}>AMOUNT</Text></View>}
      {items.map((t: Transaction) => <View key={t.id} style={s.transaction}>
        <View style={[s.transactionIcon, { backgroundColor: t.background }]}><Icon name={t.icon} color={t.color} size={21} /></View>
        <View style={{ flex: 1, minWidth: 0 }}><Text numberOfLines={1} style={s.transactionName}>{t.name}</Text><Text numberOfLines={1} style={s.transactionCategory}>{narrow ? `${t.category} · ${t.date}` : t.category}</Text></View>
        {!narrow && <Text style={[s.transactionDate, { width: 146 }]}>{t.date}</Text>}
        <Text style={[s.transactionAmount, !narrow && { width: 110 }, t.cents > 0 && { color: C.green }]}>{bank.hidden ? '••••' : `${t.cents > 0 ? '+' : '-'}${formatMoney(Math.abs(t.cents))}`}</Text>
      </View>)}
      {items.length === 0 && <View style={s.empty}><Icon name="search-outline" size={32} color={C.muted} /><Text style={s.panelTitle}>No matching transactions</Text><Text style={s.muted}>Try another name or choose a different filter.</Text></View>}
    </View>;
  }

  return <SafeAreaView style={s.screen} edges={['top', 'left', 'right']}>
    <View style={s.shell}>
      {desktop && <View style={s.sidebar}>
        <View style={s.sidebarLogo}><Logo /></View>
        <View style={s.sideNavigation}><Text style={s.navCaption}>YOUR EVERYDAY BANKING</Text>{nav.map(n => <Button key={n.key} onPress={n.action} style={[s.navItem, page === n.key && s.navActive]}><Icon name={n.icon} size={21} color={page === n.key ? C.red : '#77828a'} /><Text style={[s.navText, page === n.key && { color: C.red, fontWeight: '700' }]}>{n.title}</Text>{page === n.key && <View style={s.activeDot} />}</Button>)}
        <View style={s.navDivider} /><Button style={s.navItem} onPress={showHelp}><Icon name="help-buoy-outline" color={C.muted} size={21} /><Text style={s.navText}>Help & support</Text></Button><Button style={s.navItem} onPress={showSettings}><Icon name="settings-outline" color={C.muted} size={21} /><Text style={s.navText}>Settings</Text></Button></View>
        <View style={{ flex: 1, minHeight: 26 }} />
        <View style={s.assistantPromo}><View style={s.sparkleBox}><Icon name="sparkles-outline" color={C.red} size={22} /></View><Text style={s.promoTitle}>{'A little help.\nA lot of possibility.'}</Text><Text style={s.promoBody}>Meet your everyday banking assistant.</Text><Button onPress={() => setChatOpen(true)} style={[s.inlineButton, { marginTop: 17 }]}><Text style={s.redLink}>Let’s talk</Text><Icon name="arrow-forward" size={17} color={C.red} /></Button></View>
        <Button style={s.profile} onPress={() => openInfo('Hello, John', 'John Doe\nPersonal banking · Demo profile\n\nYou’re exploring a sample banking experience. No real account is connected.', 'person-circle-outline')}><View style={s.avatar}><Text style={s.avatarText}>JD</Text></View><View style={{ flex: 1 }}><Text style={s.profileName}>John Doe</Text><Text style={s.profileSub}>Personal account</Text></View><Icon name="chevron-forward" size={17} color={C.muted} /></Button>
      </View>}

      <View style={s.workspace}>
        <View style={[s.topbar, { paddingHorizontal: desktop ? 36 : 20 }]}>
          {desktop ? <View style={s.row}><Text style={s.topbarLabel}>Personal banking</Text><Icon name="chevron-forward" size={13} color="#b9bec2" /><Text style={s.breadcrumb}>{page === 'home' ? 'Overview' : page === 'cards' ? 'My cards' : 'Activity'}</Text></View> : <Logo small />}
          <View style={[s.row, { gap: narrow ? 10 : 20 }]}><View style={s.demoBadge}><View style={s.demoDot} /><Text style={s.demoText}>DEMO</Text></View><Button onPress={showNotifications} label="Notifications" style={s.iconButton}><Icon name="notifications-outline" size={22} />{hasNotification && <View style={s.notificationDot} />}</Button>{desktop && <View style={s.headerAvatar}><Text style={s.avatarText}>JD</Text></View>}</View>
        </View>

        <ScrollView style={s.scroll} contentContainerStyle={[s.content, { padding: desktop ? 32 : 20, paddingBottom: 100 }]} showsVerticalScrollIndicator={false}>
          <View style={s.contentInner}>
            <View style={[s.between, { marginBottom: desktop ? 26 : 22, alignItems: 'flex-end' }]}><View style={{ flex: 1 }}><Text style={s.eyebrow}>{page === 'home' ? 'A GOOD DAY STARTS HERE' : page === 'cards' ? 'MADE FOR YOUR EVERYDAY' : 'EVERY LITTLE DETAIL'}</Text><Text style={[s.heading, { fontSize: narrow ? 30 : 34 }]}>{page === 'home' ? 'Hello, John' : page === 'cards' ? 'Your cards' : 'Your activity'}{page === 'home' && <Text style={{ color: C.red }}>.</Text>}</Text><Text style={[s.subtitle, narrow && { fontSize: 13 }]}>{page === 'home' ? 'Life moves. Your money moves with you.' : page === 'cards' ? 'A little more control, wherever life takes you.' : 'Your everyday money, all in one place.'}</Text></View>{desktop && <View style={s.dateChip}><Icon name="calendar-outline" size={16} color={C.muted} /><Text style={s.dateText}>{todayLabel()}</Text></View>}</View>

            {page === 'home' && <>
              <View style={[s.grid, !columns && s.stack]}>
                <View style={[s.mainColumn, columns && { flex: 1.9 }]}>
                  <LinearGradient colors={['#cf152a', '#ee3342']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0.9 }} style={s.balanceCard}>
                    <View pointerEvents="none" style={s.heroCircle} /><View pointerEvents="none" style={s.heroCircleTwo} />
                    <View style={s.between}><View style={s.row}><View style={s.heroIcon}><Icon name="wallet-outline" color="white" size={18} /></View><Text style={s.balanceLabel}>Total available balance</Text></View><Button style={s.eyeButton} label={bank.hidden ? 'Show balances' : 'Hide balances'} onPress={() => bank.setHidden(!bank.hidden)}><Icon name={bank.hidden ? 'eye-off-outline' : 'eye-outline'} color="white" size={21} /></Button></View>
                    <View style={[s.row, { alignItems: 'baseline', gap: 10, marginTop: 17 }]}><Text style={s.currency}>SGD</Text><Text style={[s.balance, { fontSize: narrow ? 37 : 45 }]}>{money(bank.balanceCents)}</Text></View>
                    <View style={[s.row, { gap: 7, marginTop: 10 }]}><Icon name="shield-checkmark-outline" color="#ffccd1" size={15} /><Text style={s.balanceHint}>A little peace of mind. Every day.</Text></View>
                    <View style={s.balanceDivider} /><Button style={s.between} onPress={accountInfo}><View style={s.row}><Text style={s.accountLabel}>Saga Multiplier</Text><Text style={s.accountNumber}>•••• 6821</Text></View><View style={s.row}><Text style={s.accountDetails}>Account details</Text><Icon name="arrow-forward" color="white" size={17} /></View></Button>
                  </LinearGradient>
                </View>
                <View style={[s.secondaryColumn, columns && { flex: 1 }, !columns && { width: '100%', flex: undefined }]}>
                  <View style={[s.panel, s.cardPanel]}><View style={[s.between, { marginBottom: 14 }]}><Text style={s.panelTitle}>Your everyday card</Text><Button onPress={() => router.replace('/cards')} label="View my card"><Icon name="arrow-forward" color={C.muted} size={19} /></Button></View>{renderCard()}<View style={[s.between, { marginTop: 13 }]}><View style={s.row}><View style={[s.statusDot, bank.frozen && { backgroundColor: '#7e94a4' }]} /><Text style={s.cardStatus}>{bank.frozen ? 'Card frozen' : 'Active card'}</Text></View><Text style={s.mutedSmall}>Debit · SGD</Text></View></View>
                </View>
              </View>

              <View style={[s.grid, !columns && s.stack, { marginTop: 22 }]}>
                <View style={[s.mainColumn, columns && { flex: 1.9 }]}>
                  <View style={[s.panel, { paddingBottom: 20 }]}><Text style={s.panelTitle}>What would you like to do?</Text><View style={s.quickActions}>{[
                    { title: 'Send money', icon: 'paper-plane-outline' as IconName, action: () => setTransferOpen(true) },
                    { title: 'Recurring', icon: 'repeat-outline' as IconName, action: () => setRecurringOpen(true) },
                    { title: 'Invest', icon: 'trending-up-outline' as IconName, action: () => setInvestOpen(true) },
                    { title: 'My cards', icon: 'card-outline' as IconName, action: () => router.replace('/cards') },
                    { title: 'Ask Saga', icon: 'sparkles-outline' as IconName, action: () => setChatOpen(true) },
                  ].map(a => <Button key={a.title} style={s.quickAction} onPress={a.action}><View style={s.quickIcon}><Icon name={a.icon} color={C.red} size={23} /></View><Text style={[s.quickLabel, narrow && { fontSize: 11 }]}>{a.title}</Text></Button>)}</View></View>
                  <View style={{ marginTop: 22 }}>{renderTransactions()}</View>
                </View>
                <View style={[s.secondaryColumn, columns && { flex: 1 }, { gap: 22 }, !columns && { width: '100%', flex: undefined }]}>
                  <View style={s.panel}>
                    <View style={s.between}><Text style={s.panelTitle}>A little closer</Text><View style={s.goalIcon}><Icon name="sunny-outline" size={23} color="#ba8544" /></View></View>
                    <Text style={s.goalTitle}>{bank.savingsGoal.name}</Text><Text style={s.muted}>Your next chapter starts with a little saving.</Text>
                    <View style={[s.between, { marginTop: 24, flexWrap: 'wrap' }]}><Text style={s.goalAmount}>{bank.hidden ? '••••' : `S$${formatMoney(bank.savingsGoal.savedCents)}`} <Text style={s.goalOf}>/ {bank.hidden ? '••••' : `S$${formatMoney(bank.savingsGoal.targetCents)}`}</Text></Text><Text style={s.goalPercent}>{bank.hidden ? '••' : `${goalProgress.percent}%`}</Text></View>
                    <View style={s.progressTrack}><View style={[s.progressFill, { width: bank.hidden ? '0%' : `${goalProgress.percent}%` }]} /></View>
                    <Text style={[s.muted, { marginTop: 10 }]}>{bank.hidden ? 'Savings amounts hidden' : goalProgress.remainingCents === 0 ? 'Goal reached!' : `S$${formatMoney(goalProgress.remainingCents)} still to go`}</Text>
                    <Button style={[s.inlineButton, { marginTop: 12, minHeight: 44 }]} onPress={() => setSavingsOpen(true)}><Text style={s.redLink}>Edit savings goal</Text><Icon name="arrow-forward" color={C.red} size={16} /></Button>
                  </View>
                  <View style={s.insightCard}><View style={s.row}><Icon name="sparkles-outline" size={19} color={C.red} /><Text style={s.insightLabel}>A LITTLE SMARTER</Text></View><Text style={s.insightTitle}>{'Big questions.\nSimple answers.'}</Text><Text style={s.insightBody}>From your balance to your next transfer, Saga is here to help.</Text><Button onPress={() => setChatOpen(true)} style={s.assistantButton}><Text style={s.assistantButtonText}>Ask your assistant</Text><Icon name="arrow-forward" color={C.ink} size={17} /></Button></View>
                </View>
              </View>
              <View style={s.footerNote}><Icon name="lock-closed-outline" color="#99a0a6" size={13} /><Text style={s.footerText}>Made for everyday possibilities. Demo banking, no real money.</Text></View>
            </>}

            {page === 'activity' && <><View style={[s.activitySummary, narrow && s.stack]}><View><Text style={s.muted}>Available in your account</Text><Text style={s.summaryAmount}>SGD {money(bank.balanceCents)}</Text></View><Button style={s.primaryButton} onPress={() => setTransferOpen(true)}><Icon name="paper-plane-outline" size={18} color="white" /><Text style={s.primaryText}>Send money</Text></Button></View><SpendingChart transactions={bank.transactions} hidden={bank.hidden} narrow={!columns} />{renderTransactions({ expanded: true })}</>}

            {page === 'cards' && <View style={[s.grid, !columns && s.stack]}><View style={[s.panel, { flex: columns ? 1 : undefined, maxWidth: columns ? 510 : undefined }]}><View style={[s.between, { marginBottom: 22 }]}><Text style={s.panelTitle}>Saga Visa Debit</Text><View style={s.demoBadge}><Text style={s.demoText}>DEMO CARD</Text></View></View>{renderCard({ large: true })}<View style={[s.row, { marginVertical: 24 }]}><View style={[s.statusDot, bank.frozen && { backgroundColor: C.muted }]} /><Text style={s.cardStatus}>{bank.frozen ? 'Your card is temporarily frozen' : 'Your card is active and ready'}</Text></View><Button style={[s.secondaryButton, { marginBottom: 12 }]} onPress={() => handleAgentAction({ type: 'prepare_card_change', frozen: !bank.frozen })}><Icon name={bank.frozen ? 'sunny-outline' : 'snow-outline'} color={C.red} size={21} /><Text style={s.redLink}>{bank.frozen ? 'Unfreeze card' : 'Freeze card'}</Text></Button><Text style={[s.mutedSmall, { lineHeight: 20 }]}>Review and approve card changes on a separate screen. You can request an unfreeze anytime.</Text></View><View style={[s.panel, { flex: columns ? 1 : undefined, alignSelf: 'stretch' }]}><Text style={s.panelTitle}>Card details</Text>{[['Cardholder', 'John Doe'], ['Card number', '•••• •••• •••• 4281'], ['Linked account', 'Saga Multiplier · 6821'], ['Card type', 'Visa Debit'], ['Status', bank.frozen ? 'Frozen' : 'Active']].map(([label, value]) => <View key={label} style={s.detailRow}><Text style={s.muted}>{label}</Text><Text style={s.detailValue}>{value}</Text></View>)}<View style={[s.row, { marginTop: 24 }]}><Icon name="shield-checkmark-outline" color={C.green} /><Text style={[s.muted, { flex: 1 }]}>Only sample details are shown in this demo.</Text></View></View></View>}
          </View>
        </ScrollView>
        <Button onPress={() => setChatOpen(true)} label="Open AI chat" style={[s.floatingChat, { bottom: desktop ? 26 : 88 + insets.bottom }]}><Icon name="sparkles" color="white" size={20} />{!narrow && <Text style={s.floatingChatText}>Ask Saga</Text>}<View style={s.onlineDot} /></Button>
        {!desktop && <View style={[s.bottomNav, { paddingBottom: Math.max(10, insets.bottom) }]}>{nav.map(n => <Button key={n.key} onPress={n.action} style={s.bottomItem}><Icon name={n.icon} color={n.key === page ? C.red : '#7f8890'} size={22} /><Text style={[s.bottomLabel, n.key === page && { color: C.red, fontWeight: '700' }]}>{n.mobile}</Text>{page === n.key && <View style={s.bottomActive} />}</Button>)}</View>}
      </View>
    </View>

    <TransferModal visible={transferOpen} onClose={() => setTransferOpen(false)} balanceCents={bank.balanceCents} />
    <RecurringTransferModal visible={recurringOpen} onClose={() => setRecurringOpen(false)} balanceCents={bank.balanceCents} />
    <InvestModal visible={investOpen} onClose={() => setInvestOpen(false)} />
    <ChatModal visible={chatOpen} onClose={() => setChatOpen(false)} onDismiss={finishChatDismiss} balanceCents={bank.balanceCents} frozen={bank.frozen} onAction={handleAgentAction} />
    {approvalOpen && <ActionApprovalModal audit={approvalAudit} onClose={() => setApprovalOpen(false)} />}
    {auditLogsOpen && <AuditLogModal onClose={() => setAuditLogsOpen(false)} />}
    {savingsOpen && <SavingsGoalModal goal={bank.savingsGoal} hidden={bank.hidden} onClose={() => setSavingsOpen(false)} onSave={bank.updateSavingsGoal} />}
    <Modal visible={!!info} transparent animationType="fade" onRequestClose={() => setInfo(null)}><View style={s.modalBackdrop}><Pressable accessibilityRole="button" accessibilityLabel="Dismiss details" onPress={() => setInfo(null)} style={StyleSheet.absoluteFill} /><View accessibilityViewIsModal style={[s.infoModal, { maxHeight: '85%' }]}><View style={s.between}><View style={s.quickIcon}><Icon name={info?.icon ?? 'information-circle-outline'} size={26} color={C.red} /></View><Button onPress={() => setInfo(null)} label="Close details" style={s.iconButton}><Icon name="close" /></Button></View><Text style={s.infoTitle}>{info?.title}</Text><ScrollView><Text style={s.infoBody}>{info?.body}</Text></ScrollView>{info?.action && <Button onPress={info.action.onPress} label={info.action.label} style={[s.resetButton, { marginTop: 22 }]}><Icon name="refresh-outline" color={C.red} size={18} /><Text style={s.resetText}>{info.action.label}</Text></Button>}{info?.title === 'Settings' && Platform.OS === 'web' && <Button onPress={() => { setInfo(null); setAuditLogsOpen(true); }} label="(Admin show logs)" style={[s.secondaryButton, { marginTop: 22 }]}><Icon name="document-text-outline" color={C.red} size={18} /><Text style={s.redLink}>(Admin show logs)</Text></Button>}{info?.title === 'Settings' && <Button onPress={() => { setInfo(null); void auth.logout(); }} label="Log out" style={[s.secondaryButton, { marginTop: 12 }]}><Icon name="log-out-outline" color={C.red} size={18} /><Text style={s.redLink}>Log out</Text></Button>}<Button onPress={() => setInfo(null)} style={[s.primaryButton, { marginTop: info?.action ? 12 : 26 }]}><Text style={s.primaryText}>Got it</Text></Button></View></View></Modal>
    <BiometricChallengeModal visible={resetVerifying} actionLabel="reset the demo to its starting balance" draft={{ type: 'reset_demo' }} onResult={(r) => { void onResetVerified(r); }} onClose={() => setResetVerifying(false)} />
  </SafeAreaView>;
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fff' }, shell: { flex: 1, flexDirection: 'row' }, workspace: { flex: 1, minWidth: 0, backgroundColor: C.bg },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 }, between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  sidebar: { width: 240, backgroundColor: '#fff', borderRightWidth: 1, borderColor: C.border, paddingTop: 31 }, sidebarLogo: { paddingHorizontal: 27, marginBottom: 46 }, sideNavigation: { paddingHorizontal: 17 }, navCaption: { fontSize: 9, letterSpacing: 1.7, fontWeight: '700', color: '#9bA2a8', marginLeft: 17, marginBottom: 19 }, navItem: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 49, paddingHorizontal: 17, borderRadius: 9, marginBottom: 7 }, navActive: { backgroundColor: '#fff0f1' }, navText: { fontSize: 14, fontWeight: '500', color: '#6e7982', flex: 1 }, activeDot: { height: 6, width: 6, borderRadius: 3, backgroundColor: C.red }, navDivider: { height: 1, backgroundColor: C.border, marginHorizontal: 17, marginVertical: 22 },
  assistantPromo: { marginHorizontal: 24, padding: 20, backgroundColor: '#fff5f4', borderRadius: 14, borderWidth: 1, borderColor: '#ffe6e5' }, sparkleBox: { width: 38, height: 38, borderRadius: 10, backgroundColor: '#ffe3e3', alignItems: 'center', justifyContent: 'center', marginBottom: 13 }, promoTitle: { fontSize: 18, fontWeight: '700', lineHeight: 25, letterSpacing: -0.5, color: C.ink }, promoBody: { fontSize: 12, lineHeight: 19, color: '#8a7474', marginTop: 8 },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 30, paddingHorizontal: 22, paddingVertical: 24, borderTopWidth: 1, borderColor: C.border }, avatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#f4e9e3', alignItems: 'center', justifyContent: 'center' }, avatarText: { fontSize: 12, fontWeight: '700', color: '#946c57' }, profileName: { fontSize: 13, fontWeight: '700', color: C.ink }, profileSub: { fontSize: 10, color: C.muted, marginTop: 4 }, headerAvatar: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#f4e9e3', alignItems: 'center', justifyContent: 'center' },
  topbar: { height: 78, backgroundColor: '#fff', borderBottomWidth: 1, borderColor: C.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, topbarLabel: { fontSize: 12, color: '#858e95' }, breadcrumb: { fontSize: 12, color: C.ink, fontWeight: '500' }, demoBadge: { flexDirection: 'row', gap: 6, backgroundColor: '#f4f5f6', paddingVertical: 6, paddingHorizontal: 9, borderRadius: 5, alignItems: 'center' }, demoDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#89949b' }, demoText: { fontSize: 9, fontWeight: '700', letterSpacing: 1, color: '#77828a' }, iconButton: { width: 38, height: 38, justifyContent: 'center', alignItems: 'center' }, notificationDot: { position: 'absolute', right: 8, top: 6, width: 7, height: 7, borderRadius: 4, backgroundColor: C.red, borderWidth: 1.5, borderColor: '#fff' },
  scroll: { flex: 1 }, content: { alignItems: 'center' }, contentInner: { width: '100%', maxWidth: 1260 }, eyebrow: { fontSize: 9, fontWeight: '700', letterSpacing: 1.6, color: '#939ba2', marginBottom: 9 }, heading: { fontWeight: '700', color: C.ink, letterSpacing: -1.2 }, subtitle: { fontSize: 14, color: '#828a92', marginTop: 7 }, dateChip: { flexDirection: 'row', alignItems: 'center', gap: 9, borderWidth: 1, borderColor: '#e8ebee', borderRadius: 7, paddingVertical: 9, paddingHorizontal: 12, backgroundColor: '#fff' }, dateText: { fontSize: 11, color: '#78818a' },
  grid: { flexDirection: 'row', gap: 22, alignItems: 'stretch' }, stack: { flexDirection: 'column' }, mainColumn: { minWidth: 0 }, secondaryColumn: { minWidth: 0 },
  panel: { padding: 23, borderRadius: 15, backgroundColor: '#fff', borderWidth: 1, borderColor: '#eaedf0' }, panelTitle: { fontSize: 15, fontWeight: '700', color: C.ink, letterSpacing: -0.25 }, muted: { fontSize: 12, color: C.muted, lineHeight: 20 }, mutedSmall: { fontSize: 10, color: '#939ba2' }, inlineButton: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 28 }, redLink: { fontSize: 12, color: C.red, fontWeight: '600' },
  balanceCard: { minHeight: 254, padding: 27, borderRadius: 16, overflow: 'hidden', justifyContent: 'center' }, heroCircle: { position: 'absolute', height: 480, width: 480, borderRadius: 240, backgroundColor: 'rgba(255,255,255,0.055)', top: -160, right: -230 }, heroCircleTwo: { position: 'absolute', height: 380, width: 380, borderRadius: 190, backgroundColor: 'rgba(255,255,255,0.045)', bottom: -290, left: 40 }, heroIcon: { width: 29, height: 29, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.13)', alignItems: 'center', justifyContent: 'center' }, balanceLabel: { color: '#ffe8eb', fontSize: 13, fontWeight: '500' }, eyeButton: { width: 32, height: 32, justifyContent: 'center', alignItems: 'center' }, currency: { fontSize: 20, color: '#ffcbd1', fontWeight: '400' }, balance: { color: '#fff', fontWeight: '600', letterSpacing: -1.8, fontVariant: ['tabular-nums'] }, balanceHint: { fontSize: 11, color: '#ffcbd1' }, balanceDivider: { height: 1, backgroundColor: 'rgba(255,255,255,0.19)', marginTop: 25, marginBottom: 18 }, accountLabel: { fontSize: 12, color: '#fff', fontWeight: '600' }, accountNumber: { fontSize: 11, color: '#ffbec8' }, accountDetails: { fontSize: 10, color: '#ffe3e7' },
  cardPanel: { padding: 19 }, bankCard: { minHeight: 151, borderRadius: 10, padding: 17, overflow: 'hidden', justifyContent: 'space-between' }, cardArc: { position: 'absolute', width: 210, height: 260, borderWidth: 25, borderColor: 'rgba(255,255,255,0.04)', borderRadius: 120, right: -70, top: -80, transform: [{ rotate: '30deg' }] }, cardBrand: { fontSize: 16, color: '#fff', fontWeight: '800', letterSpacing: -0.3 }, chip: { width: 26, height: 21, borderRadius: 4, borderWidth: 1, borderColor: '#c3b39a', backgroundColor: '#d8cdbb', marginTop: 12, overflow: 'hidden', justifyContent: 'center' }, chipLine: { height: 1, width: '100%', backgroundColor: '#9a8b73' }, cardNumber: { fontSize: 13, letterSpacing: 1.5, color: '#e2e6e8', marginTop: 12 }, cardHolder: { fontSize: 8, letterSpacing: 1.5, color: '#b5bec4', marginTop: 8 }, visa: { color: '#f0f2f4', fontSize: 22, fontWeight: '800', fontStyle: 'italic', letterSpacing: -1, marginTop: 5 }, statusDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#38a785' }, cardStatus: { fontSize: 10, color: '#76828a' },
  quickActions: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 20, gap: 8 }, quickAction: { alignItems: 'center', gap: 10, flex: 1 }, quickIcon: { height: 48, width: 48, backgroundColor: '#fff1f2', borderRadius: 16, justifyContent: 'center', alignItems: 'center' }, quickLabel: { fontSize: 12, fontWeight: '500', color: '#53616c' },
  transaction: { flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: 1, borderBottomColor: '#f0f2f4', paddingVertical: 15 }, transactionIcon: { width: 38, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center' }, transactionName: { fontSize: 12, fontWeight: '600', color: '#36434d' }, transactionCategory: { fontSize: 10, color: '#99a0a6', marginTop: 5 }, transactionDate: { fontSize: 10, color: '#929ba3' }, transactionAmount: { fontSize: 12, fontWeight: '600', color: '#39454e', textAlign: 'right', fontVariant: ['tabular-nums'] }, tableLabel: { fontSize: 8, fontWeight: '500', color: '#a4abb2', letterSpacing: 1.2 },
  goalIcon: { width: 35, height: 35, borderRadius: 12, backgroundColor: '#fcf3e8', alignItems: 'center', justifyContent: 'center' }, goalTitle: { fontSize: 12, color: '#46535d', fontWeight: '600', marginTop: 14, marginBottom: 5 }, goalAmount: { fontSize: 17, color: C.ink, fontWeight: '700' }, goalOf: { fontSize: 11, color: '#a0a7ad', fontWeight: '400' }, goalPercent: { fontSize: 11, color: C.red, fontWeight: '600' }, progressTrack: { height: 6, borderRadius: 4, backgroundColor: '#f4e9eb', marginTop: 12, overflow: 'hidden' }, progressFill: { width: '72%', height: 6, borderRadius: 4, backgroundColor: '#e74251' },
  insightCard: { padding: 23, backgroundColor: '#f1eeeb', borderRadius: 15, overflow: 'hidden', borderWidth: 1, borderColor: '#eae5e1' }, insightLabel: { fontSize: 8, letterSpacing: 1.3, color: '#a7786e', fontWeight: '700' }, insightTitle: { fontSize: 23, lineHeight: 29, letterSpacing: -0.8, fontWeight: '600', color: '#3c3937', marginTop: 15 }, insightBody: { fontSize: 11, lineHeight: 18, color: '#999088', marginTop: 10 }, assistantButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, borderTopWidth: 1, borderTopColor: '#ded8d1', marginTop: 18 }, assistantButtonText: { fontSize: 11, fontWeight: '600', color: '#514b46' },
  footerNote: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, marginTop: 28 }, footerText: { fontSize: 10, color: '#a1a8ae', flexShrink: 1 }, floatingChat: { position: 'absolute', right: 26, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 19, height: 49, backgroundColor: C.red, borderRadius: 25, boxShadow: '0 5px 18px rgba(211,24,47,0.22)' }, floatingChatText: { color: '#fff', fontSize: 13, fontWeight: '600' }, onlineDot: { position: 'absolute', top: 0, right: 2, width: 10, height: 10, borderRadius: 5, backgroundColor: '#6fca9b', borderWidth: 2, borderColor: '#f7f8fa' },
  bottomNav: { flexDirection: 'row', backgroundColor: '#fff', paddingTop: 11, borderTopWidth: 1, borderColor: '#e9edf0' }, bottomItem: { flex: 1, gap: 5, alignItems: 'center', paddingTop: 5, paddingBottom: 3 }, bottomLabel: { fontSize: 10, color: '#858e96' }, bottomActive: { position: 'absolute', top: -11, height: 3, width: 25, borderBottomLeftRadius: 2, borderBottomRightRadius: 2, backgroundColor: C.red },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(18,29,38,0.42)', justifyContent: 'center', alignItems: 'center', padding: 20 }, infoModal: { width: '100%', maxWidth: 440, backgroundColor: '#fff', borderRadius: 23, padding: 28 }, infoTitle: { fontSize: 23, lineHeight: 30, fontWeight: '700', color: C.ink, marginTop: 23, marginBottom: 14 }, infoBody: { fontSize: 14, lineHeight: 23, color: '#75808a' }, primaryButton: { minHeight: 48, borderRadius: 10, backgroundColor: C.red, paddingHorizontal: 21, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 10 }, primaryText: { fontSize: 14, color: '#fff', fontWeight: '600' }, resetButton: { minHeight: 46, borderWidth: 1, borderColor: '#f7dfe2', backgroundColor: '#fff4f5', borderRadius: 10, flexDirection: 'row', gap: 8, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14 }, resetText: { fontSize: 13, color: C.red, fontWeight: '600' }, secondaryButton: { minHeight: 48, borderWidth: 1, borderColor: '#f7dfe2', backgroundColor: '#fff4f5', borderRadius: 10, flexDirection: 'row', gap: 10, justifyContent: 'center', alignItems: 'center' }, detailRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 14, paddingVertical: 21, borderBottomWidth: 1, borderColor: C.border }, detailValue: { fontSize: 12, fontWeight: '600', color: C.ink, flexShrink: 1, textAlign: 'right' },
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 13, backgroundColor: C.bg, borderWidth: 1, borderColor: C.border, borderRadius: 10 }, searchInput: { flex: 1, paddingVertical: 14, fontSize: 13, color: C.ink }, filter: { paddingVertical: 9, paddingHorizontal: 15, borderRadius: 20, backgroundColor: '#f6f7f8' }, filterActive: { backgroundColor: C.pink }, filterText: { fontSize: 12, color: C.muted, fontWeight: '600' }, empty: { paddingVertical: 50, alignItems: 'center', gap: 12 }, activitySummary: { padding: 25, borderRadius: 15, borderWidth: 1, borderColor: C.border, backgroundColor: '#fff', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 20, marginBottom: 22 }, summaryAmount: { fontSize: 28, fontWeight: '700', color: C.ink, marginTop: 9, letterSpacing: -0.7 },
});
