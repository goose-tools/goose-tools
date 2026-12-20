// The site's own data, in a SQLite file in the site (Node's built-in node:sqlite, Node 22.13 or later). Totals only:
// each page view adds to its day's counts in one upsert. No raw events, no visitor IDs, no rollup job.
//
// Tables:
// - totals (day, kind, key, n): one count per day and thing counted, for example ('2026-11-24', 'page', '/pricing', 12).
// - settings (name, value): the owner's sign-in (password hash, two-factor key, recovery codes), the site's steps.
// - sessions (hash, expires): signed-in browsers, by the SHA-256 of their cookie.
import fs from 'node:fs';
import path from 'node:path';
import * as sqlite from 'node:sqlite';
import { Worker } from 'node:worker_threads';

import { KEEP_DAYS, MAX_KEYS_A_DAY, SUM_KEYS, CAPPED, COUNTED, keepDays, shiftDay, today } from './limits.js';

export { KEEP_DAYS, MAX_KEYS_A_DAY, SUM_KEYS, CAPPED, shiftDay, today };

const Database = sqlite.Database ?? sqlite.DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS totals (day TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind, key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL) WITHOUT ROWID;
`;

/**
 * @param {string} file A path, or ':memory:' for tests.
 */
export function openStore(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  // The wait first: another process (a Next.js worker) may be creating the same file.
  // NORMAL: in WAL mode a commit does not wait for the disk; a power cut can lose only the last few counts.
  db.exec('PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;' + SCHEMA);

  const keyCount = db.prepare('SELECT COUNT(*) AS c FROM totals WHERE day = ? AND kind = ?');
  const hasKey = db.prepare('SELECT 1 FROM totals WHERE day = ? AND kind = ? AND key = ?');
  const countOf = db.prepare('SELECT n FROM totals WHERE day = ? AND kind = ? AND key = ?');
  const getSetting = db.prepare('SELECT value FROM settings WHERE name = ?');
  const putSetting = db.prepare('INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value');
  const dropSetting = db.prepare('DELETE FROM settings WHERE name = ?');
  let pruned = '';

  return {
    db,

    /**
     * Add one page view's counts to a day, in one statement.
     * @param {string} day YYYY-MM-DD (UTC).
     * @param {[kind: string, key: string, n?: number][]} rows
     * @returns {number} With a COUNTED row: the day's counted views after this one. Else 0.
     */
    add(day, rows) {
      if (!rows.length) return 0;
      if (pruned !== day) {
        db.prepare('DELETE FROM totals WHERE day < ?').run(shiftDay(day, -keepDays(getSetting.get('keep_days')?.value)));
        db.prepare('DELETE FROM sessions WHERE expires < ?').run(Math.floor(Date.now() / 1000));
        pruned = day;
      }
      // Each kind's key count is read once and kept up to date here, so one beacon's new keys cannot pass the cap.
      /** @type {Map<string, number>} */
      const counts = new Map();
      const bounded = rows.map(([kind, key, n = 1]) => {
        if (CAPPED.has(kind) && !hasKey.get(day, kind, key)) {
          if (!counts.has(kind)) counts.set(kind, /** @type {any} */ (keyCount.get(day, kind)).c);
          const c = /** @type {number} */ (counts.get(kind));
          if (c >= MAX_KEYS_A_DAY) return [kind, '(other)', n];
          counts.set(kind, c + 1);
        }
        return [kind, key, n];
      });
      const sql = `INSERT INTO totals (day, kind, key, n) VALUES ${bounded.map(() => '(?, ?, ?, ?)').join(', ')} ON CONFLICT (day, kind, key) DO UPDATE SET n = n + excluded.n`;
      db.prepare(sql).run(...bounded.flatMap(([kind, key, n]) => [day, kind, key, n]));
      if (!rows.some((r) => r[0] === COUNTED)) return 0;
      return Number(/** @type {any} */ (countOf.get(day, COUNTED, 'all'))?.n ?? 0);
    },

    /**
     * Totals between two days, inclusive.
     * @param {string} from
     * @param {string} to
     * @returns {{day: string, kind: string, key: string, n: number}[]}
     */
    totals(from, to) {
      return /** @type {any} */ (db.prepare('SELECT day, kind, key, n FROM totals WHERE day >= ? AND day <= ? ORDER BY day, kind, key').all(from, to));
    },

    /**
     * Totals between two days, inclusive, summed per kind and key in SQLite: the SUM_KEYS largest keys of each of
     * `kinds`. The dashboard reads these, so a flood of made-up paths cannot load every day's rows into memory. With a
     * data file the sum runs in a worker thread with its own read-only connection, so the site keeps answering while a
     * long period is summed.
     * @param {string} from
     * @param {string} to
     * @param {string[]} kinds
     * @returns {Promise<{kind: string, key: string, n: number}[]>}
     */
    async sums(from, to, kinds) {
      const args = [from, to, ...kinds, SUM_KEYS];
      const sql = sumsSql(kinds.length);
      if (file !== ':memory:') {
        try {
          return await inWorker(file, sql, args);
        } catch {
          // No worker here (a host that forbids threads): sum on this thread instead.
        }
      }
      return /** @type {any} */ (db.prepare(sql).all(...args));
    },

    /**
     * Day totals of one kind for some keys (the Pages and Sources tabs' days), between two days. Run like sums().
     * @param {string} from
     * @param {string} to
     * @param {string} kind
     * @param {string[]} keys
     * @returns {Promise<{day: string, key: string, n: number}[]>}
     */
    async daily(from, to, kind, keys) {
      const args = [from, to, kind, JSON.stringify(keys)];
      const sql = 'SELECT day, key, n FROM totals WHERE day >= ? AND day <= ? AND kind = ? AND key IN (SELECT value FROM json_each(?)) ORDER BY day';
      if (file !== ':memory:') {
        try {
          return await inWorker(file, sql, args);
        } catch {
          // No worker here: read on this thread instead.
        }
      }
      return /** @type {any} */ (db.prepare(sql).all(...args));
    },

    /**
     * Day totals of one kind between two days, in no order.
     * @param {string} kind
     * @param {string} from
     * @param {string} to
     * @returns {{day: string, key: string, n: number}[]}
     */
    rows(kind, from, to) {
      return /** @type {any} */ (db.prepare('SELECT day, key, n FROM totals WHERE kind = ? AND day >= ? AND day <= ?').all(kind, from, to));
    },

    /** The first day any total is stored, or ''. */
    firstDay() {
      return /** @type {any} */ (db.prepare('SELECT MIN(day) AS d FROM totals').get())?.d ?? '';
    },

    /** @param {string} name */
    get(name) {
      const r = /** @type {any} */ (getSetting.get(name));
      return r ? r.value : null;
    },
    /** @param {string} name @param {string} value */
    set(name, value) {
      putSetting.run(name, value);
    },
    /** @param {string} name */
    remove(name) {
      dropSetting.run(name);
    },
    /**
     * Set a setting only if it still holds `old` (null: not set). Two requests at once cannot both win.
     * @param {string} name @param {string | null} old @param {string} value
     * @returns {boolean} Whether it was set.
     */
    setIf(name, old, value) {
      const r = /** @type {any} */ (getSetting.get(name));
      if ((r ? r.value : null) !== old) return false;
      putSetting.run(name, value);
      return true;
    },

    /** @param {string} hash @param {number} expires Unix seconds. */
    addSession(hash, expires) {
      db.prepare('INSERT INTO sessions (hash, expires) VALUES (?, ?)').run(hash, expires);
    },
    /** @param {string} hash */
    session(hash) {
      const r = /** @type {any} */ (db.prepare('SELECT expires FROM sessions WHERE hash = ?').get(hash));
      return r && r.expires > Math.floor(Date.now() / 1000) ? r.expires : null;
    },
    /** @param {string} hash */
    dropSession(hash) {
      db.prepare('DELETE FROM sessions WHERE hash = ?').run(hash);
    },
    dropAllSessions() {
      db.exec('DELETE FROM sessions');
    },

    close() {
      db.close();
    },
  };
}

/** @param {number} n Number of kinds. */
const sumsSql = (n) =>
  `SELECT kind, key, n FROM (SELECT kind, key, SUM(n) AS n, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY SUM(n) DESC, key) AS r FROM totals WHERE day >= ? AND day <= ? AND kind IN (${Array(n).fill('?').join(', ')}) GROUP BY kind, key) WHERE r <= ? ORDER BY kind, key`;

// The worker is plain CommonJS text, so a bundler (Next.js) carries it with this file and has no other file to find.
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const sqlite = require('node:sqlite');
const db = new (sqlite.DatabaseSync || sqlite.Database)(workerData, { readOnly: true });
db.exec('PRAGMA busy_timeout = 2000');
parentPort.on('message', ({ id, sql, args }) => {
  try {
    parentPort.postMessage({ id, rows: db.prepare(sql).all(...args) });
  } catch (e) {
    parentPort.postMessage({ id, error: String((e && e.message) || e) });
  }
});`;

/** One worker per data file, started on first use. @type {Map<string, {worker: Worker, waiting: Map<number, [Function, Function]>, next: number}>} */
const workers = new Map();

/**
 * @param {string} file
 * @param {string} sql
 * @param {any[]} args
 * @returns {Promise<any[]>}
 */
function inWorker(file, sql, args) {
  let w = workers.get(file);
  if (!w) {
    const worker = new Worker(WORKER, { eval: true, workerData: path.resolve(file) });
    const waiting = new Map();
    const fail = (/** @type {any} */ e) => {
      workers.delete(file);
      for (const [, [, reject]] of waiting) reject(e);
      waiting.clear();
    };
    worker.on('message', ({ id, rows, error }) => {
      const p = waiting.get(id);
      waiting.delete(id);
      if (p) error ? p[1](new Error(error)) : p[0](rows);
    });
    worker.on('error', fail);
    worker.on('exit', () => fail(new Error('worker stopped')));
    worker.unref(); // Never keeps the site's process running (after the listeners, which would ref it again).
    w = { worker, waiting, next: 0 };
    workers.set(file, w);
  }
  const id = ++w.next;
  const ww = w;
  return new Promise((resolve, reject) => {
    ww.waiting.set(id, [resolve, reject]);
    ww.worker.postMessage({ id, sql, args });
  });
}
