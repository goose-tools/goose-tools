/**
 * The check page's client: one check, start to finish, in the visitor's browser.
 *
 * 1. Ask the Worker for the page, robots.txt, sitemap.xml and llms.txt.
 * 2. Ask it for the page's own scripts, when the page loads any.
 * 3. Run every check here (analyze.js) and shape the result for the page (view.js).
 *
 * Nothing leaves the browser except the two requests to the Worker.
 */
import { unframe } from './frame.js';
import { analyze, scriptUrls } from './analyze.js';
import { MAX_SCRIPTS } from './worker.js';
import { view } from './view.js';
import { validateTarget } from './guard.js';

export const ENDPOINT = '/check/fetch';

/** A check that could not start or could not reach the Worker. `code` picks the sentence (copy.addressProblem). */
export class CheckError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.name = 'CheckError';
    this.code = code;
  }
}

/**
 * What the visitor typed, as a URL to check. "yourproduct.dev" becomes "https://yourproduct.dev/".
 * @param {string} input
 * @returns {string}
 * @throws {CheckError}
 */
export function normalize(input) {
  const raw = String(input ?? '').trim();
  if (!raw || /\s/.test(raw)) throw new CheckError('bad_url');
  // A scheme is kept as typed (the guard refuses anything but http and https); without one, https.
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw;
  const t = validateTarget(withScheme);
  if (!t.ok) {
    // A name with no dot ("yourproduct") is most likely a typo, not a private network. localhost stays as it is.
    const host = (() => {
      try {
        return new URL(withScheme).hostname;
      } catch {
        return '';
      }
    })();
    // "localhost:3000": the name is the real problem, not the port.
    if (t.code === 'bad_port' && host) {
      const bare = validateTarget('https://' + host + '/');
      if (!bare.ok) throw new CheckError(bare.code);
    }
    const typo = (t.code === 'bad_hostname' || t.code === 'blocked_host') && host && !host.includes('.') && !host.includes(':') && host !== 'localhost';
    throw new CheckError(typo ? 'bad_url' : t.code);
  }
  return t.url.href;
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {string} endpoint
 * @param {object} body
 * @returns {Promise<import('./frame.js').Part[]>}
 * @throws {CheckError}
 */
async function call(fetchImpl, endpoint, body) {
  let res;
  try {
    res = await fetchImpl(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new CheckError('service');
  }
  if (res.status === 429) throw new CheckError('rate_limited');
  if (!res.ok) {
    const err = await res.json().catch(() => null);
    const code = err && err.error && typeof err.error.code === 'string' ? err.error.code : 'service';
    throw new CheckError(res.status === 400 ? code : 'service');
  }
  try {
    return unframe(await res.arrayBuffer());
  } catch {
    throw new CheckError('service');
  }
}

/**
 * Run one check.
 * @param {string} input What the visitor typed.
 * @param {object} [opts]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {string} [opts.endpoint]
 * @param {(step: number) => void} [opts.onStep] 0: site files, 1: scripts, 2: the checks.
 * @param {() => number} [opts.now] Unix seconds.
 * @param {number} [opts.maxPageBytes] Refuse a larger page (CheckError too_large). The check page sets none;
 *   the chat-app server sets one to stay inside the Workers CPU limit.
 * @param {number} [opts.maxScriptBytes] Scripts past this many bytes in all are left unread (Couldn't check).
 * @param {number} [opts.scriptLimit] Read up to this many of the page's scripts, 8 per request (default 8). The check
 *   page reads up to PAGE_MAX_SCRIPTS, so a page with many scripts gets a full answer, not Couldn't check.
 * @returns {Promise<ReturnType<typeof view>>}
 * @throws {CheckError}
 */
export async function runCheck(input, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const endpoint = opts.endpoint ?? ENDPOINT;
  const onStep = opts.onStep ?? (() => {});
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));

  const url = normalize(input);
  onStep(0);
  const site = await call(fetchImpl, endpoint, { url });
  const page = site.find((p) => p.name === 'page');
  if (opts.maxPageBytes !== undefined && page && !page.error && page.bytes && page.bytes.byteLength > opts.maxPageBytes) throw new CheckError('too_large');

  onStep(1);
  /** @type {import('./frame.js').Part[] | null} */
  let scripts = [];
  const wanted = page && !page.error ? scriptUrls(page, opts.scriptLimit) : [];
  const batches = [];
  for (let i = 0; i < wanted.length; i += MAX_SCRIPTS) batches.push(wanted.slice(i, i + MAX_SCRIPTS));
  const read = await Promise.all(batches.map(async (batch) => {
    try {
      return await call(fetchImpl, endpoint, { url: page.url, scripts: batch });
    } catch (e) {
      // The site was read; only these scripts were not. Their keys show as Couldn't check.
      return batch.map((u) => ({ name: 'script', url: u, error: { code: e instanceof CheckError ? e.code : 'service', reason: '' }, bytes: null }));
    }
  }));
  scripts = read.flat();

  if (opts.maxScriptBytes !== undefined) {
    let used = 0;
    scripts = scripts.map((s) => {
      if (s.error || !s.bytes) return s;
      used += s.bytes.byteLength;
      return used > /** @type {number} */ (opts.maxScriptBytes) ? { ...s, error: { code: 'too_large', reason: '' }, bytes: null } : s;
    });
  }

  onStep(2);
  return view(analyze(site, page && !page.error ? scripts : null), now());
}
