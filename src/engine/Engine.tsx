import { File } from 'expo-file-system';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { ENGINE_HTML } from './engineHtml';

type Pending = {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  onProgress?: (text: string) => void;
  timer: ReturnType<typeof setTimeout>;
};

const CHUNK = 512 * 1024; // base64 characters per bridge message

/**
 * Client for the hidden engine WebView. Calls queue until the page reports ready.
 * If a call hangs past its timeout (e.g. an infinite loop in Python) the page is reloaded.
 */
class EngineClient {
  private web: { injectJavaScript: (js: string) => void } | null = null;
  private ready = false;
  private waiters: (() => void)[] = [];
  private pending = new Map<number, Pending>();
  private seq = 0;
  private loaded = new Set<string>(); // file keys currently held by the page
  reload: (() => void) | null = null;

  attach(web: { injectJavaScript: (js: string) => void } | null) {
    this.web = web;
  }

  onMessage(raw: string) {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.ready) {
      this.ready = true;
      this.loaded.clear();
      const w = this.waiters;
      this.waiters = [];
      w.forEach((f) => f());
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    if (msg.progress) {
      p.onProgress?.(msg.progress);
      return;
    }
    clearTimeout(p.timer);
    this.pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error));
  }

  /** The page went away (reload or crash): fail everything in flight. */
  reset(reason: string) {
    this.ready = false;
    this.loaded.clear();
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
  }

  private whenReady() {
    if (this.ready && this.web) return Promise.resolve();
    return new Promise<void>((res) => this.waiters.push(res));
  }

  private inject(js: string) {
    this.web?.injectJavaScript(`${js};true;`);
  }

  /** Hand a file's bytes to the page under `key` (skipped if it already has them). */
  async putFile(key: string, uri: string) {
    await this.whenReady();
    if (this.loaded.has(key)) return;
    const b64 = await new File(uri).base64();
    await this.putBase64(key, b64);
  }

  async putBase64(key: string, b64: string) {
    await this.whenReady();
    for (let i = 0; i < b64.length || i === 0; i += CHUNK) {
      this.inject(`window.__engine.put(${JSON.stringify(key)}, ${JSON.stringify(b64.slice(i, i + CHUNK))}, ${i === 0})`);
    }
    this.loaded.add(key);
  }

  async call<T = any>(method: string, args: Record<string, unknown> = {}, opts: { timeoutMs?: number; onProgress?: (t: string) => void } = {}): Promise<T> {
    await this.whenReady();
    const id = ++this.seq;
    const timeoutMs = opts.timeoutMs ?? 60_000;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s`));
        // A stuck call (e.g. `while True`) blocks the page; start a fresh one.
        this.reset('Engine restarted');
        this.reload?.();
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, onProgress: opts.onProgress, timer });
      this.inject(`window.__engine.call(${id}, ${JSON.stringify(method)}, ${JSON.stringify(args)})`);
    });
  }

  /** Let the page drop a file's bytes (and remember that it no longer has them). */
  forget(key: string) {
    this.loaded.delete(key);
    if (this.ready) this.call('forget', { key }).catch(() => {});
  }

  /** Call that needs a file: uploads it first, and retries once if the page lost it. */
  async callWithFile<T = any>(key: string, uri: string, method: string, args: Record<string, unknown>, opts?: { timeoutMs?: number; onProgress?: (t: string) => void }): Promise<T> {
    await this.putFile(key, uri);
    try {
      return await this.call<T>(method, { key, ...args }, opts);
    } catch (e: any) {
      if (!String(e?.message).includes('MISSING_FILE')) throw e;
      this.loaded.delete(key);
      await this.putFile(key, uri);
      return this.call<T>(method, { key, ...args }, opts);
    }
  }
}

export const engine = new EngineClient();

/** Mount once near the app root. Invisible; keeps the engine page alive. */
export function EngineHost() {
  const [gen, setGen] = useState(0);

  useEffect(() => {
    engine.reload = () => setGen((g) => g + 1);
    return () => {
      engine.reload = null;
    };
  }, []);

  return (
    <View pointerEvents="none" style={styles.host}>
      <WebView
        key={gen}
        ref={(w) => engine.attach(w)}
        source={{ html: ENGINE_HTML, baseUrl: 'https://engine.openllm.local/' }}
        originWhitelist={['*']}
        javaScriptEnabled
        onMessage={(e: WebViewMessageEvent) => engine.onMessage(e.nativeEvent.data)}
        onContentProcessDidTerminate={() => {
          engine.reset('Engine stopped (out of memory?)');
          setGen((g) => g + 1);
        }}
        onRenderProcessGone={() => {
          engine.reset('Engine stopped (out of memory?)');
          setGen((g) => g + 1);
        }}
        cacheEnabled
        incognito={false}
        style={styles.web}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', width: 2, height: 2, left: -10, top: -10, opacity: 0, overflow: 'hidden' },
  web: { width: 2, height: 2, backgroundColor: 'transparent' },
});
