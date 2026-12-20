/**
 * The check Worker: `POST /check/fetch`. The same Worker serves the check page at /check/ (static assets).
 *
 * The check page sends a URL. The Worker fetches what the page cannot fetch itself (other sites
 * do not allow it across origins) and returns the bytes as fetched. The page runs every check.
 * Nothing from a check is stored, apart from the 10-minute cache below.
 *
 * Two calls make one check:
 * 1. `{ "url": "https://site.example/" }`: the page, then robots.txt, sitemap.xml and llms.txt
 *    from the origin the page ended on.
 * 2. `{ "url": "<the page's final URL>", "scripts": ["https://site.example/assets/app.js", ...] }`:
 *    up to 8 scripts the page loads from its own host, to look for keys in public JavaScript.
 *
 * Limits (spec/standalone.md section 3), on top of check/src/guard.js for every hop:
 * - a per-visitor rate limit when the RATE_LIMITER binding is present (Workers Rate Limiting API,
 *   approximate and per Cloudflare location; whether the Free plan has it is confirmed by the
 *   deployed test, risk 3 in the spec);
 * - 45 subrequests a call, under the Free plan's 50;
 * - a 10-minute cache per request (Cache API, per data center, custom domains only).
 *
 * The User-Agent names the check and links to it. Crawler identities (GPTBot and others) are never
 * sent from here: a site the visitor has not proved is theirs must not see them.
 *
 * Response: application/octet-stream in the frame format of check/src/frame.js, or JSON
 * `{ error: { code, reason } }` with a 4xx status.
 */
import { guardedFetch, validateTarget, GuardError } from './guard.js';
import { frame } from './frame.js';

export const USER_AGENT = 'GooseToolsCheck/1.0 (+https://goosetools.app/check)';
export const MAX_SCRIPTS = 8;
export const MAX_SUBREQUESTS = 45;
export const CACHE_SECONDS = 600;
export const FETCH_PATH = '/check/fetch';
const MAX_REQUEST_BYTES = 16 * 1024;
const SITE_FILES = /** @type {const} */ ([
  ['robots', '/robots.txt'],
  ['sitemap', '/sitemap.xml'],
  ['llms', '/llms.txt'],
]);

/**
 * @typedef {object} Env
 * @property {{limit: (o: {key: string}) => Promise<{success: boolean}>}} [RATE_LIMITER]
 * @property {string} [ALLOWED_ORIGINS] Comma-separated origins allowed to call across origins,
 *   for local development. The check page itself is same-origin and needs none.
 */

/**
 * @typedef {object} Deps For tests. Production passes none.
 * @property {typeof fetch} [fetchImpl]
 * @property {(url: string | URL) => any} [validate]
 * @property {Cache | null} [cache]
 * @property {number} [pageMaxBytes] Read at most this much of the page (the chat-app server's limit, plus one byte
 *   so a page over it shows as larger). Default 2 MB.
 * @property {number} [scriptMaxBytes] Read at most this much of each script. Default 2 MB.
 */

export default {
  /**
   * @param {Request} request
   * @param {Env} env
   * @param {{waitUntil?: (p: Promise<unknown>) => void}} [ctx]
   */
  fetch(request, env, ctx) {
    return handle(request, env, ctx);
  },
};

/**
 * @param {Request} request
 * @param {Env} env
 * @param {{waitUntil?: (p: Promise<unknown>) => void}} [ctx]
 * @param {Deps} [deps]
 * @returns {Promise<Response>}
 */
export async function handle(request, env = {}, ctx = {}, deps = {}) {
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);
  if (url.pathname !== FETCH_PATH) return fail(404, 'not_found', 'Not found.', cors);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return fail(405, 'method', 'Use POST.', { ...cors, allow: 'POST, OPTIONS' });

  /** @type {{url?: unknown, scripts?: unknown}} */
  let input;
  try {
    const raw = await request.text();
    if (raw.length > MAX_REQUEST_BYTES) return fail(413, 'too_large', 'The request is too large.', cors);
    input = JSON.parse(raw);
  } catch {
    return fail(400, 'bad_request', 'Send JSON with a url.', cors);
  }
  if (!input || typeof input.url !== 'string') return fail(400, 'bad_request', 'Send JSON with a url.', cors);

  const target = validateTarget(input.url.trim());
  if (!target.ok) return fail(400, target.code, target.reason, cors);

  /** @type {URL[] | null} */
  let scripts = null;
  if (input.scripts !== undefined) {
    if (!Array.isArray(input.scripts) || input.scripts.length === 0 || input.scripts.length > MAX_SCRIPTS) {
      return fail(400, 'bad_request', `Send 1 to ${MAX_SCRIPTS} script URLs.`, cors);
    }
    scripts = [];
    for (const s of input.scripts) {
      const check = typeof s === 'string' ? validateTarget(s) : null;
      if (!check || !check.ok || !sameSite(check.url, target.url)) {
        return fail(400, 'bad_script', 'Scripts must be on the same site as the page.', cors);
      }
      scripts.push(check.url);
    }
  }

  if (env.RATE_LIMITER) {
    const who = request.headers.get('cf-connecting-ip') || 'unknown';
    const { success } = await env.RATE_LIMITER.limit({ key: who });
    if (!success) return fail(429, 'rate_limited', 'Too many checks in a minute. Wait a minute, then check again.', { ...cors, 'retry-after': '60' });
  }

  const cache = deps.cache !== undefined ? deps.cache : globalThis.caches ? /** @type {any} */ (caches).default : null;
  const key = cache ? await cacheKey(url, target.url, scripts) : null;
  if (cache && key) {
    const hit = await cache.match(key).catch(() => undefined);
    if (hit) return withHeaders(hit, { ...cors, 'x-gt-cache': 'hit' });
  }

  const budget = counted(deps.fetchImpl ?? globalThis.fetch.bind(globalThis), MAX_SUBREQUESTS);
  const opts = { headers: { 'user-agent': USER_AGENT, accept: '*/*' }, fetchImpl: budget, ...(deps.validate ? { validate: deps.validate } : {}) };

  const parts = scripts
    ? await fetchScripts(scripts, deps.scriptMaxBytes ? { ...opts, maxBytes: deps.scriptMaxBytes } : opts)
    : await fetchSite(target.url, opts, deps.pageMaxBytes);
  const body = frame(parts);
  const res = new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/octet-stream', 'cache-control': `private, max-age=${CACHE_SECONDS}` },
  });
  if (cache && key) {
    const put = cache.put(key, new Response(body, { headers: { 'content-type': 'application/octet-stream', 'cache-control': `max-age=${CACHE_SECONDS}` } })).catch(() => {});
    if (ctx.waitUntil) ctx.waitUntil(put);
  }
  return withHeaders(res, { ...cors, 'x-gt-cache': 'miss' });
}

/**
 * The page first, then the three site files from the origin the page ended on.
 * @param {URL} url
 * @param {object} opts
 * @param {number} [pageMaxBytes]
 */
async function fetchSite(url, opts, pageMaxBytes) {
  const page = await one('page', url.href, pageMaxBytes ? { ...opts, maxBytes: pageMaxBytes } : opts);
  const origin = new URL(page.head.error ? url.href : page.head.url).origin;
  const files = await Promise.all(SITE_FILES.map(([name, path]) => one(name, origin + path, opts)));
  return [page, ...files];
}

/**
 * Scripts, fetched at the same time (the platform allows six open at once), 2 MB each.
 * @param {URL[]} scripts
 * @param {object} opts
 */
function fetchScripts(scripts, opts) {
  return Promise.all(scripts.map((s) => one('script', s.href, opts)));
}

/**
 * @param {string} name
 * @param {string} url
 * @param {object} opts
 * @returns {Promise<{head: import('./frame.js').PartHead, body?: Uint8Array}>}
 */
async function one(name, url, opts) {
  try {
    const r = await guardedFetch(url, opts);
    /** @type {[string, string][]} */
    const headers = [];
    r.headers.forEach((v, k) => {
      if (k !== 'set-cookie') headers.push([k, v]);
    });
    return { head: { name, url: r.url, status: r.status, headers, truncated: r.truncated, redirects: r.redirects }, body: r.body };
  } catch (err) {
    const e = err instanceof GuardError ? err : new GuardError('fetch_failed', 'The site could not be reached.');
    return { head: { name, url, error: { code: e.code, reason: e.message } } };
  }
}

/**
 * A fetch that refuses past a number of calls, so one check stays under the subrequest limit.
 * @param {typeof fetch} f
 * @param {number} max
 * @returns {typeof fetch}
 */
function counted(f, max) {
  let n = 0;
  return /** @type {typeof fetch} */ (
    (input, init) => {
      if (++n > max) return Promise.reject(new Error('subrequest budget'));
      return f(input, init);
    }
  );
}

/**
 * Same host, or a host under the page's domain (www stripped): app.js on cdn.site.example is
 * allowed for www.site.example. Other sites' scripts are not fetched.
 * @param {URL} script
 * @param {URL} page
 */
export function sameSite(script, page) {
  const base = page.hostname.replace(/^www\./, '');
  return script.hostname === page.hostname || script.hostname === base || script.hostname.endsWith('.' + base);
}

/**
 * @param {URL} self
 * @param {URL} target
 * @param {URL[] | null} scripts
 */
async function cacheKey(self, target, scripts) {
  const raw = JSON.stringify([target.href, scripts ? scripts.map((s) => s.href) : null]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return new Request(new URL(FETCH_PATH + '/cache/' + hex, self.origin).href, { method: 'GET' });
}

/**
 * @param {Request} request
 * @param {Env} env
 * @returns {Record<string, string>}
 */
function corsHeaders(request, env) {
  const origin = request.headers.get('origin');
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', vary: 'origin' };
}

/**
 * @param {number} status
 * @param {string} code
 * @param {string} reason
 * @param {Record<string, string>} headers
 */
function fail(status, code, reason, headers) {
  return new Response(JSON.stringify({ error: { code, reason } }), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/**
 * @param {Response} res
 * @param {Record<string, string>} extra
 */
function withHeaders(res, extra) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(extra)) out.headers.set(k, v);
  return out;
}
