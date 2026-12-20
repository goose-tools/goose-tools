/**
 * Reachable by each engine (port of Crawlers/Reach.php). For each search crawler, which of the
 * sampled pages robots.txt lets it fetch, and which say noindex to it. Each engine answers from its
 * own index, so a page one crawler cannot fetch is missing from that engine's answers only.
 *
 * Engines and what each crawler feeds: OAI-SearchBot (ChatGPT search), Claude-SearchBot (Claude's
 * search), PerplexityBot (Perplexity), Bingbot (Bing and Microsoft Copilot), Googlebot (Google
 * Search, AI Overviews and AI Mode).
 *
 * Snippet controls (nosnippet, max-snippet) are explained by their effect: Google's AI features
 * guide (https://developers.google.com/search/docs/appearance/ai-features) lists them "To limit the
 * information shown from your pages in Search".
 *
 * Not checked here: firewall rules, which decide before the site sees a request.
 */
import { str, int, isset, values, sprintf } from './php.js';
import { decisive } from './robots.js';
import { forBot, noindex, nosnippet } from './directives.js';

/**
 * @typedef {object} Page
 * @property {string} [label]
 * @property {string} [path]
 * @property {number} [status] HTTP status; 0 when the request failed, -1 when not requested.
 * @property {string[]} [headers] X-Robots-Tag values.
 * @property {import('./directives.js').Meta[]} [metas] Robots meta tags.
 *
 * @typedef {object} Engine
 * @property {string} token
 * @property {string} feeds
 * @property {string} state ok, partly or blocked.
 * @property {string[]} blocked
 * @property {string[]} noindex
 * @property {number} unchecked
 * @property {string} rule
 * @property {string[]} sentences
 */

/**
 * Engines: robots.txt token => what it feeds.
 * @returns {Record<string, string>}
 */
export function engines() {
  return {
    'OAI-SearchBot': 'ChatGPT search',
    'Claude-SearchBot': 'Claude',
    PerplexityBot: 'Perplexity',
    bingbot: 'Bing and Microsoft Copilot',
    Googlebot: 'Google Search, AI Overviews and AI Mode',
  };
}

/**
 * Evaluate the sample.
 * @param {import('./robots.js').RobotsTxt} robots The robots.txt crawlers get.
 * @param {Page[]} pages Sampled pages.
 * @returns {{engines: Engine[], blocked: number, sentence: string}}
 */
export function evaluate(robots, pages) {
  const list = values(pages);
  /** @type {Engine[]} */
  const out = [];
  let blocked = 0;
  const all = engines();
  for (const [token, feeds] of Object.entries(all)) {
    const e = engine(robots, list, token, feeds);
    if (e.state !== 'ok') blocked++;
    out.push(e);
  }
  const sentence =
    blocked === 0
      ? sprintf('Every search crawler checked can reach the %d sampled pages, and none of them is asked not to index them.', list.length)
      : sprintf('%1$d of %2$d search crawlers checked are kept from some of the sampled pages.', blocked, Object.keys(all).length);
  return { engines: out, blocked, sentence };
}

/**
 * Headers and metas of a page, as for_bot() reads them.
 * @param {unknown} p
 * @returns {[unknown[], unknown[]]}
 */
function pageDirectives(p) {
  const page = /** @type {Record<string, unknown>} */ (p);
  return [isset(p, 'headers') ? values(page.headers) : [], isset(p, 'metas') ? values(page.metas) : []];
}

/**
 * One engine.
 * @param {import('./robots.js').RobotsTxt} robots
 * @param {unknown[]} pages
 * @param {string} token
 * @param {string} feeds
 * @returns {Engine}
 */
function engine(robots, pages, token, feeds) {
  /** @type {string[]} */
  const blocked = [];
  /** @type {string[]} */
  const noindexed = [];
  let unchecked = 0;
  let homeRule = '';
  let homeOut = false;
  for (const p of pages) {
    const page = /** @type {Record<string, unknown>} */ (p);
    const path = isset(p, 'path') ? str(page.path) : '/';
    const rule = decisive(robots, token, path);
    if (rule !== null && !rule.allow) {
      blocked.push(path);
      if (path === '/') {
        homeOut = true;
        homeRule = 'Disallow: ' + rule.path;
      }
      continue;
    }
    const status = isset(p, 'status') ? int(page.status) : -1;
    if (status === 0) {
      unchecked++;
      continue;
    }
    const [headers, metas] = pageDirectives(p);
    if (noindex(forBot(headers, metas, token))) noindexed.push(path);
  }
  const name = token === 'bingbot' ? 'Bingbot' : token;
  const who = sprintf('%1$s (%2$s)', feeds, name);
  /** @type {string[]} */
  const sentences = [];
  const total = pages.length;
  let state;
  if (homeOut && blocked.length === total) {
    state = 'blocked';
    sentences.push(sprintf('%1$s: robots.txt blocks the whole site (%2$s), so %3$s cannot use this site in its answers.', who, homeRule, feeds));
  } else if (blocked.length) {
    state = 'partly';
    sentences.push(
      sprintf(
        '%1$s: robots.txt blocks %2$d of %3$d sampled pages (%4$s), so %5$s cannot use them in its answers.',
        who,
        blocked.length,
        total,
        blocked.slice(0, 5).join(', '),
        feeds,
      ),
    );
  } else {
    state = 'ok';
    sentences.push(sprintf('%1$s: robots.txt allows all %2$d sampled pages.', who, total));
  }
  if (noindexed.length) {
    if (state === 'ok') state = 'partly';
    sentences.push(
      sprintf(
        '%1$d sampled pages tell %2$s not to index them (noindex in a header or meta tag): %3$s.',
        noindexed.length,
        name,
        noindexed.slice(0, 5).join(', '),
      ),
    );
  }
  if (unchecked) {
    sentences.push(sprintf("Couldn't check the headers of %d pages, because the site could not request itself.", unchecked));
  }
  return { token: name, feeds, state, blocked, noindex: noindexed, unchecked, rule: homeRule, sentences };
}

/**
 * Snippet controls found on the sampled pages, explained by their effect.
 * @param {Page[]} pages Pages, as for evaluate().
 * @returns {string[]} Sentences.
 */
export function snippets(pages) {
  /** @type {string[]} */
  const out = [];
  for (const p of values(pages)) {
    const page = /** @type {Record<string, unknown>} */ (p);
    const [headers, metas] = pageDirectives(p);
    const dirs = forBot(headers, metas, 'Googlebot');
    const path = isset(p, 'path') ? str(page.path) : '/';
    if (nosnippet(dirs)) {
      out.push(
        sprintf('%s says nosnippet: Google shows no text from it, and its guide to AI features names this as a way to limit what they show.', path),
      );
      continue;
    }
    for (const d of dirs) {
      const m = /^max-snippet:(\d+)$/.exec(d);
      if (m) {
        out.push(
          sprintf(
            '%1$s says max-snippet:%2$d: Google shows at most %3$d characters of its text, and its guide to AI features names this as a way to limit what they show.',
            path,
            m[1],
            m[1],
          ),
        );
      }
    }
  }
  return out;
}
