// Dark icons on a transparent or white background would vanish on a dark page. Small images are classified
// like Safari does, once per URL, and inverted with a filter (<img>) or a rewrapped copy (CSS backgrounds).
(function (global) {
  'use strict';
  const X = global.ADMColor, CL = global.ADMClassifier, C = X.C;
  const ATTR = 'data-adm-img';
  const MAX_VERDICTS = 1000, MAX_ICONS = 150, MAX_TRIES = 40;

  const isSvgUrl = (url) => /\.svg(\?|#|$)/i.test(url) || /^data:image\/svg/i.test(url);
  function invertibleSize(rect, vw = innerWidth, vh = innerHeight) {
    return rect.width > 0 && rect.height > 0 && rect.width <= C.MAX_INVERTIBLE_IMAGE && rect.height <= C.MAX_INVERTIBLE_IMAGE
      && rect.width < vw * C.SIGNIFICANT_IMAGE_FRACTION && rect.height < vh * C.SIGNIFICANT_IMAGE_FRACTION;
  }

  const whenIdle = (fn) => requestIdleCallback(fn, { timeout: 1000 });

  // known: url -> filter type from an earlier visit; learned(url, type) reports new ones.
  function create({ doc, isActive, known, learned }) {
    const verdicts = new Map(); // kind|url -> Promise of the classification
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
      verdicts.set(key, result);
      return result;
    }

    async function apply(img, rect) {
      const url = img.currentSrc || img.src;
      let type = 0;
      if (url && invertibleSize(rect)) {
        type = known.get(url);
        if (type === undefined) {
          await new Promise(whenIdle); // decoding and counting pixels can wait for the page
          type = String((await verdict('img', url, img))?.type || 0);
          learned(url, type);
        }
        if (type === '0') type = 0;
      }
      if (!isActive() || url !== (img.currentSrc || img.src)) return;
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

    const visible = (selector) => {
      try {
        // Pseudo-elements have no box to measure, states may not apply right now: look at the element itself.
        const plain = selector.replace(/::?(?:before|after|hover|focus(?:-visible|-within)?|active|visited|link)\b/g, '');
        return [...doc.querySelectorAll(plain)].slice(0, 40).filter((el) => el.getClientRects().length).slice(0, 8);
      } catch { return []; }
    };

    // The box a rule paints its image into. When the rule does not apply right now (:hover, a selected tab), the
    // element shows another image, so its own values would describe the wrong part of a sprite.
    function paintedBox(el, use) {
      const cs = getComputedStyle(el), { width, height } = el.getBoundingClientRect();
      let applies = false;
      try { applies = !use.selector || el.matches(use.selector) && (cs.backgroundImage.includes(use.url) || cs.backgroundImage.includes('url("data:')); } catch {}
      const pick = (own, now, initial) => (applies || !own ? now : own === 'initial' ? initial : own);
      return {
        w: Math.round(width), h: Math.round(height),
        position: pick(use.position, cs.backgroundPosition, '0% 0%'), size: pick(use.size, cs.backgroundSize, 'auto'), repeat: pick(use.repeat, cs.backgroundRepeat, 'repeat'),
      };
    }

    // Looks at background images once: small dark icons get an inverted copy, light images under text a dark one.
    // found(kind, key, copy, keep) runs as soon as each answer is in; copy is null when nothing has to change.
    const hidden = new Map(); // key -> use; nothing on screen uses them yet (closed menus, other tabs)
    function inspect(candidates, found) {
      let left = MAX_ICONS;
      for (const [key, use] of [...candidates]) { // a copy, because candidates may be the hidden list itself
        if (!left--) break;
        candidates.delete(key);
        if (/^data:/.test(use.url) && use.url.length > 1e6) continue;
        const els = use.el ? [use.el.deref()].filter((e) => e?.getClientRects().length) : visible(use.selector), el = els[0];
        if (!el) {
          use.tries = (use.tries || 0) + 1;
          if (use.tries <= MAX_TRIES) hidden.set(key, use);
          continue;
        }
        const pseudo = /:(?:before|after)/.test(use.selector);
        const hasText = (e) => /\S/.test(e.textContent) && !/^-\d{3,}/.test(getComputedStyle(e).textIndent);
        const texts = pseudo ? [] : els.filter(hasText);
        if (texts.length) {
          // One rule can put different parts of a sprite behind different elements: only act when all agree.
          Promise.all(texts.map((e) => verdict('tone', use.url, null, paintedBox(e, use)))).then((all) => {
            if (all.every(Boolean)) found('bright', key, all.every((res) => res.bright) ? all[0].dataUrl || '' : null, all[0].keep);
          });
        } else if (use.selector && (pseudo || invertibleSize(el.getBoundingClientRect()))) {
          verdict('bg', use.url).then((res) => { if (!res) return;
            found('icon', use.url, res.dataUrl || null, res.keep);
            found('use', key, null); // answered for this rule only: elsewhere the same picture may lie under text
          });
        }
      }
    }

    return { check, inspect, hidden };
  }

  global.ADMImages = { create, ATTR };
})(globalThis);
