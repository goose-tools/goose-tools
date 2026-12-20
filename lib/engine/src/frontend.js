/**
 * Checks for standalone sites with no PHP equivalent. Facts and sentences live in
 * rules/data/frontend.json, which only the JavaScript reads.
 *
 * - emptyPage(): the page shows almost no text before JavaScript runs.
 * - hsts(): Strict-Transport-Security is missing, invalid or shorter than 180 days.
 * - frontendKeys(): secret keys in public JavaScript (Supabase service_role JWTs, OpenAI keys,
 *   Stripe live secret keys), masked like Secrets::mask().
 */
import data from '../../rules/data/frontend.json.js' ;
import secretsData from '../../rules/data/secrets.json.js' ;
import { trim, lower, str, sprintf, phpRegex } from './php.js';
import { parse, bodyText } from './html.js';
import { headerList } from './headers.js';
import { mask } from './secrets.js';

/**
 * @typedef {object} Finding
 * @property {string} id
 * @property {string} level Always recommended: a check that passes returns null.
 * @property {string} sentence
 */

/**
 * A page that shows almost no text until JavaScript runs.
 * @param {string | import('./html.js').Document | null} html Raw HTML as fetched, or a tree from html.parse().
 * @returns {(Finding & {chars: number}) | null} Null when the page has enough text.
 */
export function emptyPage(html) {
  const doc = typeof html === 'string' ? parse(html) : html;
  const chars = doc ? [...bodyText(doc)].length : 0;
  const e = data.empty_page;
  if (chars >= e.min_chars) return null;
  return { id: e.id, level: 'recommended', sentence: e.sentence, chars };
}

/**
 * A max-age as the sentence shows it: whole days, or hours, minutes or seconds under a day.
 * @param {number} seconds
 * @returns {string}
 */
function days(seconds) {
  for (const [unit, size] of /** @type {const} */ ([['day', 86400], ['hour', 3600], ['minute', 60]])) {
    const n = Math.floor(seconds / size);
    if (n >= 1) return n === 1 ? `1 ${unit}` : `${n} ${unit}s`;
  }
  return seconds === 1 ? '1 second' : `${seconds} seconds`;
}

/**
 * Strict-Transport-Security on an HTTPS response.
 * @param {import('./headers.js').HeaderSource} headers Response headers.
 * @returns {(Finding & {reason: string, maxAge: number | null}) | null} Null when max-age is at
 *   least 180 days. reason is missing, invalid or short.
 */
export function hsts(headers) {
  const h = data.hsts;
  // Sent more than once, the first value counts. A Headers object joins them with ", ".
  const first = trim(str(headerList(headers, h.header)[0] ?? '').split(',')[0]);
  /**
   * @param {string} reason
   * @param {number | null} maxAge
   */
  const flag = (reason, maxAge) => ({
    id: h.id,
    level: 'recommended',
    sentence: sprintf(/** @type {Record<string, string>} */ (h.sentences)[reason], maxAge === null ? '' : days(maxAge)),
    reason,
    maxAge,
  });
  if (first === '') return flag('missing', null);
  /** @type {string | null} */
  let age = null;
  for (const directive of first.split(';')) {
    const eq = directive.indexOf('=');
    const name = lower(trim(eq < 0 ? directive : directive.slice(0, eq)));
    if (name !== 'max-age') continue;
    if (age !== null) return flag('invalid', null); // max-age twice
    age = trim(eq < 0 ? '' : directive.slice(eq + 1)).replace(/^"(.*)"$/, '$1');
  }
  if (age === null || !/^\d+$/.test(age)) return flag('invalid', null);
  const seconds = Number(age);
  return seconds < h.min_max_age ? flag('short', seconds) : null;
}

/**
 * @typedef {object} KeyFinding
 * @property {number} line Line number, from 1.
 * @property {string} type supabase_service_role, openai or stripe.
 * @property {string} label
 * @property {string} masked
 */

const EXAMPLE = phpRegex(secretsData.example_filter.source, secretsData.example_filter.flags);

/** The key patterns, with Stripe taken from secrets.json. */
const KEYS = data.keys.list.map((k) => {
  const from = 'from_secrets' in k ? secretsData.patterns.list.find((p) => p.type === k.from_secrets) : null;
  const src = from ?? /** @type {{source: string, flags: string}} */ (k);
  const re = phpRegex(src.source, src.flags);
  return { type: k.type, label: k.label, jwtRole: 'jwt_role' in k ? k.jwt_role : null, re: new RegExp(re.source, re.flags + 'g') };
});

/**
 * The payload of a JWT, or null when it does not decode to a JSON object.
 * @param {string} token
 * @returns {Record<string, unknown> | null}
 */
function jwtPayload(token) {
  const part = token.split('.')[1] ?? '';
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Secret keys in public JavaScript, in the order they appear. Each value is reported once.
 * @param {string} js Script text as served.
 * @returns {KeyFinding[]}
 */
export function frontendKeys(js) {
  const text = str(js);
  /** @type {{at: number, finding: KeyFinding}[]} */
  const found = [];
  const seen = new Set();
  /** Start offset of each line (lines end at \r\n, \r or \n, as in Secrets::scan()). */
  const starts = [0];
  for (const m of text.matchAll(/\r\n|\r|\n/g)) starts.push(/** @type {number} */ (m.index) + m[0].length);
  /** @param {number} at */
  const lineOf = (at) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  for (const k of KEYS) {
    for (const m of text.matchAll(k.re)) {
      const value = m[0];
      if (EXAMPLE.test(value) || seen.has(value)) continue;
      if (k.jwtRole !== null && jwtPayload(value)?.role !== k.jwtRole) continue;
      seen.add(value);
      const at = /** @type {number} */ (m.index);
      found.push({ at, finding: { line: lineOf(at), type: k.type, label: k.label, masked: mask(value) } });
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.finding);
}
