// The store each test uses: the SQLite store in memory, or, when GT_TEST_PG is set, the Postgres store on an emptied
// goose_tools schema, so the same tests check both. Postgres tests run one file at a time (they share the schema):
//   docker run -d --name gt-test-pg -e POSTGRES_PASSWORD=<any> -p 127.0.0.1:8954:5432 postgres:18-alpine
//   GT_TEST_PG=postgres://postgres:<any>@127.0.0.1:8954/postgres npm run test:pg
// GT_TEST_CLIENT picks the client: pg (default), postgres (Postgres.js) or neon (a stand-in with neon()'s query()).
import { openStore } from '../src/site/store.js';
import { openPgStore } from '../src/site/store-pg.js';

export const PG = process.env.GT_TEST_PG || '';

/** @type {any} */
let client = null;

/** The test client, made once per test file and closed when the file ends. */
export async function pgClient() {
  if (client) return client;
  const kind = process.env.GT_TEST_CLIENT || 'pg';
  if (kind === 'postgres') {
    const { default: postgres } = await import('postgres');
    client = postgres(PG, { prepare: false, max: 4, idle_timeout: 1, onnotice: () => {} });
    process.once('beforeExit', () => client.end());
  } else {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: PG, max: 4 });
    process.once('beforeExit', () => pool.end());
    // neon() over HTTP answers query(text, values) with the rows as an array.
    client = kind === 'neon' ? { query: async (/** @type {string} */ t, /** @type {any[]} */ v) => (await pool.query(t, v)).rows } : pool;
  }
  return client;
}

/** A store with no data. */
export async function freshStore() {
  if (!PG) return openStore(':memory:');
  const db = await pgClient();
  const store = openPgStore(db);
  await store.firstDay(); // creates the schema and tables
  const run = db.unsafe ? (/** @type {string} */ t) => db.unsafe(t) : (/** @type {string} */ t) => db.query(t);
  await run('TRUNCATE goose_tools.totals, goose_tools.settings, goose_tools.sessions');
  return store;
}
