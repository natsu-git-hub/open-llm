import * as Clipboard from 'expo-clipboard';
import { Fragment, memo, useMemo, useState } from 'react';
import { Image, Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMarkdown } from 'react-native-marked';
import { splitThink } from '../lib/api';
import type { Message } from '../lib/db';
import { Attachment, attachmentUri, parseAttachments } from '../lib/images';
import { Colors, mono } from '../lib/theme';
import { Icon } from './Icon';

function Markdown({ value, c }: { value: string; c: Colors & { isDark: boolean } }) {
  const elements = useMarkdown(value, {
    colorScheme: c.isDark ? 'dark' : 'light',
    theme: { colors: { code: c.code, link: c.accent, text: c.text, border: c.border } },
    styles: {
      text: { fontSize: 16, lineHeight: 24, color: c.text },
      paragraph: { paddingVertical: 4 },
      strong: { fontWeight: '700' },
      codespan: { fontFamily: mono, fontSize: 14, backgroundColor: c.surface, color: c.text },
      code: { backgroundColor: c.code, borderColor: c.border, borderWidth: 1, borderRadius: 12, padding: 12, marginVertical: 6 },
      codeText: { fontFamily: mono, fontSize: 13, lineHeight: 19, color: c.text },
      h1: { fontSize: 22, fontWeight: '700', color: c.text, paddingVertical: 6 },
      h2: { fontSize: 19, fontWeight: '700', color: c.text, paddingVertical: 6 },
      h3: { fontSize: 17, fontWeight: '700', color: c.text, paddingVertical: 4 },
      li: { fontSize: 16, lineHeight: 24, color: c.text },
      blockquote: { borderLeftColor: c.border },
      table: { borderColor: c.border },
      tableCell: { borderColor: c.border },
    },
  });
  return (
    <View>
      {elements.map((el, i) => (
        <Fragment key={i}>{el}</Fragment>
      ))}
    </View>
  );
}

function Reasoning({ text, live, c }: { text: string; live: boolean; c: Colors & { isDark: boolean } }) {
  const [open, setOpen] = useState(false);
  const expanded = live || open;
  return (
    <View style={expanded ? [styles.reasonBox, { borderColor: c.border }] : undefined}>
      <Pressable onPress={() => setOpen((o) => !o)} hitSlop={8} style={styles.reasonHead} accessibilityRole="button">
        {live ? (
          <View style={[styles.dot, { backgroundColor: c.accent }]} />
        ) : (
          <Icon name="sun" size={15} color={c.muted} strokeWidth={1.8} />
        )}
        <Text style={[styles.reasonLabel, { color: c.muted }]}>{live ? 'Thinking…' : 'Reasoning'}</Text>
        <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={13} color={c.muted} strokeWidth={2} />
      </Pressable>
      {expanded && (
        <Text style={[styles.reasonText, { color: c.muted }]} numberOfLines={live && !open ? 6 : undefined}>
          {live && !open ? text.slice(-600) : text}
        </Text>
      )}
    </View>
  );
}

function ImageViewer({ image, onClose }: { image: Attachment | null; onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={!!image} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.viewer} onPress={onClose} accessibilityLabel="Close image">
        {image && (
          <Image
            source={{ uri: attachmentUri(image.name) }}
            style={{ width, height: height - insets.top - insets.bottom }}
            resizeMode="contain"
          />
        )}
        <View style={[styles.viewerClose, { top: insets.top + 8 }]}>
          <Icon name="close" size={20} color="#FFFFFF" strokeWidth={2.2} />
        </View>
      </Pressable>
    </Modal>
  );
}

function UserImages({ images, onOpen }: { images: Attachment[]; onOpen: (a: Attachment) => void }) {
  const single = images.length === 1;
  return (
    <View style={styles.userImages}>
      {images.map((a) => {
        const ratio = a.width && a.height ? a.width / a.height : 1;
        const w = single ? Math.min(220, 220 * Math.min(ratio, 1.6)) : 104;
        const h = single ? w / ratio : 104;
        return (
          <Pressable key={a.name} onPress={() => onOpen(a)} accessibilityLabel="View image">
            <Image source={{ uri: attachmentUri(a.name) }} style={{ width: w, height: Math.min(h, 280), borderRadius: 14 }} />
          </Pressable>
        );
      })}
    </View>
  );
}

type Props = {
  message: Message;
  c: Colors & { isDark: boolean };
  live?: { content: string; reasoning: string } | null;
  isLast?: boolean;
  onRegenerate?: () => void;
};

export const MessageView = memo(function MessageView({ message, c, live, isLast, onRegenerate }: Props) {
  const [copied, setCopied] = useState(false);
  const rawContent = live ? live.content : message.content;
  const think = useMemo(() => splitThink(rawContent), [rawContent]);
  const images = useMemo(() => parseAttachments(message.attachments), [message.attachments]);
  const [viewing, setViewing] = useState<Attachment | null>(null);

  if (message.role === 'user') {
    return (
      <View style={styles.userWrap}>
        {images.length > 0 && <UserImages images={images} onOpen={setViewing} />}
        {!!message.content && (
          <View style={[styles.userBubble, { backgroundColor: c.surface }]}>
            <Text selectable style={[styles.userText, { color: c.text }]}>
              {message.content}
            </Text>
          </View>
        )}
        <ImageViewer image={viewing} onClose={() => setViewing(null)} />
      </View>
    );
  }

  const reasoning = (live ? live.reasoning : message.reasoning ?? '') + think.reasoning;
  const answer = think.answer;
  const thinkingNow = !!live && (!answer || think.thinking);

  return (
    <View style={styles.assistant}>
      {!!reasoning && <Reasoning text={reasoning.trim()} live={thinkingNow} c={c} />}
      {!!answer && <Markdown value={answer} c={c} />}
      {live && !answer && !reasoning && <Text style={{ color: c.muted, fontSize: 15 }}>…</Text>}
      {!!message.error && (
        <View style={[styles.errorBox, { borderColor: c.danger }]}>
          <Text style={{ color: c.danger, fontSize: 14, lineHeight: 20 }}>{message.error}</Text>
        </View>
      )}
      {!live && (
        <View style={styles.actions}>
          {!!answer && (
            <Pressable
              accessibilityLabel="Copy reply"
              style={styles.actionBtn}
              onPress={async () => {
                await Clipboard.setStringAsync(answer);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
            >
              <Icon name={copied ? 'check' : 'copy'} size={17} color={c.muted} strokeWidth={1.8} />
            </Pressable>
          )}
          {isLast && onRegenerate && (
            <Pressable accessibilityLabel="Regenerate" style={styles.actionBtn} onPress={onRegenerate}>
              <Icon name="refresh" size={17} color={c.muted} strokeWidth={1.8} />
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  userWrap: { alignItems: 'flex-end', gap: 6 },
  userImages: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6, maxWidth: '85%' },
  viewer: { flex: 1, backgroundColor: 'rgba(0,0,0,0.94)', alignItems: 'center', justifyContent: 'center' },
  viewerClose: {
    position: 'absolute', right: 16, width: 36, height: 36, borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center',
  },
  userBubble: {
    alignSelf: 'flex-end', maxWidth: '85%', paddingVertical: 10, paddingHorizontal: 14,
    borderTopLeftRadius: 20, borderTopRightRadius: 20, borderBottomLeftRadius: 20, borderBottomRightRadius: 6,
  },
  userText: { fontSize: 16, lineHeight: 22 },
  assistant: { gap: 8 },
  reasonBox: { borderWidth: 1, borderRadius: 14, padding: 10, gap: 6 },
  reasonHead: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  reasonLabel: { fontSize: 13, fontWeight: '500' },
  reasonText: { fontSize: 13, lineHeight: 19 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  errorBox: { borderWidth: 1, borderRadius: 12, padding: 10 },
  actions: { flexDirection: 'row', gap: 4, marginLeft: -8 },
  actionBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
});
