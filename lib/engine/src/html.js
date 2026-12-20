/**
 * A small HTML reader that builds the same tree as the PHP plugin's parser.
 *
 * Why not a browser parser or a library: the PHP checks read pages with PHP's DOM extension, which
 * uses libxml2's HTML parser (2.9.14 in the golden cases), not the HTML5 algorithm. libxml has its
 * own rules for where elements go: a meta tag before any body text is put in a head, a p closes
 * an open b, HTML5 elements are unknown (a section in the head keeps its children in the head),
 * <div/> closes itself, entities need their semicolon, and so on. A browser parser (DOMParser,
 * htmlparser2, parse5) follows other rules, so findings would drift from the plugin. This module
 * copies the libxml rules the checks depend on, in about 500 lines and no dependencies. It runs
 * unchanged in browsers, Workers and Node.
 *
 * What it copies from libxml2 2.9.14 (HTMLparser.c) as PHP calls it (Html::load in goose-tools:
 * no recovery flag, input cut at 2 MB, NUL bytes removed):
 * - Implied html, head and body elements, and the p that text directly in html or head gets.
 * - Which start tags close which open elements (htmlStartClose), and end tag priorities
 *   (htmlEndPriority) for misnested end tags.
 * - Misplaced html, head and body tags are dropped, and so is their matching end tag.
 * - Empty elements (br, img, meta and the other HTML 4 ones) and "/>" closing any element.
 * - Script and style content is raw text up to the next "</" and a letter.
 * - The 253 HTML 4 entities (plus apos), only with a semicolon; numeric references with or
 *   without one; invalid references are dropped in text and cut an attribute value short.
 * - Tag and attribute names: ASCII letters, digits, ":", "-", "_", ".", at most 100 characters,
 *   lower-cased; "prefix:name" elements are named "name". The first copy of an attribute wins.
 *   HTML 4 boolean attributes without a value (defer, selected) get their name as value.
 * - Comments end at "-->" or "--!>"; an unterminated comment drops the rest of the page.
 * - Control characters that XML does not allow are dropped from text.
 * The tables were checked against libxml2 2.9.14 itself, tag pair by tag pair.
 *
 * Not copied: a meta charset other than UTF-8 makes libxml read the rest of the page in that
 * encoding. Here the page is always read as the text it already is.
 */
import { trim, lower, cutBytes, UWS } from './php.js';

/** Largest page read, in UTF-8 bytes (Html::MAX_BYTES: Googlebot reads the first 2 MB). */
export const MAX_BYTES = 2097152;

/**
 * @typedef {object} Element
 * @property {1} type
 * @property {string} name Lower-case local name.
 * @property {Record<string, string>} attrs Attribute name => value (no prototype).
 * @property {Node[]} children
 * @property {Element | Document} parent
 *
 * @typedef {object} Text
 * @property {3 | 4} type 3 for text, 4 for script and style content.
 * @property {string} data
 * @property {Element | Document} parent
 *
 * @typedef {object} Other
 * @property {7 | 8} type 7 for a processing instruction, 8 for a comment.
 * @property {string} data
 * @property {Element | Document} parent
 *
 * @typedef {Element | Text | Other} Node
 *
 * @typedef {object} Document
 * @property {9} type
 * @property {Node[]} children Top-level nodes. libxml can make more than one html element.
 */

/**
 * Open elements and the new start tags that close them (libxml htmlStartClose, checked pair by
 * pair against libxml 2.9.14). Key: open element. Value: start tags that close it.
 * @type {Record<string, Set<string>>}
 */
const CLOSED_BY = (() => {
  const h = 'h1 h2 h3 h4 h5 h6';
  const rows = {
    a: 'a fieldset table td th',
    address: 'dd dl dt form li ul',
    b: 'center p td th',
    big: 'p',
    caption: 'col colgroup tbody tfoot thead tr',
    colgroup: 'colgroup tbody tfoot thead tr',
    dd: 'dt',
    dir: 'dd dl dt form ul',
    dl: 'form li',
    dt: 'dd dl',
    font: 'center td th',
    form: 'form',
    i: 'center p td th',
    legend: 'fieldset',
    li: 'li',
    listing: 'dd dl dt fieldset form li table ul',
    menu: 'dd dl dt form ul',
    ol: 'form ul',
    option: 'optgroup option',
    p:
      'address blockquote body caption center col colgroup dd dir div dl dt fieldset form frameset ' +
      `${h} head hr li listing menu ol p pre table tbody td tfoot th title tr ul xmp`,
    pre: 'dd dl dt fieldset form li table ul',
    s: 'p',
    small: 'p',
    span: 'td th',
    strike: 'p',
    tbody: 'tbody tfoot',
    td: 'tbody td tfoot th tr',
    tfoot: 'tbody',
    th: 'tbody td tfoot th tr',
    thead: 'tbody tfoot',
    script: 'noscript',
    style: 'body frameset',
    title: 'body frameset',
    tr: 'tbody tfoot tr',
    tt: 'p',
    u: 'p td th',
    ul: 'address form menu ol pre',
    xmp: 'dd dl dt fieldset form li table ul',
    head:
      'a abbr acronym address b bdo big blockquote body br center cite code dd dfn dir div dl dt em ' +
      `fieldset font form frameset ${h} hr i iframe img kbd li listing map menu ol p pre q s samp ` +
      'small span strike strong sub sup table tt u ul var xmp',
  };
  /** @type {Record<string, Set<string>>} */
  const out = Object.create(null);
  for (const [old, closers] of Object.entries(rows)) out[old] = new Set(closers.split(' '));
  for (const x of h.split(' ')) out[x] = new Set('fieldset form li p table'.split(' '));
  return out;
})();

/** Elements that never have content (libxml's HTML 4 table). */
const EMPTY = new Set('area base basefont br col frame hr img input isindex link meta param'.split(' '));

/** HTML 4 boolean attributes: written without a value, libxml gives them their own name as value. */
const BOOLEAN_ATTRS = new Set(
  'checked compact declare defer disabled ismap multiple nohref noresize noshade nowrap readonly selected'.split(' '),
);

/** Start tags that go into an implied head when nothing but html is open. */
const HEAD_TAGS = new Set('script style meta link title base'.split(' '));

/** End tag priorities (htmlEndPriority): an end tag cannot close an open element of higher priority. */
/** @type {Record<string, number>} */
const PRIORITY = Object.assign(Object.create(null), {
  div: 150,
  td: 160,
  th: 160,
  tr: 170,
  thead: 180,
  tbody: 180,
  tfoot: 180,
  table: 190,
  head: 200,
  body: 200,
  html: 220,
});

/**
 * The entities libxml 2.9.14 knows: HTML 4.01 plus apos, each "name code" with the code point in
 * base 36. Read from libxml by decoding every HTML5 entity name.
 */
const ENTITY_TEXT =
  'AElig 5i Aacute 5d Acirc 5e Agrave 5c Alpha pd Aring 5h Atilde 5f Auml 5g Beta pe Ccedil 5j Chi pz Dagger 6ch ' +
  'Delta pg ETH 5s Eacute 5l Ecirc 5m Egrave 5k Epsilon ph Eta pj Euml 5n Gamma pf Iacute 5p Icirc 5q Igrave 5o ' +
  'Iota pl Iuml 5r Kappa pm Lambda pn Mu po Ntilde 5t Nu pp OElig 9e Oacute 5v Ocirc 5w Ograve 5u Omega q1 ' +
  'Omicron pr Oslash 60 Otilde 5x Ouml 5y Phi py Pi ps Prime 6cz Psi q0 Rho pt Scaron 9s Sigma pv THORN 66 Tau pw ' +
  'Theta pk Uacute 62 Ucirc 63 Ugrave 61 Upsilon px Uuml 64 Xi pq Yacute 65 Yuml ag Zeta pi aacute 69 acirc 6a ' +
  'acute 50 aelig 6e agrave 68 alefsym 6k5 alpha q9 amp 12 and 6qv ang 6qo apos 13 aring 6d asymp 6rs atilde 6b ' +
  'auml 6c bdquo 6ce beta qa brvbar 4m bull 6ci cap 6qx ccedil 6f cedil 54 cent 4i chi qv circ jq clubs 7kz ' +
  'cong 6rp copy 4p crarr 6np cup 6qy curren 4k dArr 6oj dagger 6cg darr 6mr deg 4w delta qc diams 7l2 divide 6v ' +
  'eacute 6h ecirc 6i egrave 6g empty 6px emsp 6bn ensp 6bm epsilon qd equiv 6sh eta qf eth 6o euml 6j euro 6gc ' +
  'exist 6pv fnof b6 forall 6ps frac12 59 frac14 58 frac34 5a frasl 6dg gamma qb ge 6sl gt 1q hArr 6ok harr 6ms ' +
  'hearts 7l1 hellip 6cm iacute 6l icirc 6m iexcl 4h igrave 6k image 6j5 infin 6qm int 6qz iota qh iquest 5b ' +
  'isin 6q0 iuml 6n kappa qi lArr 6og lambda qj lang 6y1 laquo 4r larr 6mo lceil 6x4 ldquo 6cc le 6sk lfloor 6x6 ' +
  'lowast 6qf loz 7gq lrm 6by lsaquo 6d5 lsquo 6c8 lt 1o macr 4v mdash 6c4 micro 51 middot 53 minus 6qa mu qk ' +
  'nabla 6pz nbsp 4g ndash 6c3 ne 6sg ni 6q3 not 4s notin 6q1 nsub 6tg ntilde 6p nu ql oacute 6r ocirc 6s ' +
  'oelig 9f ograve 6q oline 6da omega qx omicron qn oplus 6tx or 6qw ordf 4q ordm 56 oslash 6w otilde 6t ' +
  'otimes 6tz ouml 6u para 52 part 6pu permil 6cw perp 6ud phi qu pi qo piv ra plusmn 4x pound 4j prime 6cy ' +
  'prod 6q7 prop 6ql psi qw quot y rArr 6oi radic 6qi rang 6y2 raquo 57 rarr 6mq rceil 6x5 rdquo 6cd real 6jg ' +
  'reg 4u rfloor 6x7 rho qp rlm 6bz rsaquo 6d6 rsquo 6c9 sbquo 6ca scaron 9t sdot 6v9 sect 4n shy 4t sigma qr ' +
  'sigmaf qq sim 6rg spades 7kw sub 6te sube 6ti sum 6q9 sup 6tf sup1 55 sup2 4y sup3 4z supe 6tj szlig 67 tau qs ' +
  'there4 6r8 theta qg thetasym r5 thinsp 6bt thorn 72 tilde kc times 5z trade 6jm uArr 6oh uacute 6y uarr 6mp ' +
  'ucirc 6z ugrave 6x uml 4o upsih r6 upsilon qt uuml 70 weierp 6jc xi qm yacute 71 yen 4l yuml 73 zeta qe ' +
  'zwj 6bx zwnj 6bw';

/** @type {Record<string, string>} */
const ENTITIES = (() => {
  /** @type {Record<string, string>} */
  const out = Object.create(null);
  const parts = ENTITY_TEXT.split(' ');
  for (let k = 0; k < parts.length; k += 2) out[parts[k]] = String.fromCodePoint(parseInt(parts[k + 1], 36));
  return out;
})();

/** Text up to the next tag or reference. */
const TEXT_RUN = /[^<&]+/y;
/** Script and style content ends at "</" followed by a letter. */
const RAW_END = /<\/[A-Za-z]/g;
/** Characters XML does not allow, which libxml drops from text. */
const BAD_CHARS = /[\x01-\x08\x0b\x0c\x0e-\x1f￾￿]/g;
/** libxml's IS_BLANK_CH: space, tab, newline, carriage return (not form feed). */
const ONLY_BLANKS = /^[ \t\n\r]*$/;
/** An entity name (an XML name; ASCII is enough, since every known entity is ASCII). */
const ENTITY_NAME = /[A-Za-z_:][A-Za-z0-9._:-]*/y;
/** Unquoted and quoted attribute value runs. */
const ATTR_BARE = /[^&> \t\n\r]+/y;
const ATTR_DQ = /[^&"]+/y;
const ATTR_SQ = /[^&']+/y;

/** @param {number} c */
const isLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
/** @param {number} c */
const isBlank = (c) => c === 32 || c === 9 || c === 10 || c === 13;
/** @param {number} c */
const isNameChar = (c) => isLetter(c) || (c >= 48 && c <= 57) || c === 58 || c === 45 || c === 95 || c === 46;

/**
 * libxml's IS_CHAR: the code points XML allows.
 * @param {number} c
 * @returns {boolean}
 */
function isXmlChar(c) {
  return c === 9 || c === 10 || c === 13 || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff);
}

/**
 * The element name libxml stores for a tag name: the part after the first colon of "prefix:name".
 * @param {string} name
 * @returns {string}
 */
function localName(name) {
  const k = name.indexOf(':');
  return k > 0 && k < name.length - 1 ? name.slice(k + 1) : name;
}

/**
 * Read HTML the way Html::load() in goose-tools does: cut at 2 MB, nothing for blank input,
 * NUL characters removed, then libxml's tree rules.
 * @param {string} html
 * @returns {Document | null} Null when the page is empty or only whitespace.
 */
export function parse(html) {
  let s = cutBytes(String(html), MAX_BYTES);
  if (trim(s) === '') return null;
  if (s.includes('\0')) s = s.replaceAll('\0', '');
  return build(s);
}

/**
 * Build the tree.
 * @param {string} s
 * @returns {Document}
 */
function build(s) {
  /** @type {Document} */
  const doc = { type: 9, children: [] };
  /** Open elements: stack names keep a "prefix:" that element names drop. */
  /** @type {{name: string, el: Element}[]} */
  const stack = [];
  const n = s.length;
  let i = 0;
  /** libxml ctxt->html: 3 once a head was opened, 10 once a body was opened. */
  let seen = 1;
  /** Misplaced html, head and body tags dropped, whose end tags are dropped too. */
  let depth = 0;

  /** @returns {string | null} */
  const topName = () => (stack.length ? stack[stack.length - 1].name : null);

  /**
   * @param {string} name
   * @param {Record<string, string>} attrs
   */
  function push(name, attrs) {
    if (name === 'head' && seen < 3) seen = 3;
    if (name === 'body' && seen < 10) seen = 10;
    const parent = stack.length ? stack[stack.length - 1].el : doc;
    /** @type {Element} */
    const el = { type: 1, name: localName(name), attrs, children: [], parent };
    parent.children.push(el);
    stack.push({ name, el });
  }

  /** @param {string} newTag */
  function autoClose(newTag) {
    while (stack.length) {
      const closers = CLOSED_BY[stack[stack.length - 1].name];
      if (!closers || !closers.has(newTag)) break;
      stack.pop();
    }
  }

  /** @param {string} newTag */
  function checkImplied(newTag) {
    if (newTag === 'html') return;
    if (!stack.length) push('html', Object.create(null));
    if (newTag === 'body' || newTag === 'head') return;
    if (stack.length <= 1 && HEAD_TAGS.has(newTag)) {
      if (seen >= 3) return;
      push('head', Object.create(null));
    } else if (newTag !== 'noframes' && newTag !== 'frame' && newTag !== 'frameset') {
      if (seen >= 10) return;
      for (const e of stack) if (e.name === 'body' || e.name === 'head') return;
      push('body', Object.create(null));
    }
  }

  /** Text directly in html or head, or before anything, gets a p (htmlCheckParagraph). */
  function checkParagraph() {
    const t = topName();
    if (t === null || t === 'html' || t === 'head') {
      autoClose('p');
      checkImplied('p');
      push('p', Object.create(null));
    }
  }

  /**
   * Append text to the current element, joined to a text node right before it.
   * @param {string} t
   * @param {3 | 4} [type]
   */
  function text(t, type = 3) {
    if (!stack.length) return;
    const el = stack[stack.length - 1].el;
    const last = el.children[el.children.length - 1];
    if (type === 3 && last && last.type === 3) last.data += t;
    else el.children.push({ type, data: t, parent: el });
  }

  /** @param {7 | 8} type @param {string} data */
  function other(type, data) {
    const parent = stack.length ? stack[stack.length - 1].el : doc;
    parent.children.push({ type, data, parent });
  }

  function skipBlanks() {
    while (i < n && isBlank(s.charCodeAt(i))) i++;
  }

  /** A tag or attribute name (htmlParseHTMLName), lower-cased, or null. */
  function htmlName() {
    const c = s.charCodeAt(i);
    if (!(isLetter(c) || c === 95 || c === 58 || c === 46)) return null;
    const start = i;
    while (i < n && i - start < 100 && isNameChar(s.charCodeAt(i))) i++;
    return lower(s.slice(start, i));
  }

  /** An entity name after "&", or null. */
  function entityName() {
    ENTITY_NAME.lastIndex = i;
    const m = ENTITY_NAME.exec(s);
    if (!m) return null;
    i += m[0].length;
    return m[0];
  }

  /** A numeric reference at "&#": its code point, or 0 when it is not a valid character. */
  function charRef() {
    let val = 0;
    if (s[i + 2] === 'x' || s[i + 2] === 'X') {
      i += 3;
      while (i < n && s[i] !== ';') {
        const d = parseInt(s[i], 16);
        if (Number.isNaN(d)) break;
        if (val < 0x110000) val = val * 16 + d;
        i++;
      }
    } else {
      i += 2;
      while (i < n && s[i] !== ';') {
        const c = s.charCodeAt(i);
        if (c < 48 || c > 57) break;
        if (val < 0x110000) val = val * 10 + (c - 48);
        i++;
      }
    }
    if (s[i] === ';') i++;
    return isXmlChar(val) ? val : 0;
  }

  /** "&" in text (htmlParseReference). */
  function reference() {
    if (s[i + 1] === '#') {
      const c = charRef();
      if (c === 0) return;
      checkParagraph();
      text(String.fromCodePoint(c));
      return;
    }
    i++;
    const name = entityName();
    checkParagraph();
    if (name === null) text('&');
    else if (s[i] === ';' && name in ENTITIES) {
      i++;
      text(ENTITIES[name]);
    } else text('&' + name);
  }

  /** Text up to the next "<" or "&" (htmlParseCharData). */
  function charData() {
    TEXT_RUN.lastIndex = i;
    let run = /** @type {RegExpExecArray} */ (TEXT_RUN.exec(s))[0];
    i += run.length;
    BAD_CHARS.lastIndex = 0;
    if (BAD_CHARS.test(run)) run = run.replace(BAD_CHARS, '');
    if (run === '') return;
    // Blank text gets no paragraph, unless a reference follows it (libxml's areBlanks).
    if (!ONLY_BLANKS.test(run) || s[i] === '&') checkParagraph();
    text(run);
  }

  /** Script or style content (htmlParseScript without recovery). */
  function raw() {
    RAW_END.lastIndex = i;
    const m = RAW_END.exec(s);
    const end = m ? m.index : n;
    let run = s.slice(i, end);
    i = end;
    BAD_CHARS.lastIndex = 0;
    if (BAD_CHARS.test(run)) run = run.replace(BAD_CHARS, '');
    if (run !== '') text(run, 4);
  }

  /**
   * An attribute value after "=" (htmlParseAttValue).
   * @returns {string}
   */
  function attValue() {
    const q = s[i];
    if (q === '"' || q === "'") {
      i++;
      const v = attText(q === '"' ? ATTR_DQ : ATTR_SQ);
      if (s[i] === q) i++;
      return v;
    }
    return attText(ATTR_BARE);
  }

  /**
   * Attribute text with references decoded. An invalid numeric reference ends the value: libxml
   * writes a NUL byte for it.
   * @param {RegExp} run What a run of plain characters may hold.
   * @returns {string}
   */
  function attText(run) {
    let out = '';
    let cut = false;
    while (i < n) {
      run.lastIndex = i;
      const m = run.exec(s);
      if (m) {
        if (!cut) out += m[0];
        i += m[0].length;
        continue;
      }
      const c = s[i];
      if (c !== '&') break; // the quote, or for an unquoted value ">" or a blank
      if (s[i + 1] === '#') {
        const cp = charRef();
        if (cp === 0) cut = true;
        else if (!cut) out += String.fromCodePoint(cp);
        continue;
      }
      i++;
      const name = entityName();
      let piece;
      if (name === null) piece = '&';
      else if (s[i] === ';' && name in ENTITIES) {
        i++;
        piece = ENTITIES[name];
      } else piece = '&' + name;
      if (!cut) out += piece;
    }
    return out;
  }

  /** A start tag and what follows it (htmlParseStartTag and htmlParseElementInternal). */
  function element() {
    i++;
    const name = /** @type {string} */ (htmlName());
    autoClose(name);
    checkImplied(name);
    let discard = false;
    if (name === 'html' && stack.length > 0) {
      discard = true;
      depth++;
    }
    if (name === 'head' && stack.length !== 1) {
      discard = true;
      depth++;
    }
    if (name === 'body') {
      for (const e of stack) {
        if (e.name === 'body') {
          discard = true;
          depth++;
        }
      }
    }
    /** @type {Record<string, string>} */
    const attrs = Object.create(null);
    skipBlanks();
    while (i < n && s[i] !== '>' && !(s[i] === '/' && s[i + 1] === '>')) {
      const an = htmlName();
      if (an !== null) {
        skipBlanks();
        let v = BOOLEAN_ATTRS.has(an) ? an : '';
        if (s[i] === '=') {
          i++;
          skipBlanks();
          v = attValue();
        }
        if (!(an in attrs)) attrs[an] = v;
      } else {
        // Skip a bogus attribute up to the next blank or the end of the tag.
        while (i < n && !isBlank(s.charCodeAt(i)) && s[i] !== '>' && !(s[i] === '/' && s[i + 1] === '>')) i++;
      }
      skipBlanks();
    }
    if (!discard) push(name, attrs);
    // "/>" closes whatever element is current, even after a dropped tag.
    if (s[i] === '/' && s[i + 1] === '>') {
      i += 2;
      stack.pop();
      return;
    }
    if (s[i] === '>') i++;
    else {
      stack.pop(); // the page ended inside the tag
      return;
    }
    if (!discard && EMPTY.has(name)) stack.pop();
  }

  /** An end tag (htmlParseEndTag). */
  function endTag() {
    i += 2;
    const name = htmlName();
    if (name === null) return;
    skipBlanks();
    if (s[i] !== '>') {
      const j = s.indexOf('>', i);
      i = j < 0 ? n : j;
    }
    if (i < n) i++;
    if (depth > 0 && (name === 'html' || name === 'body' || name === 'head')) {
      depth--;
      return;
    }
    let k = stack.length - 1;
    while (k >= 0 && stack[k].name !== name) k--;
    if (k < 0) return;
    // A misplaced end tag cannot close an element of higher priority on the way.
    const priority = PRIORITY[name] ?? 100;
    for (let j = stack.length - 1; j > k; j--) {
      if ((PRIORITY[stack[j].name] ?? 100) > priority) return;
    }
    stack.length = k;
  }

  /** Where the next "--!>" is, from the last search: -1 for none left, -2 before any search. */
  let bang = -2;

  /** A comment at "<!--". */
  function comment() {
    const start = i + 4;
    const a = s.indexOf('-->', start);
    // "--!>" is rare: remember where it is, so a page of comments is not searched to the end each time.
    if (bang !== -1 && bang < start) bang = s.indexOf('--!>', start);
    const b = bang;
    if (a < 0 && b < 0) {
      i = n; // not terminated: libxml drops the rest
      return;
    }
    if (b >= 0 && (a < 0 || b < a)) {
      other(8, s.slice(start, b));
      i = b + 4;
    } else {
      other(8, s.slice(start, a));
      i = a + 3;
    }
  }

  /** A processing instruction at "<?": ends at the first ">". */
  function pi() {
    i += 2;
    if (entityName() === null) return;
    const j = s.indexOf('>', i);
    if (j < 0) {
      i = n;
      return;
    }
    other(7, s.slice(i, j));
    i = j + 1;
  }

  /** A DOCTYPE declaration, anywhere: dropped. Quoted identifiers may hold ">". */
  function doctype() {
    i += 9;
    while (i < n && s[i] !== '>') {
      if (s[i] === '"' || s[i] === "'") {
        const j = s.indexOf(s[i], i + 1);
        i = j < 0 ? n : j + 1;
      } else i++;
    }
    if (i < n) i++;
  }

  /** True at "<!DOCTYPE" in any case. */
  const atDoctype = () => s[i] === '<' && s[i + 1] === '!' && lower(s.slice(i + 2, i + 9)) === 'doctype';

  /** Comments and processing instructions before the content, with the blanks between them. */
  function prologue() {
    while (s.startsWith('<!--', i) || s.startsWith('<?', i)) {
      if (s.startsWith('<!--', i)) comment();
      if (s.startsWith('<?', i)) pi();
      skipBlanks();
    }
  }

  /**
   * One step of content that is not an end tag. Also runs right after a DOCTYPE in the page,
   * where libxml does not look for an end tag, so "</p>" there is text.
   * @param {number} c The character code at i.
   */
  function step(c) {
    if (c === 60) {
      const c1 = s.charCodeAt(i + 1);
      if (c1 === 33 && s.startsWith('--', i + 2)) comment();
      else if (c1 === 63) pi();
      else if (isLetter(c1)) element();
      else {
        text('<'); // a "<" that starts no tag is text, and opens no paragraph
        i++;
      }
    } else if (c === 38) reference();
    else charData();
  }

  // The document prologue (htmlParseDocument), then the content (htmlParseContentInternal).
  skipBlanks();
  prologue();
  if (atDoctype()) doctype();
  skipBlanks();
  prologue();
  while (i < n) {
    const c = s.charCodeAt(i);
    if (c === 60 && s.charCodeAt(i + 1) === 47) {
      endTag();
      continue;
    }
    // A start tag that closes the current element does so first, even inside script or style.
    if (c === 60 && isLetter(s.charCodeAt(i + 1)) && stack.length) {
      const closers = CLOSED_BY[stack[stack.length - 1].name];
      if (closers) {
        const at = i;
        i++;
        const name = /** @type {string} */ (htmlName());
        i = at;
        if (closers.has(name)) {
          autoClose(name);
          continue;
        }
      }
    }
    const t = topName();
    if (t === 'script' || t === 'style') {
      raw();
      continue;
    }
    if (atDoctype()) {
      doctype();
      if (i < n) step(s.charCodeAt(i));
      continue;
    }
    step(c);
  }
  return doc;
}

/**
 * Every element with a tag name, in document order (XPath //tag).
 * @param {Document} doc
 * @param {string} tag Lower-case name.
 * @returns {Element[]}
 */
export function elements(doc, tag) {
  /** @type {Element[]} */
  const out = [];
  /** @type {Node[]} */
  const todo = [...doc.children].reverse();
  while (todo.length) {
    const node = /** @type {Node} */ (todo.pop());
    if (node.type !== 1) continue;
    if (node.name === tag) out.push(node);
    for (let k = node.children.length - 1; k >= 0; k--) todo.push(node.children[k]);
  }
  return out;
}

/**
 * Whether a node sits in the head (Html::in_head): the nearest head or body above it decides.
 * @param {Node} node
 * @returns {boolean}
 */
export function inHead(node) {
  for (let p = node.parent; p && p.type === 1; p = p.parent) {
    if (p.name === 'head') return true;
    if (p.name === 'body') return false;
  }
  return false;
}

/**
 * Elements of a tag inside the head (Html::head_elements).
 * @param {Document} doc
 * @param {string} tag
 * @returns {Element[]}
 */
export function headElements(doc, tag) {
  return elements(doc, tag).filter(inHead);
}

/**
 * An attribute value, '' when the attribute is missing (DOMElement::getAttribute).
 * @param {Element} el
 * @param {string} name
 * @returns {string}
 */
export function attr(el, name) {
  const v = el.attrs[name];
  return v === undefined ? '' : v;
}

/**
 * @param {Element} el
 * @param {string} name
 * @returns {boolean}
 */
export function hasAttr(el, name) {
  return name in el.attrs;
}

const CLEAN = new RegExp(`(?:${UWS}|[\\u200b])+`, 'g');

/**
 * Collapse whitespace, including no-break spaces, and trim (Html::clean).
 * @param {string} s
 * @returns {string}
 */
export function clean(s) {
  return trim(s.replace(CLEAN, ' '));
}

/**
 * Visible text of the first body as a fetcher that runs no JavaScript reads it (Html::body_text):
 * text nodes joined with spaces, without script, style and template content. Noscript counts.
 * @param {Document} doc
 * @returns {string}
 */
export function bodyText(doc) {
  const body = elements(doc, 'body')[0];
  if (!body) return '';
  /** @type {string[]} */
  const parts = [];
  /** @type {Node[]} */
  const todo = [...body.children].reverse();
  while (todo.length) {
    const node = /** @type {Node} */ (todo.pop());
    if (node.type === 3 || node.type === 4) parts.push(node.data);
    else if (node.type === 1 && node.name !== 'script' && node.name !== 'style' && node.name !== 'template') {
      for (let k = node.children.length - 1; k >= 0; k--) todo.push(node.children[k]);
    }
  }
  return clean(parts.join(' '));
}

/**
 * Text nodes inside any body element that hold more than XML whitespace, in document order
 * (XPath //body//text()[normalize-space()]).
 * @param {Document} doc
 * @returns {Text[]}
 */
export function bodyTextNodes(doc) {
  /** @type {Text[]} */
  const out = [];
  /** @type {[Node, boolean][]} */
  const todo = [...doc.children].reverse().map((c) => /** @type {[Node, boolean]} */ ([c, false]));
  while (todo.length) {
    const [node, inBody] = /** @type {[Node, boolean]} */ (todo.pop());
    if (node.type === 3 || node.type === 4) {
      if (inBody && /[^ \t\r\n]/.test(node.data)) out.push(node);
    } else if (node.type === 1) {
      const below = inBody || node.name === 'body';
      for (let k = node.children.length - 1; k >= 0; k--) todo.push([node.children[k], below]);
    }
  }
  return out;
}
