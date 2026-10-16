import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G } from 'react-native-svg';
import { formatMoney } from '../lib/banking';
import { summarizeSpending } from '../lib/spending';

/**
 * Activity page: a donut chart of money out by type (transfers, stocks, food
 * and beverages, ...) with each type's share, amount and count.
 */

type Props = {
  transactions: readonly { id: string; category: string; cents: number }[];
  hidden: boolean;
  /** Stack the chart above the legend on narrow screens. */
  narrow: boolean;
};

const SIZE = 168;
const STROKE = 28;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const CENTER = SIZE / 2;

export default function SpendingChart({ transactions, hidden, narrow }: Props) {
  const { slices, totalOutCents, totalInCents } = useMemo(() => summarizeSpending(transactions), [transactions]);
  // Each arc starts where the previous one ends.
  const arcs = useMemo(() => slices.reduce<(typeof slices[number] & { length: number; offset: number })[]>((list, slice) => {
    const previous = list.at(-1);
    return [...list, { ...slice, length: slice.cents / totalOutCents * CIRCUMFERENCE, offset: previous ? previous.offset + previous.length : 0 }];
  }, []), [slices, totalOutCents]);
  const money = (cents: number) => hidden ? '••••' : `SGD ${formatMoney(cents)}`;
  const summary = slices.map(slice => `${slice.label} ${slice.percent}%`).join(', ');

  return (
    <View style={styles.panel}>
      <Text style={styles.title}>Where your money goes</Text>
      <Text style={styles.muted}>Spending by type across your transactions.</Text>
      {!slices.length ? <Text style={[styles.muted, { marginTop: 18 }]}>No spending yet.</Text> : (
        <View style={[styles.body, narrow && styles.stack]}>
          <View accessible accessibilityRole="image" accessibilityLabel={`Spending breakdown: ${summary}`} style={styles.chart}>
            <Svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`}>
              <Circle cx={CENTER} cy={CENTER} r={RADIUS} stroke="#f0f2f4" strokeWidth={STROKE} fill="none" />
              <G rotation={-90} origin={`${CENTER}, ${CENTER}`}>
                {arcs.map(arc => (
                  <Circle
                    key={arc.type}
                    cx={CENTER}
                    cy={CENTER}
                    r={RADIUS}
                    stroke={arc.color}
                    strokeWidth={STROKE}
                    fill="none"
                    strokeDasharray={`${arc.length} ${CIRCUMFERENCE - arc.length}`}
                    strokeDashoffset={-arc.offset}
                  />
                ))}
              </G>
            </Svg>
            <View pointerEvents="none" style={styles.center}>
              <Text style={styles.centerLabel}>Spent</Text>
              <Text style={styles.centerAmount} numberOfLines={1} adjustsFontSizeToFit>{money(totalOutCents)}</Text>
            </View>
          </View>
          <View style={styles.legend}>
            {slices.map(slice => (
              <View key={slice.type} style={styles.legendRow}>
                <View style={[styles.dot, { backgroundColor: slice.color }]} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={styles.legendLabel}>{slice.label}</Text>
                  <Text style={styles.legendDetail}>{money(slice.cents)} · {slice.count} {slice.count === 1 ? 'transaction' : 'transactions'}</Text>
                </View>
                <Text style={styles.percent}>{slice.percent === 0 ? '<1%' : `${slice.percent}%`}</Text>
              </View>
            ))}
            <Text style={[styles.muted, { marginTop: 4 }]}>Money in: <Text style={styles.moneyIn}>{money(totalInCents)}</Text> (not part of the chart)</Text>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 23, borderRadius: 15, backgroundColor: '#fff', borderWidth: 1, borderColor: '#eaedf0', marginBottom: 22 },
  title: { fontSize: 15, fontWeight: '700', color: '#1c2930', letterSpacing: -0.25 },
  muted: { fontSize: 12, color: '#78828a', lineHeight: 20, marginTop: 4 },
  body: { flexDirection: 'row', alignItems: 'center', gap: 28, marginTop: 18 },
  stack: { flexDirection: 'column', alignItems: 'stretch' },
  chart: { width: SIZE, height: SIZE, alignSelf: 'center' },
  center: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: STROKE + 6 },
  centerLabel: { fontSize: 11, color: '#78828a' },
  centerAmount: { fontSize: 14, fontWeight: '700', color: '#1c2930', marginTop: 2 },
  legend: { flexGrow: 1, flexShrink: 1, gap: 12, minWidth: 0 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  legendLabel: { fontSize: 13, fontWeight: '600', color: '#1c2930' },
  legendDetail: { fontSize: 11, color: '#78828a', marginTop: 2 },
  percent: { fontSize: 14, fontWeight: '700', color: '#1c2930', minWidth: 44, textAlign: 'right' },
  moneyIn: { color: '#278368', fontWeight: '600' },
});
