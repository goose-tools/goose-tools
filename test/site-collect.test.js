// The beacon route and the page script. Cases ported from the plugin's PHP tests (goose-tools/tests/unit/Spec:
// InsightsPayloadTest, InsightsBotsTest, InsightsSourceTest, InsightsCollectorTest, InsightsNeverTest,
// SpeedPayloadTest, SpeedCollectorTest, SpeedNeverTest), plus the page script run in a fake browser.
// Made-up site: yourproduct.dev. Nothing leaves the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { collect, handle, hit, path, host, source, country, countryFrom, measures, isBot, requestProblem, rate, bucket, EDGES, MAX_BYTES } from '../src/site/collect.js';
import { classify, KINDS } from '../src/site/source.js';
import { BEACON_JS } from '../src/site/beacon.js';
import { CAPPED, MAX_KEYS_A_DAY } from '../src/site/store.js';
import { freshStore } from '../testing/stores.js';

const ORIGIN = 'https://yourproduct.dev';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const NOW = Date.UTC(2026, 10, 24, 14, 5, 0);
const headers = (more = {}) => new Headers({ 'user-agent': CHROME, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'no-cors', ...more });
const post = (body, more = {}, method = 'POST') => new Request(ORIGIN + '/_gt/e', { method, headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', ...Object.fromEntries(headers(more)) }, body: method === 'POST' ? body : undefined });
const rowsOf = async (store) => (await store.totals('2000-01-01', '2100-01-01')).map((r) => [r.kind, r.key, r.n]);

/* ------------------------------------------------------------------ Field rules */

test('a page view keeps only the known fields (InsightsPayloadTest)', () => {
  assert.deepEqual(hit({ p: '/docs/quick-start/', h: 'WWW.Google.COM', s: 'Newsletter November', d: 'm', email: 'someone@example.com', id: 'abc123' }), {
    p: '/docs/quick-start/',
    r: '',
    h: 'www.google.com',
    s: 'newsletter-november',
    d: 'm',
  });
});

test('path and device are required', () => {
  assert.equal(hit({ d: 'd' }), null);
  assert.equal(hit({ p: '/' }), null);
  assert.equal(hit({ p: '/', d: 'phone' }), null);
  assert.notEqual(hit({ p: '/', d: 't' }), null);
});

test('paths carry no query string, fragment or markup', () => {
  for (const bad of ['/a?utm_source=x', '/a#top', '/a b', 'a', '', '/<script>', '/a"b', '/a\\b', '/a'.repeat(96), '/shop/?', '/' + 'a'.repeat(191), '/a\n']) assert.equal(path(bad), '', bad);
  for (const ok of ['/', '/caf%C3%A9/', '/a-b_c.d~e/', '/tag/[x]|y^z/', '/' + 'a'.repeat(190)]) assert.equal(path(ok), ok, ok);
  assert.equal(path(['/']), '');
});

test('one referrer at most, and hosts are plain names', () => {
  assert.equal(hit({ p: '/', d: 'd', r: '/a', h: 'yourproduct.dev' }), null);
  for (const bad of ['yourproduct.dev:8080', 'user@yourproduct.dev', 'yourproduct.dev/path', '-bad.dev', 'your product.dev', '']) assert.equal(host(bad), '', bad);
  assert.equal(host('com.google.android.gm'), 'com.google.android.gm');
  assert.equal(hit({ p: '/', d: 'd', h: 'not a host' }), null, 'A malformed referrer is not silently counted as direct');
  assert.equal(hit({ p: '/', d: 'd', r: 'https://yourproduct.dev/' }), null);
});

test('campaign tags that are not plain tags are dropped, not counted', () => {
  assert.equal(source('chatgpt.com'), 'chatgpt.com');
  assert.equal(source('  Google  Ads '), 'google-ads');
  assert.equal(source('someone@example.com'), '', 'An email address in a tag is never stored');
  assert.equal(source('a'.repeat(65)), '');
  assert.equal(source('<b>'), '');
  assert.equal(hit({ p: '/', d: 'd', s: 'someone@example.com' })?.s, '', 'The page view still counts');
});

test('country comes as a two-character code or nothing, from the host headers', () => {
  assert.equal(country('us'), 'US');
  assert.equal(country('T1'), 'T1');
  assert.equal(country('XX'), '');
  assert.equal(country('USA'), '');
  assert.equal(country(null), '');
  assert.equal(country('1A'), '');
  assert.equal(countryFrom(new Headers({ 'cf-ipcountry': 'de' })), 'DE');
  assert.equal(countryFrom(new Headers({ 'x-vercel-ip-country': 'CA' })), 'CA');
  assert.equal(countryFrom(new Headers({ 'cf-ipcountry': 'XX', 'x-vercel-ip-country': 'CA' })), 'CA');
  assert.equal(countryFrom(new Headers()), '');
});

test('speed measures are whole numbers in range, with a known kind (SpeedPayloadTest)', () => {
  const base = { p: '/docs/', k: 'product', l: '2300', i: '180', c: '40', t: '600', e: 'img' };
  assert.deepEqual(measures({ ...base, email: 'someone@example.com', text: 'Quick start' }, '/docs/'), { k: 'product', m: { lcp: 2300, inp: 180, cls: 40, ttfb: 600 }, e: 'img' });
  assert.equal(measures({ p: '/', k: 'home' }, '/'), null, 'At least one measure');
  assert.equal(measures({ p: '/', k: 'landing', l: '1' }, '/'), null, 'A kind that is sent must be a kind');
  assert.deepEqual(measures({ t: '0' }, '/'), { k: 'home', m: { ttfb: 0 }, e: '' }, 'No kind on the script tag: the front page is home');
  assert.equal(measures({ t: '10' }, '/pricing').k, 'page');
  for (const bad of ['-1', '1.5', '1e3', ' 12', '0012', '120001', 'abc']) assert.equal(measures({ ...base, l: bad }, '/docs/'), null, bad);
  assert.equal(measures({ ...base, i: '60001' }, '/docs/'), null);
  assert.equal(measures({ ...base, c: '100001' }, '/docs/'), null);
  assert.equal(measures({ ...base, l: '120000' }, '/docs/').m.lcp, 120000);
  assert.equal(measures({ ...base, e: 'Quick start hero image' }, '/docs/'), null);
  assert.equal(measures({ ...base, e: 'div' }, '/docs/'), null);
  const { l, ...noLcp } = base;
  assert.equal(measures(noLcp, '/docs/'), null, 'The LCP element type needs an LCP');
  assert.equal(measures({ ...base, e: 'text' }, '/docs/').e, 'text');
});

test("Google's thresholds, with a value on a threshold on the better side (SpeedMetricsTest)", () => {
  const cases = [['lcp', 2500, 'good'], ['lcp', 2501, 'ni'], ['lcp', 4000, 'ni'], ['lcp', 4001, 'poor'], ['inp', 200, 'good'], ['inp', 201, 'ni'], ['inp', 500, 'ni'], ['inp', 501, 'poor'], ['cls', 100, 'good'], ['cls', 101, 'ni'], ['cls', 250, 'ni'], ['cls', 251, 'poor'], ['ttfb', 800, 'good'], ['ttfb', 1800, 'ni'], ['ttfb', 1801, 'poor'], ['cls', 0, 'good']];
  for (const [m, v, want] of cases) assert.equal(rate(m, v), want, `${m} ${v}`);
  assert.equal(bucket('lcp', 0), 0);
  assert.equal(bucket('lcp', 250), 0);
  assert.equal(bucket('lcp', 251), 1);
  assert.equal(bucket('lcp', 2500), 9);
  assert.equal(bucket('lcp', 99999), EDGES.lcp.length);
});

/* ------------------------------------------------------------------ Bots */

test('people in common browsers are counted (InsightsBotsTest)', () => {
  for (const ua of [
    CHROME,
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
    'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    'Mozilla/5.0 (Linux; Android 10; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  ]) assert.equal(isBot(ua), false, ua);
});

test('crawlers, AI fetchers, test browsers and libraries are dropped', () => {
  for (const ua of [
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'curl/8.5.0',
    'python-requests/2.32.3',
    'Wget/1.21.4',
    'node-fetch/1.0 (+https://github.com/bitinn/node-fetch)',
    '',
    '   ',
  ]) assert.equal(isBot(ua), true, ua);
  assert.equal(isBot(null), true);
});

test('prefetches, direct visits and other sites are not page views', () => {
  assert.equal(requestProblem(new Headers({ 'sec-purpose': 'prefetch;prerender' })), 'prefetch');
  assert.equal(requestProblem(new Headers({ purpose: 'prefetch' })), 'prefetch');
  assert.equal(requestProblem(new Headers({ 'sec-fetch-mode': 'navigate' })), 'navigate');
  assert.equal(requestProblem(new Headers({ 'sec-fetch-site': 'cross-site' })), 'cross_site');
  assert.equal(requestProblem(new Headers({ origin: ORIGIN, host: 'origin.internal' })), '', 'A proxy that changes Host does not stop counting');
  assert.equal(requestProblem(headers({ origin: ORIGIN, host: 'yourproduct.dev' })), '');
  assert.equal(requestProblem(new Headers()), '');
});

/* ------------------------------------------------------------------ Sources (source.js against Insights/Source.php) */

test('source kinds match the plugin (InsightsSourceTest)', () => {
  const from = (h) => classify({ host: h });
  assert.deepEqual(classify({}), ['direct', '']);
  assert.deepEqual(classify({ internal: true }), ['internal', '']);
  assert.deepEqual(classify({ utm: 'newsletter' }), ['campaign', 'newsletter']);
  assert.deepEqual(classify({ utm: 'newsletter', host: 'www.google.com' }), ['campaign', 'newsletter'], "The owner's tag decides");
  assert.deepEqual(classify({ utm: 'newsletter', internal: true }), ['campaign', 'newsletter']);
  assert.deepEqual(classify({ utm: 'chatgpt.com' }), ['ai', 'chatgpt.com']);
  assert.deepEqual(classify({ utm: 'perplexity.ai' }), ['ai', 'perplexity.ai']);
  assert.deepEqual(from('chatgpt.com'), ['ai', 'chatgpt.com']);
  assert.deepEqual(from('chat.openai.com'), ['ai', 'chat.openai.com']);
  assert.deepEqual(from('www.perplexity.ai'), ['ai', 'perplexity.ai']);
  assert.deepEqual(from('claude.ai'), ['ai', 'claude.ai']);
  assert.deepEqual(from('copilot.microsoft.com'), ['ai', 'copilot.microsoft.com']);
  assert.deepEqual(from('gemini.google.com'), ['ai', 'gemini.google.com'], 'Gemini is not Google search');
  for (const h of ['www.google.com', 'google.com', 'www.google.co.uk', 'www.google.com.au', 'www.google.de']) assert.deepEqual(from(h), ['search', 'google.com'], h);
  assert.deepEqual(from('www.bing.com'), ['search', 'bing.com']);
  assert.deepEqual(from('duckduckgo.com'), ['search', 'duckduckgo.com']);
  assert.deepEqual(from('uk.search.yahoo.com'), ['search', 'search.yahoo.com']);
  assert.deepEqual(from('www.ecosia.org'), ['search', 'ecosia.org']);
  assert.deepEqual(from('search.brave.com'), ['search', 'search.brave.com']);
  assert.deepEqual(from('mail.google.com'), ['other', 'mail.google.com'], 'Gmail is not search');
  assert.deepEqual(from('l.facebook.com'), ['social', 'facebook.com']);
  assert.deepEqual(from('m.facebook.com'), ['social', 'facebook.com']);
  assert.deepEqual(from('t.co'), ['social', 't.co']);
  assert.deepEqual(from('x.com'), ['social', 'x.com']);
  assert.deepEqual(from('old.reddit.com'), ['social', 'reddit.com']);
  assert.deepEqual(from('www.pinterest.co.uk'), ['social', 'pinterest.com']);
  assert.deepEqual(from('www.linkedin.com'), ['social', 'linkedin.com']);
  assert.deepEqual(from('www.example.org'), ['other', 'example.org']);
  assert.deepEqual(from('box.com'), ['other', 'box.com'], 'Not x.com');
  assert.deepEqual(from('notclaude.ai'), ['other', 'notclaude.ai']);
  assert.deepEqual(from('google.example.com'), ['other', 'google.example.com']);
  assert.deepEqual(KINDS, ['search', 'ai', 'social', 'campaign', 'other', 'direct', 'internal']);
});

/* ------------------------------------------------------------------ One beacon, one upsert */

test('a view becomes its rows, without IP, user agent or unknown fields (InsightsCollectorTest, SpeedCollectorTest)', () => {
  const r = handle('p=%2Fdocs%2F&r=%2F&d=d&s=Spring&email=a%40b.c&k=product&l=2300&i=180&c=40&t=600&e=img&z=7', headers({ 'cf-ipcountry': 'DE', 'x-forwarded-for': '203.0.113.7' }), NOW);
  assert.equal(r.action, 'count');
  assert.equal(r.day, '2026-11-24');
  assert.deepEqual(r.rows, [
    ['page', '/docs/'],
    ['continued', '/'],
    ['source', 'campaign|spring'],
    ['country', 'DE'],
    ['device', 'desktop'],
    ['hour', '14'],
    ['speed', 'product|/docs/'],
    ['speed.lcp.good', '/docs/'],
    ['speed.hist', `product|lcp|${bucket('lcp', 2300)}`],
    ['speed.inp.good', '/docs/'],
    ['speed.hist', `product|inp|${bucket('inp', 180)}`],
    ['speed.cls.good', '/docs/'],
    ['speed.hist', `product|cls|${bucket('cls', 40)}`],
    ['speed.ttfb.good', '/docs/'],
    ['speed.hist', `product|ttfb|${bucket('ttfb', 600)}`],
    ['speed.element', 'product|img'],
    ['ttfb.ms', '/docs/', 600],
    ['ttfb.n', '/docs/', 1],
  ]);
  const text = JSON.stringify(r);
  for (const never of ['203.0.113.7', 'Mozilla', 'a@b.c', 'z']) assert.ok(!text.includes(never), never);
});

test('a view with no country header, from search, on a phone', () => {
  const r = handle('p=%2F&h=www.google.com&d=m', headers(), NOW);
  assert.deepEqual(r.rows, [['page', '/'], ['source', 'search|google.com'], ['country', ''], ['device', 'mobile'], ['hour', '14']]);
});

test('malformed speed fields leave the page view counted, as the two plugin beacons were apart', () => {
  const r = handle('p=%2Fpricing&d=t&k=landing&l=900', headers(), NOW);
  assert.deepEqual(r.rows, [['page', '/pricing'], ['source', 'direct|'], ['country', ''], ['device', 'tablet'], ['hour', '14']]);
});

test('bots, the owner, other sites and malformed views are dropped', () => {
  const b = 'p=%2F&d=m';
  assert.equal(handle(b, headers({ 'user-agent': 'curl/8.5.0' }), NOW).reason, 'bot');
  assert.equal(handle(b, headers({ 'user-agent': '' }), NOW).reason, 'bot');
  assert.equal(handle(b, headers({ 'user-agent': 'Mozilla/5.0 HeadlessChrome/131.0' }), NOW).reason, 'bot');
  assert.equal(handle(b, headers({ cookie: 'theme=dark; __Host-gt=abc' }), NOW, '__Host-gt').reason, 'signed_in');
  assert.equal(handle(b, headers({ cookie: 'theme=dark; __Host-gtx=abc' }), NOW, '__Host-gt').action, 'count', 'Only that cookie name');
  assert.equal(handle('p=docs&d=m', headers(), NOW).reason, 'invalid');
  assert.equal(handle('p=%2F&k=home&l=900', headers(), NOW).reason, 'invalid', 'A speed beacon alone is not a page view');
  assert.equal(handle(b, headers({ 'sec-fetch-site': 'cross-site' }), NOW).reason, 'cross_site');
  assert.equal(handle(b, headers({ 'sec-fetch-mode': 'navigate' }), NOW).reason, 'navigate');
  assert.equal(handle(b, headers({ 'sec-purpose': 'prefetch' }), NOW).reason, 'prefetch');
});

test('the route: 204 with one upsert, 405 for other methods, 413 over the size limit', async () => {
  const store = await freshStore();
  let adds = 0;
  const add = store.add.bind(store);
  store.add = (day, rows) => (adds++, add(day, rows));
  const ok = await collect(post('p=%2Fpricing&h=news.ycombinator.com&d=d&t=420'), store, { now: NOW });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(adds, 1, 'One upsert per beacon');
  assert.deepEqual(await rowsOf(store), [
    ['country', '', 1],
    ['device', 'desktop', 1],
    ['hour', '14', 1],
    ['page', '/pricing', 1],
    ['source', 'social|news.ycombinator.com', 1],
    ['speed', 'page|/pricing', 1],
    ['speed.hist', `page|ttfb|${bucket('ttfb', 420)}`, 1],
    ['speed.ttfb.good', '/pricing', 1],
    ['ttfb.ms', '/pricing', 420],
    ['ttfb.n', '/pricing', 1],
  ]);

  const get = await collect(post('', {}, 'GET'), store, { now: NOW });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  assert.equal((await collect(post('p=%2F&d=m&x=' + 'a'.repeat(MAX_BYTES)), store, { now: NOW })).status, 413);
  assert.equal((await collect(post('p=%2F&d=m', { 'content-length': '5000' }), store, { now: NOW })).status, 413);
  assert.equal((await collect(post('p=%2F&d=m', { 'user-agent': 'curl/8.5.0' }), store, { now: NOW })).status, 204, 'Dropped silently');
  assert.equal(adds, 1);
});

test('the route drops the owner signed in to the dashboard, by cookie name only', async () => {
  const store = await freshStore();
  assert.equal((await collect(post('p=%2F&d=m', { cookie: '__Host-gt=secret-session' }), store, { now: NOW })).status, 204);
  assert.deepEqual(await rowsOf(store), []);
});

test('the route fails open: a store error still answers 204', async () => {
  const store = { add() { throw new Error('disk full'); } };
  assert.equal((await collect(post('p=%2F&d=m'), store, { now: NOW })).status, 204);
});

test('kinds keyed by what a beacon sends are capped a day', () => {
  for (const k of ['page', 'continued', 'source', 'speed', 'speed.lcp.good', 'speed.ttfb.poor']) assert.ok(CAPPED.has(k), k);
  for (const k of ['country', 'device', 'hour', 'speed.hist', 'speed.element']) assert.ok(!CAPPED.has(k), k);
});

/* ------------------------------------------------------------------ The page script in a fake browser */

/**
 * A minimal browser: window, document, navigator, history, and optional performance APIs. Returns the beacons sent
 * and helpers to fire events.
 */
function browser(o = {}) {
  const opt = { href: ORIGIN + '/pricing?utm_source=Newsletter&q=secret', referrer: 'https://www.google.com/search?q=route+planner', visibility: 'visible', prerendering: false, width: 1280, kind: 'page', perf: true, beacon: true, fetch: false, ...o };
  const sent = [];
  const fetched = [];
  const on = {};
  const target = (name) => ({
    addEventListener(type, fn, options) {
      (on[name + ':' + type] ||= []).push({ fn, once: options && options.once });
    },
  });
  const fire = (name, type, e = {}) => {
    const list = on[name + ':' + type] || [];
    on[name + ':' + type] = list.filter((l) => !l.once);
    for (const l of list) l.fn(e);
  };
  const location = new URL(opt.href);
  const pushed = [];
  const history = {
    pushState(state, title, url) {
      pushed.push(url);
      location.href = new URL(url, location.href).href;
      return 'own result';
    },
    replaceState(state, title, url) {
      location.href = new URL(url, location.href).href;
    },
  };
  const document = {
    referrer: opt.referrer,
    visibilityState: opt.visibility,
    prerendering: opt.prerendering,
    currentScript: { dataset: opt.kind ? { kind: opt.kind } : {} },
    documentElement: { clientWidth: opt.width },
    ...target('d'),
  };
  const navigator = {
    webdriver: Boolean(opt.webdriver),
    sendBeacon: opt.beacon ? (url, body) => (sent.push({ url, f: new URLSearchParams(String(body)) }), true) : undefined,
  };
  const observers = {};
  function PerformanceObserver(cb) {
    this.cb = cb;
  }
  PerformanceObserver.prototype.observe = function (opts) {
    observers[opts.type] = this.cb;
  };
  PerformanceObserver.supportedEntryTypes = ['largest-contentful-paint', 'layout-shift', 'event', 'first-input', 'navigation', ...(opt.loaf ? ['long-animation-frame'] : []), 'resource'];
  const window = {
    URLSearchParams,
    location,
    history,
    innerWidth: opt.width,
    ...target('w'),
  };
  if (opt.fetch) window.fetch = (url, init) => (fetched.push({ url, init, f: new URLSearchParams(String(init.body)) }), Promise.resolve());
  if (opt.perf) {
    window.performance = { interactionCount: 3, getEntriesByType: (t) => (t === 'navigation' ? [{ activationStart: 0, responseStart: 180.4, responseEnd: 260, responseStatus: opt.status ?? 200 }] : []) };
    window.PerformanceObserver = PerformanceObserver;
  }
  const context = { window, document, navigator, URL, ...(o.context || {}) };
  vm.runInNewContext(BEACON_JS, context);
  const emit = (type, entries) => observers[type] && observers[type]({ getEntries: () => entries });
  const hide = () => {
    document.visibilityState = 'hidden';
    fire('d', 'visibilitychange');
  };
  const show = () => {
    document.visibilityState = 'visible';
    fire('d', 'visibilitychange');
  };
  return { sent, fetched, fire, emit, hide, show, history, location, document, window, pushed };
}

const fields = (b) => Object.fromEntries(b.f);

test('the script sends exactly one beacon per page view, when the page is first hidden', () => {
  const b = browser();
  b.emit('largest-contentful-paint', [{ startTime: 1840.6, url: 'https://yourproduct.dev/hero.webp', element: { tagName: 'IMG' } }]);
  b.emit('layout-shift', [{ startTime: 500, value: 0.031, hadRecentInput: false }, { startTime: 900, value: 0.012, hadRecentInput: false }]);
  b.emit('event', [{ interactionId: 7, startTime: 3000, duration: 96 }, { interactionId: 8, startTime: 4000, duration: 40 }]);
  assert.equal(b.sent.length, 0, 'Nothing while the page is open');
  b.hide();
  b.fire('w', 'pagehide', { persisted: false });
  b.show();
  b.hide();
  assert.equal(b.sent.length, 1);
  assert.equal(b.sent[0].url, '/_gt/e');
  assert.deepEqual(fields(b.sent[0]), { p: '/pricing', h: 'www.google.com', s: 'Newsletter', d: 'd', l: '1841', e: 'img', i: '96', c: '43', t: '180', k: 'page', a: '0', 'f[]': '260 html' });
});

test('in-page navigation ends the view: one beacon each, speed only for the first', () => {
  const b = browser({ referrer: '', href: ORIGIN + '/' });
  b.emit('largest-contentful-paint', [{ startTime: 900, url: '', element: { tagName: 'H1' } }]);
  assert.equal(b.history.pushState({}, '', '/pricing'), 'own result', "The page's own method runs and its result is returned");
  assert.equal(b.sent.length, 1, 'The first view is sent when the path changes');
  assert.deepEqual(fields(b.sent[0]), { p: '/', d: 'd', l: '900', e: 'text', c: '0', t: '180', k: 'page', a: '0', 'f[]': '260 html' });
  b.history.replaceState({}, '', '/pricing?plan=yearly');
  b.history.pushState({}, '', '/pricing#faq');
  assert.equal(b.sent.length, 1, 'A query string or hash is not a new page');
  b.history.pushState({}, '', '/signup');
  assert.equal(b.sent.length, 2);
  assert.deepEqual(fields(b.sent[1]), { p: '/pricing', r: '/', d: 'd' }, 'No speed after in-page navigation; the previous path is the referrer');
  b.hide();
  assert.equal(b.sent.length, 3);
  assert.deepEqual(fields(b.sent[2]), { p: '/signup', r: '/pricing', d: 'd' });
  b.show();
  b.location.href = ORIGIN + '/pricing';
  b.fire('w', 'popstate', {});
  b.hide();
  assert.equal(b.sent.length, 4, 'Back button: one more view');
  assert.deepEqual(fields(b.sent[3]), { p: '/pricing', r: '/signup', d: 'd' });
});

test('a background or prerendered page counts only once shown; a back-forward cache restore is a new view', () => {
  const bg = browser({ visibility: 'hidden' });
  bg.fire('w', 'pagehide', {});
  assert.equal(bg.sent.length, 0, 'Never shown: not a view');

  const later = browser({ visibility: 'hidden' });
  later.emit('largest-contentful-paint', [{ startTime: 300, url: '', element: { tagName: 'P' } }]);
  later.show();
  later.hide();
  assert.equal(later.sent.length, 1);
  assert.equal(fields(later.sent[0]).l, undefined, 'Opened in the background: no LCP');

  const pre = browser({ visibility: 'hidden', prerendering: true });
  pre.fire('w', 'pagehide', {});
  assert.equal(pre.sent.length, 0);
  const pre2 = browser({ visibility: 'hidden', prerendering: true });
  pre2.document.prerendering = false;
  pre2.fire('d', 'prerenderingchange');
  pre2.fire('w', 'pagehide', {});
  assert.equal(pre2.sent.length, 1);

  const bf = browser();
  bf.fire('w', 'pagehide', { persisted: true });
  bf.fire('w', 'pageshow', { persisted: true });
  bf.hide();
  assert.equal(bf.sent.length, 2);
  assert.deepEqual(fields(bf.sent[1]), { p: '/pricing', h: 'www.google.com', s: 'Newsletter', d: 'd' }, 'Restored: a new view, no speed');

  const redirect = browser({ visibility: 'hidden', href: ORIGIN + '/?utm_source=Newsletter' });
  redirect.history.replaceState({}, '', '/docs');
  redirect.show();
  redirect.hide();
  assert.equal(redirect.sent.length, 1);
  assert.deepEqual(fields(redirect.sent[0]), { p: '/docs', h: 'www.google.com', s: 'Newsletter', d: 'd' }, 'A redirect nobody saw keeps the visit source');
});

test('the script skips automated browsers, falls back to fetch, and leaves speed out of error pages', () => {
  const bot = browser({ webdriver: true });
  bot.hide();
  assert.equal(bot.sent.length, 0);

  const f = browser({ beacon: false, fetch: true, width: 390, kind: '' });
  f.hide();
  assert.equal(f.fetched.length, 1);
  assert.equal(f.fetched[0].url, '/_gt/e');
  assert.equal(f.fetched[0].init.keepalive, true);
  assert.deepEqual(fields(f.fetched[0]), { p: '/pricing', h: 'www.google.com', s: 'Newsletter', d: 'm', c: '0', t: '180', a: '0' }, 'No data-kind: the server picks the kind');

  const missing = browser({ status: 404 });
  missing.emit('largest-contentful-paint', [{ startTime: 300, url: '', element: { tagName: 'P' } }]);
  missing.hide();
  assert.deepEqual(fields(missing.sent[0]), { p: '/pricing', h: 'www.google.com', s: 'Newsletter', d: 'd' });
});

test('the script never throws into the page when APIs are missing or fail', () => {
  assert.doesNotThrow(() => vm.runInNewContext(BEACON_JS, {}));
  assert.doesNotThrow(() => vm.runInNewContext(BEACON_JS, { window: {}, document: {}, navigator: {} }));
  assert.doesNotThrow(() => vm.runInNewContext(BEACON_JS, { window: { URLSearchParams }, document: {}, navigator: {} }));
  const bare = browser({ perf: false, beacon: false, fetch: false, context: { URL: undefined } });
  assert.doesNotThrow(() => bare.hide());
  const broken = browser();
  broken.window.history = null;
  assert.doesNotThrow(() => broken.fire('w', 'popstate', {}));
  const throwing = browser();
  throwing.window.innerWidth = 0;
  throwing.document.documentElement = null;
  assert.doesNotThrow(() => throwing.hide());
  assert.equal(fields(throwing.sent[0]).d, 'm');
  const odd = browser();
  assert.doesNotThrow(() => {
    odd.emit('layout-shift', [null]);
    odd.emit('event', [{}]);
  }, 'Observer callbacks with odd entries');
  const angry = browser({ context: { navigator: { sendBeacon() { throw new Error('quota'); } } } });
  assert.doesNotThrow(() => angry.hide());
  assert.doesNotThrow(() => angry.fire('w', 'pagehide', {}));
});

test('a beacon from the script is accepted by the route', async () => {
  const b = browser({ width: 820 });
  b.emit('largest-contentful-paint', [{ startTime: 2900, url: 'https://yourproduct.dev/hero.webp', element: { tagName: 'VIDEO' } }]);
  b.hide();
  const store = await freshStore();
  assert.equal((await collect(post(b.sent[0].f.toString(), { 'x-vercel-ip-country': 'US' }), store, { now: NOW })).status, 204);
  const rows = await rowsOf(store);
  assert.ok(rows.some(([k, key]) => k === 'source' && key === 'campaign|newsletter'));
  assert.ok(rows.some(([k, key]) => k === 'device' && key === 'tablet'));
  assert.ok(rows.some(([k, key]) => k === 'country' && key === 'US'));
  assert.ok(rows.some(([k, key]) => k === 'speed.lcp.ni' && key === '/pricing'));
  assert.ok(rows.some(([k, key]) => k === 'speed.element' && key === 'page|video'));
  assert.ok(!JSON.stringify(rows).includes('secret'), 'Other query parameters are never sent');
});

test('the script reads no cookies, storage, identifiers, text or user agent (InsightsNeverTest, SpeedNeverTest)', () => {
  const code = BEACON_JS.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  for (const word of ['cookie', 'localStorage', 'sessionStorage', 'indexedDB', 'userAgent', 'navigator.platform', 'getElementsByTagName', 'querySelector', 'FormData', 'screen.', 'textContent', 'innerText', 'innerHTML', 'outerHTML', 'getAttribute', 'className', '.alt', '.src', 'location.href', 'hash', 'globalPrivacyControl', 'setItem']) {
    assert.ok(!code.includes(word), word);
  }
  assert.deepEqual([...code.matchAll(/get\( '([a-z_]+)' \)/g)].map((m) => m[1]), ['utm_source'], 'The only query parameter read');
  assert.deepEqual([...code.matchAll(/\.value\b/g)].length, [...code.matchAll(/e\.value/g)].length, "The only value read is a layout shift's score");
  assert.ok(code.includes('lcp.element && lcp.element.tagName'), 'Only the LCP element tag name');
  assert.deepEqual([...new Set([...code.matchAll(/f\.set\( '([a-z])'/g)].map((m) => m[1]))].sort(), ['c', 'd', 'e', 'h', 'i', 'k', 'l', 'p', 'r', 's', 't']);
  assert.deepEqual([...new Set([...code.matchAll(/\[ '([a-z]\[?\]?)', /g)].map((m) => m[1]))].sort(), ['a', 'f[]', 'q[]', 's[]', 'x[]'], 'Attribution fields, added all at once');
  assert.ok(!/\.search\b|\.hash\b|\.query/.test(code.replace("loc.search ).get( 'utm_source' )", '')), 'Addresses never carry a query string or hash');
  for (const url of ['https://w3c.github.io/largest-contentful-paint/', 'https://w3c.github.io/event-timing/', 'https://wicg.github.io/layout-instability/', 'https://w3c.github.io/navigation-timing/', 'https://web.dev/articles/inp', 'https://web.dev/articles/cls']) {
    assert.ok(BEACON_JS.includes(url), url);
  }
  const size = zlib.gzipSync(BEACON_JS, { level: 9 }).length;
  assert.ok(size < 4608, `gzip size ${size} bytes, comments included`);
});

/* ------------------------------------------------------------------ Attribution (spec/standalone-deep-dives.md) */

const SPEED = 'p=%2Fpricing&d=d&k=page&l=2400&i=300&c=20&t=300';
const extra = (r) => r.rows.filter((x) => /^(speed\.named|script\.|load\.|call\.)/.test(x[0]));
const enc = (pairs) => pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

test('attribution: slow scripts, the slowest tap, load time by file and data calls become totals', () => {
  const body = SPEED + '&' + enc([
    ['a', '1'],
    ['s[]', '184 /assets/vendor-b81c07.js'], ['s[]', '38 //js.stripe.com'], ['s[]', '12 inline'],
    ['x[]', '//js.stripe.com'.replace(/^/, '90 ')],
    ['f[]', '900 /assets/vendor-b81c07.js'], ['f[]', '300 html'], ['f[]', '260 //fonts.gstatic.com'],
    ['q[]', '540 2 //yourproject.supabase.co/rest/v1/plans'], ['q[]', '120 1 /api/me'],
  ]);
  assert.deepEqual(extra(handle(body, headers(), NOW)), [
    ['speed.named', '1', 1],
    ['script.ms', '/assets/vendor-b81c07.js', 184], ['script.views', '/assets/vendor-b81c07.js', 1],
    ['script.ms', '//js.stripe.com', 38], ['script.views', '//js.stripe.com', 1],
    ['script.ms', 'inline', 12], ['script.views', 'inline', 1],
    ['script.inp', '//js.stripe.com', 1],
    ['load.lcp', 'page', 2400], ['load.n', 'page', 1],
    ['load.ms', 'page|/assets/vendor-b81c07.js', 900], ['load.ms', 'page|html', 300], ['load.ms', 'page|//fonts.gstatic.com', 260],
    ['call.ms', '//yourproject.supabase.co/rest/v1/plans', 540], ['call.n', '//yourproject.supabase.co/rest/v1/plans', 2],
    ['call.ms', '/api/me', 120], ['call.n', '/api/me', 1],
  ]);
});

test('attribution: a browser that cannot name scripts still sends load time and data calls', () => {
  const r = handle(SPEED + '&' + enc([['a', '0'], ['f[]', '700 /assets/app.js'], ['q[]', '80 3 /api/plans']]), headers(), NOW);
  assert.deepEqual(extra(r).map((x) => x[0]), ['speed.named', 'load.lcp', 'load.n', 'load.ms', 'call.ms', 'call.n']);
});

test('attribution: any field that breaks a rule drops every attribution field, and the view still counts', () => {
  const bad = [
    [['a', '2']],
    [['a', '1'], ['s[]', '10 /a.js?v=3']],
    [['a', '1'], ['s[]', '10 /a.js#x']],
    [['a', '1'], ['s[]', '10 https://cdn.example.com/a.js']],
    [['a', '1'], ['s[]', '10 html']],
    [['a', '1'], ['s[]', '60001 /a.js']],
    [['a', '1'], ['s[]', '-5 /a.js']],
    [['a', '1'], ['s[]', '10 /a.js'], ['s[]', '20 /a.js']],
    [['a', '1'], ...Array.from({ length: 7 }, (_, i) => ['s[]', `10 /f${i}.js`])],
    [['a', '1'], ['s[]', '10 /' + 'a'.repeat(120)]],
    [['a', '1'], ['s[]', '10 //bad_host/a.js']],
    [['a', '0'], ['s[]', '10 /a.js']],
    [['a', '1'], ['f[]', '2500 /a.js']],
    [['a', '1'], ['q[]', '10 /api/plans']],
    [['a', '1'], ['q[]', '10 0 /api/plans']],
    [['a', '1'], ['q[]', '10 10001 /api/plans']],
    [['s[]', '10 /a.js']],
  ];
  for (const pairs of bad) {
    const r = handle(SPEED + '&' + enc(pairs), headers(), NOW);
    assert.equal(r.action, 'count', JSON.stringify(pairs));
    assert.deepEqual(extra(r), [], JSON.stringify(pairs));
    assert.ok(r.rows.some((x) => x[0] === 'speed.lcp.good'), 'Speed still counted');
  }
  assert.deepEqual(extra(handle('p=%2F&d=d&a=1&s%5B%5D=10%20%2Fa.js', headers(), NOW)), [], 'Only with speed measures');
});

test('attribution: a full beacon fits the size limit', () => {
  const long = (i) => '//cdn.example.com/' + String(i).padStart(100, 'a');
  const pairs = [['a', '1'],
    ...Array.from({ length: 6 }, (_, i) => ['s[]', `60000 ${long(i)}`]),
    ...Array.from({ length: 3 }, (_, i) => ['x[]', `60000 ${long(i)}`]),
    ...Array.from({ length: 6 }, (_, i) => ['f[]', `400 ${long(i)}`]),
    ...Array.from({ length: 6 }, (_, i) => ['q[]', `60000 10000 ${long(i)}`])];
  const body = 'p=%2F' + 'a'.repeat(180) + '&r=%2F' + 'b'.repeat(180) + '&s=' + 'c'.repeat(64) + '&d=d&k=home&l=120000&e=video&i=60000&c=100000&t=120000&' + new URLSearchParams(pairs).toString();
  assert.ok(new TextEncoder().encode(body).byteLength <= MAX_BYTES, `${new TextEncoder().encode(body).byteLength} bytes`);
});

test('the script names slow scripts, files before LCP and data calls, and the route keeps them', async () => {
  const b = browser({ loaf: true, href: ORIGIN + '/pricing' });
  b.emit('largest-contentful-paint', [{ startTime: 2000, url: 'https://yourproduct.dev/hero.webp', element: { tagName: 'IMG' } }]);
  b.emit('event', [{ interactionId: 7, startTime: 3000, duration: 240 }]);
  b.emit('long-animation-frame', [
    { startTime: 400, duration: 300, scripts: [{ sourceURL: ORIGIN + '/assets/vendor-b81c07.js?v=9', startTime: 400, duration: 250 }, { sourceURL: ORIGIN + '/pricing', startTime: 650, duration: 4 }] },
    { startTime: 2990, duration: 260, scripts: [{ sourceURL: 'https://js.stripe.com/v3/?x=1', startTime: 3000, duration: 200 }, { sourceURL: 'chrome-extension://abc/x.js', startTime: 3200, duration: 30 }] },
  ]);
  b.emit('resource', [
    { name: ORIGIN + '/assets/vendor-b81c07.js?v=9', initiatorType: 'script', startTime: 270, responseEnd: 400, duration: 130 },
    { name: 'https://fonts.gstatic.com/s/inter/v1/a.woff2', initiatorType: 'css', startTime: 300, responseEnd: 500, duration: 200 },
    { name: ORIGIN + '/hero.webp', initiatorType: 'img', startTime: 700, responseEnd: 1500, duration: 800 },
    { name: ORIGIN + '/_gt/s.js', initiatorType: 'script', startTime: 270, responseEnd: 300, duration: 30 },
    { name: 'https://yourproject.supabase.co/rest/v1/users/4821/orders?select=*', initiatorType: 'fetch', startTime: 900, responseEnd: 1200, duration: 300 },
    { name: 'https://yourproject.supabase.co/rest/v1/users/77351/orders', initiatorType: 'fetch', startTime: 1900, responseEnd: 2000, duration: 100 },
    { name: ORIGIN + '/api/u/jane@example.com', initiatorType: 'xmlhttprequest', startTime: 1000, responseEnd: 1050, duration: 50 },
    { name: ORIGIN + '/_gt/e', initiatorType: 'beacon', startTime: 5000, responseEnd: 5010, duration: 10 },
  ]);
  b.hide();
  const f = b.sent[0].f;
  assert.equal(f.get('a'), '1');
  assert.deepEqual(f.getAll('s[]'), ['250 /assets/vendor-b81c07.js', '200 //js.stripe.com'], 'Scripts over 5 ms, no query string, no extensions');
  assert.deepEqual(f.getAll('x[]'), ['200 //js.stripe.com'], 'The scripts in the tap that set INP');
  // 0-260 HTML; 260-270 nothing; 270-300 vendor (s.js is left out); 300-400 vendor and fonts share; 400-650 vendor
  // runs; 700-1500 hero, shared with the data calls in flight (900-1200 and 1000-1050); 1900-2000 a data call.
  assert.deepEqual(f.getAll('f[]'), ['642 /hero.webp', '330 /assets/vendor-b81c07.js', '260 html', '242 //yourproject.supabase.co', '50 //fonts.gstatic.com', '17 /api/u/:id']);
  assert.ok(!f.toString().includes('jane'), 'A data call path is cleaned wherever it is sent');
  assert.deepEqual(f.getAll('q[]'), ['400 2 //yourproject.supabase.co/rest/v1/users/:id/orders', '50 1 /api/u/:id']);
  const store = await freshStore();
  assert.equal((await collect(post(f.toString()), store, { now: NOW })).status, 204);
  const rows = await rowsOf(store);
  for (const want of [['script.ms', '/assets/vendor-b81c07.js', 250], ['script.inp', '//js.stripe.com', 1], ['load.ms', 'page|/hero.webp', 642], ['load.lcp', 'page', 2000], ['call.n', '//yourproject.supabase.co/rest/v1/users/:id/orders', 2], ['speed.named', '1', 1]]) {
    assert.ok(rows.some((r) => JSON.stringify(r) === JSON.stringify(want)), JSON.stringify(want));
  }
});

test('the script cleans data call paths, leaves out hosts the server refuses, and keeps the beacon under the limit', () => {
  const b = browser({ loaf: true, href: ORIGIN + '/pricing' });
  b.emit('largest-contentful-paint', [{ startTime: 2000, url: '', element: { tagName: 'H1' } }]);
  const call = (name, ms) => ({ name, initiatorType: 'fetch', startTime: 3000, responseEnd: 3000 + ms, duration: ms });
  b.emit('resource', [
    call(ORIGIN + '/api/users/42/orders', 90), call(ORIGIN + '/api/reset/Kq9xZpLmTt', 80), call('https://api.example.com/v1/plans', 70),
    call('https://api.example.com/v2.1/items', 60), call('https://[2001:db8::1]/a', 50), call('https://my_cdn.example.com/a', 40), call(ORIGIN + '//double/slash', 30),
  ]);
  b.hide();
  assert.deepEqual(b.sent[0].f.getAll('q[]'), ['90 1 /api/users/:id/orders', '80 1 /api/reset/:id', '70 1 //api.example.com/v1/plans', '60 1 //api.example.com/v2.1/items', '30 1 /double/slash']);
  const r = handle(b.sent[0].f.toString(), headers(), NOW);
  assert.equal(extra(r).filter((x) => x[0] === 'call.n').length, 5, 'The server keeps every entry the script sends');

  const big = browser({ loaf: true, href: ORIGIN + '/' + encodeURIComponent('α'.repeat(31)) });
  big.emit('largest-contentful-paint', [{ startTime: 9000, url: '', element: { tagName: 'H1' } }]);
  const greek = (i) => ORIGIN + '/' + encodeURIComponent(String(i) + 'ε'.repeat(40));
  big.emit('long-animation-frame', [{ startTime: 100, duration: 600, scripts: Array.from({ length: 6 }, (_, i) => ({ sourceURL: greek(i) + '.js', startTime: 100 + i * 90, duration: 80 })) }]);
  big.emit('resource', Array.from({ length: 12 }, (_, i) => ({ name: greek(i + 10) + (i < 6 ? '.png' : ''), initiatorType: i < 6 ? 'img' : 'fetch', startTime: 1000 + i * 100, responseEnd: 1090 + i * 100, duration: 90 })));
  big.hide();
  const body = big.sent[0].f.toString();
  assert.ok(new TextEncoder().encode(body).byteLength <= MAX_BYTES, `${body.length} bytes`);
  assert.ok(big.sent[0].f.getAll('s[]').length > 0, 'The first entries are kept');
  assert.equal(handle(body, headers(), NOW).action, 'count');
});

test('one beacon cannot pass the daily cap of new keys', async () => {
  const store = await freshStore();
  const day = '2026-11-24';
  await store.add(day, Array.from({ length: MAX_KEYS_A_DAY - 1 }, (_, i) => ['script.ms', `/f${i}.js`, 1]));
  await store.add(day, Array.from({ length: 6 }, (_, i) => ['script.ms', `/new${i}.js`, 1]));
  const keys = (await store.totals(day, day)).filter((r) => r.kind === 'script.ms');
  assert.equal(keys.length, MAX_KEYS_A_DAY + 1, '2,000 keys and "(other)"');
  assert.equal(keys.find((r) => r.key === '(other)').n, 5);
});
