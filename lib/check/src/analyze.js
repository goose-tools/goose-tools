/**
 * The free check: what the Worker fetched, turned into findings. Runs in the visitor's browser.
 *
 * Structured results only. Sentences live in the copy file and are approved by the owner, so this
 * module returns ids, levels and the values a sentence needs.
 *
 * Levels (spec/standalone.md section 3), the WordPress plugin's own:
 * - urgent: a key leaked in public JavaScript; noindex on the page; search or answer crawlers
 *   refused by robots.txt.
 * - recommended: a page empty without JavaScript; no sitemap; missing security headers;
 *   Strict-Transport-Security missing, invalid or too short; robots.txt, Content-Signal and llms.txt
 *   disagreeing; text hidden from visitors or addressed to AI.
 * - unchecked: Couldn't check, with the reason.
 * - info (no level): training crawlers refused (the owner's choice); llms.txt.
 *
 * The free check claims only what it tested: it reads robots.txt and the page, so a crawler is
 * "refused by robots.txt", never "can't read". Firewalls are tested only in the full report.
 */
import * as robotsTxt from '../../engine/src/robots.js';
import * as reach from '../../engine/src/reach.js';
import * as directives from '../../engine/src/directives.js';
import * as bots from '../../engine/src/bots.js';
import * as signals from '../../engine/src/signals.js';
import * as hiddenText from '../../engine/src/hidden-text.js';
import { securityHeaders } from '../../engine/src/headers.js';
import { emptyPage, hsts, frontendKeys } from '../../engine/src/frontend.js';
import { parse, elements, attr, hasAttr } from '../../engine/src/html.js';
import { text } from './frame.js';
import { MAX_SCRIPTS, sameSite } from './worker.js';
import { detect } from './stack.js';

/** Harm order for the headline and What to do (spec section 3). */
export const ORDER = ['key_leaked', 'empty_page', 'crawlers_refused', 'noindex', 'sitemap_missing', 'hsts', 'headers_missing', 'signals_disagree', 'hidden_text'];
const LEVEL_RANK = { urgent: 0, recommended: 1, unchecked: 2, info: 3 };

/** Areas, in the order the scorecards show them. */
export const AREAS = ['reach', 'text', 'robots', 'https', 'headers', 'keys'];

/**
 * @typedef {object} Finding
 * @property {string} id
 * @property {'urgent'|'recommended'|'unchecked'|'info'} level
 * @property {string} area
 * @property {Record<string, unknown>} data Values for the sentence.
 *
 * @typedef {object} Pass
 * @property {string} id
 * @property {string} area
 * @property {Record<string, unknown>} data
 *
 * @typedef {object} Result
 * @property {'ok'|'unchecked'} state unchecked when the page itself could not be read.
 * @property {string} url The page's final URL.
 * @property {string} host
 * @property {{framework: string|null, host: string|null}} stack
 * @property {Finding[]} findings Worst first.
 * @property {Pass[]} passed
 * @property {Record<string, {passed: number, total: number}>} areas
 */

/** The page's text and tree, read once: scriptUrls() and analyze() both need them. */
/** @type {WeakMap<object, {html: string, doc: ReturnType<typeof parse>}>} */
const pages = new WeakMap();

/**
 * @param {import('./frame.js').Part} page
 * @returns {{html: string, doc: ReturnType<typeof parse>}}
 */
function readPage(page) {
  let r = pages.get(page);
  if (!r) {
    const html = text(page);
    r = { html, doc: parse(html) };
    pages.set(page, r);
  }
  return r;
}

/**
 * The page's external scripts and module preloads, in page order: the same-site ones (unique URLs) and how many
 * point to other sites. Other sites' scripts are not fetched.
 * @param {import('./frame.js').Part} page
 * @returns {{own: string[], others: number, hosts: string[]}}
 */
function pageScripts(page) {
  if (!page || page.error || !page.bytes) return { own: [], others: 0, hosts: [] };
  const base = new URL(page.url);
  const { doc } = readPage(page);
  if (!doc) return { own: [], others: 0, hosts: [] };
  const own = [];
  const others = new Set();
  const add = (src) => {
    try {
      const u = new URL(src, base);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
      if (!sameSite(u, base)) others.add(u.href);
      else if (!own.includes(u.href)) own.push(u.href);
    } catch {
      // not a URL
    }
  };
  for (const el of elements(doc, 'script')) if (hasAttr(el, 'src')) add(attr(el, 'src'));
  for (const el of elements(doc, 'link')) {
    if (/\bmodulepreload\b/i.test(attr(el, 'rel')) && hasAttr(el, 'href')) add(attr(el, 'href'));
  }
  // The other sites, by host name without "www.", in page order.
  const hosts = [...new Set([...others].map((h) => new URL(h).hostname.replace(/^www\./, '')))];
  return { own, others: others.size, hosts };
}

/** The check page reads up to this many of a page's scripts, MAX_SCRIPTS per request to the Worker. */
export const PAGE_MAX_SCRIPTS = 32;

/**
 * The scripts to ask the Worker for: same-site external scripts and module preloads, in page
 * order, at most `limit` (8 unless the caller reads more, in batches of 8).
 * @param {import('./frame.js').Part} page
 * @param {number} [limit]
 * @returns {string[]}
 */
export function scriptUrls(page, limit = MAX_SCRIPTS) {
  return pageScripts(page).own.slice(0, limit);
}

/**
 * Run the free check.
 * @param {import('./frame.js').Part[]} site The page, robots.txt, sitemap.xml and llms.txt.
 * @param {import('./frame.js').Part[] | null} scripts The scripts, or null when that call failed.
 * @returns {Result}
 */
export function analyze(site, scripts) {
  const byName = Object.fromEntries(site.map((p) => [p.name, p]));
  const page = byName.page;
  /** @type {Finding[]} */
  const findings = [];
  /** @type {Pass[]} */
  const passed = [];
  const flag = (id, level, area, data = {}) => findings.push({ id, level, area, data });
  const pass = (id, area, data = {}) => passed.push({ id, area, data });

  const url = page && !page.error ? page.url : page ? page.url : '';
  const host = url ? new URL(url).hostname : '';
  const pageProblem = problem(page, true);
  if (pageProblem) {
    flag('page_unreadable', 'unchecked', 'reach', pageProblem);
    return finish({ state: 'unchecked', url, host, stack: { framework: null, host: null }, findings, passed });
  }

  const headers = headersOf(page.headers);
  const { html, doc } = readPage(page);
  const stack = detect(html, headers);
  const path = (() => {
    const u = new URL(url);
    return u.pathname + u.search;
  })();

  // robots.txt: a 4xx means there is none (everything allowed); an error or 5xx is Couldn't check.
  const robotsPart = byName.robots;
  const robotsProblem = problem(robotsPart, false);
  const robotsFound = !robotsProblem && robotsPart.status >= 200 && robotsPart.status < 300;
  const robots = robotsTxt.parse(robotsFound ? text(robotsPart) : '');

  // --- Reach: search and answer crawlers, by robots.txt and noindex.
  if (robotsProblem) {
    flag('robots_unreadable', 'unchecked', 'reach', robotsProblem);
  } else {
    const result = reach.evaluate(robots, [{ label: 'This page', path, status: page.status, headers: directives.headerValues(headers), metas: directives.metas(doc ?? html) }]);
    const refused = result.engines.filter((e) => e.blocked.length).map((e) => ({ token: e.token, feeds: e.feeds, rule: e.rule }));
    const noindexed = result.engines.filter((e) => e.noindex.length).map((e) => ({ token: e.token, feeds: e.feeds }));
    if (refused.length) flag('crawlers_refused', 'urgent', 'reach', { engines: refused, total: result.engines.length });
    if (noindexed.length) {
      const inHeader = directives.headerValues(headers).some((v) => /noindex|\bnone\b/i.test(v));
      flag('noindex', 'urgent', 'reach', { engines: noindexed, total: result.engines.length, where: inHeader ? 'header' : 'meta' });
    }
    for (const e of result.engines) {
      if (!e.blocked.length && !e.noindex.length) pass('engine_allowed', 'reach', { token: e.token, feeds: e.feeds, path });
    }
    const users = bots.tokens(bots.USER);
    const usersOk = users.filter((t) => robotsTxt.allowed(robots, t, path));
    pass('user_fetchers', 'reach', { allowed: usersOk, refused: users.filter((t) => !usersOk.includes(t)), info: true });
  }

  // --- Text without JavaScript.
  const empty = emptyPage(doc ?? html);
  if (empty) flag('empty_page', 'recommended', 'text', { chars: empty.chars, root: emptyRoot(doc) });
  else pass('page_text', 'text', {});
  const hidden = hiddenText.scan(html);
  if (hidden.length) flag('hidden_text', 'recommended', 'text', { items: hidden.map((h) => ({ kind: h.kind, how: h.how, text: h.text, phrase: h.phrase })) });
  else pass('no_hidden_text', 'text', {});

  // --- robots.txt, sitemap and AI signals.
  if (!robotsProblem) {
    const listed = robotsTxt.sitemaps(robots);
    const sm = byName.sitemap;
    const atDefault = sm && !sm.error && sm.status >= 200 && sm.status < 300 && /<(urlset|sitemapindex)\b/i.test(text(sm).slice(0, 4096));
    if (listed.length) pass('sitemap', 'robots', { listed, atDefault: Boolean(atDefault) });
    else if (atDefault) pass('sitemap', 'robots', { listed: [], atDefault: true });
    else flag('sitemap_missing', 'recommended', 'robots', { robots: robotsFound, defaultStatus: sm && !sm.error ? sm.status : null, defaultError: sm && sm.error ? sm.error.code : null });

    // llms.txt: an error or 5xx is Couldn't check; any other answer that is not 2xx means there is none. A 2xx web
    // page (a single-page app answers every path with its index.html) is not llms.txt either.
    const llmsPart = byName.llms;
    const llmsUnchecked = !llmsPart || llmsPart.error || llmsPart.status >= 500;
    const llmsOk = !llmsUnchecked && llmsPart.status >= 200 && llmsPart.status < 300;
    const llmsHtml = llmsOk && isHtml(llmsPart);
    const llms = llmsUnchecked ? false : llmsOk && !llmsHtml ? text(llmsPart) : null;
    const disagree = signals.check(robots, llms).filter((f) => f.level === 'recommended');
    if (disagree.length) flag('signals_disagree', 'recommended', 'robots', { ids: disagree.map((f) => f.id), values: robotsTxt.generalSignals(robots) });
    else pass('signals_agree', 'robots', { contentSignal: Object.keys(robotsTxt.generalSignals(robots)).length > 0, llms: typeof llms === 'string' });

    const training = bots.tokens(bots.TRAINING);
    const refusedTraining = training.filter((t) => !robotsTxt.allowed(robots, t, '/'));
    if (refusedTraining.length) {
      const searchOk = !findings.some((f) => f.id === 'crawlers_refused');
      const ai = robotsTxt.generalSignals(robots)['ai-train'] === 'no';
      flag('training_refused', 'info', 'robots', { tokens: refusedTraining, total: training.length, searchOk, contentSignal: ai });
    }
    flag('llms', 'info', 'robots', { found: typeof llms === 'string', unchecked: llms === false, status: llmsUnchecked ? null : llmsPart.status, html: Boolean(llmsHtml) });
  }

  // --- Security headers, read from the page's final answer.
  if (new URL(url).protocol === 'https:') {
    const h = hsts(headers);
    if (h) flag('hsts', 'recommended', 'https', { reason: h.reason, maxAge: h.maxAge });
    else pass('hsts', 'https', { value: headers.get('strict-transport-security') });
  } else {
    flag('hsts', 'unchecked', 'https', { reason: 'http' });
  }
  const sec = securityHeaders(headers);
  if (sec.missing.length) flag('headers_missing', 'recommended', 'headers', { missing: sec.missing });
  for (const name of ['X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy']) {
    if (!sec.missing.includes(name)) pass('header', 'headers', { name, value: headers.get(name) ?? '', viaCsp: name === 'X-Frame-Options' && !headers.get(name) });
  }

  // --- Keys in public JavaScript: inline scripts and the scripts the Worker fetched.
  const inline = inlineScripts(doc, html);
  const sources = [{ url, body: inline.body }];
  const unread = [];
  let bytes = 0;
  const listed = pageScripts(page);
  if (scripts === null) {
    for (const u of listed.own) unread.push({ url: u, code: 'fetch_failed' });
  } else {
    for (const s of scripts) {
      const p = problem(s, true);
      if (p) unread.push({ url: s.url, code: p.code });
      else {
        sources.push({ url: s.url, body: text(s) });
        bytes += s.bytes.byteLength;
        // Cut at the size limit: the part read is checked, the rest is not.
        if (s.truncated) unread.push({ url: s.url, code: 'truncated', bytes: s.bytes.byteLength });
      }
    }
    // Same-site scripts past the ones asked for (8, or up to PAGE_MAX_SCRIPTS on the check page) are not fetched.
    for (const u of listed.own.slice(Math.max(MAX_SCRIPTS, scripts.length))) unread.push({ url: u, code: 'skipped' });
  }
  const leaks = [];
  for (const [i, s] of sources.entries()) {
    for (const k of frontendKeys(s.body)) leaks.push({ ...k, line: i === 0 ? inline.line(k.line) : k.line, script: s.url });
  }
  for (const k of leaks) flag('key_leaked', 'urgent', 'keys', k);
  const read = sources.length - 1;
  if (unread.length) flag('scripts_unread', 'unchecked', 'keys', { unread, read, total: listed.own.length, max: scripts === null ? MAX_SCRIPTS : Math.max(MAX_SCRIPTS, scripts.length) });
  // With scripts unread, a missing key proves nothing: no pass is claimed.
  if (!unread.length) {
    for (const type of ['supabase_service_role', 'openai', 'stripe']) {
      if (!leaks.some((k) => k.type === type)) pass('no_key', 'keys', { type, scripts: read, bytes, inline: sources[0].body.trim() !== '', others: listed.others, hosts: listed.hosts });
    }
  }

  return finish({ state: 'ok', url, host, stack, findings, passed });
}

/**
 * Sort worst first, then by harm order, and count each area for the scorecards. Info items do not
 * count; Couldn't check counts as not passed.
 * @param {Omit<Result, 'areas'>} r
 * @returns {Result}
 */
function finish(r) {
  const rank = (f) => LEVEL_RANK[f.level] * 100 + (ORDER.includes(f.id) ? ORDER.indexOf(f.id) : 50);
  r.findings.sort((a, b) => rank(a) - rank(b));
  /** @type {Record<string, {passed: number, total: number}>} */
  const areas = {};
  for (const a of AREAS) {
    const ok = r.passed.filter((p) => p.area === a && !p.data.info).length;
    const bad = r.findings.filter((f) => f.area === a && f.level !== 'info').length;
    areas[a] = { passed: ok, total: ok + bad };
  }
  return { ...r, areas };
}

/**
 * Why a part cannot be read, or null. A page must answer 2xx with HTML; a site file may also
 * answer 4xx (there is none).
 * @param {import('./frame.js').Part | undefined} part
 * @param {boolean} needOk
 * @returns {{code: string, status?: number} | null}
 */
function problem(part, needOk) {
  if (!part) return { code: 'missing' };
  if (part.error) return { code: part.error.code };
  if (part.status >= 500) return { code: 'server_error', status: part.status };
  if (needOk && (part.status < 200 || part.status >= 300)) return { code: 'status', status: part.status };
  if (needOk && part.name === 'page') {
    const type = (headersOf(part.headers).get('content-type') || '').toLowerCase();
    if (type && !type.includes('html')) return { code: 'not_html' };
  }
  return null;
}

/**
 * A web page rather than a text file: sent as HTML, or starting like one.
 * @param {import('./frame.js').Part} part
 */
function isHtml(part) {
  const type = (headersOf(part.headers).get('content-type') || '').toLowerCase();
  return type.includes('html') || /^\s*(<!doctype html|<html[\s>])/i.test(new TextDecoder('utf-8').decode((part.bytes ?? new Uint8Array(0)).subarray(0, 1024)));
}

/**
 * The empty root element an app mounts into, for the fix sentence: "root", "app", "__next" or null.
 * @param {import('../../engine/src/html.js').Document | null} doc
 * @returns {string | null}
 */
function emptyRoot(doc) {
  if (!doc) return null;
  for (const el of elements(doc, 'div')) {
    const id = attr(el, 'id');
    if (['root', 'app', '__next', '__nuxt', 'svelte'].includes(id)) return id;
  }
  return null;
}

/**
 * Inline script text: JSON data blocks and code alike, since keys show up in both. All inline scripts are joined
 * with a line break, so `line` turns a line of the joined text into the line of the page's HTML, or null when the
 * script's text cannot be found there as written.
 * @param {import('../../engine/src/html.js').Document | null} doc
 * @param {string} html
 * @returns {{body: string, line: (n: number) => number | null}}
 */
function inlineScripts(doc, html) {
  if (!doc) return { body: '', line: () => null };
  const bodies = elements(doc, 'script')
    .filter((el) => !hasAttr(el, 'src'))
    .map((el) => textOf(el));
  const body = bodies.join('\n');
  const breaks = (s) => (s.match(/\r\n|\r|\n/g) ?? []).length;
  // Each script's first line in the joined text, and its first line in the HTML: its text right after a
  // <script ...> tag, the tags taken in page order.
  const tags = /<script\b[^>]*>/gi;
  let joined = 1;
  let atHtml = 0;
  let linesBefore = 1;
  /** @type {{joined: number, html: number | null}[]} */
  const starts = [];
  for (const b of bodies) {
    let found = null;
    tags.lastIndex = atHtml;
    for (let m = tags.exec(html); m; m = tags.exec(html)) {
      const at = m.index + m[0].length;
      if (html.startsWith(b, at)) {
        linesBefore += breaks(html.slice(atHtml, at));
        found = linesBefore;
        linesBefore += breaks(b);
        atHtml = at + b.length;
        break;
      }
    }
    starts.push({ joined, html: found });
    // The joining line break, counted with the text: a script that ends in \r makes one \r\n with it.
    joined += breaks(b + '\n');
  }
  const line = (n) => {
    let i = starts.length - 1;
    while (i > 0 && starts[i].joined > n) i--;
    const s = starts[i];
    return s && s.html !== null ? s.html + (n - s.joined) : null;
  };
  return { body, line };
}

/** @param {any} node */
function textOf(node) {
  if (node.type === 3 || node.type === 4) return node.data;
  return node.type === 1 ? node.children.map(textOf).join('') : '';
}

/**
 * The site's response headers as a Headers object. A header a browser refuses (a value with characters outside
 * Latin-1, such as wordpress.org's X-Olaf: ⛄, or a malformed name) is left out, so one odd header never stops the
 * whole check.
 * @param {[string, string][] | undefined} list
 */
export function headersOf(list) {
  const h = new Headers();
  for (const [name, value] of list || []) {
    try {
      h.append(name, value);
    } catch {
      // Not a header a browser can hold; nothing the checks read looks like this.
    }
  }
  return h;
}
