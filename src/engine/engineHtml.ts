/**
 * The on-device "engine": a hidden WebView page that runs browser libraries for us.
 * Libraries load lazily from a public CDN on first use and are then cached by the WebView.
 * Your files never leave the device: they are handed to this page over the RN bridge.
 *
 *   pdf.js   – PDF text + page images
 *   SheetJS  – Excel → CSV, CSV → Excel
 *   mammoth  – Word (.docx) → text
 *   Pyodide  – Python (numpy, pandas, matplotlib, …)
 */
export const CDN = {
  pdfjs: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/',
  sheetjs: 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
  mammoth: 'https://cdn.jsdelivr.net/npm/mammoth@1.13.1/mammoth.browser.min.js',
  pyodide: 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/',
  mermaid: 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js',
};

export const ENGINE_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body>
<script>
(function () {
  var CDN = ${JSON.stringify(CDN)};
  var blobs = {};      // key -> array of base64 chunks (while uploading)
  var bytes = {};      // key -> Uint8Array
  var pdfs = {};       // key -> PDFDocumentProxy
  var scripts = {};

  function post(msg) { window.ReactNativeWebView.postMessage(JSON.stringify(msg)); }
  function loadScript(src) {
    if (!scripts[src]) scripts[src] = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = src; s.onload = res;
      s.onerror = function () { delete scripts[src]; rej(new Error('Could not load ' + src.split('/').slice(2, 3)[0] + ' (are you offline?)')); };
      document.head.appendChild(s);
    });
    return scripts[src];
  }
  function b64ToBytes(b64) {
    var bin = atob(b64), n = bin.length, out = new Uint8Array(n);
    for (var i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(u8) {
    var s = '', CH = 0x8000;
    for (var i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  }
  function getBytes(key) {
    if (bytes[key]) return bytes[key];
    if (blobs[key]) { bytes[key] = b64ToBytes(blobs[key].join('')); delete blobs[key]; return bytes[key]; }
    throw new Error('MISSING_FILE');
  }

  // ---------- PDF ----------
  var pdfjsP = null;
  function pdfjs() {
    if (!pdfjsP) pdfjsP = (async function () {
      // Run pdf.js on this thread ("fake worker"): avoids cross-origin worker restrictions.
      var worker = await import(CDN.pdfjs + 'pdf.worker.min.mjs');
      globalThis.pdfjsWorker = worker;
      var lib = await import(CDN.pdfjs + 'pdf.min.mjs');
      lib.GlobalWorkerOptions.workerSrc = CDN.pdfjs + 'pdf.worker.min.mjs';
      return lib;
    })().catch(function (e) { pdfjsP = null; throw e; });
    return pdfjsP;
  }
  async function openPdf(key) {
    if (pdfs[key]) return pdfs[key];
    var lib = await pdfjs();
    var data = getBytes(key).slice();
    var doc = await lib.getDocument({ data: data, isEvalSupported: false, useSystemFonts: true }).promise;
    var keys = Object.keys(pdfs);
    if (keys.length >= 2) { try { pdfs[keys[0]].destroy(); } catch (e) {} delete pdfs[keys[0]]; }
    pdfs[key] = doc;
    return doc;
  }
  async function pageText(page) {
    var tc = await page.getTextContent();
    var out = '', lastY = null;
    for (var i = 0; i < tc.items.length; i++) {
      var it = tc.items[i];
      if (!('str' in it)) continue;
      var y = it.transform ? it.transform[5] : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) out += '\\n';
      else if (out && !/\\s$/.test(out) && it.str && !/^\\s/.test(it.str)) out += ' ';
      out += it.str;
      if (it.hasEOL) out += '\\n';
      lastY = y;
    }
    return out.replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  }
  async function parsePdf(a) {
    var doc = await openPdf(a.key);
    var pages = [];
    for (var i = 1; i <= doc.numPages; i++) {
      var p = await doc.getPage(i);
      pages.push(await pageText(p));
      p.cleanup();
    }
    var meta = null;
    try { meta = (await doc.getMetadata()).info; } catch (e) {}
    return { pages: pages, title: meta && meta.Title ? String(meta.Title) : null };
  }
  async function renderPdfPages(a) {
    var doc = await openPdf(a.key);
    var out = [];
    for (var j = 0; j < a.pages.length; j++) {
      var n = a.pages[j];
      if (n < 1 || n > doc.numPages) continue;
      var page = await doc.getPage(n);
      var vp1 = page.getViewport({ scale: 1 });
      var scale = (a.maxSide || 1240) / Math.max(vp1.width, vp1.height);
      var vp = page.getViewport({ scale: scale });
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, canvas: canvas, viewport: vp }).promise;
      var url = canvas.toDataURL('image/jpeg', a.quality || 0.72);
      out.push({ page: n, b64: url.slice(url.indexOf(',') + 1), width: canvas.width, height: canvas.height });
      canvas.width = canvas.height = 0;
      page.cleanup();
    }
    return out;
  }

  // ---------- Office ----------
  async function parseXlsx(a) {
    await loadScript(CDN.sheetjs);
    var wb = XLSX.read(getBytes(a.key), { type: 'array', cellDates: true });
    return wb.SheetNames.map(function (name) {
      return { name: name, csv: XLSX.utils.sheet_to_csv(wb.Sheets[name], { blankrows: false }) };
    });
  }
  async function parseDocx(a) {
    await loadScript(CDN.mammoth);
    var r = await mammoth.extractRawText({ arrayBuffer: getBytes(a.key).buffer });
    return r.value.replace(/\\n{3,}/g, '\\n\\n').trim();
  }
  async function makeXlsx(a) {
    await loadScript(CDN.sheetjs);
    var wb = XLSX.utils.book_new();
    a.sheets.forEach(function (s, i) {
      var ws = XLSX.read(s.csv, { type: 'string', raw: false }).Sheets.Sheet1;
      XLSX.utils.book_append_sheet(wb, ws, (s.name || 'Sheet' + (i + 1)).slice(0, 31));
    });
    return XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
  }

  // ---------- Web page → readable text ----------
  function extractHtml(a) {
    var doc = new DOMParser().parseFromString(a.html, 'text/html');
    var base = a.url;
    var title = (doc.querySelector('meta[property="og:title"]') || {}).content || (doc.title || '').trim();
    var desc = (doc.querySelector('meta[name="description"]') || doc.querySelector('meta[property="og:description"]') || {}).content || '';
    doc.querySelectorAll('script,style,noscript,svg,iframe,canvas,template,form,button,select,input,nav,footer,aside,[aria-hidden="true"],[hidden],.cookie,.ads,.advert,#cookie-banner').forEach(function (n) { n.remove(); });
    var root = doc.querySelector('article') || doc.querySelector('main') || doc.querySelector('[role="main"]') || doc.body;
    if (!root) return { title: title, text: '' };
    var out = [];
    var BLOCK = /^(P|DIV|SECTION|ARTICLE|HEADER|UL|OL|TABLE|TR|BLOCKQUOTE|PRE|FIGURE|FIGCAPTION|DL|DT|DD|BR|HR)$/;
    function walk(n) {
      if (n.nodeType === 3) { out.push(n.nodeValue.replace(/\\s+/g, ' ')); return; }
      if (n.nodeType !== 1) return;
      var tag = n.tagName;
      var h = /^H([1-6])$/.exec(tag);
      if (h) { out.push('\\n\\n' + '#'.repeat(+h[1]) + ' ' + n.textContent.replace(/\\s+/g, ' ').trim() + '\\n'); return; }
      if (tag === 'PRE') { out.push('\\n\`\`\`\\n' + n.textContent + '\\n\`\`\`\\n'); return; }
      if (tag === 'LI') out.push('\\n- ');
      else if (tag === 'TD' || tag === 'TH') out.push(' | ');
      else if (BLOCK.test(tag)) out.push('\\n');
      if (tag === 'A') {
        var t = n.textContent.replace(/\\s+/g, ' ').trim();
        var href = n.getAttribute('href') || '';
        try { href = new URL(href, base).href; } catch (e) { href = ''; }
        if (t && /^https?:/.test(href) && t.length < 120) out.push('[' + t + '](' + href + ')'); else out.push(t);
        return;
      }
      if (tag === 'IMG') { var alt = n.getAttribute('alt'); if (alt) out.push('[image: ' + alt + ']'); return; }
      for (var c = n.firstChild; c; c = c.nextSibling) walk(c);
      if (BLOCK.test(tag)) out.push('\\n');
    }
    walk(root);
    var text = out.join('').replace(/[ \\t]+/g, ' ').replace(/ *\\n */g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
    if (desc && text.indexOf(desc.slice(0, 40)) < 0) text = desc + '\\n\\n' + text;
    return { title: title, text: text };
  }

  // ---------- Python ----------
  var pyP = null, pyNs = {}, pyFiles = {};
  function python(onProgress) {
    if (!pyP) pyP = (async function () {
      onProgress('Downloading Python runtime (first time only)…');
      await loadScript(CDN.pyodide + 'pyodide.js');
      var py = await loadPyodide({ indexURL: CDN.pyodide });
      py.runPython("import os; os.environ['MPLBACKEND']='Agg'; os.makedirs('/data', exist_ok=True); os.makedirs('/output', exist_ok=True)");
      return py;
    })().catch(function (e) { pyP = null; throw e; });
    return pyP;
  }
  var COLLECT = [
    'def __collect():',
    '    import sys, io, base64, os',
    '    figs = []',
    '    if "matplotlib.pyplot" in sys.modules:',
    '        import matplotlib.pyplot as plt',
    '        for n in plt.get_fignums():',
    '            b = io.BytesIO(); plt.figure(n).savefig(b, format="png", dpi=144, bbox_inches="tight")',
    '            figs.append(base64.b64encode(b.getvalue()).decode())',
    '        plt.close("all")',
    '    files = []',
    '    for name in sorted(os.listdir("/output")):',
    '        p = os.path.join("/output", name)',
    '        if os.path.isfile(p):',
    '            with open(p, "rb") as f: files.append([name, base64.b64encode(f.read()).decode()])',
    '            os.remove(p)',
    '    return [figs, files]',
  ].join('\\n');
  async function runPython(a, progress) {
    var py = await python(progress);
    (a.files || []).forEach(function (f) {
      if (pyFiles[f.path] === f.key) return;
      py.FS.writeFile(f.path, getBytes(f.key));
      pyFiles[f.path] = f.key;
    });
    var quiet = { messageCallback: function () {}, errorCallback: function () {} };
    progress('Loading packages…');
    await py.loadPackagesFromImports(a.code, quiet);
    var needs = [];
    if (/read_excel|to_excel|ExcelWriter|openpyxl/.test(a.code) && !pyFiles.__openpyxl) needs.push('openpyxl');
    if (/\\.xls['"]/.test(a.code) && !pyFiles.__xlrd) needs.push('xlrd');
    if (needs.length) {
      progress('Installing ' + needs.join(', ') + '…');
      await py.loadPackage('micropip', quiet);
      await py.pyimport('micropip').install(needs);
      needs.forEach(function (n) { pyFiles['__' + n] = true; });
    }
    if (/matplotlib|pyplot|pandas.*plot|\\.plot\\(/.test(a.code)) {
      try {
        await py.loadPackage('matplotlib', quiet);
        py.runPython('import warnings, matplotlib; warnings.filterwarnings("ignore", category=DeprecationWarning); matplotlib.use("Agg"); import matplotlib.pyplot as _p; _p.show = lambda *a, **k: None');
      } catch (e) {}
    }
    var out = [], err = [];
    py.setStdout({ batched: function (s) { out.push(s); } });
    py.setStderr({ batched: function (s) { err.push(s); } });
    var ns = pyNs[a.session] || (pyNs[a.session] = py.toPy({}));
    progress('Running…');
    var result = null, error = null;
    try {
      var r = await py.runPythonAsync(a.code, { globals: ns });
      if (r !== undefined && r !== null) {
        result = (r && r.toString) ? String(r.toString()) : String(r);
        if (r && r.destroy) r.destroy();
      }
    } catch (e) {
      error = String(e && e.message || e);
      var i = error.indexOf('File "<exec>"');
      if (i > 0) error = 'Traceback (most recent call last):\\n  ' + error.slice(i);
    }
    py.runPython(COLLECT);
    var col = py.globals.get('__collect')().toJs();
    return { stdout: out.join('\\n'), stderr: err.join('\\n'), result: result, error: error, images: col[0], files: col[1].map(function (f) { return { name: f[0], b64: f[1] }; }) };
  }

  var methods = {
    ping: function () { return 'pong'; },
    parsePdf: parsePdf, renderPdfPages: renderPdfPages, parseXlsx: parseXlsx, parseDocx: parseDocx,
    makeXlsx: makeXlsx, extractHtml: extractHtml, runPython: runPython,
    forget: function (a) { delete bytes[a.key]; delete blobs[a.key]; if (pdfs[a.key]) { try { pdfs[a.key].destroy(); } catch (e) {} delete pdfs[a.key]; } return true; },
    has: function (a) { return !!(bytes[a.key] || blobs[a.key]); },
  };

  window.__engine = {
    put: function (key, chunk, first) {
      if (first) { blobs[key] = []; delete bytes[key]; if (pdfs[key]) { try { pdfs[key].destroy(); } catch (e) {} delete pdfs[key]; } }
      blobs[key].push(chunk);
    },
    call: function (id, method, args) {
      var progress = function (text) { post({ id: id, progress: text }); };
      Promise.resolve().then(function () {
        if (!methods[method]) throw new Error('Unknown method ' + method);
        return methods[method](args || {}, progress);
      }).then(function (result) { post({ id: id, ok: true, result: result }); },
              function (e) { post({ id: id, ok: false, error: String(e && e.message || e) }); });
    },
  };
  post({ ready: true });
})();
</script>
</body></html>`;
