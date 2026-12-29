import { Redirect, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  Animated, Easing, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChatList } from '../components/ChatList';
import { Composer } from '../components/Composer';
import { Icon, Ring } from '../components/Icon';
import { MessageView } from '../components/MessageView';
import { formatCost, formatTokens } from '../lib/api';
import type { Message } from '../lib/db';
import { useApp } from '../lib/store';
import { useColors } from '../lib/theme';

const DRAWER_W = 312;
const WIDE = 900;
const CONTENT_MAX = 760;

export default function ChatScreen() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const wide = width >= WIDE;
  const app = useApp();
  const { hasKey, currentChat, messages, streaming, selectedModel, selectedModelId, newChat, regenerate } = app;

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [anim] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(anim, {
      toValue: drawerOpen ? 1 : 0,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [drawerOpen, anim]);

  const listRef = useRef<FlatList<Message>>(null);
  const atBottom = useRef(true);

  if (!hasKey) return <Redirect href="/setup" />;

  const liveHere = streaming && currentChat && streaming.chatId === currentChat.id ? streaming : null;
  const data: Message[] = liveHere
    ? [
        ...messages,
        {
          id: liveHere.messageId, chat_id: liveHere.chatId, role: 'assistant', content: '', reasoning: null,
          model: selectedModelId, created_at: 0, prompt_tokens: null, completion_tokens: null, cost: null, error: null, attachments: null, tools: null,
        },
      ]
    : messages;

  const ctxLen = selectedModel?.contextLength ?? null;
  const used = currentChat?.last_context_tokens ?? 0;
  const pct = ctxLen ? used / ctxLen : 0;
  const pctLabel = ctxLen ? (used > 0 && pct < 0.01 ? '<1%' : `${Math.round(pct * 100)}%`) : `${formatTokens(used)} tok`;
  const modelName = selectedModel?.name ?? selectedModelId?.split('/').pop() ?? 'Choose model';
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;

  const chat = (
    <View style={[styles.flex, { backgroundColor: c.bg }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top, borderBottomColor: c.border }]}>
        <View style={styles.headerRow}>
          {wide ? (
            <View style={styles.iconBtn} />
          ) : (
            <Pressable accessibilityLabel="Open chats" onPress={() => setDrawerOpen(true)} style={styles.iconBtn}>
              <Icon name="menu" color={c.text} strokeWidth={1.8} />
            </Pressable>
          )}
          <View style={styles.headerCenter}>
            <Pressable
              accessibilityLabel={`Model: ${modelName}. Change model`}
              onPress={() => router.push('/models')}
              style={styles.modelBtn}
              hitSlop={6}
            >
              <Text numberOfLines={1} style={[styles.modelName, { color: c.text }]}>{modelName}</Text>
              <Icon name="chevronDown" size={14} color={c.muted} strokeWidth={2.2} />
            </Pressable>
            {currentChat ? (
              <Pressable
                accessibilityLabel="Context and cost details"
                onPress={() => router.push('/usage')}
                style={styles.meter}
                hitSlop={6}
              >
                <Ring pct={pct} color={c.accent} track={c.border} />
                <Text style={[styles.meterText, { color: c.muted }]}>
                  {pctLabel} context · {formatCost(currentChat.cost)}
                </Text>
              </Pressable>
            ) : (
              <Text style={[styles.meterText, { color: c.muted }]}>
                {selectedModel
                  ? `${formatTokens(selectedModel.contextLength)} context${selectedModel.supportsEffort ? ' · effort' : selectedModel.reasoning ? ' · reasoning' : ''}`
                  : ' '}
              </Text>
            )}
          </View>
          <Pressable
            accessibilityLabel="New chat"
            onPress={newChat}
            disabled={!!streaming}
            style={[styles.iconBtn, { opacity: streaming ? 0.4 : 1 }]}
          >
            <Icon name="edit" size={21} color={c.text} strokeWidth={1.8} />
          </Pressable>
        </View>
      </View>

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {data.length === 0 ? (
          <View style={styles.empty}>
            <View style={[styles.emptyIcon, { backgroundColor: c.surface }]}>
              <Icon name="chat" size={22} color={c.accent} strokeWidth={1.8} />
            </View>
            <Text style={[styles.emptyTitle, { color: c.text }]}>{"What's on your mind?"}</Text>
            <Text style={[styles.emptySub, { color: c.muted }]}>This chat is saved only on this device.</Text>
          </View>
        ) : (
          <FlatList
            ref={listRef}
            data={data}
            keyExtractor={(m) => m.id}
            style={styles.flex}
            contentContainerStyle={[styles.list, { maxWidth: CONTENT_MAX }]}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            onScroll={(e) => {
              const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
              atBottom.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 80;
            }}
            scrollEventThrottle={64}
            onContentSizeChange={() => {
              if (atBottom.current) listRef.current?.scrollToEnd({ animated: false });
            }}
            renderItem={({ item }) => (
              <MessageView
                message={item}
                c={c}
                live={liveHere && item.id === liveHere.messageId ? liveHere : null}
                isLast={!streaming && item.id === lastAssistantId && item.id === data[data.length - 1].id}
                onRegenerate={regenerate}
              />
            )}
          />
        )}
        <View style={[styles.composerWrap, { paddingBottom: Math.max(insets.bottom, 12), maxWidth: CONTENT_MAX }]}>
          <Composer />
        </View>
      </KeyboardAvoidingView>
    </View>
  );

  if (wide) {
    return (
      <View style={[styles.row, { backgroundColor: c.bg }]}>
        <View style={{ width: 320, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: c.border }}>
          <ChatList />
        </View>
        <View style={styles.flex}>{chat}</View>
      </View>
    );
  }

  return (
    <View style={styles.flex}>
      {chat}
      <Animated.View
        pointerEvents={drawerOpen ? 'auto' : 'none'}
        style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim, opacity: anim }]}
      >
        <Pressable style={styles.flex} accessibilityLabel="Close chats" onPress={() => setDrawerOpen(false)} />
      </Animated.View>
      <Animated.View
        pointerEvents={drawerOpen ? 'auto' : 'none'}
        style={[
          styles.drawer,
          { borderRightColor: c.border, backgroundColor: c.panel },
          { transform: [{ translateX: anim.interpolate({ inputRange: [0, 1], outputRange: [-DRAWER_W - 20, 0] }) }] },
        ]}
      >
        <ChatList onNavigate={() => setDrawerOpen(false)} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flex: 1, flexDirection: 'row' },
  header: { borderBottomWidth: StyleSheet.hairlineWidth },
  headerRow: { height: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 6 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  headerCenter: { flex: 1, alignItems: 'center', gap: 3 },
  modelBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', paddingHorizontal: 8 },
  modelName: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  meter: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  meterText: { fontSize: 12, fontVariant: ['tabular-nums'] },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24, paddingBottom: 80 },
  emptyIcon: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontSize: 24, fontWeight: '600', marginTop: 6, letterSpacing: -0.4 },
  emptySub: { fontSize: 14, lineHeight: 21, textAlign: 'center' },
  list: { paddingHorizontal: 18, paddingTop: 20, paddingBottom: 12, gap: 18, width: '100%', alignSelf: 'center' },
  composerWrap: { paddingHorizontal: 12, paddingTop: 6, width: '100%', alignSelf: 'center' },
  drawer: {
    position: 'absolute', top: 0, bottom: 0, left: 0, width: DRAWER_W, borderRightWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 16, elevation: 8,
  },
});
