// Reads what a content script may not: stylesheets and image bytes from other origins (host_permissions).
// Every request stands alone, so the worker can be stopped between any two of them.
if (typeof importScripts === 'function') importScripts('color.js', 'classifier.js');
const X = (typeof self !== 'undefined' ? self : globalThis).ADMColor;

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_SVG_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 10000;
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function isSameOriginUrl(url, origin) {
  if (!origin || !/^https?:/i.test(url)) return false;
  try { return new URL(url).origin === origin; } catch { return false; }
}

// OWASP SSRF Prevention: identify loopback, RFC 1918 private, CGNAT, link-local/metadata,
// IPv6 ULA/link-local/IPv4-mapped, and local hostnames so public pages cannot probe local networks.
function parseIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const o = [+m[1], +m[2], +m[3], +m[4]];
  if (o.some((n) => n > 255)) return null;
  return o;
}
function isPrivateIpv4(o) {
  return o[0] === 0 || o[0] === 10 || o[0] === 127
    || (o[0] === 100 && o[1] >= 64 && o[1] <= 127)
    || (o[0] === 169 && o[1] === 254)
    || (o[0] === 172 && o[1] >= 16 && o[1] <= 31)
    || (o[0] === 192 && o[1] === 168);
}
function isPrivateHost(rawHost) {
  if (!rawHost) return true;
  let h = rawHost.toLowerCase();
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const v4 = parseIpv4(h);
  if (v4) return isPrivateIpv4(v4);
  // Numeric/hex/octal single-integer or short IPv4 forms (e.g. 2130706433, 0x7f000001)
  if (/^(?:0x[\da-f]+|\d+)$/.test(h)) return true;
  if (h.indexOf(':') >= 0) {
    if (h === '::' || h === '::1' || h === '0:0:0:0:0:0:0:1' || h === '0:0:0:0:0:0:0:0') return true;
    const mappedV4 = /^(?:::ffff:|::ffff:0:|64:ff9b::|::)(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mappedV4) { const p = parseIpv4(mappedV4[1]); return !p || isPrivateIpv4(p); }
    const mappedHex = /^(?:::ffff:|::ffff:0:|64:ff9b::|::)([\da-f]{1,4}):([\da-f]{1,4})$/.exec(h);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16);
      return isPrivateIpv4([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255]);
    }
    const first = parseInt(h.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  }
  return false;
}
function isPrivateUrl(url) {
  if (!/^https?:/i.test(url)) return false;
  try { return isPrivateHost(new URL(url).hostname); } catch { return true; }
}

const ORIGINS_KEY = 'adm:origins';
const MAX_ORIGINS = 500;
let rememberChain = Promise.resolve();
// A site's value is false when it was dark, otherwise a hash of what made it look light (see lookOf in content.js).
function remember(originKey, look) {
  rememberChain = rememberChain.then(async () => {
    const data = await chrome.storage.local.get(ORIGINS_KEY);
    const raw = data && data[ORIGINS_KEY] && typeof data[ORIGINS_KEY] === 'object' ? data[ORIGINS_KEY] : null;
    const map = Object.create(null);
    if (raw) {
      for (const k of Object.keys(raw)) {
        if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && (typeof raw[k] === 'boolean' || typeof raw[k] === 'string')) map[k] = raw[k];
      }
    }
    // Most visits change nothing and need no disk write. Regular sites still move away from the end that gets dropped.
    if (map[originKey] === look && Object.keys(map).indexOf(originKey) >= Object.keys(map).length - MAX_ORIGINS / 2) return;
    delete map[originKey];
    map[originKey] = look;
    const keys = Object.keys(map);
    if (keys.length > MAX_ORIGINS) {
      for (let i = 0; i < keys.length - MAX_ORIGINS; i++) delete map[keys[i]];
    }
    return chrome.storage.local.set({ [ORIGINS_KEY]: map });
  }).catch(() => {});
  return rememberChain;
}

// Darkened background images per site: one entry per origin, the least recently updated ones go first.
const IMAGES_KEY = 'adm:images', MAX_IMAGE_ORIGINS = 25, MAX_IMAGE_BYTES = 300 * 1024;
function rememberImages(origin, list) {
  const valid = Array.isArray(list) && list.length <= 1000
    && list.every((e) => Array.isArray(e) && e.length === 3 && e.every((v) => typeof v === 'string'));
  if (!valid || JSON.stringify(list).length > MAX_IMAGE_BYTES) return;
  rememberChain = rememberChain.then(async () => {
    const stored = (await chrome.storage.local.get(IMAGES_KEY))[IMAGES_KEY];
    const origins = (Array.isArray(stored) ? stored : []).filter((o) => o !== origin);
    if (list.length) origins.push(origin);
    const dropped = origins.splice(0, Math.max(0, origins.length - MAX_IMAGE_ORIGINS));
    if (!list.length) dropped.push(origin);
    if (dropped.length) await chrome.storage.local.remove(dropped.map((o) => `${IMAGES_KEY}:${o}`));
    await chrome.storage.local.set(list.length ? { [IMAGES_KEY]: origins, [`${IMAGES_KEY}:${origin}`]: list } : { [IMAGES_KEY]: origins });
  }).catch(() => {});
  return rememberChain;
}

// A new version may judge images differently, so answers of the old one must not outlive it.
if (typeof chrome !== 'undefined' && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    rememberChain = rememberChain.then(async () => {
      const origins = (await chrome.storage.local.get(IMAGES_KEY))[IMAGES_KEY];
      if (Array.isArray(origins)) await chrome.storage.local.remove([IMAGES_KEY, ...origins.map((o) => `${IMAGES_KEY}:${o}`)]);
    }).catch(() => {});
  });
}

function handleMessage(msg, sender, reply) {
  if (!msg || typeof msg !== 'object') return false;
  const extId = typeof chrome !== 'undefined' ? chrome.runtime?.id : null;
  if (sender?.id && extId && sender.id !== extId) return false;
  const tabId = sender?.tab?.id;
  if (msg.type === 'set-appearance' && tabId != null && sender.frameId === 0) {
    if (!Number.isInteger(msg.appearance) || msg.appearance < 0 || msg.appearance > 4) return false;
    chrome.tabs?.sendMessage?.(tabId, { type: 'page-appearance', appearance: msg.appearance }).catch(() => {});
    // Unknown means dark mode is off. Keep the last known page appearance.
    if (msg.appearance && !msg.early && !sender.tab.incognito && sender.origin && sender.origin !== 'null') {
      remember(sender.origin, msg.appearance === 1 && (typeof msg.look === 'string' && msg.look.length < 20 ? msg.look : true)).then(() => reply({}));
      return true;
    }
    return false;
  }
  if (msg.type === 'get-appearance' && tabId != null) {
    chrome.tabs.sendMessage(tabId, { type: 'status' }, { frameId: 0 })
      .then((top) => reply({ appearance: top?.appearance ?? null }), () => reply({ appearance: null }));
    return true;
  }
  if (msg.type === 'remember-images') {
    if (sender?.frameId === 0 && !sender.tab?.incognito && /^https?:/.test(sender.origin || '')) rememberImages(sender.origin, msg.list);
    return false;
  }
  if (msg.type === 'css') {
    const supports = (condition) => chrome.tabs.sendMessage(tabId, { type: 'supports', condition }, { documentId: sender.documentId });
    fetchCss(msg.url, isPrivateUrl(sender?.url || ''), supports).then((text) => reply({ text }), () => reply(null));
    return true;
  }
  if (msg.type !== 'classify') return false;
  if (typeof msg.url !== 'string' || !msg.url.length || !['img', 'bg', 'sprite', 'tone'].includes(msg.kind)) {
    reply({ type: 0 });
    return false;
  }
  let senderOrigin = '';
  try { senderOrigin = new URL(sender?.url || sender?.origin || '').origin; } catch {}
  const senderIsPrivate = senderOrigin ? isPrivateUrl(senderOrigin) : false;
  const sameOrigin = isSameOriginUrl(msg.url, senderOrigin);
  if (!senderIsPrivate && isPrivateUrl(msg.url)) {
    reply({ type: 0 });
    return false;
  }
  const safeMsg = {
    url: msg.url,
    kind: msg.kind,
    box: msg.box,
    referrer: typeof msg.referrer === 'string' ? msg.referrer : '',
  };
  // The requesting document coalesces pending requests and owns its image cache.
  classify(safeMsg, sameOrigin, senderIsPrivate, senderOrigin).then(reply, () => reply(null));
  return true;
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener(handleMessage);
}

// Matrices recovered from GraphicsContextCG::drawNativeImage (AXCustomColorModeController):
// SimpleInvert = 1 - c; ColorPreservingInvert = c + 1 - 2Y (== CSS invert(1) hue-rotate(180deg)).
// For SVG images (neutral), composing neutralizeMatrix(0.88, 0.12) with linear HSL 180deg hue
// rotation (2*(R+G+B)/3 - c) maps pure grays identically to 0.12 + 0.88*(1-c) and matches
// AppleNeutralize within <= 2/255 on subtle low-chroma tints.
const HUE180 = [
  [-1 / 3, 2 / 3, 2 / 3],
  [2 / 3, -1 / 3, 2 / 3],
  [2 / 3, 2 / 3, -1 / 3],
];
const NM = X.neutralizeMatrix();
const NEUTRAL_HUE = [0, 1, 2].flatMap((r) => [
  NM[r][0] * HUE180[0][0] + NM[r][1] * HUE180[1][0] + NM[r][2] * HUE180[2][0],
  NM[r][0] * HUE180[0][1] + NM[r][1] * HUE180[1][1] + NM[r][2] * HUE180[2][1],
  NM[r][0] * HUE180[0][2] + NM[r][1] * HUE180[1][2] + NM[r][2] * HUE180[2][2],
  0,
  NM[r][4],
]);
const matrixFilter = (matrix) => `<feColorMatrix type="matrix" values="${matrix.map((v) => +v.toFixed(4)).join(' ')}"/>`;
const FILTER = Object.assign(Object.create(null), {
  1: matrixFilter([-1, 0, 0, 0, 1, 0, -1, 0, 0, 1, 0, 0, -1, 0, 1, 0, 0, 0, 1, 0]),
  2: matrixFilter([0.574, -1.43, -0.144, 0, 1, -0.426, -0.43, -0.144, 0, 1, -0.426, -1.43, 0.856, 0, 1, 0, 0, 0, 1, 0]),
  neutral: matrixFilter([...NEUTRAL_HUE, 0, 0, 0, 1, 0]),
  vivid: X.KEEP_VIVID,
  sprite: X.KEEP_LIGHT,
  dim: matrixFilter([0.4, 0, 0, 0, 0, 0, 0.4, 0, 0, 0, 0, 0, 0.4, 0, 0, 0, 0, 0, 1, 0]),
});

const SAFE_IMAGE_MIME_RE = /^image\/[a-z0-9.+-]+$/i;

async function readLimited(body, limit) {
  if (!body) return null;
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    return new Blob(chunks).arrayBuffer();
  } finally {
    reader.releaseLock();
  }
}

// Only the leading statements of a sheet can be imports. Quoted CSS is opaque, even inside supports().
const MAX_CSS_BYTES = 8 * 1024 * 1024;
const IMPORT_RE = /\s*@import(?=\s|["'])\s*(?:"([^"]+)"|'([^']+)'|url\(\s*(?:"([^"]+)"|'([^']+)'|([^"')\s]+))\s*\))\s*(?:(layer)(?:\(([\w.-]+)\))?\s*)?((?:[^;"'{}]|"[^"]*"|'[^']*')*);/iy;
async function conditionalImport(load, layer, name, conditions, supports) {
  const start = /^supports\(/i.exec(conditions);
  let test = '';
  if (start) {
    let depth = 1, i = start[0].length, quote = '';
    for (; depth && i < conditions.length; i++) {
      const ch = conditions[i];
      if (ch === '\\') i++;
      else if (quote) { if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    if (depth) return '';
    test = conditions.slice(start[0].length - 1, i);
    if (!await supports(test)) return '';
    conditions = conditions.slice(i);
  }
  let css = await load();
  if (!css) return '';
  if (layer) css = `@layer ${name || ''}{${css}}`;
  if (test) css = `@supports ${test}{${css}}`;
  return conditions.trim() ? `@media ${conditions.trim()}{${css}}` : css;
}

async function fetchCss(url, senderIsPrivate, supports) {
  const files = new Map();
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  let bytesLeft = MAX_CSS_BYTES, remaining = MAX_CSS_BYTES, imports = 256;
  async function download(href) {
    const res = await fetch(href, { credentials: 'omit', redirect: 'error', cache: 'force-cache', signal });
    if (!res.ok || !/^text\/css\s*(?:;|$)/i.test(res.headers.get('content-type') || '') || (!senderIsPrivate && isPrivateUrl(res.url || href))) {
      res.body?.cancel().catch(() => {});
      return null;
    }
    const buf = await readLimited(res.body, bytesLeft);
    if (!buf) { bytesLeft = 0; return null; }
    bytesLeft -= buf.byteLength;
    return decoder.decode(buf).replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\*[^]*?\*\/|\burl\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^"')]+)\s*\)/gi, (all, token) => {
      if (all.startsWith('/*')) return '';
      if (!token) return all;
      const path = token.trim().replace(/^["']|["']$/g, '');
      if (!path || /^(?:data:|#)/i.test(path)) return all;
      try { return `url("${new URL(path, href).href}")`; } catch { return all; }
    });
  }
  async function expand(href, parents) {
    if (typeof href !== 'string' || !/^https?:/i.test(href) || (!senderIsPrivate && isPrivateUrl(href)) || parents.includes(href)) return null;
    if (!files.has(href)) {
      if (files.size >= 64 || bytesLeft <= 0) return null;
      files.set(href, await download(href).catch(() => null));
    }
    const text = files.get(href);
    if (text === null) return null;
    // Repeated imports share a download but still expand at each position in the cascade.
    if ((remaining -= text.length) < 0) return null;
    const parts = [], prefix = /\s*@(charset\s+"[^"]*"|layer\s+[\w.,\s-]+);/iy;
    let pos = 0;
    while (true) {
      prefix.lastIndex = IMPORT_RE.lastIndex = pos;
      const statement = prefix.exec(text);
      if (statement) { parts.push(statement[0]); pos = prefix.lastIndex; continue; }
      const match = IMPORT_RE.exec(text);
      if (!match) break;
      pos = IMPORT_RE.lastIndex;
      const [, a, b, c, d, e, layer, name, conditions] = match, path = a || b || c || d || e;
      if (parents.length >= 3 || imports-- <= 0 || !URL.canParse(path, href)) continue;
      // Spend both budgets in stylesheet order so network timing cannot select the winning rules.
      const load = () => expand(new URL(path, href).href, [...parents, href]);
      parts.push(await conditionalImport(load, layer, name, conditions, supports));
    }
    return parts.join('\n') + text.slice(pos);
  }
  return expand(url, []);
}

// The part of a background image that fills its box, in image pixels, or null when the box shows through.
function coveredCrop({ w, h, position, size, repeat }, imageW, imageH) {
  const first = (list) => String(list).split(',')[0].trim();
  const [sizeX, sizeY = 'auto'] = first(size).split(/\s+/), [posX, posY = '0px'] = first(position).split(/\s+/);
  const [repeatX, repeatY = repeatX] = first(repeat).replace('repeat-x', 'repeat no-repeat').replace('repeat-y', 'no-repeat repeat').split(/\s+/);
  if (sizeX === 'cover' || (sizeX === '100%' && sizeY === '100%')) return { x: 0, y: 0, w: imageW, h: imageH };
  if ((sizeX !== 'auto' && !/px$/.test(sizeX)) || (sizeY !== 'auto' && !/px$/.test(sizeY))) return null;
  const sx = sizeX !== 'auto' ? imageW / parseFloat(sizeX) : sizeY !== 'auto' ? imageH / parseFloat(sizeY) : 1;
  const sy = sizeY !== 'auto' ? imageH / parseFloat(sizeY) : sx;
  const axis = (pos, box, scale, image, rep) => {
    const start = /px$/.test(pos) ? -parseFloat(pos) * scale : (image - box * scale) * (parseFloat(pos) / 100 || 0);
    if (start >= -1 && start + box * scale <= image + 1) return [Math.max(0, start), Math.min(image, box * scale)];
    return rep === 'no-repeat' ? null : [0, image];
  };
  const x = axis(posX, w, sx, imageW, repeatX), y = axis(posY, h, sy, imageH, repeatY);
  return x && y && x[1] >= 1 && y[1] >= 1 ? { x: x[0], y: y[0], w: x[1], h: y[1] } : null;
}
// Light where it paints: dark text was readable on it, light text is not.
function toneOf(bitmap, crop) {
  const W = Math.max(1, Math.min(64, Math.round(crop.w))), H = Math.max(1, Math.min(64, Math.round(crop.h)));
  const ctx = getCanvas(W, H);
  ctx.drawImage(bitmap, crop.x, crop.y, crop.w, crop.h, 0, 0, W, H);
  const px = ctx.getImageData(0, 0, W, H).data;
  let sum = 0, solid = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 245) continue;
    solid++;
    sum += X.relativeLuminance([px[i] / 255, px[i + 1] / 255, px[i + 2] / 255]);
  }
  return { bright: solid >= W * H * 0.4 && sum / solid >= X.C.LUM_THRESHOLD, solid: solid >= W * H * 0.97 };
}

async function classify({ url, kind, box, referrer }, sameOrigin = false, senderIsPrivate = false, senderOrigin = '') {
  if (typeof url !== 'string' || !/^(https?:|data:)/i.test(url)) return { type: 0 }; // blob: URLs are classified directly in content.js
  if (/^data:/i.test(url) && !/^data:image\//i.test(url)) return { type: 0 };
  if (!senderIsPrivate && isPrivateUrl(url)) return { type: 0 };
  let origin = senderOrigin;
  if (!origin && sameOrigin && /^https?:/i.test(url)) {
    try { origin = new URL(url).origin; } catch {}
  }
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const opts = { credentials: sameOrigin ? 'include' : 'omit', cache: 'default', redirect: 'manual', signal };
  if (sameOrigin && referrer && /^https?:/i.test(referrer)) opts.referrer = referrer;
  const res = await fetch(url, opts);
  // Manual redirects have an opaque destination. Never follow them from the worker.
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return { type: 0 };
  if (!senderIsPrivate && res.url && isPrivateUrl(res.url)) return { type: 0 };
  if (!res.ok) {
    res.body?.cancel().catch(() => {});
    if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
    return { type: 0 };
  }
  const canExpose = /^data:/i.test(url)
    || (sameOrigin && (!res.url || isSameOriginUrl(res.url, origin)))
    || (res.headers.get('access-control-allow-origin') || '').trim() === '*';
  const copies = kind === 'bg' || kind === 'sprite';
  if (copies && !canExpose) {
    res.body?.cancel?.().catch(() => {});
    return { type: 0 };
  }
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const limit = type === 'image/svg+xml' ? MAX_SVG_BYTES : MAX_BYTES;
  if ((type && !type.startsWith('image/')) || Number(res.headers.get('content-length')) > limit) {
    res.body?.cancel().catch(() => {});
    return { type: 0 };
  }
  const buf = await readLimited(res.body, limit);
  if (!buf) return { type: 0 };
  const isSvg = type === 'image/svg+xml'
    || (!type && /\.svg(\?|#|$)/i.test(url) && /<svg[\s>]/i.test(decoder.decode(buf.slice(0, 512))));

  let result;
  if (isSvg && kind === 'tone') return { bright: false };
  if (isSvg) {
    if (buf.byteLength > MAX_SVG_BYTES) return { type: 0 };
    const text = decoder.decode(buf);
    if (/<!ENTITY\b/i.test(text)) return { type: 0 }; // XML entity expansion / XXE defense-in-depth
    const [w, h] = svgSize(text);
    // shouldInvertSVGImage: monochrome SVGs are adjusted like page content (neutralize), colourful ones kept.
    const paints = [...svgPaints(text)];
    const adjust = !svgSuitsDark(paints) && !svgIsColorful(paints) && !svgPaintsOpaqueBackdrop(text);
    result = { svg: true, type: !adjust ? 0 : paints.some(X.isVivid) ? 'vivid' : 'neutral', w, h };
  } else {
    const bitmap = await createImageBitmap(new Blob([buf], { type: type || 'image/png' }));
    try {
      if (kind === 'tone') {
        const crop = box && Number.isFinite(box.w) && Number.isFinite(box.h) ? coveredCrop(box, bitmap.width, bitmap.height) : null;
        const { bright, solid } = crop ? toneOf(bitmap, crop) : {};
        // Thin tiles and parts of a sprite are interface: flip them like any surface. Pictures only get dimmer.
        const part = crop && crop.w * crop.h < bitmap.width * bitmap.height / 2;
        const filter = part || Math.min(bitmap.width, bitmap.height) <= 64 ? FILTER.neutral : FILTER.dim;
        if (bright && canExpose && buf.byteLength <= MAX_SVG_BYTES) result = { bright, dataUrl: wrapper(buf, type, bitmap.width, bitmap.height, filter) };
        else result = { bright: !!bright && solid }; // the page can still multiply it with a gray, if nothing shines through
      } else result = { svg: false, type: classifyBitmap(bitmap), w: bitmap.width, h: bitmap.height };
    } finally {
      bitmap.close();
    }
  }
  if (result.type && copies) {
    result.dataUrl = wrapper(buf, isSvg ? 'image/svg+xml' : type, result.w, result.h, FILTER[kind === 'sprite' ? kind : result.type]);
  }
  const caching = res.headers.get('cache-control') || '';
  if (/\bno-store\b/i.test(caching)) result.noStore = true;
  if (!/\b(?:no-store|private)\b/i.test(caching)) result.keep = true; // may be remembered for the next visit
  return result;
}

// Reusable OffscreenCanvas shrunk back to 1x1 after idle to keep service-worker GPU/RAM near zero.
let workCanvas = null, workCtx = null, canvasShrinkTimer = 0;
function getCanvas(W, H) {
  if (!workCanvas) {
    workCanvas = new OffscreenCanvas(W, H);
    workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
  } else if (workCanvas.width !== W || workCanvas.height !== H) {
    workCanvas.width = W; workCanvas.height = H;
  } else {
    workCtx.clearRect(0, 0, W, H);
  }
  if (canvasShrinkTimer) clearTimeout(canvasShrinkTimer);
  canvasShrinkTimer = setTimeout(() => {
    canvasShrinkTimer = 0;
    if (workCanvas) { workCanvas.width = 1; workCanvas.height = 1; }
  }, 2000);
  return workCtx;
}

// The classifier's working buffer: <= 300 px, high-quality resampling, premultiplied RGBA.
function classifyBitmap(bitmap) {
  const s = Math.min(1, 300 / Math.max(bitmap.width, bitmap.height));
  const W = Math.max(1, Math.round(bitmap.width * s)), H = Math.max(1, Math.round(bitmap.height * s));
  const ctx = getCanvas(W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, W, H);
  return (typeof self !== 'undefined' ? self : globalThis).ADMClassifier.classifyStraightPixels(ctx.getImageData(0, 0, W, H).data, W, H).type;
}

// ---- SVG documents: computeIsSVGColorful / svgPaintsOpaqueBackdrop ----
const PAINT_RE = /(?:fill|stroke|stop-color|flood-color|lighting-color|color)\s*(?:=\s*["']|:\s*)([^"';}>]+)/gi;
const HEX_RE = /#[0-9a-f]{3,8}\b/gi;
const SVG_NONPAINT_ATTR_RE = /\b(?:id|href|xlink:href|clip-path|mask|filter|aria-labelledby|aria-describedby)\s*=\s*(?:"[^"]*"|'[^']*')/gi;
const SVG_ZERO_STOP_RE = /<stop\b[^<>]*\bstop-opacity\s*(?:=\s*["']?|:\s*)0(?:\.0+)?%?(?=["';\s/>])[^<>]*>/gi;
const SVG_URL_RE = /url\([^)]*\)/gi;
const SVG_META_TAGS = new Set(['metadata', 'title', 'desc', 'mask']);
const SVG_SKIP_TAGS = new Set(['defs', 'style', 'title', 'desc', 'metadata', 'clippath', 'mask', 'lineargradient', 'radialgradient', 'pattern', 'symbol', 'filter']);
const SVG_TAG_RE = /<svg[^>]*>/i;
const SVG_VIEWBOX_RE = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i;
const SVG_FIRST_EL_RE = /<(rect|path|circle|ellipse|polygon|g|a|image|use|text|line|polyline)\b[^>]*>/i;
const SVG_GROUP_BLOCK_RE = /\b(?:transform|mask|clip-path|filter)\s*=/i;
const SVG_WIDTH_RE = /\bwidth\s*=\s*["']?([\d.]+)/i;
const SVG_HEIGHT_RE = /\bheight\s*=\s*["']?([\d.]+)/i;
const SVG_RECT_ATTRS = Object.assign(Object.create(null), {
  transform: /\btransform\s*=\s*["']([^"']*)/i,
  mask: /\bmask\s*=\s*["']([^"']*)/i,
  'clip-path': /\bclip-path\s*=\s*["']([^"']*)/i,
  fill: /\bfill\s*=\s*["']([^"']*)/i,
  class: /\bclass\s*=\s*["']([^"']*)/i,
  width: /\bwidth\s*=\s*["']([^"']*)/i,
  height: /\bheight\s*=\s*["']([^"']*)/i,
});

// Linear-time O(n) comment & tag-block stripper (ASCII-only lowercasing keeps indices 1:1 with Unicode text).
function stripCommentsAndTags(text, tagSet) {
  const lower = text.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const isTagSep = (ch) => ch === 62 || ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 47;
  let out = '', pos = 0;
  while (pos < text.length) {
    const lt = text.indexOf('<', pos);
    if (lt < 0) { out += text.slice(pos); break; }
    if (text.startsWith('<!--', lt)) {
      out += text.slice(pos, lt);
      const end = text.indexOf('-->', lt + 4);
      if (end < 0) break;
      pos = end + 3;
      continue;
    }
    let j = lt + 1;
    while (j < text.length) {
      const ch = lower.charCodeAt(j);
      if ((ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 45) j++;
      else break;
    }
    const tag = lower.slice(lt + 1, j);
    if (tag && tagSet.has(tag) && isTagSep(lower.charCodeAt(j))) {
      out += text.slice(pos, lt);
      const openEnd = text.indexOf('>', j);
      if (openEnd < 0) break;
      if (text.charCodeAt(openEnd - 1) === 47) { pos = openEnd + 1; continue; } // self-closing
      const closeTag = '</' + tag;
      let searchFrom = openEnd + 1, closeIdx = -1;
      while (searchFrom < lower.length) {
        const idx = lower.indexOf(closeTag, searchFrom);
        if (idx < 0) break;
        const after = lower.charCodeAt(idx + closeTag.length);
        if (after === 62 || after === 32 || after === 9 || after === 10 || after === 13) { closeIdx = idx; break; }
        searchFrom = idx + closeTag.length;
      }
      if (closeIdx < 0) break;
      const closeEnd = text.indexOf('>', closeIdx + closeTag.length);
      if (closeEnd < 0) break;
      pos = closeEnd + 1;
      continue;
    }
    out += text.slice(pos, lt + 1);
    pos = lt + 1;
  }
  return out;
}

function stripNonPaintSvg(text) {
  return stripCommentsAndTags(text, SVG_META_TAGS)
    .replace(SVG_ZERO_STOP_RE, '')
    .replace(SVG_NONPAINT_ATTR_RE, '')
    .replace(SVG_URL_RE, '');
}
function* svgPaints(text) {
  const cleaned = stripNonPaintSvg(text);
  for (const m of cleaned.matchAll(PAINT_RE)) {
    const v = m[1].trim();
    const c = /^(none|currentcolor|inherit|transparent|url)/i.test(v) ? null : X.parseColor(v);
    if (c) yield c;
  }
  for (const m of cleaned.matchAll(HEX_RE)) { const c = X.parseColor(m[0]); if (c) yield c; }
  yield* X.extractColors(cleaned);
}
// WebCore::isColorfulSVGRoot / computeIsSVGColorful: returns true only when >= 4 distinct 8-bit hued
// colours (OKLCH chroma >= 0.05) appear in the SVG.
function svgIsColorful(paints) {
  const hued = new Set();
  for (const c of paints) {
    if (X.isHued(c)) hued.add(X.q8(c));
    if (hued.size >= 4) return true;
  }
  return false;
}
// Drawings that already work on a dark page: light or clearly colored ones, and badges that put light shapes on
// a dark one of their own. Shapes without any paint are black, so no paint at all means dark.
function svgSuitsDark(paints) {
  const lum = X.relativeLuminance;
  return paints.length > 0 && (paints.every(X.suitsDark) || (!X.suitsDark(paints[0]) && paints.some((c) => lum(c) > 0.8)));
}
// The first painted child (unwrapping <g>/<a>) is an axis-aligned rectangle covering the viewBox with an opaque fill.
function svgPaintsOpaqueBackdrop(text) {
  const tag = (SVG_TAG_RE.exec(text) || [''])[0];
  const vb = SVG_VIEWBOX_RE.exec(tag);
  if (!vb) return false; // SVGSVGElement::currentViewBoxRect() must be non-empty
  const w = +vb[1], h = +vb[2];
  if (!(w > 0 && h > 0)) return false;
  const body = stripCommentsAndTags(text, SVG_SKIP_TAGS);
  let pos = body.search(/<svg[\s>]/i);
  if (pos < 0) return false;
  pos = body.indexOf('>', pos) + 1;
  let first = null;
  for (let depth = 0; depth < 16; depth++) {
    const m = SVG_FIRST_EL_RE.exec(body.slice(pos));
    if (!m) return false;
    const t = m[1].toLowerCase();
    if (t === 'g' || t === 'a') {
      if (SVG_GROUP_BLOCK_RE.test(m[0])) return false;
      pos += m.index + m[0].length;
      continue;
    }
    first = m;
    break;
  }
  if (!first || first[1].toLowerCase() !== 'rect') return false;
  const rectTag = first[0];
  const attr = (n) => { const m = SVG_RECT_ATTRS[n].exec(rectTag); return m ? m[1] : null; };
  if (attr('transform') || attr('mask') || attr('clip-path')) return false;
  const full = (v, size) => v === '100%' || (v && parseFloat(v) >= size);
  let fill = attr('fill') || (/fill\s*:\s*([^;"']+)/i.exec(rectTag) || [])[1];
  if (!fill) {
    const cls = attr('class');
    if (cls) {
      const firstCls = cls.trim().split(/\s+/)[0];
      if (firstCls) {
        const esc = firstCls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const sm = new RegExp(`\\.${esc}\\s*\\{[^}]*\\bfill\\s*:\\s*([^;"'}]+)`, 'i').exec(text);
        if (sm) fill = sm[1];
      }
    }
  }
  fill = fill || '#000';
  const c = /none|transparent|currentcolor/i.test(fill) ? null : X.parseColor(fill.trim());
  return !!c && c[3] >= 1 && full(attr('width'), w) && full(attr('height'), h);
}
function svgSize(text) {
  const tag = (SVG_TAG_RE.exec(text) || [''])[0];
  const wm = SVG_WIDTH_RE.exec(tag), hm = SVG_HEIGHT_RE.exec(tag);
  let w = wm ? +wm[1] : 0, h = hm ? +hm[1] : 0;
  if (!w || !h) {
    const vb = SVG_VIEWBOX_RE.exec(tag);
    if (vb) { w = w || +vb[1]; h = h || +vb[2]; }
  }
  return [w || 300, h || 150];
}

// Background images cannot take a CSS filter without affecting the element's content, so they are
// re-served as an SVG that draws the original through the filter.
function wrapper(buf, type, w, h, filter) {
  const sw = Number.isFinite(w) && w > 0 ? w : 300;
  const sh = Number.isFinite(h) && h > 0 ? h : 150;
  const safeType = SAFE_IMAGE_MIME_RE.test(type) ? type : 'image/png';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${sw}" height="${sh}" viewBox="0 0 ${sw} ${sh}">`
    + `<filter id="n" color-interpolation-filters="sRGB">${filter}</filter>`
    + `<image width="${sw}" height="${sh}" filter="url(#n)" href="data:${safeType};base64,${base64(buf)}"/></svg>`;
  return 'data:image/svg+xml;base64,' + base64(encoder.encode(svg));
}
function base64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

(typeof self !== 'undefined' ? self : globalThis).ADMBackground = {
  classify, rememberImages, coveredCrop, fetchCss, handleMessage, isSameOriginUrl, isPrivateHost,
  svgIsColorful: (text) => svgIsColorful(svgPaints(text)),
  svgSuitsDark: (text) => svgSuitsDark([...svgPaints(text)]), svgPaintsOpaqueBackdrop,
};
