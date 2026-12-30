// Color math recovered from Safari 27.3 WebCore (AppleNeutralize / AXCustomColorModeController).
// Shared by the content script (window) and the service worker (importScripts).
// roles and roleCss() map one color by what it paints, without looking at the element it lands on.
(function (global) {
  'use strict';

  // Settings::Settings defaults (WebCore, macOS 27.3).
  const C = {
    INVERT_STRENGTH: 0.88,        // axCustomColorInvertStrength  (matrix "a")
    WHITE_POINT: 0.12,            // axCustomColorWhitePoint      (matrix "b": what white maps to)
    LUM_THRESHOLD: 0.375,         // axCustomColorInvertLuminanceThreshold
    HUED_CHROMA: 0.05,            // huedColor (OKLCH chroma)
    MAX_INVERTIBLE_IMAGE: 260,    // shouldInvertContentImageIgnoringBackdrop
    SIGNIFICANT_IMAGE_FRACTION: 0.4, // hasSignificantSize
  };
  // Not Safari's: it corrects each text against its measured backdrop. Bounding the OKLCH lightness of
  // every surface and every text gives white text >= 4.5:1 on any surface without measuring anything.
  const DARK_TEXT = 0.3, MIN_TEXT = 0.7, MAX_SURFACE = 0.55, MAX_LINE = 0.6, GRAY_SPREAD = 0.2;

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  // Exact port of WebCore::Style::AppleInvertLightness::hueRotate (HSL based, not feColorMatrix).
  function hueRotate([r, g, b, alpha], amount) {
    const min = Math.min(r, g, b), max = Math.max(r, g, b);
    const chroma = max - min;
    const lightness = 0.5 * (max + min);
    let saturation;
    if (!chroma) saturation = 0;
    else if (lightness <= 0.5) saturation = chroma / (max + min);
    else saturation = chroma / (2 - (max + min));
    if (!saturation) return [lightness, lightness, lightness, alpha];

    let hue;
    if (max === r) hue = 60 * ((g - b) / chroma) + 360;
    else if (max === g) hue = 60 * ((b - r) / chroma) + 120;
    else hue = 60 * ((r - g) / chroma) + 240;
    if (hue >= 360) hue -= 360;
    hue = ((hue / 360) + amount) % 1;

    const t2 = lightness <= 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
    const t1 = 2 * lightness - t2;
    hue *= 6;
    const calc = (h) => {
      if (h < 0) h += 6; else if (h >= 6) h -= 6;
      if (h < 1) return t1 + (t2 - t1) * h;
      if (h < 3) return t2;
      if (h < 4) return t1 + (t2 - t1) * (4 - h);
      return t1;
    };
    return [calc(hue + 2), calc(hue), calc(hue - 2), alpha];
  }

  // computeNeutralizeFilter: 5x3 matrix rows  [K_c - a, ...offdiag..., 0, a + b]
  // with K = (0.03, 0.059, -0.089). a=0.8,b=0.2 reproduces the open-source toDarkModeMatrix.
  function neutralizeMatrix(a = C.INVERT_STRENGTH, b = C.WHITE_POINT) {
    return [
      [0.03 - a, 0.059, -0.089, 0, a + b],
      [0.03, 0.059 - a, -0.089, 0, a + b],
      [0.03, 0.059, -0.089 - a, 0, a + b],
    ];
  }

  // AppleNeutralize::transformColor: hue-rotate 180deg, apply matrix, clamp. Alpha untouched.
  function neutralize(rgba, a = C.INVERT_STRENGTH, b = C.WHITE_POINT) {
    const [r, g, bl, al] = hueRotate(rgba, 0.5);
    const k = 0.03 * r + 0.059 * g - 0.089 * bl + a + b;
    return [clamp01(k - a * r), clamp01(k - a * g), clamp01(k - a * bl), al];
  }

  // Visible on a dark page as it is: light, or clearly colored.
  const suitsDark = (c) => relativeLuminance(c) >= C.LUM_THRESHOLD || (isHued(c) && relativeLuminance(c) >= 0.05);
  // For drawings that mix dark ink with a brand color: flips like the "neutral" filter in content.js, but leaves
  // vivid colors of middling luminance as they are. Brighter ones still flip, since dark text may lie on them.
  // No CSS filter function can tell colors apart. The discrete tables cut at multiples of 0.2 (spread) and 0.05 (luminance).
  const isVivid = (c) => {
    const y = relativeLuminance(c);
    return c[3] > 0 && Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) >= GRAY_SPREAD && y >= 0.05 && y < 0.35;
  };
  const keepFilter = (more) => '<feColorMatrix values=".506 -1.259 -.127 0 1 -.374 -.379 -.127 0 1 -.374 -1.259 .753 0 1 0 0 0 1 0" result="flipped"/>'
    + '<feColorMatrix in="SourceGraphic" values="1 -1 0 0 0 0 1 -1 0 0 -1 0 1 0 0 0 0 0 1 0"/>' // positive parts add up to max - min
    + '<feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 1 1 0 0"/>'
    + '<feComponentTransfer result="hued"><feFuncA type="discrete" tableValues="0 1 1 1 1"/></feComponentTransfer>'
    + '<feColorMatrix in="SourceGraphic" color-interpolation-filters="linearRGB" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .2126 .7152 .0722 0 0" result="luminance"/>'
    + '<feComponentTransfer><feFuncA type="discrete" tableValues="0 1 1 1 1 1 1 0 0 0 0 0 0 0 0 0 0 0 0 0"/></feComponentTransfer>'
    + '<feComposite in2="hued" operator="in" result="kept"/>' + more
    + '<feComposite in="flipped" in2="kept" operator="out" result="rest"/>'
    + '<feComposite in="SourceGraphic" in2="kept" operator="in"/>'
    + '<feComposite in2="rest" operator="arithmetic" k2="1" k3="1"/>';
  const KEEP_VIVID = keepFilter('');
  // For sprites with white icons for dark bars next to dark icons: only what is dark flips.
  const KEEP_LIGHT = keepFilter('<feComponentTransfer in="luminance"><feFuncA type="discrete" tableValues="0 0 0 0 0 0 0 1 1 1 1 1 1 1 1 1 1 1 1 1"/></feComponentTransfer>'
    + '<feComposite in2="kept" operator="over" result="kept"/>');

  // WebCore relativeLuminance: sRGB -> linear -> XYZ(D65).Y, emulating WebKit's float32 maths
  // (float constants, fused multiply-add chain R, G, B); matches Safari to the last bit in 296/300 samples.
  const F = Math.fround, K0 = F(0.04045), K1 = F(12.92), K2 = F(0.055), K3 = F(1.055), K4 = F(2.4);
  const MY = [F(0.21263900587151036), F(0.71516867876775593), F(0.072192315360733715)];
  const toLinearSlow = (c) => (c <= K0 ? F(c / K1) : F(Math.pow(F(F(c + K2) / K3), K4)));
  const F8 = new Float32Array(256), LIN8 = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const f = F(i / 255); F8[i] = f; LIN8[i] = toLinearSlow(f); }
  const toLinear = (c0) => {
    const f = F(c0);
    const idx = (f * 255 + 0.5) | 0;
    return (idx & ~255) === 0 && F8[idx] === f ? LIN8[idx] : toLinearSlow(f);
  };
  function relativeLuminance([r, g, b]) {
    let y = F(MY[0] * toLinear(r));
    y = F(MY[1] * toLinear(g) + y);
    return F(MY[2] * toLinear(b) + y);
  }
  // ColorBlending.cpp blendSourceOver, in 8-bit like WebKit.
  function blendSourceOver(backdrop, source) {
    if (!backdrop || backdrop[3] <= 0 || source[3] >= 1) return source;
    if (source[3] <= 0) return backdrop;
    const B = backdrop.map((v) => Math.round(v * 255)), S = source.map((v) => Math.round(v * 255));
    if (!B[3] || S[3] === 255) return source;
    if (!S[3]) return backdrop;
    const d = 255 * (B[3] + S[3]) - B[3] * S[3];
    const mix = (bc, sc) => Math.trunc((bc * B[3] * (255 - S[3]) + 255 * S[3] * sc) / d) / 255;
    return [mix(B[0], S[0]), mix(B[1], S[1]), mix(B[2], S[2]), Math.min(255, Math.trunc(d / 255)) / 255];
  }

  const q8 = (c) => (((c[0] * 255 + 0.5) | 0) << 16) | (((c[1] * 255 + 0.5) | 0) << 8) | ((c[2] * 255 + 0.5) | 0);

  // huedColor: OKLCH chroma >= 0.05 means the color carries meaning (brand, status...).
  function toOklab([r, g, b]) {
    const R = toLinear(r), G = toLinear(g), B = toLinear(b);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
  }
  const fromLinear = (c) => clamp01(c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  function fromOklab([L, A, B], alpha) {
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
    return [
      fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
      fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
      fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
      alpha,
    ];
  }
  function oklchChroma(c) { const [, a, b] = toOklab(c); return Math.hypot(a, b); }
  const isHued = (c) => c[3] > 0 && oklchChroma(c) >= C.HUED_CHROMA;

  // ---- color roles: b surface, t text, l line, f svg paint ----
  function clampLightness(c, lo, hi) {
    const lab = toOklab(c);
    if (lab[0] >= lo && lab[0] <= hi) return c;
    lab[0] = Math.min(hi, Math.max(lo, lab[0]));
    return fromOklab(lab, c[3]);
  }
  // Plain 2.2 gamma, because roleCss() below has to land on the same side of each threshold.
  const lum22 = ([r, g, b]) => 0.2126 * r ** 2.2 + 0.7152 * g ** 2.2 + 0.0722 * b ** 2.2;
  const roles = {
    b: (c) => clampLightness(lum22(c) >= C.LUM_THRESHOLD ? neutralize(c) : c, 0, MAX_SURFACE),
    t: (c) => clampLightness(lum22(c) < DARK_TEXT ? neutralize(c) : c, MIN_TEXT, 1),
    l: (c) => clampLightness(neutralize(c), 0, MAX_LINE),
    f: (c) => (lum22(c) < DARK_TEXT && Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) <= GRAY_SPREAD
      ? neutralize(c) : c),
    // p: grays inside a drawing that brings its own light background, such as a chart. They all flip together.
    p: (c) => (Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) <= GRAY_SPREAD ? neutralize(c) : c),
  };
  // The same roles as relative colors. Blink runs them at computed-value time, so var(), raw channel lists
  // and light-dark() need no variable tracking here. HSL hue + 180deg is max + min - channel. The channel
  // formulas sit in inherited custom properties to keep rules short.
  // Not @function: Blink 159 needs ~130 us per element for one and never shares the result between elements.
  const ROLE_VARS = (() => {
    const Y = '(.2126*pow(r/255,2.2) + .7152*pow(g/255,2.2) + .0722*pow(b/255,2.2))';
    const flip = (ch) => `(255 - .03*r - .059*g + .089*b - ${C.INVERT_STRENGTH}*(max(r,g,b) + min(r,g,b)) + ${C.INVERT_STRENGTH}*${ch})`;
    const step = (x) => `clamp(0, (${x})*10000, 1)`;
    const when = {
      b: step(`${Y} - ${C.LUM_THRESHOLD}`),
      t: step(`${DARK_TEXT} - ${Y}`),
      l: '1',
      f: `${step(`${DARK_TEXT} - ${Y}`)}*${step(`${GRAY_SPREAD * 255} - max(r,g,b) + min(r,g,b)`)}`,
    };
    return Object.entries(when).map(([role, s]) =>
      `--adm-${role}: ${['r', 'g', 'b'].map((ch) => `calc(${ch} + ${s}*(${flip(ch)} - ${ch}))`).join(' ')};`).join(' ');
  })();
  const BOUND = { b: `min(l, ${MAX_SURFACE})`, t: `max(l, ${MIN_TEXT})`, l: `min(l, ${MAX_LINE})` };
  const ROLE_RE = /^(?:oklab\(from )?rgb\(from (.*) var\(--adm-[btlf]\)\)(?: m(?:in|ax)\(l, [\d.]+\) a b\))?$/s;
  const roleCss = (role, color) => {
    const rgb = `rgb(from ${color} var(--adm-${role}))`;
    return BOUND[role] ? `oklab(from ${rgb} ${BOUND[role]} a b)` : rgb; // oklch would drop the hue of near-grays
  };
  const authoredCss = (value) => /^var\(--adm-inline-(?:background-)?color,\s*(.*)\)$/s.exec(value)?.[1] ?? ROLE_RE.exec(value)?.[1] ?? null;

  // ---- parsing / serialisation ----
  const cache = new Map();
  let probe = null;
  function canvasParse(str) {
    if (!probe) {
      if (typeof OffscreenCanvas !== 'undefined') {
        probe = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      } else if (typeof document !== 'undefined') {
        probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      } else {
        return null;
      }
    }
    probe.fillStyle = '#010203';
    probe.fillStyle = str;
    const first = probe.fillStyle;
    if (first === '#010203') {
      probe.fillStyle = '#040506';
      probe.fillStyle = str;
      if (probe.fillStyle === '#040506') return null; // invalid CSS color
    }
    probe.clearRect(0, 0, 1, 1);
    probe.fillRect(0, 0, 1, 1);
    const d = probe.getImageData(0, 0, 1, 1).data;
    // Canvas2D getImageData returns un-premultiplied (straight) sRGB bytes in 0..255.
    return d[3] ? [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255] : [0, 0, 0, 0];
  }
  const RGB_RE = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/;
  const SRGB_RE = /^color\(srgb\s+([-\d.e]+)\s+([-\d.e]+)\s+([-\d.e]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/;
  const alphaOf = (s) => (s == null ? 1 : s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s));

  const NAMED = Object.assign(Object.create(null), {
    black: [0, 0, 0, 1], white: [1, 1, 1, 1], red: [1, 0, 0, 1], lime: [0, 1, 0, 1], blue: [0, 0, 1, 1],
    yellow: [1, 1, 0, 1], cyan: [0, 1, 1, 1], aqua: [0, 1, 1, 1], magenta: [1, 0, 1, 1], fuchsia: [1, 0, 1, 1],
    silver: [192 / 255, 192 / 255, 192 / 255, 1], gray: [128 / 255, 128 / 255, 128 / 255, 1],
    grey: [128 / 255, 128 / 255, 128 / 255, 1], maroon: [128 / 255, 0, 0, 1], olive: [128 / 255, 128 / 255, 0, 1],
    green: [0, 128 / 255, 0, 1], purple: [128 / 255, 0, 128 / 255, 1], teal: [0, 128 / 255, 128 / 255, 1],
    navy: [0, 0, 128 / 255, 1], orange: [1, 165 / 255, 0, 1],
  });
  const hexVal = (ch) => {
    if (ch >= 48 && ch <= 57) return ch - 48;
    if (ch >= 65 && ch <= 70) return ch - 55;
    if (ch >= 97 && ch <= 102) return ch - 87;
    return -1;
  };
  function parseHex(str) {
    const n = str.length;
    if (n === 4 || n === 5) {
      const r = hexVal(str.charCodeAt(1)), g = hexVal(str.charCodeAt(2)), b = hexVal(str.charCodeAt(3));
      const a = n === 5 ? hexVal(str.charCodeAt(4)) : 15;
      if ((r | g | b | a) < 0) return null;
      return [r / 15, g / 15, b / 15, a / 15];
    }
    if (n === 7 || n === 9) {
      const r1 = hexVal(str.charCodeAt(1)), r2 = hexVal(str.charCodeAt(2));
      const g1 = hexVal(str.charCodeAt(3)), g2 = hexVal(str.charCodeAt(4));
      const b1 = hexVal(str.charCodeAt(5)), b2 = hexVal(str.charCodeAt(6));
      const a1 = n === 9 ? hexVal(str.charCodeAt(7)) : 15, a2 = n === 9 ? hexVal(str.charCodeAt(8)) : 15;
      if ((r1 | r2 | g1 | g2 | b1 | b2 | a1 | a2) < 0) return null;
      return [((r1 << 4) | r2) / 255, ((g1 << 4) | g2) / 255, ((b1 << 4) | b2) / 255, ((a1 << 4) | a2) / 255];
    }
    return null;
  }

  function parseColor(str) {
    if (!str || str === 'rgba(0, 0, 0, 0)' || str === 'none' || str === 'transparent') return null;
    let c = cache.get(str);
    if (c !== undefined) return c;
    let m;
    const ch0 = str.charCodeAt(0);
    if (ch0 === 35) c = parseHex(str);
    else if ((m = RGB_RE.exec(str))) c = [m[1] / 255, m[2] / 255, m[3] / 255, alphaOf(m[4])];
    else if ((m = SRGB_RE.exec(str))) c = [clamp01(+m[1]), clamp01(+m[2]), clamp01(+m[3]), alphaOf(m[4])];
    else c = NAMED[str.toLowerCase()] || canvasParse(str);
    if (!c || c[3] <= 0) c = null;
    if (cache.size >= 4096) {
      let drop = 1024;
      for (const k of cache.keys()) { cache.delete(k); if (--drop <= 0) break; }
    }
    cache.set(str, c);
    return c;
  }

  // Balanced-parentheses scanner for all CSS color functions (including oklch/oklab/lab/lch/hsl/hwb/color/color-mix).
  const COLOR_FN_RE = /(?:rgba?|hsla?|hwb|oklab|oklch|lab|lch|color-mix|color|light-dark)\(/gi;
  function scanColorTokens(value) {
    if (value.indexOf('(') < 0) return [];
    const spans = [];
    let i = 0;
    while (i < value.length) {
      // Skip url(...) completely so filenames/data URIs are never scanned.
      if ((value.charCodeAt(i) | 32) === 117
        && (value.charCodeAt(i + 1) | 32) === 114
        && (value.charCodeAt(i + 2) | 32) === 108
        && value.charCodeAt(i + 3) === 40) {
        let j = i + 4, quote = null;
        while (j < value.length) {
          const ch = value[j++];
          if (quote) { if (ch === '\\') j++; else if (ch === quote) quote = null; }
          else if (ch === '"' || ch === "'") quote = ch;
          else if (ch === ')') break;
        }
        i = j;
        continue;
      }
      COLOR_FN_RE.lastIndex = i;
      const m = COLOR_FN_RE.exec(value);
      if (!m) break;
      // Ensure we didn't match mid-identifier (e.g. "my-color(") or inside an earlier url(...).
      const before = value.slice(i, m.index);
      const urlIdx = before.search(/url\(/i);
      if (urlIdx >= 0) { i += urlIdx; continue; }
      if (m.index > 0 && /[\w-]/.test(value[m.index - 1])) { i = m.index + 1; continue; }
      let depth = 1, j = m.index + m[0].length;
      while (j < value.length && depth > 0) {
        const ch = value[j++];
        if (ch === '(') depth++; else if (ch === ')') depth--;
      }
      if (depth === 0) spans.push([m.index, j]);
      i = j;
    }
    return spans;
  }
  function extractColors(value) {
    if (!value) return [];
    const out = [];
    for (const [s, e] of scanColorTokens(value)) {
      const c = parseColor(value.slice(s, e));
      if (c) out.push(c);
    }
    return out;
  }
  const r1 = (v) => Math.round(v * 2550) / 10;
  function serialize([r, g, b, a]) {
    return a >= 1 ? `rgb(${r1(r)} ${r1(g)} ${r1(b)})` : `rgb(${r1(r)} ${r1(g)} ${r1(b)} / ${Math.round(a * 1000) / 1000})`;
  }

  global.ADMColor = {
    C, neutralizeMatrix, neutralize, relativeLuminance, blendSourceOver, q8, isHued, suitsDark, isVivid, KEEP_VIVID, KEEP_LIGHT,
    roles, ROLE_VARS, roleCss, authoredCss, parseColor, extractColors, serialize,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
