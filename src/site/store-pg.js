// The site's own data in the site's own Postgres database (Supabase is Postgres), through the database client the
// site already has: `site({ setup, db })`. Design: spec/standalone-database.md in the goose-tools repo. The same calls
// and results as store.js (the SQLite file), so the route, the reports and the tests do not change.
//
// Clients: pg (node-postgres) and the Pool from @neondatabase/serverless (db.query, rows in .rows), Postgres.js
// (db.unsafe, rows as an array) and neon() over HTTP (db.query, rows as an array). Every statement is a plain string
// with $1 parameters, never a value written into the SQL, and never a prepared statement, so Supabase's transaction
// pooler works.
//
// Tables, in a schema of their own, goose_tools, so Supabase's Data API never serves them (it serves `public`), with
// row level security on and no policies, in case the owner ever exposes the schema:
// - totals (day, kind, key, n), settings (name, value), sessions (hash, expires), as in store.js.
import { MAX_KEYS_A_DAY, MAX_TABLE_BYTES, SUM_KEYS, CAPPED, COUNTED, keepDays, shiftDay } from './limits.js';

const S = 'goose_tools';

/**
 * Creates what is missing, once per process, in one statement (one round trip). Each step runs only when needed: a
 * schema and tables that are there need no create rights, and turning on row level security, which locks the table,
 * runs only where it is off (tables made before, or by hand).
 */
const SCHEMA = `DO $gt$ BEGIN
IF to_regnamespace('${S}') IS NULL THEN CREATE SCHEMA IF NOT EXISTS ${S}; END IF;
IF to_regclass('${S}.totals') IS NULL THEN CREATE TABLE IF NOT EXISTS ${S}.totals (day text NOT NULL, kind text NOT NULL, key text NOT NULL, n bigint NOT NULL, PRIMARY KEY (day, kind, key)); END IF;
IF to_regclass('${S}.settings') IS NULL THEN CREATE TABLE IF NOT EXISTS ${S}.settings (name text PRIMARY KEY, value text NOT NULL); END IF;
IF to_regclass('${S}.sessions') IS NULL THEN CREATE TABLE IF NOT EXISTS ${S}.sessions (hash text PRIMARY KEY, expires bigint NOT NULL); END IF;
IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = '${S}.totals'::regclass) THEN ALTER TABLE ${S}.totals ENABLE ROW LEVEL SECURITY; END IF;
IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = '${S}.settings'::regclass) THEN ALTER TABLE ${S}.settings ENABLE ROW LEVEL SECURITY; END IF;
IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = '${S}.sessions'::regclass) THEN ALTER TABLE ${S}.sessions ENABLE ROW LEVEL SECURITY; END IF;
END $gt$`;

/**
 * One page view's counts in one statement. New keys of a capped kind past MAX_KEYS_A_DAY that day count as '(other)',
 * as store.js add() does: existing keys of the kind are counted, and each new key gets the next place (keys sent twice
 * in one view share a place).
 * Rows are written in one fixed order, so views at once that share rows (a country, a device, the home page) take
 * their locks in the same order and never deadlock.
 * It returns the day's counted views after this one (COUNTED 'all', 0 without that row), for the daily cap.
 * $1 day, $2 kinds, $3 keys, $4 counts, $5 capped (per row), $6 MAX_KEYS_A_DAY, $7 COUNTED.
 */
const ADD = `WITH v AS (SELECT * FROM unnest($2::text[], $3::text[], $4::bigint[], $5::boolean[]) AS v(kind, key, n, capped)),
fresh AS (SELECT v.*, v.capped AND NOT EXISTS (SELECT 1 FROM ${S}.totals t WHERE t.day = $1 AND t.kind = v.kind AND t.key = v.key) AS new FROM v),
have AS (SELECT kind, COUNT(*) AS c FROM ${S}.totals WHERE day = $1 AND kind IN (SELECT kind FROM fresh WHERE new) GROUP BY kind),
placed AS (SELECT f.kind, f.key, f.n, CASE WHEN f.new THEN COALESCE(h.c, 0) + DENSE_RANK() OVER (PARTITION BY f.kind, f.new ORDER BY f.key) ELSE 0 END AS place FROM fresh f LEFT JOIN have h ON h.kind = f.kind),
b AS (SELECT kind, CASE WHEN place > $6 THEN '(other)' ELSE key END AS key, SUM(n) AS n FROM placed GROUP BY 1, 2),
w AS (INSERT INTO ${S}.totals (day, kind, key, n) SELECT $1, kind, key, n FROM b ORDER BY kind COLLATE "C", key COLLATE "C"
ON CONFLICT (day, kind, key) DO UPDATE SET n = ${S}.totals.n + excluded.n RETURNING kind, key, n)
SELECT COALESCE(MAX(n) FILTER (WHERE kind = $7 AND key = 'all'), 0)::float8 AS c FROM w`;

/** The SUM_KEYS largest keys of each kind over a period (store.js sumsSql). $1 from, $2 to, $3 kinds, $4 SUM_KEYS. */
const SUMS = `SELECT kind, key, n FROM (SELECT kind, key, SUM(n)::float8 AS n, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY SUM(n) DESC, key COLLATE "C") AS r
FROM ${S}.totals WHERE day >= $1 AND day <= $2 AND kind = ANY($3::text[]) GROUP BY kind, key) s WHERE r <= $4 ORDER BY kind COLLATE "C", key COLLATE "C"`;

/**
 * A function that runs one statement with the site's client and returns its rows.
 * @param {any} db
 * @returns {(text: string, values?: any[]) => Promise<any[]>}
 */
export function runner(db) {
  // query first: neon() has both, and its unsafe() only makes a fragment for its templates, without running anything.
  // Postgres.js has no query(); pg has no unsafe().
  if (db && typeof db.query === 'function') {
    return async (text, values = []) => {
      const r = await db.query(text, values);
      return Array.isArray(r) ? r : r.rows;
    };
  }
  if (db && typeof db.unsafe === 'function') return async (text, values = []) => Array.from(await db.unsafe(text, values));
  throw new Error('goose-tools: db must be a Postgres client: pg (a Pool or Client), Postgres.js, or Neon (neon() or its Pool).');
}

/**
 * The store, on the site's own Postgres.
 * @param {any} db The site's Postgres client.
 * @param {{maxBytes?: number}} [o] maxBytes: MAX_TABLE_BYTES, for tests.
 */
export function openPgStore(db, { maxBytes = MAX_TABLE_BYTES } = {}) {
  const run = runner(db);
  /** @type {Promise<void> | null} */
  let ready = null;
  let pruned = '';
  /** Whether the totals table had passed maxBytes at the day's check: then no new keys of CAPPED kinds that day. */
  let full = false;
  /** Runs once per process; tried again on the next call if it failed (the database was down). */
  const setup = () =>
    (ready ??= run(SCHEMA)
      .catch((e) => {
        // Two cold starts creating the tables at once: one of them loses the race, and the tables are there.
        if (e && (e.code === '23505' || e.code === '42P07' || e.code === '42P06')) return;
        throw e;
      })
      .then(
        () => {},
        (e) => {
          ready = null;
          throw e;
        },
      ));
  /** @param {string} text @param {any[]} [values] */
  const q = async (text, values) => {
    await setup();
    return run(text, values);
  };
  const num = (/** @type {any} */ v) => Number(v);

  return {
    db: null,

    /**
     * Add one page view's counts to a day, in one statement.
     * @param {string} day YYYY-MM-DD (UTC).
     * @param {[kind: string, key: string, n?: number][]} rows
     * @returns {Promise<number>} With a COUNTED row: the day's counted views after this one. Else 0.
     */
    async add(day, rows) {
      if (!rows.length) return 0;
      if (pruned !== day) {
        // Once a day per process: days past the history kept (6 months, or 2 years once the site has had Pro) and
        // expired sessions, and the table's size.
        const [k] = await q(`SELECT value FROM ${S}.settings WHERE name = 'keep_days'`);
        const [r] = await q(`WITH a AS (DELETE FROM ${S}.totals WHERE day < $1), b AS (DELETE FROM ${S}.sessions WHERE expires < $2) SELECT pg_total_relation_size('${S}.totals')::float8 AS size`, [shiftDay(day, -keepDays(k?.value)), Math.floor(Date.now() / 1000)]);
        full = num(r?.size ?? 0) > maxBytes;
        pruned = day;
      }
      const r = await q(ADD, [day, rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2] ?? 1), rows.map((r) => CAPPED.has(r[0])), full ? 0 : MAX_KEYS_A_DAY, COUNTED]);
      return num(r[0]?.c ?? 0);
    },

    /**
     * Totals between two days, inclusive.
     * @param {string} from
     * @param {string} to
     * @returns {Promise<{day: string, kind: string, key: string, n: number}[]>}
     */
    async totals(from, to) {
      const r = await q(`SELECT day, kind, key, n::float8 AS n FROM ${S}.totals WHERE day >= $1 AND day <= $2 ORDER BY day, kind COLLATE "C", key COLLATE "C"`, [from, to]);
      return r.map((x) => ({ day: x.day, kind: x.kind, key: x.key, n: num(x.n) }));
    },

    /**
     * @param {string} from
     * @param {string} to
     * @param {string[]} kinds
     * @returns {Promise<{kind: string, key: string, n: number}[]>}
     */
    async sums(from, to, kinds) {
      const r = await q(SUMS, [from, to, kinds, SUM_KEYS]);
      return r.map((x) => ({ kind: x.kind, key: x.key, n: num(x.n) }));
    },

    /**
     * @param {string} from
     * @param {string} to
     * @param {string} kind
     * @param {string[]} keys
     * @returns {Promise<{day: string, key: string, n: number}[]>}
     */
    async daily(from, to, kind, keys) {
      const r = await q(`SELECT day, key, n::float8 AS n FROM ${S}.totals WHERE day >= $1 AND day <= $2 AND kind = $3 AND key = ANY($4::text[]) ORDER BY day`, [from, to, kind, keys]);
      return r.map((x) => ({ day: x.day, key: x.key, n: num(x.n) }));
    },

    /**
     * @param {string} kind
     * @param {string} from
     * @param {string} to
     * @returns {Promise<{day: string, key: string, n: number}[]>}
     */
    async rows(kind, from, to) {
      const r = await q(`SELECT day, key, n::float8 AS n FROM ${S}.totals WHERE kind = $1 AND day >= $2 AND day <= $3`, [kind, from, to]);
      return r.map((x) => ({ day: x.day, key: x.key, n: num(x.n) }));
    },

    /** @returns {Promise<string>} */
    async firstDay() {
      const r = await q(`SELECT MIN(day) AS d FROM ${S}.totals`);
      return r[0]?.d ?? '';
    },

    /** @param {string} name @returns {Promise<string | null>} */
    async get(name) {
      const r = await q(`SELECT value FROM ${S}.settings WHERE name = $1`, [name]);
      return r.length ? r[0].value : null;
    },
    /** @param {string} name @param {string} value */
    async set(name, value) {
      await q(`INSERT INTO ${S}.settings (name, value) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET value = excluded.value`, [name, value]);
    },
    /** @param {string} name */
    async remove(name) {
      await q(`DELETE FROM ${S}.settings WHERE name = $1`, [name]);
    },
    /**
     * Set a setting only if it still holds `old` (null: not set), in one statement, so two requests at once cannot
     * both win (store.js setIf).
     * @param {string} name @param {string | null} old @param {string} value
     * @returns {Promise<boolean>} Whether it was set.
     */
    async setIf(name, old, value) {
      const r = old === null
        ? await q(`INSERT INTO ${S}.settings (name, value) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING RETURNING 1 AS ok`, [name, value])
        : await q(`UPDATE ${S}.settings SET value = $3 WHERE name = $1 AND value = $2 RETURNING 1 AS ok`, [name, old, value]);
      return r.length > 0;
    },

    /** @param {string} hash @param {number} expires Unix seconds. */
    async addSession(hash, expires) {
      await q(`INSERT INTO ${S}.sessions (hash, expires) VALUES ($1, $2)`, [hash, expires]);
    },
    /** @param {string} hash @returns {Promise<number | null>} */
    async session(hash) {
      const r = await q(`SELECT expires::float8 AS expires FROM ${S}.sessions WHERE hash = $1`, [hash]);
      const e = r.length ? num(r[0].expires) : 0;
      return e > Math.floor(Date.now() / 1000) ? e : null;
    },
    /** @param {string} hash */
    async dropSession(hash) {
      await q(`DELETE FROM ${S}.sessions WHERE hash = $1`, [hash]);
    },
    async dropAllSessions() {
      await q(`DELETE FROM ${S}.sessions`);
    },

    /** The site owns the client: closing it is the site's call. */
    close() {},
  };
}
