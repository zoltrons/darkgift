// Dark icons on a transparent or white background would vanish on a dark page. Small images are classified
// like Safari does, once per URL, and inverted with a filter (<img>) or a rewrapped copy (CSS backgrounds).
(function (global) {
  'use strict';
  const X = global.ADMColor, CL = global.ADMClassifier, C = X.C;
  const ATTR = 'data-adm-img', FILTER_ID = 'adm-keep-vivid';
  const MAX_VERDICTS = 1000, MAX_ICONS = 150, MAX_TRIES = 40;

  const isSvgUrl = (url) => /\.svg(\?|#|$)/i.test(url) || /^data:image\/svg/i.test(url);
  function invertibleSize(rect, vw = innerWidth, vh = innerHeight) {
    return rect.width > 0 && rect.height > 0 && rect.width <= C.MAX_INVERTIBLE_IMAGE && rect.height <= C.MAX_INVERTIBLE_IMAGE
      && rect.width < vw * C.SIGNIFICANT_IMAGE_FRACTION && rect.height < vh * C.SIGNIFICANT_IMAGE_FRACTION;
  }
  const canInvert = (url, rect) => (isSvgUrl(url) ? rect.width > 0 && rect.height > 0 : invertibleSize(rect));

  const whenIdle = (fn) => requestIdleCallback(fn, { timeout: 1000 });

  function create({ doc, isActive, known, learned, rootsFor }) {
    const verdicts = new Map(); // kind|url -> Promise of the classification
    const filters = new WeakMap();
    let canvas = null;

    function classifyLocally(img) {
      const s = Math.min(1, 300 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * s)), h = Math.max(1, Math.round(img.naturalHeight * s));
      canvas ||= doc.createElement('canvas').getContext('2d', { willReadFrequently: true });
      canvas.canvas.width = w; canvas.canvas.height = h;
      canvas.imageSmoothingQuality = 'high';
      canvas.drawImage(img, 0, 0, w, h);
      return CL.classifyStraightPixels(canvas.getImageData(0, 0, w, h).data, w, h);
    }

    function verdict(kind, url, img = null, box = undefined) {
      const key = `${kind}|${url}|${box ? JSON.stringify(box) : ''}`;
      let result = verdicts.get(key);
      if (result) return result;
      if (img && !isSvgUrl(url)) {
        try { result = Promise.resolve(classifyLocally(img)); } catch {} // cross-origin pixels: ask the worker
      }
      result ||= chrome.runtime.sendMessage({ type: 'classify', kind, url, box, referrer: location.href }).catch(() => null).then((res) => {
        if (!res || res.noStore) verdicts.delete(key);
        return res;
      });
      if (verdicts.size >= MAX_VERDICTS) verdicts.delete(verdicts.keys().next().value);
      if (key.length <= 4000) verdicts.set(key, result);
      return result;
    }

    // The filter has to be part of the image's own tree: a strict CSP blocks one that comes from a data: URL.
    function addFilter(root) {
      if (root.getElementById(FILTER_ID)) return;
      const svg = doc.importNode(new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg"><filter id="${FILTER_ID}" color-interpolation-filters="sRGB">${X.KEEP_VIVID}</filter></svg>`, 'image/svg+xml').documentElement, true);
      svg.style.display = 'none';
      (root.body || root.documentElement || root).append(svg); // React 18 renders the whole page again over a stranger in <html>
      filters.set(root, svg);
    }
    function removeFilter(root) {
      filters.get(root)?.remove();
      filters.delete(root);
    }

    async function apply(img, rect) {
      const url = img.currentSrc || img.src;
      let type = 0;
      if (url && canInvert(url, rect) && !img.closest('[data-adm-light]')) {
        type = known(url);
        if (type === undefined) {
          await new Promise(whenIdle); // decoding and counting pixels can wait for the page
          if (!isActive() || url !== (img.currentSrc || img.src)) return;
          const result = await verdict('img', url, img);
          type = result?.type || 0;
          if (result?.keep && !result.noStore) learned(url, String(type));
        }
        if (type === '0') type = 0;
      }
      if (!isActive() || url !== (img.currentSrc || img.src)) return;
      if (type === 'vivid' && img.isConnected) addFilter(img.getRootNode());
      if (type) img.setAttribute(ATTR, type); else if (img.hasAttribute(ATTR)) img.removeAttribute(ATTR);
    }

    // The observer hands over rects Blink has already computed; asking for them would force a layout per image.
    const near = new IntersectionObserver((entries) => {
      for (const { target, boundingClientRect, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        near.unobserve(target);
        // Not loaded yet: the load event brings it back here.
        if (isActive() && target.complete && target.naturalWidth) apply(target, boundingClientRect);
      }
    }, { rootMargin: '600px' });
    // Called again on every load event, so a new source is judged again.
    const check = (img) => { near.unobserve(img); near.observe(img); };

    const hasText = (e) => /\S/.test(e.textContent) && !/^-\d{3,}/.test(getComputedStyle(e).textIndent);
    const visible = (use) => {
      if (use.elements) {
        for (const el of use.elements()) if (hasText(el) && el.getClientRects().length) return [el];
        return [];
      }
      try {
        // Pseudo-elements have no box to measure, states may not apply right now: look at the element itself.
        const plain = use.selector.replace(/::?(?:before|after|hover|focus(?:-visible|-within)?|active|visited|link)\b/g, '');
        const els = [];
        for (const root of rootsFor(use.key)) {
          const matches = root.querySelectorAll(plain);
          for (let i = 0; i < Math.min(matches.length, 40); i++) {
            if (matches[i].getClientRects().length) els.push(matches[i]);
            if (els.length === 8) return els;
          }
        }
        return els;
      } catch { return []; }
    };

    // The box a rule paints its image into. When the rule does not apply right now (:hover, a selected tab), the
    // element shows another image, so its own values would describe the wrong part of a sprite.
    function paintedBox(el, use, pseudo = '') {
      const cs = getComputedStyle(el, pseudo || null), { width, height } = pseudo ? { width: parseFloat(cs.width), height: parseFloat(cs.height) } : el.getBoundingClientRect();
      let applies = false;
      try { applies = !use.selector || el.matches(use.selector.replace(/::?(?:before|after)\b/g, '')) && (cs.backgroundImage.includes(use.url) || cs.backgroundImage.includes('url("data:')); } catch {}
      const pick = (own, now, initial) => (applies || !own ? now : own === 'initial' ? initial : own);
      return {
        w: Math.round(width), h: Math.round(height),
        position: pick(use.position, cs.backgroundPosition, '0% 0%'), size: pick(use.size, cs.backgroundSize, 'auto'), repeat: pick(use.repeat, cs.backgroundRepeat, 'repeat'),
      };
    }

    // A sprite can hold white icons for dark bars next to dark ones. Is the part inside the box one or the other?
    async function partOf(el, use, pseudo) {
      try {
        const box = paintedBox(el, use, pseudo), img = new Image();
        if (!(box.w > 0 && box.h > 0 && box.w <= 300 && box.h <= 300)) return 'unknown';
        img.src = use.url;
        await img.decode();
        let [w, h = 'auto'] = box.size.split(' ').map((v) => (v === 'auto' ? v : /px$/.test(v) ? parseFloat(v) : NaN));
        if (w === 'auto') w = h === 'auto' ? img.naturalWidth : img.naturalWidth * h / img.naturalHeight;
        if (h === 'auto') h = img.naturalHeight * w / img.naturalWidth;
        const at = (pos, room) => (/px$/.test(pos) ? parseFloat(pos) : room * parseFloat(pos) / 100);
        const [x, y] = box.position.split(' '), ctx = new OffscreenCanvas(box.w, box.h).getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, at(x, box.w - w), at(y, box.h - h), w, h);
        const px = ctx.getImageData(0, 0, box.w, box.h).data; // throws for a foreign image
        let solid = 0, light = 0;
        for (let i = 0; i < px.length; i += 4) {
          if (px[i + 3] < 100) continue;
          solid++;
          if (X.suitsDark([px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, 1])) light++;
        }
        // The edge of a neighbor often reaches into the box.
        return solid < 4 ? 'empty' : light >= solid * 2 / 3 ? 'light' : light <= solid / 3 ? 'dark' : 'unknown';
      } catch { return 'unknown'; }
    }

    // Looks at background images once: small dark icons get an inverted copy, light images under text a dark one.
    // found(kind, key, copy, keep) runs as soon as each answer is in; copy is null when nothing has to change.
    const hidden = new Map(); // key -> use; nothing on screen uses them yet (closed menus, other tabs)
    function inspect(candidates, found) {
      let left = MAX_ICONS;
      for (const [key, use] of [...candidates]) { // a copy, because candidates may be the hidden list itself
        if (!left--) break;
        candidates.delete(key);
        if (/^data:/.test(use.url) && use.url.length > 1e6) {
          if (use.elements) found('bright', key, null);
          continue;
        }
        const els = visible(use), el = els[0];
        if (!el) {
          use.tries = (use.tries || 0) + 1;
          if (use.tries <= MAX_TRIES) hidden.set(key, use);
          else if (use.elements) found('bright', key, null);
          continue;
        }
        const pseudo = /:(?:before|after)\b/.exec(use.selector)?.[0];
        const texts = pseudo ? [] : els.filter(hasText);
        if (texts.length) {
          // One rule can put different parts of a sprite behind different elements: only act when all agree.
          Promise.all(texts.map((e) => verdict('tone', use.url, null, paintedBox(e, use)))).then((all) => {
            if (all.every(Boolean)) found('bright', key, all.every((res) => res.bright) ? all[0].dataUrl || '' : null, all.every((res) => res.keep));
            else if (use.elements) found('bright', key, null);
          });
        } else if (use.selector && (pseudo || canInvert(use.url, el.getBoundingClientRect()))) {
          verdict('bg', use.url).then(async (res) => { if (!res) return;
            const parts = res.dataUrl ? await Promise.all(els.map((e) => partOf(e, use, pseudo))) : [];
            const needsSprite = parts.includes('light') && !parts.includes('unknown');
            const sprite = needsSprite ? await verdict('sprite', use.url) : null;
            found('icon', use.url, res.dataUrl || null, res.keep);
            found('icon', key, sprite?.dataUrl || null, sprite?.keep);
            found('use', key, sprite?.dataUrl ? 'sprite' : res.dataUrl ? 'icon' : 'no', res.keep && (!needsSprite || sprite?.keep));
          });
        }
      }
    }

    return { check, inspect, hidden, removeFilter };
  }

  global.ADMImages = { create, ATTR, FILTER_ID };
})(globalThis);
