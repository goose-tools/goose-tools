// Pro's license on the owner's own site: activate with a key, the twice-daily check, a server that cannot be
// reached, and the guards (signed in, same site, the key never shown whole). Made-up site: yourproduct.dev.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSite } from '../src/site/handler.js';
import { freshStore } from '../testing/stores.js';
import * as auth from '../src/site/auth.js';
import { proOn, readLicense } from '../src/site/license.js';

const ORIGIN = 'https://yourproduct.dev';
const CODE = 'GT-ABCDE-FGHIJ-KLMNO-PQRST';
const KEY = 'GTPRO-7K2QD-AAAAA-BBBBB-CCCCC';

/** A license server with one 5-site license, as goose-tools/worker answers. */
function fakeServer() {
  const calls = [];
  const lic = { status: 'active', sites: 5, active: new Map() };
  let down = false;
  const summary = () => ({ status: lic.status, expires_at: '2027-12-15', trial_ends_at: null, ending: false, activation_limit: lic.sites, activation_usage: lic.active.size, variant: '5 sites, annual' });
  /** @type {typeof fetch} */
  const f = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const b = JSON.parse(String(init?.body));
    calls.push({ path, body: b });
    if (down) throw new TypeError('fetch failed');
    const ok = (v) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
    if (b.license_key !== KEY) return ok({ ok: false, error: path === '/v1/check' ? undefined : 'license_not_found', license: { status: 'invalid', error: 'license_not_found' } });
    if (path === '/v1/activate') {
      if (lic.status !== 'active') return ok({ ok: false, error: `license_${lic.status}` });
      const id = `inst-${b.site_url}`;
      lic.active.set(id, b.site_url);
      return ok({ ok: true, instance_id: id, license: summary() });
    }
    if (path === '/v1/deactivate') return ok(lic.active.delete(b.instance_id) ? { ok: true } : { ok: false, error: 'instance_not_found' });
    if (path === '/v1/check') return ok({ ok: true, license: lic.active.has(b.instance_id) ? summary() : { status: 'invalid', error: 'instance_not_found' }, update: null });
    return new Response('', { status: 404 });
  };
  return { fetch: f, calls, lic, setDown: (v) => (down = v) };
}

async function signedIn(more = {}) {
  const store = await freshStore();
  let t = Date.UTC(2026, 11, 15, 12, 0, 0);
  const srv = fakeServer();
  const s = createSite({ setup: await auth.hashSetupCode(CODE), store, now: () => t, fetch: srv.fetch, ...more });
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
    return { status: res.status, body: await res.json() };
  };
  await req('POST', '/_gt/api/claim/start', { code: CODE });
  assert.equal((await req('POST', '/_gt/api/claim/finish', { code: CODE, password: 'a long enough password', skip: true })).status, 200);
  return { store, s, srv, req, jar, tick: (ms) => (t += ms) };
}

test('no key: Pro is off and nothing is sent to the license server', async () => {
  const h = await signedIn();
  assert.deepEqual((await h.req('GET', '/_gt/api/license')).body, { pro: false, status: 'none' });
  assert.equal(h.srv.calls.length, 0);
});

test('a key activates this site by its address; Pro turns on; the dashboard sees only the key end', async () => {
  const h = await signedIn();
  const r = await h.req('POST', '/_gt/api/license', { key: ' gtpro-7k2qd-aaaaa-bbbbb-ccccc ' });
  assert.equal(r.status, 200);
  assert.deepEqual(h.srv.calls[0], { path: '/v1/activate', body: { license_key: KEY, site_url: ORIGIN } });
  assert.equal(r.body.pro, true);
  assert.equal(r.body.keyEnd, 'CCCCC');
  assert.equal(r.body.variant, '5 sites, annual');
  assert.deepEqual(r.body.sites, { used: 1, limit: 5 });
  assert.ok(!JSON.stringify(r.body).includes(KEY));
  assert.equal(proOn(await readLicense(h.store)), true);
});

test('a wrong key: the server\'s reason, and nothing stored', async () => {
  const h = await signedIn();
  const r = await h.req('POST', '/_gt/api/license', { key: 'GTPRO-WRONG-WRONG-WRONG-WRONG' });
  assert.deepEqual([r.status, r.body], [400, { error: 'license_not_found' }]);
  assert.deepEqual(await readLicense(h.store), {});
  assert.deepEqual((await h.req('POST', '/_gt/api/license', { key: 'no' })).body, { error: 'invalid_request' });
});

test('checked at most every 12 hours; a license that ends turns Pro off', async () => {
  const h = await signedIn();
  await h.req('POST', '/_gt/api/license', { key: KEY });
  await h.req('GET', '/_gt/api/license');
  assert.equal(h.srv.calls.filter((c) => c.path === '/v1/check').length, 0); // just activated
  h.srv.lic.status = 'disabled';
  h.tick(11 * 3600 * 1000);
  assert.equal((await h.req('GET', '/_gt/api/license')).body.pro, true);
  h.tick(2 * 3600 * 1000);
  const r = await h.req('GET', '/_gt/api/license');
  assert.deepEqual([r.body.pro, r.body.status], [false, 'disabled']);
  assert.equal(h.srv.calls.filter((c) => c.path === '/v1/check').length, 1);
});

test('a license server that cannot be reached never turns Pro off; tried again an hour later', async () => {
  const h = await signedIn();
  await h.req('POST', '/_gt/api/license', { key: KEY });
  h.srv.setDown(true);
  h.tick(13 * 3600 * 1000);
  const r = await h.req('GET', '/_gt/api/license');
  assert.deepEqual([r.body.pro, r.body.unreachable], [true, true]);
  h.tick(30 * 60 * 1000);
  await h.req('GET', '/_gt/api/license');
  assert.equal(h.srv.calls.filter((c) => c.path === '/v1/check').length, 1);
  h.srv.setDown(false);
  h.tick(31 * 60 * 1000);
  const back = await h.req('GET', '/_gt/api/license');
  assert.deepEqual([back.body.pro, back.body.unreachable], [true, false]);
  assert.equal((await h.req('POST', '/_gt/api/license', { key: KEY })).status, 200);
  h.srv.setDown(true);
  assert.deepEqual((await h.req('POST', '/_gt/api/license', { key: 'GTPRO-OTHER-OTHER-OTHER-OTHER' })).body, { error: 'unreachable' });
});

test('remove frees the activation and forgets the key, also when the server cannot be reached', async () => {
  const h = await signedIn();
  await h.req('POST', '/_gt/api/license', { key: KEY });
  const r = await h.req('POST', '/_gt/api/license/remove', {});
  assert.deepEqual(r.body, { pro: false, status: 'none' });
  assert.equal(h.srv.lic.active.size, 0);
  await h.req('POST', '/_gt/api/license', { key: KEY });
  h.srv.setDown(true);
  await h.req('POST', '/_gt/api/license/remove', {});
  assert.deepEqual(await readLicense(h.store), {});
});

test('signed out or cross-site: refused, nothing sent', async () => {
  const h = await signedIn();
  assert.equal((await h.req('POST', '/_gt/api/license', { key: KEY }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  h.jar.clear();
  assert.equal((await h.req('GET', '/_gt/api/license')).status, 401);
  assert.equal((await h.req('POST', '/_gt/api/license', { key: KEY })).status, 401);
  assert.equal((await h.req('POST', '/_gt/api/license/remove', {})).status, 401);
  assert.equal(h.srv.calls.length, 0);
});

test('Pro: the dashboard offers 2 years and the store keeps 2 years, also after the key is removed', async () => {
  const h = await signedIn();
  const proFlag = async () => {
    const cookie = [...h.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await h.s.handle(new Request(ORIGIN + '/_gt/', { headers: { cookie } }));
    return (await res.text()).match(/data-gt-pro="(\w+)"/)[1];
  };
  assert.equal(await proFlag(), 'false');
  assert.equal(await h.store.get('keep_days'), null);
  await h.req('POST', '/_gt/api/license', { key: KEY });
  assert.equal(await proFlag(), 'true');
  assert.equal(await h.store.get('keep_days'), '731');
  await h.req('POST', '/_gt/api/license/remove', {});
  assert.equal(await proFlag(), 'false');
  assert.equal(await h.store.get('keep_days'), '731'); // nothing Pro recorded is deleted
});
