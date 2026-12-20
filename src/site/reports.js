// The dashboard's Insights and Performance overviews, and the Insights Pages and Sources tabs, from the day totals
// collect.js writes. Each is in the shape the WordPress plugin's REST routes return (goose-tools/includes/src/Admin/
// Overviews.php, InsightsPages.php, InsightsSources.php), so the plugin's React apps draw it as they are (InsightsApp,
// PerformanceApp, InsightsPagesApp, InsightsSourcesApp), as in the approved mockup (check/design/build/data.js, level 2).
//
// Ports, with the same rules and limits:
// - Insights/Exits.php, Summary.php, PagesReport.php (the earlier period to compare with) and Overview/Visits.php;
// - Insights/PagesReport.php and SourcesReport.php, with Admin/InsightsPages.php and InsightsSources.php, for the tabs;
// - Speed/Metrics.php (75th percentile, verdicts), Summary.php and Overview/Performance.php;
// - Signals/ActivityPattern.php for the weekday and hour grid;
// - Overview/Shape.php and Report/Check.php for parts, axes and "What to do".
//
// What the package has no source for, and what it reports instead:
// - modules: on from the first day anything was counted (the package counts once its route is in place);
// - warning and waiting: null and false (no buffer folder, no merge job);
// - pro: null (the Pro Edition's panel);
// - slow: from the page script's slow scripts (collect.js attribution), as goose-tools-pro Speed/Report.php and
//   Overview/Performance.php slow() shape it. Each script on this site is its own row; each other site is one row;
//   code in the page itself is one row;
// - cache and server: the edge cache off and no caches found (the plugin's Cloudflare and server cache modules);
// - countries: names in English, the top five and "Other countries", as the approved mockup shows them;
// - days and hours are UTC (the plugin uses the site's time zone from WordPress settings).
import { CORE, EDGES, METRICS, PAGE_KINDS, RATINGS, THRESHOLDS, rate } from './collect.js';
import { KINDS } from './source.js';
import { shiftDay, today, CAP } from './limits.js';

/** Kinds each overview sums (store.sums); hours are read by day (rowsOf). */
const INSIGHTS_KINDS = ['page', 'continued', 'source', 'country', 'device'];
const SPEED_KINDS = ['speed', 'speed.element', 'speed.hist', ...METRICS.flatMap((m) => RATINGS.map((r) => `speed.${m}.${r}`))];
const SLOW_KINDS = ['speed.named', 'script.ms', 'script.views', 'script.inp'];
const DEEP_KINDS = ['load.lcp', 'load.n', 'load.ms', 'ttfb.ms', 'ttfb.n', 'call.ms', 'call.n'];

/** Default sign-up steps: pricing, sign-up, and the page after sign-up (spec/standalone.md section 4). */
export const STEPS = ['/pricing', '/signup', '/welcome'];

/** Visits in the period before the caption says anything. */
export const CAPTION_MIN = 100;

/** @param {number} h 0 to 24 */
const clock = (h) => {
  h %= 24;
  return h === 0 ? 'midnight' : h === 12 ? 'noon' : h < 12 ? `${h} am` : `${h - 12} pm`;
};

/**
 * Caption under "When visits come", wording and rule approved by the owner 2026-11-24 (from the approved mockup: "Most visits come on weekdays, between 8 am and 6 pm."): the
 * busy hours, when they hold more than half the visits, and weekdays or weekends when one gets at least 1.5 times the
 * visits per day of the other. Hours are UTC, so the caption says so. '' with fewer than CAPTION_MIN visits.
 * @param {number[][]} grid hourGrid(), Monday first.
 */
export function hoursCaption(grid) {
  const byHour = Array(24).fill(0);
  let weekday = 0;
  let weekend = 0;
  grid.forEach((row, d) => row.forEach((n, h) => {
    byHour[h] += n;
    if (d < 5) weekday += n;
    else weekend += n;
  }));
  const total = weekday + weekend;
  if (total < CAPTION_MIN) return '';
  // Busy hours get more than an even share. The caption's hours run from the first busy hour to the last, around the
  // longest stretch of quiet ones (it may cross midnight).
  const busy = byHour.map((n) => n > total / 24);
  let gap = { start: 0, len: 0 };
  for (let start = 0; start < 24; start++) {
    if (busy[start] || busy[(start + 23) % 24] === false) continue; // a quiet stretch starts after a busy hour
    let len = 0;
    while (len < 24 && !busy[(start + len) % 24]) len++;
    if (len > gap.len) gap = { start, len };
  }
  const start = (gap.start + gap.len) % 24;
  const len = 24 - gap.len;
  let n = 0;
  for (let i = 0; i < len; i++) n += byHour[(start + i) % 24];
  const days = weekday / 5 >= 1.5 * (weekend / 2) ? ' on weekdays' : weekend / 2 >= 1.5 * (weekday / 5) ? ' on weekends' : '';
  if (len >= 20 || n <= total / 2) return `Visits come at all hours${days}.`;
  return `Most visits come${days ? days + ',' : ''} between ${clock(start)} and ${clock(start + len)} UTC.`;
}

/** Name of the row that sums the countries past the top five (approved mockup). */
export const OTHER_COUNTRIES = 'Other countries';

/** Rows per overview list (Overview\Visits::ROWS). */
const ROWS = 8;
/** Countries named before "Other countries". */
const COUNTRIES = 5;
/** Days of hour totals the usual hours come from (Wp\Activity::HISTORY_DAYS). */
export const HISTORY_DAYS = 90;
/** Visits on record before usual hours are given (Signals\ActivityPattern::MIN_HISTORY). */
export const MIN_HISTORY = 20;
/** Pages drawn in the page map (Overview\Performance::PAGES). */
const MAP_PAGES = 400;
/** "What slows your pages": at most 8 scripts; 50 ms or more of script time per view is marked (Performance.php SLOW_MS). */
const SLOW_ROWS = 8;
const SLOW_MS = 50;
/** "Load time by file": 5 files per kind of page; 500 ms or more is marked. "Server response by page": 6 rows. */
const LOAD_ROWS = 5;
const LOAD_HOT_MS = 500;
const SERVER_ROWS = 6;
/** Source kinds that are arrivals, in the order the screen shows them (Overview\Visits::ARRIVALS). */
const ARRIVALS = ['search', 'ai', 'social', 'campaign', 'other', 'direct'];
/** Parts measured by Speed check: part => measure (Overview\Performance::MEASURES). */
const MEASURES = { server: 'ttfb', lcp: 'lcp', inp: 'inp', cls: 'cls' };
/** "What to do" order within one state (Overview\Performance::RANK). */
const RANK = { money: 7000000, product: 6000000, home: 5000000, pages: 4000000, scripts: 3000000 };
/** State order (Report\Check::ORDER). */
const ORDER = { risk: 3, attention: 2, unknown: 1, ok: 0 };
/** Checks listed in "What to do" (Overview\Shape::FIX_LIST). */
const FIX_LIST = 5;

/* ------------------------------------------------------------------ Helpers */

/** PHP's round( x, 3 ): to 15 significant digits first, so 0.1235 is 0.124 as in the plugin. */
const round3 = (x) => Math.round(Number((x * 1000).toPrecision(15))) / 1000;
/** PHP's strcmp() order for ASCII keys. */
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * First and last day of the last `days` days, today included, and the number of days (Insights\Days::range()).
 * @param {number} now
 * @param {number} days
 * @returns {[string, string, number]}
 */
function period(now, days) {
  const n = Math.max(1, Math.floor(Number(days)) || 1);
  const to = today(now);
  return [shiftDay(to, -(n - 1)), to, n];
}

/**
 * The note shown above a report when the daily limit on counted views was reached on a day in the period
 * (spec/standalone-database.md section 5): the shared Messages line, as `warning`. Null without such a day.
 * @param {{rows: (kind: string, from: string, to: string) => any}} store
 * @param {string} from
 * @param {string} to
 * @param {number} now
 */
export async function limitWarning(store, from, to, now) {
  if (typeof store.rows !== 'function') return null;
  /** @type {Map<string, number>} */
  const byDay = new Map();
  for (const r of await store.rows(CAP, from, to)) byDay.set(r.day, Math.max(byDay.get(r.day) ?? 0, Number(r.key) || 0));
  if (!byDay.size) return null;
  const days = [...byDay.keys()].sort();
  const limits = new Set(byDay.values());
  const limit = limits.size === 1 ? ` of ${[...limits][0].toLocaleString('en-US')} counted views` : '';
  const name = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const raise = 'You can raise the limit in your route file.';
  if (days.length === 1 && days[0] === today(now)) return { code: 'daily_limit', message: `Today, your site reached its daily limit${limit}. Counting starts again at midnight UTC. ${raise}` };
  if (days.length === 1) return { code: 'daily_limit', message: `On ${name(days[0])}, your site reached its daily limit${limit}. Later views that day aren't counted. ${raise}` };
  const list = days.length === 2 ? `${name(days[0])} and ${name(days[1])}` : `${days.slice(0, -1).map(name).join(', ')} and ${name(days.at(-1))}`;
  return { code: 'daily_limit', message: `Your site reached its daily limit${limit} on ${list}. Later views on those days aren't counted. ${raise}` };
}

/**
 * First and last day of the period of the same length just before (Insights\PagesReport::previous()).
 * @param {string} from
 * @param {number} days
 */
export function previous(from, days) {
  return [shiftDay(from, -Math.max(1, days)), shiftDay(from, -1)];
}

/**
 * Totals summed over days, by kind then key.
 * @param {{kind: string, key: string, n: number}[]} rows
 */
function byKind(rows) {
  /** @type {Map<string, Map<string, number>>} */
  const out = new Map();
  for (const { kind, key, n } of rows) {
    let m = out.get(kind);
    if (!m) out.set(kind, (m = new Map()));
    m.set(key, (m.get(key) ?? 0) + n);
  }
  return out;
}

/** @param {Map<string, Map<string, number>>} t @param {string} kind */
const of = (t, kind) => t.get(kind) ?? new Map();

/**
 * Rows of one kind between two days.
 * @param {any} store
 * @param {string} kind
 * @param {string} from
 * @param {string} to
 * @returns {Promise<{day: string, key: string, n: number}[]>}
 */
async function rowsOf(store, kind, from, to) {
  return store.rows(kind, from, to);
}

/**
 * The first day any total is stored, or ''.
 * @param {any} store
 * @returns {Promise<string>}
 */
async function firstDay(store) {
  return store.firstDay();
}

/** Unix seconds at the start of a day (UTC). @param {string} day */
const dayStart = (day) => (day ? Date.parse(day + 'T00:00:00Z') / 1000 : 0);

/* ------------------------------------------------------------------ Shape (Overview/Shape.php, Report/Check.php) */

/**
 * @param {string} id
 * @param {number} passed
 * @param {number} total
 * @param {string} state
 */
function axis(id, passed, total, state) {
  return { id, passed: Math.max(0, passed), total: Math.max(0, total), state: state in ORDER ? state : 'unknown', before: {} };
}

/** @param {{state: string}[]} list */
function worst(list) {
  let w = 'ok';
  for (const c of list) if (ORDER[c.state] > ORDER[w]) w = c.state;
  return w;
}

/**
 * A part from its axes: passed and total summed, the worst state; without axes it is "unknown", never "ok".
 * @param {string} id
 * @param {ReturnType<typeof axis>[]} axes
 */
function part(id, axes) {
  return {
    id,
    axes,
    passed: axes.reduce((s, a) => s + a.passed, 0),
    total: axes.reduce((s, a) => s + a.total, 0),
    state: axes.length ? worst(axes) : 'unknown',
    before: {},
  };
}

/**
 * A finding for "What to do". The screen words it from its ID and args (assets/src/words.js).
 * @param {string} id
 * @param {string} area
 * @param {string} state
 * @param {object} args
 * @param {number} weight
 */
function finding(id, area, state, args, weight) {
  return { id, area, state: state in ORDER ? state : 'unknown', title: '', verdict: '', evidence: [], action: null, weight, args, items: [] };
}

/**
 * Areas, the top of the list, the count and the overall state.
 * @param {ReturnType<typeof finding>[]} findings
 * @param {boolean} measured
 */
function finish(findings, measured) {
  const open = [...findings].sort((a, b) => ORDER[b.state] - ORDER[a.state] || b.weight - a.weight);
  /** @type {Map<string, {id: string, checks: object[]}>} */
  const areas = new Map();
  for (const f of open) {
    if (!areas.has(f.area)) areas.set(f.area, { id: f.area, checks: [] });
    areas.get(f.area)?.checks.push(f);
  }
  const w = worst(findings);
  return {
    areas: [...areas.values()],
    fixes: open.slice(0, FIX_LIST),
    open_count: open.length,
    state: w === 'risk' || w === 'attention' ? w : measured ? 'good' : 'unchecked',
  };
}

/* ------------------------------------------------------------------ Insights (Insights/Exits.php, Summary.php) */

/**
 * Exits per page: views minus the views it sent on to another page of the site, never below 0. Most viewed first,
 * then by path. exit_rate is exits / views, three decimals.
 * @param {Map<string, number>} views
 * @param {Map<string, number>} continued
 */
export function exitPages(views, continued) {
  const out = [];
  for (const [p, v] of views) {
    if (v <= 0) continue;
    const c = Math.min(v, Math.max(0, continued.get(p) ?? 0));
    out.push({ path: p, views: v, continued: c, exits: v - c, exit_rate: round3((v - c) / v) });
  }
  return out.sort((a, b) => b.views - a.views || cmp(a.path, b.path));
}

/**
 * Key => views as rows with a share, most first, then by key.
 * @param {Map<string, number>} counts
 * @param {string} field
 * @param {number} limit
 */
function shareRows(counts, field, limit) {
  let total = 0;
  for (const n of counts.values()) total += n;
  const out = [...counts].map(([k, n]) => ({ [field]: k, views: n, share: total ? round3(n / total) : 0 }));
  out.sort((a, b) => b.views - a.views || cmp(a[field], b[field]));
  return out.slice(0, limit);
}

/**
 * The visitor insights report for a range of days (Insights\Summary::build()).
 * @param {{from: string, to: string, days: number, pages?: Map<string, [number, number]>, sources?: [string, string, number][], countries?: Map<string, number>, devices?: Map<string, number>}} data
 * @param {number} [limit]
 */
export function insightsSummary(data, limit = 25) {
  const views = new Map();
  const continued = new Map();
  for (const [p, [v, c]] of data.pages ?? new Map()) {
    views.set(p, v);
    continued.set(p, c);
  }
  const pages = exitPages(views, continued);
  /** @type {Record<string, number>} */
  const kinds = Object.fromEntries(KINDS.map((k) => [k, 0]));
  const sources = [];
  for (const [kind, name, n] of data.sources ?? []) {
    if (!(kind in kinds)) continue;
    kinds[kind] += n;
    if (name !== '') sources.push({ kind, name, views: n });
  }
  const sourceTotal = Object.values(kinds).reduce((s, n) => s + n, 0);
  sources.sort((a, b) => b.views - a.views || cmp(`${a.kind}|${a.name}`, `${b.kind}|${b.name}`));
  return {
    from: data.from,
    to: data.to,
    days: data.days,
    views: pages.reduce((s, p) => s + p.views, 0),
    exits: pages.reduce((s, p) => s + p.exits, 0),
    pages: pages.slice(0, limit),
    kinds: KINDS.map((kind) => ({ kind, views: kinds[kind], share: sourceTotal ? round3(kinds[kind] / sourceTotal) : 0 })),
    sources: sources.slice(0, limit),
    ai_minimum: kinds.ai,
    countries: shareRows(data.countries ?? new Map(), 'country', limit),
    devices: shareRows(data.devices ?? new Map(), 'device', limit),
  };
}

/**
 * A source key as stored ('kind|name') as [kind, name]. The key past the day's cap, '(other)', is an other site.
 * @param {string} key
 * @returns {[string, string]}
 */
function splitSource(key) {
  const i = key.indexOf('|');
  return i < 0 ? ['other', key] : [key.slice(0, i), key.slice(i + 1)];
}

const REGIONS = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();

/** A country's name in English, or its code when there is none (T1, Tor). '' stays '' (unknown). @param {string} code */
export function countryName(code) {
  if (!code) return '';
  try {
    return REGIONS?.of(code) || code;
  } catch {
    return code;
  }
}

/**
 * Countries as the dashboard shows them: the five with the most views by name, the rest as "Other countries".
 * Unknown stays a row with the name '', which the screen calls Unknown.
 * @param {Map<string, number>} counts
 */
function countryRows(counts) {
  const all = shareRows(counts, 'country', Infinity);
  const total = all.reduce((s, r) => s + r.views, 0);
  const share = (n) => (total ? round3(n / total) : 0);
  const keep = all.length > COUNTRIES + 1 ? all.slice(0, COUNTRIES) : all;
  const rows = keep.map((r) => ({ name: countryName(r.country), share: r.share, views: r.views }));
  if (keep.length < all.length) {
    const rest = all.slice(COUNTRIES).reduce((s, r) => s + r.views, 0);
    rows.push({ name: OTHER_COUNTRIES, share: share(rest), views: rest });
  }
  return rows;
}

/* ------------------------------------------------------------------ Hours (Signals/ActivityPattern.php) */

/**
 * Visits by weekday (Monday first) and hour, from hour totals.
 * @param {{day: string, key: string, n: number}[]} rows
 */
export function hourGrid(rows) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const { day, key, n } of rows) {
    const h = Number(key);
    if (!Number.isInteger(h) || h < 0 || h > 23) continue;
    const weekday = (new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7;
    grid[weekday][h] += n;
  }
  return grid;
}

/**
 * The usual hours of day: from the 5th to the 95th percentile of all visits on record by hour, or null when fewer
 * than MIN_HISTORY are on record (ActivityPattern::usual_hours(), from counts instead of a list of every hour).
 * @param {number[][]} grid
 * @returns {[number, number] | null}
 */
export function usualHours(grid) {
  const byHour = Array(24).fill(0);
  for (const row of grid) row.forEach((n, h) => (byHour[h] += n));
  const count = byHour.reduce((s, n) => s + n, 0);
  if (count < MIN_HISTORY) return null;
  const last = count - 1;
  const at = (i) => {
    let seen = 0;
    for (let h = 0; h < 24; h++) {
      seen += byHour[h];
      if (i < seen) return h;
    }
    return 23;
  };
  return [at(Math.floor(last * 0.05)), at(Math.ceil(last * 0.95))];
}

/* ------------------------------------------------------------------ Insights overview (Overview/Visits.php) */

/** A path without its trailing slash, so /pricing and /pricing/ are one step. @param {string} p */
const stepKey = (p) => (p.length > 1 ? p.replace(/\/+$/, '') || '/' : p);

/**
 * The Insights overview.
 * @param {any} store From openStore().
 * @param {{days?: number, now?: number, steps?: string[], site?: string}} [options] site: the site's name for the header.
 */
export async function insightsOverview(store, { days = 30, now = Date.now(), steps = STEPS, site = '' } = {}) {
  const [from, to, n] = period(now, days);
  const t = byKind(await store.sums(from, to, INSIGHTS_KINDS));
  const first = await firstDay(store);
  const [prevFrom, prevTo] = previous(from, n);
  const since = dayStart(first);

  const viewed = of(t, 'page');
  const continued = of(t, 'continued');
  /** @type {Map<string, [number, number]>} */
  const pages = new Map();
  for (const p of new Set([...viewed.keys(), ...continued.keys()])) pages.set(p, [viewed.get(p) ?? 0, continued.get(p) ?? 0]);
  const r = insightsSummary({
    from,
    to,
    days: n,
    pages,
    sources: [...of(t, 'source')].map(([key, v]) => [...splitSource(key), v]),
    countries: of(t, 'country'),
    devices: of(t, 'device'),
  });

  const byKindViews = Object.fromEntries(r.kinds.map((k) => [k.kind, k.views]));
  const arrivals = ARRIVALS.reduce((s, k) => s + (byKindViews[k] ?? 0), 0);
  const measured = r.views > 0;

  const history = await rowsOf(store, 'hour', shiftDay(to, -(HISTORY_DAYS - 1)), to);
  const grid = hourGrid(await rowsOf(store, 'hour', from, to));
  const hours = {
    grid,
    unusual: [],
    usual: usualHours(hourGrid(history)),
    days_recorded: new Set(history.map((h) => h.day)).size,
    caption: hoursCaption(grid),
  };

  return {
    from,
    to,
    days: n,
    compare: first && first <= prevFrom ? { from: prevFrom, to: prevTo } : null,
    on: true,
    since,
    warning: await limitWarning(store, from, to, now),
    waiting: false,
    site,
    checked: Math.floor(now / 1000),
    section: 'insights',
    modules: { insights: { on: true, since } },
    visits: arrivals,
    views: r.views,
    exits: r.exits,
    kinds: ARRIVALS.map((kind) => ({ kind, views: byKindViews[kind] ?? 0, share: arrivals ? round3((byKindViews[kind] ?? 0) / arrivals) : 0, minimum: kind === 'ai' })),
    ai_minimum: r.ai_minimum,
    pages: r.pages.slice(0, ROWS).map((p) => ({ path: p.path, views: p.views, exits: p.exits, exit_rate: p.exit_rate })),
    sources: r.sources.filter((s) => s.kind !== 'internal').slice(0, ROWS).map((s) => ({ kind: s.kind, name: s.name, views: s.views })),
    countries: countryRows(of(t, 'country')),
    devices: r.devices.slice(0, ROWS).map((d) => ({ name: d.device, share: d.share, views: d.views })),
    pro: null,
    parts: [],
    measured,
    ...finish([], measured),
    pro_installed: false,
    hours,
    signup: (Array.isArray(steps) ? steps : STEPS).filter((s) => typeof s === 'string').map((step) => {
      let v = 0;
      for (const [p, c] of viewed) if (stepKey(p) === stepKey(step)) v += c;
      return { name: step, path: step, views: v };
    }),
  };
}

/* ------------------------------------------------------------------ Pages and Sources tabs (PagesReport, SourcesReport) */

/** Most rows in the Pages and Sources tabs (Insights\PagesReport::LIMIT, SourcesReport::LIMIT). */
export const TAB_ROWS = 500;

/** Names people know: source name as counted => name shown (Insights\SourcesReport::TITLES). */
export const SOURCE_TITLES = {
  'google.com': 'Google', 'bing.com': 'Bing', 'duckduckgo.com': 'DuckDuckGo', 'search.yahoo.com': 'Yahoo', 'yandex.com': 'Yandex',
  'baidu.com': 'Baidu', 'ecosia.org': 'Ecosia', 'search.brave.com': 'Brave Search', 'startpage.com': 'Startpage', 'qwant.com': 'Qwant',
  'naver.com': 'Naver', 'seznam.cz': 'Seznam', 'chatgpt.com': 'ChatGPT', 'chat.openai.com': 'ChatGPT', 'perplexity.ai': 'Perplexity',
  'claude.ai': 'Claude', 'copilot.microsoft.com': 'Copilot', 'gemini.google.com': 'Gemini', 'facebook.com': 'Facebook',
  'messenger.com': 'Messenger', 'instagram.com': 'Instagram', 'threads.net': 'Threads', 'threads.com': 'Threads', 'x.com': 'X',
  'twitter.com': 'X', 't.co': 'X', 'linkedin.com': 'LinkedIn', 'lnkd.in': 'LinkedIn', 'reddit.com': 'Reddit', 'youtube.com': 'YouTube',
  'tiktok.com': 'TikTok', 'pinterest.com': 'Pinterest', 'bsky.app': 'Bluesky', 'news.ycombinator.com': 'Hacker News', 'quora.com': 'Quora',
  'tumblr.com': 'Tumblr', 'vk.com': 'VK', 'mastodon.social': 'Mastodon', 't.me': 'Telegram', 'discord.com': 'Discord', 'snapchat.com': 'Snapchat',
};

/** The name shown for a source: the name people know for a search engine, AI assistant or social network, else ''. @param {string} kind @param {string} name */
export function sourceTitle(kind, name) {
  return ['search', 'ai', 'social'].includes(kind) && Object.hasOwn(SOURCE_TITLES, name) ? SOURCE_TITLES[/** @type {keyof typeof SOURCE_TITLES} */ (name)] : '';
}

/** The days of a period, first day first. @param {string} from @param {number} days */
const datesOf = (from, days) => Array.from({ length: days }, (_, i) => shiftDay(from, i));

/**
 * Day totals of one kind for some keys, between two days.
 * @param {any} store
 * @param {string} kind
 * @param {string} from
 * @param {string} to
 * @param {string[]} keys
 * @returns {Promise<{day: string, key: string, n: number}[]>}
 */
async function keyDays(store, kind, from, to, keys) {
  if (!keys.length) return [];
  return store.daily(from, to, kind, keys);
}

/** The earlier period to compare with, or null when the totals do not reach back to its first day. @param {string} first @param {string} from @param {number} n */
function compareWith(first, from, n) {
  const [prevFrom, prevTo] = previous(from, n);
  return first && first <= prevFrom ? { from: prevFrom, to: prevTo } : null;
}

/** What both tabs add to their report (Admin\InsightsPages::read(), InsightsSources::read()). @param {string} first @param {number} now @param {string} site */
const tabHeader = (first, now, site) => ({ on: true, since: dayStart(first), warning: null, waiting: false, site, checked: Math.floor(now / 1000) });

/**
 * Insights > Pages: every page viewed in the period, with its change against the period before, exits and the views
 * and exits of each day (Insights\PagesReport::build(), Admin\InsightsPages::read()). Pages have no title here: the
 * package counts paths only, so the screen shows the path.
 * @param {any} store From openStore().
 * @param {{days?: number, now?: number, site?: string}} [options]
 */
export async function insightsPages(store, { days = 30, now = Date.now(), site = '' } = {}) {
  const [from, to, n] = period(now, days);
  const [prevFrom, prevTo] = previous(from, n);
  const t = byKind(await store.sums(from, to, ['page', 'continued']));
  const before = of(byKind(await store.sums(prevFrom, prevTo, ['page'])), 'page');
  const first = await firstDay(store);
  const compare = compareWith(first, from, n);
  const all = exitPages(of(t, 'page'), of(t, 'continued'));
  const kept = all.slice(0, TAB_ROWS);
  const keys = kept.map((p) => p.path);

  const index = new Map(datesOf(from, n).map((d, i) => [d, i]));
  /** @type {Map<string, [number[], number[]]>} views and continued, one number per day */
  const series = new Map(keys.map((k) => [k, [Array(n).fill(0), Array(n).fill(0)]]));
  for (const [kind, slot] of /** @type {[string, 0 | 1][]} */ ([['page', 0], ['continued', 1]])) {
    for (const r of await keyDays(store, kind, from, to, keys)) {
      const i = index.get(r.day);
      const s = series.get(r.key);
      if (i !== undefined && s) s[slot][i] += Math.max(0, r.n);
    }
  }

  const rows = kept.map((p) => {
    const was = compare ? Math.max(0, before.get(p.path) ?? 0) : null;
    const [v, c] = /** @type {[number[], number[]]} */ (series.get(p.path));
    return {
      ...p,
      title: '',
      previous: was,
      change: was === null ? null : p.views - was,
      new: was === 0,
      // A day's exits are its views minus what it sent on, never below 0 (continued can belong to the day before).
      daily: { views: v, exits: v.map((x, i) => Math.max(0, x - c[i])) },
    };
  });

  return {
    from,
    to,
    days: n,
    compare,
    pages: all.length,
    views: all.reduce((s, p) => s + p.views, 0),
    exits: all.reduce((s, p) => s + p.exits, 0),
    shown: rows.length,
    capped: all.length > TAB_ROWS,
    limit: TAB_ROWS,
    rows,
    ...tabHeader(first, now, site),
    warning: await limitWarning(store, from, to, now),
  };
}

/** A stored source key's row key: direct has no name. @param {string} key */
function sourceKey(key) {
  const [kind, name] = splitSource(key);
  return `${kind}|${kind === 'direct' ? '' : name}`;
}

/**
 * Sources summed per kind and name, internal views and unknown kinds left out, the most visits first, then in the
 * order of kinds, then by name (Insights\SourcesReport::rows()).
 * @param {Map<string, number>} counts Stored key ('kind|name') => views.
 */
function sourceRows(counts) {
  /** @type {Map<string, {kind: string, name: string, visits: number}>} */
  const sum = new Map();
  for (const [key, v] of counts) {
    const [kind, raw] = splitSource(key);
    if (!ARRIVALS.includes(kind)) continue;
    const name = kind === 'direct' ? '' : raw;
    const r = sum.get(`${kind}|${name}`) ?? { kind, name, visits: 0 };
    r.visits += Math.max(0, v);
    sum.set(`${kind}|${name}`, r);
  }
  return [...sum.values()].filter((r) => r.visits > 0).sort((a, b) => b.visits - a.visits || ARRIVALS.indexOf(a.kind) - ARRIVALS.indexOf(b.kind) || cmp(a.name, b.name));
}

/**
 * Insights > Sources: every source that sent visits in the period, with its share of all visits, its change against
 * the period before and its visits each day (Insights\SourcesReport::build(), Admin\InsightsSources::read()).
 * @param {any} store From openStore().
 * @param {{days?: number, now?: number, site?: string}} [options]
 */
export async function insightsSources(store, { days = 30, now = Date.now(), site = '' } = {}) {
  const [from, to, n] = period(now, days);
  const [prevFrom, prevTo] = previous(from, n);
  const counted = of(byKind(await store.sums(from, to, ['source'])), 'source');
  const all = sourceRows(counted);
  const total = all.reduce((s, r) => s + r.visits, 0);
  const first = await firstDay(store);
  const compare = compareWith(first, from, n);
  const before = new Map(sourceRows(of(byKind(await store.sums(prevFrom, prevTo, ['source'])), 'source')).map((r) => [`${r.kind}|${r.name}`, r.visits]));
  const kept = all.slice(0, TAB_ROWS);

  const index = new Map(datesOf(from, n).map((d, i) => [d, i]));
  /** @type {Map<string, number[]>} */
  const series = new Map(kept.map((r) => [`${r.kind}|${r.name}`, Array(n).fill(0)]));
  // The stored keys behind the kept rows.
  const stored = [...counted.keys()].filter((key) => series.has(sourceKey(key)));
  for (const r of await keyDays(store, 'source', from, to, stored)) {
    const s = series.get(sourceKey(r.key));
    const i = index.get(r.day);
    if (s && i !== undefined) s[i] += Math.max(0, r.n);
  }

  const kinds = ARRIVALS.map((kind) => {
    const list = all.filter((r) => r.kind === kind);
    return { kind, sources: list.length, visits: list.reduce((s, r) => s + r.visits, 0) };
  });
  const rows = kept.map((r) => {
    const key = `${r.kind}|${r.name}`;
    const was = compare ? (before.get(key) ?? 0) : null;
    return {
      kind: r.kind,
      name: r.name,
      title: sourceTitle(r.kind, r.name),
      visits: r.visits,
      share: total ? round3(r.visits / total) : 0,
      previous: was,
      change: was === null ? null : r.visits - was,
      new: was === 0,
      daily: series.get(key),
    };
  });

  return {
    from,
    to,
    days: n,
    compare,
    sources: all.length,
    visits: total,
    kinds,
    shown: rows.length,
    capped: all.length > TAB_ROWS,
    limit: TAB_ROWS,
    rows,
    ...tabHeader(first, now, site),
    warning: await limitWarning(store, from, to, now),
  };
}

/* ------------------------------------------------------------------ Speed (Speed/Metrics.php, Summary.php) */

/**
 * Rating of the 75th percentile, exactly, from good, needs improvement and poor counts: good when at least 75% of the
 * values are good, needs improvement when at least 75% are good or need improvement. '' without values.
 * @param {number} good
 * @param {number} ni
 * @param {number} poor
 */
export function verdict(good, ni, poor) {
  const n = good + ni + poor;
  if (n <= 0) return '';
  if (4 * good >= 3 * n) return 'good';
  return 4 * (good + ni) >= 3 * n ? 'ni' : 'poor';
}

/**
 * The 75th percentile (nearest rank) from bucket counts, interpolated linearly inside its bucket. over: the value
 * lies in the last, open bucket and is reported as its lower edge. Null without values.
 * @param {string} metric
 * @param {Map<number, number> | Record<number, number>} buckets
 * @returns {{value: number, over: boolean, views: number} | null}
 */
export function p75(metric, buckets) {
  const edges = EDGES[metric];
  const last = edges.length;
  /** @type {Map<number, number>} */
  const clean = new Map();
  let n = 0;
  for (const [k, views] of buckets instanceof Map ? buckets : Object.entries(buckets)) {
    const b = Number(k);
    if (!Number.isInteger(b) || b < 0 || b > last || views <= 0) continue;
    clean.set(b, (clean.get(b) ?? 0) + views);
    n += views;
  }
  if (n === 0) return null;
  const rank = Math.ceil(0.75 * n);
  let before = 0;
  for (const b of [...clean.keys()].sort((x, y) => x - y)) {
    const views = /** @type {number} */ (clean.get(b));
    if (before + views >= rank) {
      if (b === last) return { value: edges[last - 1], over: true, views: n };
      const lo = b === 0 ? 0 : edges[b - 1];
      const hi = edges[b];
      return { value: Math.round(lo + ((hi - lo) * (rank - before)) / views), over: false, views: n };
    }
    before += views;
  }
  return null;
}

/**
 * Core Web Vitals status of a page from its verdicts: fail when one of the three needs improvement or is poor, pass
 * when LCP and CLS are good (INP needs an interaction), else unknown ("not assessed").
 * @param {Record<string, string>} v
 */
export function status(v) {
  for (const m of CORE) if (v[m] === 'ni' || v[m] === 'poor') return 'fail';
  return v.lcp === 'good' && v.cls === 'good' ? 'pass' : 'unknown';
}

/**
 * The Speed check report for a range of days (Speed\Summary::build()).
 * @param {{from: string, to: string, days: number, pages: Map<string, {kind: string, counts: Record<string, number>}>, kinds: Map<string, {views: number, img: number, text: number, video: number}>, hist: Map<string, Map<string, Map<number, number>>>}} data
 * @param {number} [limit]
 */
export function speedSummary(data, limit = 25) {
  const pages = [];
  const tally = { pass: 0, fail: 0, unknown: 0 };
  for (const [p, { kind, counts: c }] of data.pages) {
    /** @type {Record<string, string>} */
    const v = {};
    for (const m of METRICS) v[m] = verdict(c[`${m}_good`] ?? 0, c[`${m}_ni`] ?? 0, c[`${m}_poor`] ?? 0);
    const s = status(v);
    tally[s]++;
    pages.push({ path: p, kind, views: c.views ?? 0, status: s, lcp: v.lcp, inp: v.inp, cls: v.cls, ttfb: v.ttfb });
  }
  pages.sort((a, b) => b.views - a.views || cmp(a.path, b.path));
  const kinds = [];
  let views = 0;
  for (const kind of PAGE_KINDS) {
    const k = data.kinds.get(kind);
    if (!k || !k.views) continue;
    views += k.views;
    /** @type {Record<string, object | null>} */
    const metrics = {};
    for (const m of METRICS) {
      const p = p75(m, data.hist.get(kind)?.get(m) ?? new Map());
      metrics[m] = p === null ? null : { p75: p.value, over: p.over, views: p.views, rating: rate(m, p.over ? p.value + 1 : p.value) };
    }
    kinds.push({ kind, views: k.views, metrics, lcp_elements: { img: k.img, text: k.text, video: k.video } });
  }
  return {
    from: data.from,
    to: data.to,
    days: data.days,
    views,
    passing: { pages: pages.length, pass: tally.pass, fail: tally.fail, not_assessed: tally.unknown },
    pages: pages.slice(0, limit),
    kinds,
  };
}

/**
 * Speed totals of a period in speedSummary()'s input shape. A page's kind is the one most of its views had. Ratings of
 * a path with no measured views that period (past the day's cap of keys) are left out.
 * @param {Map<string, Map<string, number>>} t
 */
function speedData(t) {
  /** @type {Map<string, Map<string, number>>} */
  const kindsOf = new Map();
  /** @type {Map<string, {views: number, img: number, text: number, video: number}>} */
  const kinds = new Map();
  for (const [key, n] of of(t, 'speed')) {
    const i = key.indexOf('|');
    const [kind, p] = i < 0 ? ['other', key] : [key.slice(0, i), key.slice(i + 1)];
    if (!PAGE_KINDS.includes(kind)) continue;
    if (!kindsOf.has(p)) kindsOf.set(p, new Map());
    const m = /** @type {Map<string, number>} */ (kindsOf.get(p));
    m.set(kind, (m.get(kind) ?? 0) + n);
    if (!kinds.has(kind)) kinds.set(kind, { views: 0, img: 0, text: 0, video: 0 });
    /** @type {any} */ (kinds.get(kind)).views += n;
  }
  for (const [key, n] of of(t, 'speed.element')) {
    const [kind, e] = key.split('|');
    const k = kinds.get(kind);
    if (k && (e === 'img' || e === 'text' || e === 'video')) k[e] += n;
  }
  /** @type {Map<string, {kind: string, counts: Record<string, number>}>} */
  const pages = new Map();
  for (const [p, m] of kindsOf) {
    let kind = '';
    let most = -1;
    let views = 0;
    for (const k of PAGE_KINDS) {
      const v = m.get(k) ?? 0;
      views += v;
      if (v > most) [kind, most] = [k, v];
    }
    /** @type {Record<string, number>} */
    const counts = { views };
    for (const metric of METRICS) for (const r of RATINGS) counts[`${metric}_${r}`] = of(t, `speed.${metric}.${r}`).get(p) ?? 0;
    pages.set(p, { kind, counts });
  }
  /** @type {Map<string, Map<string, Map<number, number>>>} */
  const hist = new Map();
  for (const [key, n] of of(t, 'speed.hist')) {
    const [kind, metric, b] = key.split('|');
    if (!METRICS.includes(metric)) continue;
    if (!hist.has(kind)) hist.set(kind, new Map());
    const byMetric = /** @type {Map<string, Map<number, number>>} */ (hist.get(kind));
    if (!byMetric.has(metric)) byMetric.set(metric, new Map());
    const buckets = /** @type {Map<number, number>} */ (byMetric.get(metric));
    buckets.set(Number(b), (buckets.get(Number(b)) ?? 0) + n);
  }
  return { pages, kinds, hist };
}

/* ------------------------------------------------------------------ Performance overview (Overview/Performance.php) */

/** Whether a page fails because one of the three is poor. @param {Record<string, string>} p */
const poor = (p) => CORE.some((m) => p[m] === 'poor');

/**
 * One axis per kind of page for a measure: pages of that kind rated good, of those with a value.
 * @param {ReturnType<typeof speedSummary>['pages']} pages
 * @param {string} metric
 */
function kindAxes(pages, metric) {
  /** @type {Map<string, Record<string, number>>} */
  const tally = new Map();
  for (const p of pages) {
    const v = /** @type {any} */ (p)[metric];
    if (!v) continue;
    if (!tally.has(p.kind)) tally.set(p.kind, { good: 0, ni: 0, poor: 0 });
    const t = /** @type {Record<string, number>} */ (tally.get(p.kind));
    if (v in t) t[v]++;
  }
  const axes = [];
  for (const kind of PAGE_KINDS) {
    const t = tally.get(kind);
    if (!t) continue;
    let state = t.poor ? 'risk' : t.ni ? 'attention' : 'ok';
    if (metric === 'ttfb' && state === 'risk') state = 'attention'; // Not a Core Web Vital.
    axes.push(axis(kind, t.good, t.good + t.ni + t.poor, state));
  }
  return axes;
}

/** Rank of a kind of page in "What to do". @param {string} kind */
function kindRank(kind) {
  if (kind === 'cart') return RANK.money;
  if (kind === 'product') return RANK.product;
  return kind === 'home' ? RANK.home : RANK.pages;
}

/**
 * Findings: each kind of page whose 75th percentile needs improvement or is poor.
 * @param {ReturnType<typeof speedSummary>['kinds']} kinds
 */
function kindFindings(kinds) {
  const out = [];
  for (const k of kinds) {
    for (const [area, metric] of Object.entries(MEASURES)) {
      const m = /** @type {any} */ (k.metrics[metric]);
      if (!m || m.rating === 'good') continue;
      const state = m.rating === 'poor' && metric !== 'ttfb' ? 'risk' : 'attention';
      out.push(finding(`speed.${metric}.${k.kind}`, area, state, { kind: k.kind, metric, p75: m.p75, over: m.over, rating: m.rating, good: THRESHOLDS[metric][0], views: m.views }, kindRank(k.kind) + Math.min(999999, k.views)));
    }
  }
  return out;
}

/**
 * The keys with the most total, most first, without '(other)' (keys past the daily cap).
 * @param {Map<string, number>} m
 * @param {number} max
 */
function most(m, max) {
  return [...m].filter(([a]) => a !== '(other)').sort((x, y) => y[1] - x[1] || cmp(x[0], y[0])).slice(0, max);
}

/**
 * Names for the addresses the page script sends: a file on this site by its file name (its path when two shown share
 * a name, or when the last part has no dot, as a data call's), another site by its host, code in the page itself as
 * "Code in the page", and waiting for the page's HTML as the site's own host.
 * @param {string[]} shown The addresses shown together.
 * @param {string} [site]
 */
function namer(shown, site = '') {
  const file = (/** @type {string} */ a) => a.slice(a.lastIndexOf('/') + 1);
  const own = (/** @type {string} */ a) => a.startsWith('/') && !a.startsWith('//');
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const a of shown) if (own(a)) seen.set(file(a), (seen.get(file(a)) ?? 0) + 1);
  return (/** @type {string} */ a) => {
    if (a === 'inline') return 'Code in the page';
    if (a === 'html') return site;
    if (!own(a)) return a.slice(2);
    const f = file(a);
    return f.includes('.') && seen.get(f) === 1 ? f : a;
  };
}

/**
 * "What slows your pages": script time per view for each script, the views where it ran in the slowest tap or click,
 * and how many views could name scripts (Chrome and Edge) or not. Most total time first (Speed/Report.php order).
 * Names: a file on this site by its file name (its path when two share a name), another site by its host, and code
 * in the page itself as "Code in the page". Scripts past the daily cap ('(other)') are left out.
 * @param {Map<string, Map<string, number>>} t
 */
export function slowScripts(t) {
  const ms = of(t, 'script.ms');
  const views = of(t, 'script.views');
  const inp = of(t, 'script.inp');
  const named = of(t, 'speed.named');
  const top = most(ms, SLOW_ROWS);
  const name = namer(top.map(([a]) => a));
  return {
    owners: top.map(([a, total]) => {
      const per = Math.round(total / Math.max(1, views.get(a) ?? 0));
      return { name: name(a), ms: per, inp: inp.get(a) ?? 0, views: views.get(a) ?? 0, hot: per >= SLOW_MS };
    }),
    attributed: named.get('1') ?? 0,
    unattributed: named.get('0') ?? 0,
  };
}

/**
 * "What to do": scripts adding SLOW_MS or more of script time per view, at most three, most total time first
 * (Overview/Performance.php script_findings()). The plugin's words say "Measured on N views in Chrome and Edge."
 * @param {{name: string, ms: number, views: number}[]} owners slowScripts().owners
 */
export function scriptFindings(owners) {
  return owners.filter((o) => o.ms >= SLOW_MS).slice(0, 3).map((o) =>
    finding(`speed.script.${o.name}`, 'inp', 'attention', { name: o.name, ms: o.ms, views: o.views, file: '' }, RANK.scripts + Math.min(999999, o.ms * Math.max(1, o.views))));
}

/**
 * The Performance overview.
 * @param {any} store From openStore().
 * @param {{days?: number, now?: number, site?: string}} [options] site: the site's name for the header.
 */
export async function performanceOverview(store, { days = 30, now = Date.now(), site = '' } = {}) {
  const [from, to, n] = period(now, days);
  const t = byKind(await store.sums(from, to, [...SPEED_KINDS, ...SLOW_KINDS]));
  const slow = slowScripts(t);
  const first = await firstDay(store);
  const report = speedSummary({ from, to, days: n, ...speedData(t) }, 5000);
  const pages = report.pages;
  const measured = report.views > 0;
  let risk = 0;
  for (const p of pages) if (p.status === 'fail' && poor(p)) risk++;
  risk = Math.min(risk, report.passing.fail);
  return {
    section: 'performance',
    days: n,
    modules: { speed: { on: true, since: dayStart(first) }, edge: { mode: 'off', host: '' } },
    warning: await limitWarning(store, from, to, now),
    visits: report.views,
    summary: { passed: report.passing.pass, total: report.passing.pages, attention: report.passing.fail - risk, risk, unknown: report.passing.not_assessed },
    parts: Object.entries(MEASURES).map(([id, metric]) => part(id, kindAxes(pages, metric))),
    pages: pages.slice(0, MAP_PAGES).map((p) => ({
      name: p.path,
      group: p.kind,
      state: p.status === 'pass' ? 'ok' : p.status === 'fail' ? (poor(p) ? 'risk' : 'attention') : 'unknown',
      views: p.views,
      lcp: p.lcp,
      inp: p.inp,
      cls: p.cls,
    })),
    slow,
    cache: { mode: 'off', host: '', rule: false, waiting_pages: 0, last_clear: null, problem: null },
    server: { caches: [], pagecache: false, offer: false, problem: null },
    measured,
    ...finish([...kindFindings(report.kinds), ...scriptFindings(slow.owners)], measured),
    pro_installed: false,
    site,
    checked: Math.floor(now / 1000),
  };
}

/**
 * Performance > Deep dives, "Speed by kind of page" (the approved prototype's Mekko, check/design/build/app.jsx
 * PerformanceDeep): one part per kind of page with a page that can be judged, in PAGE_KINDS order. total is the
 * kind's measured page views; axes are its judged pages, each by its worst Core Web Vital, as on the overview's page
 * map. left: pages with too few views to judge.
 * @param {any} store From openStore().
 * @param {{days?: number, now?: number, site?: string}} [options]
 */
export async function performanceKinds(store, { days = 30, now = Date.now(), site = '' } = {}) {
  const [from, to, n] = period(now, days);
  const t = byKind(await store.sums(from, to, SPEED_KINDS));
  const pages = speedSummary({ from, to, days: n, ...speedData(t) }, 5000).pages;
  const state = (/** @type {any} */ p) => (p.status === 'pass' ? 'ok' : poor(p) ? 'risk' : 'attention');
  const parts = PAGE_KINDS.map((kind) => {
    const list = pages.filter((p) => p.kind === kind);
    const judged = list.filter((p) => p.status === 'pass' || p.status === 'fail');
    return { id: kind, total: list.reduce((s, p) => s + p.views, 0), axes: judged.map((p) => ({ id: p.path, state: state(p) })) };
  }).filter((p) => p.axes.length);
  const left = pages.filter((p) => p.status !== 'pass' && p.status !== 'fail').length;
  const d = byKind(await store.sums(from, to, DEEP_KINDS));
  return { from, to, days: n, parts, left, load: loadTime(d, site), server: serverTime(d), warning: await limitWarning(store, from, to, now), site, checked: Math.floor(now / 1000) };
}

/**
 * "Load time by file" (the prototype's LoadTimePanel): for each kind of page with views that measured it, the average
 * LCP time and the 5 files or hosts with the most time before it, as an average per view and a share of the LCP time.
 * Orange marks 500 ms or more. requests: the views measured, all kinds.
 * @param {Map<string, Map<string, number>>} t
 * @param {string} site
 */
export function loadTime(t, site) {
  const lcp = of(t, 'load.lcp');
  const n = of(t, 'load.n');
  /** @type {Map<string, Map<string, number>>} */
  const files = new Map();
  for (const [key, ms] of of(t, 'load.ms')) {
    const i = key.indexOf('|');
    const kind = key.slice(0, i);
    if (!files.has(kind)) files.set(kind, new Map());
    /** @type {Map<string, number>} */ (files.get(kind)).set(key.slice(i + 1), ms);
  }
  const kinds = PAGE_KINDS.filter((k) => (n.get(k) ?? 0) > 0).map((kind) => {
    const views = /** @type {number} */ (n.get(kind));
    const ms = Math.round((lcp.get(kind) ?? 0) / views);
    const top = most(files.get(kind) ?? new Map(), LOAD_ROWS);
    const name = namer(top.map(([a]) => a), site);
    return {
      kind,
      ms,
      requests: views,
      owners: top.map(([a, total]) => {
        const per = Math.round(total / views);
        return { name: name(a), note: a === 'html' ? 'HTML' : '', ms: per, share: ms ? per / ms : 0, hot: per >= LOAD_HOT_MS };
      }),
    };
  });
  return { requests: kinds.reduce((s, k) => s + k.requests, 0), kinds };
}

/**
 * "Server response by page" (the prototype's ServerTimePanel): pages by time to first byte, and data calls by how long
 * they take: the 6 with the most total time (so a page seen once cannot top the list), slowest average first. A kind
 * with nothing measured is left out.
 * @param {Map<string, Map<string, number>>} t
 */
export function serverTime(t) {
  const kinds = [];
  for (const [kind, label, msKind, nKind] of [['pages', 'Pages', 'ttfb.ms', 'ttfb.n'], ['data', 'Data calls', 'call.ms', 'call.n']]) {
    const ms = of(t, msKind);
    const n = of(t, nKind);
    const calls = [...n.values()].reduce((s, x) => s + x, 0);
    if (!calls) continue;
    const rows = most(ms, SERVER_ROWS).map(([a, total]) => {
      const avg = Math.round(total / Math.max(1, n.get(a) ?? 0));
      if (kind === 'data' && a.startsWith('//')) {
        const i = a.indexOf('/', 2);
        return i < 0 ? { name: a.slice(2), ms: avg } : { name: a.slice(i), note: a.slice(2, i), ms: avg };
      }
      return { name: a, ms: avg };
    }).sort((x, y) => y.ms - x.ms);
    kinds.push({ kind, label, ms: Math.round([...ms.values()].reduce((s, x) => s + x, 0) / calls), requests: calls, rows });
  }
  return { kinds };
}
