// Runs the unpacked extension in a full Chromium build (131+): CHROMIUM_PATH=... bun test/lifecycle.mjs
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import '../src/color.js';

const X = globalThis.ADMColor;
const extension = resolve(import.meta.dir, '..');
const context = await chromium.launchPersistentContext('', {
  executablePath: process.env.CHROMIUM_PATH,
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
const HEAD = `<!doctype html><style>
  body { background:white; color:black; min-height:100vh } html.dark body { background:black; color:white }
</style>`;
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><path d="M0 0L12 12" stroke="black"/></svg>';
const files = {
  '/late.css': ['text/css', '#late { background:#eee }'],
  '/gap.css': ['text/css', '#gap { background:linear-gradient(#fff, var(--paper)); background-repeat:no-repeat } :root { --paper:#fafafa }'],
  '/icon.svg': ['image/svg+xml', ICON],
  '/logo.svg': ['image/svg+xml', ICON.replace('</svg>', '<path d="M0 9h9" stroke="#ee2929"/></svg>')],
  // A dark icon above a white one, without a size of its own.
  '/symbols.svg': ['image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 40"><path d="M4 24h12v12H4z" fill="#fff"/><path d="M4 4h12v12H4z" fill="#000"/><path d="M4 39h12v1H4z" fill="#000"/></svg>'],
  // Top half dark, bottom half light: one sprite behind two menu rows.
  '/strip.png': ['image/png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAABQCAIAAACxjEPIAAAAHElEQVR4nGMQscmDI4ZRzojlPPzwC45GOSOWAwCYcTW/UBs9tQAAAABJRU5ErkJggg==', 'base64')],
  '/sprite': ['text/html', HEAD + '<style>a { display:block; height:20px; color:#024; background:url(/strip.png) 0 -5px repeat-x } a:hover { background:url(/strip.png) 0 -50px repeat-x }</style><a id="tab">Tab</a>'],
  '/closed': ['text/html', HEAD + `<style>#menu { display:none } #menu.open { display:block }
    #item { height:20px; color:#024; background:url(/strip.png) 0 -50px repeat-x }</style><div id="menu"><div id="item">Item</div></div>
    <div id="hero" style="height:20px;color:#024;background:url(/strip.png) 0 -50px repeat-x">Title on a light picture</div>`],
  '/icononly': ['text/html', HEAD + '<style>#ico { width:16px; height:16px; background:url(/strip.png?shared) }</style><div id="ico"></div>'],
  '/reuse': ['text/html', HEAD + '<style>#reuse { height:20px; color:#024; background:url(/strip.png?shared) 0 -50px repeat-x }</style><div id="reuse">Text on the same picture</div>'],
  '/slow': ['text/html', HEAD + '<iframe src="/child"></iframe><img src="/never.png">'],
  '/big': ['text/html', HEAD + '<style id="big">' + Array.from({ length: 6000 }, (_, i) => `.c${i} { color:#333; background:#fafafa }`).join('') + '</style><div class="c5" id="five">five</div><main></main>'],
  '/bare': ['text/html', '<!doctype html><title>x</title><p id="p">No background anywhere</p>'],
  '/banner': ['text/html', HEAD + '<div style="background:#123;height:85vh"></div><p id="p">White page, dark banner</p>'],
  '/child': ['text/html', HEAD + '<p id="p">Child</p>'],
  '/dark': ['text/html', HEAD.replace('<style>', '<html class="dark"><style>') + '<p id="p">Dark</p>'],
  // White until a script names the canvas, and still loading long after that.
  '/latedark': ['text/html', '<!doctype html><style>.x1 { background:#131313; color:#fff }</style><body><p id="p">Text</p><img src="/never.png"><script>addEventListener("DOMContentLoaded", () => setTimeout(() => document.body.classList.add("x1"), 300))</script>'],
  // White and #212121 have the same dark version.
  '/near': ['text/html', '<!doctype html><style>body { background:#fff } .x1 { background:#212121; color:#fff }</style><body>' + '<p>Text</p>'.repeat(100) + '<script>addEventListener("DOMContentLoaded", () => setTimeout(() => document.body.classList.add("x1"), 100))</script>'],
  // Half a page: a bright banner on a dark canvas, the dark article follows.
  '/hero': ['text/html', '<!doctype html><style>body { margin:0 } .x1 { background:#131313; color:#fff } #h { height:100vh; background:#d6f31f }</style><body><div id="h"></div><img src="/late.png"><script>addEventListener("DOMContentLoaded", () => { setTimeout(() => document.body.classList.add("x1"), 100); setTimeout(() => document.body.insertAdjacentHTML("beforeend", "<p>Text</p>".repeat(100)), 800) })</script>'],
  '/hang': ['text/html', '<!doctype html><p>Text</p><img src="/never.png">'],
  '/schemes': ['text/html', HEAD + '<meta name="color-scheme" content="only light"><p id="p">Light only</p>'],
  '/edges': ['text/html', HEAD + `<link rel="stylesheet" href="http://">
    <svg><path id="multi" fill="rgb(0,\n 0, 0)" d="M0 0h9v9z"/></svg>
    <b id="upper" style="color:black !IMPORTANT">A</b><b id="spaces" style="color:black ! important">B</b>
    <style id="edits">#edited {background-color:white}</style><div id="edited">Edit</div>
    <div id="adm-keep-vivid">Site content</div><main></main>` + '<p>Text</p>'.repeat(90)],
  '/cache': ['text/html', HEAD + `<img id="private" src="/private.svg?account=1"><img id="retry" src="/retry.svg">
    <style>#privatebg {width:16px;height:16px;background-image:url(/private.svg)}</style><div id="privatebg"></div>
    <img id="brand" src="/logo.svg?cache"><img id="public" src="/icon.svg?cache">`],
};
try {
  context.setDefaultTimeout(6000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const settings = value => worker.evaluate(value => chrome.storage.sync.set(value), value);
  await settings({ enabled: true, mode: 'always' });
  await context.route(/^https:\/\/(fixture|cdn)\.test\//, route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/never.png') return; // a download that never ends
    if (url.pathname === '/late.png') return setTimeout(() => route.abort().catch(() => {}), 1200);
    const [contentType, body] = url.host === 'cdn.test' && url.pathname.endsWith('.css') ? ['text/css', '#cross { background:#fff url(big.png); color:#111 }']
      : files[url.pathname] || ['text/html', HEAD + '<p id="p">Text</p><main></main>'];
    return route.fulfill({ contentType, body });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const open = path => page.goto('https://fixture.test' + path);
  if (/helium/i.test(process.env.CHROMIUM_PATH || '')) {
    // Helium reloads open tabs once, some seconds after a fresh start.
    const reloaded = page.waitForEvent('framenavigated', { timeout: 12000, predicate: () => performance.now() > 5000 }).catch(() => {});
    await open('/').catch(() => {}); // the reload may cut this one short
    await reloaded;
    await page.waitForLoadState();
  }

  const add = html => page.evaluate(html => document.querySelector('main').insertAdjacentHTML('beforeend', html), html);
  // color(from ...) turns whatever notation Blink reports into plain sRGB numbers. A canvas would do too,
  // but Helium adds noise to those. Out-of-gamut colors clip a little differently in Blink and color.js.
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 5);
  const pixel = (selector, property) => page.evaluate(([selector, property]) => {
    const el = selector.split(' >>> ').reduce((root, s) => (root.shadowRoot || root).querySelector(s), document);
    const probe = document.body.appendChild(document.createElement('b'));
    probe.style.accentColor = `color(from ${getComputedStyle(el)[property]} srgb r g b)`;
    const [r, g, b, a = 1] = getComputedStyle(probe).accentColor.match(/-?\d[\d.e-]*/g).map(Number);
    probe.remove();
    return [r, g, b, a].map(v => Math.min(255, Math.max(0, v * 255)));
  }, [selector, property]);
  const role = (name, color) => X.roles[name](X.parseColor(color)).map(v => v * 255);
  async function expectColor(selector, property, want, label = selector) {
    const goal = typeof want === 'string' ? X.parseColor(want)?.map(v => v * 255) || [0, 0, 0, 0] : want;
    let got;
    for (let i = 0; i < 60; i++) {
      got = await pixel(selector, property);
      if (near(got, goal)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail(`${label} ${property}: got ${got}, want ${goal.map(Math.round)}`);
  }
  const surface = c => role('b', c), text = c => role('t', c);
  const isDark = () => expectColor('body', 'backgroundColor', surface('#fff'));
  const isLight = () => expectColor('body', 'backgroundColor', '#ffffff');

  // ---- cascade: the twin wins exactly where the original did
  await open('/');
  await isDark();
  await expectColor('#p', 'color', '#ffffff');
  await add(`<style>
    :root { --bg:#fff; --raw:255 250 240; --hsl:0 0% 96%; --w:1px; --line:#ddd; --edge:1px solid #ddd; --grad:linear-gradient(#fff, #eee) }
    @layer weak { #layer { background:#fff } } @layer strong { #layer { background:#dde } }
    .v { background:var(--bg) } .raw { background:rgb(var(--raw)) } .hsl { background:hsl(var(--hsl) / 1) }
    .edge { border:var(--w) solid var(--line) } .whole { border:var(--edge) } .grad { background:var(--grad) }
    #imp { background:#eee !important } div#imp { background:#fff }
    #brand { background:#1a73e8; color:#fff } #yellow { background:#ffd814; color:#000 }
    #nest { & .in { background:#eee } } @media (min-width:1px) { #media { background:#eee } }
    #bar { height:3px; background:#fff } #divider { height:1px; background:#ddd }
    #tw { background:rgb(255 255 255 / var(--alpha, 1)) } #mix { background:color-mix(in srgb, var(--bg) 100%, transparent) }
    #scope { --bg:#fdd } #scope i { background:var(--bg) } :root { --alias:var(--bg) } #alias { background:var(--alias) }
    #stops { background-image:linear-gradient(to bottom, var(--tw-gradient-stops)) } #stops { --tw-gradient-from:#fff var(--tw-gradient-from-position); --tw-gradient-to:rgb(250 250 250 / 0) var(--tw-gradient-to-position); --tw-gradient-stops:var(--tw-gradient-from), var(--tw-gradient-to) }
    #hover { background:#fff } #hover:hover { background:#ffe }
    #mask { mask-image:linear-gradient(#000,#000); background-color:#333; height:9px }
    #lost { background:linear-gradient(#fff, var(--bg)); background-repeat:no-repeat } #lost2 { border:1px solid var(--line); border-top-width:3px }
    #same { background:#123456 } #same { background:#123 }
    @keyframes tint { from, to { background-color:#eee; opacity:.9 } } #anim { animation:tint 1s infinite }
  </style><div class="v" id="v">v</div><div class="raw" id="raw">r</div><div class="hsl" id="hsl">h</div>
  <div class="edge" id="edge">e</div><div class="whole" id="whole">w</div><div class="grad" id="grad">g</div><div id="layer">l</div>
  <div id="imp">i</div><div id="brand">b</div><div id="yellow">y</div><div id="nest"><i class="in" id="in">n</i></div><div id="media">m</div>
  <div id="hover">h</div><div id="stops" style="--tw-gradient-from-position: ;--tw-gradient-to-position: ">s</div><div id="bar"></div><div id="divider"></div><div id="tw">t</div><div id="mix">m</div><div id="scope"><i id="scoped">s</i></div><div id="alias">a</div><div id="mask"></div><div id="same">s</div><div id="lost">l</div><div id="lost2">l</div><div id="anim">a</div><button id="native">n</button>`);
  // These also prove that the CSS functions and the JavaScript roles agree.
  await expectColor('#v', 'backgroundColor', surface('#fff'));
  await expectColor('#raw', 'backgroundColor', surface('rgb(255, 250, 240)'));
  await expectColor('#hsl', 'backgroundColor', surface('#f5f5f5'));
  await expectColor('#bar', 'backgroundColor', '#ffffff');
  await expectColor('#divider', 'backgroundColor', role('l', '#ddd'));
  await expectColor('#tw', 'backgroundColor', surface('#fff'));
  await expectColor('#mix', 'backgroundColor', surface('#fff'));
  await expectColor('#scoped', 'backgroundColor', surface('#fdd'));
  await expectColor('#alias', 'backgroundColor', surface('#fff'));
  await expectColor('#edge', 'borderTopColor', role('l', '#ddd'));
  await expectColor('#whole', 'borderTopColor', role('l', '#ddd'));
  assert.ok(!(await page.evaluate(() => getComputedStyle(document.querySelector('#grad')).backgroundImage)).includes('255'));
  assert.ok(!(await page.evaluate(() => getComputedStyle(document.querySelector('#lost')).backgroundImage)).includes('255'));
  await expectColor('#lost2', 'borderTopColor', role('l', '#ddd'));
  assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('#stops')).backgroundImage), /^linear-gradient\(rgb\(31, 31, 31\)/);
  await expectColor('#layer', 'backgroundColor', surface('#dde'));
  await expectColor('#imp', 'backgroundColor', surface('#eee'));
  await expectColor('#brand', 'backgroundColor', surface('#1a73e8'));
  await expectColor('#brand', 'color', '#ffffff');
  await expectColor('#yellow', 'backgroundColor', surface('#ffd814'));
  await expectColor('#yellow', 'color', '#ffffff');
  await expectColor('#in', 'backgroundColor', surface('#eee'));
  await expectColor('#media', 'backgroundColor', surface('#eee'));
  await expectColor('#mask', 'backgroundColor', text('#333'));
  await expectColor('#same', 'backgroundColor', '#112233');
  await expectColor('#anim', 'backgroundColor', surface('#eee'));
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#anim')).opacity), '0.9');
  await expectColor('#native', 'color', '#ffffff');
  await page.hover('#hover');
  await expectColor('#hover', 'backgroundColor', surface('#ffe'), 'hovered');
  await page.evaluate(() => document.documentElement.style.setProperty('--bg', '#ff8'));
  await expectColor('#v', 'backgroundColor', surface('#ff8'), 'variable changed from script');
  await expectColor('#alias', 'backgroundColor', surface('#ff8'), 'alias of a changed variable');

  // ---- colors that no stylesheet can override
  await add(`<p id="inline" style="color:#222;background:#fff">i</p><p id="force" style="color:black !important">f</p>
    <table bgcolor="#ffffff" id="table"><tr><td><font color="#000080" id="font">f</font></td></tr></table>
    <svg width="20" height="20"><path id="path" fill="#000" d="M0 0h9v9z"/><path id="plain" d="M0 0h9v9z"/><path id="logo" fill="#e00" d="M0 0h9v9z"/></svg>`);
  await expectColor('#inline', 'color', text('#222'));
  await expectColor('#inline', 'backgroundColor', surface('#fff'));
  await expectColor('#force', 'color', '#ffffff');
  await expectColor('#table', 'backgroundColor', surface('#fff'));
  await expectColor('#font', 'color', text('#000080'));
  await expectColor('#path', 'fill', '#ffffff');
  await expectColor('#plain', 'fill', '#ffffff');
  await expectColor('#logo', 'fill', '#ee0000');
  await page.evaluate(() => { document.querySelector('#inline').style.background = '#eee'; });
  await expectColor('#inline', 'backgroundColor', surface('#eee'), 'inline edit');

  // ---- late files, other origins, icons
  const link = href => page.evaluate(href => {
    const el = document.createElement('link');
    el.rel = 'stylesheet'; el.href = href;
    document.head.append(el);
  }, href);
  await add('<div id="late">l</div><div id="cross">c</div><img id="img" src="/icon.svg"><i id="bg" style="display:block;width:16px;height:16px"></i><style>#bg { background:url(/icon.svg) }</style>');
  await link('/late.css');
  await expectColor('#late', 'backgroundColor', surface('#eee'));
  await page.evaluate(() => document.querySelector('link').remove());
  await expectColor('#late', 'backgroundColor', [0, 0, 0, 0], 'removed link');
  await link('/late.css');
  await expectColor('#late', 'backgroundColor', surface('#eee'), 'link added again');
  await link('https://cdn.test/x.css');
  await expectColor('#cross', 'backgroundColor', surface('#fff'));
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#cross')).backgroundImage), 'url("https://cdn.test/big.png")');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#img')).filter.includes('invert('));
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#bg')).backgroundImage.startsWith('url("data:'));

  // ---- drawings, light images under text, carets (each one was a bug on a real site)
  await add(`<style>
    #light { background:url(/strip.png) 0 -50px repeat-x; height:20px; color:#024 } #dark { background:url(/strip.png) 0 -5px repeat-x; height:20px; color:#fff }
    #foreign { background:url(https://cdn.test/strip.png) 0 -50px repeat-x; height:20px; color:#024 }
    #caret { width:0; border-top:4px solid #fff; border-right:4px solid transparent; border-left:4px solid transparent }
    #tip { width:0; border-bottom:9px solid #eee; border-right:9px solid transparent; border-left:9px solid transparent }
    .badge-css-bg { fill:#fff } .dial-seg { fill:#e6e6e6; stroke:#b1b1b1 }
    :root { --barcelona-brand-highlighted-background:#faea4e }
  </style><div id="light">light</div><div id="dark">dark</div><div id="foreign">foreign</div><div id="caret"></div><div id="tip"></div>
  <svg width="300" height="150"><rect id="paper" width="300" height="150" fill="#ffffff"/><rect id="grid" width="300" height="1" y="9" fill="#cccccc"/><text id="label" y="20" fill="#222222">x</text><path id="series" d="M0 0h9" stroke="#ff7139"/></svg>
  <svg width="20" height="20"><path id="white" fill="#ffffff" d="M0 0h9v9z"/></svg><svg width="90" height="30"><path id="badge" d="M0 0h90v30H0z"/><path id="badge2" fill="#000" d="M0 0h90v30H0z"/><path fill="#fff" d="M9 9h9v9z"/></svg>
  <svg width="90" height="30"><path id="badge-inline" d="M0 0h90v30H0z"/><path style="fill:#fff" d="M9 9h9v9z"/></svg>
  <svg width="90" height="30" fill="none"><g clip-path="url(#c1)"><path class="badge-css-bg" d="M0 0h90v30H0z"/><path id="badge-css-ink" fill="black" stroke="black" d="M9 9h9v9z"/></g><defs><clipPath id="c1"><rect width="90" height="30" fill="white"/></clipPath></defs></svg>
  <svg width="24" height="24" fill="none"><g clip-path="url(#c2)"><path id="clip-icon" fill="black" d="M4 4h16v16H4z"/></g><defs><clipPath id="c2"><rect width="24" height="24" fill="white"/></clipPath></defs></svg>
  <svg width="80" height="40"><path id="dial" class="dial-seg" d="M0 0h40v20H0z"/></svg>
  <svg width="80" height="20"><path id="hl-bg" fill="var(--barcelona-brand-highlighted-background)" d="M0 0h80v20H0z"/></svg><div id="shadowicon"></div>`);
  await expectColor('#caret', 'borderTopColor', '#ffffff');
  await expectColor('#tip', 'borderBottomColor', surface('#eee'));
  await expectColor('#paper', 'fill', surface('#fff'));
  await expectColor('#grid', 'fill', role('p', '#ccc'));
  await expectColor('#label', 'fill', role('p', '#222'));
  await expectColor('#series', 'stroke', '#ff7139');
  await expectColor('#white', 'fill', '#ffffff');
  await expectColor('#badge', 'fill', '#000000');
  await expectColor('#badge2', 'fill', '#000000');
  await expectColor('#badge-inline', 'fill', '#000000');
  await expectColor('#badge-css-ink', 'fill', '#000000');
  await expectColor('#badge-css-ink', 'stroke', '#000000');
  await expectColor('#clip-icon', 'fill', '#ffffff');
  await expectColor('#dial', 'fill', role('p', '#e6e6e6'));
  await expectColor('#dial', 'stroke', role('p', '#b1b1b1'));
  await expectColor('#hl-bg', 'fill', surface('#faea4e'));
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#light')).backgroundImage.startsWith('url("data:'));
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#foreign')).backgroundBlendMode === 'multiply');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#dark')).backgroundImage), 'url("https://fixture.test/strip.png")');
  await page.evaluate(() => { document.querySelector('#shadowicon').attachShadow({ mode: 'open' }).innerHTML = '<img src="/icon.svg?2">'; });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#shadowicon').shadowRoot.querySelector('img')).filter.includes('invert('));

  await add('<img id="logo" src="/logo.svg"><div id="shadowlogo"></div>');
  await page.evaluate(() => { document.querySelector('#shadowlogo').attachShadow({ mode: 'open' }).innerHTML = '<img src="/logo.svg?2">'; });
  await page.waitForFunction(() => [document, document.querySelector('#shadowlogo').shadowRoot].every(root => {
    const id = /#([\w-]+)/.exec(getComputedStyle(root.querySelector('img[src*="logo"]')).filter)?.[1];
    return id && root.getElementById(id);
  }));

  // A rule that shows white parts of a sprite keeps them, and still lightens a dark one that nobody looked at.
  await add(`<style>#field { background-color:#000; border:1px solid #fff } .sym:before { content:""; display:block; width:20px; height:20px; background-size:20px 40px }
    #symdark:before { background-image:url(/symbols.svg) } .symwhite:before { background:url(/symbols.svg) center -20px no-repeat; background-size:20px 40px }</style>
    <input id="field"><div id="symdark" class="sym"></div>${'<div class="sym symwhite"></div>'.repeat(9)}`);
  await expectColor('#field', 'borderTopColor', '#ffffff');
  await page.waitForFunction(() => {
    const image = s => getComputedStyle(document.querySelector(s), '::before').backgroundImage;
    return image('#symdark').startsWith('url("data:') && image('.symwhite').startsWith('url("data:') && image('.symwhite') !== image('#symdark');
  });
  assert.deepEqual(await page.evaluate(() => Promise.all(['#symdark', '.symwhite'].map(async s => {
    const img = new Image(), ctx = new OffscreenCanvas(20, 40).getContext('2d');
    img.src = getComputedStyle(document.querySelector(s), '::before').backgroundImage.slice(5, -2);
    await img.decode();
    ctx.drawImage(img, 0, 0, 20, 40);
    return [10, 30].map(y => ctx.getImageData(10, y, 1, 1).data[0] > 200); // the dark icon, the white one
  }))), [[true, false], [true, true]]);
  assert.equal(await page.evaluate(() => document.querySelector('#adm-keep-vivid').closest('svg').parentNode.localName), 'body');

  // ---- CSSOM edits, constructed sheets, shadow roots
  await add('<style id="s">#a { background:#fff }</style><div id="a">a</div><div id="b">b</div><div id="host"></div><div id="closed"></div>');
  await expectColor('#a', 'backgroundColor', surface('#fff'));
  await page.evaluate(() => {
    const sheet = document.querySelector('#s').sheet;
    sheet.insertRule('#b { background:#eee }', 0);
    sheet.insertRule('#b { color:#333 }', 1);
    sheet.deleteRule(2);
  });
  await expectColor('#a', 'backgroundColor', [0, 0, 0, 0], 'deleted rule');
  await expectColor('#b', 'backgroundColor', surface('#eee'), 'inserted rule');
  await page.evaluate(() => { document.querySelector('#s').sheet.cssRules[0].style.backgroundColor = '#ffc'; });
  await expectColor('#b', 'backgroundColor', surface('#ffc'), 'rule.style edit');
  await page.evaluate(() => { document.querySelector('#s').disabled = true; });
  await expectColor('#b', 'backgroundColor', [0, 0, 0, 0], 'disabled <style>');
  await page.evaluate(() => { document.querySelector('#s').disabled = false; document.querySelector('#s').textContent = '#b { background:#cff }'; });
  await expectColor('#b', 'backgroundColor', surface('#cff'), 'replaced text');
  await page.evaluate(() => {
    window.sheet = new CSSStyleSheet();
    sheet.replaceSync('#a { background:#fef }');
    document.adoptedStyleSheets.push(sheet);
    const root = document.querySelector('#host').attachShadow({ mode: 'open' });
    root.innerHTML = '<style>p { background:#fff; color:#111 }</style><p>open</p>';
    document.querySelector('#closed').attachShadow({ mode: 'closed' }).innerHTML = '<style>p { background:#fff }</style><p>closed</p>';
  });
  await expectColor('#a', 'backgroundColor', surface('#fef'), 'adoptedStyleSheets.push');
  await expectColor('#host >>> p', 'backgroundColor', surface('#fff'), 'shadow root');
  await page.evaluate(() => sheet.replaceSync('#a { background:#eff }'));
  await expectColor('#a', 'backgroundColor', surface('#eff'), 'replaceSync');
  await page.evaluate(() => { document.adoptedStyleSheets = []; });
  await expectColor('#a', 'backgroundColor', [0, 0, 0, 0], 'page dropped every adopted sheet');
  await isDark();
  // Steady edits must not postpone or pile up anything.
  await page.evaluate(() => {
    const s = document.querySelector('#s').sheet;
    let i = 0;
    window.busy = setInterval(() => { s.insertRule(`.x${i++} { color:#111 }`, s.cssRules.length); }, 10);
  });
  await add('<div id="new" style="background:#fff">n</div>');
  await expectColor('#new', 'backgroundColor', surface('#fff'), 'during steady edits');
  await page.evaluate(() => clearInterval(window.busy));

  // ---- frames and document.write
  await add('<iframe src="/child"></iframe>');
  const frameIs = async (index, want) => {
    for (let i = 0; i < 60; i++) {
      const bg = await page.evaluate(i => { const f = frames[i]; return f?.document.body && f.getComputedStyle(f.document.body).backgroundColor; }, index);
      if (bg && (bg !== 'rgb(255, 255, 255)') === want) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail(`frame ${index} should be ${want ? 'dark' : 'light'}`);
  };
  await frameIs(0, true);
  await page.evaluate(html => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    window.rewrite = () => { const d = frame.contentDocument; d.open(); d.write(html); d.close(); };
    rewrite();
  }, HEAD + '<p>written</p>');
  await frameIs(1, true);
  await page.evaluate(() => rewrite());
  await frameIs(1, true);

  // ---- switching off leaves nothing behind
  await page.evaluate(() => { window.kept = document.querySelector('#force').cloneNode(true); document.body.append(kept); });
  await page.waitForFunction(() => kept.style.color.includes('--adm-'));
  await page.evaluate(() => kept.remove());
  await settings({ enabled: false });
  await isLight();
  await page.waitForFunction(() => kept.style.color === 'black'); // even outside the document
  await frameIs(0, false);
  assert.deepEqual(await page.evaluate(() => [document.querySelectorAll('[data-adm], [data-adm-img], [data-adm-paper], [data-adm-badge], #adm-keep-vivid, [style*="--adm-"]').length,
    document.adoptedStyleSheets.length, document.querySelector('#force').getAttribute('style').replace(/\s|;/g, '')]), [0, 0, 'color:black!important']);
  await settings({ enabled: true });
  await isDark();
  await page.evaluate(html => { document.open(); document.write(html); document.close(); }, HEAD + '<p id="p">rewritten</p>');
  await isDark();
  await settings({ disabledSites: ['fixture.test'] });
  await isLight();
  await settings({ disabledSites: null });
  await isDark();

  // ---- pages that are dark already or ask to be left alone
  const status = async want => {
    let got;
    for (let i = 0; i < 60; i++) {
      got = await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ url: 'https://fixture.test/*' });
        return chrome.tabs.sendMessage(tab.id, { type: 'status' }, { frameId: 0 });
      });
      if (got.appearance === want.appearance && got.active === want.active) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.deepEqual(got, want);
  };
  // A hover image is judged by its own position, before anyone hovers, and remembered for the next visit.
  const tab = () => page.evaluate(() => getComputedStyle(document.querySelector('#tab')).backgroundImage.slice(0, 9));
  const remembered = () => worker.evaluate(async () => (await chrome.storage.local.get('adm:images:https://fixture.test'))['adm:images:https://fixture.test']?.some(([, key]) => key.startsWith('a:hover ')));
  await page.mouse.move(600, 500);
  await open('/sprite');
  for (let i = 0; i < 60 && !(await remembered()); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(await tab(), 'url("http');
  await page.hover('#tab');
  assert.equal(await tab(), 'url("data');
  await page.route('https://fixture.test/strip.png', route => route.abort());
  await context.route('https://fixture.test/strip.png', route => route.abort());
  await open('/sprite');
  await isDark();
  await page.hover('#tab');
  assert.equal(await tab(), 'url("data');
  await open('/bare');
  await isDark();
  await open('/banner');
  await new Promise(resolve => setTimeout(resolve, 300)); // the verdict after loading
  await status({ appearance: 1, active: true });
  for (const visit of [1, 2]) {
    await page.goto('https://fixture.test/latedark', { waitUntil: 'commit' });
    await page.waitForFunction(() => document.body?.className === 'x1');
    await status({ appearance: 2, active: false });
  }
  await open('/bare'); // white and without a canvas, on a site that was dark last time
  await isDark();
  await page.goto('https://fixture.test/latedark', { waitUntil: 'commit' });
  await status({ appearance: 2, active: false });
  await page.goto('https://fixture.test/hang', { waitUntil: 'commit' }); // the same, and it never finishes loading
  await isDark();
  for (const path of ['/near', '/hero', '/hero']) {
    await open(path);
    await status({ appearance: 2, active: false });
  }
  await open('/schemes');
  await status({ appearance: 4, active: false });
  await isLight();
  await open('/dark');
  await status({ appearance: 2, active: false });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await status({ appearance: 1, active: true });
  await isDark();
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await status({ appearance: 2, active: false });

  // ---- pictures of closed menus, pictures in style="", frames next to a download that never ends
  await context.unroute('https://fixture.test/strip.png');
  await page.unroute('https://fixture.test/strip.png');
  const dataImage = selector => page.waitForFunction(s => getComputedStyle(document.querySelector(s)).backgroundImage.startsWith('url("data:'), selector);
  await open('/closed');
  await dataImage('#hero');
  await new Promise(resolve => setTimeout(resolve, 300));
  await page.evaluate(() => document.querySelector('#menu').classList.add('open'));
  await page.mouse.click(500, 500);
  await dataImage('#item');
  // The same picture as an icon on one page and under text on another.
  await open('/icononly');
  const answered = () => worker.evaluate(async () => (await chrome.storage.local.get('adm:images:https://fixture.test'))['adm:images:https://fixture.test']?.some(([kind, key]) => kind === 'use' && key.includes('?shared')));
  for (let i = 0; i < 80 && !(await answered()); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(await answered());
  await open('/reuse');
  await dataImage('#reuse');
  await page.goto('https://fixture.test/slow', { waitUntil: 'commit' });
  await frameIs(0, true);

  // ---- a component that leaves the page for a while and comes back
  await open('/');
  await isDark();
  await page.evaluate(async () => {
    const host = document.querySelector('main').appendChild(document.createElement('div'));
    host.id = 'moved';
    host.attachShadow({ mode: 'open' }).innerHTML = '<p style="background:#fff">x</p>';
    await new Promise(resolve => setTimeout(resolve, 100));
    host.remove();
    await new Promise(resolve => setTimeout(resolve, 1300));
    document.querySelector('main').append(host);
    await new Promise(resolve => setTimeout(resolve, 50));
    host.shadowRoot.querySelector('p').style.background = '#1a73e8';
  });
  await expectColor('#moved >>> p', 'backgroundColor', surface('#1a73e8'));

  // ---- malformed inputs, live media and edits while switched off
  await open('/edges');
  await isDark();
  await expectColor('#multi', 'fill', '#fff');
  for (const id of ['upper', 'spaces']) await expectColor('#' + id, 'color', '#fff');
  for (const [id, fg, bg] of [['both', true, true], ['fg', true, false], ['bg', false, true]]) {
    await add(`<i id="${id}" style="color:blue${fg ? '!important' : ''};background:yellow${bg ? '!important' : ''}">link</i>`);
    await expectColor('#' + id, 'color', '#fff');
    await expectColor('#' + id, 'backgroundColor', surface('#ff0'));
  }
  await page.evaluate(() => document.querySelector('#both').style.setProperty('background-color', '#f8f8f8', 'important'));
  await expectColor('#both', 'backgroundColor', surface('#f8f8f8'));
  const luminance = async prop => X.relativeLuminance((await pixel('#both', prop)).map(v => Math.round(v) / 255));
  assert.ok((await luminance('color') + 0.05) / (await luminance('backgroundColor') + 0.05) >= 4.5);
  await expectColor('#edited', 'backgroundColor', surface('#fff'));
  await page.evaluate(() => { document.getElementById('edits').sheet.media.mediaText = 'print'; });
  await expectColor('#edited', 'backgroundColor', [0, 0, 0, 0]);
  await page.evaluate(() => document.getElementById('edits').sheet.media.appendMedium('screen'));
  await expectColor('#edited', 'backgroundColor', surface('#fff'));
  await settings({ enabled: false });
  await isLight();
  assert.equal(await page.evaluate(() => document.getElementById('adm-keep-vivid')?.textContent), 'Site content');
  for (const id of ['both', 'fg', 'bg']) {
    await expectColor('#' + id, 'color', '#00f');
    await expectColor('#' + id, 'backgroundColor', id === 'both' ? '#f8f8f8' : '#ff0');
  }
  await page.evaluate(() => { document.getElementById('edits').sheet.cssRules[0].style.backgroundColor = '#1a73e8'; });
  await settings({ enabled: true });
  await isDark();
  await expectColor('#edited', 'backgroundColor', surface('#1a73e8'));

  // ---- new background images must not wait for another sheet to load
  await add('<div id="lateinline" style="height:20px;color:#024;background:url(/strip.png?inline) 0 -50px repeat-x">Title</div>');
  await dataImage('#lateinline');
  await add('<div hidden style="height:20px;background:url(/strip.png?twice) 0 -50px repeat-x">Hidden</div>');
  await page.waitForTimeout(350);
  await add('<div id="twice" style="height:20px;background:url(/strip.png?twice) 0 -50px repeat-x">Visible</div>');
  await dataImage('#twice');
  const banner = (id, image, text) => `<div id="${id}" style="height:20px;color:black;background:url(/strip.png?${image}) 0 -50px repeat-x">${text}</div>`;
  await add(banner('empty', 'decor', ''));
  await page.waitForTimeout(350);
  await add(banner('title', 'decor', 'Title'));
  await dataImage('#title');
  await add(Array.from({ length: 202 }, (_, i) => banner('row' + (i + 1), 'feed', 'Title')).join(''));
  for (const n of [1, 199, 200, 201, 202]) await dataImage('#row' + n);
  await add(Array.from({ length: 201 }, (_, i) => banner('art' + i, 'footer', i === 200 ? 'Footer' : '')).join(''));
  await dataImage('#art200');
  await add('<div id="byrule">Title</div>');
  await page.evaluate(() => document.querySelector('#edits').sheet.insertRule('#byrule {height:20px;background:url(/strip.png?cssom) 0 -50px repeat-x}', 1));
  await dataImage('#byrule');

  // A delayed decision cannot put wrappers back after switch-off.
  let releaseImage;
  await context.route('https://fixture.test/strip.png?held', route => {
    const send = () => route.fulfill({ contentType: 'image/png', body: files['/strip.png'][1] });
    if (route.request().resourceType() === 'image') return send();
    releaseImage = send;
  });
  await add('<div id="held" style="height:20px;color:red!important;background:url(/strip.png?held) 0 -50px repeat-x">Title</div>');
  for (let i = 0; i < 60 && !releaseImage; i++) await page.waitForTimeout(50);
  assert.ok(releaseImage);
  await settings({ enabled: false });
  await isLight();
  await releaseImage();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.querySelector('#held').matches('[data-adm], [style*="--adm-"]')), false);
  await expectColor('#held', 'color', '#f00');
  await settings({ enabled: true });
  await isDark();
  await dataImage('#held');

  // Identical selectors in separate components can have different visibility.
  await add('<div id="hiddenhost" hidden></div><div id="shownhost"></div>');
  const attachIcon = id => page.evaluate(id => {
    document.getElementById(id).attachShadow({ mode: 'open' }).innerHTML =
      '<style>.arrow{width:16px;height:16px;background:url(/icon.svg?arrow)}</style><div class="arrow"></div>';
  }, id);
  await attachIcon('hiddenhost');
  await page.waitForTimeout(350);
  await attachIcon('shownhost');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#shownhost').shadowRoot.querySelector('.arrow')).backgroundImage.startsWith('url("data:'));

  // ---- an equal rule count can hide a replacement in a constructed sheet
  await add('<div id="card"></div>');
  await page.evaluate(() => {
    window.cardHost = document.querySelector('#card');
    const root = cardHost.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>#local{width:16px;height:16px;background:url(/icon.svg?local)}</style><div id="local"></div><b style="color:black!important">text</b>';
    window.cardSheet = new CSSStyleSheet();
    cardSheet.replaceSync('b {background:#fff}');
    root.adoptedStyleSheets = [cardSheet];
  });
  await expectColor('#card >>> b', 'backgroundColor', surface('#fff'));
  await page.waitForFunction(() => getComputedStyle(cardHost.shadowRoot.querySelector('#local')).backgroundImage.startsWith('url("data:'));
  await page.evaluate(() => { cardSheet.deleteRule(0); cardSheet.insertRule('b {background:#1a73e8}', 0); });
  await expectColor('#card >>> b', 'backgroundColor', surface('#1a73e8'));
  await page.evaluate(() => cardHost.remove());
  await page.waitForFunction(() => cardHost.shadowRoot.adoptedStyleSheets.length === 1);
  await settings({ enabled: false });
  await isLight();
  await page.evaluate(() => document.body.append(cardHost));
  await expectColor('#card >>> b', 'backgroundColor', '#1a73e8');
  await expectColor('#card >>> b', 'color', '#000');
  await settings({ enabled: true });
  await isDark();

  // Removing one owner of a shared sheet must preserve the other owner's copy.
  await add('<div id="outside"></div>');
  await page.evaluate(() => {
    cardSheet.replaceSync('#outside,b{background:white}');
    document.adoptedStyleSheets.push(cardSheet);
  });
  await expectColor('#outside', 'backgroundColor', surface('#fff'));
  await expectColor('#card >>> b', 'backgroundColor', surface('#fff'));
  await page.evaluate(() => cardHost.remove());
  await page.waitForFunction(() => cardHost.shadowRoot.adoptedStyleSheets.length === 1);
  await page.evaluate(() => document.body.append(cardHost));
  await expectColor('#card >>> b', 'backgroundColor', surface('#fff'));
  await page.evaluate(() => { cardSheet.cssRules[0].style.backgroundColor = '#1a73e8'; });
  for (const selector of ['#outside', '#card >>> b']) await expectColor(selector, 'backgroundColor', surface('#1a73e8'));
  await page.evaluate(() => cardSheet.replaceSync('#outside,b{background:#eee}'));
  for (const selector of ['#outside', '#card >>> b']) await expectColor(selector, 'backgroundColor', surface('#eee'));
  // The page can keep either object and change it in a later task.
  await page.evaluate(() => {
    window.savedStyle = cardSheet.cssRules[0].style;
    window.savedSheets = document.adoptedStyleSheets;
  });
  await page.evaluate(() => savedStyle.setProperty('background-color', '#1a73e8'));
  await expectColor('#outside', 'backgroundColor', surface('#1a73e8'));
  await page.evaluate(() => savedStyle.removeProperty('background-color'));
  await expectColor('#outside', 'backgroundColor', [0, 0, 0, 0]);
  await page.evaluate(() => { savedStyle.cssText = 'background:white'; });
  await expectColor('#outside', 'backgroundColor', surface('#fff'));
  await page.evaluate(() => savedSheets.splice(savedSheets.indexOf(cardSheet), 1));
  await expectColor('#outside', 'backgroundColor', [0, 0, 0, 0]);
  await expectColor('#card >>> b', 'backgroundColor', surface('#fff'));
  await page.evaluate(() => {
    window.replacement = new CSSStyleSheet();
    replacement.replaceSync('#outside{background:#1a73e8}');
    savedSheets.push(cardSheet);
  });
  await expectColor('#outside', 'backgroundColor', surface('#fff'));
  await page.evaluate(() => { savedSheets[savedSheets.indexOf(cardSheet)] = replacement; });
  await expectColor('#outside', 'backgroundColor', surface('#1a73e8'));
  await page.evaluate(() => { savedSheets.length = 0; });
  await expectColor('#outside', 'backgroundColor', [0, 0, 0, 0]);
  await isDark();
  assert.ok(await page.evaluate(() => savedSheets === document.adoptedStyleSheets));

  // ---- late page preferences and changes to the background alone
  await add('<section id="holder"><style id="optout">:root{color-scheme:only light}</style></section>');
  await status({ appearance: 4, active: false });
  await page.evaluate(() => { document.querySelector('#optout').firstChild.data = ':root{color-scheme:normal}'; });
  await status({ appearance: 1, active: true });
  await page.evaluate(() => { document.querySelector('#optout').firstChild.data = ':root{color-scheme:only light}'; });
  await status({ appearance: 4, active: false });
  await page.evaluate(() => document.querySelector('#holder').remove());
  await status({ appearance: 1, active: true });
  await page.evaluate(() => {
    window.preference = new CSSStyleSheet();
    preference.replaceSync(':root{color-scheme:only light}');
    document.adoptedStyleSheets.push(preference);
  });
  await status({ appearance: 4, active: false });
  await page.evaluate(() => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== preference); });
  await status({ appearance: 1, active: true });
  await page.evaluate(() => { document.body.style.background = '#111'; });
  await status({ appearance: 2, active: false });
  await page.evaluate(() => { document.body.style.background = '#fff'; });
  await status({ appearance: 1, active: true });
  await isDark();

  // On a repeat visit the remembered opt-out skips early darkening.
  files['/adopt'] = ['text/html', HEAD + '<script>const pref=new CSSStyleSheet();pref.replaceSync(":root{color-scheme:only light}");document.adoptedStyleSheets=[pref]</script>' + '<p>Text</p>'.repeat(100)];
  await open('/adopt');
  await status({ appearance: 4, active: false });
  const rememberedDark = () => worker.evaluate(async () => (await chrome.storage.local.get('adm:origins'))['adm:origins']?.['https://fixture.test'] === false);
  for (let i = 0; i < 60 && !await rememberedDark(); i++) await page.waitForTimeout(50);
  assert.ok(await rememberedDark());
  await open('/adopt');
  await status({ appearance: 4, active: false });
  await page.evaluate(() => { document.adoptedStyleSheets = []; });
  await status({ appearance: 1, active: true });
  await isDark();

  await page.goto('https://fixture.test/slow', { waitUntil: 'domcontentloaded' });
  await isDark();
  await page.evaluate(() => document.head.insertAdjacentHTML('beforeend', '<style>:root{color-scheme:only light}</style>'));
  await status({ appearance: 4, active: false });
  await open('/edges');
  await isDark();
  let excludedDownloads = 0;
  await context.route('https://cdn.test/conditional.css', route => route.fulfill({ contentType: 'text/css',
    body: '@import"excluded.css" supports(unknown-property:yes);@import"enabled.css" supports(display:grid);' }));
  for (const id of ['excluded', 'enabled']) {
    await context.route(`https://cdn.test/${id}.css`, route => {
      if (id === 'excluded') excludedDownloads++;
      return route.fulfill({ contentType: 'text/css', body: `#${id}{background:#1a73e8}` });
    });
  }
  await add('<div id="excluded"></div><div id="enabled"></div>');
  await link('https://cdn.test/conditional.css');
  await expectColor('#enabled', 'backgroundColor', surface('#1a73e8'));
  await expectColor('#excluded', 'backgroundColor', [0, 0, 0, 0]);
  assert.equal(excludedDownloads, 0);

  // ---- only successful, reusable decisions survive a reload
  let white = false, retries = 0;
  await context.route(/\/(?:private|retry)\.svg/, route => {
    const retry = route.request().url().endsWith('/retry.svg');
    if (retry && route.request().resourceType() !== 'image' && retries++ === 0) return route.fulfill({ status: 503 });
    return route.fulfill({ contentType: 'image/svg+xml', body: white && route.request().url().includes('?account') ? ICON.replace('black', 'white') : ICON,
      headers: { 'cache-control': retry ? 'public' : 'private, no-store' } });
  });
  await open('/cache');
  await dataImage('#privatebg');
  await page.waitForFunction(() => document.querySelector('#private').hasAttribute('data-adm-img') && document.querySelector('#adm-keep-vivid'));
  const cachedKeys = () => worker.evaluate(async () => (await chrome.storage.local.get('adm:images:https://fixture.test'))['adm:images:https://fixture.test']?.map(([, key]) => key) || []);
  for (let i = 0; i < 60 && !(await cachedKeys()).some(key => key.endsWith('/icon.svg?cache')); i++) await page.waitForTimeout(50);
  assert.ok((await cachedKeys()).some(key => key.endsWith('/icon.svg?cache')));
  assert.ok(!(await cachedKeys()).some(key => /private\.svg|retry\.svg/.test(key)));
  assert.equal(retries, 1);
  await settings({ enabled: false });
  await isLight();
  assert.equal(await page.evaluate(() => document.querySelectorAll('svg').length), 0);
  await open('/bare');
  await settings({ enabled: true });
  await isDark();
  white = true;
  await open('/cache');
  await dataImage('#privatebg');
  await page.waitForFunction(() => document.querySelector('#retry').hasAttribute('data-adm-img'));
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#private')).filter), 'none');

  // ---- load: none of these may keep the page busy
  const session = await context.newCDPSession(page);
  await session.send('Performance.enable');
  const busy = async () => (await session.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration').value;
  const load = async (name, limit, start) => {
    await page.evaluate(start);
    await new Promise(resolve => setTimeout(resolve, 700));
    const before = await busy();
    await new Promise(resolve => setTimeout(resolve, 1500));
    const percent = Math.round((await busy() - before) / 1.5 * 100);
    await page.evaluate(() => { window.stop = true; });
    await new Promise(resolve => setTimeout(resolve, 60));
    await page.evaluate(() => { window.stop = false; });
    console.log(`  ${name}: ${percent}% of a core`);
    assert.ok(percent < limit, `${name} used ${percent}% of a core`);
  };
  // A variable that is declared by a later sheet: the result must be the same as if it had been there first.
  await open('/');
  const style = (id, css) => page.evaluate(([id, css]) => document.head.append(Object.assign(document.createElement('style'), { id, textContent: css })), [id, css]);
  await add('<p id="lv" class="lv">Late</p><p id="li">Picture</p><p id="lb">Shorthand</p>');
  await style('early', `.lv { --lbl:#1a73e8; background-color:var(--lbl) } #lv { --lbl:var(--later) }
    #li { --pic:var(--later-pic); background-image:var(--pic) } #lb { background:var(--later-mix) }`);
  await style('later', `:root { --later:#fafafa; --later-pic:url(https://cdn.test/a.png); --later-mix:url(https://cdn.test/a.png) #fafafa }`);
  await expectColor('#lv', 'backgroundColor', surface('#fafafa'), 'late variable');
  await expectColor('#lb', 'backgroundColor', surface('#fafafa'), 'late shorthand');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#li')).backgroundImage), 'url("https://cdn.test/a.png")', 'late picture');

  // The same with CSS-in-JS, which inserts rules one by one.
  await open('/');
  await style('js', '');
  await add('<p id="ins" class="ins">Inserted</p>');
  for (const css of ['.ins { --tone:#1a73e8; background-color:var(--tone) }', '#ins { --tone:var(--inserted) }', ':root { --inserted:#fafafa }'])
    await page.evaluate(css => { const { sheet } = document.querySelector('#js'); sheet.insertRule(css, sheet.cssRules.length); }, css);
  await expectColor('#ins', 'backgroundColor', surface('#fafafa'), 'late variable by insertRule');

  // A script changes a rule while the text of its sheet is still on the way: the change must survive.
  await open('/');
  await add('<p id="gap">Gap</p>');
  await page.evaluate(() => new Promise(done => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/gap.css', onload: () => { queueMicrotask(() => {
      const { style } = link.sheet.cssRules[0];
      style.background = ''; style.backgroundColor = '#1a73e8';
      done();
    }); } });
    document.head.append(link);
  }));
  await page.waitForTimeout(400);
  await expectColor('#gap', 'backgroundColor', surface('#1a73e8'), 'edit during the download');

  // Equal rules in several sheets: only the last is kept in the twins, and an earlier one returns when it is needed.
  await open('/');
  const RULE = '.rep { background-color:#fafafa }';
  await page.evaluate(rule => {
    for (const [id, css] of [['r1', rule], ['r2', '.rep { background-color:#1a73e8 }'], ['r3', rule]]) document.head.append(Object.assign(document.createElement('style'), { id, textContent: css }));
  }, RULE);
  await add('<p id="rep" class="rep">Repeated</p>');
  const sheet = (id, fn) => page.evaluate(([id, fn]) => { const s = document.getElementById(id); (0, eval)(fn)(s); }, [id, String(fn)]);
  await expectColor('#rep', 'backgroundColor', surface('#fafafa'), 'the last repeat wins');
  await sheet('r3', s => s.sheet.deleteRule(0));
  await expectColor('#rep', 'backgroundColor', surface('#1a73e8'), 'repeat deleted through CSSOM');
  await sheet('r2', s => s.remove());
  await expectColor('#rep', 'backgroundColor', surface('#fafafa'), 'hidden rule returns');
  await sheet('r3', s => s.sheet.insertRule('.rep { background-color:#fafafa }', 0));
  await sheet('r3', s => { s.sheet.cssRules[0].style.color = '#111'; });
  await sheet('r1', s => s.after(Object.assign(document.createElement('style'), { id: 'r4', textContent: s.textContent })));
  await sheet('r3', s => s.remove());
  await sheet('r4', s => s.remove());
  await expectColor('#rep', 'backgroundColor', surface('#fafafa'), 'only the first sheet is left');

  await page.goto('https://fixture.test/big');
  await expectColor('#five', 'backgroundColor', surface('#fafafa'));
  await load('reading a rule every frame', 25, () => {
    const rule = document.querySelector('#big').sheet.cssRules[5];
    (function frame() { window.seen = rule.style.color; if (!window.stop) requestAnimationFrame(frame); })();
  });
  await load('moving something through its rule every frame', 40, () => {
    const rule = document.querySelector('#big').sheet.cssRules[5];
    let i = 0;
    (function frame() { rule.style.transform = `translateX(${i++ % 50}px)`; if (!window.stop) requestAnimationFrame(frame); })();
  });
  await page.evaluate(() => { document.querySelector('#big').sheet.cssRules[5].style.backgroundColor = '#1a73e8'; });
  await expectColor('#five', 'backgroundColor', surface('#1a73e8'), 'single updated rule');
  await load('adding a rule to a constructed sheet every frame', 40, () => {
    const big = new CSSStyleSheet(), small = new CSSStyleSheet();
    big.replaceSync(Array.from({ length: 6000 }, (_, i) => `.d${i} { color:#333; background:#fafafa }`).join(''));
    document.adoptedStyleSheets = [big, small];
    let i = 0;
    (function frame() { small.insertRule(`.n${i++} { color:#111 }`, small.cssRules.length); if (!window.stop) requestAnimationFrame(frame); })();
  });
  await load('3,500 inline colors', 25, () => {
    document.querySelector('main').innerHTML = Array.from({ length: 3500 }, (_, i) =>
      `<i id="i${i}" style="background:rgb(${200 + i % 50},${180 + (i / 50 | 0) % 70},${255 - i % 7})">x</i>`).join('');
  });
  await expectColor('#i3499', 'backgroundColor', surface(`rgb(${200 + 3499 % 50}, ${180 + 69}, ${255 - 3499 % 7})`));

  // ---- bright backdrop <canvas> keeps its container's text in authored colors; transparent canvas does not; SVG <text> lightens hued dark fills
  await open('/');
  await add(`<style>
    .hero-box { position:relative; width:400px; height:240px; color:#280016 }
    .hero-box canvas { position:absolute; inset:0; width:100%; height:100% }
    .hero-box h1 { position:relative; color:#280016 }
  </style>
  <section id="light-hero" class="hero-box"><canvas id="gl-canvas" width="400" height="240"></canvas><h1 id="hero-title">Hero</h1></section>
  <section id="trans-hero" class="hero-box"><canvas id="clear-canvas" width="400" height="240"></canvas><h1 id="trans-title">Overlay</h1></section>
  <svg width="100" height="40"><text id="svg-hued-text" fill="#4d0f31" y="20">Label</text><path id="svg-hued-path" fill="#4d0f31" d="M0 0h10v10z"/></svg>`);
  await page.evaluate(() => {
    const gl = document.getElementById('gl-canvas').getContext('webgl2') || document.getElementById('gl-canvas').getContext('webgl');
    if (gl) { gl.clearColor(0.98, 0.97, 0.96, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
    const ctx2d = document.getElementById('clear-canvas').getContext('2d');
    ctx2d.clearRect(0, 0, 400, 240);
  });
  await expectColor('#hero-title', 'color', '#280016', 'bright WebGL canvas keeps authored dark text');
  await expectColor('#trans-title', 'color', text('#280016'), 'transparent 2D canvas stays dark-mode light text');
  await expectColor('#svg-hued-text', 'fill', text('#4d0f31'), 'SVG text lightens dark hued fill');
  await expectColor('#svg-hued-path', 'fill', '#4d0f31', 'SVG path keeps dark hued brand fill');
  // Toggling off and back on must preserve the bright canvas light zone even without a new clearColor call.
  await settings({ enabled: false });
  await isLight();
  await settings({ enabled: true });
  await isDark();
  await expectColor('#hero-title', 'color', '#280016', 'bright WebGL canvas survives off/on toggle');

  // Wide monochrome SVG <img> (e.g. banners/dividers > 260px) is inverted like Safari, unlike large raster images.
  await add('<img id="wide-svg" src="/icon.svg" style="width:400px;height:60px">');
  await page.waitForFunction(() => document.querySelector('#wide-svg')?.getAttribute('data-adm-img') === 'neutral');

  assert.deepEqual(errors, []);
  console.log('Chromium passed: cascade, variables, inline and attribute colors, late and foreign files, icons, CSSOM, shadow roots, frames, switching, opt-outs and load');
} finally {
  await context.close();
}
