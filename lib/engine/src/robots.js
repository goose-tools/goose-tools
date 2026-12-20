/**
 * Robots.txt parser and matcher (port of Crawlers/Robots.php). Follows RFC 9309, so reachability is
 * answered as a crawler would answer it.
 *
 * - Groups: one or more user-agent lines followed by rules. A user-agent line after a rule starts a
 *   new group. Lines outside the protocol (sitemap, content-signal, crawl-delay) do not end a group.
 * - Group selection: a crawler obeys the groups whose user-agent value is its product token,
 *   compared without case; several matching groups are combined. Without one it obeys the "*"
 *   groups; without those, every path is allowed. A matching group with no rules allows everything.
 * - Rules: the longest matching path wins; on a tie, allow wins. An empty path matches nothing.
 *   "*" matches any characters, and "$" at the end anchors the end ("$" elsewhere is literal).
 *   Paths are compared with non-ASCII bytes percent-encoded, escapes in upper case, and escaped
 *   unreserved characters decoded ("%62%61%7A" is "baz").
 * - /robots.txt itself is always allowed. Only the first 500 KiB are read.
 * Also kept: Sitemap lines, and Content-Signal lines (Cloudflare's Content Signals Policy) with the
 * user agents of the group they sit in ("*" outside any group).
 *
 * The PHP works on bytes: the 500 KiB cut, the percent-encoding and the rule lengths count UTF-8
 * bytes. This port parses a byte string (see toBytes) and returns text.
 */
import { trim, lower, toBytes, fromBytes } from './php.js';

/** Bytes read (RFC 9309, 2.5: at least 500 kibibytes). */
export const MAX_BYTES = 512000;

/**
 * @typedef {object} Rule
 * @property {boolean} allow
 * @property {string} path Normalized pattern (ASCII).
 *
 * @typedef {object} Group
 * @property {string[]} agents Lower-case product tokens, "*" or "".
 * @property {Rule[]} rules
 *
 * @typedef {object} SignalLine
 * @property {string[]} agents
 * @property {Record<string, string>} signals Name => "yes" or "no".
 *
 * @typedef {object} RobotsTxt A parsed robots.txt. Plain data: it can be stored or sent as JSON.
 * @property {Group[]} groups
 * @property {string[]} sitemaps Sitemap addresses, in order.
 * @property {SignalLine[]} signals Content-Signal lines, in order.
 */

/**
 * Parse a robots.txt file.
 * @param {string} text File contents.
 * @returns {RobotsTxt}
 */
export function parse(text) {
  /** @type {RobotsTxt} */
  const r = { groups: [], sitemaps: [], signals: [] };
  let b = toBytes(String(text ?? '')).slice(0, MAX_BYTES);
  if (b.startsWith('\xef\xbb\xbf')) b = b.slice(3); // a UTF-8 byte order mark
  /** @type {Group | null} */
  let current = null;
  let inRules = false;
  for (let line of b.split(/\r\n|\r|\n/)) {
    const hash = line.indexOf('#');
    if (hash >= 0) line = line.slice(0, hash);
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = lower(trim(line.slice(0, colon)));
    const value = trim(line.slice(colon + 1));
    if (key === 'user-agent') {
      if (current === null || inRules) {
        current = { agents: [], rules: [] };
        r.groups.push(current);
        inRules = false;
      }
      current.agents.push(agentValue(value));
    } else if (key === 'allow' || key === 'disallow') {
      if (current === null) continue; // a rule outside any group applies to no crawler
      inRules = true;
      if (value !== '') current.rules.push({ allow: key === 'allow', path: normalizePattern(value) });
    } else if (key === 'sitemap') {
      if (value !== '') r.sitemaps.push(fromBytes(value));
    } else if (key === 'content-signal') {
      r.signals.push({ agents: current === null ? ['*'] : [...current.agents], signals: signalPairs(value) });
    }
  }
  return r;
}

/**
 * The product token in a user-agent value ("Googlebot/2.1" and "googlebot" both give "googlebot").
 * @param {string} value
 * @returns {string}
 */
function agentValue(value) {
  const v = lower(trim(value));
  if (v === '*' || v === '') return v;
  const m = /^[a-z0-9_-]+/.exec(v);
  return m ? m[0] : '';
}

/**
 * Key and value pairs of a Content-Signal line ("search=yes, ai-train=no").
 * @param {string} value Bytes.
 * @returns {Record<string, string>}
 */
function signalPairs(value) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const pair of value.split(',')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    const k = lower(trim(pair.slice(0, eq)));
    const v = lower(trim(pair.slice(eq + 1)));
    if (k !== '' && (v === 'yes' || v === 'no')) out[fromBytes(k)] = v;
  }
  return out;
}

/**
 * A rule path as compared: starting with "/" (or "*"), encoded like a request path.
 * @param {string} path Bytes.
 * @returns {string}
 */
function normalizePattern(path) {
  let p = encode(path);
  if (p !== '' && p[0] !== '/' && p[0] !== '*') p = '/' + p;
  return p;
}

/**
 * Percent-encode non-ASCII bytes and spaces, upper-case existing escapes, and decode escaped
 * unreserved characters (RFC 3986: letters, digits, - . _ ~).
 * @param {string} s Bytes.
 * @returns {string} ASCII.
 */
function encode(s) {
  const e = s.replace(/[\x80-\xff ]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
  return e.replace(/%[0-9a-fA-F]{2}/g, (m) => {
    const c = String.fromCharCode(parseInt(m.slice(1), 16));
    return /^[A-Za-z0-9._~-]$/.test(c) ? c : m.toUpperCase();
  });
}

/**
 * The rules that apply to a crawler, or null when no group applies (everything is allowed).
 * @param {RobotsTxt} r
 * @param {string} token Product token, for example "GPTBot".
 * @returns {Rule[] | null}
 */
export function rulesFor(r, token) {
  const t = lower(trim(String(token ?? '')));
  /** @type {Rule[] | null} */
  let named = null;
  /** @type {Rule[] | null} */
  let star = null;
  for (const g of r.groups) {
    if (t !== '' && g.agents.includes(t)) named = [...(named ?? []), ...g.rules];
    if (g.agents.includes('*')) star = [...(star ?? []), ...g.rules];
  }
  return named !== null ? named : star;
}

/**
 * Whether a crawler names its own group (rather than following "*").
 * @param {RobotsTxt} r
 * @param {string} token
 * @returns {boolean}
 */
export function names(r, token) {
  const t = lower(trim(String(token ?? '')));
  return r.groups.some((g) => g.agents.includes(t));
}

/**
 * The rule that decides a path for a crawler, or null when no rule matches (allowed).
 * @param {RobotsTxt} r
 * @param {string} token
 * @param {string} path Path with any query, for example "/shop/?page=2".
 * @returns {Rule | null}
 */
export function decisive(r, token, path) {
  const rules = rulesFor(r, token);
  if (!rules || rules.length === 0) return null;
  // A literal "*" or "$" in the address is matched by a pattern that writes it as %2A or %24.
  const p = encode(toBytes(path === '' || path == null ? '/' : String(path)))
    .replaceAll('*', '%2A')
    .replaceAll('$', '%24');
  if (p === '/robots.txt') return null;
  /** @type {Rule | null} */
  let best = null;
  let len = -1;
  for (const rule of rules) {
    if (!matches(rule.path, p)) continue;
    const l = rule.path.length;
    if (l > len || (l === len && rule.allow && best !== null && !best.allow)) {
      best = rule;
      len = l;
    }
  }
  return best;
}

/**
 * Whether a crawler may fetch a path.
 * @param {RobotsTxt} r
 * @param {string} token
 * @param {string} path
 * @returns {boolean}
 */
export function allowed(r, token, path) {
  const rule = decisive(r, token, path);
  return rule === null || rule.allow;
}

/**
 * Whether a rule pattern matches a path from its start.
 * @param {string} pattern Pattern ("*" and a final "$" are special).
 * @param {string} path
 * @returns {boolean}
 */
export function matches(pattern, path) {
  let p = String(pattern ?? '');
  if (p === '') return false;
  const anchored = p.endsWith('$');
  if (anchored) p = p.slice(0, -1);
  // "$" is special only as the last character; elsewhere it is a literal "$", which decisive()
  // writes as %24 in the path.
  const parts = p.split('*').map((part) => part.replace(/[\\^$.*+?()[\]{}|/-]/g, (c) => (c === '$' ? '(?:\\$|%24)' : '\\' + c)));
  // PHP's "$" also matches before a final newline.
  return new RegExp('^' + parts.join('[\\s\\S]*') + (anchored ? '\\n?$' : '')).test(String(path ?? ''));
}

/**
 * Sitemap addresses listed.
 * @param {RobotsTxt} r
 * @returns {string[]}
 */
export function sitemaps(r) {
  return r.sitemaps;
}

/**
 * Content-Signal lines.
 * @param {RobotsTxt} r
 * @returns {SignalLine[]}
 */
export function signals(r) {
  return r.signals;
}

/**
 * The Content-Signal values that apply to every crawler: lines outside a group or in a "*" group,
 * later lines win. Like PHP's array_merge(), a name that is a whole number is not overwritten but
 * added under the next free number (PHP stores "5" as the integer key 5).
 * @param {RobotsTxt} r
 * @returns {Record<string, string>}
 */
export function generalSignals(r) {
  /** @type {Record<string, string>} */
  const out = {};
  let next = 0;
  for (const s of r.signals) {
    if (!s.agents.includes('*')) continue;
    for (const [k, v] of Object.entries(s.signals)) {
      if (/^(?:0|-?[1-9][0-9]{0,17})$/.test(k)) out[String(next++)] = v;
      else out[k] = v;
    }
  }
  return out;
}

/**
 * Number of groups.
 * @param {RobotsTxt} r
 * @returns {number}
 */
export function groupCount(r) {
  return r.groups.length;
}
