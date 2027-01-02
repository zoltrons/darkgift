// Lifecycle: decides whether the page should be dark, keeps each root's twin sheets in step with its own
// sheets, and handles the two color sources no stylesheet rule can reach: style="" and color attributes.
(function run() {
  'use strict';
  if (window.__admLoaded) return;
  window.__admLoaded = true;

  const X = globalThis.ADMColor, E = globalThis.ADMEstimator, S = globalThis.ADMSheets, I = globalThis.ADMImages;
  const { Light, Dark, Unknown } = E.Appearance;
  const doc = document, html = doc.documentElement;
  const isSubframe = window !== top;
  const osDark = matchMedia('(prefers-color-scheme: dark)');
  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

  // Human-verification widgets compare themselves with what they drew. Leave them exactly as they are.
  const isChallenge = isSubframe && (/(?:^|\.)(?:challenges\.cloudflare|hcaptcha)\.com$/.test(location.hostname) || /^\/recaptcha\//.test(location.pathname));

  let settings = ADMSettings(), settingsReady = false;
  let appearance = null, active = false, stopped = false;

  // Top frame checks the full user policy (enabled, disabledSites, mode/osDark).
  // Subframes follow the top frame's decision, checking only extension enabled + own host opt-out.
  const wantDark = () => !stopped && !isChallenge && settings.enabled && !settings.disabledSites.includes(location.hostname)
    && (isSubframe || settings.mode === 'always' || osDark.matches);

  // ------------------------------------------------------------------ our own sheets
  const MARK = 'data-adm';
  const makeSheet = (css) => { const sheet = new CSSStyleSheet(); sheet.replaceSync(css); sheet.media.mediaText = 'not print'; return sheet; };
  // Created on activation: most frames, and every page while the extension is off, never need them.
  let paperSheet, hintSheet, inlineSheet, noTransitions, own = [];
  const ours = new WeakSet();
  const PAPER = `background-color: ${X.serialize(X.roles.b([1, 1, 1, 1]))}`;
  function makeSheets() {
    // color-scheme makes Blink itself darken the canvas, default text, links, form controls and scrollbars.
    const baseSheet = makeSheet(`:root { color-scheme: dark !important; ${X.ROLE_VARS} }
    :where(:root) { fill: #fff; }
    :where([data-adm-badge]:not([data-adm-paper], [fill])) { fill: #000; }
    :where([data-adm-light]) { color-scheme: light; color: CanvasText; fill: #000; }
    ::placeholder { color: #a0a0a0; }
    :where([${I.ATTR}="1"]) { filter: invert(1); }
    :where([${I.ATTR}="2"]) { filter: invert(1) hue-rotate(180deg); }
    :where([${I.ATTR}="neutral"]) { filter: invert(1) hue-rotate(180deg) contrast(0.7857) brightness(1.12); }
    :where([${I.ATTR}="vivid"]) { filter: url(#${I.FILTER_ID}); }`);
    hintSheet = makeSheet(''); inlineSheet = makeSheet('');
    noTransitions = makeSheet('*, *::before, *::after { transition-property: none !important; }');
    // A page without a background of its own is white paper, which must match its white boxes. Blink's dark canvas
    // is darker. The rule sits on <body> because one on <html> would stop the page's body background from spreading.
    paperSheet = makeSheet(isSubframe ? '' : `:where(body) { ${PAPER}; }`);
    own = [baseSheet, paperSheet, hintSheet, inlineSheet];
    for (const sheet of [...own, noTransitions]) ours.add(sheet);
  }

  const twins = S.create({
    roots: () => roots.keys(),
    fetchCss: async (url) => (await send({ type: 'css', url }))?.text,
    onStale: () => { for (const root of roots.keys()) queueSync(root); },
    onCandidate: queueIcons,
    restyle: (el) => { if (active && roots.has(el.getRootNode())) markInline(el); },
  });
  const images = I.create({
    doc, isActive: () => active,
    known: (url) => saved.get('img ' + url)?.[2],
    learned: (url, type) => { if (/^https?:/.test(url) && url.length < 500) remember('img', url, type); },
    rootsFor: (key) => {
      const matches = new Set();
      for (const ref of twins.usersOf(key)) {
        const source = ref.deref();
        if (source) for (const root of owners(source)) matches.add(root);
      }
      return matches;
    },
  });

  // Pictures of closed menus and other tabs are looked at when the visitor may have opened them.
  let lookTimer = 0, nextLook = 0;
  const lookAgain = () => {
    if (!active || lookTimer || !images.hidden.size) return;
    lookTimer = setTimeout(() => {
      lookTimer = 0;
      if (!active) return;
      nextLook = Date.now() + 1000;
      images.inspect(images.hidden, onVerdict);
    }, Math.max(100, nextLook - Date.now()));
  };
  for (const type of ['click', 'pointerover', 'keyup']) doc.addEventListener(type, lookAgain, { capture: true, passive: true });

  // ------------------------------------------------------------------ keeping roots in step
  const roots = new Map(); // Document or ShadowRoot -> MutationObserver
  const held = new WeakMap(); // root -> its sources and twins, so their wrappers outlive a garbage collection
  const pageSheets = (root) => root.adoptedStyleSheets.filter((s) => !ours.has(s));
  const owners = (source) => source.ownerNode ? [source.ownerNode.getRootNode()]
    : [...roots.keys()].filter((root) => held.get(root)?.[0].includes(source));

  function sync(root) {
    const adopted = pageSheets(root), sources = [...root.styleSheets, ...adopted], mine = [], local = [];
    for (const source of sources) {
      if (source.disabled || source.media.mediaText === 'print') continue;
      const twin = twins.twinOf(source);
      if (!twin) continue;
      ours.add(twin); mine.push(twin);
      if (source.ownerNode) local.push(twin); // an adopted sheet may be shared with roots that have other sheets
    }
    for (const source of sources) twins.catchUp(source);
    twins.hideRepeats(local);
    const next = [...adopted, ...own, ...mine], current = root.adoptedStyleSheets;
    if (next.length !== current.length || next.some((s, i) => s !== current[i])) root.adoptedStyleSheets = next;
    // A new component can display an icon we only saw in a hidden one.
    if (root !== doc && sources.length > (held.get(root)?.[0].length || 0)) lookAgain();
    held.set(root, [sources, mine]);
    if (root === doc && doc.readyState !== 'loading' && S.facts.schemes.size) recheckScheme();
    markCssBadges(root);
    if (twins.candidates.size) queueIcons();
  }

  const stale = new Set();
  function queueSync(root) {
    if (!active) return;
    if (!stale.size) queueMicrotask(() => {
      const list = [...stale];
      stale.clear();
      for (const r of list) if (active && roots.has(r)) sync(r);
    });
    stale.add(root);
  }

  let iconTimer = 0;
  function queueIcons(key) {
    if (key && images.hidden.has(key)) return lookAgain();
    // Boxes are only meaningful once the page has laid out. After a first visit little is left to find out.
    if (!active || iconTimer || doc.readyState === 'loading') return;
    const later = visitedBefore ? (fn) => requestIdleCallback(fn, { timeout: 2000 }) : (fn) => setTimeout(fn, 50);
    iconTimer = later(() => {
      iconTimer = 0;
      if (!active) return;
      images.inspect(twins.candidates, onVerdict);
      if (twins.candidates.size) queueIcons();
    });
  }

  // What was learned about this site's images, so that the next visit starts with it.
  const IMAGES_KEY = `adm:images:${location.origin}`, MAX_COPY = 64 * 1024, MAX_SAVED = 256 * 1024;
  const saved = new Map(); // kind + key -> [kind, key, copy]
  let savedSize = 0;
  const today = Math.floor(Date.now() / 864e5), MAX_AGE = 7; // days until everything is looked at again
  let visitedBefore = false, rebuildTimer = 0, rebuiltOnce = false, saveTimer = 0, savedDay = today;
  function onVerdict(kind, key, copy, keep) {
    if (kind !== 'use' && twins.learn(kind, key, copy) && !rebuildTimer) rebuildTimer = setTimeout(() => { rebuildTimer = 0; rebuiltOnce = true; for (const root of roots.keys()) queueSync(root); }, rebuiltOnce ? 250 : 30);
    if (!keep || key.length > 4000 || copy?.length > MAX_COPY) return remember(kind, key, null);
    remember(kind, key, copy ?? 'no');
  }
  function forgetSaved(id) {
    const [, key, copy] = saved.get(id);
    savedSize -= key.length + copy.length + 20;
    saved.delete(id);
  }
  function remember(kind, key, copy, restoring = false) {
    const id = kind + ' ' + key, old = saved.get(id);
    if (old ? old[2] === copy : copy === null) return;
    if (old) forgetSaved(id);
    if (copy !== null) {
      saved.set(id, [kind, key, copy]);
      savedSize += key.length + copy.length + 20;
      while (saved.size > 900 || savedSize > MAX_SAVED) forgetSaved(saved.keys().next().value);
    }
    if (restoring || isSubframe || chrome.extension?.inIncognitoContext) return;
    save(1000);
  }
  function save(delay) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      send({ type: 'remember-images', list: [['day', '', String(savedDay)], ...saved.values()] });
    }, delay);
  }
  function recallImages(list) {
    if (!Array.isArray(list)) return;
    visitedBefore = true;
    savedDay = +list.find(([kind]) => kind === 'day')?.[2] || 0;
    const fresh = today - savedDay < MAX_AGE;
    if (!fresh) { savedDay = today; save(2000); } // the new date counts even if every answer stays the same
    for (const [kind, key, copy] of list) {
      if (kind === 'day' || (!fresh && (kind === 'img' || kind === 'use' || copy === 'no'))) continue;
      if (kind === 'use') {
        // A copy can be too large to save or have been evicted before its marker.
        const target = copy === 'sprite' ? key : key.slice(key.lastIndexOf(' ') + 1);
        if (copy !== 'no' && !saved.get('icon ' + target)?.[2].startsWith('data:')) continue;
        twins.settle(key);
      } else if (kind === 'img') {
        if (!/^(?:[012]|neutral|vivid)$/.test(copy)) continue;
      } else {
        if (copy !== 'no' && !/^(?:data:image\/svg\+xml;base64,[\w+/=]+)?$/.test(copy)) continue;
        if (fresh && kind === 'bright') twins.settle(key);
        if (copy !== 'no') twins.learn(kind, key, copy);
      }
      remember(kind, key, copy, true);
    }
  }

  function addRoot(root) {
    if (roots.has(root)) return;
    const observer = new MutationObserver((records) => onMutations(root, records));
    observer.observe(root, {
      subtree: true, childList: true,
      attributeFilter: ['style', 'media', 'href', 'rel', 'disabled', ...HINTS.keys()],
    });
    roots.set(root, observer);
    root.addEventListener('load', onResource, true); // load events stay inside their shadow root
    scan(root, root);
    sync(root);
    findShadows(root);
  }

  // ------------------------------------------------------------------ style="" and presentation attributes
  // Attribute -> the CSS property it sets and that property's role.
  const HINTS = new Map([['bgcolor', ['background-color', 'b']], ['fill', ['fill', 'f']], ['stroke', ['stroke', 'f']],
    ['color', ['color', 't']], ['text', ['color', 't']]]);
  const HINT_SELECTOR = [...HINTS.keys()].map((name) => `[${name}]`).join();
  const INLINE_COLOR = /color|background|border|outline|fill|stroke|shadow|blend|--/i;
  const seenHints = new Set();
  const inlineIds = new Map(); // declarations -> id

  // A chart often paints its own white background with a <rect>. Its grays then belong together.
  const PAPER_MARK = 'data-adm-paper', BADGE_MARK = 'data-adm-badge', LIGHT_MARK = 'data-adm-light';
  const NOT_LIGHT = `:not([${LIGHT_MARK}], [${LIGHT_MARK}] *)`;
  const NON_RENDER = 'defs, clipPath, mask, pattern, symbol';
  const appliedWhiteFills = new WeakMap();
  function markCssBadges(root, force = false) {
    if (!S.facts.whiteFills.size) return;
    let done = appliedWhiteFills.get(root);
    if (!done) appliedWhiteFills.set(root, done = new Set());
    for (const selector of S.facts.whiteFills) {
      if (!force && done.has(selector)) continue;
      done.add(selector);
      try {
        for (const el of root.querySelectorAll(selector)) {
          if (el.ownerSVGElement && !el.closest(NON_RENDER)) el.ownerSVGElement.setAttribute(BADGE_MARK, '');
        }
      } catch {}
    }
  }
  function markPaper(rect) {
    const svg = rect.ownerSVGElement, color = X.parseColor(rect.getAttribute('fill'));
    if (!svg || svg.hasAttribute(PAPER_MARK) || rect.closest(NON_RENDER) || !color || color[3] < 1 || X.relativeLuminance(color) < 0.7) return;
    const view = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
    const covers = (name, i) => {
      const size = rect.getAttribute(name) || '';
      return size === '100%' || parseFloat(size) >= 0.9 * (view?.[i] || parseFloat(svg.getAttribute(name)) || 100);
    };
    if (covers('width', 2) && covers('height', 3)) svg.setAttribute(PAPER_MARK, '');
  }

  // shortcut: one rule per attribute value, about 1 s for 3,000 different bgcolor values; mark elements like
  // markInline() does if a real page gets there.
  function addHints(el) {
    if (el.localName === 'rect') markPaper(el);
    // White shapes next to black or unpainted ones: a badge with its own background. Leave its colors alone.
    if (el.ownerSVGElement && S.isWhite(el.getAttribute('fill')) && !el.closest(NON_RENDER)) el.ownerSVGElement.setAttribute(BADGE_MARK, '');
    for (const [name, [prop, role]] of HINTS) {
      const value = el.getAttribute(name);
      if (!value || value.length > 120 || seenHints.has(name + value) || !/^[\w#(),.%\s-]+$/.test(value)) continue;
      seenHints.add(name + value);
      const effectiveRole = role === 'f' && S.isBgVar(value.trim()) ? 'b' : role;
      const dark = S.convert(effectiveRole, value.trim());
      // :where() keeps these as weak as the attribute itself.
      const parsed = X.parseColor(value.trim()), same = parsed && X.serialize(parsed);
      const rule = (selector, color) => { if (color !== value && color !== same && CSS.supports(prop, color)) hintSheet.insertRule(`:where(${selector}) { ${prop}: ${color}; }`, hintSheet.cssRules.length); };
      const selector = `[${name}="${CSS.escape(value)}"]`;
      rule(selector + (effectiveRole === 'f' ? `:not([${BADGE_MARK}] *, [${LIGHT_MARK}], [${LIGHT_MARK}] *)` : NOT_LIGHT), dark);
      if (role === 'f' && parsed) rule(`[${PAPER_MARK}] ${selector}${NOT_LIGHT}`, S.convert('p', value.trim()));
      if (name === 'fill' && effectiveRole === 'f') {
        const textDark = S.convert('t', value.trim());
        if (textDark !== dark) rule(`:is(text, tspan)${selector}:not([${BADGE_MARK}] *, [${LIGHT_MARK}], [${LIGHT_MARK}] *)`, textDark);
      }
    }
  }

  function markInline(el) {
    if (!el.style) return; // an element of some other XML language
    if (el.closest(`[${LIGHT_MARK}]`)) return setMark(el, null);
    const raw = el.getAttribute('style');
    if (el.ownerSVGElement && raw && S.isWhite(el.style.fill) && !el.closest(NON_RENDER)) el.ownerSVGElement.setAttribute(BADGE_MARK, '');
    const css = raw && INLINE_COLOR.test(raw) ? S.declarations(el.style, raw.includes('url(') ? twins.inlineBuild(el) : null, true) : '';
    if (raw?.includes('!') && INLINE_COLOR.test(raw)) wrapImportant(el);
    if (!css) return setMark(el, null);
    let id = inlineIds.get(css);
    if (!id) {
      if (inlineIds.size >= inlineLimit) dropOldInline();
      inlineIds.set(css, id = inlineIds.size.toString(36));
      inlineSheet.insertRule(`:where([${MARK}-c${id}]) { ${css} }`, inlineSheet.cssRules.length);
    }
    setMark(el, id);
  }

  // data-adm="7" is for our own bookkeeping, data-adm-c7 is what the rule selects: Blink looks attributes up by name,
  // while it would try every [data-adm="..."] rule on every marked element.
  function setMark(el, id) {
    const old = el.getAttribute(MARK);
    if (old === id) return;
    if (old !== null) el.removeAttribute(`${MARK}-c${old}`);
    if (id === null) return el.removeAttribute(MARK);
    el.setAttribute(MARK, id);
    el.setAttribute(`${MARK}-c${id}`, '');
  }

  // Colors animated from script leave a rule behind each time. Start over with the live ones once in a while.
  let inlineLimit = 3000, inlineReset = 0;
  function dropOldInline() {
    inlineReset ||= requestIdleCallback(() => {
      inlineReset = 0;
      if (!active) return;
      inlineLimit = Infinity; // while the page is read again
      inlineIds.clear();
      inlineSheet.replaceSync('');
      for (const root of roots.keys()) scan(root, root);
      inlineLimit = Math.max(3000, inlineIds.size * 2);
    });
  }

  // No stylesheet can beat an inline !important, so the value itself is wrapped, and unwrapped when switching off.
  // Some elements may be out of the document when the extension is switched off, so a search there would miss them.
  const wrapped = new Set(); // WeakRefs
  let isWrapped = new WeakSet();
  function wrapImportant(el) {
    if (el.isContentEditable) return; // the wrapper would end up in the user's document
    for (const [prop, role] of [['color', 't'], ['background-color', 'b']]) {
      const value = el.style.getPropertyValue(prop);
      if (!value || el.style.getPropertyPriority(prop) !== 'important') continue;
      const dark = S.convert(role, value);
      // The inline fallback preserves the original while its sheet supplies the contrast-corrected pair.
      if (dark !== value) el.style.setProperty(prop, `var(--adm-inline-${prop}, ${value})`, 'important');
      else if (X.authoredCss(value) === null) continue; // a clone arrives already wrapped
      if (!isWrapped.has(el)) { isWrapped.add(el); wrapped.add(new WeakRef(el)); }
    }
  }
  function unwrapImportant(el) {
    for (const prop of ['color', 'background-color']) {
      const value = X.authoredCss(el.style.getPropertyValue(prop));
      if (value) el.style.setProperty(prop, value, 'important');
    }
  }

  const shadowOf = (el) => el.shadowRoot || (el.localName.includes('-') && el instanceof HTMLElement
    ? chrome.dom?.openOrClosedShadowRoot?.(el) : null);

  // One pass over new nodes for everything that no stylesheet rule can reach. Returns whether it met a stylesheet.
  const SCAN = `style, link, img, input[type=image], [style], [${MARK}], ${HINT_SELECTOR}`;
  let shadowsBefore = false; // attachShadow() ran on an element outside the document
  function scan(node, root) {
    let styles = false;
    const visit = (el) => {
      const name = el.localName;
      if (name === 'style' || name === 'link') { styles = true; watchStyle(root, el); return; }
      if (name === 'img' || name === 'input') images.check(el);
      else addHints(el);
      if (el.hasAttribute('style') || el.hasAttribute(MARK)) markInline(el);
    };
    if (node.nodeType === 1 && node.matches(SCAN)) visit(node);
    if (node.firstElementChild) for (const el of node.querySelectorAll(SCAN)) visit(el);
    return styles;
  }
  function findShadows(node) {
    const visit = (el) => { const shadow = shadowOf(el); if (shadow) addRoot(shadow); };
    if (node.nodeType === 1) visit(node);
    for (const el of node.querySelectorAll('*')) visit(el);
  }

  const isStyle = (el) => el.localName === 'style' || el.localName === 'link';
  const containsStyle = (node) => isStyle(node) || (node.firstElementChild && node.querySelector('style, link'));
  function onMutations(root, records) {
    let styles = false, removed = false;
    const added = new Set();
    for (const r of records) {
      if (r.type === 'characterData') { styles = true; continue; }
      if (r.type === 'attributes') {
        if (isStyle(r.target)) styles = true;
        else if (r.attributeName === 'style') markInline(r.target);
        else addHints(r.target);
        continue;
      }
      if (r.target.localName === 'style') styles = true;
      for (const n of r.removedNodes) if (n.nodeType === 1) { removed = true; if (containsStyle(n)) styles = true; }
      for (const n of r.addedNodes) if (n.nodeType === 1) added.add(n);
    }
    let hasSvg = false;
    for (const n of added) {
      if (!n.isConnected || added.has(n.parentNode)) continue; // the parser reports parent and child apart
      if (scan(n, root)) styles = true;
      if (!hasSvg && S.facts.whiteFills.size && (n.localName === 'svg' || n.ownerSVGElement || n.querySelector?.('svg'))) hasSvg = true;
      if (shadowsBefore) findShadows(n);
    }
    if (hasSvg && active) markCssBadges(root, true);
    if (styles && active) sync(root); // before the next paint
    if (removed && roots.size > 1) queuePrune();
  }

  function watchStyle(root, el) {
    // Some CSS-in-JS libraries append to the text node of one <style>.
    if (el.localName === 'style') roots.get(root)?.observe(el, { characterData: true, subtree: true, childList: true });
    // A stylesheet from another origin has to be fetched again to be read; start while it is still loading.
    else if (/\bstylesheet\b/i.test(el.rel) && !el.crossOrigin && URL.canParse(el.href) && new URL(el.href).origin !== location.origin) twins.prefetch(el.href);
  }

  let pruneTimer = 0;
  function queuePrune() {
    pruneTimer ||= setTimeout(() => {
      pruneTimer = 0;
      const retained = new Set();
      for (const root of roots.keys()) {
        if (root === doc || root.host.isConnected) for (const sheet of pageSheets(root)) retained.add(sheet);
      }
      for (const [root, observer] of roots) {
        if (root !== doc && !root.host.isConnected) {
          releaseRoot(root, observer, retained);
          shadowsBefore = true; // it may come back
        }
      }
    }, 1000);
  }

  function onResource({ target }) {
    if (!active) return;
    if (target.localName === 'link') queueSync(target.getRootNode());
    else if (target.localName === 'img' || target.localName === 'input') images.check(target);
  }

  // ------------------------------------------------------------------ reports from page-hook.js
  // detail: an edit ("i3" inserted, "d3" deleted, "u3" updated), then "@n" for the nth adopted sheet of the document.
  doc.addEventListener('__adm_css', (e) => {
    if (!active) return recheckScheme();
    const el = e.composedPath()[0], [, op, index, adopted] = /^(?:([idu])(\d+))?(?:@(\d+))?/.exec(String(e.detail || ''));
    const source = el !== doc ? el.sheet : adopted ? doc.adoptedStyleSheets[adopted] : null;
    if (source) {
      if (ours.has(source)) return;
      if (op && twins.mirror(source, op, +index)) {
        if (S.facts.schemes.size) recheckScheme();
        return;
      }
      twins.forget(source);
      for (const root of owners(source)) queueSync(root);
      return;
    }
    if (el !== doc) return;
    // A constructed sheet of some shadow root. With "#" its rule count changed, which sync() sees by itself.
    for (const root of roots.keys()) {
      if (e.detail !== '#') for (const s of pageSheets(root)) twins.forget(s);
      queueSync(root);
    }
  });
  doc.addEventListener('__adm_adopted', (e) => {
    const el = e.composedPath()[0];
    if (!active && el === doc) return recheckScheme();
    const root = el === doc ? doc : hostShadow(el);
    if (root) queueSync(root);
  });
  // A full-bleed bright <canvas> stays light; keep text in its container in authored colors.
  const lightCanvases = new WeakSet();
  let canvasHosts = new WeakMap();
  function findCanvasHost(canvas) {
    const cr = canvas.getBoundingClientRect();
    if (cr.width < 200 || cr.height < 150) return null;
    let el = canvas.parentElement;
    while (el && el !== doc.body && el !== html && el.localName !== 'main') {
      const r = el.getBoundingClientRect();
      if (r.width > cr.width * 1.25 || r.height > cr.height * 1.25) return null;
      if (cr.width >= r.width * 0.8 && cr.height >= r.height * 0.8 && /\S/.test(el.textContent)) return el;
      el = el.parentElement;
    }
    return null;
  }
  function onCanvasLight(canvas, isLight) {
    if (!isLight) {
      lightCanvases.delete(canvas);
      const old = canvasHosts.get(canvas);
      if (old) {
        old.removeAttribute(LIGHT_MARK);
        canvasHosts.delete(canvas);
        if (active && old.isConnected) scan(old, old.getRootNode());
      }
      return;
    }
    lightCanvases.add(canvas);
    if (!active) return;
    const attach = () => {
      if (!active || !canvas.isConnected || !lightCanvases.has(canvas)) return;
      const host = findCanvasHost(canvas);
      if (!host) return false;
      canvasHosts.set(canvas, host);
      if (!host.hasAttribute(LIGHT_MARK)) {
        host.setAttribute(LIGHT_MARK, '');
        for (const el of host.querySelectorAll(`[${MARK}]`)) setMark(el, null);
        for (const el of host.querySelectorAll(`[${I.ATTR}]`)) el.removeAttribute(I.ATTR);
        if (host.hasAttribute(MARK)) setMark(host, null);
        if (twins.setLightZone(true)) for (const root of roots.keys()) queueSync(root);
      }
      return true;
    };
    if (!attach()) requestAnimationFrame(() => { if (!attach()) setTimeout(attach, 400); });
  }
  function checkCanvases() {
    if (!active) return;
    let scratch = null;
    for (const canvas of doc.querySelectorAll('canvas')) {
      if (lightCanvases.has(canvas)) { onCanvasLight(canvas, true); continue; }
      if (!canvas.width || !canvas.height || !findCanvasHost(canvas)) continue;
      try {
        if (!scratch) {
          scratch = doc.createElement('canvas').getContext('2d', { willReadFrequently: true });
          scratch.canvas.width = 8; scratch.canvas.height = 8;
        }
        scratch.clearRect(0, 0, 8, 8);
        scratch.drawImage(canvas, 0, 0, 8, 8);
        const d = scratch.getImageData(0, 0, 8, 8).data;
        let opaque = 0, bright = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 128) continue;
          opaque++;
          if (X.relativeLuminance([d[i] / 255, d[i + 1] / 255, d[i + 2] / 255]) >= X.C.LUM_THRESHOLD) bright++;
        }
        if (opaque >= 38 && bright >= opaque * 0.6) onCanvasLight(canvas, true);
      } catch {}
    }
  }
  doc.addEventListener('__adm_canvas', (e) => {
    const canvas = e.composedPath()[0];
    if (canvas instanceof HTMLCanvasElement) onCanvasLight(canvas, e.detail === '1');
  });
  doc.addEventListener('__adm_shadows', () => { shadowsBefore = true; });
  doc.addEventListener('__adm_shadow', (e) => { const root = active && hostShadow(e.composedPath()[0]); if (root) addRoot(root); });
  const hostShadow = (el) => (el instanceof HTMLElement ? el.shadowRoot || chrome.dom?.openOrClosedShadowRoot?.(el) : null);

  // ------------------------------------------------------------------ on and off
  // Swap colors without starting the site's own color transitions.
  function withoutTransitions(fn) {
    if (doc.readyState === 'loading') return fn();
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, noTransitions];
    try { return fn(); } finally {
      void html.offsetWidth;
      doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== noTransitions);
    }
  }

  function activate() {
    if (active) return;
    active = true;
    if (!own.length) makeSheets();
    doc.dispatchEvent(new Event('__adm_on'));
    withoutTransitions(() => {
      addRoot(doc);
      if (doc.readyState !== 'loading') {
        checkCanvases();
        doc.adoptedStyleSheets = [...doc.adoptedStyleSheets.filter((s) => s !== noTransitions), noTransitions];
      }
    });
  }

  function releaseRoot(root, observer, retained) {
    observer.disconnect();
    root.removeEventListener('load', onResource, true);
    root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => !ours.has(s) || s === noTransitions);
    for (const el of root.querySelectorAll(`[${MARK}]`)) setMark(el, null);
    for (const name of [I.ATTR, PAPER_MARK, BADGE_MARK, LIGHT_MARK]) for (const el of root.querySelectorAll(`[${name}]`)) el.removeAttribute(name);
    if (retained) {
      for (const el of root.querySelectorAll('[style]')) if (isWrapped.has(el)) unwrapImportant(el);
      for (const source of held.get(root)?.[0] || []) if (!retained.has(source)) twins.forget(source);
    }
    images.removeFilter(root);
    appliedWhiteFills.delete(root);
    held.delete(root);
    roots.delete(root);
  }

  function deactivate() {
    if (!active) return;
    active = false;
    clearTimeout(pruneTimer); pruneTimer = 0;
    withoutTransitions(() => {
      for (const [root, observer] of roots) releaseRoot(root, observer);
      for (const ref of wrapped) if (ref.deref()) unwrapImportant(ref.deref());
      wrapped.clear();
      isWrapped = new WeakSet();
      canvasHosts = new WeakMap();
      twins.reset();
    });
  }

  // ------------------------------------------------------------------ does this page want to be dark?
  // Read the page as authored. The twins leave dark pages nearly unchanged, so a late verdict is not a flash.
  function judge(estimate) {
    const read = () => E.optOut(doc, osDark.matches) ?? estimate(doc);
    if (!active) return read();
    return withoutTransitions(() => {
      const before = [...doc.adoptedStyleSheets]; // the property itself is a live array
      doc.adoptedStyleSheets = [...pageSheets(doc), noTransitions];
      try { return read(); } finally { doc.adoptedStyleSheets = before; }
    });
  }

  function apply(value) {
    if (!isSubframe && value !== appearance) send({ type: 'set-appearance', appearance: value, look: value === Light ? lookOf() : undefined });
    if (value !== appearance) {
      schemeObserver.disconnect();
      if (value === E.Appearance.LightOnly || value === E.Appearance.SupportsDark) {
        if (!active && wantDark()) doc.dispatchEvent(new Event('__adm_on'));
        schemeObserver.observe(doc, { subtree: true, childList: true, characterData: true, attributeFilter: ['media', 'disabled', 'rel', 'href'] });
      }
    }
    appearance = value;
    if (wantDark() && appearance === Light) activate();
    else deactivate();
  }

  function decide(estimate) {
    if (stopped || !settingsReady) return;
    if (!wantDark()) return apply(Unknown);
    if (isSubframe) {
      if (parentAppearance == null) return;
      return apply(parentAppearance === Light ? judge(() => Light) : parentAppearance);
    }
    // An undecided page counts as light: darkening it is harmless, leaving it bright is not.
    apply(judge(estimate) || Light);
  }
  // Everything that can turn a light page into one with its own dark theme, as a short hash. While it stays the
  // same there is no reason to judge again: that means restyling the page twice. A light verdict on a dark canvas is
  // odd, and half a page can cause it, so the finished page gets another one.
  function lookOf() {
    const words = (el) => (el ? [...el.classList].filter((w) => THEME.test(w)) : []);
    const attrs = (el) => (el ? THEME_ATTRS.map((name) => el.getAttribute(name) || '') : []);
    const inline = (el) => (el?.getAttribute('style') || '').split(';').filter((d) => THEME.test(d));
    const meta = doc.querySelector('meta[name="color-scheme" i]')?.content || '';
    const text = JSON.stringify([osDark.matches, meta, [...S.facts.schemes.values()].map(([, value]) => value).sort(), ...[html, doc.body].map((el) => [words(el), attrs(el), inline(el)]), ...(hasDarkCanvas() ? [doc.readyState] : [])]);
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return 'l' + (hash >>> 0).toString(36);
  }
  const THEME = /dark|light|theme|mode|night|color|scheme|contrast|background/i;
  const THEME_ATTRS = ['data-theme', 'data-color-mode', 'data-bs-theme', 'data-color-scheme', 'theme'];
  let judgedLook = null;
  function decideIfChanged() {
    const look = lookOf();
    if (look === judgedLook) return apply(appearance ?? Light);
    judgedLook = look;
    if (active && !isSubframe && wantDark() && isPlainlyLight()) apply(Light); else decide(byLayout);
  }

  const hits = (el, selector) => { try { return el.matches(selector); } catch { return false; } };
  // The background <body> or <html> was written with: of the authored ones that match, the one that is on screen now,
  // in its dark version while the twins are on. White and #212121 look alike then: the darkest counts, which at worst
  // costs a full verdict. Null when there is none, undefined when it is not clear.
  function authoredCanvas() {
    if (active && !S.facts.backgrounds) return undefined;
    for (const el of [doc.body, html].filter(Boolean)) {
      if (/background/.test(el.getAttribute('style') || '') || el.hasAttribute('bgcolor')) return undefined;
      const cs = getComputedStyle(el), now = X.parseColor(cs.backgroundColor);
      if (cs.backgroundImage.includes('url(')) return undefined;
      if (!active) { if (now) return now; continue; }
      const rules = S.facts.backgrounds.filter(([rule]) => hits(el, rule.selectorText));
      if (!now || !rules.length) continue;
      const colors = rules.map(([, style]) => S.authoredBackground(style)).map((v) => X.parseColor(/^var\(\s*(--[\w-]+)/.test(v) ? cs.getPropertyValue(RegExp.$1).trim() : v));
      return colors.filter((c) => c && X.roles.b(c).every((v, i) => Math.abs(v - now[i]) < 0.01))
        .sort((a, b) => X.relativeLuminance(a) - X.relativeLuminance(b))[0];
    }
    return null;
  }
  const hasDarkCanvas = () => { const c = authoredCanvas(); return !!c && c[3] === 1 && X.relativeLuminance(c) < X.C.LUM_THRESHOLD; };

  // A page whose own canvas is light counts as light whatever lies on it, and that can be seen without taking the
  // twins away. Anything less clear returns false and gets the full verdict.
  const mayOptOut = (value) => /\b(?:dark|only)\b/.test(value);
  function isPlainlyLight() {
    const els = [doc.body, html].filter(Boolean);
    if (mayOptOut(doc.querySelector('meta[name="color-scheme" i]')?.content || '')) return false;
    if ([...S.facts.schemes.values()].some(([selector, value]) => mayOptOut(value) && els.some((el) => hits(el, selector)))) return false;
    if (els.some((el) => /color-scheme/.test(el.getAttribute('style') || ''))) return false;
    const canvas = authoredCanvas();
    return canvas === null || (!!canvas && canvas[3] === 1 && X.relativeLuminance(canvas) > 0.5); // none at all: white
  }

  const byStyle = (d) => E.estimateFromStyle(d);
  // Large dark banners on a white page do not make the page dark (Safari's estimate says they do). Staying on
  // is safe either way: the twins hardly touch what is dark already.
  const byLayout = (d) => {
    const value = E.estimateAfterLayout(d);
    return value === Dark && X.relativeLuminance(E.rootBackground(d).color) > 0.5 ? Light : value;
  };

  function fitPaper() {
    if (!active || isSubframe || !doc.body) return;
    const paints = (el) => { const cs = getComputedStyle(el); return cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none'; };
    // The page may paint <html> itself, or make <body> transparent on purpose.
    const css = paints(html) ? (paperOnRoot ? null : '') : paints(doc.body) ? null : `:root { ${PAPER}; }`;
    if (css === null) return;
    paperOnRoot = css !== '';
    paperSheet.replaceSync(css);
  }
  let paperOnRoot = false;

  let themeTimer = 0, themeChanged = false;
  function recheckScheme() {
    if (stopped || !wantDark()) return;
    judgedLook = null; // a sheet can stop matching without changing the recorded color-scheme text
    scheduleTheme(true);
  }
  // Opting out disconnects the normal sheet observers. Watch for the opt-out disappearing.
  const schemeObserver = new MutationObserver((records) => {
    if (records.some((r) => r.type === 'characterData' ? r.target.parentNode?.localName === 'style'
      : isStyle(r.target) || [...r.addedNodes, ...r.removedNodes].some(containsStyle))) recheckScheme();
  });
  const themeObserver = new MutationObserver((records) => {
    const relevant = records.some((r) => {
      if (r.type === 'childList') {
        const nodes = [...r.addedNodes, ...r.removedNodes];
        if (!active && (isStyle(r.target) || nodes.some(isStyle))) { judgedLook = null; return true; }
        return nodes.some((n) => n.localName === 'meta' || n.localName === 'body');
      }
      if (r.target.localName === 'meta') return true;
      const now = r.target.getAttribute(r.attributeName) || '', old = r.oldValue || '';
      if (r.attributeName !== 'class' && r.attributeName !== 'style') return now !== old;
      const words = (s) => s.split(r.attributeName === 'class' ? /\s+/ : /;\s*/);
      const a = words(now), b = words(old);
      return [...a.filter((w) => !b.includes(w)), ...b.filter((w) => !a.includes(w))].some((w) => THEME.test(w));
    });
    scheduleTheme(relevant);
  });
  function scheduleTheme(relevant) {
    themeChanged ||= relevant;
    // Around loading, a class of any name may bring the dark background that a script left out at first.
    if (themeTimer || !(themeChanged || (S.facts.backgrounds && appearance !== Dark))) return;
    themeTimer = setTimeout(() => {
      themeTimer = 0;
      if (stopped || (!themeChanged && !hasDarkCanvas())) return;
      themeChanged = false;
      watchTheme(); decideIfChanged();
    }, 200);
  }
  function watchTheme() {
    const attrs = { attributes: true, attributeOldValue: true, attributeFilter: ['class', 'style', ...THEME_ATTRS] };
    themeObserver.disconnect();
    themeObserver.observe(html, { ...attrs, childList: true });
    if (doc.body) themeObserver.observe(doc.body, attrs);
    if (doc.head) themeObserver.observe(doc.head, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['content'] });
  }

  // ------------------------------------------------------------------ startup and messages
  let parentAppearance = null;

  async function start() {
    const [stored, memory, parent] = await Promise.all([
      chrome.storage.sync.get(settings).catch(() => settings),
      isSubframe || chrome.extension?.inIncognitoContext ? null : chrome.storage.local.get(['adm:origins', IMAGES_KEY]).catch(() => null),
      isSubframe ? send({ type: 'get-appearance' }) : null,
    ]);
    if (stopped) return;
    settings = ADMSettings(stored);
    settingsReady = true;
    parentAppearance ??= parent?.appearance ?? null;
    if (isSubframe || !wantDark()) decide();
    const wasLight = memory?.['adm:origins']?.[location.origin];
    recallImages(memory?.[IMAGES_KEY]);
    // Darken right away unless this site was dark last time; the real verdict follows below.
    if (!isSubframe && wantDark() && wasLight !== false) {
      activate();
      send({ type: 'set-appearance', appearance: Light, early: true }); // frames should not wait for the verdict
    }
    if (isSubframe) S.facts.backgrounds = null; // only the top frame judges

    if (typeof wasLight === 'string') judgedLook = wasLight;

    // Judging an active page restyles it, so that waits until loading is over and something has changed since the
    // last visit. A page that names its color schemes may be one to leave alone, which is worth knowing early.
    const onParsed = () => {
      watchTheme();
      // A site that was dark last time and has not painted its canvas yet is not white, only unfinished.
      if (!active) {
        if (wasLight !== false || E.rootBackground(doc).hasAuthoredBg) decide(byStyle);
        else setTimeout(() => { if (appearance === null) decide(byStyle); }, 1000); // one hanging image holds up the load event
      }
      else if (doc.querySelector('meta[name="color-scheme" i]') || [...S.facts.schemes.values()].some(([, value]) => mayOptOut(value))) decideIfChanged();
      if (active && twins.candidates.size) queueIcons();
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', onParsed, { once: true }); else onParsed();
    const onLoaded = () => {
      if (isSubframe) return;
      requestIdleCallback(() => {
        if (active) { decideIfChanged(); findShadows(doc); checkCanvases(); } else decide(byLayout);
        setTimeout(() => { S.facts.backgrounds = null; }, 3000); // a fast page finishes before its script brings the canvas
        fitPaper();
        // An app shell says nothing about the page that a script is about to render into it.
        if (doc.getElementsByTagName('*').length < 80) setTimeout(() => decide(byLayout), 2500);
      }, { timeout: 1000 });
    };
    if (doc.readyState === 'complete') onLoaded(); else addEventListener('load', onLoaded, { once: true });
  }

  const onPolicyChange = () => decide(doc.readyState === 'loading' ? byStyle : byLayout);
  osDark.addEventListener('change', onPolicyChange);
  function onStorageChange(changes, area) {
    if (area !== 'sync') return;
    const before = wantDark();
    for (const key of Object.keys(settings)) if (key in changes) settings[key] = changes[key].newValue;
    settings = ADMSettings(settings);
    if (wantDark() !== before) onPolicyChange();
  }
  chrome.storage.onChanged.addListener(onStorageChange);
  function onMessage(msg, sender, reply) {
    if (!msg || (sender?.id && sender.id !== chrome.runtime.id)) return;
    if (msg.type === 'status' && !isSubframe) reply({ appearance: appearance ?? (active ? Light : null), active });
    else if (msg.type === 'supports') reply(CSS.supports(msg.condition));
    else if (msg.type === 'page-appearance' && isSubframe && Number.isInteger(msg.appearance)) {
      parentAppearance = msg.appearance;
      decide();
    }
  }
  chrome.runtime.onMessage.addListener(onMessage);

  // document.open() and root swaps drop our listeners and leave captured nodes stale,
  // and the browser does not inject the script again. Release this run and start a new one.
  const rootObserver = new MutationObserver(() => {
    if (!doc.documentElement || doc.documentElement === html) return;
    stopped = true;
    rootObserver.disconnect();
    schemeObserver.disconnect();
    themeObserver.disconnect();
    osDark.removeEventListener('change', onPolicyChange);
    chrome.storage.onChanged.removeListener(onStorageChange);
    chrome.runtime.onMessage.removeListener(onMessage);
    deactivate();
    window.__admLoaded = false;
    run();
  });
  rootObserver.observe(doc, { childList: true });

  start();
})();
