import * as Clipboard from 'expo-clipboard';
import { File } from 'expo-file-system';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { Icon } from '../components/Icon';
import { CDN } from '../engine/engineHtml';
import { attachmentFile, attachmentUri } from '../lib/images';
import { useColors } from '../lib/theme';

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function wrap(format: string, src: string, dark: boolean) {
  const viewport = '<meta name="viewport" content="width=device-width, initial-scale=1">';
  if (format === 'svg') {
    return `<!DOCTYPE html><html><head><meta charset="utf-8">${viewport}<style>
      html,body{margin:0;min-height:100%;background:#fff}body{display:flex;align-items:center;justify-content:center;min-height:100vh;padding:12px;box-sizing:border-box}
      svg{max-width:100%;height:auto}</style></head><body>${src}</body></html>`;
  }
  if (format === 'mermaid') {
    return `<!DOCTYPE html><html><head><meta charset="utf-8">${viewport}<style>
      body{margin:0;padding:16px;background:${dark ? '#111113' : '#fff'};color:${dark ? '#ededef' : '#18181b'};font-family:-apple-system,sans-serif}
      .mermaid{display:flex;justify-content:center}.mermaid svg{max-width:100%;height:auto}#err{color:#c42b1c;white-space:pre-wrap;font-size:13px}</style>
      <script src="${CDN.mermaid}"></script></head><body><pre class="mermaid">${escapeHtml(src)}</pre><div id="err"></div>
      <script>mermaid.initialize({startOnLoad:false,theme:'${dark ? 'dark' : 'default'}',securityLevel:'strict'});
      mermaid.run().catch(function(e){document.getElementById('err').textContent='Diagram error: '+(e&&e.message||e)});</script></body></html>`;
  }
  if (/<html[\s>]/i.test(src)) return src;
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${viewport}</head><body>${src}</body></html>`;
}

export default function ArtifactScreen() {
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { name, title, format } = useLocalSearchParams<{ name: string; title?: string; format?: string }>();
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    new File(attachmentFile(name))
      .text()
      .then(setSrc)
      .catch((e) => setError(String(e?.message ?? e)));
  }, [name]);

  const share = async () => {
    try {
      await Sharing.shareAsync(attachmentUri(name), {
        mimeType: format === 'svg' ? 'image/svg+xml' : format === 'html' ? 'text/html' : 'text/plain',
        dialogTitle: title ?? 'Artifact',
      });
    } catch (e: any) {
      Alert.alert('Could not share', e?.message ?? String(e));
    }
  };

  return (
    <View style={[styles.flex, { backgroundColor: c.bg }]}>
      <View style={[styles.header, { paddingTop: insets.top, borderBottomColor: c.border }]}>
        <Pressable accessibilityLabel="Close" onPress={() => router.back()} style={styles.btn}>
          <Icon name="close" size={20} color={c.text} strokeWidth={2} />
        </Pressable>
        <View style={styles.titleWrap}>
          <Text numberOfLines={1} style={[styles.title, { color: c.text }]}>{title ?? 'Artifact'}</Text>
          <Text style={[styles.sub, { color: c.muted }]}>
            {format === 'html' ? 'HTML' : format === 'svg' ? 'SVG' : 'Mermaid'} · runs in a sandbox
          </Text>
        </View>
        <Pressable
          accessibilityLabel="Copy source"
          onPress={() => src && Clipboard.setStringAsync(src)}
          style={styles.btn}
        >
          <Icon name="copy" size={19} color={c.text} strokeWidth={1.8} />
        </Pressable>
        <Pressable accessibilityLabel="Share" onPress={share} style={styles.btn}>
          <Icon name="share" size={20} color={c.text} strokeWidth={1.8} />
        </Pressable>
      </View>
      {error ? (
        <View style={styles.center}>
          <Text style={{ color: c.danger }}>{error}</Text>
        </View>
      ) : src == null ? (
        <View style={styles.center}>
          <ActivityIndicator color={c.muted} />
        </View>
      ) : (
        <WebView
          source={{ html: wrap(format ?? 'html', src, c.isDark), baseUrl: 'https://artifact.openllm.local/' }}
          originWhitelist={['*']}
          javaScriptEnabled
          incognito
          setSupportMultipleWindows={false}
          allowsInlineMediaPlayback
          style={{ flex: 1, backgroundColor: format === 'svg' ? '#FFFFFF' : c.bg }}
          // No onMessage: the page has no bridge to the app. Links open in the browser.
          onShouldStartLoadWithRequest={(req) => {
            if (req.navigationType === 'click' && /^https?:/i.test(req.url)) {
              Linking.openURL(req.url);
              return false;
            }
            return true;
          }}
        />
      )}
      <View style={{ height: insets.bottom, backgroundColor: c.bg }} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  btn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  titleWrap: { flex: 1, paddingHorizontal: 4 },
  title: { fontSize: 16, fontWeight: '600' },
  sub: { fontSize: 12, marginTop: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
});
