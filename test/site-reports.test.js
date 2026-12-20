// The dashboard's Insights and Performance overviews from day totals. Cases ported from the plugin's PHP tests
// (goose-tools/tests/unit/Spec: InsightsExitsTest, InsightsSummaryTest, SpeedMetricsTest, SpeedSummaryTest,
// OverviewVisitsTest, OverviewPerformanceTest), plus the shapes the approved mockup draws
// (check/design/build/data.js, level 2). Made-up site: yourproduct.dev.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/site/collect.js';
import { freshStore } from '../testing/stores.js';
import { insightsOverview, insightsPages, insightsSources, sourceTitle, performanceKinds, performanceOverview, exitPages, insightsSummary, verdict, p75, hourGrid, usualHours, countryName, hoursCaption, OTHER_COUNTRIES, limitWarning } from '../src/site/reports.js';
import { bucket, EDGES } from '../src/site/collect.js';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);

/** Count `times` page views with these beacon fields, at a moment, through the route's own rules. */
async function views(store, times, body, at, country = '') {
  const headers = new Headers({ 'user-agent': CHROME, 'sec-fetch-site': 'same-origin', ...(country ? { 'cf-ipcountry': country } : {}) });
  for (let i = 0; i < times; i++) {
    const r = handle(body, headers, at);
    assert.equal(r.action, 'count', body);
    await store.add(r.day, r.rows);
  }
}
const at = (day, hour) => Date.UTC(2026, 10, day, hour, 0, 0);

/* ------------------------------------------------------------------ Report math */

test('exits: views minus continued, never below 0, most viewed first (InsightsExitsTest)', async () => {
  const m = (o) => new Map(Object.entries(o));
  const visit = exitPages(m({ '/': 1, '/docs/': 1, '/signup/': 1 }), m({ '/': 1, '/docs/': 1 }));
  assert.deepEqual(Object.fromEntries(visit.map((p) => [p.path, p.exits])), { '/': 0, '/docs/': 0, '/signup/': 1 });
  const pages = exitPages(m({ '/b/': 10, '/a/': 10, '/c/': 40 }), m({ '/c/': 30, '/a/': 3 }));
  assert.deepEqual(pages.map((p) => p.path), ['/c/', '/a/', '/b/'], 'Most viewed first, then by path');
  assert.deepEqual(pages[0], { path: '/c/', views: 40, continued: 30, exits: 10, exit_rate: 0.25 });
  assert.equal(pages[1].exit_rate, 0.7);
  assert.equal(pages[2].exit_rate, 1);
  const low = exitPages(m({ '/a/': 2 }), m({ '/a/': 5, '/old/': 3 }));
  assert.equal(low.length, 1);
  assert.equal(low[0].exits, 0);
  assert.equal(low[0].continued, 2);
  assert.deepEqual(exitPages(m({ '/zero/': 0 }), new Map()), []);
});

test('the insights report: totals, exits, AI minimum, named sources (InsightsSummaryTest)', async () => {
  const data = {
    from: '2026-10-18',
    to: '2026-11-16',
    days: 30,
    pages: new Map([['/', [60, 40]], ['/docs/', [30, 10]], ['/about/', [10, 0]]]),
    sources: [['search', 'google.com', 40], ['ai', 'chatgpt.com', 6], ['ai', 'perplexity.ai', 2], ['direct', '', 2], ['internal', '', 50], ['bogus', 'x', 99]],
    countries: new Map([['US', 70], ['', 30]]),
    devices: new Map([['mobile', 25], ['desktop', 75]]),
  };
  const r = insightsSummary(data);
  assert.equal(r.views, 100);
  assert.equal(r.exits, 50);
  assert.equal(r.pages[0].path, '/');
  assert.equal(r.ai_minimum, 8);
  const kinds = Object.fromEntries(r.kinds.map((k) => [k.kind, k]));
  assert.equal(kinds.search.views, 40);
  assert.equal(kinds.internal.views, 50);
  assert.equal(kinds.bogus, undefined);
  assert.equal(kinds.search.share, 0.4);
  const two = insightsSummary(data, 2);
  assert.deepEqual(two.sources, [{ kind: 'search', name: 'google.com', views: 40 }, { kind: 'ai', name: 'chatgpt.com', views: 6 }]);
  assert.equal(two.pages.length, 2);
  assert.equal(two.devices[0].device, 'desktop');
  assert.equal(two.devices[0].share, 0.75);
  assert.equal(two.countries[0].country, 'US');
  const none = insightsSummary({ from: '2026-11-16', to: '2026-11-16', days: 1 });
  assert.equal(none.views, 0);
  assert.deepEqual(none.pages, []);
  assert.equal(none.kinds[0].share, 0);
});

test('the 75th percentile and its rating come from the counts (SpeedMetricsTest)', async () => {
  assert.equal(verdict(75, 0, 25), 'good');
  assert.equal(verdict(74, 1, 25), 'ni');
  assert.equal(verdict(74, 0, 26), 'poor');
  assert.equal(verdict(3, 1, 0), 'good');
  assert.equal(verdict(0, 0, 0), '');
  assert.equal(p75('lcp', {}), null);
  assert.equal(p75('lcp', { 3: 0 }), null);
  assert.deepEqual(p75('lcp', { 9: 4 }), { value: 2438, over: false, views: 4 }, 'Rank 3 of 4 is three quarters into 2250 to 2500');
  assert.equal(p75('inp', { 0: 3, 15: 1 }).value, 25);
  assert.deepEqual(p75('lcp', { [EDGES.lcp.length]: 2, 0: 1 }), { value: 30000, over: true, views: 3 }, 'In the open last bucket: over its lower edge');
  const day1 = {};
  const day2 = {};
  const all = {};
  for (const v of [900, 1200, 2400, 2600, 3900]) for (const h of [day1, all]) h[bucket('lcp', v)] = (h[bucket('lcp', v)] ?? 0) + 1;
  for (const v of [1100, 1300, 5000]) for (const h of [day2, all]) h[bucket('lcp', v)] = (h[bucket('lcp', v)] ?? 0) + 1;
  const summed = { ...day1 };
  for (const [b, n] of Object.entries(day2)) summed[b] = (summed[b] ?? 0) + n;
  assert.deepEqual(p75('lcp', summed), p75('lcp', all), 'Adds up across days without single values');
  assert.ok(p75('lcp', summed).value > 2500 && p75('lcp', summed).value <= 2750);
});

test('hours: weekday and hour grid, Monday first; usual hours from the 5th to the 95th percentile (ActivityPattern)', async () => {
  const grid = hourGrid([{ day: '2026-11-16', key: '9', n: 4 }, { day: '2026-11-22', key: '23', n: 1 }, { day: '2026-11-16', key: '24', n: 9 }]);
  assert.equal(grid[0][9], 4, '2026-11-16 is a Monday');
  assert.equal(grid[6][23], 1, '2026-11-22 is a Sunday');
  assert.equal(grid.flat().reduce((s, n) => s + n, 0), 5, 'Hours outside 0 to 23 are left out');
  assert.equal(usualHours(grid), null, 'Fewer than 20 visits on record');
  const busy = hourGrid([{ day: '2026-11-17', key: '3', n: 1 }, { day: '2026-11-17', key: '9', n: 30 }, { day: '2026-11-17', key: '22', n: 2 }]);
  assert.deepEqual(usualHours(busy), [9, 22]);
});

test('country names in English; codes without one stay as they are', async () => {
  assert.equal(countryName('US'), 'United States');
  assert.equal(countryName('GB'), 'United Kingdom');
  assert.equal(countryName('T1'), 'T1');
  assert.equal(countryName(''), '');
});

/* ------------------------------------------------------------------ Insights overview */

// The keys of data.js insightsOverview(2) and performanceOverview(2), without sampleChip (the mockup's own chip).
const INSIGHTS_KEYS = ['from', 'to', 'days', 'compare', 'on', 'since', 'warning', 'waiting', 'site', 'checked', 'section', 'modules', 'visits', 'views', 'exits', 'kinds', 'ai_minimum', 'pages', 'sources', 'countries', 'devices', 'pro', 'parts', 'measured', 'areas', 'fixes', 'open_count', 'state', 'pro_installed', 'hours', 'signup'];
const PERFORMANCE_KEYS = ['section', 'days', 'modules', 'warning', 'visits', 'summary', 'parts', 'pages', 'slow', 'cache', 'server', 'measured', 'areas', 'fixes', 'open_count', 'state', 'pro_installed', 'site', 'checked'];

async function visitsStore() {
  const s = await freshStore();
  await views(s, 6, 'p=%2F&h=www.google.com&d=d', at(19, 9), 'US');
  await views(s, 4, 'p=%2Fpricing&r=%2F&d=d', at(19, 9), 'US');
  await views(s, 2, 'p=%2Fsignup%2F&r=%2Fpricing&d=d', at(19, 10), 'US');
  await views(s, 1, 'p=%2Fwelcome&r=%2Fsignup%2F&d=d', at(19, 10), 'US');
  await views(s, 2, 'p=%2Fdocs%2F&s=chatgpt.com&d=m', at(19, 14), 'GB');
  await views(s, 3, 'p=%2Fpricing&d=m', at(19, 20), 'DE');
  await views(s, 1, 'p=%2F&h=news.ycombinator.com&d=t', at(19, 3), 'CA');
  await views(s, 1, 'p=%2Fpricing%2F&s=Newsletter&d=d', at(19, 15), 'FR');
  await views(s, 1, 'p=%2Fdocs%2F&h=www.perplexity.ai&d=d', at(19, 15), 'AU');
  await views(s, 1, 'p=%2Fdocs%2F&h=github.com&d=d', at(19, 16), 'JP');
  await views(s, 1, 'p=%2F&d=d', at(19, 16));
  return s;
}

test('insights overview: the shape the dashboard draws, at the free package level', async () => {
  const r = await insightsOverview(await visitsStore(), { now: NOW, site: 'yourproduct.dev' });
  assert.deepEqual(Object.keys(r), INSIGHTS_KEYS);
  assert.equal(r.from, '2026-10-22');
  assert.equal(r.to, '2026-11-20');
  assert.equal(r.days, 30);
  assert.equal(r.section, 'insights');
  assert.equal(r.site, 'yourproduct.dev');
  assert.equal(r.checked, NOW / 1000);
  assert.equal(r.since, Date.UTC(2026, 10, 19) / 1000, 'Counting since the first day with totals');
  assert.deepEqual(r.modules, { insights: { on: true, since: r.since } });
  assert.equal(r.compare, null, 'The totals do not reach back to the earlier period');
  assert.equal(r.pro, null);
  assert.deepEqual([r.warning, r.waiting, r.pro_installed, r.parts], [null, false, false, []]);
  assert.deepEqual([r.state, r.measured, r.open_count, r.fixes, r.areas], ['good', true, 0, [], []]);
});

test('insights overview: visits are arrivals, AI is a minimum, internal sources left out (OverviewVisitsTest)', async () => {
  const r = await insightsOverview(await visitsStore(), { now: NOW });
  assert.equal(r.views, 23);
  assert.equal(r.visits, 16, 'Every page view that came from outside the site');
  assert.equal(r.exits, 16);
  assert.equal(r.ai_minimum, 3);
  assert.deepEqual(r.kinds, [
    { kind: 'search', views: 6, share: 0.375, minimum: false },
    { kind: 'ai', views: 3, share: 0.188, minimum: true },
    { kind: 'social', views: 1, share: 0.063, minimum: false },
    { kind: 'campaign', views: 1, share: 0.063, minimum: false },
    { kind: 'other', views: 1, share: 0.063, minimum: false },
    { kind: 'direct', views: 4, share: 0.25, minimum: false },
  ]);
  assert.deepEqual(r.pages, [
    { path: '/', views: 8, exits: 4, exit_rate: 0.5 },
    { path: '/pricing', views: 7, exits: 5, exit_rate: 0.714 },
    { path: '/docs/', views: 4, exits: 4, exit_rate: 1 },
    { path: '/signup/', views: 2, exits: 1, exit_rate: 0.5 },
    { path: '/pricing/', views: 1, exits: 1, exit_rate: 1 },
    { path: '/welcome', views: 1, exits: 1, exit_rate: 1 },
  ]);
  assert.deepEqual(r.sources, [
    { kind: 'search', name: 'google.com', views: 6 },
    { kind: 'ai', name: 'chatgpt.com', views: 2 },
    { kind: 'ai', name: 'perplexity.ai', views: 1 },
    { kind: 'campaign', name: 'newsletter', views: 1 },
    { kind: 'other', name: 'github.com', views: 1 },
    { kind: 'social', name: 'news.ycombinator.com', views: 1 },
  ]);
});

test('insights overview: countries by name with "Other countries", devices, hours and sign-up steps', async () => {
  const r = await insightsOverview(await visitsStore(), { now: NOW });
  assert.deepEqual(r.countries, [
    { name: 'United States', share: 0.565, views: 13 },
    { name: 'Germany', share: 0.13, views: 3 },
    { name: 'United Kingdom', share: 0.087, views: 2 },
    { name: '', share: 0.043, views: 1 },
    { name: 'Australia', share: 0.043, views: 1 },
    { name: OTHER_COUNTRIES, share: 0.13, views: 3 },
  ]);
  assert.deepEqual(r.devices, [
    { name: 'desktop', share: 0.739, views: 17 },
    { name: 'mobile', share: 0.217, views: 5 },
    { name: 'tablet', share: 0.043, views: 1 },
  ]);
  const thursday = r.hours.grid[3];
  assert.deepEqual([thursday[3], thursday[9], thursday[10], thursday[14], thursday[15], thursday[16], thursday[20]], [1, 10, 3, 2, 2, 2, 3]);
  assert.equal(r.hours.grid.flat().reduce((s, n) => s + n, 0), 23);
  assert.deepEqual(r.hours.usual, [9, 20]);
  assert.deepEqual(r.hours.unusual, []);
  assert.equal(r.hours.days_recorded, 1);
  assert.equal(r.hours.caption, '', 'Too few visits to say when they come');
  assert.deepEqual(r.signup, [
    { name: '/pricing', path: '/pricing', views: 8 },
    { name: '/signup', path: '/signup', views: 2 },
    { name: '/welcome', path: '/welcome', views: 1 },
  ], 'A step counts its path with and without the trailing slash');
  assert.deepEqual((await insightsOverview(await visitsStore(), { now: NOW, steps: ['/docs/'] })).signup, [{ name: '/docs/', path: '/docs/', views: 4 }]);
});

test('insights overview: a few rows only, the earlier period once the totals reach it, and nothing counted', async () => {
  const s = await visitsStore();
  await views(s, 1, 'p=%2Fold-launch-post&d=d', Date.UTC(2026, 8, 1, 12));
  const r = await insightsOverview(s, { now: NOW });
  assert.deepEqual(r.compare, { from: '2026-09-22', to: '2026-10-21' });
  assert.equal(r.views, 23, 'Days before the period are not counted in it');
  for (let i = 0; i < 12; i++) await views(s, 1, `p=%2Fdocs%2Fpage-${i}&h=site-${i}.example.org&d=d`, at(18, 11));
  const more = await insightsOverview(s, { now: NOW });
  assert.equal(more.pages.length, 8);
  assert.equal(more.sources.length, 8);
  assert.equal((await insightsOverview(s, { now: NOW, days: 1 })).views, 0, 'Today only');

  const empty = await insightsOverview(await freshStore(), { now: NOW });
  assert.deepEqual(Object.keys(empty), INSIGHTS_KEYS);
  assert.deepEqual([empty.state, empty.measured, empty.visits, empty.since, empty.compare], ['unchecked', false, 0, 0, null]);
  assert.deepEqual(empty.countries, []);
  assert.deepEqual(empty.hours.usual, null);
  assert.equal(empty.hours.days_recorded, 0);
  assert.deepEqual(empty.signup.map((x) => x.views), [0, 0, 0]);
});

/* ------------------------------------------------------------------ Performance overview */

async function speedStore() {
  const s = await freshStore();
  const t = at(19, 12);
  await views(s, 7, 'p=%2F&d=d&k=home&l=2000&c=20&t=1200&e=img', t);
  await views(s, 1, 'p=%2F&d=d&k=home&l=5000&c=20&t=1200&e=text', t);
  await views(s, 2, 'p=%2Fdocs%2F&d=d&k=product&l=2000&i=100&c=20&t=300', t);
  await views(s, 2, 'p=%2Fdocs%2F&d=d&k=product&l=5000&i=100&c=20&t=300', t);
  await views(s, 2, 'p=%2Fsignup&d=m&k=cart&l=2000&i=100&t=300', t);
  await views(s, 2, 'p=%2Fpricing&d=m&k=page&l=2000&i=900&t=300', t);
  await views(s, 3, 'p=%2Fabout&d=d', t);
  return s;
}

test('performance overview: the shape the dashboard draws, at the free package level', async () => {
  const r = await performanceOverview(await speedStore(), { now: NOW, site: 'yourproduct.dev' });
  assert.deepEqual(Object.keys(r), PERFORMANCE_KEYS);
  assert.equal(r.section, 'performance');
  assert.equal(r.days, 30);
  assert.deepEqual(r.modules, { speed: { on: true, since: Date.UTC(2026, 10, 19) / 1000 }, edge: { mode: 'off', host: '' } });
  assert.deepEqual(r.slow, { owners: [], attributed: 0, unattributed: 0 });
  assert.deepEqual(r.cache, { mode: 'off', host: '', rule: false, waiting_pages: 0, last_clear: null, problem: null });
  assert.deepEqual(r.server, { caches: [], pagecache: false, offer: false, problem: null });
  assert.deepEqual([r.warning, r.pro_installed, r.measured, r.site, r.checked], [null, false, true, 'yourproduct.dev', NOW / 1000]);
});

test('performance overview: the big ring, pages passing Core Web Vitals (SpeedSummaryTest, OverviewPerformanceTest)', async () => {
  const r = await performanceOverview(await speedStore(), { now: NOW });
  assert.equal(r.visits, 16, 'Measured views only');
  assert.deepEqual(r.summary, { passed: 1, total: 4, attention: 0, risk: 2, unknown: 1 });
  assert.deepEqual(r.pages, [
    { name: '/', group: 'home', state: 'ok', views: 8, lcp: 'good', inp: '', cls: 'good' },
    { name: '/docs/', group: 'product', state: 'risk', views: 4, lcp: 'poor', inp: 'good', cls: 'good' },
    { name: '/pricing', group: 'page', state: 'risk', views: 2, lcp: 'good', inp: 'poor', cls: '' },
    { name: '/signup', group: 'cart', state: 'unknown', views: 2, lcp: 'good', inp: 'good', cls: '' },
  ], 'No interaction: judged on LCP and CLS; no CLS (Safari or Firefox): not assessed; a poor INP fails without CLS');
});

test('performance overview: one part per measure, one axis per kind of page measured', async () => {
  const r = await performanceOverview(await speedStore(), { now: NOW });
  const part = (id) => r.parts.find((p) => p.id === id);
  assert.deepEqual(r.parts.map((p) => p.id), ['server', 'lcp', 'inp', 'cls']);
  assert.deepEqual(part('lcp').axes.map((a) => [a.id, a.passed, a.total, a.state]), [['home', 1, 1, 'ok'], ['product', 0, 1, 'risk'], ['page', 1, 1, 'ok'], ['cart', 1, 1, 'ok']]);
  assert.deepEqual([part('lcp').passed, part('lcp').total, part('lcp').state], [3, 4, 'risk']);
  assert.deepEqual(part('inp').axes.map((a) => a.id), ['product', 'page', 'cart'], 'Kinds with no value are left out, not counted as passing');
  assert.deepEqual(part('cls').axes.map((a) => a.id), ['home', 'product']);
  assert.equal(part('server').state, 'attention');
  assert.deepEqual(part('server').axes[0], { id: 'home', passed: 0, total: 1, state: 'attention', before: {} });
});

test('performance overview: "What to do" from kinds whose 75th percentile is not good', async () => {
  const r = await performanceOverview(await speedStore(), { now: NOW });
  assert.deepEqual(r.fixes.map((f) => [f.id, f.area, f.state]), [['speed.lcp.product', 'lcp', 'risk'], ['speed.inp.page', 'inp', 'risk'], ['speed.ttfb.home', 'server', 'attention']]);
  assert.deepEqual(r.fixes[0].args, { kind: 'product', metric: 'lcp', p75: 4500, over: false, rating: 'poor', good: 2500, views: 4 });
  assert.deepEqual(r.fixes[0], { id: 'speed.lcp.product', area: 'lcp', state: 'risk', title: '', verdict: '', evidence: [], action: null, weight: 6000004, args: r.fixes[0].args, items: [] });
  assert.equal(r.open_count, 3);
  assert.deepEqual(r.areas.map((a) => a.id), ['lcp', 'inp', 'server']);
  assert.equal(r.state, 'risk');
});

test('performance overview: cart first, then products, then the home page, whatever their views; TTFB is never urgent', async () => {
  const s = await freshStore();
  const t = at(19, 12);
  await views(s, 5, 'p=%2F&d=d&k=home&t=1200', t);
  await views(s, 9, 'p=%2Fblog%2Fa&d=d&k=post&t=1200', t);
  await views(s, 1, 'p=%2Fdocs%2F&d=d&k=product&t=1200', t);
  await views(s, 1, 'p=%2Fsignup&d=d&k=cart&t=5000', t);
  const r = await performanceOverview(s, { now: NOW });
  assert.deepEqual(r.fixes.map((f) => [f.id, f.state]), [['speed.ttfb.cart', 'attention'], ['speed.ttfb.product', 'attention'], ['speed.ttfb.home', 'attention'], ['speed.ttfb.post', 'attention']]);
  assert.equal(r.parts.find((p) => p.id === 'server').axes.find((a) => a.id === 'cart').state, 'attention');
});

test('performance overview: nothing measured is unchecked, every part unknown', async () => {
  const s = await freshStore();
  await views(s, 2, 'p=%2F&d=d', at(19, 12));
  const r = await performanceOverview(s, { now: NOW });
  assert.deepEqual(Object.keys(r), PERFORMANCE_KEYS);
  assert.deepEqual([r.state, r.measured, r.visits, r.pages], ['unchecked', false, 0, []]);
  for (const p of r.parts) assert.deepEqual([p.passed, p.total, p.state], [0, 0, 'unknown'], p.id);
});

test('hours caption: the busy hours, weekdays or weekends when one leads', async () => {
  const grid = (fn) => Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => fn(d, h)));
  // Weekdays, 10 visits an hour from 8 am to 6 pm, 1 otherwise.
  assert.equal(hoursCaption(grid((d, h) => (d < 5 && h >= 8 && h < 18 ? 10 : 1))), 'Most visits come on weekdays, between 8 am and 6 pm UTC.');
  // Every day the same: no weekday line. A run across midnight.
  assert.equal(hoursCaption(grid((d, h) => (h >= 20 || h < 2 ? 12 : 1))), 'Most visits come between 8 pm and 2 am UTC.');
  assert.equal(hoursCaption(grid(() => 5)), 'Visits come at all hours.');
  assert.equal(hoursCaption(grid((d, h) => (d === 6 && h === 12 ? 99 : 0))), '', 'Fewer than 100 visits');
  assert.equal(hoursCaption(grid((d, h) => (d >= 5 && h >= 11 && h < 12 ? 100 : 0))), 'Most visits come on weekends, between 11 am and noon UTC.');
});

test('the dashboard reads sums from SQLite, the largest keys of each kind', async () => {
  const { openStore, SUM_KEYS } = await import('../src/site/store.js');
  const store = await freshStore();
  await store.add('2026-11-23', [['page', '/a', 3], ['page', '/b', 1], ['device', 'mobile', 2]]);
  await store.add('2026-11-24', [['page', '/a', 2], ['device', 'mobile', 1]]);
  assert.deepEqual((await store.sums('2026-11-23', '2026-11-24', ['page', 'device'])).map((r) => ({ ...r })), [{ kind: 'device', key: 'mobile', n: 3 }, { kind: 'page', key: '/a', n: 5 }, { kind: 'page', key: '/b', n: 1 }]);
  // 3 days of 1,700 new paths each (under the 2,000 a day cap): more keys than the dashboard reads.
  for (const [d, day] of ['2026-11-20', '2026-11-21', '2026-11-22'].entries()) {
    const rows = Array.from({ length: 1700 }, (_, i) => ['page', `/p${d * 1700 + i}`, d + i === 0 ? 9 : 1]);
    for (let i = 0; i < rows.length; i += 500) await store.add(day, rows.slice(i, i + 500));
  }
  assert.ok(3 * 1700 > SUM_KEYS);
  const pages = await store.sums('2026-11-20', '2026-11-24', ['page']);
  assert.equal(pages.length, SUM_KEYS);
  assert.ok(pages.some((r) => r.key === '/p0' && r.n === 9));
});

test('with a data file the sums run in a worker thread and match', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { openStore } = await import('../src/site/store.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-sums-'));
  const store = openStore(path.join(dir, 'data.sqlite'));
  await store.add('2026-11-23', [['page', '/a', 3], ['page', '/b', 1], ['device', 'mobile', 2]]);
  await store.add('2026-11-24', [['page', '/a', 2]]);
  const rows = (await store.sums('2026-11-23', '2026-11-24', ['page'])).map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ kind: 'page', key: '/a', n: 5 }, { kind: 'page', key: '/b', n: 1 }]);
});

/* ------------------------------------------------------------------ Insights Pages and Sources tabs */

// The keys of data.js insightsPages() and insightsSources(), without sampleChip, as the plugin's routes send them.
const PAGES_KEYS = ['from', 'to', 'days', 'compare', 'pages', 'views', 'exits', 'shown', 'capped', 'limit', 'rows', 'on', 'since', 'warning', 'waiting', 'site', 'checked'];
const SOURCES_KEYS = ['from', 'to', 'days', 'compare', 'sources', 'visits', 'kinds', 'shown', 'capped', 'limit', 'rows', 'on', 'since', 'warning', 'waiting', 'site', 'checked'];

test('pages tab: every page with views, exits and each day (PagesReportTest)', async () => {
  const r = await insightsPages(await visitsStore(), { now: NOW, days: 7, site: 'yourproduct.dev' });
  assert.deepEqual(Object.keys(r), PAGES_KEYS);
  assert.equal(r.from, '2026-11-14');
  assert.equal(r.compare, null, 'Nothing counted before the period');
  assert.equal(r.pages, 6);
  assert.equal(r.views, 23);
  assert.equal(r.shown, 6);
  assert.equal(r.capped, false);
  const pricing = r.rows.find((p) => p.path === '/pricing');
  assert.equal(pricing.views, 7);
  assert.equal(pricing.exits, 5, 'Sent 2 on to /signup/');
  assert.equal(pricing.change, null);
  assert.equal(pricing.new, false);
  assert.equal(pricing.title, '');
  assert.deepEqual(pricing.daily.views, [0, 0, 0, 0, 0, 7, 0]);
  assert.deepEqual(pricing.daily.exits, [0, 0, 0, 0, 0, 5, 0]);
  assert.equal(r.rows[0].path, '/', 'Most viewed first');
});

test('pages tab: change against the days before, new pages', async () => {
  const s = await visitsStore();
  await views(s, 3, 'p=%2Fpricing&d=d', at(7, 9));
  await views(s, 1, 'p=%2Fold&d=d', at(7, 9));
  const r = await insightsPages(s, { now: NOW, days: 7 });
  assert.deepEqual(r.compare, { from: '2026-11-07', to: '2026-11-13' });
  const pricing = r.rows.find((p) => p.path === '/pricing');
  assert.equal(pricing.previous, 3);
  assert.equal(pricing.change, 4);
  assert.equal(r.rows.find((p) => p.path === '/docs/').new, true);
  assert.equal(r.rows.some((p) => p.path === '/old'), false, 'Only pages viewed in the period');
});

test('sources tab: every source, direct as one row, internal views left out (SourcesReportTest)', async () => {
  const r = await insightsSources(await visitsStore(), { now: NOW, days: 7, site: 'yourproduct.dev' });
  assert.deepEqual(Object.keys(r), SOURCES_KEYS);
  const by = Object.fromEntries(r.rows.map((x) => [`${x.kind}|${x.name}`, x]));
  assert.equal(by['search|google.com'].visits, 6);
  assert.equal(by['search|google.com'].title, 'Google');
  assert.equal(by['ai|chatgpt.com'].title, 'ChatGPT');
  assert.equal(by['social|news.ycombinator.com'].title, 'Hacker News');
  assert.equal(by['campaign|newsletter'].title, '', 'Campaigns are shown as counted');
  assert.equal(by['other|github.com'].title, '');
  assert.equal(by['direct|'].visits, 4);
  assert.equal(r.rows.some((x) => x.kind === 'internal'), false);
  assert.equal(r.visits, 16, 'Arrivals only: 7 internal views are not visits');
  assert.equal(by['search|google.com'].share, 0.375);
  assert.deepEqual(by['search|google.com'].daily, [0, 0, 0, 0, 0, 6, 0]);
  assert.deepEqual(r.kinds.map((k) => k.kind), ['search', 'ai', 'social', 'campaign', 'other', 'direct']);
  assert.deepEqual(r.kinds.find((k) => k.kind === 'ai'), { kind: 'ai', sources: 2, visits: 3 });
  assert.equal(r.rows[0].name, 'google.com', 'Most visits first');
});

test('sources tab: change against the days before', async () => {
  const s = await visitsStore();
  await views(s, 2, 'p=%2F&h=www.google.com&d=d', at(7, 9));
  const r = await insightsSources(s, { now: NOW, days: 7 });
  const by = Object.fromEntries(r.rows.map((x) => [`${x.kind}|${x.name}`, x]));
  assert.equal(by['search|google.com'].change, 4);
  assert.equal(by['ai|chatgpt.com'].new, true);
  assert.equal(sourceTitle('campaign', 'google.com'), '');
});

/* ------------------------------------------------------------------ Performance > Deep dives */

test('speed by kind of page: judged pages by worst measure, page views as width, pages left out', async () => {
  const r = await performanceKinds(await speedStore(), { now: NOW, site: 'yourproduct.dev' });
  assert.deepEqual(Object.keys(r), ['from', 'to', 'days', 'parts', 'left', 'load', 'server', 'warning', 'site', 'checked']);
  assert.deepEqual(r.parts, [
    { id: 'home', total: 8, axes: [{ id: '/', state: 'ok' }] },
    { id: 'product', total: 4, axes: [{ id: '/docs/', state: 'risk' }] },
    { id: 'page', total: 2, axes: [{ id: '/pricing', state: 'risk' }] },
  ]);
  assert.equal(r.left, 1, '/signup has no CLS yet');
  assert.deepEqual((await performanceKinds(await freshStore(), { now: NOW })).parts, []);
});

test('performance overview: what slows your pages, from the slow scripts each view named', async () => {
  const store = await freshStore();
  const speed = 'p=%2Fpricing&d=d&k=page&l=2400&i=300&c=20&t=300';
  const enc = (pairs) => pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  await views(store, 3, speed + '&' + enc([['a', '1'], ['s[]', '180 /assets/vendor-b81c07.js'], ['s[]', '40 //js.stripe.com'], ['s[]', '12 inline'], ['x[]', '90 //js.stripe.com']]), at(19, 10));
  await views(store, 1, speed + '&' + enc([['a', '1'], ['s[]', '200 /assets/vendor-b81c07.js'], ['s[]', '30 /admin/vendor-b81c07.js']]), at(19, 11));
  await views(store, 2, speed + '&' + enc([['a', '0']]), at(19, 12));
  const r = await performanceOverview(store, { now: NOW });
  assert.deepEqual(r.slow, {
    owners: [
      { name: '/assets/vendor-b81c07.js', ms: 185, inp: 0, views: 4, hot: true },
      { name: 'js.stripe.com', ms: 40, inp: 3, views: 3, hot: false },
      { name: 'Code in the page', ms: 12, inp: 0, views: 3, hot: false },
      { name: '/admin/vendor-b81c07.js', ms: 30, inp: 0, views: 1, hot: false },
    ],
    attributed: 4,
    unattributed: 2,
  }, 'Most total time first; two files with one name keep their paths');
  await views(store, 1, speed + '&' + enc([['a', '1'], ['s[]', '9 /assets/index-4f2a91.js']]), at(19, 13));
  assert.equal((await performanceOverview(store, { now: NOW })).slow.owners.find((o) => o.views === 1 && o.ms === 9).name, 'index-4f2a91.js', 'A file name alone when it is the only one');
});

test('deep dives: load time by file for each kind of page, and server response for pages and data calls', async () => {
  const store = await freshStore();
  const enc = (pairs) => pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  const speed = (p, k, l, t) => `p=${encodeURIComponent(p)}&d=d&k=${k}&l=${l}&i=100&c=10&t=${t}`;
  await views(store, 2, speed('/', 'home', 2000, 300) + '&' + enc([['a', '1'], ['f[]', '900 /assets/vendor-b81c07.js'], ['f[]', '600 //fonts.gstatic.com'], ['f[]', '200 html'], ['q[]', '1000 2 //yourproject.supabase.co/rest/v1/plans']]), at(19, 10));
  await views(store, 2, speed('/', 'home', 3000, 500) + '&' + enc([['a', '0'], ['f[]', '1300 /assets/vendor-b81c07.js'], ['f[]', '300 /api/me'], ['q[]', '300 1 /api/me']]), at(19, 11));
  await views(store, 1, speed('/docs/', 'product', 1500, 900), at(19, 12));
  const r = await performanceKinds(store, { now: NOW, site: 'yourproduct.dev' });
  assert.deepEqual(r.load, {
    requests: 4,
    kinds: [{ kind: 'home', ms: 2500, requests: 4, owners: [
      { name: 'vendor-b81c07.js', note: '', ms: 1100, share: 0.44, hot: true },
      { name: 'fonts.gstatic.com', note: '', ms: 300, share: 0.12, hot: false },
      { name: '/api/me', note: '', ms: 150, share: 0.06, hot: false },
      { name: 'yourproduct.dev', note: 'HTML', ms: 100, share: 0.04, hot: false },
    ] }],
  }, 'Averages per measured view; the docs view sent no files, so its kind is left out');
  assert.deepEqual(r.server, { kinds: [
    { kind: 'pages', label: 'Pages', ms: 500, requests: 5, rows: [{ name: '/docs/', ms: 900 }, { name: '/', ms: 400 }] },
    { kind: 'data', label: 'Data calls', ms: 433, requests: 6, rows: [{ name: '/rest/v1/plans', note: 'yourproject.supabase.co', ms: 500 }, { name: '/api/me', ms: 300 }] },
  ] }, 'The most total time, slowest first; calls elsewhere show their host as a note');
  const none = await performanceKinds(await freshStore(), { now: NOW });
  assert.deepEqual([none.load, none.server], [{ requests: 0, kinds: [] }, { kinds: [] }]);
});

test('performance overview: What to do lists scripts that add 50 ms or more per view, at most three', async () => {
  const store = await freshStore();
  const speed = 'p=%2Fpricing&d=d&k=page&l=1200&i=100&c=10&t=200';
  const enc = (pairs) => pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  await views(store, 3, speed + '&' + enc([['a', '1'], ['s[]', '300 /assets/vendor-b81c07.js'], ['s[]', '120 //js.stripe.com'], ['s[]', '90 /assets/index-4f2a91.js'], ['s[]', '60 //challenges.cloudflare.com'], ['s[]', '40 inline']]), at(19, 10));
  const r = await performanceOverview(store, { now: NOW });
  const scripts = r.areas.flatMap((a) => a.checks).filter((c) => c.id.startsWith('speed.script.'));
  assert.deepEqual(scripts.map((c) => [c.id, c.area, c.state, c.args]), [
    ['speed.script.vendor-b81c07.js', 'inp', 'attention', { name: 'vendor-b81c07.js', ms: 300, views: 3, file: '' }],
    ['speed.script.js.stripe.com', 'inp', 'attention', { name: 'js.stripe.com', ms: 120, views: 3, file: '' }],
    ['speed.script.index-4f2a91.js', 'inp', 'attention', { name: 'index-4f2a91.js', ms: 90, views: 3, file: '' }],
  ]);
  assert.equal(r.state, 'attention');
  assert.equal(r.open_count, 3);
});

test('the daily limit note: on every report whose period has a day that reached the limit, worded for one day, today, or several', async () => {
  const now = Date.UTC(2026, 10, 25, 12, 0, 0);
  const store = await freshStore();
  for (const [name, report] of [['insights', insightsOverview], ['pages', insightsPages], ['sources', insightsSources], ['performance', performanceOverview], ['kinds', performanceKinds]]) {
    assert.equal((await report(store, { days: 30, now })).warning, null, `${name}: no note without such a day`);
  }
  await store.add('2026-11-24', [['cap', '10000', 2]]);
  const one = `On Nov 24, your site reached its daily limit of 10,000 counted views. Later views that day aren't counted. You can raise the limit in your route file.`;
  for (const [name, report] of [['insights', insightsOverview], ['pages', insightsPages], ['sources', insightsSources], ['performance', performanceOverview], ['kinds', performanceKinds]]) {
    assert.deepEqual((await report(store, { days: 30, now })).warning, { code: 'daily_limit', message: one }, name);
  }
  assert.equal((await insightsOverview(store, { days: 7, now: Date.UTC(2026, 11, 10) })).warning, null, 'A period without the day: no note');
  const fresh = await freshStore();
  await fresh.add('2026-11-25', [['cap', '10000', 1]]);
  assert.equal((await limitWarning(fresh, '2026-10-27', '2026-11-25', now)).message, 'Today, your site reached its daily limit of 10,000 counted views. Counting starts again at midnight UTC. You can raise the limit in your route file.');
  await fresh.add('2026-11-18', [['cap', '10000', 1]]);
  await fresh.add('2026-11-21', [['cap', '10000', 1]]);
  assert.equal((await limitWarning(fresh, '2026-10-27', '2026-11-25', now)).message, "Your site reached its daily limit of 10,000 counted views on Nov 18, Nov 21 and Nov 25. Later views on those days aren't counted. You can raise the limit in your route file.");
  await fresh.add('2026-11-20', [['cap', '20000', 1]]);
  assert.match((await limitWarning(fresh, '2026-10-27', '2026-11-25', now)).message, /^Your site reached its daily limit on Nov 18, Nov 20, Nov 21 and Nov 25\./, 'Different limits: no number');
});
