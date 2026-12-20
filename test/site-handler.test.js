// The /_gt/ route end to end over standard Requests: claim with the setup code, sign in, sign out, the dashboard's
// data, and the guards (cross-site posts, used codes, waits after failed tries). Made-up site: yourproduct.dev.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSite } from '../src/site/handler.js';
import { freshStore } from '../testing/stores.js';
import * as auth from '../src/site/auth.js';

const ORIGIN = 'https://yourproduct.dev';
const CODE = 'GT-ABCDE-FGHIJ-KLMNO-PQRST';
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function setup(more = {}) {
  const store = more.store ?? (await freshStore());
  let t = more.t ?? Date.UTC(2026, 10, 24, 12, 0, 0);
  const s = createSite({ setup: await auth.hashSetupCode(CODE), store, now: () => t, ...more });
  /** The browser's cookies, by name. */
  const jar = new Map();
  const req = async (method, path, body, headers = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await s.handle(new Request(ORIGIN + path, {
      method,
      headers: { 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }));
    for (const set of res.headers.getSetCookie()) {
      const [k, v] = set.split(';')[0].split('=');
      if (v) jar.set(k, v);
      else jar.delete(k);
    }
    const type = res.headers.get('content-type') || '';
    return { status: res.status, res, body: type.includes('json') ? await res.json() : await res.text() };
  };
  /** One page view of `path`, as a browser sends it. */
  const view = (path = '/') => s.handle(new Request(ORIGIN + '/_gt/e', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': CHROME, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'no-cors' }, body: `p=${encodeURIComponent(path)}&d=d` }));
  return { store, s, req, jar, view, tick: (ms) => (t += ms), now: () => t };
}

/** Claim the site; returns the authenticator key and recovery codes. */
async function claim(h) {
  const start = await h.req('POST', '/_gt/api/claim/start', { code: CODE });
  assert.equal(start.status, 200);
  const key = start.body.key.replace(/ /g, '');
  const totp = await auth.totpAt(key, Math.floor(h.now() / 30000));
  const done = await h.req('POST', '/_gt/api/claim/finish', { code: CODE, password: 'a long enough password', totp });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  return { key, recovery: done.body.recovery };
}

test('before the claim: the claim page, state, and only the right code starts it', async () => {
  const h = await setup();
  const page = await h.req('GET', '/_gt/');
  assert.equal(page.status, 200);
  assert.match(page.body, /data-gt-page="claim"/);
  assert.equal(page.res.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.res.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await h.req('GET', '/_gt/api/state')).body, { claimed: false, signedIn: false, twoFactor: false });
  const wrong = await h.req('POST', '/_gt/api/claim/start', { code: 'GT-AAAAA-AAAAA-AAAAA-AAAAA' });
  assert.equal(wrong.status, 403);
  const start = await h.req('POST', '/_gt/api/claim/start', { code: CODE.toLowerCase() });
  assert.equal(start.status, 200);
  assert.match(start.body.uri, /^otpauth:\/\/totp\/Goose%20Tools%3Ayourproduct\.dev\?secret=/);
  assert.match(start.body.qr, /^<svg /);
});

test('claim: password rules and authenticator code checked, then signed in with 10 recovery codes', async () => {
  const h = await setup();
  const start = await h.req('POST', '/_gt/api/claim/start', { code: CODE });
  const key = start.body.key.replace(/ /g, '');
  const totp = await auth.totpAt(key, Math.floor(h.now() / 30000));
  assert.equal((await h.req('POST', '/_gt/api/claim/finish', { code: CODE, password: 'short', totp })).body.error, 'too_short');
  assert.equal((await h.req('POST', '/_gt/api/claim/finish', { code: CODE, password: 'a long enough password', totp: '000000' })).status, 403);
  const done = await h.req('POST', '/_gt/api/claim/finish', { code: CODE, password: 'a long enough password', totp });
  assert.equal(done.status, 200);
  assert.equal(done.body.recovery.length, 10);
  const [session, device] = done.res.headers.getSetCookie();
  assert.match(session, /^__Host-gt=[\w-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000; Secure$/);
  assert.match(device, /^__Host-gtd=[\w-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=34560000; Secure$/);
  assert.deepEqual((await h.req('GET', '/_gt/api/state')).body, { claimed: true, signedIn: true, twoFactor: true });
  assert.match((await h.req('GET', '/_gt/')).body, /data-gt-page="dashboard"/);
  // The setup code no longer works.
  assert.equal((await h.req('POST', '/_gt/api/claim/start', { code: CODE })).status, 409);
  // Stored as hashes only.
  assert.match(await h.store.get('password'), /^pbkdf2-sha256\$600000\$/);
  assert.ok(!(await h.store.get('recovery')).includes(done.body.recovery[0]));
});

test('sign out, then sign in: password plus a code, each code once; recovery codes work once', async () => {
  const h = await setup();
  const { key, recovery } = await claim(h);
  assert.equal((await h.req('POST', '/_gt/api/logout', {})).status, 200);
  assert.deepEqual((await h.req('GET', '/_gt/api/state')).body, { claimed: true, signedIn: false, twoFactor: true });
  assert.match((await h.req('GET', '/_gt/')).body, /data-gt-page="sign-in"/);
  assert.equal((await h.req('GET', '/_gt/api/overview')).status, 401);

  h.tick(60_000);
  const code = await auth.totpAt(key, Math.floor(h.now() / 30000));
  assert.equal((await h.req('POST', '/_gt/api/login', { password: 'wrong password!', code })).status, 403);
  const ok = await h.req('POST', '/_gt/api/login', { password: 'a long enough password', code });
  assert.equal(ok.status, 200);
  await h.req('POST', '/_gt/api/logout', {});
  assert.equal((await h.req('POST', '/_gt/api/login', { password: 'a long enough password', code })).status, 403, 'the same code twice');

  const r = await h.req('POST', '/_gt/api/login', { password: 'a long enough password', code: recovery[0].toUpperCase() });
  assert.equal(r.status, 200);
  assert.equal(r.body.recoveryLeft, 9);
  await h.req('POST', '/_gt/api/logout', {});
  assert.equal((await h.req('POST', '/_gt/api/login', { password: 'a long enough password', code: recovery[0] })).status, 403, 'a recovery code once');
});

test('two-factor skipped at setup: the password alone signs in', async () => {
  const h = await setup();
  await h.req('POST', '/_gt/api/claim/start', { code: CODE });
  const done = await h.req('POST', '/_gt/api/claim/finish', { code: CODE, password: 'a long enough password', skip: true });
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.recovery, []);
  await h.req('POST', '/_gt/api/logout', {});
  assert.equal((await h.req('POST', '/_gt/api/login', { password: 'a long enough password' })).status, 200);
});

test('after 5 failed tries each new try waits, doubling', async () => {
  const h = await setup();
  await claim(h);
  await h.req('POST', '/_gt/api/logout', {});
  for (let i = 0; i < 5; i++) assert.equal((await h.req('POST', '/_gt/api/login', { password: 'wrong password!', code: '123456' })).status, 403);
  const wait = await h.req('POST', '/_gt/api/login', { password: 'wrong password!', code: '123456' });
  assert.equal(wait.status, 429);
  assert.equal(wait.body.seconds, 1);
  h.tick(1000);
  assert.equal((await h.req('POST', '/_gt/api/login', { password: 'wrong password!', code: '123456' })).status, 403);
  assert.equal((await h.req('POST', '/_gt/api/login', { password: 'wrong password!', code: '123456' })).body.seconds, 2);
});

test('cross-site posts are refused; non-/_gt/ paths are not handled', async () => {
  const h = await setup();
  const r = await h.req('POST', '/_gt/api/claim/start', { code: CODE }, { 'sec-fetch-site': 'cross-site' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'cross_site');
  assert.equal(await h.s.handle(new Request(ORIGIN + '/pricing')), null);
  assert.equal((await h.s.GET(new Request(ORIGIN + '/pricing'))).status, 404);
});

test('the page script and a page view', async () => {
  const h = await setup();
  const js = await h.req('GET', '/_gt/s.js');
  assert.equal(js.status, 200);
  assert.match(js.res.headers.get('content-type'), /javascript/);
  assert.ok(js.body.length > 200);
  // Kept by browsers for an hour and CDNs for 10 minutes, so the script is not a function call per view on Vercel.
  assert.equal(js.res.headers.get('cache-control'), 'public, max-age=3600, s-maxage=600');
});

test('no cap: every view counted, and nothing kept for the cap', async () => {
  const h = await setup();
  for (let i = 0; i < 5; i++) assert.equal((await h.view()).status, 204);
  const rows = await h.store.totals('2026-11-24', '2026-11-24');
  assert.equal(rows.find((r) => r.kind === 'page' && r.key === '/').n, 5);
  assert.ok(!rows.some((r) => r.kind === 'counted' || r.kind === 'cap'));
});

test('the daily cap: counting stops at the cap, the script sends nothing until midnight UTC, then all starts again', async () => {
  const h = await setup({ dailyLimit: 3, t: Date.UTC(2026, 10, 24, 22, 0, 0) });
  for (let i = 0; i < 5; i++) assert.equal((await h.view()).status, 204);
  let rows = await h.store.totals('2026-11-24', '2026-11-24');
  assert.equal(rows.find((r) => r.kind === 'page' && r.key === '/').n, 3, 'Views past the cap are not counted');
  assert.deepEqual(rows.filter((r) => r.kind === 'counted' || r.kind === 'cap').map((r) => [r.kind, r.key, r.n]), [['cap', '3', 1], ['counted', 'all', 3]], 'The day is marked once with the cap that stopped it');
  const js = await h.req('GET', '/_gt/s.js');
  assert.equal(js.status, 200);
  assert.match(js.body, /^\/\/ Counting stopped/);
  assert.ok(js.body.length < 100, 'The script sends nothing');
  assert.equal(js.res.headers.get('cache-control'), 'public, max-age=3600, s-maxage=7200', 'Kept by the CDN until midnight UTC, by browsers an hour at most');
  h.tick(2 * 3600 * 1000 + 1000); // 00:00:01 the next day
  assert.ok((await h.req('GET', '/_gt/s.js')).body.length > 200, 'The page script again');
  await h.view();
  rows = await h.store.totals('2026-11-25', '2026-11-25');
  assert.equal(rows.find((r) => r.kind === 'page' && r.key === '/').n, 1, 'Counting again');
});

test('the daily cap across function instances: each stops after its first view past the cap', async () => {
  const a = await setup({ dailyLimit: 2 });
  const b = await setup({ dailyLimit: 2, store: a.store });
  await a.view();
  await a.view(); // a reaches the cap
  await b.view(); // b has not seen it yet: one more counted, then b stops too
  await a.view();
  await b.view();
  const rows = await a.store.totals('2026-11-24', '2026-11-24');
  assert.equal(rows.find((r) => r.kind === 'page' && r.key === '/').n, 3);
  assert.equal(rows.find((r) => r.kind === 'cap').n, 2, 'Each instance marks the day once');
  // An instance that has not counted a view today serves the script that sends nothing too.
  const c = await setup({ dailyLimit: 2, store: a.store });
  assert.match((await c.req('GET', '/_gt/s.js')).body, /^\/\/ Counting stopped/);
  const d = await setup({ dailyLimit: 5, store: a.store });
  assert.ok((await d.req('GET', '/_gt/s.js')).body.length > 200, 'Under a higher cap: the counting script');
});

test('the page script fails open to counting when the store cannot answer', async () => {
  const s = createSite({ setup: await auth.hashSetupCode(CODE), data: '/dev/null/no/data.sqlite', dailyLimit: 2 });
  const js = await s.handle(new Request(ORIGIN + '/_gt/s.js'));
  assert.equal(js.status, 200);
  assert.ok((await js.text()).length > 200);
});

test('a daily limit that is not a whole number of views is a clear error when the route loads', () => {
  for (const cap of [0, -1, 1.5, '10000', NaN]) assert.throws(() => createSite({ setup: 'a'.repeat(64), dailyLimit: /** @type {any} */ (cap) }), /dailyLimit must be a whole number/, String(cap));
  assert.doesNotThrow(() => createSite({ setup: 'a'.repeat(64), dailyLimit: 10000 }));
});

test('a bad setup hash in the route is a clear error', () => {
  assert.throws(() => createSite({ setup: 'nope' }), /npx goose-tools setup/);
});

test('one section for the period toggle: 7, 30, 90 or 180 days, signed in only', async () => {
  const h = await setup();
  assert.equal((await h.req('GET', '/_gt/api/overview/insights?days=90')).status, 401);
  await claim(h);
  const ins = await h.req('GET', '/_gt/api/overview/insights?days=90');
  assert.equal(ins.status, 200);
  assert.equal(ins.body.section, 'insights');
  assert.equal(ins.body.days, 90);
  assert.equal(ins.body.site, 'yourproduct.dev');
  const perf = await h.req('GET', '/_gt/api/overview/performance?days=180');
  assert.equal(perf.body.section, 'performance');
  assert.equal(perf.body.days, 180);
  assert.equal((await h.req('GET', '/_gt/api/overview/insights?days=730')).body.days, 30, 'Longer history is Pro');
  assert.equal((await h.req('GET', '/_gt/api/overview/insights?days=abc')).body.days, 30);
});

test('the Insights Pages and Sources tabs: signed in only, the same periods', async () => {
  const h = await setup();
  assert.equal((await h.req('GET', '/_gt/api/insights/pages?days=7')).status, 401);
  assert.equal((await h.req('GET', '/_gt/api/insights/sources?days=7')).status, 401);
  await claim(h);
  const pages = await h.req('GET', '/_gt/api/insights/pages?days=7');
  assert.equal(pages.status, 200);
  assert.equal(pages.body.days, 7);
  assert.deepEqual(pages.body.rows, []);
  const sources = await h.req('GET', '/_gt/api/insights/sources?days=730');
  assert.equal(sources.status, 200);
  assert.equal(sources.body.days, 30, 'Longer history is Pro');
  assert.equal(sources.body.site, 'yourproduct.dev');
});

test('Performance > Deep dives: signed in only', async () => {
  const h = await setup();
  assert.equal((await h.req('GET', '/_gt/api/performance/kinds?days=90')).status, 401);
  await claim(h);
  const r = await h.req('GET', '/_gt/api/performance/kinds?days=90');
  assert.equal(r.status, 200);
  assert.equal(r.body.days, 90);
  assert.deepEqual(r.body.parts, []);
});

test('tries sent at once still wait after 5', async () => {
  const h = await setup();
  await claim(h);
  await h.req('POST', '/_gt/api/logout', {});
  const all = await Promise.all(Array.from({ length: 12 }, () => h.req('POST', '/_gt/api/login', { password: 'wrong password!', code: '123456' })));
  assert.ok(all.filter((r) => r.status === 429).length >= 6, all.map((r) => r.status).join(' '));
});

test('a body over 4 KB is refused before it is read in full', async () => {
  const h = await setup();
  const r = await h.req('POST', '/_gt/api/login', { password: 'x'.repeat(5000) });
  assert.equal(r.status, 400);
  // No length given: the stream stops at the limit.
  const big = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024).fill(32)); } });
  const res = await h.s.handle(new Request(ORIGIN + '/_gt/api/login', { method: 'POST', body: big, duplex: 'half', headers: { 'sec-fetch-site': 'same-origin' } }));
  assert.equal(res.status, 400);
});

test('a data file that cannot open: the script still loads and counting still answers 204', async () => {
  const s = createSite({ setup: await auth.hashSetupCode(CODE), data: '/dev/null/no/data.sqlite' });
  const orig = console.error;
  console.error = () => {};
  try {
    assert.equal((await s.handle(new Request(ORIGIN + '/_gt/s.js'))).status, 200);
    assert.equal((await s.handle(new Request(ORIGIN + '/_gt/e', { method: 'POST', body: 'p=/&d=d' }))).status, 204);
    const page = await s.handle(new Request(ORIGIN + '/_gt/'));
    assert.equal(page.status, 503);
    const body = await page.text();
    assert.match(body, /\/dev\/null\/no\/data\.sqlite/);
    // The package is published under its scope: npmjs.com/package/goose-tools is a 404.
    assert.match(body, /href="https:\/\/www\.npmjs\.com\/package\/@goosetools\/goose-tools#where-it-runs"/);
  } finally {
    console.error = orig;
  }
});

test('Node wrapper: a dropped upload or a bad Host header never takes the server down', async () => {
  const http = await import('node:http');
  const net = await import('node:net');
  const { nodeHandler } = await import('../src/site/index.js');
  const gt = nodeHandler(createSite({ setup: await auth.hashSetupCode(CODE), store: await freshStore() }));
  const server = http.createServer(async (req, res) => {
    if (await gt(req, res)) return;
    res.end('site');
  });
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const orig = console.error;
  console.error = () => {};
  try {
    await new Promise((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write('POST /_gt/e HTTP/1.1\r\nHost: localhost\r\nContent-Length: 500\r\n\r\nabc');
        setTimeout(() => { sock.destroy(); resolve(); }, 50);
      });
    });
    const bad = await fetch(`http://127.0.0.1:${port}/_gt/s.js`, { headers: { 'x-forwarded-host': 'a b' } });
    assert.equal(bad.status, 500);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'site');
  } finally {
    console.error = orig;
    server.close();
  }
});

test("a stranger's wrong passwords never make a known browser wait", async () => {
  const h = await setup();
  const { key } = await claim(h);
  await h.req('POST', '/_gt/api/logout', {});
  const stranger = (body) => h.s.handle(new Request(ORIGIN + '/_gt/api/login', { method: 'POST', headers: { 'sec-fetch-site': 'same-origin' }, body: JSON.stringify(body) }));
  for (let i = 0; i < 8; i++) await stranger({ password: 'wrong password!', code: '123456' });
  assert.equal((await stranger({ password: 'wrong password!', code: '123456' })).status, 429);
  h.tick(60_000);
  const code = await auth.totpAt(key, Math.floor(h.now() / 30000));
  assert.equal((await h.req('POST', '/_gt/api/login', { password: 'a long enough password', code })).status, 200, 'The owner signs in from the browser used before');
});

test('Confirm and Skip at once: one claim wins, the other is refused', async () => {
  const h = await setup();
  const start = await h.req('POST', '/_gt/api/claim/start', { code: CODE });
  const totp = await auth.totpAt(start.body.key.replace(/ /g, ''), Math.floor(h.now() / 30000));
  const both = await Promise.all([
    h.req('POST', '/_gt/api/claim/finish', { code: CODE, password: 'a long enough password', totp }),
    h.req('POST', '/_gt/api/claim/finish', { code: CODE, password: 'a long enough password', skip: true }),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  // Whichever won, what it said is what is stored.
  const won = both.find((r) => r.status === 200);
  assert.equal(Boolean(await h.store.get('totp')), won.body.recovery.length === 10);
});

test('a data file that cannot open is logged once a minute, not on every view', async () => {
  let t = Date.UTC(2026, 10, 24);
  const s = createSite({ setup: await auth.hashSetupCode(CODE), data: '/dev/null/no/data.sqlite', now: () => t });
  const orig = console.error;
  let logged = 0;
  console.error = () => logged++;
  try {
    for (let i = 0; i < 5; i++) await s.handle(new Request(ORIGIN + '/_gt/e', { method: 'POST', body: 'p=/&d=d' }));
    assert.equal(logged, 1);
    t += 61_000;
    await s.handle(new Request(ORIGIN + '/_gt/e', { method: 'POST', body: 'p=/&d=d' }));
    assert.equal(logged, 2);
  } finally {
    console.error = orig;
  }
});

test('Express: a body parser that ran first still leaves sign-in and counting working', async () => {
  const http = await import('node:http');
  const { nodeHandler } = await import('../src/site/index.js');
  const store = await freshStore();
  const gt = nodeHandler(createSite({ setup: await auth.hashSetupCode(CODE), store }));
  // What express.json() and express.urlencoded() leave behind: the stream read, req.body set, req._body true.
  const parser = async (req) => {
    if (req.method !== 'POST') return;
    let raw = '';
    for await (const c of req) raw += c;
    req.body = (req.headers['content-type'] || '').includes('json') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    req._body = true;
  };
  const server = http.createServer(async (req, res) => {
    await parser(req);
    if (await gt(req, res)) return;
    res.end('site');
  });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const start = await fetch(base + '/_gt/api/claim/start', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ code: CODE }) });
    assert.equal(start.status, 200);
    const e = await fetch(base + '/_gt/e', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'no-cors' }, body: 'p=/pricing&d=d' });
    assert.equal(e.status, 204);
    assert.ok((await store.totals('2000-01-01', '2100-01-01')).some((r) => r.kind === 'page' && r.key === '/pricing'), 'The view was counted');
  } finally {
    server.close();
  }
});

test('a new setup code in the route opens the claim again; an old one does not', async () => {
  const store = await freshStore();
  let t = Date.UTC(2026, 10, 24, 12);
  const NEW = 'GT-BBBBB-CCCCC-DDDDD-EEEEE';
  const at = async (code) => createSite({ setup: await auth.hashSetupCode(code), store, now: () => t });
  const call = (s, path, body) => s.handle(new Request(ORIGIN + path, { method: 'POST', headers: { 'sec-fetch-site': 'same-origin' }, body: JSON.stringify(body) }));
  const first = await at(CODE);
  await call(first, '/_gt/api/claim/start', { code: CODE });
  assert.equal((await call(first, '/_gt/api/claim/finish', { code: CODE, password: 'a long enough password', skip: true })).status, 200);
  // The owner lost the password: `setup --new-code`, deploy, claim again.
  const second = await at(NEW);
  assert.equal((await call(second, '/_gt/api/claim/start', { code: NEW })).status, 200);
  assert.equal((await call(second, '/_gt/api/claim/finish', { code: NEW, password: 'another long password', skip: true })).status, 200);
  assert.equal((await call(second, '/_gt/api/login', { password: 'a long enough password' })).status, 403, 'The old password is gone');
  assert.equal((await call(second, '/_gt/api/login', { password: 'another long password' })).status, 200);
  // A deploy rolled back to the old route: still claimed, the old code does nothing.
  const rolledBack = await at(CODE);
  assert.equal((await call(rolledBack, '/_gt/api/claim/start', { code: CODE })).status, 409);
});

test('a db that is not a Postgres client is a clear error when the route loads', async () => {
  assert.throws(() => createSite({ setup: 'a'.repeat(64), db: {} }), /db must be a Postgres client/);
});

test('a claim cut off after it is taken still leaves a new setup code able to open the claim again', async () => {
  const h = await setup();
  // The database stops answering right after the claim is taken.
  const remove = h.store.remove.bind(h.store);
  let down = true;
  h.store.remove = async (name) => {
    if (down) throw new Error('connection lost');
    return remove(name);
  };
  const start = await h.req('POST', '/_gt/api/claim/start', { code: CODE });
  const totp = await auth.totpAt(start.body.key.replace(/ /g, ''), Math.floor(h.now() / 30000));
  assert.equal((await h.req('POST', '/_gt/api/claim/finish', { code: CODE, password: 'a long enough password', totp })).status, 500);
  down = false;
  const fresh = createSite({ setup: await auth.hashSetupCode('GT-NEWCO-DEFOR-THESI-TEXYZ'), store: h.store, now: h.now });
  const state = await (await fresh.handle(new Request(ORIGIN + '/_gt/api/state'))).json();
  assert.equal(state.claimed, false, 'A new setup code opens the claim again');
});

test('a page view whose write hangs still answers 204 within the write limit', async () => {
  const { WRITE_MS } = await import('../src/site/collect.js');
  const hang = { add: () => new Promise(() => {}) };
  const s = createSite({ setup: await auth.hashSetupCode(CODE), store: /** @type {any} */ (hang) });
  const t = Date.now();
  const r = await s.handle(new Request(ORIGIN + '/_gt/e', { method: 'POST', headers: { 'sec-fetch-site': 'same-origin', 'user-agent': 'Mozilla/5.0 Chrome/130' }, body: 'p=%2F&d=d' }));
  assert.equal(r.status, 204);
  assert.ok(Date.now() - t < WRITE_MS + 500, `${Date.now() - t} ms`);
});
