/**
 * Invest: a simulated US stock market of fictional companies.
 *
 *   market  → status (open / closed and when it reopens), portfolio, stock list
 *   order   → buy or sell, amount in SGD, USD or shares with live conversion
 *   review  → a server-signed quote (price + USD/SGD rate, valid 2 minutes)
 *   done    → receipt
 *
 * ── SECURITY ──
 * Prices come only from the server.  The order the user signs with Face ID
 * contains the signed quote; the gateway checks the quote and market hours
 * before the challenge and again at redeem, and commitWithReceipt applies the
 * order only after that.  Same path as a transfer.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { formatMoney, parseAmountToCents } from '../lib/banking';
import {
  formatFxRate, formatShares, parseShareUnits, sgdCentsForShares, orderShareUnits, usdCentsForShares,
  type AmountType, type OrderSide, type StockOrderPayload,
} from '../lib/market';
import { stockOrderProblem } from '../lib/approval';
import { fetchMarket, fetchQuote, type MarketSnapshot, type StockSnapshot } from '../lib/marketClient';
import { useBank, useLedger } from '../context/BankContext';
import BiometricChallengeModal from './BiometricChallengeModal';
import type { BiometricAuthResult } from '../context/BiometricContext';

type Stage = 'market' | 'order' | 'review' | 'done';
type Props = { visible: boolean; onClose: () => void };

const AMOUNT_LABELS: Record<AmountType, string> = { sgd: 'SGD', usd: 'USD', shares: 'Shares' };

/** Share units for what the user typed, at a price and rate; null if the input is not a valid amount. */
function unitsFor(amount: string, type: AmountType, side: OrderSide, priceUsdCents: number, fxRateMicros: number, heldUnits: number): number | null {
  if (type === 'shares') return parseShareUnits(amount);
  const cents = parseAmountToCents(amount);
  return cents === null ? null : orderShareUnits(side, { type, cents }, priceUsdCents, fxRateMicros, heldUnits);
}

const pct = (bps: number) => `${bps >= 0 ? '+' : ''}${(bps / 100).toFixed(2)}%`;

export default function InvestModal(props: Props) {
  return props.visible ? <InvestSession {...props} /> : null;
}

function InvestSession({ visible, onClose }: Props) {
  const bank = useBank();
  const { commitWithReceipt } = useLedger();
  const { width, height } = useWindowDimensions();
  const compact = width < 600;
  const [stage, setStage] = useState<Stage>('market');
  const [market, setMarket] = useState<MarketSnapshot | null>(null);
  const [loadError, setLoadError] = useState('');
  const [symbol, setSymbol] = useState<string | null>(null);
  const [side, setSide] = useState<OrderSide>('buy');
  const [amountType, setAmountType] = useState<AmountType>('sgd');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [quoting, setQuoting] = useState(false);
  const [order, setOrder] = useState<StockOrderPayload | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [bioVisible, setBioVisible] = useState(false);
  const [result, setResult] = useState('');
  const scrollRef = useRef<ScrollView>(null);

  const applyMarket = useCallback((next: Awaited<ReturnType<typeof fetchMarket>>) => {
    if (next.ok) { setMarket(next); setLoadError(''); } else setLoadError(next.error);
  }, []);
  const load = useCallback(() => fetchMarket().then(applyMarket), [applyMarket]);

  // Refresh prices every 15 s while browsing; tick every second for the quote countdown.
  useEffect(() => {
    let active = true;
    const refresh = () => { void fetchMarket().then(next => { if (active) applyMarket(next); }); };
    refresh();
    const refreshTimer = setInterval(refresh, 15_000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { active = false; clearInterval(refreshTimer); clearInterval(tick); };
  }, [applyMarket]);

  const stock = market?.stocks.find(s => s.symbol === symbol) ?? null;
  const holding = bank.holdings.find(h => h.symbol === symbol);
  const heldUnits = holding?.shareUnits ?? 0;
  const priceOf = (sym: string) => market?.stocks.find(s => s.symbol === sym)?.priceUsdCents;

  const openStock = (s: StockSnapshot, nextSide: OrderSide = 'buy') => {
    setSymbol(s.symbol); setSide(nextSide); setAmountType(nextSide === 'sell' ? 'shares' : 'sgd');
    setAmount(''); setError(''); setStage('order');
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  /** Ask the server for a signed quote and size the order at its exact price. */
  const review = async () => {
    if (!stock || !market) return;
    setError('');
    const indicative = unitsFor(amount, amountType, side, stock.priceUsdCents, market.fxRateMicros, heldUnits);
    if (indicative === null) { setError(amountType === 'shares' ? 'Enter a number of shares with up to 4 decimal places.' : 'Enter an amount with up to 2 decimal places.'); return; }
    setQuoting(true);
    const quoted = await fetchQuote(stock.symbol);
    setQuoting(false);
    if (!quoted.ok) { setError(quoted.error); if (quoted.reason === 'market_closed') void load(); return; }
    const q = quoted.quote;
    const shareUnits = unitsFor(amount, amountType, side, q.priceUsdCents, q.fxRateMicros, heldUnits);
    if (!shareUnits || shareUnits <= 0) { setError('That amount is too small to buy or sell any shares (the minimum is 0.0001 shares).'); return; }
    const next: StockOrderPayload = {
      side, symbol: q.symbol, shareUnits, priceUsdCents: q.priceUsdCents, fxRateMicros: q.fxRateMicros, quoteExpiresAt: q.expiresAt, quote: q.token,
    };
    const problem = stockOrderProblem(next, bank.balanceCents, heldUnits);
    if (problem) { setError(problem); return; }
    setOrder(next); setStage('review');
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const onBiometric = async (bio: BiometricAuthResult) => {
    setBioVisible(false);
    if (!order) return;
    if (!bio.success || !bio.receipt) { setError(bio.reason); return; }
    const outcome = await commitWithReceipt(bio.receipt, { type: 'prepare_stock_order', order });
    if (!outcome.ok) {
      setError(outcome.reason === 'market_closed' ? 'The US market closed before this order settled. Nothing was bought or sold.'
        : outcome.reason === 'quote_expired' ? 'The price expired before this order settled. Refresh the price and try again.'
        : outcome.reason === 'insufficient_balance_or_invalid' ? 'Your balance or holdings changed. Nothing was bought or sold.'
        : 'The bank could not confirm this order. Nothing was bought or sold.');
      return;
    }
    const sgd = formatMoney(sgdCentsForShares(order.priceUsdCents, order.shareUnits, order.fxRateMicros));
    setResult(`${order.side === 'buy' ? 'Bought' : 'Sold'} ${formatShares(order.shareUnits)} ${order.symbol} shares for SGD ${sgd}.`);
    setStage('done');
    void load();
  };

  const secondsLeft = order ? Math.max(0, Math.ceil((order.quoteExpiresAt - now) / 1000)) : 0;

  // Live conversion preview at the latest listed price (the review uses the signed quote).
  let preview = '';
  if (stage === 'order' && stock && market && amount.trim()) {
    const units = unitsFor(amount, amountType, side, stock.priceUsdCents, market.fxRateMicros, heldUnits);
    if (units && units > 0) {
      const usd = usdCentsForShares(stock.priceUsdCents, units);
      const sgd = sgdCentsForShares(stock.priceUsdCents, units, market.fxRateMicros);
      preview = `≈ ${formatShares(units)} shares · USD ${formatMoney(usd)} · SGD ${formatMoney(sgd)}`;
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <SafeAreaProvider style={styles.safeFrame}>
      <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView behavior="padding" style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close Invest" accessibilityRole="button" />
        <View style={[styles.modal, { maxHeight: height * 0.92 }, compact && styles.compactModal]} accessibilityViewIsModal>
          <View style={styles.header}>
            <View style={styles.headingRow}>
              {stage === 'order' || stage === 'review' ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => { setError(''); setStage(stage === 'review' ? 'order' : 'market'); }} style={styles.backButton}>
                  <Ionicons name="arrow-back" size={21} color="#1c2930" />
                </Pressable>
              ) : <View style={styles.headerIcon}><Ionicons name="trending-up-outline" size={22} color="#e52032" /></View>}
              <View>
                <Text style={styles.eyebrow}>INVEST · DEMO US MARKET</Text>
                <Text style={styles.title}>{stage === 'market' ? 'Invest' : stage === 'order' ? `${side === 'buy' ? 'Buy' : 'Sell'} ${symbol}` : stage === 'review' ? 'Review order' : 'All done'}</Text>
              </View>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close Invest" onPress={onClose} style={styles.closeButton}>
              <Ionicons name="close" size={22} color="#778087" />
            </Pressable>
          </View>

          <ScrollView ref={scrollRef} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={[styles.content, compact && styles.compactContent]}>
            {!market ? (
              <View style={styles.loading}>{loadError ? <Text style={styles.error}>{loadError}</Text> : <ActivityIndicator color="#e52032" />}</View>
            ) : stage === 'market' ? (
              <>
                <StatusBanner status={market.status} fxRateMicros={market.fxRateMicros} />
                {bank.holdings.length > 0 && (
                  <View style={styles.section}>
                    <Text style={styles.sectionLabel}>YOUR PORTFOLIO</Text>
                    {bank.holdings.map(h => {
                      const price = priceOf(h.symbol);
                      const value = price ? sgdCentsForShares(price, h.shareUnits, market.fxRateMicros) : null;
                      const gain = value === null ? null : value - h.costSgdCents;
                      return (
                        <View key={h.symbol} style={styles.row}>
                          <View style={styles.flex}>
                            <Text style={styles.rowTitle}>{h.symbol}</Text>
                            <Text style={styles.rowDetail}>{formatShares(h.shareUnits)} shares · cost SGD {formatMoney(h.costSgdCents)}</Text>
                          </View>
                          <View style={styles.rowRight}>
                            <Text style={styles.rowTitle}>{value === null ? '—' : `SGD ${formatMoney(value)}`}</Text>
                            {gain !== null && <Text style={[styles.rowDetail, gain >= 0 ? styles.up : styles.down]}>{gain >= 0 ? '+' : '−'}SGD {formatMoney(Math.abs(gain))}</Text>}
                          </View>
                          <Pressable accessibilityRole="button" accessibilityLabel={`Sell ${h.symbol}`} disabled={!market.status.open}
                            onPress={() => { const s = market.stocks.find(x => x.symbol === h.symbol); if (s) openStock(s, 'sell'); }}
                            style={[styles.smallButton, !market.status.open && styles.disabled]}>
                            <Text style={styles.smallButtonText}>Sell</Text>
                          </Pressable>
                        </View>
                      );
                    })}
                  </View>
                )}
                <Text style={styles.sectionLabel}>FICTIONAL US COMPANIES</Text>
                {market.stocks.map(s => (
                  <Pressable key={s.symbol} accessibilityRole="button" accessibilityLabel={`${s.name}, ${s.symbol}`} onPress={() => openStock(s)} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                    <View style={styles.flex}>
                      <Text style={styles.rowTitle}>{s.symbol} <Text style={styles.rowName}>{s.name}</Text></Text>
                      <Text style={styles.rowDetail}>{s.sector}</Text>
                    </View>
                    <Sparkline points={s.sparkline} up={s.changeBps >= 0} />
                    <View style={styles.rowRight}>
                      <Text style={styles.rowTitle}>USD {formatMoney(s.priceUsdCents)}</Text>
                      <Text style={[styles.rowDetail, s.changeBps >= 0 ? styles.up : styles.down]}>{pct(s.changeBps)}</Text>
                    </View>
                  </Pressable>
                ))}
              </>
            ) : stage === 'order' && stock ? (
              <>
                <StatusBanner status={market.status} fxRateMicros={market.fxRateMicros} />
                <View style={styles.quoteCard}>
                  <Text style={styles.rowTitle}>{stock.name}</Text>
                  <Text style={styles.bigPrice}>USD {formatMoney(stock.priceUsdCents)}</Text>
                  <Text style={styles.muted}>≈ SGD {formatMoney(sgdCentsForShares(stock.priceUsdCents, 10_000, market.fxRateMicros))} per share · {pct(stock.changeBps)} {market.status.open ? 'today' : 'in the last session'}</Text>
                  <Sparkline points={stock.sparkline} up={stock.changeBps >= 0} large />
                  <Text style={styles.muted}>You hold {formatShares(heldUnits)} shares · Available SGD {formatMoney(bank.balanceCents)}</Text>
                </View>
                <View style={styles.chipsRow}>
                  {(['buy', 'sell'] as const).map(s => (
                    <Pressable key={s} accessibilityRole="button" accessibilityState={{ selected: side === s }} onPress={() => { setSide(s); setError(''); }} style={[styles.chip, side === s && styles.chipSelected]}>
                      <Text style={[styles.chipText, side === s && styles.redText]}>{s === 'buy' ? 'Buy' : 'Sell'}</Text>
                    </Pressable>
                  ))}
                </View>
                <Text style={[styles.label, { marginTop: 18 }]}>Amount in</Text>
                <View style={styles.chipsRow}>
                  {(['sgd', 'usd', 'shares'] as const).map(t => (
                    <Pressable key={t} accessibilityRole="button" accessibilityState={{ selected: amountType === t }} onPress={() => { setAmountType(t); setAmount(''); setError(''); }} style={[styles.chip, amountType === t && styles.chipSelected]}>
                      <Text style={[styles.chipText, amountType === t && styles.redText]}>{AMOUNT_LABELS[t]}</Text>
                    </Pressable>
                  ))}
                  {side === 'sell' && heldUnits > 0 && (
                    <Pressable accessibilityRole="button" onPress={() => { setAmountType('shares'); setAmount(formatShares(heldUnits)); setError(''); }} style={styles.chip}>
                      <Text style={styles.chipText}>All</Text>
                    </Pressable>
                  )}
                </View>
                <View style={[styles.amountBox, !!error && styles.inputError]}>
                  <Text style={styles.currency}>{AMOUNT_LABELS[amountType]}</Text>
                  <TextInput accessibilityLabel={`Amount in ${AMOUNT_LABELS[amountType]}`} placeholder={amountType === 'shares' ? '0.0000' : '0.00'} placeholderTextColor="#a6aaad"
                    value={amount} onChangeText={v => { setAmount(v); setError(''); }} keyboardType="decimal-pad" maxLength={14} style={styles.amountInput} returnKeyType="done" onSubmitEditing={() => { void review(); }} />
                </View>
                {!!preview && <Text style={styles.preview}>{preview}</Text>}
                {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
                <Pressable accessibilityRole="button" disabled={quoting || !market.status.open} onPress={() => { void review(); }} style={({ pressed }) => [styles.primaryButton, (quoting || !market.status.open) && styles.disabled, pressed && styles.pressed]}>
                  {quoting ? <ActivityIndicator color="#ffffff" /> : <Text style={styles.primaryText}>Get price & review</Text>}
                </Pressable>
              </>
            ) : stage === 'review' && order ? (
              <>
                <Text style={styles.intro}>Your price is held for {secondsLeft > 0 ? `${secondsLeft} s` : 'no longer'}. Face ID confirms the order at exactly this price and rate.</Text>
                <View style={styles.reviewAmount}>
                  <Text style={styles.muted}>{order.side === 'buy' ? 'You pay' : 'You receive'}</Text>
                  <Text style={styles.largeAmount}><Text style={styles.largeCurrency}>SGD </Text>{formatMoney(sgdCentsForShares(order.priceUsdCents, order.shareUnits, order.fxRateMicros))}</Text>
                </View>
                <View style={styles.receiptCard}>
                  <Detail label="Order" value={`${order.side === 'buy' ? 'Buy' : 'Sell'} ${formatShares(order.shareUnits)} ${order.symbol}`} bold />
                  <Detail label="Price per share" value={`USD ${formatMoney(order.priceUsdCents)}`} />
                  <Detail label="Order value" value={`USD ${formatMoney(usdCentsForShares(order.priceUsdCents, order.shareUnits))}`} />
                  <Detail label="Exchange rate" value={`1 USD = ${formatFxRate(order.fxRateMicros)} SGD`} />
                  <Detail label="Fee" value="SGD 0.00" />
                  <View style={styles.divider} />
                  <Detail label={order.side === 'buy' ? 'Total cost' : 'Total proceeds'} value={`SGD ${formatMoney(sgdCentsForShares(order.priceUsdCents, order.shareUnits, order.fxRateMicros))}`} bold />
                </View>
                {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
                {secondsLeft > 0 ? (
                  <Pressable accessibilityRole="button" onPress={() => { setError(''); setBioVisible(true); }} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}>
                    <Ionicons name="scan-outline" size={17} color="#ffffff" /><Text style={styles.primaryText}>Confirm & verify Face ID</Text>
                  </Pressable>
                ) : (
                  <Pressable accessibilityRole="button" disabled={quoting} onPress={() => { void review(); }} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}>
                    {quoting ? <ActivityIndicator color="#ffffff" /> : <Text style={styles.primaryText}>Price expired · Refresh price</Text>}
                  </Pressable>
                )}
              </>
            ) : stage === 'done' ? (
              <>
                <View style={styles.successTop}>
                  <View style={styles.successCircle}><Ionicons name="checkmark" size={35} color="#ffffff" /></View>
                  <Text style={styles.successTitle}>Order completed</Text>
                  <Text style={styles.successSubtitle}>{result}</Text>
                </View>
                <Pressable accessibilityRole="button" onPress={() => { setStage('market'); setOrder(null); setAmount(''); }} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}>
                  <Text style={styles.primaryText}>Back to Invest</Text>
                </Pressable>
              </>
            ) : null}
            <View style={styles.demoNote}><Ionicons name="shield-checkmark-outline" size={14} color="#90989d" /><Text style={styles.demoNoteText}>Simulated market of fictional companies. Not investment advice. No real money or shares.</Text></View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      </SafeAreaView>
      </SafeAreaProvider>
      {order && (
        <BiometricChallengeModal
          visible={bioVisible}
          actionLabel={`${order.side} ${formatShares(order.shareUnits)} ${order.symbol} shares for SGD ${formatMoney(sgdCentsForShares(order.priceUsdCents, order.shareUnits, order.fxRateMicros))}`}
          draft={{ type: 'prepare_stock_order', order }}
          onResult={r => { void onBiometric(r); }}
          onClose={() => setBioVisible(false)}
        />
      )}
    </Modal>
  );
}

function StatusBanner({ status, fxRateMicros }: { status: MarketSnapshot['status']; fxRateMicros: number }) {
  return (
    <View style={[styles.banner, status.open ? styles.bannerOpen : styles.bannerClosed]}>
      <Ionicons name={status.open ? 'radio-button-on' : 'moon-outline'} size={15} color={status.open ? '#28886a' : '#8a6d1f'} />
      <Text style={styles.bannerText}>
        {status.open ? (status.alwaysOpen ? 'Market open 24/7 (demo hours)' : 'US market open') : status.message}
        {`  ·  1 USD = ${formatFxRate(fxRateMicros)} SGD (demo rate)`}
      </Text>
    </View>
  );
}

/** A tiny price chart from plain Views (no native chart dependency). */
function Sparkline({ points, up, large = false }: { points: number[]; up: boolean; large?: boolean }) {
  const min = Math.min(...points);
  const range = Math.max(1, Math.max(...points) - min);
  const h = large ? 56 : 24;
  return (
    <View style={[styles.spark, { height: h, width: large ? '100%' : 64 }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {points.map((p, i) => (
        <View key={i} style={[styles.sparkBar, { height: Math.max(2, ((p - min) / range) * h), backgroundColor: up ? '#7cc3a5' : '#f19aa3' }]} />
      ))}
    </View>
  );
}

function Detail({ label, value, bold = false }: { label: string; value: string; bold?: boolean }) {
  return <View style={styles.detailRow}><Text style={styles.detailLabel}>{label}</Text><Text style={[styles.detailValue, bold && styles.bold]}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  safeFrame: { flex: 1, backgroundColor: 'rgba(15, 25, 33, 0.46)' },
  safeArea: { flex: 1 },
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20 },
  modal: { width: '100%', maxWidth: 560, flexShrink: 1, backgroundColor: '#ffffff', borderRadius: 26, overflow: 'hidden', shadowColor: '#14242e', shadowOpacity: 0.16, shadowRadius: 35, elevation: 20 },
  compactModal: { borderRadius: 22 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 26, paddingVertical: 22, borderBottomWidth: 1, borderBottomColor: '#eef0f2' },
  headingRow: { flexDirection: 'row', alignItems: 'center', gap: 13, flexShrink: 1 },
  headerIcon: { height: 45, width: 45, borderRadius: 15, backgroundColor: '#fff0f1', alignItems: 'center', justifyContent: 'center' },
  backButton: { height: 40, width: 34, alignItems: 'center', justifyContent: 'center' },
  closeButton: { height: 38, width: 38, backgroundColor: '#f5f6f7', borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  eyebrow: { color: '#8b9499', fontSize: 9, fontWeight: '700', letterSpacing: 1.6, marginBottom: 4 },
  title: { color: '#1c2930', fontSize: 23, fontWeight: '700', letterSpacing: -0.6 },
  content: { padding: 28, paddingTop: 22 },
  compactContent: { padding: 18 },
  loading: { paddingVertical: 50, alignItems: 'center' },
  flex: { flex: 1, minWidth: 0 },
  banner: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', padding: 12, borderRadius: 12, marginBottom: 20 },
  bannerOpen: { backgroundColor: '#eaf5ef' },
  bannerClosed: { backgroundColor: '#fbf4e2' },
  bannerText: { flex: 1, fontSize: 11, lineHeight: 16, color: '#4d5a62' },
  section: { marginBottom: 22 },
  sectionLabel: { fontSize: 9, fontWeight: '700', letterSpacing: 1.4, color: '#9ba3a8', marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: '#f0f2f4' },
  rowRight: { alignItems: 'flex-end' },
  rowTitle: { fontSize: 13, fontWeight: '700', color: '#2b3740' },
  rowName: { fontWeight: '400', color: '#66727a' },
  rowDetail: { fontSize: 11, color: '#909aa1', marginTop: 3 },
  up: { color: '#28886a' },
  down: { color: '#d82435' },
  smallButton: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, backgroundColor: '#fff0f1' },
  smallButtonText: { fontSize: 11, color: '#e52032', fontWeight: '600' },
  disabled: { opacity: 0.45 },
  spark: { flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  sparkBar: { flex: 1, borderRadius: 1 },
  quoteCard: { borderWidth: 1, borderColor: '#e9ecee', borderRadius: 16, padding: 17, gap: 8, marginBottom: 20 },
  bigPrice: { fontSize: 28, fontWeight: '700', color: '#1c2930', letterSpacing: -0.8 },
  muted: { color: '#7b858d', fontSize: 12 },
  label: { fontSize: 12, fontWeight: '600', color: '#3b454c', marginBottom: 9 },
  chipsRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: { borderWidth: 1, borderColor: '#e8ebed', borderRadius: 8, paddingHorizontal: 16, paddingVertical: 10 },
  chipSelected: { borderColor: '#f4b9bf', backgroundColor: '#fff4f5' },
  chipText: { fontSize: 12, fontWeight: '500', color: '#747e86' },
  redText: { color: '#e52032' },
  amountBox: { minHeight: 65, flexDirection: 'row', alignItems: 'center', borderRadius: 12, borderWidth: 1, borderColor: '#e5e8eb', paddingHorizontal: 15, gap: 12, marginTop: 16 },
  inputError: { borderColor: '#e52032' },
  currency: { fontSize: 14, fontWeight: '600', color: '#69767f' },
  amountInput: { flex: 1, minWidth: 0, fontSize: 28, fontWeight: '600', color: '#1c2930', paddingVertical: 13 },
  preview: { fontSize: 12, color: '#53616c', marginTop: 10 },
  error: { fontSize: 11, color: '#d82435', marginTop: 8, lineHeight: 16 },
  primaryButton: { backgroundColor: '#e52032', borderRadius: 12, minHeight: 51, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 16, marginTop: 18 },
  primaryText: { fontSize: 13, fontWeight: '700', color: '#ffffff' },
  pressed: { opacity: 0.85 },
  intro: { color: '#7b858d', fontSize: 12, lineHeight: 18, marginBottom: 20 },
  reviewAmount: { alignItems: 'center', marginBottom: 24 },
  largeAmount: { color: '#1c2930', fontSize: 34, letterSpacing: -1.2, fontWeight: '700', marginTop: 8 },
  largeCurrency: { fontSize: 18, fontWeight: '500', color: '#79848b', letterSpacing: 0 },
  receiptCard: { borderWidth: 1, borderColor: '#e9ecee', borderRadius: 16, padding: 19, gap: 15 },
  detailRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 18 },
  detailLabel: { color: '#849099', fontSize: 12, flexShrink: 1 },
  detailValue: { color: '#45515a', fontSize: 12, textAlign: 'right', flex: 1, lineHeight: 17 },
  bold: { fontWeight: '700', color: '#26343c' },
  divider: { height: 1, backgroundColor: '#edf0f2' },
  successTop: { alignItems: 'center', paddingTop: 8, marginBottom: 10 },
  successCircle: { height: 65, width: 65, borderRadius: 33, backgroundColor: '#409a73', justifyContent: 'center', alignItems: 'center', marginBottom: 18 },
  successTitle: { fontSize: 24, color: '#22313a', fontWeight: '700', letterSpacing: -0.7 },
  successSubtitle: { fontSize: 13, color: '#76828a', marginTop: 8, textAlign: 'center', lineHeight: 19 },
  demoNote: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 20 },
  demoNoteText: { fontSize: 10, color: '#90989d', flexShrink: 1, textAlign: 'center' },
});
