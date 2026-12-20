/**
 * Pointers and policies (port of Crawlers/Policies.php). Shapes facts gathered elsewhere into
 * plain findings:
 * - the sitemap is listed in robots.txt and loads;
 * - the privacy page and, for stores, the terms page exist and are published;
 * - both are linked from every page (from link records, else from a sample of pages);
 * - AI signals agree (signals.check());
 * - no hidden text or text addressed to AI in content (hidden-text.scan()).
 * Each finding is ok, recommended or unchecked. Nothing here changes the site.
 *
 * The setting names in the sentences (Settings > Privacy, WooCommerce > Settings > Advanced) are the
 * WordPress plugin's, kept as the PHP writes them.
 */
import { str, int, empty, isset, isArray, values, sprintf } from './php.js';

/**
 * @typedef {import('./signals.js').Finding} Finding
 *
 * @typedef {object} Report
 * @property {number} time
 * @property {Finding[]} items
 * @property {number} recommended
 * @property {number} unchecked
 * @property {string} sentence
 * @property {unknown[]} hidden
 */

/**
 * The value at a key as a PHP (array) cast, or an empty object.
 * @param {unknown} f
 * @param {string} key
 * @returns {Record<string, unknown>}
 */
function arr(f, key) {
  if (!isset(f, key)) return {};
  const v = /** @type {Record<string, unknown>} */ (f)[key];
  return isArray(v) ? /** @type {Record<string, unknown>} */ (v) : { 0: v };
}

/**
 * Build the report.
 * @param {Record<string, unknown>} f Facts: robots (virtual, file, not_root or unchecked), sitemaps
 *   (each {url, local, status, xml}), privacy and terms ({applies, set, published, url, title}),
 *   linking ({method: links, sample or none; privacy and terms: {pages, linked, missing}}), signals
 *   (signals.check() output), hidden ({items: each {title, url, kind, how, text, phrase}, scanned,
 *   total}).
 * @param {number} time Unix time.
 * @returns {Report}
 */
export function build(f, time) {
  const privacy = arr(f, 'privacy');
  const terms = arr(f, 'terms');
  /** @type {Finding[]} */
  const items = [
    ...sitemaps(isset(f, 'sitemaps') ? values(f.sitemaps) : [], isset(f, 'robots') ? str(f.robots) : 'unchecked'),
    ...page('privacy', 'privacy policy', privacy, 'Settings > Privacy'),
    ...page('terms', 'terms and conditions', terms, 'WooCommerce > Settings > Advanced'),
    ...linking(arr(f, 'linking'), privacy, terms),
    ...(/** @type {Finding[]} */ (isset(f, 'signals') ? values(f.signals) : [])),
    ...hidden(arr(f, 'hidden')),
  ];
  let recommended = 0;
  let unchecked = 0;
  for (const i of items) {
    if (i.level === 'recommended') recommended++;
    if (i.level === 'unchecked') unchecked++;
  }
  let sentence;
  if (recommended) {
    sentence = sprintf('%1$d %2$s about pointers and policies.', recommended, recommended === 1 ? 'item is recommended' : 'items are recommended');
  } else if (unchecked) {
    sentence = 'Nothing is recommended in what could be checked, but some checks could not run.';
  } else {
    sentence = 'Pointers and policies are in place: the sitemap is listed, the policies are published and linked, and the AI signals agree.';
  }
  const h = arr(f, 'hidden');
  return {
    time: int(time),
    items,
    recommended,
    unchecked,
    sentence,
    hidden: isset(h, 'items') ? values(h.items) : [],
  };
}

/**
 * Sitemap findings.
 * @param {unknown[]} list Sitemaps listed in robots.txt.
 * @param {string} source Where robots.txt comes from.
 * @returns {Finding[]}
 */
function sitemaps(list, source) {
  if (source === 'unchecked') {
    return [item('sitemap', 'unchecked', "Couldn't read robots.txt, so the sitemap line was not checked.")];
  }
  if (!list.length) {
    return [item('sitemap', 'recommended', 'robots.txt lists no sitemap. A Sitemap: line there is where crawlers and agents look for one.')];
  }
  /** @type {Finding[]} */
  const out = [];
  for (const raw of list) {
    const s = /** @type {Record<string, unknown>} */ (raw);
    const url = isset(raw, 'url') ? str(s.url) : '';
    const status = isset(raw, 'status') ? int(s.status) : -1;
    if (empty(isArray(raw) ? s.local : undefined)) {
      out.push(item('sitemap', 'ok', sprintf('robots.txt lists a sitemap on another site (%s); it was not requested.', url)));
    } else if (status < 0) {
      out.push(item('sitemap', 'unchecked', sprintf("Couldn't check the sitemap listed in robots.txt (%s).", url)));
    } else if (status === 0) {
      out.push(item('sitemap', 'unchecked', sprintf("Couldn't load the sitemap listed in robots.txt (%s), because the site could not request itself.", url)));
    } else if (status === 200 && !empty(s.xml)) {
      out.push(item('sitemap', 'ok', sprintf('robots.txt lists the sitemap %s, and it loads.', url)));
    } else if (status === 200) {
      out.push(item('sitemap', 'recommended', sprintf('The sitemap listed in robots.txt (%s) loads, but is not a sitemap (no urlset or sitemapindex).', url)));
    } else {
      out.push(item('sitemap', 'recommended', sprintf('The sitemap listed in robots.txt (%1$s) does not load (HTTP %2$d).', url, status)));
    }
  }
  return out;
}

/**
 * A policy page's findings.
 * @param {string} id privacy or terms.
 * @param {string} what Plain name.
 * @param {Record<string, unknown>} p {applies, set, published, url, title}.
 * @param {string} setting Where the setting lives.
 * @returns {Finding[]}
 */
function page(id, what, p, setting) {
  if (empty(p.applies)) return [];
  if (empty(p.set)) {
    return [item(id, 'recommended', sprintf('No %1$s page is set (%2$s). Agents and shoppers look for one.', what, setting))];
  }
  if (empty(p.published)) {
    return [item(id, 'recommended', sprintf('The %1$s page set in %2$s is not published, so visitors and crawlers cannot open it.', what, setting))];
  }
  return [
    item(id, 'ok', sprintf('The %1$s page is published: %2$s (%3$s).', what, isset(p, 'title') ? str(p.title) : '', isset(p, 'url') ? str(p.url) : '')),
  ];
}

/**
 * Whether the policy pages are linked from every page.
 * @param {Record<string, unknown>} l Linking facts: method (links, sample or none), and per policy
 *   (privacy, terms) {pages, linked, missing}.
 * @param {Record<string, unknown>} privacy
 * @param {Record<string, unknown>} terms
 * @returns {Finding[]}
 */
function linking(l, privacy, terms) {
  const method = isset(l, 'method') ? str(l.method) : 'none';
  /** @type {Finding[]} */
  const out = [];
  /** @type {[string, Record<string, unknown>, string][]} */
  const policies = [
    ['privacy', privacy, 'privacy policy'],
    ['terms', terms, 'terms and conditions'],
  ];
  for (const [key, p, what] of policies) {
    if (empty(p.applies) || empty(p.published)) continue;
    const c = /** @type {Record<string, unknown>} */ (isset(l, key) && isArray(l[key]) ? l[key] : {});
    const pages = isset(c, 'pages') ? int(c.pages) : 0;
    if (method === 'none' || pages === 0) {
      out.push(item(key + '_linked', 'unchecked', sprintf("Couldn't check which pages link to the %s page, because no page could be read.", what)));
      continue;
    }
    const n = isset(c, 'linked') ? int(c.linked) : 0;
    const missing = isset(c, 'missing') ? values(c.missing).slice(0, 5) : [];
    const from = method === 'links' ? 'pages visitors loaded' : 'sampled pages';
    if (n >= pages) {
      out.push(item(key + '_linked', 'ok', sprintf('All %1$d %2$s link to the %3$s page.', pages, from, what)));
    } else {
      const share = n === 0 ? sprintf('None of the %1$d %2$s link', pages, from) : sprintf('%1$d of the %2$d %3$s link', n, pages, from);
      out.push(
        item(
          key + '_linked',
          'recommended',
          sprintf('%1$s to the %2$s page. A plain footer link puts it on every page. Without it: %3$s.', share, what, missing.map(str).join(', ')),
        ),
      );
    }
  }
  return out;
}

/** @type {Record<string, string>} */
const KINDS = {
  hidden: 'has hidden text (%s)',
  hidden_ai: 'has hidden text addressed to AI (%s)',
  ai: 'has text addressed to AI (%s)',
  comment: 'has an HTML comment addressed to AI (%s)',
};

/**
 * Hidden text findings, one line per item.
 * @param {Record<string, unknown>} h {items, scanned, total}.
 * @returns {Finding[]}
 */
function hidden(h) {
  const items = isset(h, 'items') ? values(h.items) : [];
  const scanned = isset(h, 'scanned') ? int(h.scanned) : 0;
  const total = isset(h, 'total') ? int(h.total) : scanned;
  if (!items.length) {
    const of = total > scanned ? ' ' + sprintf('(the newest %1$d of %2$d)', scanned, total) : '';
    return [item('hidden', 'ok', sprintf('No hidden text or text addressed to AI in the content of %1$d published items%2$s.', scanned, of))];
  }
  return items.map((raw) => {
    const i = /** @type {Record<string, unknown>} */ (raw);
    const kind = isset(raw, 'kind') && Object.hasOwn(KINDS, str(i.kind)) ? str(i.kind) : 'hidden';
    const how = kind === 'hidden' || kind === 'hidden_ai' ? str(i.how) : str(i.phrase) !== '' ? '"' + str(i.phrase) + '"' : str(i.how);
    return item(
      'hidden',
      'recommended',
      sprintf(
        '%1$s %2$s: "%3$s". Agents may read it as an instruction and search engines as spam; Goose Tools does not change it.',
        isset(raw, 'title') ? str(i.title) : '',
        sprintf(KINDS[kind], how),
        isset(raw, 'text') ? str(i.text) : '',
      ),
    );
  });
}

/**
 * @param {string} id
 * @param {string} level
 * @param {string} sentence
 * @returns {Finding}
 */
function item(id, level, sentence) {
  return { id, level, sentence };
}
