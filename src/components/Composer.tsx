import { useRouter } from 'expo-router';
import { useState } from 'react';
import {
  ActionSheetIOS, ActivityIndicator, Alert, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { Effort, formatTokens } from '../lib/api';
import { chatFiles, describeFile } from '../lib/context';
import { MAX_FILES, discardFile, formatBytes, pickDocuments } from '../lib/files';
import {
  Attachment, FileAttachment, FileMode, ImageAttachment, MAX_ATTACHMENTS, PickSource, attachmentUri, deleteAttachments,
  isFile, isImage, pickImages,
} from '../lib/images';
import { useApp } from '../lib/store';
import { useColors } from '../lib/theme';
import { Icon } from './Icon';
import { EnterToSend } from '../../modules/enter-to-send';

const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'none', label: 'Off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

export function effortLabel(e: Effort) {
  return EFFORTS.find((x) => x.value === e)?.label ?? e;
}

function menu(title: string, options: string[], onPick: (i: number) => void) {
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions(
      { title, options: [...options, 'Cancel'], cancelButtonIndex: options.length },
      (i) => i < options.length && onPick(i),
    );
  } else {
    Alert.alert(title, undefined, [
      ...options.map((o, i) => ({ text: o, onPress: () => onPick(i) })),
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  }
}

export function Composer() {
  const c = useColors();
  const router = useRouter();
  const { send, stop, streaming, selectedModel, settings, updateSettings, selectedModelId, messages, noTools } = useApp();
  const [text, setText] = useState('');
  const [atts, setAtts] = useState<Attachment[]>([]);
  const [picking, setPicking] = useState<string | null>(null);
  const images = atts.filter(isImage);
  const files = atts.filter(isFile);
  const busy = !!streaming;
  const canSend = !busy && !picking && (text.trim().length > 0 || atts.length > 0) && !!selectedModelId;
  const vision = !!selectedModel?.vision;
  const toolsUnsupported = !!selectedModelId && noTools.includes(selectedModelId);
  const toolsOn = settings.tools && !toolsUnsupported;

  const pickEffort = () =>
    menu('Reasoning effort', EFFORTS.map((e) => e.label), (i) => updateSettings({ effort: EFFORTS[i].value }));

  const addFrom = async (source: PickSource) => {
    setPicking('image');
    try {
      const added = await pickImages(source, MAX_ATTACHMENTS - images.length);
      if (added.length) setAtts((prev) => [...prev, ...added]);
    } catch (e: any) {
      Alert.alert('Could not add image', e?.message ?? String(e));
    } finally {
      setPicking(null);
    }
  };

  const addFiles = async () => {
    if (files.length >= MAX_FILES) {
      Alert.alert(`Up to ${MAX_FILES} files per message`);
      return;
    }
    setPicking('Opening…');
    try {
      const r = await pickDocuments(MAX_FILES - files.length, (s) => setPicking(s));
      if (r.files.length) setAtts((prev) => [...prev, ...r.files]);
      if (r.skipped.length) Alert.alert('Some files were not added', r.skipped.join('\n'));
    } catch (e: any) {
      Alert.alert('Could not add file', e?.message ?? String(e));
    } finally {
      setPicking(null);
    }
  };

  const addImage = (source: PickSource) => {
    if (!vision) {
      Alert.alert(
        `${selectedModel?.name ?? 'This model'} can't read images`,
        'Switch to a vision model to attach photos.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Choose vision model', onPress: () => router.push({ pathname: '/models', params: { filter: 'vision' } }) },
        ],
      );
      return;
    }
    if (images.length >= MAX_ATTACHMENTS) {
      Alert.alert(`Up to ${MAX_ATTACHMENTS} images per message`);
      return;
    }
    addFrom(source);
  };

  const onAttach = () =>
    menu('Attach', ['Take photo', 'Choose photo', 'Choose file (PDF, Excel, CSV, text…)'], (i) =>
      i === 2 ? addFiles() : addImage(i === 0 ? 'camera' : 'library'),
    );

  const removeImage = (a: ImageAttachment) => {
    deleteAttachments([a]);
    setAtts((prev) => prev.filter((x) => x.name !== a.name));
  };

  const removeFile = (a: FileAttachment) => {
    discardFile(a);
    setAtts((prev) => prev.filter((x) => x.name !== a.name));
  };

  const setMode = (a: FileAttachment, mode: FileMode) =>
    setAtts((prev) => prev.map((x) => (x.name === a.name ? { ...a, mode } : x)));

  const fileMenu = (a: FileAttachment) => {
    if (a.unit !== 'page') {
      menu(a.title, ['Remove'], () => removeFile(a));
      return;
    }
    const modes: { m: FileMode; label: string }[] = [
      { m: 'auto', label: 'Auto: text, scanned pages as images' },
      { m: 'text', label: 'Text only (cheapest)' },
      { m: 'pages', label: 'Page images (charts, tables, slides)' },
    ];
    menu(`Send ${a.title} as`, [...modes.map((x) => (x.m === a.mode ? `✓ ${x.label}` : x.label)), 'Remove'], (i) =>
      i === modes.length ? removeFile(a) : setMode(a, modes[i].m),
    );
  };

  const fileMeta = (a: FileAttachment) => {
    const others = [...chatFiles(messages), ...files.filter((f) => f.name !== a.name)];
    const d = describeFile(a, others, selectedModel);
    const units = `${a.units} ${a.unit}${a.units === 1 ? '' : 's'}`;
    const mode = a.unit === 'page' && a.mode !== 'auto' ? (a.mode === 'text' ? ' · text' : ' · pages') : '';
    return `${a.unit === 'part' ? formatBytes(a.size) : units} · ~${formatTokens(d.tokens)} tok · ${d.route === 'inline' ? 'full' : 'search'}${mode}`;
  };

  const onSend = async () => {
    const t = text;
    const list = atts;
    setText('');
    setAtts([]);
    try {
      await send(t, list);
    } catch (e: any) {
      setText(t);
      setAtts(list);
      Alert.alert('Could not send', e?.message ?? String(e));
    }
  };

  const toggleTools = () => {
    if (toolsUnsupported) {
      Alert.alert(`${selectedModel?.name ?? 'This model'} can't use tools`, 'Pick another model for web search, Python and artifacts.');
      return;
    }
    updateSettings({ tools: !settings.tools });
  };

  return (
    <EnterToSend enabled={canSend} onSubmit={onSend} style={[styles.box, { backgroundColor: c.surface }]}>
      {(atts.length > 0 || !!picking) && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbs} keyboardShouldPersistTaps="handled">
          {files.map((a) => (
            <View key={a.name}>
              <Pressable
                onPress={() => fileMenu(a)}
                accessibilityRole="button"
                accessibilityLabel={`${a.title}, ${fileMeta(a)}. Options`}
                style={[styles.fileChip, { backgroundColor: c.bg, borderColor: c.border }]}
              >
                <View style={[styles.fileIcon, { backgroundColor: c.selected }]}>
                  <Text style={[styles.fileExt, { color: c.accent }]}>{(a.ext || 'txt').slice(0, 4).toUpperCase()}</Text>
                </View>
                <View style={{ flexShrink: 1 }}>
                  <Text numberOfLines={1} style={[styles.fileTitle, { color: c.text }]}>{a.title}</Text>
                  <Text numberOfLines={1} style={[styles.fileMeta, { color: c.muted }]}>{fileMeta(a)}</Text>
                </View>
              </Pressable>
              <Pressable
                accessibilityLabel={`Remove ${a.title}`}
                hitSlop={8}
                onPress={() => removeFile(a)}
                style={[styles.remove, { backgroundColor: c.text, borderColor: c.surface }]}
              >
                <Icon name="close" size={11} color={c.bg} strokeWidth={2.6} />
              </Pressable>
            </View>
          ))}
          {images.map((a) => (
            <View key={a.name}>
              <Image source={{ uri: attachmentUri(a.name) }} style={[styles.thumb, { backgroundColor: c.surfaceStrong }]} />
              <Pressable
                accessibilityLabel="Remove image"
                hitSlop={8}
                onPress={() => removeImage(a)}
                style={[styles.remove, { backgroundColor: c.text, borderColor: c.surface }]}
              >
                <Icon name="close" size={11} color={c.bg} strokeWidth={2.6} />
              </Pressable>
            </View>
          ))}
          {!!picking && (
            <View style={[picking === 'image' ? styles.thumb : styles.fileChip, styles.center, { backgroundColor: c.surfaceStrong, borderColor: c.border, flexDirection: 'row', gap: 8 }]}>
              <ActivityIndicator color={c.muted} />
              {picking !== 'image' && <Text numberOfLines={1} style={[styles.fileMeta, { color: c.muted, maxWidth: 160 }]}>{picking}</Text>}
            </View>
          )}
        </ScrollView>
      )}
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder={files.length ? 'Ask about the file' : images.length ? 'Ask about the image' : 'Message'}
        placeholderTextColor={c.faint}
        multiline
        style={[styles.input, { color: c.text }]}
        accessibilityLabel="Message"
      />
      <View style={styles.row}>
        <View style={styles.left}>
          <Pressable
            onPress={onAttach}
            disabled={busy || !!picking}
            accessibilityRole="button"
            accessibilityLabel="Attach photo or file"
            style={[styles.attach, { borderColor: c.border, backgroundColor: c.bg }]}
          >
            <Icon name="plus" size={18} color={c.text} strokeWidth={2} />
          </Pressable>
          <Pressable
            onPress={toggleTools}
            accessibilityRole="switch"
            accessibilityState={{ checked: toolsOn }}
            accessibilityLabel="Tools: web search, Python, artifacts"
            style={[
              styles.effort,
              { borderColor: toolsOn ? c.accent : c.border, backgroundColor: toolsOn ? c.selected : c.bg, opacity: toolsUnsupported ? 0.45 : 1 },
            ]}
          >
            <Icon name="tool" size={15} color={toolsOn ? c.accent : c.muted} strokeWidth={2} />
            <Text style={[styles.effortText, { color: toolsOn ? c.accent : c.muted }]}>Tools</Text>
          </Pressable>
          {selectedModel?.supportsEffort && (
            <Pressable
              onPress={pickEffort}
              accessibilityRole="button"
              accessibilityLabel={`Reasoning effort: ${effortLabel(settings.effort)}`}
              style={[styles.effort, { borderColor: c.border, backgroundColor: c.bg }]}
            >
              <Icon name="bars" size={15} color={c.accent} strokeWidth={2} />
              <Text style={[styles.effortText, { color: c.text }]}>{effortLabel(settings.effort)}</Text>
              <Icon name="chevronDown" size={12} color={c.muted} strokeWidth={2.4} />
            </Pressable>
          )}
        </View>
        {busy ? (
          <Pressable accessibilityLabel="Stop" onPress={stop} style={[styles.send, { backgroundColor: c.text }]}>
            <View style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: c.bg }} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityLabel="Send"
            disabled={!canSend}
            onPress={onSend}
            style={[styles.send, { backgroundColor: canSend ? c.accent : c.surfaceStrong }]}
          >
            <Icon name="arrowUp" size={18} color={canSend ? c.onAccent : c.faint} strokeWidth={2.2} />
          </Pressable>
        )}
      </View>
    </EnterToSend>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 24, paddingTop: 6, paddingBottom: 6, paddingLeft: 14, paddingRight: 6, gap: 2 },
  thumbs: { gap: 10, paddingTop: 8, paddingBottom: 4, paddingRight: 8 },
  thumb: { width: 64, height: 64, borderRadius: 12 },
  fileChip: {
    height: 64, minWidth: 150, maxWidth: 240, borderRadius: 12, borderWidth: 1, paddingHorizontal: 10,
    flexDirection: 'row', alignItems: 'center', gap: 10,
  },
  fileIcon: { width: 38, height: 44, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  fileExt: { fontSize: 10, fontWeight: '700', letterSpacing: 0.3 },
  fileTitle: { fontSize: 13.5, fontWeight: '600' },
  fileMeta: { fontSize: 11.5, marginTop: 2 },
  center: { alignItems: 'center', justifyContent: 'center' },
  remove: {
    position: 'absolute', top: -6, right: -6, width: 22, height: 22, borderRadius: 11, borderWidth: 2,
    alignItems: 'center', justifyContent: 'center',
  },
  input: { fontSize: 16, lineHeight: 21, minHeight: 36, maxHeight: 160, paddingTop: 8, paddingBottom: 6, paddingRight: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  left: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: -6 },
  attach: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  effort: { height: 32, borderWidth: 1, borderRadius: 16, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  effortText: { fontSize: 13, fontWeight: '500' },
  send: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
});
