/**
 * Small helpers that copy PHP behavior the ported checks depend on.
 *
 * The PHP code in goose-tools is the source of truth, and several of its built-in functions behave
 * differently from their JavaScript look-alikes:
 * - trim() strips only " \t\n\r\0\x0B". String.prototype.trim also strips U+00A0, U+FEFF and more.
 * - strtolower() changes ASCII letters only (PHP 8.2 and later). toLowerCase changes every script.
 * - strlen() and substr() count UTF-8 bytes, not UTF-16 code units.
 * - Regexes without the u flag treat \s as ASCII whitespace only.
 * - (int), (string), empty() and isset() have their own rules for null, booleans and strings.
 *
 * Plain JavaScript. TextEncoder and TextDecoder exist in browsers, Workers and Node.
 */

/** The characters PHP's trim() strips by default. */
export const PHP_TRIM = ' \t\n\r\0\x0B';

/** PHP's \s without the u flag: space, tab, newline, vertical tab, form feed, carriage return. */
export const WS = '[\\t\\n\\v\\f\\r ]';

/** PHP's \S without the u flag. */
export const NWS = '[^\\t\\n\\v\\f\\r ]';

/**
 * PHP's \s with the u flag. PHP turns on PCRE2_UCP with u, so \s is \p{Zs}, \h and \v:
 * the ASCII spaces, U+0085, U+00A0, U+1680, U+180E, U+2000 to U+200A, U+2028, U+2029, U+202F,
 * U+205F and U+3000. JavaScript's \s differs: it adds U+FEFF and leaves out U+0085 and U+180E.
 */
export const UWS = '[\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u180e\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * PHP trim(): strip the given characters from both ends.
 * @param {string} s
 * @param {string} [chars]
 * @returns {string}
 */
export function trim(s, chars = PHP_TRIM) {
  let start = 0;
  let end = s.length;
  while (start < end && chars.includes(s[start])) start++;
  while (end > start && chars.includes(s[end - 1])) end--;
  return start === 0 && end === s.length ? s : s.slice(start, end);
}

/**
 * PHP rtrim(): strip the given characters from the end.
 * @param {string} s
 * @param {string} [chars]
 * @returns {string}
 */
export function rtrim(s, chars = PHP_TRIM) {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1])) end--;
  return end === s.length ? s : s.slice(0, end);
}

/**
 * PHP strtolower() since PHP 8.2: ASCII letters only.
 * @param {string} s
 * @returns {string}
 */
export function lower(s) {
  return /[A-Z]/.test(s) ? s.replace(/[A-Z]+/g, (m) => m.toLowerCase()) : s;
}

/**
 * Length of a string in UTF-8 bytes (PHP strlen() of the same text).
 * @param {string} s
 * @returns {number}
 */
export function byteLength(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/**
 * The UTF-8 bytes of a string as a "byte string": one character per byte, codes 0 to 255.
 * PHP code that counts or cuts bytes is ported by running it on byte strings.
 * @param {string} s
 * @returns {string}
 */
export function toBytes(s) {
  if (!/[^\x00-\x7f]/.test(s)) return s;
  const u8 = encoder.encode(s);
  let out = '';
  for (let i = 0; i < u8.length; i += 8192) {
    out += String.fromCharCode.apply(null, /** @type {any} */ (u8.subarray(i, i + 8192)));
  }
  return out;
}

/**
 * Text from a byte string. Invalid UTF-8 (a value cut inside a character) becomes U+FFFD; PHP would
 * keep the broken bytes, which its JSON encoder then refuses.
 * @param {string} b
 * @returns {string}
 */
export function fromBytes(b) {
  if (!/[^\x00-\x7f]/.test(b)) return b;
  const u8 = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) u8[i] = b.charCodeAt(i);
  return decoder.decode(u8);
}

/**
 * The first `max` UTF-8 bytes of a string, as text (PHP substr($s, 0, $max)).
 * @param {string} s
 * @param {number} max
 * @returns {string}
 */
export function cutBytes(s, max) {
  if (s.length * 3 <= max) return s;
  // Whether it fits, counted natively: encodeInto stops when the buffer is full.
  if (s.length <= max && encoder.encodeInto(s, fitBuffer(max)).read === s.length) return s;
  return decoder.decode(encoder.encode(s).subarray(0, max));
}

/** @type {Uint8Array | null} */
let fit = null;

/**
 * A reused buffer of exactly `max` bytes.
 * @param {number} max
 * @returns {Uint8Array}
 */
function fitBuffer(max) {
  if (!fit || fit.length !== max) fit = new Uint8Array(max);
  return fit;
}

/**
 * PHP (int) cast.
 * @param {unknown} v
 * @returns {number}
 */
export function int(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') {
    const m = /^[ \t\n\r\v\f]*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/.exec(v);
    if (!m) return 0;
    const n = Number(m[1]);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  }
  if (Array.isArray(v)) return v.length ? 1 : 0;
  if (v && typeof v === 'object') return Object.keys(v).length ? 1 : 0;
  return 0;
}

/**
 * PHP (string) cast for the scalar values JSON can carry.
 * @param {unknown} v
 * @returns {string}
 */
export function str(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v === true) return '1';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return 'Array';
}

/**
 * PHP empty().
 * @param {unknown} v
 * @returns {boolean}
 */
export function empty(v) {
  if (v === null || v === undefined || v === false || v === 0 || v === '' || v === '0') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(/** @type {object} */ (v)).length === 0;
  return false;
}

/**
 * PHP isset($a[$key]): the value exists and is not null.
 * @param {unknown} a
 * @param {string} key
 * @returns {boolean}
 */
export function isset(a, key) {
  if (a === null || typeof a !== 'object') return false;
  const v = /** @type {Record<string, unknown>} */ (a)[key];
  return v !== null && v !== undefined;
}

/**
 * PHP (array) cast, as a list of values in order (what foreach visits).
 * @param {unknown} v
 * @returns {unknown[]}
 */
export function values(v) {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v;
  if (typeof v === 'object') return Object.values(v);
  return [v];
}

/**
 * Whether a value is a PHP array (a JSON list or object).
 * @param {unknown} v
 * @returns {v is Record<string, unknown> | unknown[]}
 */
export function isArray(v) {
  return v !== null && typeof v === 'object';
}

/**
 * PHP sprintf() for the conversions the ported sentences use: %s, %d and %1$s style positions.
 * @param {string} format
 * @param {...unknown} args
 * @returns {string}
 */
export function sprintf(format, ...args) {
  let next = 0;
  return format.replace(/%(?:(\d+)\$)?([sd%])/g, (_, pos, type) => {
    if (type === '%') return '%';
    const v = args[pos ? Number(pos) - 1 : next++];
    return type === 'd' ? intString(v) : str(v);
  });
}

const INT_MAX = 9223372036854775807n;
const INT_MIN = -9223372036854775808n;

/**
 * PHP (int) as decimal text. A string of digits past the 64-bit range is clamped as PHP does,
 * without losing digits to floating point.
 * @param {unknown} v
 * @returns {string}
 */
function intString(v) {
  if (typeof v === 'string') {
    const m = /^[ \t\n\r\v\f]*([+-]?\d+)(?![.eE\d])/.exec(v);
    if (m) {
      let b = BigInt(m[1]);
      if (b > INT_MAX) b = INT_MAX;
      if (b < INT_MIN) b = INT_MIN;
      return b.toString();
    }
  }
  return String(int(v));
}

/**
 * Escape text for use inside a RegExp.
 * @param {string} s
 * @returns {string}
 */
export function escapeRegExp(s) {
  return s.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
}

/**
 * A PHP (PCRE) regex as a JavaScript RegExp with the same meaning on byte strings.
 *
 * Rewrites what PCRE and JavaScript read differently:
 * - \s and \S are ASCII whitespace (PHP without the u flag).
 * - "." does not match "\n" only (JavaScript also stops at "\r", U+2028 and U+2029).
 * - "^" and "$" with m: after or before "\n" only (JavaScript also uses "\r", U+2028, U+2029).
 * - "$" without m: at the end or before a final "\n".
 * Everything else is passed through; the patterns used here need nothing more.
 * @param {string} source Pattern between the PHP delimiters.
 * @param {string} [flags] PHP modifiers among i, m, s, u.
 * @returns {RegExp}
 */
export function phpRegex(source, flags = '') {
  const multi = flags.includes('m');
  const dotAll = flags.includes('s');
  let out = '';
  let inClass = false;
  for (let k = 0; k < source.length; k++) {
    const c = source[k];
    if (c === '\\') {
      const d = source[k + 1];
      k++;
      if (d === 's') out += inClass ? '\\t\\n\\v\\f\\r ' : WS;
      else if (d === 'S' && !inClass) out += NWS;
      else if (d === 'S') throw new Error('\\S inside a class is not supported');
      else out += c + d;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      out += c;
      continue;
    }
    if (c === '[') {
      inClass = true;
      out += c;
      if (source[k + 1] === '^') out += source[++k];
      if (source[k + 1] === ']') out += source[++k];
      continue;
    }
    if (c === '.') out += dotAll ? '[\\s\\S]' : '[^\\n]';
    else if (c === '^') out += multi ? '(?<![^\\n])' : '^';
    else if (c === '$') out += multi ? '(?![^\\n])' : '(?=\\n?$)';
    else out += c;
  }
  return new RegExp(out, flags.replace(/[ms]/g, ''));
}
