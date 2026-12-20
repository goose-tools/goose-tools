/**
 * Exposed-file detection (port of Signals/Exposure.php): does a public response really contain the
 * sensitive file? Content tests avoid false alarms from sites that answer every address with a
 * page (soft 404). The tests live in rules/data/exposure.json as small expressions, which
 * goose-tools checks against the PHP (RulesDataTest).
 *
 * The PHP regexes have no u flag, so the body is tested as a byte string: \s is ASCII and the
 * 1024-byte window for "looks like HTML" counts bytes.
 */
import data from '../../rules/data/exposure.json.js' ;
import { int, str, lower, toBytes, phpRegex } from './php.js';

/**
 * @typedef {{regex: {source: string, flags: string}} | {contains: string} | {contains_ci: string} |
 *   {not_html: true} | {all: Expr[]} | {any: Expr[]}} Expr
 */

/** Statuses whose body can expose a file. */
const STATUSES = new Set(data.statuses.list);

/**
 * A PHP regex from the data.
 * @param {{source: string, flags: string}} r
 * @returns {RegExp}
 */
function regex(r) {
  return phpRegex(r.source, r.flags);
}

const HTML = regex(data.html);

/** @type {Map<object, RegExp>} */
const compiled = new Map();

/**
 * Evaluate one expression on a body.
 * @param {Expr} e
 * @param {string} body Byte string.
 * @returns {boolean}
 */
function test(e, body) {
  if ('all' in e) return e.all.every((x) => test(x, body));
  if ('any' in e) return e.any.some((x) => test(x, body));
  if ('regex' in e) {
    let re = compiled.get(e);
    if (!re) {
      re = regex(e.regex);
      compiled.set(e, re);
    }
    return re.test(body);
  }
  if ('contains' in e) return body.includes(e.contains);
  if ('contains_ci' in e) return lower(body).includes(lower(e.contains_ci));
  if ('not_html' in e) return !HTML.test(body.slice(0, data.html.first_bytes));
  return false;
}

/**
 * Whether a response exposes the file.
 * @param {string} type log, config_backup, env, git, sql, phpinfo or listing.
 * @param {number} status HTTP status.
 * @param {string} body First bytes of the body.
 * @returns {boolean}
 */
export function exposed(type, status, body) {
  if (!STATUSES.has(int(status))) return false;
  const types = /** @type {Record<string, Expr>} */ (data.types);
  if (!Object.hasOwn(types, type)) return false;
  return test(types[type], toBytes(str(body)));
}
