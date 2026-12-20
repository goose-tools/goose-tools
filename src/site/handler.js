// The /_gt/ route: standard Request in, Response out, so each framework needs only a thin wrapper (next.js, node.js).
//
//   GET  /_gt/s.js                 the page script (beacon.js)
//   POST /_gt/e                    one page view (collect.js)
//   GET  /_gt/api/state            {claimed, signedIn}
//   POST /_gt/api/claim/start      setup code -> a new authenticator key and its QR code
//   POST /_gt/api/claim/finish     setup code, password, and an authenticator code (or skip: true, two-factor off)
//                                  -> signed in, 10 recovery codes when two-factor is on
//   POST /_gt/api/login            password and an authenticator or recovery code -> signed in
//   POST /_gt/api/logout
//   GET  /_gt/api/overview         the dashboard's data (signed in); /overview/insights and /overview/performance
//                                  give one section, ?days= 7, 30, 90 or 180, and 730 with Pro
//   GET  /_gt/api/insights/pages   the Insights tabs (signed in), ?days= as above
//   GET  /_gt/api/insights/sources
//   GET  /_gt/api/performance/kinds Performance > Deep dives: speed by kind of page (signed in), ?days= as above
//   GET  /_gt/api/license          Pro: the license's status, checked with the license server when due (signed in)
//   POST /_gt/api/license          Pro: {key} activates this site (signed in)
//   POST /_gt/api/license/remove   Pro: frees this site's activation and forgets the key (signed in)
//   GET  /_gt/ and below           the dashboard page (pages.js)
//
// Every answer is no-store and noindex. POSTs other than /e must come from this site (Sec-Fetch-Site or Origin).
import * as auth from './auth.js';
import { qrSvg } from './qr.js';
import { today, toMidnight, COUNTED } from './limits.js';
import { openPgStore } from './store-pg.js';
import { collect, readBody, within } from './collect.js';
import { BEACON_JS } from './beacon.js';
import { insightsOverview, insightsPages, insightsSources, performanceKinds, performanceOverview } from './reports.js';
import { page, noDataPage, font, APP_JS } from './pages.js';
import * as license from './license.js';

export const BASE = '/_gt';
/** A pending authenticator key lasts this long between the two claim steps. */
const PENDING_SECONDS = 30 * 60;
/** Failed sign-ins allowed before each new try must wait (doubling, up to 15 minutes). */
const FREE_TRIES = 5;
const MAX_WAIT = 15 * 60;
const MAX_BODY = 4096;
/** Periods the dashboard offers, in days. */
export const PERIODS = [7, 30, 90, 180];
/** Pro adds 2 years (spec section 4). */
export const PRO_PERIODS = [...PERIODS, 730];

/** One store per data file per process. */
const stores = new Map();

/** @typedef {ReturnType<typeof import('./store.js').openStore> | ReturnType<typeof openPgStore>} Store */

/**
 * @typedef {object} Options
 * @property {string} setup SHA-256 of the setup code (from `npx goose-tools setup`).
 * @property {string} [data] SQLite file. Default .goose-tools/data.sqlite in the working directory.
 * @property {string[]} [steps] Funnel steps: paths of the pages, in order.
 * @property {any} [db] The site's own Postgres client (pg, Postgres.js or Neon). Without it, the SQLite file.
 * @property {number} [dailyLimit] Counted views a day at most (UTC). Past it, counting stops until midnight UTC and
 *   the page script sends nothing, so hosts that bill per request are not called for each view. No limit without it.
 *   Named by the owner, 2026-11-25: "daily limit", never "cap", in anything an owner reads.
 * @property {string} [licenseServer] Pro's license server. Default https://updates.goosetools.app.
 * @property {typeof fetch} [fetch] For tests: the license server's fetch.
 * @property {Store} [store] For tests.
 * @property {() => number} [now] Milliseconds, for tests.
 */

/** @param {Options} o */
export function createSite(o) {
  if (!o || typeof o.setup !== 'string' || !/^[0-9a-f]{64}$/.test(o.setup)) throw new Error('goose-tools: the route needs setup, the hash `npx goose-tools setup` wrote.');
  if (o.dailyLimit !== undefined && !(Number.isInteger(o.dailyLimit) && o.dailyLimit > 0)) throw new Error('goose-tools: dailyLimit must be a whole number of views a day, such as 10000.');
  const cap = o.dailyLimit ?? 0;
  const now = o.now ?? Date.now;
  /** The day (UTC) this process saw the cap reached: no more writes that day, and the page script sends nothing. */
  let stopped = '';
  const capped = () => cap > 0 && stopped === today(now());
  let openFailed = 0;
  // A db that is not a Postgres client is a clear error when the route loads, as a bad setup hash is.
  /** @type {any} */
  const pg = o.db ? openPgStore(o.db) : null;
  // The site's own Postgres when the route passes db; else the SQLite file, loaded only then (node:sqlite).
  const getStore = async () => {
    if (o.store) return o.store;
    if (pg) return pg;
    const file = o.data ?? '.goose-tools/data.sqlite';
    if (!stores.has(file)) {
      // A file that cannot open is tried again after a minute, and logged once a minute at most.
      if (openFailed && now() - openFailed < 60_000) throw new StoreError(file);
      // The opening itself is kept, so first requests at once share one store.
      stores.set(file, import('./store.js').then(({ openStore }) => openStore(file)));
    }
    const opening = stores.get(file);
    try {
      const store = await opening;
      openFailed = 0;
      return store;
    } catch (e) {
      if (stores.get(file) === opening) {
        stores.delete(file);
        openFailed = now();
        console.error(`goose-tools: cannot open the data file ${file}:`, e);
      }
      throw new StoreError(file);
    }
  };

  /** @param {Request} request */
  async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path !== BASE && !path.startsWith(BASE + '/')) return null;
    const sub = path.slice(BASE.length) || '/';
    try {
      if (sub === '/s.js') {
        if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, '');
        // A process that has not counted a view today asks the store, so the CDN never keeps the counting script
        // past the cap. Fails open: the counting script.
        if (cap && !capped()) {
          const day = today(now());
          const rows = await within(getStore().then((s) => s.rows(COUNTED, day, day)));
          if ((rows?.[0]?.n ?? 0) >= cap) stopped = day;
        }
        // Kept by the CDN too (s-maxage), so the script is not a function call per view: 10 minutes, so the cap reaches visitors soon. Past the cap, a script that sends nothing, kept by the
        // CDN until midnight UTC and by browsers an hour at most (a raised cap, a CDN copy without an Age header).
        const stop = capped();
        const [body, browser, cdn] = stop ? [NO_COUNT_JS, Math.min(toMidnight(now()), 3600), toMidnight(now())] : [BEACON_JS, 3600, 600];
        return new Response(body, {
          headers: {
            'content-type': 'text/javascript; charset=utf-8',
            'cache-control': `public, max-age=${browser}, s-maxage=${cdn}`,
            'x-content-type-options': 'nosniff',
          },
        });
      }
      if (sub === '/e') {
        if (capped()) return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
        // The first time this process sees the cap reached that day, collect writes the cap for the dashboard.
        return await collect(request, await getStore(), { now: now(), cap, counted: (n, day) => stopped !== day && Boolean((stopped = day)) });
      }
      if (sub.startsWith('/api/')) return await api(request, url, sub.slice(4), await getStore());
      if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, '');
      // The page's own script and fonts: no secrets in them, so no sign-in needed.
      if (sub === '/app.js') return new Response(APP_JS, { headers: { ...SAFE, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' } });
      if (sub.startsWith('/fonts/')) {
        const f = font(sub.slice(7));
        return f ? new Response(f, { headers: { 'content-type': 'font/woff2', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } }) : plain(404, '');
      }
      const state = await stateOf(request, await getStore());
      const kind = !state.claimed ? 'claim' : state.signedIn ? 'dashboard' : 'sign-in';
      return html(page(kind, { ...state, pro: kind === 'dashboard' && license.proOn(await license.readLicense(await getStore())) }));
    } catch (e) {
      // Never break the site: a fault in Goose Tools answers 500 here and nothing else.
      if (!(e instanceof StoreError)) console.error('goose-tools:', e);
      // Counting fails open: the page that sent the view never sees an error.
      if (sub === '/e') return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
      // The owner opening /_gt/ on a host with no disk to write to (Vercel functions, a read-only container).
      if (e instanceof StoreError && !sub.startsWith('/api/')) return html(noDataPage(e.file), 503);
      return json(500, { error: 'internal' });
    }
  }

  /**
   * @param {Request} request
   * @param {URL} url
   * @param {string} route
   * @param {Store} store
   */
  async function api(request, url, route, store) {
    if (route === '/state' && request.method === 'GET') return json(200, await stateOf(request, store));
    if (['/overview', '/overview/insights', '/overview/performance', '/insights/pages', '/insights/sources', '/performance/kinds'].includes(route) && request.method === 'GET') {
      if (!(await stateOf(request, store)).signedIn) return json(401, { error: 'signed_out' });
      const t = now();
      // The period toggle: 7, 30, 90 or 180 days (6 months of history are free, spec section 4); Pro adds 2 years.
      const periods = license.proOn(await license.readLicense(store)) ? PRO_PERIODS : PERIODS;
      const days = periods.includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
      const site = url.host;
      if (route === '/overview/insights') return json(200, await insightsOverview(store, { days, now: t, steps: o.steps, site }));
      if (route === '/overview/performance') return json(200, await performanceOverview(store, { days, now: t, site }));
      if (route === '/insights/pages') return json(200, await insightsPages(store, { days, now: t, site }));
      if (route === '/insights/sources') return json(200, await insightsSources(store, { days, now: t, site }));
      if (route === '/performance/kinds') return json(200, await performanceKinds(store, { days, now: t, site }));
      return json(200, { day: today(t), insights: await insightsOverview(store, { days, now: t, steps: o.steps, site }), performance: await performanceOverview(store, { days, now: t, site }) });
    }
    const server = () => ({ server: o.licenseServer, fetch: o.fetch, now: now() });
    if (route === '/license' && request.method === 'GET') {
      if (!(await stateOf(request, store)).signedIn) return json(401, { error: 'signed_out' });
      return json(200, license.licenseView(await license.refresh(store, server())));
    }
    if (request.method !== 'POST') return json(405, { error: 'method' });
    if (!sameSite(request, url)) return json(403, { error: 'cross_site' });
    const body = await readJson(request);
    if (!body) return json(400, { error: 'bad_request' });

    if (route === '/license' || route === '/license/remove') {
      if (!(await stateOf(request, store)).signedIn) return json(401, { error: 'signed_out' });
      if (route === '/license/remove') {
        await license.deactivate(store, server());
        return json(200, license.licenseView({}));
      }
      const r = await license.activate(store, body.key, url.origin, server());
      return r.ok ? json(200, r.license) : json(r.error === 'unreachable' ? 502 : 400, { error: r.error });
    }

    if (route === '/logout') {
      const token = auth.readSessionToken(request);
      if (token) await store.dropSession(await auth.sessionHash(token));
      return json(200, { ok: true }, { 'set-cookie': auth.sessionCookie(url, '') });
    }

    if (route === '/claim/start' || route === '/claim/finish') {
      if (await isClaimed(store)) return json(409, { error: 'claimed' });
      // No waits here: a 100-bit code cannot be guessed, and a wait would let a stranger hold off the owner's claim.
      if (!auth.same(await auth.hashSetupCode(String(body.code ?? '')), o.setup)) return json(403, { error: 'setup_code' });
      if (route === '/claim/start') {
        const key = auth.newTotpKey();
        await store.set('pending_totp', JSON.stringify({ key, expires: Math.floor(now() / 1000) + PENDING_SECONDS }));
        const uri = auth.otpauthUri(key, url.hostname);
        return json(200, { key: key.match(/.{4}/g).join(' '), uri, qr: qrSvg(uri, { border: 2, px: 168 }) });  // as the approved screen draws it
      }
      const pending = JSON.parse((await store.get('pending_totp')) || 'null');
      if (!pending || pending.expires < now() / 1000) return json(409, { error: 'start_again' });
      const problem = auth.passwordProblem(body.password);
      if (problem) return json(400, { error: problem, min: auth.MIN_PASSWORD });
      // Two-factor is on by default; the owner may skip it (spec section 4) and turn it on later.
      const skip = body.skip === true;
      const step = skip ? -1 : await auth.totpStep(pending.key, String(body.totp ?? ''), now());
      if (!skip && step < 0) return json(403, { error: 'totp' });
      const recovery = skip ? [] : auth.newRecoveryCodes();
      const password = await auth.hashPassword(body.password);
      const hashes = await Promise.all(recovery.map(auth.hashRecoveryCode));
      // Two finishes at once (Confirm, then Skip): only the first claims. The claim is taken in one step (setIf), so
      // this holds when the store waits on a database between reading and writing.
      const was = await store.get('claimed');
      if ((await isClaimed(store)) || !(await store.setIf('claimed', was, String(Math.floor(now() / 1000))))) return json(409, { error: 'claimed' });
      // The code that claimed, written first: if a later write fails, the site is claimed with this code, and a new
      // code (`setup --new-code`) still opens the claim again.
      await store.set('setup_hash', o.setup);
      await store.set('setup_used', JSON.stringify([...new Set([...JSON.parse((await store.get('setup_used')) || '[]'), o.setup])]));
      // A new claim (a new setup code from `npx goose-tools setup --new-code`) replaces every sign-in setting.
      for (const name of ['totp', 'totp_step', 'recovery', 'devices', 'fails', 'fails_known']) await store.remove(name);
      await store.dropAllSessions();
      await store.set('password', password);
      if (!skip) {
        await store.set('totp', pending.key);
        await store.set('totp_step', String(step));
        await store.set('recovery', JSON.stringify(hashes));
      }
      await store.remove('pending_totp');
      return json(200, { recovery }, { 'set-cookie': await signedIn(request, store, url) });
    }

    if (route === '/login') {
      if (!(await isClaimed(store))) return json(409, { error: 'not_claimed' });
      // A browser that signed in before has its own count, so strangers' tries never make the owner wait.
      const fails = (await knownDevice(request, store)) ? 'fails_known' : 'fails';
      // Counted before the slow check, in one step with the wait check, so tries sent at once cannot all start before
      // the wait. Cleared on success.
      const wait = await countTry(store, fails);
      if (wait) return json(429, { error: 'wait', seconds: wait });
      if (!(await auth.checkPassword(String(body.password ?? ''), (await store.get('password')) || ''))) return json(403, { error: 'password' });
      const code = String(body.code ?? '').trim();
      let ok = false;
      if (!(await store.get('totp'))) {
        ok = true; // two-factor skipped at setup: the password alone
      } else if (/^\d[\d\s]{5,}$/.test(code)) {
        const step = await auth.totpStep((await store.get('totp')) || '', code, now());
        // Each code works once: a step at or before the last one used is refused, and two sign-ins at once with the
        // same code cannot both move it on.
        const last = await store.get('totp_step');
        ok = step >= 0 && step > Number(last || -1) && (await store.setIf('totp_step', last, String(step)));
      } else if (code) {
        // Each recovery code works once, also when two sign-ins send it at once.
        const h = await auth.hashRecoveryCode(code);
        for (let tries = 0; tries < 5 && !ok; tries++) {
          const raw = await store.get('recovery');
          const hashes = JSON.parse(raw || '[]');
          const i = hashes.indexOf(h);
          if (i < 0) break;
          hashes.splice(i, 1);
          ok = await store.setIf('recovery', raw, JSON.stringify(hashes));
        }
      }
      if (!ok) return json(403, { error: 'code' }); // counted above
      await store.remove(fails);
      const left = JSON.parse((await store.get('recovery')) || '[]').length;
      return json(200, { ok: true, recoveryLeft: left }, { 'set-cookie': await signedIn(request, store, url) });
    }

    return json(404, { error: 'not_found' });
  }

  /**
   * Claimed with the setup code in the route. A code never used before (`setup --new-code`) opens the claim again, so
   * an owner who lost the password or the data file can start over: changing the route already takes access to the
   * site's code. A code used before (a deploy rolled back) does not.
   * @param {Store} store
   */
  async function isClaimed(store) {
    if (!(await store.get('claimed'))) return false;
    const claimedWith = await store.get('setup_hash');
    if (!claimedWith || claimedWith === o.setup) return true;
    return JSON.parse((await store.get('setup_used')) || '[]').includes(o.setup);
  }

  /**
   * A new session, and a device cookie for a browser not yet known (auth.js, "Known browsers").
   * @param {Request} request
   * @param {Store} store
   * @param {URL} url
   * @returns {Promise<string[]>} Set-Cookie values.
   */
  async function signedIn(request, store, url) {
    const { token, hash } = await auth.newSession();
    await store.addSession(hash, Math.floor(now() / 1000) + auth.SESSION_DAYS * 86400);
    const cookies = [auth.sessionCookie(url, token)];
    if (!(await knownDevice(request, store))) {
      const { token: t } = await auth.newSession(); // the same 256 random bits
      const list = JSON.parse((await store.get('devices')) || '[]');
      await store.set('devices', JSON.stringify([await auth.deviceHash(t), ...list].slice(0, auth.DEVICES)));
      cookies.push(auth.deviceCookie(url, t));
    }
    return cookies;
  }

  /**
   * The request comes from a browser that signed in before.
   * @param {Request} request
   * @param {Store} store
   */
  async function knownDevice(request, store) {
    const token = auth.readDeviceToken(request);
    return Boolean(token) && JSON.parse((await store.get('devices')) || '[]').includes(await auth.deviceHash(token));
  }

  /**
   * Count a try, unless it must wait: the seconds left to wait (the try is not counted), or 0 (counted). The count is
   * written only if no other try changed it meanwhile (setIf), so tries sent at once are each counted.
   * @param {Store} store
   * @param {string} name 'fails' or 'fails_known'.
   */
  async function countTry(store, name) {
    for (let tries = 0; tries < 20; tries++) {
      const raw = await store.get(name);
      const f = JSON.parse(raw || '{"n":0,"last":0}');
      const t = Math.floor(now() / 1000);
      if (f.n >= FREE_TRIES) {
        const wait = Math.max(0, f.last + Math.min(2 ** (f.n - FREE_TRIES), MAX_WAIT) - t);
        if (wait) return wait;
      }
      if (await store.setIf(name, raw, JSON.stringify({ n: f.n + 1, last: t }))) return 0;
    }
    return 1; // Too many tries at this moment: wait a second.
  }

  /**
   * @param {Request} request
   * @param {Store} store
   */
  async function stateOf(request, store) {
    const claimed = await isClaimed(store);
    const token = auth.readSessionToken(request);
    const signedIn = claimed && Boolean(token) && Boolean(await store.session(await auth.sessionHash(token)));
    // Whether sign-in asks for a code after the password (two-factor can be skipped at setup).
    return { claimed, signedIn, twoFactor: Boolean(await store.get('totp')) };
  }

  return {
    handle,
    /** Next.js App Router: `export const { GET, POST } = site(...)` in app/%5Fgt/[[...path]]/route.js. */
    GET: async (/** @type {Request} */ r) => (await handle(r)) ?? plain(404, ''),
    POST: async (/** @type {Request} */ r) => (await handle(r)) ?? plain(404, ''),
    HEAD: async (/** @type {Request} */ r) => (await handle(r)) ?? plain(404, ''),
  };
}

/** The data file could not open (already logged). */
class StoreError extends Error {
  /** @param {string} file */
  constructor(file) {
    super(`goose-tools: cannot open the data file ${file}`);
    this.file = file;
  }
}

/**
 * Sent from a page of this site, by the browser's own headers.
 * @param {Request} request
 * @param {URL} url
 */
function sameSite(request, url) {
  const site = request.headers.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  const origin = request.headers.get('origin');
  return !origin || origin === url.origin;
}

/** @param {Request} request */
async function readJson(request) {
  try {
    if ((parseInt(request.headers.get('content-length') ?? '', 10) || 0) > MAX_BODY) return null;
    const raw = await readBody(request, MAX_BODY);
    if (raw === null) return null;
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** The page script once the day's cap is reached. */
const NO_COUNT_JS = '// Counting stopped for today at the daily limit. It starts again at midnight UTC.\n';

const SAFE = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin' };

/**
 * @param {number} status
 * @param {object} body
 * @param {Record<string, string | string[]>} [extra]
 */
function json(status, body, extra = {}) {
  const headers = new Headers({ ...SAFE, 'content-type': 'application/json' });
  for (const [k, v] of Object.entries(extra)) for (const x of [v].flat()) headers.append(k, x);
  return new Response(JSON.stringify(body), { status, headers });
}

/** @param {string} body @param {number} [status] */
function html(body, status = 200) {
  return new Response(body, { status, headers: { ...SAFE, 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" } });
}

/** @param {number} status @param {string} body */
function plain(status, body) {
  return new Response(body, { status, headers: { ...SAFE, 'content-type': 'text/plain; charset=utf-8' } });
}
