// What only the Postgres store has (spec/standalone-database.md): its own schema, row level security, cold starts at
// once, and every value sent as a parameter. Runs when GT_TEST_PG is set (see testing/stores.js); the shared tests in
// the other files run against it too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPgStore, runner } from '../src/site/store-pg.js';
import { PG, pgClient } from '../testing/stores.js';

test('a value that is not a Postgres client is a clear error', () => {
  assert.throws(() => runner({}), /db must be a Postgres client/);
  assert.throws(() => runner(null), /db must be a Postgres client/);
});

const pgTest = PG ? test : test.skip;

/** @param {any} db @param {string} text @param {any[]} [values] */
const sql = (db, text, values = []) => runner(db)(text, values);

pgTest('two cold starts at once create the tables once, with no error', async () => {
  const db = await pgClient();
  await sql(db, 'DROP SCHEMA IF EXISTS goose_tools CASCADE');
  const stores = Array.from({ length: 6 }, () => openPgStore(db));
  await Promise.all(stores.map((s, i) => s.add('2026-11-24', [['page', `/p${i}`, 1]])));
  const rows = await stores[0].totals('2026-11-24', '2026-11-24');
  assert.equal(rows.length, 6);
});

pgTest('tables live in goose_tools, none in public, each with row level security on', async () => {
  const db = await pgClient();
  await openPgStore(db).firstDay();
  const tables = await sql(db, "SELECT n.nspname AS schema, c.relname AS name, c.relrowsecurity AS rls FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND c.relname IN ('totals', 'settings', 'sessions') ORDER BY 2");
  assert.deepEqual(tables.map((t) => [t.schema, t.name, t.rls]), [['goose_tools', 'sessions', true], ['goose_tools', 'settings', true], ['goose_tools', 'totals', true]]);
});

pgTest('a public key role cannot read the sign-in settings, even if the schema were exposed to it', async () => {
  const db = await pgClient();
  const store = openPgStore(db);
  await store.set('password', 'pbkdf2-sha256$600000$not-a-real-hash');
  // As Supabase's anon role would be if the owner added goose_tools to the Data API: usage and select granted.
  await sql(db, "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gt_anon') THEN CREATE ROLE gt_anon NOLOGIN; END IF; END $$");
  await sql(db, 'GRANT USAGE ON SCHEMA goose_tools TO gt_anon');
  await sql(db, 'GRANT SELECT ON ALL TABLES IN SCHEMA goose_tools TO gt_anon');
  const { default: pg } = await import('pg');
  const c = new pg.Client({ connectionString: PG });
  await c.connect();
  try {
    await c.query('SET ROLE gt_anon');
    const r = await c.query('SELECT name FROM goose_tools.settings');
    assert.equal(r.rows.length, 0, 'Row level security with no policy shows nothing');
  } finally {
    await c.end();
    await sql(db, 'REVOKE ALL ON ALL TABLES IN SCHEMA goose_tools FROM gt_anon');
    await sql(db, 'REVOKE USAGE ON SCHEMA goose_tools FROM gt_anon');
  }
});

pgTest('values are parameters: quotes, backslashes and SQL in a key are stored as they are', async () => {
  const db = await pgClient();
  const store = openPgStore(db);
  const odd = ["/a'b", '/c\\d', "/'); DROP TABLE goose_tools.totals; --", '/é/ü', '/$1'];
  await store.add('2026-11-23', odd.map((k) => ['page', k, 1]));
  const keys = (await store.totals('2026-11-23', '2026-11-23')).map((r) => r.key);
  for (const k of odd) assert.ok(keys.includes(k), k);
  await store.set("na'me", "va'lue");
  assert.equal(await store.get("na'me"), "va'lue");
});

pgTest('setIf: of many requests at once with the same old value, exactly one wins', async () => {
  const db = await pgClient();
  const store = openPgStore(db);
  await store.remove('race');
  const first = await Promise.all(Array.from({ length: 8 }, (_, i) => store.setIf('race', null, `v${i}`)));
  assert.equal(first.filter(Boolean).length, 1, 'Not set before: one insert wins');
  const now = await store.get('race');
  const second = await Promise.all(Array.from({ length: 8 }, (_, i) => store.setIf('race', now, `w${i}`)));
  assert.equal(second.filter(Boolean).length, 1, 'Set before: one update wins');
});

test('setIf, on either store: set only while the old value still holds', async () => {
  const { freshStore } = await import('../testing/stores.js');
  const store = await freshStore();
  assert.equal(await store.setIf('k', null, 'a'), true);
  assert.equal(await store.setIf('k', null, 'b'), false, 'Already set');
  assert.equal(await store.setIf('k', 'x', 'b'), false, 'Another value');
  assert.equal(await store.setIf('k', 'a', 'b'), true);
  assert.equal(await store.get('k'), 'b');
});

test('a client with both query() and unsafe(), as neon() has, runs statements through query()', async () => {
  const run = runner({ query: async (t, v) => [{ t, v }], unsafe: () => { throw new Error('unsafe() only makes a fragment'); } });
  assert.deepEqual(await run('SELECT $1', [1]), [{ t: 'SELECT $1', v: [1] }]);
});

pgTest('views at once that share rows never deadlock', async () => {
  const db = await pgClient();
  const store = openPgStore(db);
  await sql(db, 'TRUNCATE goose_tools.totals');
  const view = (i) => [['country', 'US', 1], ['device', 'd', 1], ['page', '/', 1], ['page', `/p${i % 7}`, 1], ['hour', String(i % 24), 1], ['source', 'google', 1]];
  await Promise.all(Array.from({ length: 4 }, (_, w) => (async () => {
    for (let i = 0; i < 40; i++) await store.add('2026-11-24', view(w * 40 + i));
  })()));
  const rows = await store.totals('2026-11-24', '2026-11-24');
  assert.equal(rows.find((r) => r.kind === 'page' && r.key === '/').n, 160, 'Every view counted');
});

pgTest('a site user that cannot create schemas works once the tables exist, and row level security is turned on where it was off', async () => {
  const db = await pgClient();
  await openPgStore(db).firstDay();
  await sql(db, 'ALTER TABLE goose_tools.totals DISABLE ROW LEVEL SECURITY');
  await sql(db, "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gt_site') THEN CREATE ROLE gt_site LOGIN PASSWORD 'gt-site-test'; END IF; END $$");
  for (const t of ['totals', 'settings', 'sessions']) await sql(db, `ALTER TABLE goose_tools.${t} OWNER TO gt_site`);
  await sql(db, 'ALTER SCHEMA goose_tools OWNER TO gt_site');
  const { default: pg } = await import('pg');
  const url = new URL(PG);
  url.username = 'gt_site';
  url.password = 'gt-site-test';
  const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  try {
    const store = openPgStore(pool);
    await store.add('2026-11-24', [['page', '/as-site-user', 1]]);
    assert.ok((await store.totals('2026-11-24', '2026-11-24')).some((r) => r.key === '/as-site-user'));
    const [t] = await sql(db, "SELECT relrowsecurity AS rls FROM pg_class WHERE oid = 'goose_tools.totals'::regclass");
    assert.equal(t.rls, true);
  } finally {
    await pool.end();
    await sql(db, 'DROP SCHEMA goose_tools CASCADE');
    await sql(db, 'DROP ROLE gt_site');
  }
});

test('add, on either store: with a counted row, the day\'s counted views after this one; else 0', async () => {
  const { freshStore } = await import('../testing/stores.js');
  const store = await freshStore();
  assert.equal(await store.add('2026-11-24', [['page', '/']]), 0);
  assert.equal(await store.add('2026-11-24', [['page', '/'], ['counted', 'all', 1], ['cap', '10', 0]]), 1);
  assert.equal(await store.add('2026-11-24', [['page', '/a'], ['counted', 'all', 1], ['cap', '10', 0]]), 2);
  assert.equal(await store.add('2026-11-25', [['page', '/'], ['counted', 'all', 1], ['cap', '10', 0]]), 1, 'A new day starts at 1');
  assert.equal(await store.add('2026-11-24', []), 0);
});

pgTest('views at once each get their own count: the cap is passed by one view, never skipped', async () => {
  const db = await pgClient();
  const store = openPgStore(db);
  await sql(db, 'TRUNCATE goose_tools.totals');
  const counts = await Promise.all(Array.from({ length: 12 }, () => store.add('2026-11-24', [['page', '/'], ['counted', 'all', 1]])));
  assert.deepEqual(counts.sort((x, y) => x - y), Array.from({ length: 12 }, (_, i) => i + 1));
});

pgTest('the schema is closed to every role but its owner: no grants on it at all', async () => {
  const db = await pgClient();
  await sql(db, 'DROP SCHEMA IF EXISTS goose_tools CASCADE');
  await openPgStore(db).firstDay();
  const [n] = await sql(db, "SELECT nspacl IS NULL AS closed FROM pg_namespace WHERE nspname = 'goose_tools'");
  assert.equal(n.closed, true, 'No access list: the owner only');
});

pgTest('past the size limit, new pages and scripts count as "(other)"; known ones still count', async () => {
  const db = await pgClient();
  await sql(db, 'TRUNCATE goose_tools.totals');
  await openPgStore(db).add('2026-11-24', [['page', '/known', 1], ['country', 'US', 1]]);
  const store = openPgStore(db, { maxBytes: 1 });
  await store.add('2026-11-24', [['page', '/known', 1], ['page', '/new', 1], ['script.ms', '//new.example', 5], ['country', 'DE', 1]]);
  const rows = (await store.totals('2026-11-24', '2026-11-24')).map((r) => [r.kind, r.key, r.n]);
  assert.deepEqual(rows, [['country', 'DE', 1], ['country', 'US', 1], ['page', '(other)', 1], ['page', '/known', 2], ['script.ms', '(other)', 5]]);
});
