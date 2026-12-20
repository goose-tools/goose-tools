/**
 * The AI crawlers and fetchers Goose Tools recognizes, what each is for, and where its provider
 * publishes its addresses (port of Crawlers/Bots.php). The facts live in rules/data/bots.json,
 * which goose-tools checks against the PHP (RulesDataTest).
 *
 * Purposes: training (content may train models), search (builds the index an engine answers
 * from), user (fetches a page because a person asked; may ignore robots.txt). Googlebot and
 * Bingbot are search crawlers that the purpose switches never touch.
 */
import data from '../../rules/data/bots.json.js' ;
import { str } from './php.js';

export const TRAINING = 'training';
export const SEARCH = 'search';
export const USER = 'user';

/**
 * @typedef {object} Bot
 * @property {string} provider
 * @property {string} purpose training, search or user.
 * @property {RegExp | null} pattern What identifies it in a user agent; null for a robots.txt token only.
 * @property {string} token Its robots.txt token.
 * @property {string} list Key of its address list, or ''.
 * @property {boolean} switch Whether the purpose switch applies to it.
 * @property {boolean} robots Whether its provider says it follows robots.txt.
 * @property {string} doc Provider documentation.
 */

/** @type {Record<string, Bot>} */
const BOTS = Object.fromEntries(
  Object.entries(data.bots).map(([name, b]) => [
    name,
    Object.freeze({ ...b, pattern: b.pattern ? new RegExp(b.pattern.source, b.pattern.flags) : null }),
  ]),
);

/** The cheap first test a user agent must pass before the patterns are tried. */
const PREFILTER = new RegExp(data.prefilter.source, data.prefilter.flags);

/** Address lists: key => URL. */
export const LISTS = Object.freeze({ ...data.lists.urls });

/**
 * The catalog, in match order.
 * @returns {Record<string, Bot>}
 */
export function all() {
  return BOTS;
}

/**
 * The cheap first look: whether a user agent could name one of the crawlers at all.
 * @param {string} ua
 * @returns {boolean}
 */
export function maybe(ua) {
  const s = str(ua);
  return s !== '' && PREFILTER.test(s);
}

/**
 * The crawler a user agent claims to be (a claim until its address is checked), or null.
 * @param {string} ua
 * @returns {string | null} Bot name, a key of all().
 */
export function match(ua) {
  if (!maybe(ua)) return null;
  const s = str(ua);
  for (const [name, b] of Object.entries(BOTS)) {
    if (b.pattern !== null && b.pattern.test(s)) return name;
  }
  return null;
}

/**
 * A crawler's entry, or null.
 * @param {string} name
 * @returns {Bot | null}
 */
export function get(name) {
  return Object.hasOwn(BOTS, name) ? BOTS[name] : null;
}

/**
 * A crawler's purpose ('' when unknown).
 * @param {string} name
 * @returns {string}
 */
export function purpose(name) {
  const b = get(name);
  return b === null ? '' : b.purpose;
}

/**
 * Robots.txt tokens a purpose switch covers.
 * @param {string} p training, search or user.
 * @returns {string[]}
 */
export function tokens(p) {
  return Object.values(BOTS)
    .filter((b) => b.switch && b.purpose === p)
    .map((b) => b.token);
}

/**
 * Purposes, in display order.
 * @returns {string[]}
 */
export function purposes() {
  return [...data.purposes];
}

/** @type {Record<string, string>} */
const LABELS = { training: 'training', search: 'search', user: 'user request' };

/** @type {Record<string, string>} */
const NAMES = { training: 'AI training crawlers', search: 'AI search crawlers', user: 'User-requested AI fetchers' };

/**
 * Plain label for a purpose.
 * @param {string} p
 * @returns {string}
 */
export function purposeLabel(p) {
  return Object.hasOwn(LABELS, p) ? LABELS[p] : '';
}

/**
 * Plain name for the crawlers a purpose switch covers ("AI training crawlers").
 * @param {string} p
 * @returns {string}
 */
export function purposeName(p) {
  return Object.hasOwn(NAMES, p) ? NAMES[p] : '';
}

/**
 * Bot names that share an address list (Anthropic publishes one for its three crawlers).
 * @param {string} listKey
 * @returns {string[]}
 */
export function onList(listKey) {
  return Object.entries(BOTS)
    .filter(([, b]) => b.list === listKey)
    .map(([name]) => name);
}
