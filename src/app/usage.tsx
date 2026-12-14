import { StyleSheet, Text, View } from 'react-native';
import { Ring } from '../components/Icon';
import { formatCost } from '../lib/api';
import { useApp } from '../lib/store';
import { useColors } from '../lib/theme';

export default function UsageSheet() {
  const c = useColors();
  const { currentChat, selectedModel, selectedModelId, messages } = useApp();
  const used = currentChat?.last_context_tokens ?? 0;
  const ctx = selectedModel?.contextLength ?? null;
  const pct = ctx ? used / ctx : 0;
  const pctLabel = ctx ? (used > 0 && pct < 0.01 ? '<1%' : `${Math.round(pct * 100)}%`) : '—';
  const lastReply = [...messages].reverse().find((m) => m.role === 'assistant' && m.cost != null);

  const rows: [string, string, boolean?][] = [
    ['Cost so far', formatCost(currentChat?.cost ?? 0), true],
    ['Last reply', lastReply ? formatCost(lastReply.cost ?? 0) : '—'],
    ['Input tokens (all replies)', (currentChat?.total_in ?? 0).toLocaleString()],
    ['Output tokens', (currentChat?.total_out ?? 0).toLocaleString()],
    ['Messages', String(messages.length)],
  ];

  return (
    <View collapsable={false} style={[styles.wrap, { backgroundColor: c.bg }]}>
      <View style={styles.top}>
        <View style={styles.ringBox}>
          <Ring pct={pct} size={84} stroke={9} color={c.accent} track={c.surfaceStrong} />
          <Text style={[styles.ringLabel, { color: c.text }]}>{pctLabel}</Text>
        </View>
        <View style={{ gap: 4, flex: 1 }}>
          <Text style={[styles.h2, { color: c.text }]}>Context used</Text>
          <Text style={{ color: c.muted, fontSize: 14, fontVariant: ['tabular-nums'] }}>
            {used.toLocaleString()} of {ctx ? ctx.toLocaleString() : 'unknown'} tokens
          </Text>
          <Text style={{ color: c.muted, fontSize: 13 }} numberOfLines={1}>
            {selectedModel?.name ?? selectedModelId}
          </Text>
        </View>
      </View>
      <View style={[styles.table, { backgroundColor: c.surface }]}>
        {rows.map(([k, v, bold], i) => (
          <View
            key={k}
            style={[styles.tr, i < rows.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border }]}
          >
            <Text style={{ color: c.muted, fontSize: 15 }}>{k}</Text>
            <Text style={{ color: c.text, fontSize: 15, fontWeight: bold ? '700' : '500', fontVariant: ['tabular-nums'] }}>{v}</Text>
          </View>
        ))}
      </View>
      <Text style={[styles.note, { color: c.muted }]}>
        {"Costs are the provider's own per-reply estimates, added up on this device. Each new message resends the whole chat, so cost per reply grows as the chat gets longer."}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, paddingTop: 28, paddingHorizontal: 20, gap: 18 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  ringBox: { width: 84, height: 84, alignItems: 'center', justifyContent: 'center' },
  ringLabel: { position: 'absolute', fontSize: 17, fontWeight: '700' },
  h2: { fontSize: 18, fontWeight: '700' },
  table: { borderRadius: 16, paddingHorizontal: 16, paddingVertical: 2 },
  tr: { height: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  note: { fontSize: 13, lineHeight: 19 },
});
