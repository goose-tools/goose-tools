/**
 * Response headers: reading them from any source, and the basic security header rule from
 * rules/data/headers.json (Report/ConfigurationArea.php in goose-tools). That rule has no golden
 * cases because it runs inside WordPress; this port follows the data file.
 */
import data from '../../rules/data/headers.json.js' ;
import { lower, str, empty, isArray } from './php.js';

/**
 * Headers as a fetch Headers object, or a plain record of name => value or list of values in any
 * case.
 * @typedef {Headers | Record<string, unknown>} HeaderSource
 */

/**
 * Every value of a header, in order. A Headers object joins repeated headers with ", ".
 * @param {HeaderSource} headers
 * @param {string} name
 * @returns {string[]}
 */
export function headerList(headers, name) {
  const want = lower(name);
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const v = headers.get(want);
    return v === null ? [] : [v];
  }
  /** @type {string[]} */
  const out = [];
  if (!isArray(headers)) return out;
  for (const [k, v] of Object.entries(headers)) {
    if (lower(k) !== want) continue;
    for (const x of Array.isArray(v) ? v : [v]) out.push(str(x));
  }
  return out;
}

/**
 * A header's value, repeated headers joined with ", " (as Wp/Probe.php reads them), or ''.
 * @param {HeaderSource} headers
 * @param {string} name
 * @returns {string}
 */
export function header(headers, name) {
  return headerList(headers, name).join(data.headers_read.join);
}

/**
 * @typedef {object} HeaderCheck
 * @property {string} id configuration.headers
 * @property {string} level ok or attention.
 * @property {string[]} missing Header names, in the data file's order.
 * @property {string} evidence "Missing: ..." or ''.
 */

/**
 * The basic security headers check on the home page.
 * @param {HeaderSource} headers
 * @returns {HeaderCheck}
 */
export function securityHeaders(headers) {
  /** @type {string[]} */
  const missing = [];
  for (const h of data.list) {
    if (!empty(header(headers, h.header))) continue;
    const unless = 'unless' in h ? h.unless : null;
    if (unless && lower(header(headers, unless.header)).includes(lower(unless.contains_ci))) continue;
    missing.push(h.name);
  }
  const r = data.result;
  return {
    id: r.id,
    level: missing.length ? 'attention' : 'ok',
    missing,
    evidence: missing.length ? r.missing_prefix + missing.join(r.missing_join) : '',
  };
}
