import { test, expect } from 'bun:test';
import { readFileSync } from 'fs';
import vm from 'vm';
import '../src/color.js';
import '../src/classifier.js';
import '../src/estimator.js';
import '../src/sheets.js';
import '../src/background.js';

const BG = globalThis.ADMBackground;
const E = globalThis.ADMEstimator;
const S = globalThis.ADMSheets;
const X = globalThis.ADMColor;

// ---- sheets.js: which part of a declaration is a color, and what it becomes ----

test('literal colors are computed, deferred ones are handed to Blink, keywords stay', () => {
  expect(S.convert('b', '#fff')).toBe('rgb(30.6 30.6 30.6)');
  expect(S.convert('b', 'rgb(var(--raw) / .5)')).toBe(X.roleCss('b', 'rgb(var(--raw) / .5)'));
  expect(S.convert('t', 'var(--x, #eee)')).toBe(`var(--adm-t-x, ${X.roleCss('t', 'var(--x, #eee)')})`);
  // Tailwind: channels and alpha apart
  expect(S.convert('b', 'rgb(255 255 255 / var(--tw-bg-opacity, 1))')).toBe('rgb(30.6 30.6 30.6 / var(--tw-bg-opacity, 1))');
  S.varValues.set('--channels', '255 255 255');
  expect(S.convert('b', 'rgb(var(--channels) / 50%)')).toBe('rgb(var(--adm-b-channels) / 50%)');
  expect(S.convert('b', 'hsl(var(--channels))')).toBe(X.roleCss('b', 'hsl(var(--channels))'));
  expect(S.convert('t', 'color-mix(in srgb, currentcolor 50%, red)')).toBe(X.roleCss('t', 'color-mix(in srgb, currentcolor 50%, red)'));
  for (const keep of ['inherit', 'currentcolor', 'transparent', 'CanvasText', X.roleCss('t', '#000')]) expect(S.convert('t', keep)).toBe(keep);
  for (const role of 'btlf') expect(X.authoredCss(X.roleCss(role, 'rgb(var(--raw) / .5)'))).toBe('rgb(var(--raw) / .5)');
  expect(X.authoredCss('red')).toBeNull();
});

// Just enough of CSSStyleDeclaration for declarations().
const block = (css) => {
  const map = new Map(css.split(';').filter(Boolean).map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]));
  return Object.assign([...map.keys()], { getPropertyValue: (p) => map.get(p) || '', getPropertyPriority: () => '' });
};

test('opaque text and background pairs stay readable in either declaration order', () => {
  for (const [color, bg] of [['#00f', '#ff0'], ['#555', '#ffd814'], ['#00f', '#0f0'], ['#00f', '#f8f8f8']]) {
    for (const input of [`color:${color};background-color:${bg}`, `background-color:${bg};color:${color}`]) {
      const css = block(S.declarations(block(input)));
      const lum = prop => X.relativeLuminance(X.parseColor(css.getPropertyValue(prop)).map(v => Math.round(v * 255) / 255));
      expect((lum('color') + 0.05) / (lum('background-color') + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  }
  expect(S.declarations(block('color:#555;background-color:#ff04'))).not.toContain('color:white;');
});

test('failed sheets wait before retrying, empty successful sheets stay cached', async () => {
  const original = Date.now, sheet = globalThis.CSSStyleSheet;
  let now = 0, attempts = 0;
  Date.now = () => now;
  globalThis.CSSStyleSheet = class { replaceSync(text) { this.text = text; } };
  try {
    const sheets = S.create({ fetchCss: async () => ++attempts === 1 ? null : '' });
    for (now of [0, 29999, 30000, 60001]) {
      sheets.prefetch('https://cdn.test/colors.css');
      sheets.prefetch('https://cdn.test/colors.css');
      await Bun.sleep(1);
      expect(attempts).toBe(now < 30000 ? 1 : 2);
    }
    expect(sheets.prefetch('https://cdn.test/colors.css').text).toBe('');
  } finally {
    Date.now = original;
    if (sheet) globalThis.CSSStyleSheet = sheet; else delete globalThis.CSSStyleSheet;
  }
});

test('only pending inline images retain listeners, even in a long feed', () => {
  const doc = globalThis.document;
  globalThis.document = { baseURI: 'https://site.test/' };
  try {
    let calls = 0;
    const sheets = S.create({ onCandidate() {}, restyle() { calls++; } });
    const el = { isConnected: true };
    for (let i = 0; i < 3000; i++) sheets.inlineBuild(el).url(`url(/${i}.png)`);
    expect(sheets.candidates.size).toBe(100);
    const answer = (i, copy) => sheets.learn('bright', `style https://site.test/${i}.png`, copy);
    answer(99, 'copy');
    expect(calls).toBe(1);
    answer(99, 'new');
    answer(100, 'copy');
    answer(2999, 'copy');
    answer(98, null);
    answer(98, 'copy');
    expect(calls).toBe(1);
  } finally {
    if (doc) globalThis.document = doc; else delete globalThis.document;
  }
});

test('a light button of a dark section keeps its colors, one on a light page does not', () => {
  const button = '--button-background:#fafafa;--button-background-hover:#eee;--button-text:#111';
  const dark = S.declarations(block(`--theme-background-primary:#111;${button}`));
  for (const kept of ['--adm-b-button-background:#fafafa;', '--adm-b-button-background-hover:#eee;', '--adm-t-button-text:#111;']) expect(dark).toContain(kept);
  expect(S.declarations(block(`--theme-background-primary:#fff;${button}`))).not.toContain('--adm-b-button-background:#fafafa;');
  expect(S.declarations(block('--theme-background-primary:#111;--button-background:#fafafa'))).not.toContain('--adm-b-button-background:#fafafa;'); // text unknown
});

test('a light border survives on a dark box of its own only', () => {
  const border = (css) => /border(?:-top)?-color:([^;]*)/.exec(S.declarations(block(css)))[1];
  expect(border('border-top-color:#fff;border-color:#fff;background-color:#000')).toBe('#fff');
  expect(border('border-top-color:#fff;background-color:#000')).toBe('#fff'); // sides that differ
  for (const box of ['', ';background-color:#fff', ';background-color:#1a73e8', ';background-color:rgba(0, 0, 0, 0.1)']) {
    expect(border(`border-top-color:#fff;border-color:#fff${box}`)).toBe(S.convert('l', '#fff'));
  }
  expect(border('border-top-color:#333;border-color:#333;background-color:#000')).toBe(S.convert('l', '#333'));
});

test('light grid lines of a chart are lines, other strokes are drawings', () => {
  const stroke = (selectorText, value) => S.declarations(block(`stroke:${value}`), { rule: { selectorText } });
  expect(stroke('.chart_grid', '#ddd')).toBe(`stroke:${S.convert('l', '#ddd')};`);
  expect(stroke('.x', 'var(--chart-grid)')).toBe(`stroke:${S.convert('l', 'var(--chart-grid)')};`);
  expect(stroke('.icon', '#ddd')).toBe(`stroke:${S.convert('f', '#ddd')};`);
  expect(stroke('.grid .icon', '#ddd')).toBe(`stroke:${S.convert('f', '#ddd')};`);
  expect(stroke('.chart_grid', '#fff')).toBe(`stroke:${S.convert('f', '#fff')};`);
});

test('stroked non-white gray SVG shapes flip together and CSS white fills are noted for badges', () => {
  const dial = S.declarations(block('fill:#e6e6e6;stroke:#b1b1b1'), { rule: { selectorText: '.dial' } });
  expect(dial).toBe(`fill:${S.convert('p', '#e6e6e6')};stroke:${S.convert('p', '#b1b1b1')};`);
  const badge = S.declarations(block('fill:#fff;stroke:#000'), { rule: { selectorText: '.badge-bg' } });
  expect(badge).toBe(`fill:${S.convert('f', '#fff')};stroke:${S.convert('f', '#000')};`);
  expect(S.facts.whiteFills.has('.badge-bg')).toBe(true);
  expect(S.declarations(block('fill:#cc0000;stroke:#fff'), { rule: { selectorText: '.logo' } }))
    .toBe(`fill:${S.convert('f', '#cc0000')};stroke:${S.convert('f', '#fff')};`);
  expect(S.declarations(block('fill:#000;stroke:#fff'), { rule: { selectorText: '.outlined' } }))
    .toBe(`fill:${S.convert('f', '#000')};stroke:${S.convert('f', '#fff')};`);
  const bgFill = S.declarations(block('fill:var(--brand-highlighted-background)'), { rule: { selectorText: '.hl' } });
  expect(bgFill).toBe(`fill:${S.convert('b', 'var(--brand-highlighted-background)')};`);
  const bgFallback = S.declarations(block('fill:var(--card-bg, rgb(255, 255, 0))'), { rule: { selectorText: '.hl2' } });
  expect(bgFallback).toBe(`fill:${S.convert('b', 'var(--card-bg, rgb(255, 255, 0))')};`);
});

test('quickSelector opens a trailing :is() only when nothing else changes', () => {
  expect(S.quickSelector('body:has([x="1"]) :is([data-a], .b, [c="d e"])')).toBe('body:has([x="1"]) [data-a], body:has([x="1"]) .b, body:has([x="1"]) [c="d e"]');
  expect(S.quickSelector('.x, .y > :is(.a, .b)')).toBe('.x,.y > .a, .y > .b');
  expect(S.quickSelector(':is(.a .b, .a .b *, .c:hover), p')).toBe('.a .b, .a .b *, .c:hover, p');
  for (const same of ['.a .b', '.x :is(.a, [c="d, e"])', ':is(.a, .b p)', '.x :is(.a, #b)', ':is(.a:not(.c), .b.d)', '.q:not(.a :is(.b, .c))', '.x :is([a="b c"], .a:foo)', ':is(.a, .b)::before', '.x :is(.a, p)', '.x :is(.a .c, .b)', '.x :is(.a.c, .b)', '.x :is(.a, .b):hover', '.x:is(.a, .b)', '.x :is(.a, .b) p', '[t=":is("] .c'])
    expect(S.quickSelector(same)).toBe(same);
});

test('mapTokens touches colors only, not urls, lengths or directions', () => {
  const seen = [];
  const same = S.mapTokens('linear-gradient(to right, #fff 10%, rgba(0, 0, 0, .5), var(--x, #eee)), url("a#fff.png")', (t) => { seen.push(t); return t; });
  expect(same).toBe('linear-gradient(to right, #fff 10%, rgba(0, 0, 0, .5), var(--x, #eee)), url("a#fff.png")');
  for (const token of ['#fff', 'rgba(0, 0, 0, .5)', 'var(--x, #eee)', 'url("a#fff.png")']) expect(seen).toContain(token);
  expect(S.mapTokens('0 0 0 1px red', (t) => (t === 'red' ? 'blue' : t))).toBe('0 0 0 1px blue');
});

test('pickColor finds the color inside a shorthand that uses var()', () => {
  S.varValues.set('--w', '1px').set('--line', '#ddd').set('--alias', 'var(--line)').set('--border', '1px solid #ccc');
  expect(S.pickColor('var(--w) solid var(--alias)')).toBe('var(--alias)');
  expect(S.pickColor('url(a.png) no-repeat, var(--line)')).toBe('var(--line)');
  expect(S.pickColor('var(--border)')).toBe('#ccc');
  expect(S.pickColor('var(--unknown)')).toBe('var(--unknown)');
  expect(S.pickColor('var(--w) solid')).toBeNull();
  const toggle = 'var(--lightningcss-light, #fff)var(--lightningcss-dark, var(--line))';
  S.varValues.set('--paper', toggle).set('--none', 'initial');
  for (const seen of ['', 'initial']) {
    S.varValues.set('--lightningcss-light', seen);
    expect(S.pickColor('var(--paper)')).toBe('var(--paper)');
    expect(S.pickColor(toggle)).toBe(toggle);
  }
  expect(S.pickColor('var(--none)')).toBe('var(--none)');
});

test('keepShorthands copies only shorthands that CSSOM could lose', () => {
  expect(S.keepShorthands('a{background:linear-gradient(red,var(--x,#fff)) !important;background-repeat:no-repeat}'))
    .toBe('a{background:linear-gradient(red,var(--x,#fff)) !important;--adm-src-background:linear-gradient(red,var(--x,#fff)) ;background-repeat:no-repeat}');
  for (const css of ['a{background:#fff}', 'a{--background:var(--x)}', 'a{background-color:var(--x)}']) expect(S.keepShorthands(css)).toBe(css);
});

// ---- background.js: stylesheets from other origins ----

test('fetchCss inlines imports, sends no cookies and refuses private hosts and other content types', async () => {
  const realFetch = globalThis.fetch, calls = [];
  const files = {
    'https://cdn.test/a.css': '@import url("sub/b.css") layer(base) screen; .a{color:red}',
    'https://cdn.test/sub/b.css': '/* @import "never.css"; */ .b{color:blue;background:url(../i.png),url("icon(2).svg")}',
  };
  globalThis.fetch = async (url, opts) => {
    calls.push([url, opts.credentials]);
    return new Response(files[url] ?? '{"secret":1}', { headers: { 'content-type': files[url] ? 'text/css; charset=utf-8' : 'application/json' } });
  };
  try {
    const text = await BG.fetchCss('https://cdn.test/a.css', false);
    expect(text.replace(/\s+/g, ' ')).toBe('@media screen{@layer base{ .b{color:blue;background:url("https://cdn.test/i.png"),url("https://cdn.test/sub/icon(2).svg")}}} .a{color:red}');
    expect(calls).toEqual([['https://cdn.test/a.css', 'omit'], ['https://cdn.test/sub/b.css', 'omit']]);
    expect(await BG.fetchCss('https://api.test/me', false)).toBeNull();
    calls.length = 0;
    expect(await BG.fetchCss('http://192.168.1.1/x.css', false)).toBeNull();
    expect(await BG.fetchCss('file:///etc/passwd', false)).toBeNull();
    expect(calls).toHaveLength(0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('CSS imports keep conditions and order, reject redirects and share one download per URL', async () => {
  const original = globalThis.fetch, calls = [];
  const files = {
    'main.css': `@import'ignored.css' supports(unknown:yes);@import"a.css" layer(base) supports(display:grid) screen;
      @import url(b.css) supports(selector(:is(p, q)));
      p::before{content:"@import 'fake.css';"}`,
    'a.css': '@import "shared.css";a{color:red}',
    'b.css': '@import "shared.css";b{color:green}',
    'shared.css': '@import "main.css";i{color:blue}',
  };
  globalThis.fetch = async (url, opts) => {
    calls.push([url, opts.redirect, opts.signal]);
    return new Response(files[url.split('/').pop()], { headers: { 'content-type': 'text/css' } });
  };
  try {
    const text = await BG.fetchCss('https://cdn.test/main.css', false, condition => condition !== '(unknown:yes)');
    expect(calls.map(([url]) => new URL(url).pathname)).toEqual(['/main.css', '/a.css', '/shared.css', '/b.css']);
    expect(calls.every(([, redirect]) => redirect === 'error')).toBe(true);
    expect(calls.every(([, , signal]) => signal && signal === calls[0][2])).toBe(true);
    expect(text.trim().replace(/\s+/g, ' ')).toBe(`@media screen{@supports (display:grid){@layer base{i{color:blue}a{color:red}}}} @supports (selector(:is(p, q))){i{color:blue}b{color:green}} p::before{content:"@import 'fake.css';"}`);
  } finally { globalThis.fetch = original; }
});

test('a slow first import gets the same byte budget as a fast one', async () => {
  const original = globalThis.fetch;
  let slow;
  globalThis.fetch = async url => {
    if (url.endsWith(slow)) await Bun.sleep(10);
    const text = url.endsWith('main.css') ? '@import "a.css";@import "b.css";' : url.slice(-5, -4).repeat(4 * 1024 * 1024);
    return new Response(text, { headers: { 'content-type': 'text/css' } });
  };
  try {
    for (slow of ['a.css', 'b.css']) {
      const text = await BG.fetchCss('https://cdn.test/main.css', false);
      expect(text.trim().length).toBe(4 * 1024 * 1024);
      expect(text[0]).toBe('a');
    }
  } finally { globalThis.fetch = original; }
});

test('frame requests use the current top frame even after an older reply arrives', async () => {
  const original = globalThis.chrome;
  let finish, current = 1;
  globalThis.chrome = { tabs: { sendMessage: async (id, msg, opts) => {
    if (opts?.frameId !== 0 || msg.type !== 'status') return;
    if (!finish) return new Promise(resolve => { finish = () => resolve({ appearance: 1 }); });
    return { appearance: current };
  } } };
  const get = () => new Promise(resolve => BG.handleMessage({ type: 'get-appearance' }, { frameId: 1, tab: { id: 1 } }, resolve));
  try {
    const first = get();
    current = 0;
    BG.handleMessage({ type: 'set-appearance', appearance: current }, { frameId: 0, tab: { id: 1 } }, () => {});
    finish();
    await first;
    expect(await get()).toEqual({ appearance: 0 });
  } finally { globalThis.chrome = original; }
});

test('isSameOriginUrl distinguishes same-origin and cross-origin URLs', () => {
  expect(BG.isSameOriginUrl('https://example.com/a.svg', 'https://example.com')).toBe(true);
  expect(BG.isSameOriginUrl('https://other.com/a.svg', 'https://example.com')).toBe(false);
  expect(BG.isSameOriginUrl('data:image/svg+xml,<svg/>', 'https://example.com')).toBe(false);
  expect(BG.isSameOriginUrl('https://example.com/a.svg', '')).toBe(false);
});

test('classify omits cookies cross-origin and rejects non-image Content-Type even with .svg URL', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify({ secret: 'token-123' }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  };
  try {
    const res = await BG.classify({
      url: 'https://bank.example/api/me?x=.svg',
      kind: 'bg',
      referrer: 'https://evil.example/',
    }, false);
    expect(res).toEqual({ type: 0 });
    expect(calls.length).toBe(1);
    expect(calls[0].opts.credentials).toBe('omit');
    expect(calls[0].opts.redirect).toBe('manual');
    expect(calls[0].opts.referrer).toBeUndefined();
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('classify sends credentials only on same-origin and wraps valid monochrome SVG', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#000" d="M0 0h24v24H0z"/></svg>';
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(svg, {
      status: 200,
      headers: { 'content-type': 'image/svg+xml; charset=utf-8' },
    });
  };
  try {
    const res = await BG.classify({
      url: 'https://site.example/icon.svg',
      kind: 'bg',
      referrer: 'https://site.example/page',
    }, true);
    expect(calls[0].opts.credentials).toBe('include');
    expect(calls[0].opts.referrer).toBe('https://site.example/page');
    expect(res.svg).toBe(true);
    expect(res.type).toBe('neutral');
    expect(res.dataUrl).toStartWith('data:image/svg+xml;base64,');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('classify does not follow same-origin 302 redirects with cookies', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#000"/></svg>';
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    if (calls.length === 1) return new Response(null, { status: 302, headers: { location: 'https://bank.example/secret.svg' } });
    return new Response(svg, { status: 200, headers: { 'content-type': 'image/svg+xml' } });
  };
  try {
    const res = await BG.classify({ url: 'https://evil.example/redir', kind: 'bg', referrer: 'https://evil.example/' }, true);
    expect(calls.length).toBe(1);
    expect(calls[0].opts.credentials).toBe('include');
    expect(calls[0].opts.redirect).toBe('manual');
    expect(res).toEqual({ type: 0 });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('classify rejects cross-origin bg responses without ACAO: * before reading body, and allows ACAO: * or data: URLs', async () => {
  const realFetch = globalThis.fetch;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#000"/></svg>';
  let blockedBodyRead = false;
  globalThis.fetch = async (url) => {
    const headers = { 'content-type': 'image/svg+xml' };
    if (url.includes('cors-open')) headers['access-control-allow-origin'] = '*';
    const res = new Response(svg, { status: 200, headers });
    Object.defineProperty(res, 'url', { value: url });
    if (url.includes('intranet.corp')) {
      const body = res.body;
      const getReader = body.getReader.bind(body);
      body.getReader = () => { blockedBodyRead = true; return getReader(); };
    }
    return res;
  };
  try {
    // Cross-origin bg without ACAO: * -> rejected before reading/decoding body
    const blocked = await BG.classify({ url: 'http://intranet.corp/chart.svg', kind: 'bg' }, false, false, 'https://evil.example');
    expect(blocked).toEqual({ type: 0 });
    expect(blockedBodyRead).toBe(false);

    // Cross-origin with ACAO: * -> dataUrl allowed
    const allowed = await BG.classify({ url: 'https://cdn.example/cors-open.svg', kind: 'bg' }, false, false, 'https://site.example');
    expect(allowed.dataUrl).toStartWith('data:image/svg+xml;base64,');

    // data: image URL -> dataUrl allowed (page already owns the bytes)
    const dataUrl = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
    const fromData = await BG.classify({ url: dataUrl, kind: 'bg' }, false, false, 'https://site.example');
    expect(fromData.dataUrl).toStartWith('data:image/svg+xml;base64,');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('classify rejects non-image data: URLs and throws on HTTP 5xx so transient failures are not cached', async () => {
  expect(await BG.classify({ url: 'data:text/html,<svg></svg>', kind: 'bg' }, false)).toEqual({ type: 0 });

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('down', { status: 503 });
  try {
    const msg = { type: 'classify', url: 'https://cdn.example/icon.svg', kind: 'img' };
    await expect(BG.classify(msg, false)).rejects.toThrow('HTTP 503');
    const send = () => new Promise(resolve => BG.handleMessage(msg, { url: 'https://site.example' }, resolve));
    expect(await send()).toBeNull();
    globalThis.fetch = async () => new Response('<svg><path fill="#000"/></svg>', {
      headers: { 'content-type': 'image/svg+xml' },
    });
    expect((await send()).type).toBe('neutral');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('classify keeps the brand color of a drawing with dark ink, but not a bright color dark text may lie on', async () => {
  const realFetch = globalThis.fetch;
  const judge = async (...fills) => {
    globalThis.fetch = async () => new Response(`<svg viewBox="0 0 9 9">${fills.map((f) => `<path fill="${f}"/>`).join('')}</svg>`, { headers: { 'content-type': 'image/svg+xml' } });
    return BG.classify({ url: 'https://site.example/logo.svg', kind: 'bg' }, true);
  };
  try {
    const logo = await judge('#ee2929', '#262626', '#bfbfbf');
    expect(logo.type).toBe('vivid');
    expect(atob(logo.dataUrl.split(',')[1])).toContain(X.KEEP_VIVID);
    expect((await judge('#ffd814', '#000')).type).toBe('neutral');
    expect((await judge('#001e50', '#000')).type).toBe('neutral');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a new version forgets what the old one thought of images, and nothing else', async () => {
  const originalChrome = globalThis.chrome, originalBackground = globalThis.ADMBackground;
  const stored = { 'adm:images': ['https://a.example', 'https://b.example'], 'adm:images:https://a.example': [], 'adm:images:https://b.example': [], 'adm:origins': { 'https://a.example': false } };
  let installed;
  const removed = new Promise((resolve) => {
    globalThis.chrome = { runtime: { onInstalled: { addListener: (fn) => { installed = fn; } } }, storage: { local: {
      get: async (key) => ({ [key]: stored[key] }),
      remove: async (keys) => { for (const key of keys) delete stored[key]; resolve(); },
    } } };
  });
  try {
    await import('../src/background.js?installed');
    installed();
    await removed;
    expect(Object.keys(stored)).toEqual(['adm:origins']);
  } finally {
    globalThis.chrome = originalChrome;
    globalThis.ADMBackground = originalBackground;
  }
});

test('svgIsColorful and svgPaintsOpaqueBackdrop handle multi-color SVGs and regex metacharacters in class names', () => {
  const mono = '<svg viewBox="0 0 24 24"><path fill="#111"/><path fill="#444"/></svg>';
  const colorful = '<svg viewBox="0 0 24 24"><path fill="#ff0000"/><path fill="#00ff00"/><path fill="#0000ff"/><path fill="#ff8800"/></svg>';
  expect(BG.svgIsColorful(mono)).toBe(false);
  expect(BG.svgIsColorful(colorful)).toBe(true);
  const svg = (...fills) => `<svg>${fills.map((f) => `<path fill="${f}"/>`).join('')}</svg>`;
  for (const fine of [svg('#fff', 'white'), svg('#0058a3', '#ffdb00'), svg('#000', '#fff')]) expect(BG.svgSuitsDark(fine)).toBe(true);
  for (const dark of [mono, '<svg><path d="M0 0h9"/></svg>', svg('#fff', '#000'), svg('#001e50'), svg('#000', '#f90')]) expect(BG.svgSuitsDark(dark)).toBe(false);

  const opaque = '<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="#fff"/></svg>';
  const weirdClass = '<svg viewBox="0 0 100 100"><style>.a[1]+b{fill:#ffffff}</style><rect class="a[1]+b" width="100" height="100"/></svg>';
  const transparent = '<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="none"/></svg>';
  expect(BG.svgPaintsOpaqueBackdrop(opaque)).toBe(true);
  expect(BG.svgPaintsOpaqueBackdrop(weirdClass)).toBe(true);
  expect(BG.svgPaintsOpaqueBackdrop(transparent)).toBe(false);
});

test('optOut respects osDark for light dark and always honors only light', () => {
  const realGCS = globalThis.getComputedStyle;
  const makeDoc = (htmlScheme, bodyScheme = 'normal', metaContent = '') => ({
    documentElement: { _scheme: htmlScheme },
    body: { _scheme: bodyScheme },
    querySelector: () => (metaContent ? { content: metaContent } : null),
  });
  globalThis.getComputedStyle = (el) => ({ colorScheme: el._scheme });
  try {
    expect(E.optOut(makeDoc('light dark'), true)).toBe(E.Appearance.SupportsDark);
    expect(E.optOut(makeDoc('light dark'), false)).toBeNull();
    expect(E.optOut(makeDoc('only light'), false)).toBe(E.Appearance.LightOnly);
    expect(E.optOut(makeDoc('only light'), true)).toBe(E.Appearance.LightOnly);
    expect(E.optOut(makeDoc('normal', 'normal', 'light dark'), true)).toBe(E.Appearance.SupportsDark);
    expect(E.optOut(makeDoc('normal', 'normal', 'light dark'), false)).toBeNull();
  } finally {
    globalThis.getComputedStyle = realGCS;
  }
});

test('estimateFromStyle and estimateAfterLayout distinguish light and dark pages', () => {
  const realGCS = globalThis.getComputedStyle;
  const realIW = globalThis.innerWidth, realIH = globalThis.innerHeight;
  const realSX = globalThis.scrollX, realSY = globalThis.scrollY;
  const makeText = (data, parent) => ({ nodeType: 3, data, parentElement: parent, nextSibling: null });
  const makeEl = (tag, style, rect = { left: 0, top: 0, right: 1000, bottom: 800 }) => {
    const el = {
      nodeType: 1, tagName: tag, _style: style, children: [],
      firstChild: null, nextSibling: null, scrollHeight: 800,
      getBoundingClientRect: () => rect,
    };
    return el;
  };
  const linkChildren = (parent, nodes) => {
    parent.firstChild = nodes[0] || null;
    parent.children = nodes.filter((n) => n.nodeType === 1);
    for (let i = 0; i < nodes.length; i++) {
      nodes[i].nextSibling = nodes[i + 1] || null;
      if (nodes[i].nodeType === 3) nodes[i].parentElement = parent;
    }
  };
  const baseStyle = (bg, color) => ({
    backgroundColor: bg, color, display: 'block', visibility: 'visible', opacity: '1', backgroundImage: 'none',
  });

  globalThis.getComputedStyle = (el) => el._style;
  globalThis.innerWidth = 1000;
  globalThis.innerHeight = 800;
  globalThis.scrollX = 0;
  globalThis.scrollY = 0;
  try {
    // Light page: white root + 200 chars of black text
    const lightHtml = makeEl('HTML', baseStyle('rgb(255, 255, 255)', 'rgb(0, 0, 0)'));
    const lightBody = makeEl('BODY', baseStyle('rgba(0, 0, 0, 0)', 'rgb(0, 0, 0)'));
    const lightP = makeEl('P', baseStyle('rgb(250, 250, 250)', 'rgb(17, 17, 17)'), { left: 0, top: 0, right: 800, bottom: 400 });
    linkChildren(lightP, [makeText('a'.repeat(200), lightP)]);
    linkChildren(lightBody, [lightP]);
    linkChildren(lightHtml, [lightBody]);
    const lightDoc = { documentElement: lightHtml, body: lightBody };
    expect(E.estimateFromStyle(lightDoc)).toBe(E.Appearance.Light);
    expect(E.estimateAfterLayout(lightDoc)).toBe(E.Appearance.Light);

    // Dark page: near-black root + 200 chars of white text
    const darkHtml = makeEl('HTML', baseStyle('rgb(18, 18, 18)', 'rgb(240, 240, 240)'));
    const darkBody = makeEl('BODY', baseStyle('rgba(0, 0, 0, 0)', 'rgb(240, 240, 240)'));
    const darkP = makeEl('P', baseStyle('rgb(24, 24, 24)', 'rgb(240, 240, 240)'), { left: 0, top: 0, right: 800, bottom: 400 });
    linkChildren(darkP, [makeText('b'.repeat(200), darkP)]);
    linkChildren(darkBody, [darkP]);
    linkChildren(darkHtml, [darkBody]);
    const darkDoc = { documentElement: darkHtml, body: darkBody };
    expect(E.estimateFromStyle(darkDoc)).toBe(E.Appearance.Dark);
    expect(E.estimateAfterLayout(darkDoc)).toBe(E.Appearance.Dark);

    // Full-bleed image page -> Unknown after layout
    const imgHtml = makeEl('HTML', baseStyle('rgb(255, 255, 255)', 'rgb(0, 0, 0)'));
    const imgBody = makeEl('BODY', baseStyle('rgba(0, 0, 0, 0)', 'rgb(0, 0, 0)'));
    const hero = makeEl('IMG', baseStyle('rgba(0, 0, 0, 0)', 'rgb(0, 0, 0)'), { left: 0, top: 0, right: 1000, bottom: 800 });
    linkChildren(imgBody, [hero]);
    linkChildren(imgHtml, [imgBody]);
    expect(E.estimateAfterLayout({ documentElement: imgHtml, body: imgBody })).toBe(E.Appearance.Unknown);
  } finally {
    globalThis.getComputedStyle = realGCS;
    globalThis.innerWidth = realIW;
    globalThis.innerHeight = realIH;
    globalThis.scrollX = realSX;
    globalThis.scrollY = realSY;
  }
});

test('SSRF guard blocks loopback, private, metadata, and local hosts from public origins', async () => {
  for (const h of [
    'localhost', 'sub.localhost', 'router.local', 'api.internal',
    '127.0.0.1', '127.255.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.254',
    '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '[::1]', '[::]', '[fd12::1]', '[fe80::1]', '[fec0::1]',
    '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::ffff:0:7f00:1]', '[64:ff9b::7f00:1]', '[::7f00:1]', '2130706433',
  ]) {
    expect(BG.isPrivateHost(h)).toBe(true);
  }
  for (const h of ['example.com', '8.8.8.8', '172.32.0.1', '192.169.0.1', '[2606:4700:4700::1111]']) {
    expect(BG.isPrivateHost(h)).toBe(false);
  }

  const realFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async (url) => {
    fetchCount++;
    const res = new Response('<svg viewBox="0 0 10 10"><path fill="#000"/></svg>', {
      status: 200,
      headers: { 'content-type': 'image/svg+xml' },
    });
    if (url === 'https://evil.example/bounce.svg') {
      Object.defineProperty(res, 'url', { value: 'http://127.0.0.1:8080/internal.svg' });
    }
    return res;
  };
  try {
    // Public page requesting loopback/metadata: blocked before fetch
    expect(await BG.classify({ url: 'http://127.0.0.1:8080/secret.svg', kind: 'bg' }, false, false)).toEqual({ type: 0 });
    expect(await BG.classify({ url: 'http://169.254.169.254/latest/meta-data/', kind: 'bg' }, false, false)).toEqual({ type: 0 });
    expect(fetchCount).toBe(0);

    // Public page bouncing via redirect to 127.0.0.1: blocked on final res.url
    expect(await BG.classify({ url: 'https://evil.example/bounce.svg', kind: 'bg' }, false, false)).toEqual({ type: 0 });
    expect(fetchCount).toBe(1);

    // Localhost page requesting its own localhost SVG: allowed
    const localRes = await BG.classify({ url: 'http://127.0.0.1:3000/icon.svg', kind: 'bg' }, true, true);
    expect(localRes.svg).toBe(true);
    expect(localRes.type).toBe('neutral');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('parseColor resists prototype property lookups (constructor, __proto__, toString)', () => {
  expect(X.parseColor('constructor')).toBeNull();
  expect(X.parseColor('__proto__')).toBeNull();
  expect(X.parseColor('toString')).toBeNull();
  expect(X.parseColor('prototype')).toBeNull();
});

test('SVG parser rejects <!ENTITY and stays linear-time on unclosed tags/comments (ReDoS)', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    '<!DOCTYPE svg [<!ENTITY lol "lol">]><svg viewBox="0 0 10 10"><path fill="#000"/></svg>',
    { status: 200, headers: { 'content-type': 'image/svg+xml' } }
  );
  try {
    expect(await BG.classify({ url: 'https://cdn.example/bomb.svg', kind: 'bg' }, false, false)).toEqual({ type: 0 });
  } finally {
    globalThis.fetch = realFetch;
  }

  const evilSvg = '<svg viewBox="0 0 10 10">' + '<mask>'.repeat(10000) + '<!--'.repeat(10000);
  const t0 = performance.now();
  expect(BG.svgIsColorful(evilSvg)).toBe(false);
  expect(BG.svgPaintsOpaqueBackdrop(evilSvg)).toBe(false);
  expect(performance.now() - t0).toBeLessThan(100);

  // Turkish capital dotted I (U+0130) expands length on Unicode toLowerCase(); stripping must keep indices aligned.
  const turkishSvg = '<svg viewBox="0 0 100 100"><title>\u0130stanbul</title><rect width="100" height="100" fill="#ff0000"/><path fill="#00ff00"/><path fill="#0000ff"/><path fill="#ff8800"/></svg>';
  expect(BG.svgIsColorful(turkishSvg)).toBe(true);
  expect(BG.svgPaintsOpaqueBackdrop(turkishSvg)).toBe(true);
});

test('handleMessage validates sender.id, and message fields', () => {
  const realChrome = globalThis.chrome;
  globalThis.chrome = { runtime: { id: 'ext-own' }, storage: {}, tabs: {} };
  try {
    const replies = [];
    const reply = (v) => replies.push(v);

    // Foreign extension id rejected
    expect(BG.handleMessage({ type: 'classify', kind: 'img', url: 'https://a.example/x.svg' }, { id: 'ext-other' }, reply)).toBe(false);
    // Out-of-range appearance rejected
    expect(BG.handleMessage({ type: 'set-appearance', appearance: 99 }, { id: 'ext-own', frameId: 0, tab: { id: 1 } }, reply)).toBe(false);
    // Invalid kind rejected with { type: 0 }
    expect(BG.handleMessage({ type: 'classify', kind: 'script', url: 'https://a.example/x.svg' }, { id: 'ext-own', url: 'https://a.example/' }, reply)).toBe(false);
    expect(replies.pop()).toEqual({ type: 0 });
    // Public origin asking for loopback rejected synchronously
    expect(BG.handleMessage({ type: 'classify', kind: 'bg', url: 'http://127.0.0.1/a.svg' }, { id: 'ext-own', url: 'https://public.example/' }, reply)).toBe(false);
    expect(replies.pop()).toEqual({ type: 0 });
  } finally {
    globalThis.chrome = realChrome;
  }
});

test('popup.js says what happens on this site, offers one button and takes failed changes back', async () => {
  const html = readFileSync(new URL('../src/popup.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../src/popup.js', import.meta.url), 'utf8');
  // Strict CSP & DOM-XSS invariants: no inline script/style/handlers, no innerHTML.
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
  expect(html).not.toMatch(/\s(?:style|on[a-z]+)\s*=/i);
  expect(js).not.toMatch(/\b(?:innerHTML|outerHTML|insertAdjacentHTML|eval)\b/);

  const open = async ({ url = 'https://example.com/page', stored = {}, osDark = true, page = { appearance: 1, active: true }, fail = false } = {}) => {
    const els = {};
    const make = () => ({ checked: false, hidden: true, textContent: '', dataset: {}, on: {}, addEventListener(type, fn) { this.on[type] = fn; } });
    const box = { state: { enabled: true, mode: 'system', disabledSites: [], ...stored }, fail };
    const sandbox = {
      document: { getElementById: (id) => (els[id] ||= make()) },
      matchMedia: () => ({ matches: osDark, addEventListener() {} }),
      URL, setTimeout, clearTimeout,
      chrome: {
        storage: { sync: {
          get: async (d) => ({ ...d, ...box.state }),
          set: async (patch) => { if (box.fail) throw new Error('QUOTA'); Object.assign(box.state, patch); },
        } },
        tabs: { query: async () => [{ id: 7, url }], sendMessage: async () => { if (page === null) throw new Error('no receiver'); return page; } },
      },
    };
    for (const file of ['settings.js', 'popup.js']) vm.runInNewContext(readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), sandbox);
    await Bun.sleep(10);
    const act = async (fn) => { fn(); await Bun.sleep(10); };
    return {
      box, els,
      seen: () => [els.status.textContent, els.toggle.hidden ? null : els.toggle.textContent],
      picked: () => ['always', 'system', 'never'].filter((n) => els['when-' + n].checked).join(),
      press: () => act(() => els.toggle.on.click()),
      pick: (n) => act(() => els['when-' + n].on.change()),
    };
  };

  const p = await open();
  expect(p.els.host.textContent).toBe('example.com');
  expect(p.picked()).toBe('system');
  expect(p.seen()).toEqual(['Darkgift made this site dark.', 'Turn off on this site']);
  await p.press();
  expect(p.box.state.disabledSites).toEqual(['example.com']);
  expect(p.seen()).toEqual(['You turned Darkgift off here.', 'Make this site dark']);
  await p.press();
  expect(p.box.state.disabledSites).toEqual([]);
  await p.pick('never');
  expect(p.box.state).toMatchObject({ enabled: false, mode: 'system' });
  expect(p.seen()).toEqual(['Darkgift is off.', null]);
  await p.pick('always');
  expect(p.box.state).toMatchObject({ enabled: true, mode: 'always' });

  // Nothing to switch: no button.
  for (const [options, text] of [
    [{ url: 'chrome://extensions' }, 'Darkgift cannot change this page.'],
    [{ osDark: false }, 'Your computer is in light mode, so websites stay light.'],
    [{ page: null }, 'Reload this page to use Darkgift here.'],
    [{ page: { appearance: 2, active: false } }, 'This site is already dark.'],
    [{ page: { appearance: 3, active: false } }, 'This site has its own dark mode.'],
  ]) expect((await open(options)).seen()).toEqual([text, null]);

  // A change that cannot be saved goes back to what is stored, also after several tries.
  const f = await open({ fail: true });
  await f.press();
  expect(f.seen()).toEqual(['Could not save: QUOTA', 'Turn off on this site']);
  f.els['when-never'].on.change(); f.els['when-always'].on.change();
  await Bun.sleep(20);
  expect(f.picked()).toBe('system');
  expect(f.els.status.dataset.state).toBe('error');
});

test('classification cancels oversized streams without a Content-Length header', async () => {
  const original = globalThis.fetch;
  try {
    for (const [type, limit] of [['image/svg+xml', 512 * 1024], ['image/png', 4 * 1024 * 1024]]) {
      let cancelled = false;
      globalThis.fetch = async () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(limit));
          controller.enqueue(new Uint8Array(1));
        },
        cancel() { cancelled = true; },
      }), { headers: { 'content-type': type } });
      expect(await BG.classify({ url: 'https://cdn.example/image', kind: 'img' })).toEqual({ type: 0 });
      expect(cancelled).toBe(true);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('concurrent top frames preserve each other’s appearance and skip incognito', async () => {
  const original = globalThis.chrome;
  let stored = {};
  globalThis.chrome = { storage: { local: {
    get: async () => stored,
    set: async value => { stored = value; },
  } } };
  const send = (id, appearance, incognito = false) => new Promise(resolve => {
    const sender = { tab: { id, incognito }, frameId: 0, origin: `https://site${id}.example` };
    if (!BG.handleMessage({ type: 'set-appearance', appearance }, sender, resolve)) resolve();
  });
  try {
    await Promise.all([send(101, 1), send(102, 2), send(103, 1, true), send(104, 0)]);
    expect(stored['adm:origins']).toEqual({ 'https://site101.example': true, 'https://site102.example': false });
    const before = stored;
    await send(101, 1);
    expect(stored).toBe(before); // nothing new, nothing written
  } finally {
    globalThis.chrome = original;
  }
});

test('image bytes stay separate across documents and private browsing', async () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  expect(manifest.incognito).toBe('split');
  const original = globalThis.fetch;
  let count = 0;
  globalThis.fetch = async () => new Response(`<svg width="16" height="16"><path id="v${++count}" fill="#000"/></svg>`, {
    headers: { 'content-type': 'image/svg+xml', 'cache-control': count === 3 ? 'private, no-store' : 'private' },
  });
  const send = (documentId, incognito) => new Promise(resolve => BG.handleMessage(
    { type: 'classify', url: 'https://fixture.test/profile.svg', kind: 'bg' },
    { url: 'https://fixture.test/', documentId, tab: { id: 41, incognito } }, resolve));
  try {
    const a = await send('a', false), b = await send('b', false), c = await send('c', true);
    expect(a.dataUrl).toStartWith('data:image/svg+xml');
    expect(new Set([a.dataUrl, b.dataUrl, c.dataUrl]).size).toBe(3);
    expect(c.noStore).toBe(true);
  } finally {
    globalThis.fetch = original;
  }
});

test('coveredCrop finds the visible part of a sprite and rejects boxes that show through', () => {
  const box = (w, h, position, repeat = 'repeat-x', size = 'auto') => ({ w, h, position, repeat, size });
  expect(BG.coveredCrop(box(1000, 25, '0px -74px'), 1, 1000)).toEqual({ x: 0, y: 74, w: 1, h: 25 });
  expect(BG.coveredCrop(box(80, 25, '0px -120px'), 250, 500)).toEqual({ x: 0, y: 120, w: 80, h: 25 });
  expect(BG.coveredCrop(box(300, 77, '0px 0px', 'no-repeat'), 250, 500)).toBeNull();
  expect(BG.coveredCrop(box(900, 300, '50% 50%', 'no-repeat', 'cover'), 1200, 800)).toEqual({ x: 0, y: 0, w: 1200, h: 800 });
});

test('rememberImages keeps the newest origins and refuses malformed or oversized lists', async () => {
  const original = globalThis.chrome, stored = {};
  globalThis.chrome = { storage: { local: {
    get: async (key) => ({ [key]: stored[key] }),
    set: async (value) => { Object.assign(stored, value); },
    remove: async (keys) => { for (const key of keys) delete stored[key]; },
  } } };
  try {
    for (let i = 0; i < 27; i++) await BG.rememberImages(`https://s${i}.test`, [['icon', 'k', '']]);
    expect(stored['adm:images']).toHaveLength(25);
    expect(stored['adm:images:https://s1.test']).toBeUndefined();
    expect(stored['adm:images:https://s26.test']).toEqual([['icon', 'k', '']]);
    await BG.rememberImages('https://bad.test', [['icon', 1, '']]);
    await BG.rememberImages('https://big.test', [['icon', 'k', 'x'.repeat(400 * 1024)]]);
    expect(Object.keys(stored).some((key) => /bad|big/.test(key))).toBe(false);
    await BG.rememberImages('https://s26.test', []);
    expect(stored['adm:images:https://s26.test']).toBeUndefined();
  } finally {
    globalThis.chrome = original;
  }
});

test('excludeLight keeps specificity zero and places the guard before pseudo-elements', () => {
  expect(S.excludeLight('.hero, .btn::before, .host::part(btn)::after')).toBe(
    '.hero:where(:not([data-adm-light], [data-adm-light] *)),.btn:where(:not([data-adm-light], [data-adm-light] *))::before,.host:where(:not([data-adm-light], [data-adm-light] *))::part(btn)::after'
  );
  expect(S.excludeLight('::placeholder')).toBe(':where(:not([data-adm-light], [data-adm-light] *))::placeholder');
});

test('SVG text fill rules lighten dark hued colors while shape fills keep brand colors', () => {
  const darkBurgundy = '#4d0f31';
  const textDecl = S.declarations(block(`fill:${darkBurgundy}`), { rule: { selectorText: 'svg text.label' } });
  const pathDecl = S.declarations(block(`fill:${darkBurgundy}`), { rule: { selectorText: 'svg path.brand' } });
  const siblingDecl = S.declarations(block(`fill:${darkBurgundy}`), { rule: { selectorText: 'text + path' } });
  expect(textDecl).not.toContain('rgb(77 15 49)');
  expect(textDecl).toMatch(/fill:rgb\(/);
  expect(pathDecl).toBe('fill:rgb(77 15 49);');
  expect(siblingDecl).toBe('fill:rgb(77 15 49);');
});

test('svgSuitsDark ignores zero-opacity gradient stops and stays linear-time on unclosed stops', () => {
  const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 242 49">
    <path fill="#96A825" d="M0 0h10v10z"/><path fill="#E6E6E6" d="M20 0h10v10z"/>
    <defs><linearGradient id="g"><stop stop-color="#1E1E1E" stop-opacity="0"/><stop offset="1" stop-color="#96A825"/></linearGradient></defs>
  </svg>`;
  const opaqueDarkStop = logo.replace('stop-opacity="0"', 'stop-opacity="0.5"');
  expect(BG.svgSuitsDark(logo)).toBe(true);
  expect(BG.svgSuitsDark(logo.replace('stop-opacity="0"', 'style="stop-opacity: 0%"'))).toBe(true);
  expect(BG.svgSuitsDark(opaqueDarkStop)).toBe(false);
  const t0 = performance.now();
  BG.svgSuitsDark('<svg>' + '<stop stop-color="#000" '.repeat(20000));
  expect(performance.now() - t0).toBeLessThan(200);
});
