/**
 * Secrets in code (port of Signals/Secrets.php): finds credentials written into source files.
 * Results carry only a masked form of each value; the value itself is never returned. The formats
 * and rules live in rules/data/secrets.json, which goose-tools checks against the PHP.
 *
 * The PHP works on bytes: the 2000-byte line limit, the mask, and the entropy count UTF-8 bytes.
 * This port runs on byte strings and returns text.
 */
import data from '../../rules/data/secrets.json.js' ;
import { str, toBytes, fromBytes, phpRegex } from './php.js';

/** Known formats, in the order they are tried on each line. */
export const PATTERNS = data.patterns.list.map((p) => ({ type: p.type, re: phpRegex(p.source, p.flags) }));

/** A known-format match that contains this is a documentation example. */
const EXAMPLE = phpRegex(data.example_filter.source, data.example_filter.flags);

/** A secret-like name assigned a quoted literal. */
const GENERIC = phpRegex(data.generic.source, data.generic.flags);

const PLACEHOLDER = phpRegex(data.random.placeholder.source, data.random.placeholder.flags);
const CLASSES = data.random.classes.map((c) => phpRegex(c));
const SPLIT = phpRegex(data.lines.split.source, data.lines.split.flags);
const REMASK = phpRegex(data.remask.source, data.remask.flags);

/** Plain names for each type. */
export const LABELS = Object.freeze({ ...data.labels });

/**
 * @typedef {object} Finding
 * @property {number} line Line number, from 1.
 * @property {string} type aws, stripe, google, github, slack, openai, private_key or generic.
 * @property {string} masked
 */

/**
 * Find secrets in a file's content.
 * @param {string} content
 * @returns {Finding[]}
 */
export function scan(content) {
  /** @type {Finding[]} */
  const found = [];
  const lines = toBytes(str(content)).split(SPLIT);
  lines.forEach((line, i) => {
    if (line.length > data.lines.max_bytes) return; // minified or data lines
    let hit = false;
    for (const { type, re } of PATTERNS) {
      const m = re.exec(line);
      if (m && !EXAMPLE.test(m[0])) {
        found.push({ line: i + 1, type, masked: type === 'private_key' ? data.mask.private_key : maskBytes(m[0]) });
        hit = true;
        break;
      }
    }
    if (!hit) {
      const m = GENERIC.exec(line);
      if (m && randomBytes(m[data.generic.value_group])) found.push({ line: i + 1, type: 'generic', masked: maskBytes(m[data.generic.value_group]) });
    }
  });
  return found;
}

/**
 * Mask a byte string: only the end shows (the last 4 bytes, the last 2 of a value under 16 bytes,
 * nothing of one under 8).
 * @param {string} b
 * @returns {string}
 */
function maskBytes(b) {
  const rule = data.mask.show_last.find((r) => b.length >= r.min_bytes);
  const last = rule ? rule.last : 0;
  return data.mask.dots + (last ? fromBytes(b.slice(-last)) : '');
}

/**
 * Only the end shows, enough to find the value.
 * @param {string} s Secret.
 * @returns {string}
 */
export function mask(s) {
  return maskBytes(toBytes(str(s)));
}

/**
 * A mask stored in the older format (first and last 4 characters) in the current one.
 * @param {string} masked
 * @returns {string}
 */
export function remask(masked) {
  const s = str(masked);
  const m = REMASK.exec(s);
  return m ? data.mask.dots + m[1] : s;
}

/**
 * Whether a byte string looks like a real random secret rather than a placeholder or a variable.
 * @param {string} b
 * @returns {boolean}
 */
function randomBytes(b) {
  if (PLACEHOLDER.test(b)) return false;
  const classes = CLASSES.filter((re) => re.test(b)).length;
  return classes >= data.random.min_classes && entropyBytes(b) >= data.random.min_entropy;
}

/**
 * Whether a value looks like a real random secret rather than a placeholder or a variable.
 * @param {string} s
 * @returns {boolean}
 */
export function random(s) {
  return randomBytes(toBytes(str(s)));
}

/**
 * Shannon entropy of a byte string, in bits per byte.
 * @param {string} b
 * @returns {number}
 */
function entropyBytes(b) {
  const len = b.length;
  if (!len) return 0;
  const counts = new Array(256).fill(0);
  for (let i = 0; i < len; i++) counts[b.charCodeAt(i)]++;
  let h = 0;
  for (const n of counts) {
    if (!n) continue;
    const p = n / len;
    h -= p * (Math.log(p) / Math.log(2));
  }
  return h;
}

/**
 * Shannon entropy in bits per byte (PHP counts bytes, so "éé" is 1 bit).
 * @param {string} s
 * @returns {number}
 */
export function entropy(s) {
  return entropyBytes(toBytes(str(s)));
}
