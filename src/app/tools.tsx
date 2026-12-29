import * as Clipboard from 'expo-clipboard';
import { fetch } from 'expo/fetch';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../components/Icon';
import { useApp } from '../lib/store';
import { mono, useColors } from '../lib/theme';

type RowProps = { label: string; sub: string; value: boolean; onChange: (v: boolean) => void; c: ReturnType<typeof useColors> };

function Row({ label, sub, value, onChange, c }: RowProps) {
  return (
    <View style={styles.row}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: c.text, fontSize: 15 }}>{label}</Text>
        <Text style={[styles.sub, { color: c.muted }]}>{sub}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: c.accent }} accessibilityLabel={label} />
    </View>
  );
}

export default function ToolsSettings() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { settings, updateSettings, tavilyKey, saveTavilyKey } = useApp();
  const [key, setKey] = useState(tavilyKey);
  const [state, setState] = useState<{ busy: boolean; msg: string | null; ok: boolean }>({ busy: false, msg: null, ok: false });

  const save = async () => {
    const k = key.trim();
    if (!k) {
      await saveTavilyKey('');
      setState({ busy: false, msg: 'Web search key removed.', ok: true });
      return;
    }
    setState({ busy: true, msg: null, ok: false });
    try {
      const res = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'test', max_results: 1 }),
      });
      if (!res.ok) throw new Error(res.status === 401 ? 'That key was rejected (401).' : `HTTP ${res.status}`);
      await saveTavilyKey(k);
      setState({ busy: false, msg: 'Saved. Web search is ready.', ok: true });
    } catch (e: any) {
      setState({ busy: false, msg: e?.message ?? String(e), ok: false });
    }
  };

  const cardBg = c.isDark ? c.surface : '#FFFFFF';
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.isDark ? c.bg : '#F4F4F6' }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <Pressable accessibilityLabel="Back" onPress={() => router.back()} style={styles.back}>
          <Icon name="chevronLeft" color={c.text} strokeWidth={2} />
        </Pressable>
        <Text style={[styles.h1, { color: c.text }]}>Tools</Text>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 24, maxWidth: 640, width: '100%', alignSelf: 'center' }}>
        <View style={[styles.card, { backgroundColor: cardBg, marginTop: 12 }]}>
          <Row
            c={c}
            label="Tools on by default"
            sub="Models that support it can search, read pages, run Python and make artifacts. Toggle per message in the composer."
            value={settings.tools}
            onChange={(v) => updateSettings({ tools: v })}
          />
        </View>

        <Text style={[styles.groupLabel, { color: c.muted }]}>WEB SEARCH (TAVILY)</Text>
        <View style={[styles.card, { backgroundColor: cardBg, paddingVertical: 12, gap: 10 }]}>
          <Text style={[styles.sub, { color: c.muted, marginTop: 0 }]}>
            Free: 1,000 searches a month at tavily.com. Only the search query is sent to Tavily.
          </Text>
          <View style={[styles.inputRow, { borderColor: c.border, backgroundColor: c.bg }]}>
            <TextInput
              value={key}
              onChangeText={setKey}
              placeholder="tvly-…"
              placeholderTextColor={c.faint}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry={!!key && key === tavilyKey}
              style={[styles.input, { color: c.text, fontFamily: mono }]}
              accessibilityLabel="Tavily API key"
            />
            <Pressable
              onPress={async () => setKey((await Clipboard.getStringAsync()).trim())}
              style={[styles.paste, { borderColor: c.border }]}
              accessibilityLabel="Paste key"
            >
              <Text style={{ color: c.text, fontSize: 13, fontWeight: '500' }}>Paste</Text>
            </Pressable>
          </View>
          <Pressable
            onPress={save}
            disabled={state.busy}
            style={[styles.save, { backgroundColor: c.accent, opacity: state.busy ? 0.6 : 1 }]}
            accessibilityRole="button"
          >
            {state.busy ? <ActivityIndicator color={c.onAccent} /> : <Text style={{ color: c.onAccent, fontWeight: '600' }}>{key.trim() ? 'Test & save' : 'Remove key'}</Text>}
          </Pressable>
          {!!state.msg && <Text style={{ color: state.ok ? c.success : c.danger, fontSize: 13 }}>{state.msg}</Text>}
        </View>

        <Text style={[styles.groupLabel, { color: c.muted }]}>READING WEB PAGES</Text>
        <View style={[styles.card, { backgroundColor: cardBg }]}>
          <Row
            c={c}
            label="Jina Reader fallback"
            sub="Pages are fetched by this device directly. For pages that only work with JavaScript, retry through r.jina.ai (sends the page address to Jina). Off by default."
            value={settings.jinaFallback}
            onChange={(v) => updateSettings({ jinaFallback: v })}
          />
        </View>

        <Text style={[styles.groupLabel, { color: c.muted }]}>WHAT RUNS WHERE</Text>
        <View style={[styles.card, { backgroundColor: cardBg, paddingVertical: 12, gap: 8 }]}>
          {[
            ['Files', 'Read on this device (PDF, Excel, Word, CSV, text). Large files are searched instead of sent in full.'],
            ['Python', 'Runs on this device in a sandbox. The runtime downloads once (≈ 25 MB) from a public CDN; your data never does.'],
            ['Artifacts', 'HTML, SVG and diagrams render in a sandbox with no access to the app or your chats.'],
            ['Search', 'Your query goes to Tavily. Pages you ask about are fetched directly by this device.'],
          ].map(([k, v]) => (
            <Text key={k} style={{ color: c.text, fontSize: 13.5, lineHeight: 19 }}>
              <Text style={{ fontWeight: '600' }}>{k}: </Text>
              <Text style={{ color: c.muted }}>{v}</Text>
            </Text>
          ))}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingBottom: 4 },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  h1: { fontSize: 20, fontWeight: '700' },
  groupLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5, paddingTop: 18, paddingBottom: 6, paddingHorizontal: 4 },
  card: { borderRadius: 14, paddingHorizontal: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  sub: { fontSize: 12.5, lineHeight: 17, marginTop: 3 },
  inputRow: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, paddingLeft: 12, paddingRight: 6, height: 46 },
  input: { flex: 1, fontSize: 14 },
  paste: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 6 },
  save: { height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
