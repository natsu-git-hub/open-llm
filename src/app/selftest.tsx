import Constants from 'expo-constants';
import { fetch } from 'expo/fetch';
import { File, Paths } from 'expo-file-system';
import { Redirect, router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { engine } from '../engine/Engine';
import type { ModelInfo } from '../lib/api';
import { buildMessages } from '../lib/context';
import { Message, claimDocs, createChat, deleteChat, listChats, listMessages } from '../lib/db';
import { importFile, pageImageDataUrl } from '../lib/files';
import { FileAttachment } from '../lib/images';
import { useApp } from '../lib/store';
import { mono, useColors } from '../lib/theme';
import { parseSteps, runTool } from '../lib/tools';

/**
 * Dev-only end-to-end check of files, retrieval and tools on a real device/simulator WebView.
 * Open with: openllm://selftest  (release builds redirect home)
 */
export function selftestConfig(): { baseUrl: string | null; apiKey: string | null; tavilyKey: string | null } | null {
  // Only a real self-test build carries a key here; anything else (missing, {}) means off.
  const s = (Constants.expoConfig?.extra as any)?.selftest;
  return s && typeof s.apiKey === 'string' && s.apiKey ? s : null;
}

export default function SelfTest() {
  if (!__DEV__ && !selftestConfig()) return <Redirect href="/" />;
  return <SelfTestInner />;
}

export function SelfTestInner({ onDone }: { onDone?: () => void }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const app = useApp();
  const [lines, setLines] = useState<string[]>([]);
  const started = useRef(false);
  const [kick, setKick] = useState(0);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    if (started.current || !app.ready) return;
    const pre = selftestConfig() ?? app.devPrefill;
    if (!app.hasKey || !app.models.length) {
      if (pre?.apiKey && !started.current) {
        started.current = true;
        app.saveProvider(pre.baseUrl ?? app.settings.baseUrl, pre.apiKey)
          .then(() => (pre.tavilyKey ? app.saveTavilyKey(pre.tavilyKey) : undefined))
          .catch((e) => console.log(`[selftest] connect failed ${e?.message}`))
          .finally(() => {
            started.current = false;
            setTimeout(() => setKick((k) => k + 1), 300);
          });
      }
      return;
    }
    started.current = true;
    const log = (s: string) => {
      console.log(`[selftest] ${s}`);
      setLines((l) => [...l, s]);
    };
    const t0 = Date.now();
    const step = async (name: string, fn: () => Promise<string>) => {
      const t = Date.now();
      try {
        log(`✓ ${name}: ${await fn()} (${Date.now() - t} ms)`);
      } catch (e: any) {
        log(`✗ ${name}: ${e?.message ?? e}`);
      }
    };
    (async () => {
      const conn = { baseUrl: app.settings.baseUrl, apiKey: app.apiKey };
      const chat = await createChat('selftest', 'openai/gpt-oss-120b');
      const files: FileAttachment[] = [];
      const ctx = {
        chatId: chat.id, conn, tavilyKey: app.tavilyKey || pre?.tavilyKey || '', jinaFallback: false, files, retrievalDocs: [] as any[],
        onProgress: (t: string) => console.log(`[selftest] progress ${t}`),
      };
      await step('engine ping', async () => engine.call('ping'));
      let pdf: FileAttachment | null = null;
      await step('download + parse PDF', async () => {
        const res = await fetch('https://arxiv.org/pdf/1706.03762');
        const f = new File(Paths.cache, 'attention.pdf');
        if (f.exists) f.delete();
        f.create();
        f.writeSync(new Uint8Array(await res.arrayBuffer()));
        pdf = await importFile(f.uri, 'attention.pdf', null);
        files.push(pdf);
        return `${pdf.units} pages, ${pdf.chars} chars, ${pdf.imagePages} scanned`;
      });
      await step('PDF page image', async () => {
        const url = await pageImageDataUrl(pdf!, 3);
        return `${Math.round(url.length / 1024)} KB data URL`;
      });
      await step('CSV import', async () => {
        const f = new File(Paths.cache, 'sales.csv');
        if (f.exists) f.delete();
        f.create();
        f.writeSync('month,revenue,cost\nJan,120,80\nFeb,150,90\nMar,170,95\nApr,160,100\n');
        const a = await importFile(f.uri, 'sales.csv', null);
        files.push(a);
        return `${a.chars} chars`;
      });
      await step('XLSX make + import', async () => {
        const b64 = await engine.call<string>('makeXlsx', { sheets: [{ name: 'Q1', csv: 'a,b\n1,2\n3,4' }, { name: 'Q2', csv: 'x\n9' }] });
        const f = new File(Paths.cache, 'book.xlsx');
        if (f.exists) f.delete();
        f.create();
        f.writeSync(b64, { encoding: 'base64' });
        const a = await importFile(f.uri, 'book.xlsx', null);
        files.push(a);
        return `${a.units} sheets`;
      });
      await claimDocs(files.map((f) => f.docId), chat.id);
      const userMsg = (content: string, atts: FileAttachment[]): Message => ({
        id: `m${Math.random()}`, chat_id: chat.id, role: 'user', content, reasoning: null, model: null, created_at: Date.now(),
        prompt_tokens: null, completion_tokens: null, cost: null, error: null, attachments: JSON.stringify(atts), tools: null,
      });
      await step('context: inline (128K model)', async () => {
        const model = app.modelById('openai/gpt-oss-120b');
        const r = await buildMessages({ history: [userMsg('Summarise', files)], model, conn, models: app.models, system: null, onStatus: () => {} });
        const m = r.messages[0];
        const len = typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length;
        return `${r.messages.length} msg, ${Math.round(len / 1000)}K chars, retrieval=${!!r.retrieval}`;
      });
      await step('scanned PDF → transcribe → retrieve', async () => {
        const res = await fetch('http://localhost:8765/scanned.pdf');
        const f = new File(Paths.cache, `scanned-${Date.now()}.pdf`);
        f.create();
        f.writeSync(new Uint8Array(await res.arrayBuffer()));
        const a = await importFile(f.uri, 'scanned.pdf', null);
        await claimDocs([a.docId], chat.id);
        const base = app.modelById('google/gemma-3-12b-it');
        const model = { ...(base as ModelInfo), contextLength: 2_000, vision: true };
        const r = await buildMessages({
          history: [userMsg('What route does Open LLM take?', [a])], model, conn, models: app.models, system: null,
          onStatus: (s) => console.log(`[selftest] ${s}`),
        });
        const text = JSON.stringify(r.messages[0].content);
        return `${a.imagePages} scanned page | ${r.retrieval?.summary} | found text: ${text.includes('different route')} | cost $${r.extraCost.toFixed(6)}`;
      });
      await step('context: retrieval (16K vision model)', async () => {
        const base = app.modelById('google/gemma-3-12b-it');
        const model = { ...(base as ModelInfo), contextLength: 16_384, vision: true };
        const r = await buildMessages({
          history: [userMsg('How many attention heads does the base Transformer use, and what is d_model?', [pdf!])],
          model, conn, models: app.models, system: null, onStatus: (s) => console.log(`[selftest] ${s}`),
        });
        const parts = r.messages[0].content as any[];
        const imgs = Array.isArray(parts) ? parts.filter((p) => p.type === 'image_url').length : 0;
        const ex = Array.isArray(parts) ? parts.find((p) => p.type === 'text' && p.text.startsWith('<excerpts'))?.text ?? '' : '';
        return `${r.retrieval?.summary} | ${imgs} images | heads mentioned: ${/h\s*=\s*8|8 heads|eight/i.test(ex)} | cost $${r.extraCost.toFixed(6)}`;
      });
      await step('run_python', async () => {
        const r = await runTool('run_python', JSON.stringify({ code: "import pandas as pd\nimport matplotlib.pyplot as plt\ndf = pd.read_csv('/data/sales.csv')\nprint(df['revenue'].sum())\ndf.plot(x='month', y='revenue')\ndf.to_csv('/output/copy.csv')" }), ctx);
        return `${r.summary} | ${r.result.split('\n').slice(0, 3).join(' / ')} | outputs ${r.outputs?.map((o) => o.type).join(',')}`;
      });
      await step('run_python excel', async () => {
        const r = await runTool('run_python', JSON.stringify({ code: "import pandas as pd\nprint(pd.read_excel('/data/book.xlsx', sheet_name=None).keys())" }), ctx);
        return `${r.summary} | ${r.result.slice(0, 160).replace(/\n/g, ' / ')}`;
      });
      await step('web_fetch', async () => {
        const r = await runTool('web_fetch', JSON.stringify({ url: 'https://en.wikipedia.org/wiki/Transformer_(deep_learning_architecture)' }), ctx);
        return `${r.summary} | ${r.result.slice(0, 120).replace(/\n/g, ' ')}`;
      });
      await step('web_search', async () => {
        const r = await runTool('web_search', JSON.stringify({ query: 'Expo SDK 58 release notes' }), ctx);
        return `${r.summary}`;
      });
      await step('create_file pdf', async () => {
        const r = await runTool('create_file', JSON.stringify({ filename: 'report.pdf', format: 'pdf', content: '# Report\n\n| a | b |\n|---|---|\n| 1 | 2 |' }), ctx);
        return `${r.summary} ${r.outputs?.[0]?.type === 'file' ? (r.outputs[0] as any).size : ''} bytes`;
      });
      await step('create_file xlsx', async () => {
        const r = await runTool('create_file', JSON.stringify({ filename: 'data.xlsx', format: 'xlsx', content: 'a,b\n1,2' }), ctx);
        return `${r.summary}`;
      });
      await step('create_artifact', async () => {
        const r = await runTool('create_artifact', JSON.stringify({ title: 'Hello', type: 'svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' }), ctx);
        return `${r.summary}`;
      });
      await deleteChat(chat.id);
      log(`done in ${Math.round((Date.now() - t0) / 1000)} s`);
      const onDone = onDoneRef.current;
      if (onDone) {
        // End-to-end through the real chat screen and tool loop.
        const f = new File(Paths.cache, 'sales-q1.csv');
        if (f.exists) f.delete();
        f.create();
        f.writeSync('month,revenue,cost\nJan,120,80\nFeb,150,90\nMar,170,95\nApr,160,100\n');
        const a = await importFile(f.uri, 'sales-q1.csv', null);
        await new Promise((r) => setTimeout(r, 1500));
        onDone();
        app.newChat();
        await app.selectModel('openai/gpt-oss-120b');
        try {
          await app.send('Plot revenue vs cost by month from the attached CSV with Python, then create a small SVG artifact badge that says "Q1 done". Keep the answer to two sentences.', [a]);
          console.log('[selftest] e2e message 1 finished');
          await new Promise((r) => setTimeout(r, 4000));
          const latest = (await listChats())[0];
          const msgs = await listMessages(latest.id);
          const art = msgs.flatMap((m) => parseSteps(m.tools)).flatMap((x) => x.outputs ?? []).find((o) => o.type === 'artifact');
          if (art && art.type === 'artifact') {
            router.push({ pathname: '/artifact', params: { name: art.name, title: art.title, format: art.format } });
            console.log('[selftest] artifact open');
            await new Promise((r) => setTimeout(r, 8000));
            router.back();
          }
          await new Promise((r) => setTimeout(r, 1500));
          await app.send('What is the latest Expo SDK version? Search the web and answer in one sentence with a source link.');
          console.log('[selftest] e2e message 2 finished');
        } catch (e: any) {
          console.log(`[selftest] e2e send failed ${e?.message}`);
        }
      }
    })();
  }, [app, kick]);

  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top + 8 }}>
      <ScrollView contentContainerStyle={{ padding: 14, gap: 8 }}>
        <Text style={{ color: c.text, fontSize: 18, fontWeight: '700' }}>Self-test</Text>
        {lines.map((l, i) => (
          <Text key={i} style={{ color: l.startsWith('✗') ? c.danger : c.text, fontFamily: mono, fontSize: 11.5 }}>{l}</Text>
        ))}
      </ScrollView>
    </View>
  );
}
