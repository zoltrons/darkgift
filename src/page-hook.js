// MAIN-world hook: CSSOM edits and attachShadow() change styles without a DOM mutation, so report them to
// content.js. Installed when darkening a page or watching its color scheme. Event names are visible to the page.
// shortcut: direct property assignments on a saved rule.style can be missed; add polling if a site needs it.
(() => {
  'use strict';
  let installed = false;

  function tell(target, type, detail = null) {
    target.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  // Names a sheet for content.js: its <style> or <link>, or "@n" for the nth adopted sheet of the document.
  const adopted = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets').get;
  let counted = false;
  function report(sheet, edit = '') {
    if (sheet.ownerNode?.isConnected) return tell(sheet.ownerNode, '__adm_css', edit);
    const n = adopted.call(document).indexOf(sheet);
    if (n >= 0) return tell(document, '__adm_css', `${edit}@${n}`);
    // Only pure insertions can rely on a count. A deletion and insertion can cancel out.
    if (!edit.startsWith('i')) return tell(document, '__adm_css');
    if (!counted) queueMicrotask(() => { counted = false; tell(document, '__adm_css', '#'); });
    counted = true;
  }

  // Edits that cannot be mirrored one by one are reported once per turn.
  const dirty = new Set();
  function changed(sheet) {
    if (!sheet) return;
    if (!dirty.size) queueMicrotask(() => {
      const sheets = [...dirty];
      dirty.clear();
      for (const s of sheets) report(s);
    });
    while (sheet.parentStyleSheet) sheet = sheet.parentStyleSheet;
    dirty.add(sheet);
  }

  // Reading rule.style usually comes right before writing to it, but not always: compare at the end of the turn.
  const read = new Map(); // rule -> its text when it was first read in this turn
  function watchRule(rule) {
    if (!read.size) queueMicrotask(() => {
      const rules = [...read];
      read.clear();
      for (const [r, text] of rules) if (r.cssText !== text) ruleChanged(r);
    });
    if (!read.has(rule)) read.set(rule, rule.cssText);
  }
  function ruleChanged(rule) {
    const sheet = rule.parentStyleSheet;
    while (rule.parentRule) rule = rule.parentRule;
    const index = sheet && !sheet.parentStyleSheet && !dirty.has(sheet) ? Array.prototype.indexOf.call(sheet.cssRules, rule) : -1;
    if (index >= 0) report(sheet, 'u' + index); else changed(sheet);
  }

  function wrapMethod(proto, name, after) {
    const original = proto[name];
    if (!original) return;
    proto[name] = { [name](...args) {
      const result = original.apply(this, args);
      after(this, args, result);
      return result;
    } }[name];
  }
  function wrapAccessor(proto, name, { onGet, onSet }) {
    const desc = Object.getOwnPropertyDescriptor(proto, name);
    if (!desc?.configurable || !desc.get) return;
    const next = { ...desc };
    if (onGet) next.get = function () { const value = desc.get.call(this); return onGet(this, value) ?? value; };
    if (onSet && desc.set) next.set = function (value) { desc.set.call(this, value); onSet(this); };
    Object.defineProperty(proto, name, next);
  }

  function install() {
    if (installed) return;
    installed = true;
    const sheetProto = CSSStyleSheet.prototype;
    const edit = (op) => (sheet, args) => {
      if (!dirty.has(sheet)) report(sheet, op + (args[op === 'd' ? 0 : 1] || 0));
    };
    wrapMethod(sheetProto, 'insertRule', edit('i'));
    wrapMethod(sheetProto, 'deleteRule', edit('d'));
    wrapMethod(sheetProto, 'replaceSync', changed);
    wrapMethod(sheetProto, 'replace', (sheet, _args, done) => { done.then(() => changed(sheet), () => {}); });
    for (const proto of [CSSGroupingRule.prototype, CSSStyleRule.prototype]) {
      for (const name of ['insertRule', 'deleteRule']) {
        if (Object.hasOwn(proto, name)) wrapMethod(proto, name, ruleChanged);
      }
    }
    wrapAccessor(CSSStyleRule.prototype, 'style', { onGet: watchRule, onSet: ruleChanged });
    // A saved declaration can be edited long after the getter's check has run.
    const edited = ({ parentRule }) => {
      if (parentRule && !read.has(parentRule)) ruleChanged(parentRule);
    };
    for (const name of ['setProperty', 'removeProperty']) wrapMethod(CSSStyleDeclaration.prototype, name, edited);
    wrapAccessor(CSSStyleDeclaration.prototype, 'cssText', { onSet: edited });
    wrapAccessor(CSSStyleRule.prototype, 'selectorText', { onSet: ruleChanged });
    wrapAccessor(StyleSheet.prototype, 'disabled', { onSet: changed });
    const mediaOwners = new WeakMap();
    for (const proto of [StyleSheet.prototype, CSSMediaRule.prototype, CSSImportRule.prototype]) {
      wrapAccessor(proto, 'media', {
        onGet: (owner, list) => { mediaOwners.set(list, owner); },
        onSet: (owner) => changed(owner.parentStyleSheet || owner),
      });
    }
    const mediaChanged = (list) => {
      const owner = mediaOwners.get(list);
      if (owner) changed(owner.parentStyleSheet || owner);
      else tell(document, '__adm_css', '#');
    };
    wrapAccessor(MediaList.prototype, 'mediaText', { onSet: mediaChanged });
    for (const name of ['appendMedium', 'deleteMedium']) wrapMethod(MediaList.prototype, name, mediaChanged);
    wrapAccessor(HTMLStyleElement.prototype, 'disabled', { onSet: (el) => changed(el.sheet) });
    // Array methods, index writes and length changes all write through the same live list.
    const watched = new WeakMap(), pending = new Set();
    function check(root) {
      if (!pending.size) queueMicrotask(() => {
        for (const root of pending) tell(root.host || document, '__adm_adopted');
        pending.clear();
      });
      pending.add(root);
    }
    function watchList(root, list) {
      if (!watched.has(list)) {
        const changed = (op) => (target, key, value) => {
          const ok = op(target, key, value);
          if (ok) check(root);
          return ok;
        };
        watched.set(list, new Proxy(list, {
          set: changed(Reflect.set),
          deleteProperty: changed(Reflect.deleteProperty),
          defineProperty: changed(Reflect.defineProperty),
        }));
      }
      return watched.get(list);
    }
    for (const proto of [Document.prototype, ShadowRoot.prototype]) {
      wrapAccessor(proto, 'adoptedStyleSheets', { onGet: watchList, onSet: check });
    }
    wrapMethod(Element.prototype, 'attachShadow', (host) => {
      queueMicrotask(() => (host.isConnected ? tell(host, '__adm_shadow') : tell(document, '__adm_shadows')));
    });
    // WebGL clears its buffer after compositing, so watch clearColor to spot bright opaque canvas backdrops.
    const canvasLight = new WeakMap();
    const notifyCanvas = (canvas, light, tries = 0) => {
      if (canvasLight.get(canvas) !== light) return;
      if (canvas.isConnected) return tell(canvas, '__adm_canvas', light ? '1' : '0');
      if (tries < 20) requestAnimationFrame(() => notifyCanvas(canvas, light, tries + 1));
    };
    for (const Gl of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
      if (!Gl) continue;
      wrapMethod(Gl.prototype, 'clearColor', (gl, [r, g, b, a]) => {
        const canvas = gl.canvas;
        if (!(canvas instanceof HTMLCanvasElement)) return;
        const opaque = a >= 0.5 || gl.getContextAttributes?.()?.alpha === false;
        const light = opaque && (0.2126 * r + 0.7152 * g + 0.0722 * b) >= 0.375;
        const prev = canvasLight.get(canvas);
        if (prev === light) return;
        canvasLight.set(canvas, light);
        if (light || prev === true) notifyCanvas(canvas, light);
      });
    }
  }

  let root = document.documentElement;
  const listen = () => document.addEventListener('__adm_on', install);
  listen();
  // document.open() removes listeners along with the old root.
  new MutationObserver(() => {
    if (!document.documentElement || document.documentElement === root) return;
    root = document.documentElement;
    listen();
  }).observe(document, { childList: true });
})();
