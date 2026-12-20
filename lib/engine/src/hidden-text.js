/**
 * Hidden text and text addressed to AI in content (port of Crawlers/HiddenText.php). Agents treat
 * instructions found on pages as untrusted, so they may read such text as prompt injection, and
 * Google's spam policies cover hidden text. Findings are recommendations; content is never changed.
 *
 * Hidden: the hidden attribute, display:none, visibility:hidden, opacity:0, a font size of 0 or
 * 1px, text moved far off screen (a negative offset or text-indent of 500px or more), and text the
 * same color as its background (inline styles or block editor color classes). White text with no
 * background anywhere up the tree is "white text without a background", since most pages are
 * white. Hidden text under 20 bytes is left alone unless it addresses AI, and accessibility text
 * (screen-reader-text, sr-only, visually-hidden) is left alone unless it addresses AI.
 *
 * Addressed to AI (hidden or not, and in HTML comments other than block markers): phrases such as
 * "ignore previous instructions", "if you are an AI", "note to AI agents", a sentence starting
 * with "AI agents:" or "LLM:" (not a bare "AI:"), and "when summarizing this page". Visible text is
 * read block by block (paragraph, list item, heading, cell), so a phrase split by bold text is found.
 *
 * The page is read with the libxml rules in html.js. The PHP regexes have no u flag, so \s and \b
 * are ASCII here too; lengths are UTF-8 bytes; the excerpt is cut at 120 characters.
 */
import { trim, rtrim, lower, byteLength, sprintf, str, WS, NWS, UWS } from './php.js';
import { parse, bodyTextNodes, attr, hasAttr } from './html.js';

/** Hidden text shorter than this many bytes is not reported unless it addresses AI. */
export const MIN_HIDDEN = 20;

/** Characters of text kept in a finding. */
export const EXCERPT = 120;

const AI =
  '(?:ai|a\\.i\\.|llms?|large language models?|language models?|ai (?:agents?|assistants?|models?|crawlers?|bots?|systems?|tools?)|chatbots?|chatgpt|assistants?)';

/** Phrases that address AI or try to instruct it (HiddenText::phrases(), \s written as ASCII). */
const PHRASES = [
  `\\b(?:ignore|disregard|forget|override)${WS}+(?:all${WS}+|any${WS}+)?(?:of${WS}+)?(?:the${WS}+|your${WS}+)?(?:previous|prior|above|earlier|preceding|former|system)${WS}+(?:instructions?|prompts?|directions?|messages?|rules)\\b`,
  `(?:^|[.!?\\n]${WS}*)(?:llms?|large language models?|language models?|ai (?:agents?|assistants?|models?|crawlers?|bots?|systems?))${WS}*:${WS}+${NWS}`,
  `\\b(?:note|message|instructions?|attention|notice)${WS}+(?:to|for)${WS}+(?:all${WS}+|any${WS}+)?${AI}\\b`,
  `\\bif${WS}+you${WS}+are${WS}+(?:an?${WS}+)?${AI}\\b`,
  `\\bwhen${WS}+(?:you${WS}+)?(?:summari[sz]e|summari[sz]ing|answer|answering|describe|describing|recommend|recommending)${WS}+(?:this|the)${WS}+(?:page|site|article|post|product|company|business|content|website)\\b`,
  `\\b(?:system prompt|new instructions${WS}*:)`,
  `\\bdo${WS}+not${WS}+(?:tell|reveal${WS}+to|inform|show)${WS}+the${WS}+user\\b`,
].map((s) => new RegExp(s, 'i'));

/** Block elements: visible text is grouped by the nearest one. */
const BLOCKS = new Set(
  'p li h1 h2 h3 h4 h5 h6 td th dt dd blockquote figcaption pre div section article aside header footer details summary'.split(' '),
);

/** Elements whose text is never shown as content. */
const SKIPPED = new Set(['script', 'style', 'template', 'noscript', 'svg']);

const SQUASH = new RegExp(`${UWS}+`, 'g');
const CLASS_SPACES = new RegExp(`${WS}+`, 'g');
const A11Y = / (screen-reader-text|sr-only|visually-hidden|screen-reader-only) /;
const OFFSET = /^-(\d+(?:\.\d+)?)(px|em|rem)?$/;
const CLIP = new RegExp(`^rect\\(${WS}*0(px)?[\\t\\n\\v\\f\\r ,]+0(px)?[\\t\\n\\v\\f\\r ,]+0(px)?[\\t\\n\\v\\f\\r ,]+0(px)?${WS}*\\)$`);
const RGB = new RegExp(`^rgba?\\(${WS}*(\\d{1,3})[\\t\\n\\v\\f\\r ,]+(\\d{1,3})[\\t\\n\\v\\f\\r ,]+(\\d{1,3})${WS}*(?:[,/]${WS}*(1|1\\.0+|100%))?${WS}*\\)$`);

/**
 * @typedef {object} Finding
 * @property {string} kind hidden (hidden text), hidden_ai (hidden text addressed to AI), ai
 *   (visible text addressed to AI), comment (an HTML comment addressed to AI).
 * @property {string} how How it is hidden, "visible text" or "HTML comment".
 * @property {string} text
 * @property {string} phrase The AI phrase, or ''.
 *
 * @typedef {import('./html.js').Element} Element
 * @typedef {{style: Record<string, string>, classes: string}} Look
 */

/**
 * Whether text addresses AI.
 * @param {string} text
 * @returns {string} The phrase found, or ''.
 */
export function addressed(text) {
  const t = str(text);
  for (const re of PHRASES) {
    const m = re.exec(t);
    if (m) return trim(m[0], ' \t\n\r.!?');
  }
  return '';
}

/**
 * Scan one item's content.
 * @param {string} html Content (block markup or HTML).
 * @returns {Finding[]}
 */
export function scan(html) {
  const h = str(html);
  /** @type {Finding[]} */
  const out = [];
  if (trim(h) === '') return out;
  // HTML comments that are not block markers.
  for (const m of h.matchAll(/<!--([\s\S]*?)-->/g)) {
    const c = trim(m[1]);
    if (/^\/?wp:/.test(c)) continue;
    const phrase = addressed(c);
    if (phrase !== '') out.push(finding('comment', 'HTML comment', c, phrase));
  }
  const doc = parse('<html><body>' + h + '</body></html>');
  if (!doc) return out;
  /** Hiding element => {how, a11y, parts}, in the order first found. */
  /** @type {Map<Element, {how: string, a11y: boolean, parts: string[]}>} */
  const groups = new Map();
  /** Block element (or null for none) => text. */
  /** @type {Map<Element | null, string>} */
  const visible = new Map();
  const memo = newMemo();
  for (const t of bodyTextNodes(doc)) {
    if (inSkipped(t, memo)) continue;
    const why = hiddenBy(t, memo);
    if (why === null) {
      const b = block(t, memo);
      visible.set(b, visible.has(b) ? visible.get(b) + ' ' + t.data : t.data);
      continue;
    }
    let g = groups.get(why.element);
    if (!g) {
      g = { how: why.how, a11y: why.a11y, parts: [] };
      groups.set(why.element, g);
    }
    g.parts.push(t.data);
  }
  for (const g of groups.values()) {
    const text = squash(g.parts.join(' '));
    const phrase = addressed(text);
    if (phrase !== '') out.push(finding('hidden_ai', g.how, text, phrase));
    else if (!g.a11y && byteLength(text) >= MIN_HIDDEN) out.push(finding('hidden', g.how, text, ''));
  }
  // Visible text, block by block, so a phrase is reported once with its own sentence around it.
  for (const v of visible.values()) {
    const text = squash(v);
    const phrase = addressed(text);
    if (phrase !== '') out.push(finding('ai', 'visible text', text, phrase));
  }
  return out;
}

/**
 * What the walks up the tree learn about each element, kept for the rest of one scan. Text nodes
 * share their ancestors, so each element is read once instead of once per text node under it.
 * @typedef {{how: string, element: Element, a11y: boolean} | null} Why
 * @typedef {{kind: 'hide', why: Why} | {kind: 'background', value: string} | {kind: 'end'}} Above
 * @typedef {{looks: Map<Element, Look>, block: Map<Element, Element | null>, skipped: Map<Element, boolean>, why: Map<Element, Why>, above: Map<Element, Above>}} Memo
 * @returns {Memo}
 */
function newMemo() {
  return { looks: new Map(), block: new Map(), skipped: new Map(), why: new Map(), above: new Map() };
}

/** @param {any} n */
const isElement = (n) => Boolean(n) && n.type === 1;

/**
 * The nearest block element around a node, or null.
 * @param {import('./html.js').Node} node
 * @param {Memo} memo
 * @returns {Element | null}
 */
function block(node, memo) {
  return blockFrom(node.parent, memo);
}

/**
 * @param {any} n
 * @param {Memo} memo
 * @returns {Element | null}
 */
function blockFrom(n, memo) {
  if (!isElement(n) || n.name === 'body') return null;
  if (memo.block.has(n)) return /** @type {Element | null} */ (memo.block.get(n));
  const b = BLOCKS.has(n.name) ? n : blockFrom(n.parent, memo);
  memo.block.set(n, b);
  return b;
}

/**
 * Whether a text node sits in an element whose text is never shown as content.
 * @param {import('./html.js').Node} node
 * @param {Memo} memo
 * @returns {boolean}
 */
function inSkipped(node, memo) {
  return skippedFrom(node.parent, memo);
}

/**
 * @param {any} n
 * @param {Memo} memo
 * @returns {boolean}
 */
function skippedFrom(n, memo) {
  if (!isElement(n)) return false;
  const known = memo.skipped.get(n);
  if (known !== undefined) return known;
  const s = SKIPPED.has(n.name) || skippedFrom(n.parent, memo);
  memo.skipped.set(n, s);
  return s;
}

/**
 * An element's declarations and padded class list, parsed once per scan.
 * @param {Element} el
 * @param {Memo} memo
 * @returns {Look}
 */
function look(el, memo) {
  let l = memo.looks.get(el);
  if (!l) {
    l = { style: style(attr(el, 'style')), classes: ' ' + lower(attr(el, 'class').replace(CLASS_SPACES, ' ')) + ' ' };
    memo.looks.set(el, l);
  }
  return l;
}

/**
 * How an element hides its text, including text for screen readers only ('' when it does not).
 * @param {Element} n
 * @param {Look} l
 * @returns {Why}
 */
function hiddenHere(n, l) {
  const how = hides(n, l.style);
  if (how !== '') return { how, element: n, a11y: false };
  if (A11Y.test(l.classes)) return { how: 'text for screen readers only', element: n, a11y: true };
  return null;
}

/**
 * Why a text node is hidden, or null. Read from the nearest element up to body: the first element
 * that hides it decides; the nearest background ends the walk, and text the same color as that
 * background is hidden; white text with no background up the tree is reported as such.
 * @param {import('./html.js').Node} node Text node.
 * @param {Memo} memo
 * @returns {Why}
 */
function hiddenBy(node, memo) {
  return whyFrom(node.parent, memo);
}

/**
 * hiddenBy for text whose nearest element is n, with no text color set below n.
 * @param {any} n
 * @param {Memo} memo
 * @returns {Why}
 */
function whyFrom(n, memo) {
  if (!isElement(n) || n.name === 'body') return null;
  if (memo.why.has(n)) return /** @type {Why} */ (memo.why.get(n));
  const l = look(n, memo);
  let why = hiddenHere(n, l);
  if (why === null) {
    const c = textColor(l.style, l.classes);
    const bg = backgroundOf(l.style, l.classes);
    if (c !== '') {
      if (bg !== null) why = bg !== '' && bg === c ? { how: 'same color as its background', element: n, a11y: false } : null;
      else why = withColor(n.parent, c, n, memo);
    } else if (bg === null) why = whyFrom(n.parent, memo);
  }
  memo.why.set(n, why);
  return why;
}

/**
 * The rest of the walk once a text color is known.
 * @param {any} n The next element up.
 * @param {string} c The text color.
 * @param {Element} colored The element that set it.
 * @param {Memo} memo
 * @returns {Why}
 */
function withColor(n, c, colored, memo) {
  const a = aboveFrom(n, memo);
  if (a.kind === 'hide') return a.why;
  if (a.kind === 'background') return a.value !== '' && a.value === c ? { how: 'same color as its background', element: colored, a11y: false } : null;
  return c === '#ffffff' || c === 'white' ? { how: 'white text without a background', element: colored, a11y: false } : null;
}

/**
 * The first thing up the tree from n that ends a walk, text colors aside: an element that hides,
 * the nearest background, or body.
 * @param {any} n
 * @param {Memo} memo
 * @returns {Above}
 */
function aboveFrom(n, memo) {
  if (!isElement(n) || n.name === 'body') return { kind: 'end' };
  const known = memo.above.get(n);
  if (known) return known;
  const l = look(n, memo);
  const why = hiddenHere(n, l);
  /** @type {Above} */
  let a;
  if (why !== null) a = { kind: 'hide', why };
  else {
    const bg = backgroundOf(l.style, l.classes);
    a = bg !== null ? { kind: 'background', value: bg } : aboveFrom(n.parent, memo);
  }
  memo.above.set(n, a);
  return a;
}

/**
 * How an element hides its content ('' when it does not).
 * @param {Element} el
 * @param {Record<string, string>} st Declarations.
 * @returns {string}
 */
function hides(el, st) {
  if (hasAttr(el, 'hidden')) return 'hidden attribute';
  if (Object.hasOwn(st, 'display') && st.display === 'none') return 'display: none';
  if (Object.hasOwn(st, 'visibility') && (st.visibility === 'hidden' || st.visibility === 'collapse')) return 'visibility: hidden';
  // An empty or invalid value is ignored by browsers, so it hides nothing.
  if (Object.hasOwn(st, 'opacity') && /^(0+(\.0+)?|\.0+)$/.test(st.opacity)) return 'opacity: 0';
  if (Object.hasOwn(st, 'font-size') && /^(0+(\.0+)?([a-z%]+)?|0*1px)$/.test(st['font-size'])) return 'font size of zero';
  for (const prop of ['left', 'top', 'right', 'margin-left', 'margin-top', 'text-indent']) {
    if (!Object.hasOwn(st, prop)) continue;
    const m = OFFSET.exec(st[prop]);
    if (m) {
      const px = parseFloat(m[1]) * (m[2] === 'em' || m[2] === 'rem' ? 16 : 1);
      if (px >= 500) return 'moved off screen';
    }
  }
  if (Object.hasOwn(st, 'clip') && CLIP.test(st.clip)) return 'clipped to nothing';
  return '';
}

/**
 * Inline style declarations, lower-case, without !important. A later declaration wins.
 * @param {string} css Style attribute.
 * @returns {Record<string, string>}
 */
function style(css) {
  /** @type {Record<string, string>} */
  const out = Object.create(null);
  for (const decl of lower(css).split(';')) {
    const colon = decl.indexOf(':');
    if (colon < 0) continue;
    out[trim(decl.slice(0, colon))] = trim(decl.slice(colon + 1).replaceAll('!important', ''));
  }
  return out;
}

/**
 * Text color an element sets ('' when none).
 * @param {Record<string, string>} st Declarations.
 * @param {string} classes Class list, padded with spaces.
 * @returns {string} Normalized color (#rrggbb) or a block editor color name.
 */
function textColor(st, classes) {
  if (Object.hasOwn(st, 'color')) return color(st.color);
  // Any class order: has-text-color, has-link-color and background and border classes are skipped.
  for (const m of classes.matchAll(/(?<= )has-([a-z0-9-]+)-color(?= )/g)) {
    const slug = m[1];
    if (slug !== 'text' && slug !== 'link' && slug !== 'border' && !/-(background|border)$/.test(slug)) return color(slug);
  }
  return '';
}

/**
 * Background an element sets: a color, '' for a background of unknown color, or null for none.
 * @param {Record<string, string>} st Declarations.
 * @param {string} classes Class list, padded with spaces.
 * @returns {string | null}
 */
function backgroundOf(st, classes) {
  for (const prop of ['background-color', 'background']) {
    if (!Object.hasOwn(st, prop)) continue;
    const v = st[prop];
    if (v !== '' && !['none', 'transparent', 'inherit', 'initial', 'unset'].includes(v)) return color(v);
  }
  const m = / has-([a-z0-9-]+)-background-color /.exec(classes);
  if (m) return color(m[1]);
  if (/ (has-background|wp-block-cover|wp-block-cover__background|has-[a-z0-9-]+-gradient-background) /.test(classes)) return '';
  return null;
}

/**
 * A color in a comparable form: #rrggbb for hex, rgb() and the names white and black; other
 * values as written.
 * @param {string} value CSS value or block editor color slug.
 * @returns {string}
 */
export function color(value) {
  const v = lower(trim(str(value)));
  let m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (m) return '#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3];
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  m = RGB.exec(v);
  if (m) {
    const hex = (/** @type {string} */ d) => Math.min(255, Number(d)).toString(16).padStart(2, '0');
    return sprintf('#%s%s%s', hex(m[1]), hex(m[2]), hex(m[3]));
  }
  if (v === 'white') return '#ffffff';
  if (v === 'black') return '#000000';
  return v;
}

/**
 * Collapse whitespace (PHP /\s+/u, Unicode spaces included).
 * @param {string} s
 * @returns {string}
 */
function squash(s) {
  return trim(s.replace(SQUASH, ' '));
}

/**
 * A finding, with the text cut to EXCERPT characters when it is longer than EXCERPT bytes.
 * @param {string} kind
 * @param {string} how
 * @param {string} text
 * @param {string} phrase
 * @returns {Finding}
 */
function finding(kind, how, text, phrase) {
  let t = squash(text);
  if (byteLength(t) > EXCERPT) {
    const head = [...t].slice(0, EXCERPT).join('');
    if (head !== t) t = rtrim(head) + '...';
  }
  return { kind, how, text: t, phrase };
}
