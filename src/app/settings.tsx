import { File, Paths } from 'expo-file-system';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useCallback, useState } from 'react';
import { ActionSheetIOS, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { effortLabel } from '../components/Composer';
import { Icon } from '../components/Icon';
import { Effort, formatCost } from '../lib/api';
import { exportAll, storageStats } from '../lib/db';
import { ThemePref, useApp } from '../lib/store';
import { mono, useColors } from '../lib/theme';

function pick<T extends string>(title: string, options: { value: T; label: string }[], onPick: (v: T) => void) {
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions(
      { title, options: [...options.map((o) => o.label), 'Cancel'], cancelButtonIndex: options.length },
      (i) => i < options.length && onPick(options[i].value),
    );
  } else {
    Alert.alert(title, undefined, [
      ...options.map((o) => ({ text: o.label, onPress: () => onPick(o.value) })),
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  }
}

type Row = { k: string; v?: string; onPress?: () => void; color?: string; chevron?: boolean; mono?: boolean };

export default function Settings() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { settings, apiKey, updateSettings, refreshModels, models, modelsLoading, modelsError, modelById, wipeAll, totalCost, tavilyKey } = useApp();
  const [stats, setStats] = useState({ n: 0, bytes: 0 });
  const [tested, setTested] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      storageStats().then(setStats);
    }, []),
  );

  const test = async () => {
    setTested('Testing…');
    await refreshModels();
    setTested(null);
  };

  const doExport = async () => {
    try {
      const data = await exportAll();
      const file = new File(Paths.cache, `open-llm-chats-${new Date().toISOString().slice(0, 10)}.json`);
      if (file.exists) file.delete();
      file.create();
      file.writeSync(JSON.stringify(data, null, 2));
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, { mimeType: 'application/json', UTI: 'public.json', dialogTitle: 'Export chats' });
      }
    } catch (e: any) {
      Alert.alert('Export failed', e?.message ?? String(e));
    }
  };

  const confirmWipe = () =>
    Alert.alert('Delete all chats?', 'This removes every chat from this device. It cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete all',
        style: 'destructive',
        onPress: async () => {
          await wipeAll();
          setStats(await storageStats());
        },
      },
    ]);

  const host = settings.baseUrl.replace(/^https?:\/\//, '');
  const connection = tested ?? (modelsLoading ? 'Testing…' : modelsError ? 'Failed' : `OK · ${models.length} models`);

  const groups: { label: string; rows: Row[] }[] = [
    {
      label: 'Provider',
      rows: [
        { k: 'Base URL', v: host, mono: true, onPress: () => router.push('/setup') },
        { k: 'API key', v: apiKey ? `•••• ${apiKey.slice(-4)}` : 'Not set', mono: true, onPress: () => router.push('/setup') },
        { k: 'Test connection', v: connection, chevron: false, onPress: test, color: modelsError ? c.danger : undefined },
      ],
    },
    {
      label: 'Defaults',
      rows: [
        {
          k: 'Default model',
          v: modelById(settings.defaultModel)?.name ?? settings.defaultModel ?? 'None',
          onPress: () => router.push({ pathname: '/models', params: { target: 'default' } }),
        },
        {
          k: 'Reasoning effort',
          v: effortLabel(settings.effort),
          onPress: () =>
            pick<Effort>('Reasoning effort', [
              { value: 'none', label: 'Off' }, { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' },
            ], (effort) => updateSettings({ effort })),
        },
        { k: 'Refresh model list', color: c.accent, chevron: false, onPress: test },
      ],
    },
    {
      label: 'Tools',
      rows: [
        { k: 'Tools', v: settings.tools ? 'On by default' : 'Off', onPress: () => router.push('/tools') },
        { k: 'Web search (Tavily)', v: tavilyKey ? `•••• ${tavilyKey.slice(-4)}` : 'Add free key', mono: !!tavilyKey, onPress: () => router.push('/tools') },
      ],
    },
    {
      label: 'Appearance',
      rows: [
        {
          k: 'Theme',
          v: settings.theme[0].toUpperCase() + settings.theme.slice(1),
          onPress: () =>
            pick<ThemePref>('Theme', [
              { value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' },
            ], (theme) => updateSettings({ theme })),
        },
      ],
    },
    {
      label: 'Data on this device',
      rows: [
        { k: 'Total spent (all time)', v: formatCost(totalCost), chevron: false },
        { k: 'Storage used', v: `${(stats.bytes / 1024 / 1024).toFixed(1)} MB · ${stats.n} chats`, chevron: false },
        { k: 'Export chats (JSON)', onPress: doExport },
        { k: 'Delete all chats', color: c.danger, chevron: false, onPress: confirmWipe },
      ],
    },
  ];
  if (modelsError) groups[0].rows.push({ k: modelsError, chevron: false, color: c.danger });

  return (
    <View style={{ flex: 1, backgroundColor: c.isDark ? c.bg : '#F4F4F6' }}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <Pressable accessibilityLabel="Back" onPress={() => router.back()} style={styles.back}>
          <Icon name="chevronLeft" color={c.text} strokeWidth={2} />
        </Pressable>
        <Text style={[styles.h1, { color: c.text }]}>Settings</Text>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 24, maxWidth: 640, width: '100%', alignSelf: 'center' }}>
        {groups.map((g) => (
          <View key={g.label}>
            <Text style={[styles.groupLabel, { color: c.muted }]}>{g.label.toUpperCase()}</Text>
            <View style={[styles.card, { backgroundColor: c.isDark ? c.surface : '#FFFFFF' }]}>
              {g.rows.map((r, i) => (
                <Pressable
                  key={r.k}
                  disabled={!r.onPress}
                  onPress={r.onPress}
                  style={[styles.row, i < g.rows.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border }]}
                >
                  <Text style={{ color: r.color ?? c.text, fontSize: 15, fontWeight: r.color ? '500' : '400', flexShrink: 1 }} numberOfLines={2}>
                    {r.k}
                  </Text>
                  <View style={styles.right}>
                    {!!r.v && (
                      <Text numberOfLines={1} style={{ color: c.muted, fontSize: 14, fontFamily: r.mono ? mono : undefined, flexShrink: 1 }}>
                        {r.v}
                      </Text>
                    )}
                    {r.onPress && r.chevron !== false && <Icon name="chevronRight" size={14} color={c.faint} strokeWidth={2.2} />}
                  </View>
                </Pressable>
              ))}
            </View>
          </View>
        ))}
        <Text style={[styles.foot, { color: c.muted }]}>
          Open LLM has no servers and no analytics. Your prompts go to the provider above; web searches go to Tavily.
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingBottom: 4 },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  h1: { fontSize: 20, fontWeight: '700' },
  groupLabel: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5, paddingTop: 16, paddingBottom: 6, paddingHorizontal: 4 },
  card: { borderRadius: 14, paddingHorizontal: 14 },
  row: { minHeight: 48, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  right: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, maxWidth: '62%' },
  foot: { fontSize: 12.5, lineHeight: 18, marginTop: 14, paddingHorizontal: 4 },
});
