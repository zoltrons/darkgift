(() => {
  'use strict';

  // Indexed by the appearance values of estimator.js.
  const SITE_TEXT = [
    'Darkgift leaves this site as it is.',
    'Darkgift made this site dark.',
    'This site is already dark.',
    'This site has its own dark mode.',
    'This site asks to stay light.',
  ];
  const DARKENED = 1;

  const $ = (id) => document.getElementById(id);
  const hostEl = $('host'), statusEl = $('status'), toggleEl = $('toggle');
  const choices = { always: $('when-always'), system: $('when-system'), never: $('when-never') };
  const osDark = matchMedia('(prefers-color-scheme: dark)');

  let tabId = null, host = '';
  let shown = { when: 'system', site: true }; // what the popup shows
  let stored = { ...shown };                  // what is known to be saved
  let turn = 0;
  let writes = Promise.resolve();

  // action: the label of the button, or nothing when there is nothing to switch here.
  function show(text, action = '', state = '') {
    statusEl.textContent = text;
    statusEl.dataset.state = state;
    toggleEl.textContent = action;
    toggleEl.hidden = !action;
  }

  async function render(tries = 0) {
    const mine = ++turn;
    for (const [name, el] of Object.entries(choices)) el.checked = name === shown.when;
    if (!host) return show('Darkgift cannot change this page.');
    if (shown.when === 'never') return show('Darkgift is off.');
    if (!shown.site) return show('You turned Darkgift off here.', 'Make this site dark');
    if (shown.when === 'system' && !osDark.matches) return show('Your computer is in light mode, so websites stay light.');

    const page = await chrome.tabs.sendMessage(tabId, { type: 'status' }, { frameId: 0 }).catch(() => undefined);
    if (mine !== turn) return;
    if (page === undefined) return show('Reload this page to use Darkgift here.');
    const seen = page?.appearance;
    const settled = Number.isInteger(seen) && SITE_TEXT[seen] && (seen !== DARKENED || page.active);
    if (settled && (seen || !tries)) return show(SITE_TEXT[seen], seen === DARKENED ? 'Turn off on this site' : '');
    // The page needs a moment after a change.
    if (tries > 0) setTimeout(() => { if (mine === turn) render(tries - 1); }, 150);
    else show('Darkgift is still looking at this page.');
  }

  // Shows the change at once and takes it back when saving fails. Only the last change of a setting counts.
  function change(key, value, save) {
    shown = { ...shown, [key]: value };
    render(5);
    writes = writes.then(async () => {
      try {
        await save();
        stored = { ...stored, [key]: value };
        if (shown[key] === value) render(5);
      } catch (e) {
        if (shown[key] !== value) return;
        shown = { ...shown, [key]: stored[key] };
        await render();
        show(`Could not save: ${e?.message || e}`, toggleEl.textContent, 'error');
      }
    });
  }

  async function init() {
    const [raw, tabs] = await Promise.all([
      chrome.storage.sync.get(ADMSettings()).catch(() => ({})),
      chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []),
    ]);
    const { enabled, mode, disabledSites } = ADMSettings(raw);
    try {
      const url = new URL(tabs[0].url);
      if (/^https?:$/.test(url.protocol)) { host = url.hostname; tabId = tabs[0].id; }
    } catch {}
    hostEl.textContent = host;
    hostEl.hidden = !host;
    shown = { when: enabled ? mode : 'never', site: !disabledSites.includes(host) };
    stored = { ...shown };
    render();

    for (const [name, el] of Object.entries(choices)) {
      el.addEventListener('change', () => change('when', name,
        () => chrome.storage.sync.set(name === 'never' ? { enabled: false } : { enabled: true, mode: name })));
    }
    toggleEl.addEventListener('click', () => {
      const on = !shown.site;
      change('site', on, async () => {
        const others = ADMSettings(await chrome.storage.sync.get(ADMSettings())).disabledSites.filter((h) => h !== host);
        await chrome.storage.sync.set({ disabledSites: on ? others : [...others, host] });
      });
    });
    osDark.addEventListener('change', () => render(5));
  }

  init();
})();
