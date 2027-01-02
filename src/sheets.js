// Builds a dark twin for each stylesheet: same selectors, conditions and order, only the color declarations.
// Adopted after the page's own sheets, every twin rule wins exactly where its original did, so Blink keeps
// handling new elements, :hover, media queries and animations. No element is ever visited.
(function (global) {
  'use strict';
  const X = global.ADMColor;

  const ROLE = Object.assign(Object.create(null), {
    'background-color': 'b', color: 't', '-webkit-text-fill-color': 't', 'caret-color': 't',
    'text-decoration-color': 't', 'text-emphasis-color': 't', '-webkit-text-stroke-color': 'l',
    'outline-color': 'l', 'column-rule-color': 'l', fill: 'f', stroke: 'f',
    'background-image': 'image', 'border-image-source': 'image', 'box-shadow': 'shadow', 'text-shadow': 'b*',
    'scrollbar-color': 'l*', 'mix-blend-mode': 'blend', 'color-scheme': 'scheme',
  });
  for (const side of ['top', 'right', 'bottom', 'left', 'block-start', 'block-end', 'inline-start', 'inline-end']) ROLE[`border-${side}-color`] = 'l';
  const PHYSICAL_BORDER = new Set(['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color']);
  const RESET_BY_ALL = Object.keys(ROLE).filter((p) => ROLE[p] !== 'scheme');

  // Values Blink already resolves for the dark color scheme that the base sheet sets on the root.
  const KEEP = /^(?:inherit|initial|unset|revert|revert-layer|currentcolor|transparent|none|auto|accentcolor(?:text)?|activetext|button(?:border|face|text)|canvas(?:text)?|field(?:text)?|graytext|highlight(?:text)?|linktext|mark(?:text)?|selecteditem(?:text)?|visitedtext)$/i;
  const DEFERRED = /var\(|attr\(|env\(|light-dark\(|currentcolor|(?:^|[\s,(])--/i;
  const COLOR_FN = /^(?:rgba?|hsla?|hwb|oklab|oklch|lab|lch|color|color-mix|light-dark)\($/i;
  const COLOR_NAME = /colou?r|bg|back|surface|fill|border|text|fg|line|shade/i;
  const TOKEN = /url\((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^)]*)\)|"[^"]*"|'[^']*'|#[\da-f]{3,8}\b|\d[\d.]*[a-z%]*|[a-z_-][\w-]*\(?/gi;

  const varValues = new Map(); // custom property -> last value seen in a stylesheet
  // Variables somebody asked for before a stylesheet declared them. The rule at hand is written again once one does.
  const missing = new Set(); // by the rule at hand
  const awaited = new Set(); // by any rule
  let arrivals = 0;          // how many awaited variables have been declared since
  function seenValue(name) {
    const value = varValues.get(name);
    if (value === undefined && name) { missing.add(name); awaited.add(name); }
    return value;
  }
  // [selector, authored value] of the declarations that can tell how the page's canvas was meant to look.
  const facts = { schemes: new Map(), backgrounds: [], whiteFills: new Set() };
  const MAX_FACTS = 20000;
  const converted = new Map(); // role + literal color -> dark color

  function convert(role, value) {
    const key = role + value;
    let dark = converted.get(key);
    if (dark !== undefined) return dark;
    if (KEEP.test(value) || value.includes('var(--adm-')) return value;
    if (DEFERRED.test(value)) {
      dark = deferred(role, value);
      if (!value.startsWith('var(')) return dark; // the other forms depend on what is known about their variables
    } else {
      const c = X.parseColor(value);
      dark = c ? X.serialize(X.roles[role](c)) : value;
    }
    if (converted.size >= 5000) converted.clear();
    converted.set(key, dark);
    return dark;
  }

  // Blink needs ~40 us to run the role formula and does so again for every element it cannot share a style
  // with. So each custom property that holds a color gets a dark counterpart per role where it is declared
  // (--x: #fff -> --adm-b-x: rgb(...)), and the formula stays as the fallback for everything else.
  const ROLES = ['b', 't', 'l', 'f'];
  const twinName = (role, name) => `--adm-${role}-${name.slice(2)}`;
  const CHANNELS = /^[\d.]+(?:deg)?[\s,]+[\d.]+(%?)[\s,]+[\d.]+%?$/;
  const channelColor = (value) => {
    const m = CHANNELS.exec(value);
    return m && X.parseColor(`${m[1] ? 'hsl' : 'rgb'}(${value})`);
  };
  const channels = (role, c) => X.roles[role](c).slice(0, 3).map((v) => Math.round(v * 2550) / 10).join(' ');

  function deferred(role, value) {
    let m;
    if ((m = /^var\(\s*(--[\w-]+)\s*(?:,[^]*)?\)$/.exec(value)) && varName(value) === m[1] && splitTop(value, /\s/).length <= 2) {
      return `var(${twinName(role, m[1])}, ${X.roleCss(role, value)})`;
    }
    // rgb(var(--x) / a) and rgb(1 2 3 / var(--a)): the roles never change alpha, so only the channels matter.
    if ((m = /^(rgb|hsl)a?\(\s*var\(\s*(--[\w-]+)\s*\)\s*(?:[/,]\s*([^]+))?\)$/i.exec(value))
      && (CHANNELS.exec(seenValue(m[2]) || '')?.[1] === '%' ? 'hsl' : 'rgb') === m[1].toLowerCase() && channelColor(varValues.get(m[2]) || '')) {
      return `rgb(var(${twinName(role, m[2])}) / ${m[3] || 1})`;
    }
    if ((m = /^(rgb|hsl)a?\(\s*([\d.]+(?:deg)?[\s,]+[\d.]+%?[\s,]+[\d.]+%?)\s*[/,]\s*(var\([^]+\))\s*\)$/i.exec(value))) {
      const c = X.parseColor(`${m[1]}(${m[2]})`);
      if (c) return `rgb(${channels(role, c)} / ${m[3]})`;
    }
    if ((m = /^color-mix\(\s*(in [\w-]+)\s*,\s*(var\(\s*--[\w-]+\s*\))\s+([\d.]+%|var\([^()]+\))\s*,\s*transparent\s*\)$/i.exec(value))) {
      return `color-mix(${m[1]}, ${deferred(role, m[2])} ${m[3]}, transparent)`;
    }
    return X.roleCss(role, value);
  }

  const twinned = new Set();
  function twinVariable(name, value, priority, keep = false) {
    let make = null;
    const c = channelColor(value);
    if (keep) make = () => value;
    else if (c) make = (role) => channels(role, c);
    else if (isLiteral(value) || isColorVar(value)) make = (role) => convert(role, value);
    else if (/gradient|stops/i.test(name) || mapTokens(value, (t) => (isLiteral(t) ? '' : t)) !== value) {
      // Part of a gradient, such as Tailwind's "#fff var(--position)" and "var(--from), var(--to)".
      return `${twinName('b', name)}:${mapTokens(value, gradientToken)}${priority};`;
    } else if (twinned.has(name)) make = () => 'initial'; // back to the formula, not to an inherited color
    if (!make) return '';
    twinned.add(name);
    return ROLES.map((role) => `${twinName(role, name)}:${make(role)}${priority};`).join('');
  }

  // Calls fn for each color, var() and url() token inside a longer value such as a gradient or shadow.
  function mapTokens(value, fn) {
    let out = '', pos = 0, m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(value))) {
      let end = m.index + m[0].length;
      const open = m[0].endsWith('(');
      if (open && !COLOR_FN.test(m[0]) && m[0] !== 'var(') continue; // e.g. linear-gradient(: look inside
      if (open) for (let depth = 1; depth && end < value.length; end++) depth += value[end] === '(' ? 1 : value[end] === ')' ? -1 : 0;
      out += value.slice(pos, m.index) + fn(value.slice(m.index, end));
      pos = TOKEN.lastIndex = end;
    }
    return out + value.slice(pos);
  }

  function splitTop(value, separator) {
    const out = [];
    let depth = 0, start = 0;
    for (let i = 0; i <= value.length; i++) {
      const ch = value[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (i === value.length || (!depth && separator.test(ch))) {
        if (i > start) out.push(value.slice(start, i));
        start = i + 1;
      }
    }
    return out;
  }

  const varName = (token) => /^var\(\s*(--[^\s,)]+)/.exec(token)?.[1];
  const isLiteral = (token) => /^#[\da-f]{3,8}$/i.test(token) || /^currentcolor$/i.test(token)
    || (COLOR_FN.test(token.slice(0, token.indexOf('(') + 1)) && splitTop(token, /\s/).length === 1)
    || (/^[a-z]+$/i.test(token) && !!X.parseColor(token));
  function isColorVar(token, depth = 0) {
    const name = varName(token);
    if (!name || depth > 6) return false;
    const value = seenValue(name);
    if (value === undefined) return COLOR_NAME.test(name);
    return isLiteral(value) || isColorVar(value, depth + 1);
  }

  // Longhands of a shorthand that contains var() read back empty; find the color in the shorthand text.
  // Build tools write light-dark() as "var(--lightningcss-light, #fff)var(--lightningcss-dark, #000)". Only Blink knows
  // which half counts, so such a value is one color.
  const TOGGLE = /^var\(\s*--(?:lightningcss-light|csstools-light-dark-toggle)/;
  function pickColor(text, depth = 0) {
    const last = (splitTop(text, /,/).pop() || '').trim();
    if (TOGGLE.test(last)) return last;
    const tokens = splitTop(last, /[\s/]/);
    const found = tokens.find(isLiteral) || tokens.find((t) => isColorVar(t));
    if (found) return found;
    if (tokens.length !== 1 || depth > 6) return null;
    const value = seenValue(varName(tokens[0]));
    if (!value) return tokens[0];
    const inner = pickColor(value, depth + 1);
    return inner === value ? tokens[0] : inner; // the variable as a whole is the color, whatever it holds elsewhere
  }
  // CSSOM forgets a shorthand with var() as soon as a longhand after it overrides any part. Given the source
  // text, keep a copy of the value in a custom property next to it.
  const SOURCE = '--adm-src-';
  const keepShorthands = (css) => css.replace(
    /([;{\s])(background|border(?:-(?:top|right|bottom|left|color|image))?|outline)\s*:([^;{}"']*var\([^;{}"']*)(?=[;}])/gi,
    (all, before, name, value) => `${all};${SOURCE}${name.toLowerCase()}:${value.replace(/!\s*important/i, '')}`);

  // The background color a block was written with, before any conversion.
  const authoredBackground = (style) => style.getPropertyValue('background-color').trim() || pickColor(shorthandText(style, 'background-color')) || '';

  function shorthandText(style, prop) {
    const names = prop.startsWith('background') ? ['background']
      : prop.startsWith('border-image') ? ['border-image']
      : prop.startsWith('border-') ? [prop.slice(0, -6), 'border-color', 'border', prop.replace(/-(?:start|end)-color$/, '-color'), prop.replace(/-(?:start|end)-color$/, '')]
      : prop.endsWith('-color') ? [prop.slice(0, -6)] : [];
    for (const name of names) {
      const text = style.getPropertyValue(name) || style.getPropertyValue(SOURCE + name);
      if (text) return text.trim();
    }
    return '';
  }

  function gradientToken(token) {
    if (isLiteral(token) || isColorVar(token)) return convert('b', token);
    const name = varName(token);
    return name ? `var(${twinName('b', name)}, ${token})` : token;
  }

  const lighten = (c) => (X.relativeLuminance(c) >= X.C.LUM_THRESHOLD ? X.serialize(X.roles.l(c)) : null);

  function valueFor(role, prop, style, build) {
    let value = style.getPropertyValue(prop).trim();
    if (!value) {
      const text = shorthandText(style, prop);
      if (!text) { if (build) build.lossy = true; return null; }
      if (role !== 'image') value = pickColor(text);
      else value = /gradient\(|url\(/.test(text) ? splitTop(text, /\s/).filter((t) => /gradient\(|url\(/.test(t)).join(' ')
        : seenValue(varName(text.trim()));
      if (!value || (role === 'image' && !/gradient\(/.test(value))) return null;
    }
    if (role.length === 1) return convert(role, value);
    if (role === 'scheme' && build?.rule) facts.schemes.set(build.rule.selectorText + '|' + value, [build.rule.selectorText, value]);
    if (role === 'scheme') return /\bdark\b/.test(value) ? value : 'dark';
    if (role === 'blend') return /^(?:multiply|darken|color-burn)$/.test(value) ? 'normal' : value;
    if (role === 'shadow') return mapTokens(value, (t) => (isLiteral(t) && !DEFERRED.test(t) && X.parseColor(t) && lighten(X.parseColor(t))) || t);
    if (role === 'image') return mapTokens(value, (t) => (/^url\(/i.test(t) ? (build ? build.url(t) : t) : gradientToken(t)));
    return mapTokens(value, (t) => (isLiteral(t) || isColorVar(t) ? convert(role[0], t) : t));
  }

  const isThin = (size) => /px$/.test(size) && parseFloat(size) > 0 && parseFloat(size) <= 4;
  const isWhite = (value) => !!value && !!X.parseColor(value)?.every((v) => v === 1);
  const BG_VAR_NAME = /^--(?:[\w-]*[-_])?(?:background|bg|surface)(?:[-_][\w-]*)?$/i;
  const isBgVar = (value) => /^var\(/i.test(value) && BG_VAR_NAME.test(varName(value) || '');
  const isLightGray = (value) => {
    const c = X.parseColor(value);
    return !!c && !isWhite(value) && X.relativeLuminance(c) >= X.C.LUM_THRESHOLD
      && Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) <= 0.2;
  };

  // A box without size draws a triangle with one colored border between transparent ones. Small ones are menu
  // carets and act like text, large ones are the tips of speech bubbles and act like the surface they extend.
  const SIDES = ['top', 'right', 'bottom', 'left'];
  function triangleRole(style) {
    const colors = SIDES.map((side) => style.getPropertyValue(`border-${side}-color`));
    if (!colors.includes('transparent') || colors.every((c) => !c || c === 'transparent')) return null;
    const width = Math.max(...SIDES.map((side) => parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0));
    return width < 3 ? null : width <= 5 ? 't' : 'b';
  }

  // A section with a dark theme of its own has light buttons with dark text. Both colors stay as they are, or the
  // main button would sink into the section. Returns the name stems, such as "--theme-button-primary-".
  const BUTTON_BACK = /^(--[\w-]*(?:button|btn|cta)[\w-]*-)(?:background|bg)$/i;
  const THEME_BACK = /^--(?:theme-|color-|page-|section-)?(?:background|bg|surface)(?:-(?:primary|default|base))?$/i;
  function lightButtons(style) {
    const lum = (name, depth = 0) => {
      const value = style.getPropertyValue(name).trim() || seenValue(name) || '', next = varName(value);
      if (next) return depth > 6 ? NaN : lum(next, depth + 1);
      const c = isLiteral(value) && X.parseColor(value);
      return c && c[3] === 1 ? X.relativeLuminance(c) : NaN;
    };
    const names = [...style];
    if (!names.some((name) => THEME_BACK.test(name) && lum(name) < 0.1)) return [];
    return names.filter((name) => BUTTON_BACK.test(name) && lum(name) > 0.5).map((name) => BUTTON_BACK.exec(name)[1])
      .filter((stem) => ['foreground', 'fg', 'text', 'color'].some((end) => names.includes(stem + end) && lum(stem + end) < 0.1));
  }

  // Light grid lines of a chart are faint on white paper and have to be faint on dark paper too. A white grid
  // belongs to a chart that is dark already.
  const GRID_RULE = /grid[\w-]*(?:[\s>]+(?:line|path))?$/i;
  const isGridLine = (value, rule) => (/^var\(\s*--[\w-]*grid/i.test(value) || GRID_RULE.test(rule?.selectorText || ''))
    && !isWhite(seenValue(varName(value)) || value);

  // The dark version of one declaration block. Colors that stay the same are copied too, or a twin of a
  // weaker rule would beat them.
  // Every question to CSSOM leaves JavaScript, so ask only what the declaration at hand needs.
  function declarations(style, build = null, inline = false) {
    let out = '', photo = '', borders = '', triangle = null, buttons = null;
    let foreground, surface;
    // A light line on a dark box of its own, such as a search field in a black bar, was made to be seen there.
    const isLitLine = (value) => {
      const line = isLiteral(value) && X.parseColor(value);
      if (!line || X.relativeLuminance(line) < X.C.LUM_THRESHOLD) return false;
      const box = X.parseColor(style.getPropertyValue('background-color').trim());
      return !!box && box[3] === 1 && X.relativeLuminance(box) < 0.05;
    };
    const force = (prop) => (inline || style.getPropertyPriority(prop) ? '!important' : '');
    const target = (prop) => inline && style.getPropertyPriority(prop) ? `--adm-inline-${prop}` : prop;
    for (let i = 0, n = style.length; i < n; i++) {
      const prop = style[i];
      let role = ROLE[prop];
      if (!role) {
        if (prop.startsWith('--')) {
          if (prop.startsWith(SOURCE)) continue;
          const value = style.getPropertyValue(prop).trim();
          if (!inline) { varValues.set(prop, value); if (awaited.delete(prop)) arrivals++; }
          if (!inline && BUTTON_BACK.test(prop)) buttons ||= lightButtons(style);
          out += twinVariable(prop, value, force(prop), buttons?.some((stem) => prop.startsWith(stem)));
        } else if (prop === 'all') {
          for (const p of RESET_BY_ALL) out += `${p}:${style.getPropertyValue('all')}${force(prop)};`;
        }
        continue;
      }
      const important = inline && style.getPropertyPriority(prop);
      if (important && prop !== 'color' && prop !== 'background-color') continue;
      let value;
      if (PHYSICAL_BORDER.has(prop)) {
        if (borders === 'done') continue;
        if (!borders) {
          const all = style.getPropertyValue('border-color'); // empty unless all four sides are known
          if (all && !/\s/.test(all.replace(/\([^()]*\)/g, ''))) {
            borders = 'done';
            out += `border-color:${isLitLine(all) ? all : convert('l', all)}${force(prop)};`;
            continue;
          }
          borders = 'each';
          if (!all || all.includes('transparent')) triangle = triangleRole(style);
        }
        if (triangle) role = triangle;
        else if (isLitLine(style.getPropertyValue(prop))) value = style.getPropertyValue(prop);
      } else if (prop === 'background-color') {
        const mask = style.getPropertyValue('mask-image') || style.getPropertyValue('mask');
        if ((mask && mask !== 'none' && mask !== 'initial') || style.getPropertyValue(`${SOURCE}mask`)) role = 't'; // an icon drawn with its background
        else if (isThin(style.getPropertyValue('height')) || isThin(style.getPropertyValue('width'))) {
          // A white bar would be invisible on a white page, so it is a menu icon on something dark. Other bars are dividers.
          const own = style.getPropertyValue(prop);
          if (isWhite(own)) value = own; else role = 'l';
        }
      } else if (prop === 'stroke' && isGridLine(style.getPropertyValue(prop).trim(), build?.rule)) role = 'l';
      else if (prop === 'fill' || prop === 'stroke') {
        const own = style.getPropertyValue(prop).trim();
        if (prop === 'fill' && !inline && build?.rule && facts.whiteFills.size < 200 && isWhite(own) && !/^\s*(?::root|\*)\s*$/.test(build.rule.selectorText)) {
          facts.whiteFills.add(build.rule.selectorText);
        }
        if (prop === 'fill' && isBgVar(own)) role = 'b';
        else if (prop === 'fill' && build?.rule && /(?:^|[\s>+~,(])(?:text|tspan)(?:[.:#\[][^\s>+~,]*)?$/i.test(build.rule.selectorText)) role = 't';
        else {
          // A non-white light-gray SVG shape with an explicit stroke (such as a gauge or diagram segment) belongs to
          // the light page canvas and flips together with its outline.
          const fillVal = style.getPropertyValue('fill').trim(), strokeVal = style.getPropertyValue('stroke').trim();
          if (fillVal && strokeVal && !KEEP.test(strokeVal) && !DEFERRED.test(own) && !isWhite(strokeVal) && isLightGray(fillVal)) role = 'p';
        }
      }
      if (prop === 'background-color' && build?.rule && facts.backgrounds?.length < MAX_FACTS) facts.backgrounds.push([build.rule, style]);
      if (important) {
        const raw = style.getPropertyValue(prop);
        if (!raw) continue;
        value = convert(role, X.authoredCss(raw) ?? raw);
      } else value ||= valueFor(role, prop, style, build);
      if (!value) continue;
      if (prop === 'color') foreground = value;
      if (prop === 'background-color' && role === 'b') surface = value;
      // An inline picture needs no rule of its own unless something about it changes.
      if (!inline || prop !== 'background-image' || build?.replaced || /gradient\(/.test(value)) out += `${important ? target(prop) : prop}:${value}${force(prop)};`;
      // Text on this image was dark and is light now, so the image is multiplied with a gray underneath it.
      if (prop === 'background-image' && build?.isBright(value)) photo = `background-blend-mode:multiply${force(prop)};background-color:#666${force(prop)};`;
    }
    // A brightened color can still disappear on a saturated surface from the same rule.
    if (foreground?.startsWith('rgb(') && surface?.startsWith('rgb(')) {
      const fg = X.parseColor(foreground), bg = X.parseColor(surface);
      const luminance = (c) => X.relativeLuminance(c.map((v) => Math.round(v * 255) / 255));
      if (fg?.[3] === 1 && bg?.[3] === 1 && luminance(fg) + 0.05 < 4.5 * (luminance(bg) + 0.05)) {
        out += `${target('color')}:white${force('color')};`;
        if (luminance(bg) > 0.182) {
          const darker = X.serialize([bg[0] * 0.9, bg[1] * 0.9, bg[2] * 0.9, 1]);
          out += `${target('background-color')}:${darker}${force('background-color')};`;
        }
      }
    }
    return out + photo;
  }

  // Blink looks rules up by the class, id, attribute or tag at the end of a selector. It finds none in "nav :is(.a, .b)"
  // and tries such a rule on every element, so the twin says "nav .a, nav .b". An :is() counts as its most specific
  // part, so all parts must be equally specific. After a combinator they must be single compounds, too.
  const SIMPLE = /(#[\w-]+)|(\.[\w-]+|\[[\w-]+(?:[~|^$*]?="[^"\\]*")?\]|:(?:hover|focus|focus-visible|focus-within|active|visited|link|checked|disabled|first-child|last-child)(?![\w(-]))|([a-z][\w-]*)|\*|\s*[>+~]\s*|\s+/gi;
  function specificity(selector) {
    const n = [0, 0, 0];
    const rest = selector.replace(SIMPLE, (all, id, name, tag) => { if (id) n[0]++; else if (name) n[1]++; else if (tag) n[2]++; return ''; });
    return rest ? null : n.join();
  }
  const LAST_IS = /^([^]*[\s>+~])?:is\(([^]+)\)$/;
  const quickSelector = (text) => (text.includes(':is(') ? splitTop(text, /,/).map((part) => {
    const [, before = '', list] = LAST_IS.exec(part.trim()) || [];
    if (!list) return part;
    const ends = splitTop(list, /,/).map((end) => end.trim()), first = specificity(ends[0]);
    return first && ends.every((end) => specificity(end) === first && !(before && /[\s>+~](?![^[]*\])/.test(end)))
      ? ends.map((end) => before + end).join(', ') : part;
  }).join(',') : text);

  const NOT_LIGHT = ':where(:not([data-adm-light], [data-adm-light] *))';
  const PSEUDO_EL = /(?:::(?:[\w-]+(?:\([^)]*\))?)|:(?:before|after|first-line|first-letter))(?:(?:::?[\w-]+(?:\([^)]*\))?))*$/i;
  const excludeLight = (text) => splitTop(text, /,/).map((part) => {
    const trimmed = part.trim();
    if (!trimmed) return part;
    const m = PSEUDO_EL.exec(trimmed);
    return m ? trimmed.slice(0, m.index) + NOT_LIGHT + trimmed.slice(m.index) : trimmed + NOT_LIGHT;
  }).join(',');

  const group = (head, rules, build) => { const body = ruleList(rules, build); return body && `${head}{${body}}`; };
  function ruleList(rules, build) {
    let out = '';
    for (const rule of rules) out += ruleText(rule, build);
    return out;
  }
  function ruleText(rule, build) {
    if (rule instanceof CSSStyleRule) {
      build.rule = rule;
      const nested = rule.cssRules;
      const body = declarations(rule.style, build) + (nested.length ? ruleList(nested, build) : '');
      const sel = quickSelector(rule.selectorText);
      return body && `${build.lightZone ? excludeLight(sel) : sel}{${body}}`;
    }
    switch (rule.constructor.name) {
      case 'CSSNestedDeclarations': return declarations(rule.style, build);
      case 'CSSMediaRule': return group(`@media ${rule.conditionText}`, rule.cssRules, build);
      case 'CSSSupportsRule': return group(`@supports ${rule.conditionText}`, rule.cssRules, build);
      case 'CSSContainerRule': return group(`@container ${rule.conditionText}`, rule.cssRules, build);
      // An anonymous layer cannot be reopened, so its twin gets a named one after the page's layers.
      case 'CSSLayerBlockRule': return group(`@layer ${rule.name || 'adm-anonymous'}`, rule.cssRules, build);
      case 'CSSStartingStyleRule': return group('@starting-style', rule.cssRules, build);
      case 'CSSScopeRule':
        return group(`@scope${rule.start ? ` (${rule.start})` : ''}${rule.end ? ` to (${rule.end})` : ''}`, rule.cssRules, build);
      case 'CSSImportRule': {
        const rules = rule.styleSheet && build.rulesOf(rule.styleSheet);
        if (!rules) return '';
        const outer = build.base;
        build.base = rule.styleSheet.href || outer;
        const body = ruleList(rules, build);
        build.base = outer;
        const layered = body && rule.layerName != null ? `@layer ${rule.layerName || 'adm-anonymous'}{${body}}` : body;
        return layered && `@media ${rule.media.mediaText || 'all'}{${layered}}`;
      }
      case 'CSSKeyframesRule': {
        // The last @keyframes of a name replaces the others, so the copy needs its other properties too.
        let changed = false, body = '';
        for (const frame of rule.cssRules) {
          const dark = declarations(frame.style, build);
          if (dark) changed = true;
          body += `${frame.keyText}{${frame.style.cssText}${dark}}`;
        }
        return changed ? `@keyframes ${CSS.escape(rule.name)}{${body}}` : '';
      }
      default: return '';
    }
  }

  function absolute(token, base) {
    try { return new URL(token.slice(4, -1).trim().replace(/^["']|["']$/g, ''), base).href.replace(/["\\\n]/g, encodeURIComponent); } catch { return null; }
  }

  const NOTHING = '@media not all{}'; // keeps rule indexes equal, so one insertRule() needs one insertRule()

  // fetchCss(url) resolves to the text of a stylesheet the page may not read; onStale() asks for a new sync.
  // restyle(el) renews the rule of an element whose own style="" uses a picture.
  function create({ fetchCss, onStale, restyle, onCandidate, roots }) {
    let twins = new WeakMap();   // source sheet -> twin
    let lightZone = false;       // true when a bright backdrop <canvas> keeps its container in authored colors
    const fetched = new Map();     // href -> { copy: readable sheet or null, users: sources to rebuild on arrival }
    const icons = new Map();       // absolute url -> replacement data URL, or selector + url -> one for the part of a sprite that this rule shows
    const candidates = new Map();  // selector + url -> { key, selector, url, ... } still to be looked at
    const seen = new Set();        // the same keys, never looked at twice
    const users = new Map();       // key or url -> WeakRefs of the sources whose twins use it
    const bright = new Map();      // the same keys, where text lies on a light image -> darker copy, or '' to multiply

    function parse(text) {
      const copy = new CSSStyleSheet();
      copy.replaceSync(keepShorthands(text));
      return copy;
    }
    function prefetch(href, user = null) {
      let entry = fetched.get(href);
      if (entry?.retryAt > Date.now()) return null;
      if (!entry || entry.retryAt) {
        fetched.set(href, entry = { copy: null, users: new Set() });
        const failed = () => { entry.users.clear(); entry.retryAt = Date.now() + 30000; };
        fetchCss(href).then((text) => {
          if (text == null) return failed();
          entry.copy = parse(text);
          let stale = false;
          for (const source of entry.users) if (source.href !== href || !fillGaps(source, entry.copy)) { twins.delete(source); stale = true; }
          entry.users.clear();
          if (stale) onStale();
        }).catch(failed);
      }
      if (user && !entry.copy) entry.users.add(user);
      return entry.copy;
    }

    function makeBuild(source) {
      const build = {
        base: source.href || document.baseURI, rule: null, lossy: false, lightZone,
        isBright: (value) => bright.size > 0 && build.rule && bright.has(build.rule.selectorText + ' ' + /url\("([^"]*)"\)/.exec(value)?.[1]),
        rulesOf(sheet) {
          try { return sheet.cssRules; } catch {}
          if (!sheet.href) return null;
          return prefetch(sheet.href, source)?.cssRules;
        },
        url(token) {
          // Always absolute: a constructed sheet resolves relative URLs against the page, not the original file.
          const href = absolute(token, build.base);
          if (!href) return token;
          const selector = build.rule?.selectorText || '', key = selector + ' ' + href, copy = bright.get(key) || icons.get(key) || icons.get(href);
          for (const id of [key, href]) {
            const list = (users.get(id) || []).filter((ref) => ref.deref());
            if (!list.some((ref) => ref.deref() === source)) list.push(build.ref ||= new WeakRef(source));
            users.set(id, list);
          }
          if (selector && !seen.has(key)) {
            seen.add(key);
            const own = (name) => build.rule.style.getPropertyValue(name).trim();
            candidates.set(key, { key, selector, url: href, position: own('background-position'), size: own('background-size'), repeat: own('background-repeat') });
            onCandidate();
          }
          if (copy) return `url("${copy}")`;
          return `url("${href}")`;
        },
      };
      return build;
    }

    // For style="" of one element. Such pictures are known by their address alone.
    const inlineUsers = new Map(); // key -> pending image check
    function* elements() {
      if (this.refs) {
        for (const ref of this.refs) {
          const el = ref.deref();
          if (el?.isConnected) yield el;
        }
        return;
      }
      // For a widely shared background, rescan its users instead of retaining an unbounded list.
      for (const root of roots()) for (const el of root.querySelectorAll('[style*="url("]')) {
        const tokens = el.style?.backgroundImage?.match(TOKEN);
        if (tokens?.some(t => /^url\(/i.test(t) && absolute(t, document.baseURI) === this.url)) yield el;
      }
    }
    let inlineLeft = 100;          // pictures looked at per page, or a long feed would download each one twice
    function inlineBuild(el) {
      const build = {
        rule: null, replaced: false,
        isBright: (value) => bright.has('style ' + /url\("([^"]*)"\)/.exec(value)?.[1]),
        url(token) {
          const href = absolute(token, document.baseURI);
          if (!href) return token;
          const key = 'style ' + href, copy = bright.get(key);
          if (copy) build.replaced = true;
          if (!seen.has(key) && inlineLeft > 0) {
            inlineLeft--; seen.add(key);
            const use = { key, url: href, refs: [], elements };
            inlineUsers.set(key, use);
            candidates.set(key, use);
          }
          const use = inlineUsers.get(key);
          if (use && !use.refs?.some((ref) => ref.deref() === el)) {
            if (use.refs?.length === 200) use.refs = null;
            use.refs?.push(new WeakRef(el));
            onCandidate(key);
          }
          return `url("${copy || href}")`;
        },
      };
      return build;
    }

    function twinOf(source) {
      const build = makeBuild(source);
      const rules = build.rulesOf(source);
      if (!rules) return null;
      let twin = twins.get(source);
      if (!twin || twin.cssRules.length !== rules.length) {
        twin ||= new CSSStyleSheet();
        const lossy = [];
        const own = Array.from(rules, (rule, i) => {
          build.lossy = false;
          const line = makeLine(rule, build);
          if (build.lossy) lossy.push(i);
          return line;
        });
        gaps.delete(twin);
        if (lossy.length) {
          const copy = source.href ? prefetch(source.href, source)
            : source.ownerNode?.localName === 'style' ? parse(source.ownerNode.textContent) : null;
          // Different counts mean that CSSOM edits or imports moved the rules apart.
          if (copy?.cssRules.length === rules.length) for (const i of lossy) own[i] = makeLine(copy.cssRules[i], build);
          else if (!copy) gaps.set(twin, lossy);
        }
        twin.replaceSync(own.map((line) => line.text).join('\n'));
        lines.set(twin, own);
        caughtUp.delete(twin);
        texts.delete(twin);
        twins.set(source, twin);
      }
      const media = source.media.mediaText;
      if (twin.media.mediaText !== (media || 'not print')) twin.media.mediaText = media || 'not print';
      return twin;
    }

    // Rules that CSSOM could not tell in full, until the source text arrives. Only these are written again then:
    // a new twin would cost another build and another style recalculation of the whole page.
    const gaps = new WeakMap(); // twin -> indexes
    function fillGaps(source, copy) {
      const twin = twins.get(source), own = lines.get(twin), indexes = gaps.get(twin);
      if (!indexes || own.length !== copy.cssRules.length || own.length !== twin.cssRules.length) return false;
      const build = makeBuild(source);
      for (const i of indexes) rewrite(twin, i, copy.cssRules[i], build);
      onStale(); // the rules may repeat others now
      return true;
    }
    function rewrite(twin, i, rule, build) {
      const line = makeLine(rule, build), own = lines.get(twin);
      if (line.text === own[i].text) { own[i].rule = line.rule; own[i].awaits = line.awaits; return; }
      twin.deleteRule(i);
      twin.insertRule(line.text, i);
      editLine(twin, i, 1, line);
    }
    // Writes the rules again that looked for a variable no stylesheet had declared yet, so that the order in which
    // the sheets arrive makes no difference.
    const caughtUp = new WeakMap(); // twin -> arrivals at its last check
    function catchUp(source) {
      const twin = twins.get(source), own = lines.get(twin);
      if (!own || caughtUp.get(twin) === arrivals || own.length !== twin.cssRules.length) return;
      caughtUp.set(twin, arrivals);
      let build = null;
      own.forEach((line, i) => {
        if (line.awaits?.some((name) => varValues.has(name))) rewrite(twin, i, line.rule, build ||= makeBuild(source));
      });
    }

    // Bundlers copy shared rules into every chunk. Of equal rules only the last one can win, but Blink would match
    // each of them against every element, so the earlier ones are taken out of the twins.
    // Per rule: its text; hidden: a later one is equal; last: it hides an earlier one; awaits: the variables that `rule`
    // looked for in vain.
    const lines = new WeakMap(); // twin -> [{ text, hidden, last, rule, awaits }]
    function makeLine(rule, build) {
      missing.clear();
      const text = ruleText(rule, build) || NOTHING, awaits = missing.size ? [...missing] : null;
      return { text, hidden: false, last: false, rule: awaits && rule, awaits };
    }
    function hideRepeats(list) {
      const media = new Map(); // media text -> (rule text -> its last line)
      for (let n = list.length - 1; n >= 0; n--) {
        const twin = list[n], own = lines.get(twin), key = twin.media.mediaText;
        if (own?.length !== twin.cssRules.length) continue;
        if (!media.has(key)) media.set(key, new Map());
        const later = media.get(key);
        for (let i = own.length - 1; i >= 0; i--) {
          const line = own[i];
          if (line.text === NOTHING) continue;
          const winner = later.get(line.text);
          line.last = false;
          if (winner) winner.last = true; else later.set(line.text, line);
          if (line.hidden === !!winner) continue;
          line.hidden = !!winner;
          twin.deleteRule(i);
          twin.insertRule(winner ? NOTHING : line.text, i);
        }
      }
    }
    // Keeps the lines in step with one edit of the twin.
    function editLine(twin, index, removed, ...added) {
      gaps.delete(twin); // the source text no longer tells the whole story
      const old = lines.get(twin).splice(index, removed, ...added);
      if (old[0]?.last) onStale(); // the rule it was hiding is needed again
    }

    const texts = new WeakMap(); // twin -> (rule -> its text after the last single update)
    // Mirrors one CSSOM edit in constant time. Returns false when the twin has to be rebuilt.
    function mirror(source, op, index) {
      const twin = twins.get(source), before = arrivals;
      if (!twin) return false;
      try {
        if (op === 'u') {
          const rule = source.cssRules[index], build = makeBuild(source), line = makeLine(rule, build), { text } = line;
          if (build.lossy) return false;
          let known = texts.get(twin);
          if (!known) texts.set(twin, known = new WeakMap());
          if (known.get(rule) === text) return true; // moved or resized, not recolored
          known.set(rule, text);
          twin.deleteRule(index);
          twin.insertRule(text, index);
          editLine(twin, index, 1, line);
          if (arrivals !== before) onStale();
          return true;
        }
        if (op === 'd') { twin.deleteRule(index); editLine(twin, index, 1); }
        else {
          const line = makeLine(source.cssRules[index], makeBuild(source));
          twin.insertRule(line.text, index);
          editLine(twin, index, 0, line);
          if (arrivals !== before) onStale(); // other rules were waiting for a variable of this one
        }
        return twin.cssRules.length === source.cssRules.length;
      } catch { return false; }
    }

    return {
      twinOf, catchUp, hideRepeats, inlineBuild, mirror, prefetch, candidates,
      usersOf: (key) => users.get(key) || [],
      forget: (source) => twins.delete(source),
      reset: () => { twins = new WeakMap(); lightZone = false; },
      setLightZone: (on) => {
        if (lightZone === !!on) return false;
        lightZone = !!on;
        twins = new WeakMap();
        return true;
      },
      settle: (key) => seen.add(key), // known already, do not ask again
      // Verdicts of inspect() in images.js. A null copy takes one back. True when a twin has to be built again.
      learn(kind, key, copy) {
        const pending = inlineUsers.get(key);
        if (pending) inlineUsers.delete(key);
        const known = kind === 'icon' ? icons : bright;
        if (copy === null ? !known.has(key) : known.get(key) === copy) return false;
        if (copy === null) known.delete(key); else known.set(key, copy);
        const stale = users.get(key) || [];
        for (const ref of stale) twins.delete(ref.deref() || {});
        if (pending) for (const el of pending.elements()) restyle(el);
        return stale.length > 0;
      },
    };
  }

  global.ADMSheets = { create, authoredBackground, declarations, convert, mapTokens, pickColor, quickSelector, excludeLight, keepShorthands, isWhite, isBgVar, varValues, facts };
})(globalThis);
