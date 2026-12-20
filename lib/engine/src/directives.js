/**
 * Robots directives on a page, from X-Robots-Tag headers and robots meta tags, as they apply to
 * one crawler (port of Crawlers/Directives.php).
 *
 * - X-Robots-Tag: "noindex", "noindex, nofollow", or for one crawler "googlebot: noindex". A name
 *   before a colon is a crawler unless it is a directive: one that takes a value (max-snippet,
 *   max-image-preview, max-video-preview, unavailable_after) or one of NAMED ("all: noindex" is
 *   all and noindex for every crawler). Google:
 *   https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag.
 * - Meta tags: <meta name="robots"> applies to all crawlers, <meta name="googlebot"> (or another
 *   token) to that one.
 */
import { trim, lower, str, isArray, isset, values, WS } from './php.js';
import { parse, headElements, attr } from './html.js';

/** Directives that take a value after a colon. */
export const VALUED = ['max-snippet', 'max-image-preview', 'max-video-preview', 'unavailable_after'];

/**
 * Directives without a value. Before a colon they are never a crawler name: "all: noindex" is all
 * and noindex for every crawler. Google ignores noarchive and nocache, but they are still names.
 */
export const NAMED = ['all', 'none', 'noindex', 'nofollow', 'nosnippet', 'indexifembedded', 'notranslate', 'noimageindex', 'noarchive', 'nocache'];

/** "name: rest" in one header part. PHP's "$" also matches before a final newline. */
const SCOPED = new RegExp(`^([a-z0-9_-]+)${WS}*:${WS}*([^\\n]*)\\n?$`);
/** Spaces around a colon, removed: "max-snippet : 10" is "max-snippet:10". */
const COLON = new RegExp(`${WS}*:${WS}*`, 'g');

/**
 * @typedef {object} Meta
 * @property {string} [name]
 * @property {string} [content]
 */

/**
 * Directives that apply to a crawler.
 * @param {unknown[]} headers X-Robots-Tag header values.
 * @param {unknown[]} metas Robots meta tags: {name, content}.
 * @param {string} token Crawler token, for example "Googlebot".
 * @returns {string[]} Lower-case directives, for example noindex, nosnippet, max-snippet:0.
 */
export function forBot(headers, metas, token) {
  const t = lower(str(token));
  /** @type {string[]} */
  const out = [];
  for (const value of values(headers)) {
    let bot = '';
    for (let part of str(value).split(',')) {
      part = lower(trim(part));
      const m = SCOPED.exec(part);
      if (m && !VALUED.includes(m[1])) {
        if (NAMED.includes(m[1])) {
          if (bot === '' || bot === t) out.push(m[1]);
        } else {
          bot = m[1];
        }
        part = trim(m[2]);
      }
      if (part !== '' && (bot === '' || bot === t)) out.push(part.replace(COLON, ':'));
    }
  }
  for (const meta of values(metas)) {
    const name = lower(trim(isset(meta, 'name') ? str(/** @type {Meta} */ (meta).name) : ''));
    if (name !== 'robots' && name !== t) continue;
    const content = isset(meta, 'content') ? str(/** @type {Meta} */ (meta).content) : '';
    for (let part of content.split(',')) {
      part = lower(trim(part));
      if (part !== '') out.push(part.replace(COLON, ':'));
    }
  }
  return [...new Set(out)];
}

/**
 * Whether the directives keep the page out of the index.
 * @param {string[]} directives
 * @returns {boolean}
 */
export function noindex(directives) {
  return directives.includes('noindex') || directives.includes('none');
}

/**
 * Whether the directives keep text snippets out of results (nosnippet, or max-snippet:0).
 * @param {string[]} directives
 * @returns {boolean}
 */
export function nosnippet(directives) {
  return directives.includes('nosnippet') || directives.includes('max-snippet:0');
}

/**
 * X-Robots-Tag values from response headers.
 * @param {Record<string, unknown> | Headers} headers Header name => value or values (any case), or a
 *   fetch Headers object.
 * @returns {string[]}
 */
export function headerValues(headers) {
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const v = headers.get('x-robots-tag');
    return v === null ? [] : [v];
  }
  /** @type {string[]} */
  const out = [];
  if (!isArray(headers)) return out;
  for (const [name, value] of Object.entries(headers)) {
    if (lower(name) !== 'x-robots-tag') continue;
    for (const v of Array.isArray(value) ? value : [value]) out.push(str(v));
  }
  return out;
}

/**
 * Robots meta tags in a page's head (name robots or a crawler's token).
 * @param {string | import('./html.js').Document | null} html The page, or a tree from html.parse().
 * @returns {{name: string, content: string}[]}
 */
export function metas(html) {
  const doc = typeof html === 'string' ? parse(html) : html;
  if (!doc) return [];
  /** @type {{name: string, content: string}[]} */
  const out = [];
  for (const m of headElements(doc, 'meta')) {
    const name = lower(trim(attr(m, 'name')));
    if (name !== '' && /^(robots|[a-z0-9_-]*bot[a-z0-9_-]*|[a-z0-9_-]+-(user|extended))$/.test(name)) {
      out.push({ name, content: attr(m, 'content') });
    }
  }
  return out;
}
