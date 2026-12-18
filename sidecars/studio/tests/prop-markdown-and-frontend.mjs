import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInContext, runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';

import { classifyFile } from '../lib/workspace.mjs';
import { Arb, createSuiteRunner } from './pbt-engine.mjs';
import { testTreeCollapse } from './test-tree-collapse.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = resolve(__dirname, '..');
const PUBLIC_DIR = join(STUDIO_DIR, 'public');
const NM_DIR = join(STUDIO_DIR, 'node_modules');

function listJsFiles(dir) {
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...listJsFiles(p));
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function loadDeepLinkParser(classifyClientExt) {
  const appSrc = readFileSync(join(PUBLIC_DIR, 'app.js'), 'utf8');
  const start = appSrc.indexOf('function parseDeepLinkFileParam(rawParam)');
  const end = appSrc.indexOf('async function openDeepLinkFile(rawParam)');
  assert.ok(start !== -1 && end > start, 'parseDeepLinkFileParam must exist in app.js');
  const fnSrc = appSrc.slice(start, end);
  const ctx = {
    state: { activeRoot: 'C:\\workspace\\demo' },
    classifyClientExt,
  };
  runInNewContext(`${fnSrc}\nthis.parseDeepLinkFileParam = parseDeepLinkFileParam;`, ctx);
  return { parseDeepLinkFileParam: ctx.parseDeepLinkFileParam, state: ctx.state };
}

export async function runMarkdownAndFrontendProperties(baseSeed) {
  await testTreeCollapse();
  const suite = createSuiteRunner('markdown-and-frontend', baseSeed);
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://127.0.0.1/',
    runScripts: 'outside-only',
  });
  dom.window.TextDecoder = TextDecoder;

  try {
    const ctx = dom.getInternalVMContext();
    const loadScript = (absPath) =>
      runInContext(readFileSync(absPath, 'utf8'), ctx, { filename: absPath, timeout: 5000 });

    loadScript(join(NM_DIR, 'marked', 'lib', 'marked.umd.js'));
    loadScript(join(NM_DIR, 'dompurify', 'dist', 'purify.min.js'));
    loadScript(join(NM_DIR, 'katex', 'dist', 'katex.min.js'));
    loadScript(join(PUBLIC_DIR, 'shared.js'));
    loadScript(join(PUBLIC_DIR, 'previewers', 'markdown-math.js'));

    const { window } = dom;
    const { document, DOMPurify, WSMarkdownMath: math, WSShared: shared } = window;
    const engine = math.getMarkdownEngine(window.marked);

    // 1. Markdown lexer raw concatenation losslessness
    const segArb = Arb.oneOf(
      Arb.constant('# Heading'),
      Arb.constant('Paragraph with $x^2 + y^2 = z^2$ and \\(a+b\\).'),
      Arb.constant('$$E=mc^2$$'),
      Arb.constant('\\[\ne^{i\\pi}+1=0\n\\]'),
      Arb.constant('Price is $100 and $200, env $HOME, escaped \\$x\\$.'),
      Arb.constant('Inline code `$x$` and ```latex\n$$y$$\n```'),
      Arb.constant('| A | B |\n| --- | --- |\n| $$x$$ | ok |'),
      Arb.safeName(1, 12).map((s) => `Text ${s} end.`)
    );

    suite.forAll(
      'markdown-math lexer preserves exact source bytes (join(token.raw) === src)',
      Arb.array(segArb, { minLen: 1, maxLen: 8 }).map((parts) => parts.join('\n\n')),
      (src) => {
        const lexed = engine.lexer(src);
        assert.equal(lexed.map((t) => t.raw).join(''), src);
      },
      { runs: 300 }
    );

    // 2. Currency, env vars, escaped dollars, code spans never trigger math
    suite.forAll(
      'currency, env vars, escaped dollars, and code spans never produce data-ws-math',
      Arb.oneOf(
        Arb.tuple(Arb.int(1, 9999), Arb.int(1, 9999)).map(([a, b]) => `$${a} and $${b}`),
        Arb.safeName(2, 10).map((s) => `$${s.toUpperCase()} path`),
        Arb.safeName(1, 8).map((s) => `\\$${s}\\$`),
        Arb.safeName(1, 8).map((s) => `\`$${s}$\``),
        Arb.safeName(1, 8).map((s) => `$a \`b$ ${s}\nd\``)
      ),
      (input) => {
        assert.doesNotMatch(engine.parse(input), /data-ws-math/);
      },
      { runs: 300 }
    );
    assert.match(engine.parse('$a `b$ c\nd`'), /<code>b\$ c\s+d<\/code>/);

    // 3. CE7: renderMathInFragment rejects short/empty raw placeholders
    suite.forAll(
      'CE7: renderMathInFragment never slices empty/short delimiter textContent',
      Arb.elements([
        ['$', '$'],
        ['$$', '$$'],
        ['\\(', '\\('],
        ['\\[', '\\['],
      ]),
      ([delim, text]) => {
        const host = document.createElement('div');
        const el = document.createElement('span');
        el.dataset.wsMath = 'inline';
        el.dataset.wsMathDelim = delim;
        el.textContent = text;
        host.appendChild(el);
        math.renderMathInFragment(host, window.katex);
        assert.equal(el.dataset.wsMathRaw, undefined);
      },
      { runs: 40 }
    );

    // 4. DOMPurify + KaTeX XSS safety property
    suite.forAll(
      'DOMPurify + KaTeX output never contains <script>, on* handlers, or javascript: URLs',
      Arb.elements([
        '$\\href{javascript:alert(1)}{x}$',
        '$<img src=x onerror=alert(1)>$',
        '$$\\htmlClass{evil}{y}$$',
        '<script>alert(1)</script>',
        '<img src="x" onerror="alert(1)"> <a href="javascript:alert(1)">x</a>',
      ]),
      (payload) => {
        const host = document.createElement('div');
        host.innerHTML = DOMPurify.sanitize(engine.parse(payload));
        math.renderMathInFragment(host, window.katex);
        assert.equal(host.querySelector('script'), null);
        for (const el of host.querySelectorAll('*')) {
          for (const { name, value } of el.attributes) {
            assert.doesNotMatch(name, /^on/i);
            if (['href', 'src', 'xlink:href'].includes(name)) {
              assert.doesNotMatch(value, /^\s*javascript:/i);
            }
          }
        }
      },
      { runs: 100 }
    );

    // 5. parseDeepLinkFileParam (from app.js) invariants
    const { parseDeepLinkFileParam } = loadDeepLinkParser(shared.classifyClientExt);
    suite.forAll(
      'parseDeepLinkFileParam preserves literal %20/# in plain paths and strips #L line anchors',
      Arb.tuple(Arb.safeName(1, 8), Arb.int(1, 200)),
      ([name, line]) => {
        const plainWithPct = `C:\\docs\\100%20done#v1\\${name}.md#L${line}-L${line + 5}`;
        const parsed = parseDeepLinkFileParam(plainWithPct);
        assert.ok(parsed);
        assert.equal(parsed.path, `C:\\docs\\100%20done#v1\\${name}.md`);

        const uri = `file:///C:/docs/hello%20world/${name}.pdf#page=2`;
        const parsedUri = parseDeepLinkFileParam(uri);
        assert.equal(parsedUri.path, `C:/docs/hello world/${name}.pdf`);
      },
      { runs: 200 }
    );

    // 6. compact-chrome.css stacking-context invariant (v1.5.8)
    const compactCss = readFileSync(join(PUBLIC_DIR, 'compact-chrome.css'), 'utf8');
    const expandedRule = /#ws-app\s+:is\(\.ws-topbar,\s*\.ws-produced-strip,\s*#previewHeader\)\s*\{([^}]*)\}/.exec(compactCss);
    assert.ok(expandedRule, 'compact-chrome.css expanded chrome rule must exist');
    assert.match(expandedRule[1], /transform:\s*none\s*;/);
    assert.doesNotMatch(expandedRule[1], /will-change\s*:/);

    // 7. i18n exact key bijection, placeholder parity, and resolveLocale totality
    const dicts = { 'zh-CN': {}, en: {} };
    for (const f of ['zh-CN.js', 'zh-CN-previewers.js', 'en.js', 'en-previewers.js']) {
      runInNewContext(readFileSync(join(PUBLIC_DIR, 'i18n', f), 'utf8'), {
        window: { WSI18n: { register: (loc, d) => Object.assign(dicts[loc], d) } },
      });
    }
    const zhKeys = Object.keys(dicts['zh-CN']);
    const enKeys = Object.keys(dicts.en);
    assert.equal(zhKeys.length, enKeys.length);
    for (const k of zhKeys) {
      assert.ok(Object.hasOwn(dicts.en, k), `Missing en key: ${k}`);
      const pZh = [...dicts['zh-CN'][k].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
      const pEn = [...dicts.en[k].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
      assert.equal(pZh, pEn, `Placeholder mismatch for i18n key: ${k}`);
    }

    const i18nWin = {
      localStorage: { getItem: () => null, setItem: () => {} },
      navigator: { language: 'en-US' },
    };
    i18nWin.window = i18nWin;
    runInNewContext(readFileSync(join(PUBLIC_DIR, 'i18n.js'), 'utf8'), { window: i18nWin });
    suite.forAll(
      'WSI18n.resolveLocale is total and deterministic over arbitrary navigator.language strings',
      Arb.elements(['zh', 'zh-CN', 'zh-TW', 'en', 'en-US', 'ja-JP', '', 'fr']),
      (lang) => {
        i18nWin.navigator.language = lang;
        const loc = i18nWin.WSI18n.resolveLocale('auto');
        assert.ok(loc === 'zh-CN' || loc === 'en');
        assert.equal(loc, lang.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en');
      },
      { runs: 80 }
    );

    // 8. WSShared.escapeHtml & classifyClientExt parity with workspace.mjs
    suite.forAll(
      'WSShared.escapeHtml neutralizes HTML metacharacters and classifyClientExt agrees with backend',
      Arb.tuple(
        Arb.unicodeString(0, 20),
        Arb.elements(['.docx', '.xlsx', '.xls', '.csv', '.pptx', '.pdf', '.mp4', '.md', '.png', '.webp'])
      ),
      ([str, ext]) => {
        const escaped = shared.escapeHtml(`<script>"${str}"'&`);
        assert.doesNotMatch(escaped, /[<>"']/);
        assert.equal(shared.classifyClientExt(ext), classifyFile(`file${ext}`));
      },
      { runs: 250 }
    );

    // 9. WSPrismMotion overlay state machine safety
    class FakeNode extends EventTarget {
      constructor() {
        super();
        const set = new Set();
        this.classList = {
          add: (c) => set.add(c),
          remove: (c) => set.delete(c),
          contains: (c) => set.has(c),
        };
        this.dataset = {};
        this.style = {};
      }
      setAttribute() {}
      removeAttribute() {}
    }
    let nextTimerId = 1;
    const timers = new Map();
    const docEl = new FakeNode();
    docEl.dataset = { skin: 'prism', motion: 'full' };
    const prismWin = {
      document: { documentElement: docEl, body: new FakeNode() },
      matchMedia: () => ({ matches: false }),
      setTimeout: (fn) => {
        const id = nextTimerId++;
        timers.set(id, fn);
        return id;
      },
      clearTimeout: (id) => timers.delete(id),
    };
    runInNewContext(readFileSync(join(PUBLIC_DIR, 'prism-motion.js'), 'utf8'), {
      window: prismWin,
      Event: window.Event,
    });
    const prism = prismWin.WSPrismMotion;

    suite.forAll(
      'WSPrismMotion overlay state machine never calls onDone while open or leaks closing class',
      Arb.array(Arb.elements(['open', 'close', 'animend', 'tick']), { minLen: 1, maxLen: 20 }),
      (ops) => {
        timers.clear();
        const overlay = new FakeNode();
        let isOpen = false;
        let doneCount = 0;
        let closedSince = false;
        for (const op of ops) {
          if (op === 'open') {
            isOpen = true;
            closedSince = false;
            prism.openOverlay(overlay);
            assert.equal(overlay.classList.contains('is-prism-closing'), false);
            assert.equal(overlay.classList.contains('is-hidden'), false);
          } else if (op === 'close') {
            isOpen = false;
            if (!closedSince) {
              closedSince = true;
              doneCount = 0;
              prism.closeOverlay(overlay, {
                onDone: () => {
                  assert.equal(isOpen, false, 'onDone fired while overlay is open!');
                  doneCount += 1;
                },
              });
            }
          } else if (op === 'animend') {
            overlay.dispatchEvent(new Event('animationend'));
          } else if (op === 'tick') {
            for (const [id, fn] of Array.from(timers.entries())) {
              timers.delete(id);
              fn();
            }
          }
          assert.ok(doneCount <= 1, `onDone fired ${doneCount} times for one close`);
        }
      },
      { runs: 250 }
    );

    // 10. Sandboxed iframe static invariant: no confirm / alert / prompt in public/**/*.js
    for (const jsFile of listJsFiles(PUBLIC_DIR)) {
      const code = readFileSync(jsFile, 'utf8');
      assert.doesNotMatch(
        code,
        /\b(?:window|globalThis)\.(?:confirm|alert|prompt)\s*\(|(?<![.\w$])(?:confirm|alert|prompt)\s*\(/,
        `Forbidden dialog in ${jsFile} (sandboxed iframe blocks native dialogs; use inline UI confirmation instead)`
      );
    }

    // 11. WSShared text format-preserving round-trip & strict UTF-8 decoder invariants
    suite.forAll(
      'WSShared.applyNormalizedTextEdit preserves BOM, unchanged mixed EOLs, and round-trips appended edits',
      Arb.tuple(
        Arb.elements([false, true]),
        Arb.array(Arb.tuple(Arb.string({ minLen: 0, maxLen: 12 }), Arb.elements(['\r\n', '\n', '\r'])), { minLen: 1, maxLen: 6 }),
        Arb.string({ minLen: 1, maxLen: 5 })
      ),
      ([hasBom, lineSpecs, suffix]) => {
        const body = lineSpecs.map(([txt, eol], idx) => (idx < lineSpecs.length - 1 ? txt + eol : txt)).join('');
        const raw = (hasBom ? '\uFEFF' : '') + body;
        const decoded = shared.decodeTextBytes(Buffer.from(raw, 'utf8'));
        assert.equal(decoded.isValidUtf8, true);
        assert.equal(decoded.hasBom, hasBom);
        assert.equal(decoded.text, raw);

        const fmt = shared.createTextFormatState(raw, { hasBom: decoded.hasBom });
        const taVal = shared.toTextareaValue(raw, fmt);
        assert.equal(taVal.includes('\r'), false);
        assert.equal(taVal.startsWith('\uFEFF'), false);

        const nextRaw = shared.applyNormalizedTextEdit(raw, taVal + suffix, fmt);
        assert.equal(nextRaw, raw + suffix);
        const twiceRaw = shared.applyNormalizedTextEdit(nextRaw, shared.toTextareaValue(nextRaw, fmt) + '!', fmt);
        assert.equal(twiceRaw, raw + suffix + '!');

        // Split between distinct characters, with a non-default break immediately after the line.
        const trailing = fmt.defaultEol === '\n' ? '\r\n' : '\n';
        const before = raw + 'bc' + trailing;
        const split = shared.applyNormalizedTextEdit(before, taVal + 'b\nc\n', fmt);
        assert.equal(split, raw + 'b' + fmt.defaultEol + 'c' + trailing);
        assert.equal(shared.applyNormalizedTextEdit(split, taVal + 'bc\n', fmt), before);
        assert.equal(shared.applyNormalizedTextEdit(before, taVal + 'bc' + suffix + '\n', fmt),
          raw + 'bc' + suffix + trailing);

        // Multi-step explicit-span edits + ordered historyUndo/historyRedo against an independent raw-token model
        const tokenizeRawBody = (text) => {
          const tokens = [];
          for (let i = 0; i < text.length; i++) {
            if (text[i] === '\r' && text[i + 1] === '\n') {
              tokens.push('\r\n');
              i += 1;
            } else {
              tokens.push(text[i]);
            }
          }
          return tokens;
        };
        const modelApply = (rawText, start, end, repNorm) => {
          const bom = fmt.hasBom && rawText.startsWith('\uFEFF') ? '\uFEFF' : '';
          const body = bom ? rawText.slice(1) : rawText;
          const tokens = tokenizeRawBody(body);
          let ins = repNorm.replace(/\n/g, fmt.defaultEol);
          const left = tokens.slice(0, start).join('');
          const right = tokens.slice(end).join('');
          if (ins.length > 0) {
            if (left.endsWith('\r') && ins.startsWith('\n')) ins = '\r' + ins;
            if (ins.endsWith('\r') && right.startsWith('\n')) ins = ins + '\n';
          } else if (left.endsWith('\r') && right.startsWith('\n')) {
            ins = '\r';
          }
          return bom + left + ins + right;
        };

        let curRaw = raw;
        let modelRaw = raw;
        let curTa = taVal;
        const modelHistory = [];
        const modelRedo = [];
        const ops = [
          [0, 0, '\n', 'insertText'],
          [Math.floor(curTa.length / 2), Math.floor(curTa.length / 2), '\n\n' + suffix, 'insertFromPaste'],
          [0, Math.min(2, curTa.length), '', 'deleteContentBackward'],
          [Math.floor(curTa.length / 3), Math.min(curTa.length, Math.floor(curTa.length / 3) + 1), '\n', 'insertText'],
        ];
        for (const [from, to, rep, inputType] of ops) {
          const s = Math.min(from, curTa.length);
          const e = Math.max(s, Math.min(to, curTa.length));
          const nextTa = curTa.slice(0, s) + rep + curTa.slice(e);
          const expectedRaw = nextTa === curTa ? modelRaw : modelApply(modelRaw, s, e, rep);
          if (nextTa !== curTa) {
            modelHistory.push({ raw: modelRaw, ta: curTa });
            modelRedo.length = 0;
          }
          curRaw = shared.applyNormalizedTextEdit(curRaw, nextTa, fmt, {
            beforeStart: s,
            beforeEnd: e,
            afterStart: s + rep.length,
            afterEnd: s + rep.length,
            inputType,
          });
          modelRaw = expectedRaw;
          assert.equal(curRaw, modelRaw);
          assert.equal(shared.toTextareaValue(curRaw, fmt), nextTa);
          curTa = nextTa;
        }
        while (modelHistory.length > 0) {
          const prevSnap = modelHistory.pop();
          modelRedo.push({ raw: modelRaw, ta: curTa });
          curRaw = shared.applyNormalizedTextEdit(curRaw, prevSnap.ta, fmt, { inputType: 'historyUndo' });
          modelRaw = prevSnap.raw;
          curTa = prevSnap.ta;
          assert.equal(curRaw, modelRaw);
        }
        while (modelRedo.length > 0) {
          const nextSnap = modelRedo.pop();
          curRaw = shared.applyNormalizedTextEdit(curRaw, nextSnap.ta, fmt, { inputType: 'historyRedo' });
          modelRaw = nextSnap.raw;
          curTa = nextSnap.ta;
          assert.equal(curRaw, modelRaw);
        }
      },
      { runs: 250 }
    );
  } finally {
    dom.window.close();
  }

  return suite.summary();
}
