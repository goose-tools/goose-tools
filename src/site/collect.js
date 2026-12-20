// The beacon route (POST /_gt/e): one page view becomes one upsert of its day's totals. A port of the WordPress
// plugin's request checks and field rules (goose-tools/includes/src/Insights/Collector.php, Payload.php, Bots.php,
// Country.php, and Speed/Collector.php, Payload.php, Kinds.php, Metrics.php), without its buffer: the plugin appends
// lines to a file and merges them each minute (Insights\Buffer, Aggregate); here the counts are added on arrival.
//
// Never read here: the IP address, cookie values, and any field the script does not send. The user agent is read for
// the bot check only and never stored. Cookie names are read only to leave out the owner's own views.
//
// Rows added for one view (store.add(day, rows), day in UTC):
//   page <path>                         views of the page
//   continued <path>                    views the page sent on to another page of the site (the view's r)
//   source <kind>|<name>                where the view came from (source.js; internal and direct have no name)
//   country <code>                      '' when unknown
//   device mobile|tablet|desktop
//   hour <0-23>                         the hour (UTC) the view arrived
// and, when the view carries speed measures:
//   speed <page kind>|<path>            measured views of the page
//   speed.<measure>.<rating> <path>     good, ni or poor views per measure (lcp, inp, cls, ttfb)
//   speed.hist <page kind>|<measure>|<bucket>   histogram of each measure per page kind (Metrics.EDGES)
//   speed.element <page kind>|<type>    LCP element types (img, text, video)
//   ttfb.ms <path>, ttfb.n <path>       time to first byte, summed, and the views that measured it
// and, when it also carries the attribution fields (spec/standalone-deep-dives.md; Chrome and Edge name scripts):
//   speed.named 1|0                     views whose browser could name scripts, and views whose browser could not
//   script.ms <address>, script.views <address>   script time in long frames, and the views it ran in
//   script.inp <address>                views where it ran in the tap or click that set INP
//   load.lcp <page kind>, load.n <page kind>      LCP time, summed, and the views that measured it
//   load.ms <page kind>|<address>       time before LCP taken by each file, host, 'inline' script or 'html'
//   call.ms <address>, call.n <address> data call time, summed, and the number of calls
import { classify } from './source.js';
import { today, COUNTED, CAP } from './limits.js';
import { cookieName } from './auth.js';

/* ------------------------------------------------------------------ Field rules (Insights/Payload.php) */

/**
 * Largest request body accepted, in bytes. Insights\Payload::MAX_BYTES is 1024 for the insights fields; one beacon
 * here also carries the speed fields and up to 21 attribution entries of at most 120 characters each
 * (spec/standalone-deep-dives.md section 3).
 */
export const MAX_BYTES = 4096;
/** Longest page path kept. */
export const MAX_PATH = 191;
/** Longest referrer host kept. */
export const MAX_HOST = 191;
/** Longest campaign source kept. */
export const MAX_SOURCE = 64;
/** Screen classes the script sends, and their stored names. */
export const DEVICES = { m: 'mobile', t: 'tablet', d: 'desktop' };

/**
 * A URL path as the browser reports it (percent-encoded ASCII), or '' when malformed or too long.
 * @param {unknown} v
 */
export function path(v) {
  if (typeof v !== 'string' || v.length > MAX_PATH) return '';
  return /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/[\]|^]*$/.test(v) ? v : '';
}

/**
 * A host name in lower case, or '' when malformed or too long. No ports, no user info.
 * @param {unknown} v
 */
export function host(v) {
  if (typeof v !== 'string' || v.length > MAX_HOST) return '';
  v = v.toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(v) ? v : '';
}

/**
 * A campaign source (utm_source) in lower case with spaces as dashes, or '' when missing or not a plain tag. Values
 * with other characters (an email address, for example) are dropped.
 * @param {unknown} v
 */
export function source(v) {
  if (typeof v !== 'string' || v.length > 4 * MAX_SOURCE) return '';
  v = v.trim().toLowerCase().replace(/\s+/g, '-');
  if (v.length > MAX_SOURCE) return '';
  return /^[a-z0-9][a-z0-9._~+-]*$/.test(v) ? v : '';
}

/**
 * A two-character country code, or '' (unknown). "XX" means the host did not know the country; "T1" is Tor and is
 * kept as Cloudflare reports it.
 * @param {unknown} v
 */
export function country(v) {
  if (typeof v !== 'string') return '';
  v = v.trim().toUpperCase();
  return v !== 'XX' && /^[A-Z][A-Z0-9]$/.test(v) ? v : '';
}

/**
 * A page view from the script's fields, or null when any field is malformed (Insights\Payload::hit()). A malformed
 * utm_source is dropped rather than rejecting the view, since campaign tags are free text.
 * @param {Record<string, string>} f
 * @returns {{p: string, r: string, h: string, s: string, d: string} | null}
 */
export function hit(f) {
  const p = path(f.p);
  const d = typeof f.d === 'string' && Object.hasOwn(DEVICES, f.d) ? f.d : '';
  if (p === '' || d === '') return null;
  let r = '';
  if (f.r !== undefined && f.r !== '') {
    r = path(f.r);
    if (r === '') return null;
  }
  let h = '';
  if (f.h !== undefined && f.h !== '') {
    h = host(f.h);
    if (h === '') return null;
  }
  if (r !== '' && h !== '') return null; // A view has one referrer: this site or another one.
  return { p, r, h, s: source(f.s ?? ''), d };
}

/* ------------------------------------------------------------------ Measures (Speed/Metrics.php, Kinds.php) */

/** Page kinds, in report order (Speed\Kinds::ALL). */
export const PAGE_KINDS = ['home', 'product', 'category', 'post', 'page', 'cart', 'other'];
/** Every measure, in report order. TTFB is measured too, but is not a Core Web Vital. */
export const METRICS = ['lcp', 'inp', 'cls', 'ttfb'];
export const CORE = ['lcp', 'inp', 'cls'];
export const RATINGS = ['good', 'ni', 'poor'];
/** Good up to the first value, needs improvement up to the second, poor above it (web.dev). */
export const THRESHOLDS = { lcp: [2500, 4000], inp: [200, 500], cls: [100, 250], ttfb: [800, 1800] };
/** Histogram bucket upper edges (inclusive); one more bucket holds values above the last edge. */
export const EDGES = {
  lcp: [250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500, 2750, 3000, 3500, 4000, 5000, 6000, 8000, 10000, 15000, 20000, 30000],
  inp: [25, 50, 75, 100, 125, 150, 175, 200, 250, 300, 350, 400, 450, 500, 600, 800, 1000, 1500, 2000, 3000, 5000],
  cls: [10, 25, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 3000],
  ttfb: [100, 200, 300, 400, 500, 600, 700, 800, 1000, 1200, 1400, 1600, 1800, 2200, 2600, 3000, 4000, 6000, 10000],
};
/** Largest value accepted per measure. Larger values come from a broken clock or a page left open for hours. */
export const MAX = { lcp: 120000, inp: 60000, cls: 100000, ttfb: 120000 };
/** Fields the script sends for each measure (Speed\Payload::FIELDS). */
export const FIELDS = { l: 'lcp', i: 'inp', c: 'cls', t: 'ttfb' };
/** Types of LCP element the script sends. */
export const ELEMENTS = ['img', 'text', 'video'];

/**
 * Rating of one value: good, ni or poor. A value exactly on a threshold counts on the better side.
 * @param {string} metric
 * @param {number} value
 */
export function rate(metric, value) {
  const [good, poor] = THRESHOLDS[metric];
  if (value <= good) return 'good';
  return value <= poor ? 'ni' : 'poor';
}

/**
 * Histogram bucket of a value: 0 to EDGES[metric].length.
 * @param {string} metric
 * @param {number} value
 */
export function bucket(metric, value) {
  const edges = EDGES[metric];
  for (let i = 0; i < edges.length; i++) if (value <= edges[i]) return i;
  return edges.length;
}

/**
 * A whole number from 0 to max, sent as decimal digits, or null (Speed\Payload::number()).
 * @param {unknown} v
 * @param {number} max
 */
export function number(v, max) {
  if (typeof v !== 'string' || !/^(?:0|[1-9][0-9]{0,8})$/.test(v)) return null;
  const n = Number(v);
  return n <= max ? n : null;
}

/**
 * The page kind when the script tag names none. The plugin decides it from WordPress's conditional tags
 * (Speed\Kinds::of()); a site without them has only its path: the front page is home, anything else a page.
 * @param {string} p
 */
export function defaultKind(p) {
  return p === '/' ? 'home' : 'page';
}

/**
 * A view's measures from the script's fields, or null when there are none or any is malformed (Speed\Payload::view()).
 * k (page kind) is optional here and defaults to defaultKind(); a k that is sent must be a kind.
 * @param {Record<string, string>} f
 * @param {string} p The view's valid path.
 * @returns {{k: string, m: Record<string, number>, e: string} | null}
 */
export function measures(f, p) {
  let k = defaultKind(p);
  if (f.k !== undefined && f.k !== '') {
    if (!PAGE_KINDS.includes(f.k)) return null;
    k = f.k;
  }
  /** @type {Record<string, number>} */
  const m = {};
  for (const [field, metric] of Object.entries(FIELDS)) {
    if (f[field] === undefined || f[field] === '') continue;
    const v = number(f[field], MAX[metric]);
    if (v === null) return null;
    m[metric] = v;
  }
  if (!Object.keys(m).length) return null;
  let e = '';
  if (f.e !== undefined && f.e !== '') {
    if (!ELEMENTS.includes(f.e) || m.lcp === undefined) return null;
    e = f.e;
  }
  return { k, m, e };
}

/* ------------------------------------------------------------------ Attribution (spec/standalone-deep-dives.md) */

/** Most entries of each attribution field: slow scripts, scripts in the slowest tap, files before LCP, data calls. */
export const MOST = { 's[]': 6, 'x[]': 3, 'f[]': 6, 'q[]': 6 };
/** Longest address. */
export const MAX_ADDRESS = 120;
/** Largest time in one entry, ms. */
export const MAX_MS = 60000;
/** Most calls to one address in one entry. */
export const MAX_CALLS = 10000;

/**
 * An address as the script sends it: a path on this site, //host or //host/path elsewhere, 'inline' (code in the page
 * itself) or, for load time only, 'html' (waiting for the page's HTML). No query string, no hash, no spaces.
 * @param {string} v
 * @param {boolean} [html]
 */
export function address(v, html = false) {
  if (v.length > MAX_ADDRESS) return false;
  if (v === 'inline' || (html && v === 'html')) return true;
  if (v.startsWith('//')) {
    const i = v.indexOf('/', 2);
    if (!host(i < 0 ? v.slice(2) : v.slice(2, i))) return false;
    return i < 0 || path(v.slice(i)) !== '';
  }
  return path(v) !== '';
}

/**
 * Entries "<ms> <address>", or "<ms> <calls> <address>" for data calls, as [ms, calls, address]; null when any is
 * malformed, out of range, repeated or past the most allowed.
 * @param {string[]} list
 * @param {string} field
 */
function entries(list, field) {
  if (list.length > MOST[field]) return null;
  const calls = field === 'q[]';
  const seen = new Set();
  const out = [];
  for (const e of list) {
    const parts = e.split(' ');
    if (parts.length !== (calls ? 3 : 2)) return null;
    const ms = number(parts[0], MAX_MS);
    const n = calls ? number(parts[1], MAX_CALLS) : 1;
    const a = parts[parts.length - 1];
    if (ms === null || n === null || n < 1 || seen.has(a) || !address(a, field === 'f[]')) return null;
    seen.add(a);
    out.push(/** @type {[number, number, string]} */ ([ms, n, a]));
  }
  return out;
}

/**
 * The attribution rows of a view with speed measures, or [] when it sends none or any field fails its rules: then
 * every attribution field is dropped, and the view and its speed still count.
 * @param {URLSearchParams} q
 * @param {{k: string, m: Record<string, number>}} v
 * @returns {[string, string, number][]}
 */
export function attribution(q, v) {
  const named = q.get('a');
  if (named === null) return [];
  if (named !== '1' && named !== '0') return [];
  /** @type {Record<string, [number, number, string][]>} */
  const got = {};
  for (const field of Object.keys(MOST)) {
    const list = entries(q.getAll(field), field);
    if (!list) return [];
    got[field] = list;
  }
  // Scripts are named only by a browser that can (a=1); files and calls are timed in every browser.
  if (named === '0' && (got['s[]'].length || got['x[]'].length)) return [];
  if (got['f[]'].length && v.m.lcp === undefined) return [];
  // The parts add up to the LCP time at most; each was rounded on its own.
  if (got['f[]'].reduce((t, [ms]) => t + ms, 0) > (v.m.lcp ?? 0) + MOST['f[]']) return [];
  /** @type {[string, string, number][]} */
  const rows = [['speed.named', named, 1]];
  for (const [ms, , a] of got['s[]']) rows.push(['script.ms', a, ms], ['script.views', a, 1]);
  for (const [, , a] of got['x[]']) rows.push(['script.inp', a, 1]);
  if (v.m.lcp !== undefined) rows.push(['load.lcp', v.k, v.m.lcp], ['load.n', v.k, 1]);
  for (const [ms, , a] of got['f[]']) rows.push(['load.ms', `${v.k}|${a}`, ms]);
  for (const [ms, n, a] of got['q[]']) rows.push(['call.ms', a, ms], ['call.n', a, n]);
  return rows;
}

/* ------------------------------------------------------------------ Bots (Insights/Bots.php) */

/**
 * User agent words that mark crawlers, monitors, previews, test browsers and HTTP libraries. "bot" is not matched
 * inside "cubot", a phone brand.
 */
export const BOT_UA = /(?<!cu)bot|crawl|spider|slurp|scrap|seo|lighthouse|pagespeed|gtmetrix|headless|phantom|puppeteer|playwright|selenium|webdriver|prerender|preview|facebookexternalhit|embedly|chatgpt-user|perplexity-user|claude-user|google-|googleother|mediapartners|feedfetcher|ia_archiver|python|curl|wget|httpie|go-http|okhttp|node-fetch|undici|axios|java\/|libwww|http[-_]?client|guzzle|monitor|uptime|pingdom|statuscake|validator|scanner|archiver/i;

/**
 * Whether a user agent belongs to a bot. An empty user agent counts as a bot.
 * @param {unknown} ua
 */
export function isBot(ua) {
  if (typeof ua !== 'string' || ua.trim() === '') return true;
  return BOT_UA.test(ua);
}

/**
 * Why the request headers show this is not a page view from the script: 'prefetch', 'navigate' (someone opened the
 * endpoint URL), 'cross_site' (sent from another site), or '' when nothing is wrong. Sites are compared with the
 * browser's Sec-Fetch-Site header, not Origin against Host, because a proxy in front of the site can change Host.
 * @param {Headers} headers
 */
export function requestProblem(headers) {
  for (const name of ['sec-purpose', 'purpose', 'x-purpose', 'x-moz']) {
    const v = headers.get(name);
    if (v !== null && v.toLowerCase().includes('prefetch')) return 'prefetch';
  }
  if (headers.get('sec-fetch-mode') === 'navigate') return 'navigate';
  if (headers.get('sec-fetch-site') === 'cross-site') return 'cross_site';
  return '';
}

/* ------------------------------------------------------------------ Country (Insights/Country.php) */

/**
 * The visitor's country from the host's header, or '' (unknown): Cloudflare's CF-IPCountry, then Vercel's
 * X-Vercel-IP-Country. The plugin believes CF-IPCountry only when the connection comes from Cloudflare's address
 * ranges; a web Request carries no connecting address, so here the header is taken as the host sent it. A forged
 * header can only move a count between countries, and the value must still be a two-character code.
 * @param {Headers} headers
 */
export function countryFrom(headers) {
  for (const name of ['cf-ipcountry', 'x-vercel-ip-country']) {
    const c = country(headers.get(name));
    if (c) return c;
  }
  return '';
}

/* ------------------------------------------------------------------ Requests (Insights/Collector.php) */

/**
 * Names of the cookies sent with a request. Values are never read.
 * @param {Headers} headers
 */
function cookieNames(headers) {
  const raw = headers.get('cookie');
  if (!raw) return [];
  return raw.split(';').map((c) => c.split('=')[0].trim()).filter(Boolean);
}

/**
 * What to do with one beacon (the plugin's Collector::handle(), for the insights and speed fields at once).
 * @param {string} body Raw request body, at most MAX_BYTES.
 * @param {Headers} headers
 * @param {number} now Milliseconds.
 * @param {string} [signedIn] Name of the dashboard's session cookie.
 * @returns {{action: 'count', day: string, rows: ([string, string] | [string, string, number])[]} | {action: 'drop', reason: string}}
 */
export function handle(body, headers, now, signedIn = '') {
  const problem = requestProblem(headers);
  if (problem) return drop(problem);
  if (isBot(headers.get('user-agent'))) return drop('bot');
  if (signedIn && cookieNames(headers).includes(signedIn)) return drop('signed_in');
  /** @type {Record<string, string>} */
  const f = {};
  const q = new URLSearchParams(body);
  for (const [k, v] of q) f[k] = v; // The last value of a field wins, as in PHP.
  const h = hit(f);
  if (!h) return drop('invalid');
  const [kind, name] = classify({ internal: h.r !== '', host: h.h, utm: h.s });
  /** @type {([string, string] | [string, string, number])[]} */
  const rows = [['page', h.p]];
  if (h.r) rows.push(['continued', h.r]);
  rows.push(['source', `${kind}|${name}`], ['country', countryFrom(headers)], ['device', DEVICES[h.d]], ['hour', String(new Date(now).getUTCHours())]);
  // Speed: measures that fail their rules leave the page view counted, as the plugin's two beacons were apart.
  const v = measures(f, h.p);
  if (v) {
    rows.push(['speed', `${v.k}|${h.p}`]);
    for (const [metric, value] of Object.entries(v.m)) {
      rows.push([`speed.${metric}.${rate(metric, value)}`, h.p], ['speed.hist', `${v.k}|${metric}|${bucket(metric, value)}`]);
    }
    if (v.e) rows.push(['speed.element', `${v.k}|${v.e}`]);
    if (v.m.ttfb !== undefined) rows.push(['ttfb.ms', h.p, v.m.ttfb], ['ttfb.n', h.p, 1]);
    rows.push(...attribution(q, v));
  }
  return { action: 'count', day: today(now), rows };
}

/** @param {string} reason */
function drop(reason) {
  return /** @type {const} */ ({ action: 'drop', reason });
}

/**
 * The request body as text, or null when it is longer than max bytes. Reads at most max + 1 bytes.
 * @param {Request} request
 * @param {number} max
 */
export async function readBody(request, max) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** @param {number} status @param {Record<string, string>} [more] */
const reply = (status, more = {}) => new Response(null, { status, headers: { 'cache-control': 'no-store', ...more } });

/** How long a page view's write may take before it is dropped (spec/standalone-database.md section 7). */
export const WRITE_MS = 2000;

/**
 * The promise's value, or null after WRITE_MS. Its error is never thrown, so a late failure is not unhandled.
 * @template T @param {Promise<T>} p @returns {Promise<T | null>}
 */
export async function within(p) {
  p.catch(() => {});
  /** @type {any} */
  let timer;
  try {
    return await Promise.race([p, new Promise((resolve) => (timer = setTimeout(() => resolve(null), WRITE_MS)).unref?.())]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The /_gt/e route: 204 when the view is counted or silently dropped, 413 over MAX_BYTES, 405 for anything but POST.
 * Fails open: an error while reading or counting still answers 204, so the page never sees it.
 * @param {Request} request
 * @param {{add: (day: string, rows: any[]) => number | Promise<number>}} store From openStore() or openPgStore().
 * @param {{now?: number, cap?: number, counted?: (n: number, day: string) => boolean}} [options] With `cap`, the view
 *   also counts toward the day's cap. Once the count reaches it, `counted` hears it and returns true the first time
 *   this process sees it, and the cap is written for the day (spec/standalone-database.md section 5).
 */
export async function collect(request, store, { now = Date.now(), cap = 0, counted } = {}) {
  if (request.method !== 'POST') return reply(405, { allow: 'POST' });
  if ((parseInt(request.headers.get('content-length') ?? '', 10) || 0) > MAX_BYTES) return reply(413);
  try {
    const body = await readBody(request, MAX_BYTES);
    if (body === null) return reply(413);
    let signedIn = '';
    try {
      signedIn = cookieName(new URL(request.url));
    } catch {}
    const r = handle(body, request.headers, now, signedIn);
    if (r.action === 'count') {
      if (cap) r.rows.push([COUNTED, 'all', 1]);
      // A database that is down or slow cannot keep the function running: 2 seconds at most, then the view is dropped.
      const n = await within(Promise.resolve(store.add(r.day, r.rows)));
      if (cap && typeof n === 'number' && n >= cap && counted?.(n, r.day)) await within(Promise.resolve(store.add(r.day, [[CAP, String(cap), 1]])));
    }
  } catch {
    // Counting is never worth an error on the site.
  }
  return reply(204);
}
