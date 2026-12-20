// Limits and day helpers both stores share (store.js for the SQLite file, store-pg.js for the site's own Postgres).
// Kept apart so a site on Postgres never loads node:sqlite.

/** Days of history kept on the free plan (spec section 4: 6 months). */
export const KEEP_DAYS = 183;
/**
 * Days of history kept once the site has had Pro (2 years, spec section 4). Never lowered on its own when Pro ends,
 * so nothing Pro recorded is deleted and Pro picks up where it stopped. Kept in the setting keep_days.
 */
export const PRO_KEEP_DAYS = 731;

/** Days kept, from the keep_days setting: 6 months, or 2 years once the site has had Pro. @param {unknown} v */
export function keepDays(v) {
  return Number(v) === PRO_KEEP_DAYS ? PRO_KEEP_DAYS : KEEP_DAYS;
}
/** Distinct keys counted a day per kind in CAPPED; past this, new keys count under "(other)" so the file cannot be flooded. */
export const MAX_KEYS_A_DAY = 2000;
/**
 * Size of the totals table in the site's own Postgres past which new keys of CAPPED kinds count as "(other)", so
 * made-up beacons cannot fill the owner's database (Supabase's free plan turns the whole database read-only near a
 * full disk). Checked once a day per process.
 */
export const MAX_TABLE_BYTES = 200 * 1024 * 1024;
/** Keys per kind the dashboard reads for a period (store.sums), as many as the plugin's speed report lists. */
export const SUM_KEYS = 5000;
/**
 * Kinds whose keys come from what a beacon sends (paths, hosts, campaign tags), so they are capped a day. The other
 * kinds have a fixed set of keys (countries, devices, hours, histogram buckets). See collect.js for every kind.
 */
export const CAPPED = new Set(['page', 'continued', 'source', 'speed', ...['lcp', 'inp', 'cls', 'ttfb'].flatMap((m) => ['good', 'ni', 'poor'].map((r) => `speed.${m}.${r}`)), 'ttfb.ms', 'ttfb.n', 'script.ms', 'script.views', 'script.inp', 'load.ms', 'call.ms', 'call.n']);

/**
 * The daily cap on counted views (spec/standalone-database.md section 5), when the route sets `cap`. Each counted
 * view also adds 1 to COUNTED 'all', in the same statement. A process that sees the cap reached writes CAP <cap>
 * once, so the dashboard can tell the days counting stopped and at which cap.
 */
export const COUNTED = 'counted';
export const CAP = 'cap';

/** Seconds from `ms` to the next midnight UTC, at least 1. @param {number} ms */
export function toMidnight(ms) {
  return Math.max(1, Math.ceil((Date.parse(today(ms) + 'T00:00:00Z') + 86_400_000 - ms) / 1000));
}

/**
 * @param {string} day YYYY-MM-DD
 * @param {number} days
 */
export function shiftDay(day, days) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** @param {number} [ms] */
export function today(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}
