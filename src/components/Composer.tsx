import { useRouter } from 'expo-router';
import { useState } from 'react';
import {
  ActionSheetIOS, ActivityIndicator, Alert, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import type { Effort } from '../lib/api';
import { Attachment, MAX_ATTACHMENTS, PickSource, attachmentUri, deleteAttachments, pickImages } from '../lib/images';
import { useApp } from '../lib/store';
import { useColors } from '../lib/theme';
import { Icon } from './Icon';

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
  const { send, stop, streaming, selectedModel, settings, updateSettings, selectedModelId } = useApp();
  const [text, setText] = useState('');
  const [images, setImages] = useState<Attachment[]>([]);
  const [picking, setPicking] = useState(false);
  const busy = !!streaming;
  const canSend = !busy && !picking && (text.trim().length > 0 || images.length > 0) && !!selectedModelId;
  const vision = !!selectedModel?.vision;

  const pickEffort = () =>
    menu('Reasoning effort', EFFORTS.map((e) => e.label), (i) => updateSettings({ effort: EFFORTS[i].value }));

  const addFrom = async (source: PickSource) => {
    setPicking(true);
    try {
      const added = await pickImages(source, MAX_ATTACHMENTS - images.length);
      if (added.length) setImages((prev) => [...prev, ...added]);
    } catch (e: any) {
      Alert.alert('Could not add image', e?.message ?? String(e));
    } finally {
      setPicking(false);
    }
  };

  const onAttach = () => {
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
    menu('Add image', ['Take photo', 'Choose from library'], (i) => addFrom(i === 0 ? 'camera' : 'library'));
  };

  const removeImage = (a: Attachment) => {
    deleteAttachments([a]);
    setImages((prev) => prev.filter((x) => x.name !== a.name));
  };

  const onSend = async () => {
    const t = text;
    const imgs = images;
    setText('');
    setImages([]);
    try {
      await send(t, imgs);
    } catch (e: any) {
      setText(t);
      setImages(imgs);
      Alert.alert('Could not send', e?.message ?? String(e));
    }
  };

  return (
    <View style={[styles.box, { backgroundColor: c.surface }]}>
      {(images.length > 0 || picking) && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbs}>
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
          {picking && (
            <View style={[styles.thumb, styles.center, { backgroundColor: c.surfaceStrong }]}>
              <ActivityIndicator color={c.muted} />
            </View>
          )}
        </ScrollView>
      )}
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder={images.length ? 'Ask about the image' : 'Message'}
        placeholderTextColor={c.faint}
        multiline
        style={[styles.input, { color: c.text }]}
        accessibilityLabel="Message"
      />
      <View style={styles.row}>
        <View style={styles.left}>
          <Pressable
            onPress={onAttach}
            disabled={busy || picking}
            accessibilityRole="button"
            accessibilityLabel={vision ? 'Attach image' : 'Attach image (needs a vision model)'}
            style={[styles.attach, { borderColor: c.border, backgroundColor: c.bg, opacity: vision ? 1 : 0.45 }]}
          >
            <Icon name="plus" size={18} color={c.text} strokeWidth={2} />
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
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 24, paddingTop: 6, paddingBottom: 6, paddingLeft: 14, paddingRight: 6, gap: 2 },
  thumbs: { gap: 10, paddingTop: 8, paddingBottom: 4, paddingRight: 8 },
  thumb: { width: 64, height: 64, borderRadius: 12 },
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
