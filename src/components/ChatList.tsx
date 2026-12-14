import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatCost } from '../lib/api';
import type { Chat } from '../lib/db';
import { useApp } from '../lib/store';
import { useColors } from '../lib/theme';
import { Icon } from './Icon';

function groupLabel(ts: number) {
  const d = new Date(ts);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  if (d.getTime() >= today.getTime()) return 'Today';
  if (d.getTime() >= today.getTime() - day) return 'Yesterday';
  if (d.getTime() >= today.getTime() - 7 * day) return 'Previous 7 days';
  if (d.getTime() >= today.getTime() - 30 * day) return 'Previous 30 days';
  return 'Older';
}

/** The chat list: used as the phone drawer and the tablet sidebar. */
export function ChatList({ onNavigate }: { onNavigate?: () => void }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { chats, currentChat, openChat, newChat, removeChat, modelById, streaming, totalCost } = useApp();
  const [q, setQ] = useState('');

  const groups = useMemo(() => {
    const filtered = q.trim()
      ? chats.filter((x) => x.title.toLowerCase().includes(q.trim().toLowerCase()))
      : chats;
    const out: { label: string; items: Chat[] }[] = [];
    for (const chat of filtered) {
      const label = groupLabel(chat.updated_at);
      const g = out.find((x) => x.label === label);
      if (g) g.items.push(chat);
      else out.push({ label, items: [chat] });
    }
    return out;
  }, [chats, q]);

  const confirmDelete = (chat: Chat) =>
    Alert.alert('Delete chat?', chat.title, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => removeChat(chat.id) },
    ]);

  return (
    <View style={[styles.wrap, { backgroundColor: c.panel, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 8 }]}>
      <View style={styles.top}>
        <Text style={[styles.brand, { color: c.text }]}>Open LLM</Text>
        <Pressable
          accessibilityLabel="New chat"
          disabled={!!streaming}
          onPress={() => {
            newChat();
            onNavigate?.();
          }}
          style={[styles.newBtn, { backgroundColor: c.accent, opacity: streaming ? 0.5 : 1 }]}
        >
          <Icon name="plus" size={16} color={c.onAccent} strokeWidth={2.2} />
          <Text style={[styles.newText, { color: c.onAccent }]}>New chat</Text>
        </Pressable>
      </View>
      <View style={[styles.search, { backgroundColor: c.surface }]}>
        <Icon name="search" size={16} color={c.muted} strokeWidth={2} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Search chats"
          placeholderTextColor={c.faint}
          style={[styles.searchInput, { color: c.text }]}
          accessibilityLabel="Search chats"
          clearButtonMode="while-editing"
        />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 12 }} keyboardShouldPersistTaps="handled">
        {chats.length === 0 && (
          <Text style={[styles.empty, { color: c.muted }]}>{"No chats yet. They'll appear here and stay on this device."}</Text>
        )}
        {groups.map((g) => (
          <View key={g.label}>
            <Text style={[styles.groupLabel, { color: c.muted }]}>{g.label.toUpperCase()}</Text>
            {g.items.map((chat) => {
              const selected = chat.id === currentChat?.id;
              const m = modelById(chat.model);
              return (
                <Pressable
                  key={chat.id}
                  onPress={async () => {
                    await openChat(chat.id);
                    onNavigate?.();
                  }}
                  onLongPress={() => confirmDelete(chat)}
                  style={[styles.item, selected && { backgroundColor: c.surfaceStrong }]}
                >
                  <Text numberOfLines={1} style={[styles.itemTitle, { color: c.text, fontWeight: selected ? '600' : '400' }]}>
                    {chat.title}
                  </Text>
                  <Text numberOfLines={1} style={[styles.itemMeta, { color: c.muted }]}>
                    {(m?.name ?? chat.model.split('/').pop()) + ' · ' + formatCost(chat.cost)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>
      <View style={[styles.bottom, { borderTopColor: c.border }]}>
        <Pressable
          style={styles.settingsRow}
          onPress={() => {
            onNavigate?.();
            router.push('/settings');
          }}
        >
          <Icon name="gear" size={19} color={c.text} strokeWidth={1.8} />
          <Text style={{ color: c.text, fontSize: 15 }}>Settings</Text>
        </Pressable>
        <View style={styles.localNote}>
          <Icon name="lock" size={13} color={c.muted} strokeWidth={2} />
          <Text style={{ color: c.muted, fontSize: 12 }}>All chats stored on this device · long-press to delete</Text>
        </View>
        <Text style={[styles.total, { color: c.muted }]}>
          Total spent: <Text style={{ color: c.text, fontWeight: '600' }}>{formatCost(totalCost)}</Text>
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, paddingHorizontal: 12, gap: 14 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 },
  brand: { fontSize: 17, fontWeight: '700' },
  newBtn: { height: 36, borderRadius: 18, paddingLeft: 10, paddingRight: 14, flexDirection: 'row', alignItems: 'center', gap: 6 },
  newText: { fontSize: 13, fontWeight: '600' },
  search: { height: 40, borderRadius: 12, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchInput: { flex: 1, fontSize: 15, paddingVertical: 0 },
  empty: { fontSize: 14, lineHeight: 20, padding: 10 },
  groupLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5, paddingTop: 12, paddingBottom: 6, paddingHorizontal: 10 },
  item: { paddingVertical: 9, paddingHorizontal: 10, borderRadius: 10, gap: 2 },
  itemTitle: { fontSize: 15 },
  itemMeta: { fontSize: 12 },
  bottom: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 4 },
  settingsRow: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10 },
  total: { fontSize: 12, paddingHorizontal: 10, paddingTop: 4, fontVariant: ['tabular-nums'] },
  localNote: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 },
});
