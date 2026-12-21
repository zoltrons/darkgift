// Port of WebCore::PageAppearanceEstimator (Safari 27.3) and the opt-out checks of
// Page::updatePredominantPageAppearanceIfNeeded.
(function (global) {
  'use strict';
  const X = global.ADMColor;
  const T = X.C.LUM_THRESHOLD;

  // PredominantPageAppearance values seen in the binary.
  const Appearance = { Unknown: 0, Light: 1, Dark: 2, SupportsDark: 3, LightOnly: 4 };

  const WHITE = [1, 1, 1, 1];
  const REPLACED = new Set(['IMG', 'VIDEO', 'CANVAS', 'svg', 'IFRAME', 'EMBED', 'OBJECT', 'PICTURE']);
  const NON_VISUAL = new Set(['HEAD', 'SCRIPT', 'STYLE', 'LINK', 'META', 'TITLE', 'BASE', 'NOSCRIPT', 'TEMPLATE']);

  // Document::useDarkAppearance / color-scheme "only light" checks on <html>, <body> and the meta tag.
  function optOut(doc, osDark) {
    const scheme = (el) => (el ? getComputedStyle(el).colorScheme || 'normal' : 'normal');
    const meta = doc.querySelector('meta[name="color-scheme" i]');
    const values = [scheme(doc.documentElement), scheme(doc.body), meta ? meta.content : ''];
    for (let i = 0; i < values.length; i++) {
      const s = values[i].toLowerCase();
      if (/\bdark\b/.test(s) && osDark) return Appearance.SupportsDark;
      if (/\bonly\b/.test(s) && /\blight\b/.test(s) && !/\bdark\b/.test(s)) return Appearance.LightOnly;
    }
    return null;
  }

  const hasBgImage = (cs) => {
    const bi = cs.backgroundImage;
    return bi !== 'none' && bi.indexOf('url(') >= 0;
  };

  // computeRootBackgroundColor: html background over white, or body over white when html has no background.
  function computeRootBackground(doc) {
    const html = doc.documentElement, body = doc.body;
    const h = X.parseColor(getComputedStyle(html).backgroundColor);
    const b = body ? X.parseColor(getComputedStyle(body).backgroundColor) : null;
    if (!h) return { color: X.blendSourceOver(WHITE, b || [0, 0, 0, 0]), bodyIsRoot: true, hasAuthoredBg: !!b, bodyBg: b };
    return { color: X.blendSourceOver(WHITE, h), bodyIsRoot: false, hasAuthoredBg: true, bodyBg: b };
  }

  // computeRootBackgroundColor + bodyIfPaintsOwnBackgroundColor, blended source-over (for style estimate & rootCtx).
  function rootBackground(doc) {
    const base = computeRootBackground(doc);
    const color = !base.bodyIsRoot && base.bodyBg ? X.blendSourceOver(base.color, base.bodyBg) : base.color;
    return { color, bodyIsRoot: base.bodyIsRoot, hasAuthoredBg: base.hasAuthoredBg };
  }

  function vote(dark, light, weight) {
    return dark + light > 0 ? { score: (weight * dark) / (dark + light), weight } : { score: 0, weight: 0 };
  }

  function decide(parts) {
    let score = 0, weight = 0;
    for (let i = 0; i < parts.length; i++) { score += parts[i].score; weight += parts[i].weight; }
    if (!weight) return null;
    const r = score / weight;
    if (r > 0.6) return Appearance.Dark;
    if (r < 0.4) return Appearance.Light;
    return null;
  }

  // estimateFromStyle(): root colour (weight 4), text colour by characters (weight 2, >= 100 chars),
  // element backgrounds (weight 1, >= 3 samples). BFS over the tree, 5000 nodes / 300 samples.
  function estimateFromStyle(doc) {
    const root = rootBackground(doc);
    let rootDark = 0, rootLight = 0;
    if (root.color[3] >= 0.3) {
      const L = X.relativeLuminance(root.color);
      if (L < T) rootDark = 1; else if (L > 0.5) rootLight = 1;
    }
    let lightChars = 0, darkChars = 0, darkBg = 0, lightBg = 0, textSamples = 0, bgSamples = 0;
    const queue = [doc.documentElement];
    const queueColor = [null];
    for (let i = 0, visited = 0; i < queue.length && visited < 5000 && textSamples + bgSamples <= 299; i++, visited++) {
      const node = queue[i];
      if (node.nodeType === 3) {
        const text = node.data;
        if (!text.trim()) continue;
        const c = X.parseColor(queueColor[i] || getComputedStyle(node.parentElement).color);
        if (!c || c[3] < 0.3) continue;
        const L = X.relativeLuminance(c);
        if (L > 0.6) lightChars += text.length; else if (L < 0.4) darkChars += text.length;
        textSamples++;
        continue;
      }
      if (NON_VISUAL.has(node.tagName)) continue;
      const cs = getComputedStyle(node);
      if (cs.display === 'none') continue;
      const nodeColor = cs.color;
      for (let child = node.firstChild; child; child = child.nextSibling) {
        const nt = child.nodeType;
        if (nt === 1) {
          if (!NON_VISUAL.has(child.tagName)) { queue.push(child); queueColor.push(null); }
        } else if (nt === 3 && child.data.trim()) {
          queue.push(child); queueColor.push(nodeColor);
        }
      }
      if (node === doc.documentElement || node === doc.body) continue;
      if (cs.visibility !== 'visible' || +cs.opacity < 0.3 || hasBgImage(cs)) continue;
      const bgStr = cs.backgroundColor;
      if (bgStr === 'rgba(0, 0, 0, 0)') continue;
      const bg = X.parseColor(bgStr);
      if (!bg || bg[3] < 0.3) continue;
      const L = X.relativeLuminance(bg);
      if (L < T) darkBg++; else if (L > 0.5) lightBg++;
      bgSamples++;
    }
    return decide([
      vote(rootDark, rootLight, 4),
      darkChars + lightChars >= 100 ? vote(lightChars, darkChars, 2) : vote(0, 0, 0),
      darkBg + lightBg >= 3 ? vote(darkBg, lightBg, 1) : vote(0, 0, 0),
    ]);
  }

  // ---- disjoint-rectangle region (stand-in for WebCore::Region) ----
  const rectArea = (r) => Math.max(0, r.r - r.l) * Math.max(0, r.b - r.t);
  function subtractRectInto(a, s, out) {
    if (s.l >= a.r || s.r <= a.l || s.t >= a.b || s.b <= a.t) { out.push(a); return; }
    if (s.t > a.t) out.push({ l: a.l, t: a.t, r: a.r, b: s.t });
    if (s.b < a.b) out.push({ l: a.l, t: s.b, r: a.r, b: a.b });
    const t = a.t > s.t ? a.t : s.t, b = a.b < s.b ? a.b : s.b;
    if (s.l > a.l) out.push({ l: a.l, t, r: s.l, b });
    if (s.r < a.r) out.push({ l: s.r, t, r: a.r, b });
  }
  class Region {
    constructor() { this.rects = []; }
    minus(rect) {
      let parts = [rect];
      const rects = this.rects;
      for (let i = 0; i < rects.length && parts.length; i++) {
        const c = rects[i], next = [];
        for (let j = 0; j < parts.length; j++) subtractRectInto(parts[j], c, next);
        parts = next;
      }
      return parts;
    }
    add(rect) {
      if (this.rects.length >= 2000) return;
      const rem = this.minus(rect);
      for (let i = 0; i < rem.length; i++) this.rects.push(rem[i]);
    }
    area() {
      let s = 0;
      for (let i = 0; i < this.rects.length; i++) s += rectArea(this.rects[i]);
      return s;
    }
  }

  function pageRect(el, area, sx, sy) {
    const b = el.getBoundingClientRect();
    const l = Math.max(b.left + sx, area.l), t = Math.max(b.top + sy, area.t);
    const r = Math.min(b.right + sx, area.r), bot = Math.min(b.bottom + sy, area.b);
    return r > l && bot > t ? { l, t, r, b: bot } : null;
  }

  // estimateAfterLayout(): first three viewport heights; up to 300 candidate boxes processed top-most
  // first, each counting only its still-visible area; leftover area belongs to the root background.
  function estimateAfterLayout(doc) {
    const docH = Math.max(doc.documentElement.scrollHeight, innerHeight);
    const area = { l: 0, t: 0, r: innerWidth, b: Math.min(docH, innerHeight * 3) };
    const total = rectArea(area);
    if (!total) return null;
    const sx = scrollX, sy = scrollY;

    // Start from computeRootBackgroundColor (without double-blending body when html paints its own bg).
    const base = computeRootBackground(doc);
    let root = base.color;
    const body = doc.body;
    let bodyIsRoot = base.bodyIsRoot;
    if (body && !bodyIsRoot) {
      const br = pageRect(body, area, sx, sy);
      if (br && rectArea(br) >= 0.9 * total) {
        if (base.bodyBg) root = X.blendSourceOver(root, base.bodyBg);
        bodyIsRoot = true;
      }
    }

    const candidates = [];
    const images = new Region();
    const minBgArea = 0.01 * total, minImgArea = 0.05 * total;
    const stack = [body || doc.documentElement];
    while (stack.length && candidates.length < 300) {
      const el = stack.pop();
      if (NON_VISUAL.has(el.tagName)) continue;
      if (el === doc.documentElement || (el === body && bodyIsRoot)) {
        const ch = el.children;
        for (let i = ch.length - 1; i >= 0; i--) stack.push(ch[i]);
        continue;
      }
      const cs = getComputedStyle(el);
      if (cs.display === 'none') continue; // skips entire hidden subtree
      const ch = el.children;
      for (let i = ch.length - 1; i >= 0; i--) stack.push(ch[i]);
      if (cs.visibility !== 'visible' || +cs.opacity < 0.5) continue;
      const rect = pageRect(el, area, sx, sy);
      if (!rect) continue;
      if (REPLACED.has(el.tagName)) {
        candidates.push({ rect, color: false, opaque: true });
        if (rectArea(rect) >= minImgArea) images.add(rect);
        continue;
      }
      if (hasBgImage(cs)) { candidates.push({ rect, color: false, opaque: true }); continue; }
      const bgStr = cs.backgroundColor;
      if (bgStr === 'rgba(0, 0, 0, 0)') continue;
      const bg = X.parseColor(bgStr);
      if (!bg || bg[3] < 0.3 || rectArea(rect) < minBgArea) continue;
      candidates.push({ rect, color: true, lum: X.relativeLuminance(bg), opaque: bg[3] >= 1 });
    }

    const covered = new Region();
    let dark = 0, light = 0;
    for (let i = candidates.length - 1; i >= 0; i--) {
      const c = candidates[i];
      if (c.color) {
        const parts = covered.minus(c.rect);
        let vis = 0;
        for (let j = 0; j < parts.length; j++) vis += rectArea(parts[j]);
        if (c.lum < T) dark += vis; else if (c.lum > 0.5) light += vis;
      }
      if (c.opaque) covered.add(c.rect);
    }
    if (root[3] >= 0.3) {
      const rest = Math.max(0, total - covered.area());
      const L = X.relativeLuminance(root);
      if (L < T) dark += rest; else if (L > 0.5) light += rest;
    }
    if (images.area() / total > 0.9) return Appearance.Unknown;
    if (!(dark + light)) return null;
    const r = dark / (dark + light);
    return r > 0.6 ? Appearance.Dark : r < 0.4 ? Appearance.Light : null;
  }

  global.ADMEstimator = { Appearance, optOut, estimateFromStyle, estimateAfterLayout, rootBackground };
})(globalThis);
