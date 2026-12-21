// MAIN-world hook: CSSOM edits and attachShadow() change styles without a DOM mutation, so report them to
// content.js. Nothing is patched until the extension darkens the page. Event names are visible to the page.
// shortcut: a rule.style reference saved earlier and edited later is not seen; add polling if a site needs it.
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
    if (!/^[id]/.test(edit)) return tell(document, '__adm_css');
    // Adopted by shadow roots only, or by nobody yet: added and removed rules show in the rule count, once is enough.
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
    if (onGet) next.get = function () { const value = desc.get.call(this); onGet(this); return value; };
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
    wrapAccessor(CSSStyleRule.prototype, 'selectorText', { onSet: ruleChanged });
    wrapAccessor(StyleSheet.prototype, 'disabled', { onSet: changed });
    wrapAccessor(HTMLStyleElement.prototype, 'disabled', { onSet: (el) => changed(el.sheet) });
    // The getter matters too: adoptedStyleSheets.push() never calls the setter.
    for (const proto of [Document.prototype, ShadowRoot.prototype]) {
      const check = (root) => queueMicrotask(() => tell(root.host || document, '__adm_adopted'));
      wrapAccessor(proto, 'adoptedStyleSheets', { onGet: check, onSet: check });
    }
    wrapMethod(Element.prototype, 'attachShadow', (host) => {
      queueMicrotask(() => (host.isConnected ? tell(host, '__adm_shadow') : tell(document, '__adm_shadows')));
    });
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
