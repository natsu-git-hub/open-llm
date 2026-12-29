import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { Fragment, ReactNode, isValidElement, memo, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Image, Linking, Modal, Pressable, StyleSheet, Text, TextStyle, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Renderer, useMarkdown } from 'react-native-marked';
import { splitThink } from '../lib/api';
import type { Message } from '../lib/db';
import { formatBytes } from '../lib/files';
import { FileAttachment, ImageAttachment, attachmentUri, isFile, isImage, parseAttachments } from '../lib/images';
import { Colors, mono } from '../lib/theme';
import { ToolOutput, ToolStep, mimeFor, parseSteps } from '../lib/tools';
import { Icon, IconName } from './Icon';

type C = Colors & { isDark: boolean };

async function shareFile(name: string, title: string, mime?: string) {
  try {
    if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device');
    await Sharing.shareAsync(attachmentUri(name), { mimeType: mime ?? mimeFor(name.split('.').pop() ?? ''), dialogTitle: title });
  } catch (e: any) {
    Alert.alert('Could not open file', e?.message ?? String(e));
  }
}

const TOOL_ICON: Record<string, IconName> = {
  web_search: 'globe', web_fetch: 'globe', run_python: 'code', create_artifact: 'spark', create_file: 'file', search_documents: 'search',
};

function Steps({ steps, live, c }: { steps: ToolStep[]; live: boolean; c: C }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <View style={styles.steps}>
      {steps.map((s) => {
        const expanded = open === s.id;
        const running = s.status === 'running' && live;
        const color = s.status === 'error' ? c.danger : c.muted;
        const canOpen = !!s.detail;
        return (
          <View key={s.id} style={[styles.step, { borderColor: c.border, backgroundColor: expanded ? c.surface : 'transparent' }]}>
            <Pressable
              disabled={!canOpen}
              onPress={() => setOpen(expanded ? null : s.id)}
              accessibilityRole="button"
              accessibilityLabel={s.summary}
              style={styles.stepHead}
            >
              {running ? (
                <ActivityIndicator size="small" color={c.accent} style={{ width: 15, height: 15, transform: [{ scale: 0.75 }] }} />
              ) : (
                <Icon name={s.status === 'error' ? 'warn' : TOOL_ICON[s.name] ?? 'tool'} size={15} color={s.status === 'error' ? c.danger : c.accent} strokeWidth={1.9} />
              )}
              <Text numberOfLines={expanded ? undefined : 1} style={[styles.stepText, { color }]}>{s.summary}</Text>
              {canOpen && <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} color={c.faint} strokeWidth={2.2} />}
            </Pressable>
            {expanded && !!s.detail && (
              <Text selectable style={[styles.stepDetail, { color: c.muted, fontFamily: s.name === 'run_python' ? mono : undefined }]}>
                {s.detail}
              </Text>
            )}
          </View>
        );
      })}
    </View>
  );
}

function Outputs({ outputs, c, onImage }: { outputs: ToolOutput[]; c: C; onImage: (name: string) => void }) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const imgW = Math.min(width - 36, 520);
  return (
    <View style={styles.outputs}>
      {outputs.map((o) => {
        if (o.type === 'image') {
          return (
            <Pressable key={o.name} onPress={() => onImage(o.name)} accessibilityLabel={`${o.title ?? 'Chart'}, view full screen`}>
              <Image
                source={{ uri: attachmentUri(o.name) }}
                style={{ width: imgW, height: imgW * 0.68, borderRadius: 12, backgroundColor: '#FFFFFF' }}
                resizeMode="contain"
              />
            </Pressable>
          );
        }
        if (o.type === 'artifact') {
          return (
            <Pressable
              key={o.name}
              onPress={() => router.push({ pathname: '/artifact', params: { name: o.name, title: o.title, format: o.format } })}
              accessibilityRole="button"
              accessibilityLabel={`Open ${o.title}`}
              style={[styles.card, { borderColor: c.border, backgroundColor: c.surface }]}
            >
              <View style={[styles.cardIcon, { backgroundColor: c.selected }]}>
                <Icon name={o.format === 'html' ? 'code' : o.format === 'svg' ? 'image' : 'spark'} size={18} color={c.accent} strokeWidth={1.9} />
              </View>
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={[styles.cardTitle, { color: c.text }]}>{o.title}</Text>
                <Text style={[styles.cardMeta, { color: c.muted }]}>
                  {o.format === 'html' ? 'HTML page' : o.format === 'svg' ? 'SVG image' : 'Diagram'} · tap to open
                </Text>
              </View>
              <Icon name="expand" size={16} color={c.muted} strokeWidth={1.9} />
            </Pressable>
          );
        }
        return (
          <Pressable
            key={o.name}
            onPress={() => shareFile(o.name, o.title, o.mime)}
            accessibilityRole="button"
            accessibilityLabel={`Save or share ${o.title}`}
            style={[styles.card, { borderColor: c.border, backgroundColor: c.surface }]}
          >
            <View style={[styles.cardIcon, { backgroundColor: c.selected }]}>
              <Text style={[styles.ext, { color: c.accent }]}>{(o.title.split('.').pop() ?? '').slice(0, 4).toUpperCase()}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={[styles.cardTitle, { color: c.text }]}>{o.title}</Text>
              <Text style={[styles.cardMeta, { color: c.muted }]}>{formatBytes(o.size)} · tap to save or share</Text>
            </View>
            <Icon name="download" size={17} color={c.muted} strokeWidth={1.9} />
          </Pressable>
        );
      })}
    </View>
  );
}

function UserFiles({ files, c }: { files: FileAttachment[]; c: C }) {
  return (
    <View style={styles.userFiles}>
      {files.map((a) => (
        <Pressable
          key={a.name}
          onPress={() => shareFile(a.name, a.title)}
          accessibilityRole="button"
          accessibilityLabel={`${a.title}. Open`}
          style={[styles.userFile, { borderColor: c.border, backgroundColor: c.bg }]}
        >
          <View style={[styles.cardIcon, { backgroundColor: c.selected, width: 34, height: 40 }]}>
            <Text style={[styles.ext, { color: c.accent }]}>{(a.ext || 'txt').slice(0, 4).toUpperCase()}</Text>
          </View>
          <View style={{ flexShrink: 1 }}>
            <Text numberOfLines={1} style={[styles.cardTitle, { color: c.text, fontSize: 14 }]}>{a.title}</Text>
            <Text numberOfLines={1} style={[styles.cardMeta, { color: c.muted }]}>
              {a.unit === 'part' ? formatBytes(a.size) : `${a.units} ${a.unit}${a.units === 1 ? '' : 's'}`}
              {a.unit === 'page' && a.mode !== 'auto' ? (a.mode === 'text' ? ' · text only' : ' · page images') : ''}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Every web URL a reply's tools touched, for resolving citations that name only a site. */
function sourceUrls(steps: ToolStep[]) {
  const urls = new Set<string>();
  for (const st of steps) {
    const text = `${st.args ?? ''} ${typeof st.result === 'string' ? st.result : ''}`;
    for (const m of text.matchAll(/https?:\/\/[^\s"'<>)\]\\]+/g)) urls.add(m[0].replace(/[.,;:]+$/, ''));
  }
  return [...urls];
}

/** Normalise the citation styles models use so they all end up as plain Markdown links. */
function tidyCitations(text: string, sources: string[]) {
  const bySite = (name: string) => {
    const n = name.trim().toLowerCase().replace(/^www\./, '');
    return sources.find((u) => hostOf(u).toLowerCase() === n) ?? sources.find((u) => hostOf(u).toLowerCase().endsWith(`.${n}`));
  };
  return text
    .replace(/[\u202F\u2007\u2009\u200A]/g, ' ') // gpt-oss narrow spaces render as no space at all
    .replace(/【\s*(https?:\/\/[^\s】]+)\s*】/g, (_m, url: string) => ` [${hostOf(url)}](${url})`) // gpt-oss 【https://…】
    .replace(/【\s*([a-z0-9.-]+\.[a-z]{2,})\s*】/gi, (_m, site: string) => {
      const url = bySite(site); // gpt-oss 【expo.dev】: link it to the page the tools actually read
      return url ? ` [${hostOf(url)}](${url})` : ` (${site})`;
    })
    .replace(/\s*【[^】]*】/g, '') // internal refs like 【4†L1-L5】, which have no URL
    .replace(/\(\s*(\[[^\]\n]{1,60}\]\(https?:\/\/[^)\s]+\))\s*\)/g, ' $1') // "([site](url))" → chip
    .replace(/\s+(\[[^\]\n]{1,60}\]\(https?:\/\/[^)\s]+\))/g, ' $1'); // no double spaces before chips
}

function plainText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(plainText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return plainText(node.props.children);
  return '';
}

/** A link whose text is just its site, its URL, a number or "source" is a citation. */
function isCitation(text: string, href: string) {
  const t = text.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!t) return true;
  const h = hostOf(href).toLowerCase();
  const bare = href.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  return t === href.toLowerCase() || t.replace(/^www\./, '') === h || t === bare || /^\d{1,2}$/.test(t)
    || /^(source|link|here)$/.test(t) || (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(t) && h.endsWith(t.replace(/^www\./, '')));
}

class ChatRenderer extends Renderer {
  private colors: C;
  constructor(colors: C) {
    super();
    this.colors = colors;
  }
  link(children: string | ReactNode[], href: string, style?: TextStyle): ReactNode {
    const c = this.colors;
    const open = () => Linking.openURL(href).catch(() => {});
    if (/^https?:/i.test(href) && isCitation(plainText(children), href)) {
      const site = hostOf(href);
      return (
        <Text key={this.getKey()} onPress={open} accessibilityRole="link" accessibilityLabel={`Source: ${site}`} suppressHighlighting={false}
          style={[styles.citeText, { color: c.muted, backgroundColor: c.surfaceStrong }]}>
          {`\u00A0${site.length > 28 ? `${site.slice(0, 26)}…` : site}\u00A0`}
        </Text>
      );
    }
    return (
      <Text key={this.getKey()} onPress={open} accessibilityRole="link" style={[style, { color: c.accent, fontStyle: 'normal', textDecorationLine: 'underline', textDecorationColor: c.border }]}>
        {children}
      </Text>
    );
  }
}

function Markdown({ value, c, sources = [] }: { value: string; c: Colors & { isDark: boolean }; sources?: string[] }) {
  const renderer = useMemo(() => new ChatRenderer(c), [c]);
  const elements = useMarkdown(tidyCitations(value, sources), {
    renderer,
    colorScheme: c.isDark ? 'dark' : 'light',
    theme: { colors: { code: c.code, link: c.accent, text: c.text, border: c.border } },
    styles: {
      text: { fontSize: 16, lineHeight: 24, color: c.text },
      paragraph: { paddingVertical: 4 },
      strong: { fontWeight: '700' },
      link: { fontStyle: 'normal' },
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

/** The pages a reply read, as tappable chips, so sources show however the model cited them. */
function Sources({ steps, c }: { steps: ToolStep[]; c: C }) {
  const seen = new Set<string>();
  const urls: { url: string; title: string }[] = [];
  for (const st of steps) {
    let url: string | undefined;
    if (st.name === 'web_fetch' && st.status !== 'error') {
      try {
        url = (JSON.parse(st.args) as { url?: string }).url;
      } catch {
        /* malformed args */
      }
    }
    if (url && /^https?:/i.test(url) && !seen.has(url)) {
      seen.add(url);
      const title = (typeof st.result === 'string' ? /^#\s+(.+)/.exec(st.result)?.[1] : undefined)?.trim() ?? '';
      urls.push({ url, title });
    }
  }
  if (!urls.length) return null;
  return (
    <View style={styles.sources}>
      {urls.slice(0, 6).map(({ url, title }) => (
        <Pressable
          key={url}
          onPress={() => Linking.openURL(url).catch(() => {})}
          accessibilityRole="link"
          accessibilityLabel={`Source: ${title || hostOf(url)}, ${hostOf(url)}`}
          style={[styles.source, { backgroundColor: c.surface, borderColor: c.border }]}
        >
          <Icon name="globe" size={12} color={c.muted} strokeWidth={1.9} />
          <Text numberOfLines={1} style={[styles.sourceText, { color: c.muted }]}>
            <Text style={{ color: c.text }}>{hostOf(url)}</Text>
            {title ? ` · ${title}` : ''}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const STEP_WORDS: Record<string, [string, string]> = {
  web_search: ['searched the web', 'searches'],
  web_fetch: ['read 1 page', 'pages read'],
  run_python: ['ran Python', 'Python runs'],
  create_artifact: ['made an artifact', 'artifacts'],
  create_file: ['made a file', 'files made'],
  search_documents: ['searched your files', 'file searches'],
};

function activitySummary(reasoning: boolean, steps: ToolStep[]) {
  const counts = new Map<string, number>();
  for (const s of steps) counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
  const parts: string[] = reasoning ? ['Thought'] : [];
  for (const [name, n] of counts) {
    const [one, many] = STEP_WORDS[name] ?? ['used a tool', 'tool calls'];
    parts.push(n === 1 ? one : `${n} ${many}`);
  }
  const text = parts.join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Reasoning and tool calls, folded into one quiet line until tapped. */
function Activity({
  reasoning, steps, live, current, c,
}: { reasoning: string; steps: ToolStep[]; live: boolean; current: string | null; c: C }) {
  const [open, setOpen] = useState(false);
  const failed = steps.filter((s) => s.status === 'error').length;
  const label = current ?? activitySummary(!!reasoning, steps);
  return (
    <View style={open ? [styles.activityBox, { borderColor: c.border }] : undefined}>
      <Pressable
        onPress={() => setOpen((o) => !o)}
        hitSlop={8}
        style={styles.activityHead}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${label}. ${open ? 'Hide' : 'Show'} details`}
      >
        {current ? (
          <ActivityIndicator size="small" color={c.muted} style={{ width: 15, height: 15, transform: [{ scale: 0.7 }] }} />
        ) : (
          <Icon name={steps.length ? 'tool' : 'sun'} size={14} color={c.faint} strokeWidth={1.8} />
        )}
        <Text numberOfLines={1} style={[styles.activityLabel, { color: c.muted }]}>
          {label}
          {failed > 0 && !current ? <Text style={{ color: c.danger }}>{` · ${failed} failed`}</Text> : null}
        </Text>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} color={c.faint} strokeWidth={2.2} />
      </Pressable>
      {open && (
        <View style={styles.activityBody}>
          {!!reasoning && (
            <Text selectable style={[styles.reasonText, { color: c.muted }]}>
              {reasoning}
            </Text>
          )}
          {steps.length > 0 && <Steps steps={steps} live={live} c={c} />}
        </View>
      )}
    </View>
  );
}

function ImageViewer({ image, onClose }: { image: { name: string } | null; onClose: () => void }) {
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

function UserImages({ images, onOpen }: { images: ImageAttachment[]; onOpen: (a: ImageAttachment) => void }) {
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
  live?: { content: string; reasoning: string; steps: ToolStep[]; status: string | null } | null;
  isLast?: boolean;
  onRegenerate?: () => void;
};

export const MessageView = memo(function MessageView({ message, c, live, isLast, onRegenerate }: Props) {
  const [copied, setCopied] = useState(false);
  const rawContent = live ? live.content : message.content;
  const think = useMemo(() => splitThink(rawContent), [rawContent]);
  const atts = useMemo(() => parseAttachments(message.attachments), [message.attachments]);
  const storedSteps = useMemo(() => parseSteps(message.tools), [message.tools]);
  const [viewing, setViewing] = useState<{ name: string } | null>(null);
  const images = atts.filter(isImage);
  const files = atts.filter(isFile);

  if (message.role === 'user') {
    return (
      <View style={styles.userWrap}>
        {files.length > 0 && <UserFiles files={files} c={c} />}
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
  const steps = live ? live.steps : storedSteps;
  const outputs = steps.flatMap((s) => s.outputs ?? []);
  const sources = sourceUrls(steps);
  const running = live ? steps.find((s) => s.status === 'running') : undefined;
  const thinkingNow = !!live && !running && (!answer || think.thinking);
  const current = !live ? null : running ? running.summary : live.status ? live.status : thinkingNow && (reasoning || steps.length) ? 'Thinking…' : null;

  return (
    <View style={styles.assistant}>
      {(!!reasoning || steps.length > 0 || !!current) && (
        <Activity reasoning={reasoning.trim()} steps={steps} live={!!live} current={current} c={c} />
      )}
      {outputs.length > 0 && <Outputs outputs={outputs} c={c} onImage={(name) => setViewing({ name })} />}
      {!!answer && <Markdown value={answer} c={c} sources={sources} />}
      {!!answer && !live && <Sources steps={steps} c={c} />}
      {live && !answer && !current && !reasoning && !steps.length && <Text style={{ color: c.muted, fontSize: 15 }}>…</Text>}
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
      <ImageViewer image={viewing} onClose={() => setViewing(null)} />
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
  activityBox: { borderWidth: 1, borderRadius: 14, padding: 10, gap: 10 },
  activityHead: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%' },
  activityLabel: { fontSize: 13, fontWeight: '500', flexShrink: 1 },
  activityBody: { gap: 10 },
  reasonText: { fontSize: 13, lineHeight: 19 },
  sources: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  source: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4, maxWidth: 280 },
  sourceText: { fontSize: 12, fontWeight: '500', flexShrink: 1 },
  citeText: { fontSize: 12.5, fontWeight: '600', fontStyle: 'normal' },
  errorBox: { borderWidth: 1, borderRadius: 12, padding: 10 },
  actions: { flexDirection: 'row', gap: 4, marginLeft: -8 },
  actionBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  steps: { gap: 6 },
  step: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 7, alignSelf: 'flex-start', maxWidth: '100%' },
  stepHead: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  stepText: { fontSize: 13, fontWeight: '500', flexShrink: 1 },
  stepDetail: { fontSize: 12, lineHeight: 17, marginTop: 6 },
  outputs: { gap: 8 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 14, padding: 10, maxWidth: 520 },
  cardIcon: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  cardTitle: { fontSize: 15, fontWeight: '600' },
  cardMeta: { fontSize: 12, marginTop: 2 },
  ext: { fontSize: 10, fontWeight: '700', letterSpacing: 0.3 },
  userFiles: { alignItems: 'flex-end', gap: 6, maxWidth: '85%' },
  userFile: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 14, padding: 8, paddingRight: 14 },
});
