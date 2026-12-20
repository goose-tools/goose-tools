// Goose Tools Pro on the owner's own site: the same license keys and license server as Pro for WordPress
// (goose-tools/worker, https://updates.goosetools.app). One key covers WordPress and other sites, counted by site.
//
// What leaves the site, and only after the owner enters a key in the dashboard: the key, the site's address and,
// twice a day, the key and this site's activation ID. No visitor data, ever.
//
// Rules, as Pro for WordPress (goose-tools-pro License/State.php):
// - Pro runs while the license is active (paid, or in its trial).
// - A server that cannot be reached never turns Pro off: the last known status is kept, and the check is tried again
//   an hour later.
// - Checked at most every 12 hours, when the owner opens the dashboard. No scheduler.
// - Pro's features: 2 years of history (the store keeps 2 years once the site has had Pro, limits.js keepDays).

import { PRO_KEEP_DAYS } from './limits.js';

export const LICENSE_SERVER = 'https://updates.goosetools.app';
/** Seconds between license checks. */
export const CHECK_EVERY = 12 * 3600;
/** Seconds before trying again after the license server could not be reached. */
export const RETRY_AFTER = 3600;
const TIMEOUT_MS = 8000;
const SETTING = 'license';

/**
 * @typedef {object} LicenseState
 * @property {string} [key]
 * @property {string} [instance] Activation ID from the license server.
 * @property {string} [status] active | expired | trial_ended | disabled | invalid
 * @property {string} [variant] For example "5 sites, annual".
 * @property {string|null} [expiresAt]
 * @property {string|null} [trialEndsAt]
 * @property {boolean} [ending] Canceled: will not renew.
 * @property {number} [limit] Sites the license covers.
 * @property {number} [used] Sites activated.
 * @property {number} [checkedAt] Unix seconds of the last check (reached or not).
 * @property {string} [error] Last error code: 'unreachable', or the server's.
 */

/**
 * @typedef {object} Server
 * @property {string} [server] License server base URL.
 * @property {typeof fetch} [fetch]
 * @property {number} now Milliseconds.
 */

/** @param {any} store @returns {Promise<LicenseState>} */
export async function readLicense(store) {
  try {
    const s = JSON.parse((await store.get(SETTING)) || '{}');
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
}

/** Whether Pro features run. @param {LicenseState} s */
export function proOn(s) {
  return Boolean(s.key && s.instance && s.status === 'active');
}

/**
 * What the dashboard shows. Never the whole key: its last group only.
 * @param {LicenseState} s
 */
export function licenseView(s) {
  if (!s.key) return { pro: false, status: 'none' };
  return {
    pro: proOn(s),
    status: s.status || 'unknown',
    keyEnd: s.key.slice(-5),
    variant: s.variant || '',
    expiresAt: s.expiresAt ?? null,
    trialEndsAt: s.trialEndsAt ?? null,
    ending: Boolean(s.ending),
    sites: { used: s.used ?? null, limit: s.limit ?? null },
    checkedAt: s.checkedAt ?? null,
    unreachable: s.error === 'unreachable',
  };
}

/** Upper case, spaces out. The license server checks the rest. @param {unknown} key */
export function cleanKey(key) {
  const k = String(key ?? '').replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9-]{8,64}$/.test(k) ? k : '';
}

/**
 * Activate this site with a key.
 * @param {any} store
 * @param {unknown} key
 * @param {string} siteUrl The site's address, such as https://yourproduct.dev.
 * @param {Server} o
 * @returns {Promise<{ok: true, license: ReturnType<typeof licenseView>} | {ok: false, error: string}>}
 */
export async function activate(store, key, siteUrl, o) {
  const k = cleanKey(key);
  if (!k) return { ok: false, error: 'invalid_request' };
  const r = await post(o, '/v1/activate', { license_key: k, site_url: siteUrl });
  if (!r) return { ok: false, error: 'unreachable' };
  if (!r.ok || typeof r.instance_id !== 'string') return { ok: false, error: typeof r.error === 'string' ? r.error : 'activation_failed' };
  // A site that had another key frees that activation first, so it does not count against the old license.
  const before = await readLicense(store);
  if (before.key && before.instance && before.key !== k) await post(o, '/v1/deactivate', { license_key: before.key, instance_id: before.instance });
  const s = fromSummary({ key: k, instance: r.instance_id }, r.license, o.now);
  await save(store, s);
  return { ok: true, license: licenseView(s) };
}

/**
 * Free this site's activation and forget the key. The key is forgotten even when the server cannot be reached.
 * @param {any} store
 * @param {Server} o
 */
export async function deactivate(store, o) {
  const s = await readLicense(store);
  if (s.key && s.instance) await post(o, '/v1/deactivate', { license_key: s.key, instance_id: s.instance });
  await store.remove(SETTING);
}

/**
 * Check the license when a check is due (every 12 hours; an hour after the server could not be reached).
 * @param {any} store
 * @param {Server & {force?: boolean}} o
 * @returns {Promise<LicenseState>}
 */
export async function refresh(store, o) {
  const s = await readLicense(store);
  if (!s.key || !s.instance) return s;
  const t = Math.floor(o.now / 1000);
  const wait = s.error === 'unreachable' ? RETRY_AFTER : CHECK_EVERY;
  if (!o.force && s.checkedAt && t - s.checkedAt < wait) return s;
  const r = await post(o, '/v1/check', { license_key: s.key, instance_id: s.instance, version: 'package' });
  const next = r && r.ok && r.license && typeof r.license.status === 'string' ? fromSummary(s, r.license, o.now) : { ...s, checkedAt: t, error: 'unreachable' }; // keep the last known status
  await save(store, next);
  return next;
}

/**
 * Store the license. While Pro is on, the store keeps 2 years of history, and keeps them after Pro ends.
 * @param {any} store
 * @param {LicenseState} s
 */
async function save(store, s) {
  await store.set(SETTING, JSON.stringify(s));
  if (proOn(s)) await store.set('keep_days', String(PRO_KEEP_DAYS));
}

/**
 * @param {LicenseState} base
 * @param {any} l The server's license summary.
 * @param {number} now Milliseconds.
 * @returns {LicenseState}
 */
function fromSummary(base, l, now) {
  return {
    key: base.key,
    instance: base.instance,
    status: String(l?.status ?? 'unknown'),
    variant: typeof l?.variant === 'string' ? l.variant : base.variant || '',
    expiresAt: l?.expires_at ?? null,
    trialEndsAt: l?.trial_ends_at ?? null,
    ending: Boolean(l?.ending),
    limit: Number.isInteger(l?.activation_limit) ? l.activation_limit : base.limit,
    used: Number.isInteger(l?.activation_usage) ? l.activation_usage : base.used,
    checkedAt: Math.floor(now / 1000),
    error: typeof l?.error === 'string' ? l.error : '',
  };
}

/**
 * POST JSON to the license server. The decoded answer, or null when it cannot be reached or answers nonsense.
 * @param {Server} o
 * @param {string} path
 * @param {object} data
 */
async function post(o, path, data) {
  try {
    const res = await (o.fetch ?? fetch)((o.server ?? LICENSE_SERVER).replace(/\/+$/, '') + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
    });
    const body = await res.json();
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}
