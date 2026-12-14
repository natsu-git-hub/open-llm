import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../components/Icon';
import { useApp } from '../lib/store';
import { mono, useColors } from '../lib/theme';

export default function Setup() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { settings, hasKey, apiKey, saveProvider, devPrefill } = useApp();
  const editing = hasKey;
  const [baseUrl, setBaseUrl] = useState(
    editing ? settings.baseUrl : devPrefill?.baseUrl ?? settings.baseUrl,
  );
  const [key, setKey] = useState(editing ? '' : devPrefill?.apiKey ?? '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const connect = async () => {
    const k = key.trim() || (editing ? apiKey : '');
    if (!baseUrl.trim() || !k) {
      setResult({ ok: false, text: 'Enter both a base URL and an API key.' });
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const n = await saveProvider(baseUrl, k);
      setResult({ ok: true, text: `Connected · ${n} chat models found` });
      setTimeout(() => (editing ? router.back() : router.replace('/')), 600);
    } catch (e: any) {
      setResult({ ok: false, text: e?.message ?? String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={[styles.wrap, { paddingTop: insets.top + (editing ? 8 : 48), paddingBottom: insets.bottom + 24 }]}
        keyboardShouldPersistTaps="handled"
      >
        {editing && (
          <Pressable accessibilityLabel="Back" onPress={() => router.back()} style={styles.back}>
            <Icon name="chevronLeft" color={c.text} strokeWidth={2} />
          </Pressable>
        )}
        <View style={{ gap: 10 }}>
          <View style={[styles.logo, { backgroundColor: c.accent }]}>
            <Icon name="chat" size={26} color={c.onAccent} strokeWidth={1.9} />
          </View>
          <Text style={[styles.h1, { color: c.text }]}>{editing ? 'Provider' : 'Connect a provider'}</Text>
          <Text style={[styles.sub, { color: c.muted }]}>
            Use any OpenAI-compatible endpoint with your own API key. Your chats never leave this phone.
          </Text>
        </View>

        <View style={{ gap: 18 }}>
          <View style={{ gap: 6 }}>
            <Text style={[styles.label, { color: c.text }]}>Base URL</Text>
            <TextInput
              value={baseUrl}
              onChangeText={setBaseUrl}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={[styles.field, { borderColor: c.border, backgroundColor: c.panel, color: c.text, fontFamily: mono, fontSize: 13 }]}
              accessibilityLabel="Base URL"
            />
          </View>
          <View style={{ gap: 6 }}>
            <Text style={[styles.label, { color: c.text }]}>API key</Text>
            <View style={[styles.field, styles.keyRow, { borderColor: c.accent, backgroundColor: c.bg }]}>
              <TextInput
                value={key}
                onChangeText={setKey}
                placeholder={editing ? `Current key •••• ${apiKey.slice(-4)} (leave blank to keep)` : 'Paste your key'}
                placeholderTextColor={c.faint}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                style={{ flex: 1, fontSize: 15, color: c.text, paddingVertical: 0 }}
                accessibilityLabel="API key"
              />
              <Pressable
                onPress={async () => setKey((await Clipboard.getStringAsync()).trim())}
                style={[styles.paste, { backgroundColor: c.surface }]}
              >
                <Text style={{ color: c.text, fontSize: 13, fontWeight: '600' }}>Paste</Text>
              </Pressable>
            </View>
          </View>
          <View style={styles.note}>
            <Icon name="lock" size={16} color={c.muted} strokeWidth={2} />
            <Text style={{ color: c.muted, fontSize: 13, lineHeight: 19, flex: 1 }}>
              The key is kept in the iOS Keychain (Android Keystore) and is only sent to the URL above.
            </Text>
          </View>
        </View>

        <View style={{ gap: 12, marginTop: 'auto' }}>
          {result && (
            <View style={styles.note}>
              {result.ok && <Icon name="check" size={16} color={c.success} strokeWidth={2.4} />}
              <Text style={{ color: result.ok ? c.success : c.danger, fontSize: 13, fontWeight: '500', flex: 1 }}>{result.text}</Text>
            </View>
          )}
          <Pressable
            onPress={connect}
            disabled={busy}
            style={[styles.cta, { backgroundColor: c.accent, opacity: busy ? 0.7 : 1 }]}
          >
            {busy ? (
              <ActivityIndicator color={c.onAccent} />
            ) : (
              <Text style={{ color: c.onAccent, fontSize: 16, fontWeight: '600' }}>
                {editing ? 'Save & test connection' : 'Connect & load models'}
              </Text>
            )}
          </Pressable>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  wrap: { flexGrow: 1, paddingHorizontal: 24, gap: 28 },
  back: { width: 44, height: 44, marginLeft: -10, justifyContent: 'center', alignItems: 'center' },
  logo: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  h1: { fontSize: 28, fontWeight: '700', letterSpacing: -0.5, marginTop: 8 },
  sub: { fontSize: 15, lineHeight: 22 },
  label: { fontSize: 13, fontWeight: '600' },
  field: { height: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14 },
  keyRow: { flexDirection: 'row', alignItems: 'center', paddingRight: 6, borderWidth: 1.5 },
  paste: { height: 36, borderRadius: 9, paddingHorizontal: 12, justifyContent: 'center' },
  note: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  cta: { height: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});
