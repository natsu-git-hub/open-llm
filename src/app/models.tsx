import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../components/Icon';
import { Effort, ModelInfo, combinedPrice, formatPrice, formatTokens } from '../lib/api';
import { useApp } from '../lib/store';
import { useColors } from '../lib/theme';

type Filter = 'all' | 'effort' | 'reasoning' | 'vision';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'effort', label: 'Effort' },
  { key: 'reasoning', label: 'Reasoning' },
  { key: 'vision', label: 'Vision' },
];
const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'none', label: 'Off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

export default function ModelsSheet() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { target, filter: initialFilter } = useLocalSearchParams<{ target?: string; filter?: string }>();
  const forDefault = target === 'default';
  const {
    models, favorites, recents, selectedModelId, selectModel, toggleFavorite, settings, updateSettings,
    modelById, refreshModels, modelsLoading, modelsError,
  } = useApp();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>(
    FILTERS.some((f) => f.key === initialFilter) ? (initialFilter as Filter) : 'all',
  );
  const activeId = forDefault ? settings.defaultModel : selectedModelId;
  const active = modelById(activeId);

  const sections = useMemo(() => {
    const query = q.trim().toLowerCase();
    const match = (m: ModelInfo) =>
      (!query || m.id.toLowerCase().includes(query)) &&
      (filter === 'all' ||
        (filter === 'effort' && m.supportsEffort) ||
        (filter === 'reasoning' && m.reasoning) ||
        (filter === 'vision' && m.vision));
    const cheapest = settings.modelSort === 'cheapest';
    const byPrice = (a: ModelInfo, b: ModelInfo) => {
      const pa = combinedPrice(a);
      const pb = combinedPrice(b);
      if (pa == null && pb == null) return a.name.localeCompare(b.name);
      if (pa == null) return 1;
      if (pb == null) return -1;
      return pa - pb || a.name.localeCompare(b.name);
    };
    const byId = (ids: string[]) => ids.map((id) => models.find((m) => m.id === id)).filter((m): m is ModelInfo => !!m && match(m));
    const out: { title: string; data: ModelInfo[] }[] = [];
    if (!query && !cheapest) {
      const fav = byId(favorites);
      if (fav.length) out.push({ title: 'Favorites', data: fav });
      const rec = byId(recents.filter((id) => !favorites.includes(id)));
      if (rec.length) out.push({ title: 'Recent', data: rec });
    }
    const all = models.filter(match);
    if (cheapest) all.sort(byPrice);
    const label = cheapest ? 'Cheapest first · input + output per 1M' : 'All models';
    out.push({ title: query ? `${all.length} results${cheapest ? ' · cheapest first' : ''}` : label, data: all });
    return out;
  }, [models, favorites, recents, q, filter, settings.modelSort]);

  const choose = async (id: string) => {
    if (forDefault) await updateSettings({ defaultModel: id });
    else await selectModel(id);
    router.back();
  };

  return (
    <View collapsable={false} style={[styles.wrap, { backgroundColor: c.bg }]}>
      <View style={styles.titleRow}>
        <Text style={[styles.title, { color: c.text }]}>{forDefault ? 'Default model' : 'Model'}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Sort by ${settings.modelSort === 'cheapest' ? 'cheapest' : 'name'}. Tap to change`}
          onPress={() => updateSettings({ modelSort: settings.modelSort === 'cheapest' ? 'name' : 'cheapest' })}
          hitSlop={8}
          style={[styles.sortBtn, { borderColor: c.border, backgroundColor: settings.modelSort === 'cheapest' ? c.selected : 'transparent' }]}
        >
          <Icon name="sort" size={14} color={settings.modelSort === 'cheapest' ? c.accent : c.muted} strokeWidth={2} />
          <Text style={{ color: c.text, fontSize: 13, fontWeight: '500' }}>
            {settings.modelSort === 'cheapest' ? 'Cheapest' : 'Name'}
          </Text>
        </Pressable>
      </View>
      <View style={[styles.search, { backgroundColor: c.surface }]}>
        <Icon name="search" size={17} color={c.muted} strokeWidth={2} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Search models"
          placeholderTextColor={c.faint}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
          style={[styles.searchInput, { color: c.text }]}
          accessibilityLabel="Search models"
        />
      </View>
      <View style={styles.chips}>
        {FILTERS.map((f) => {
          const on = f.key === filter;
          return (
            <Pressable
              key={f.key}
              onPress={() => setFilter(f.key)}
              style={[styles.chip, { borderColor: on ? c.text : c.border, backgroundColor: on ? c.text : 'transparent' }]}
            >
              <Text style={{ color: on ? c.bg : c.text, fontSize: 13, fontWeight: '500' }}>{f.label}</Text>
            </Pressable>
          );
        })}
      </View>

      {models.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={{ color: c.muted, fontSize: 14, textAlign: 'center' }}>
            {modelsError ?? (modelsLoading ? 'Loading models…' : 'No models loaded yet.')}
          </Text>
          <Pressable onPress={refreshModels} style={[styles.retry, { backgroundColor: c.surface }]}>
            <Text style={{ color: c.text, fontWeight: '600' }}>Reload</Text>
          </Pressable>
        </View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(m, i) => `${m.id}-${i}`}
          style={{ flex: 1 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          stickySectionHeadersEnabled={false}
          initialNumToRender={20}
          renderSectionHeader={({ section }) => (
            <Text style={[styles.section, { color: c.muted }]}>{section.title.toUpperCase()}</Text>
          )}
          renderItem={({ item }) => {
            const selected = item.id === activeId;
            const fav = favorites.includes(item.id);
            const price =
              item.priceIn != null ? ` · ${formatPrice(item.priceIn)} / ${formatPrice(item.priceOut)} per 1M` : '';
            return (
              <Pressable
                onPress={() => choose(item.id)}
                style={[styles.row, selected && { backgroundColor: c.selected }]}
                accessibilityState={{ selected }}
              >
                <View style={{ flex: 1, gap: 3 }}>
                  <View style={styles.nameRow}>
                    <Text numberOfLines={1} style={[styles.name, { color: c.text }]}>{item.name}</Text>
                    {item.supportsEffort && (
                      <Text style={[styles.badge, { backgroundColor: c.surface, color: c.muted }]}>EFFORT</Text>
                    )}
                    {item.vision && (
                      <Text style={[styles.badge, { backgroundColor: c.surface, color: c.muted }]}>VISION</Text>
                    )}
                  </View>
                  <Text numberOfLines={1} style={{ color: c.muted, fontSize: 12, fontVariant: ['tabular-nums'] }}>
                    {item.provider} · {formatTokens(item.contextLength)} ctx{price}
                  </Text>
                </View>
                {selected && <Icon name="check" size={20} color={c.accent} strokeWidth={2.4} />}
                <Pressable
                  hitSlop={10}
                  accessibilityLabel={fav ? 'Remove from favorites' : 'Add to favorites'}
                  onPress={() => toggleFavorite(item.id)}
                  style={styles.star}
                >
                  <Icon name="star" size={20} color={fav ? c.star : c.faint} fill={fav ? c.star : 'none'} strokeWidth={1.8} />
                </Pressable>
              </Pressable>
            );
          }}
        />
      )}

      {active?.supportsEffort && (
        <View style={[styles.effortBar, { borderTopColor: c.border, paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={styles.effortHead}>
            <Text style={{ color: c.text, fontSize: 13, fontWeight: '600' }}>Reasoning effort</Text>
            <Text style={{ color: c.muted, fontSize: 13 }} numberOfLines={1}>{active.name} supports it</Text>
          </View>
          <View style={[styles.segment, { backgroundColor: c.surface }]} accessibilityRole="radiogroup">
            {EFFORTS.map((e) => {
              const on = settings.effort === e.value;
              return (
                <Pressable
                  key={e.value}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() => updateSettings({ effort: e.value })}
                  style={[styles.segBtn, on && { backgroundColor: c.bg, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } }]}
                >
                  <Text style={{ color: on ? c.text : c.muted, fontSize: 14, fontWeight: on ? '600' : '500' }}>{e.label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, paddingTop: 22, paddingHorizontal: 16 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  sortBtn: { height: 32, borderRadius: 16, borderWidth: 1, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: 20, fontWeight: '700' },
  search: { height: 44, borderRadius: 12, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchInput: { flex: 1, fontSize: 16, paddingVertical: 0 },
  chips: { flexDirection: 'row', gap: 8, paddingTop: 12, paddingBottom: 4 },
  chip: { height: 32, borderRadius: 16, borderWidth: 1, paddingHorizontal: 12, justifyContent: 'center' },
  section: { fontSize: 12, fontWeight: '600', letterSpacing: 0.5, paddingTop: 14, paddingBottom: 4, paddingHorizontal: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, paddingHorizontal: 8, borderRadius: 12 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  badge: { fontSize: 10.5, fontWeight: '600', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: 'hidden' },
  star: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  retry: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  effortBar: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 8 },
  effortHead: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  segment: { flexDirection: 'row', borderRadius: 12, padding: 4, gap: 4 },
  segBtn: { flex: 1, height: 36, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
});
