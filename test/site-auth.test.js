// Sign-in pieces: TOTP against RFC 6238's test vectors, passwords, setup and recovery codes, the QR encoder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as auth from '../src/site/auth.js';
import { qrModules, qrSvg } from '../src/site/qr.js';

test('TOTP matches RFC 6238 Appendix B (SHA-1, last 6 digits)', async () => {
  const key = auth.base32(new TextEncoder().encode('12345678901234567890'));
  assert.equal(key, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  const vectors = [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ];
  for (const [t, code] of vectors) assert.equal(await auth.totpAt(key, Math.floor(t / 30)), code, `T=${t}`);
  assert.equal(await auth.totpStep(key, '287 082', 59_000), 1);
  assert.equal(await auth.totpStep(key, '287082', 59_000 + 30_000), 1, 'one step of drift allowed');
  assert.equal(await auth.totpStep(key, '287082', 59_000 + 90_000), -1);
  assert.equal(await auth.totpStep(key, 'abc', 59_000), -1);
});

test('base32 round trip', () => {
  const b = auth.randomBytes(20);
  assert.deepEqual(auth.fromBase32(auth.base32(b)), b);
});

test('passwords: PBKDF2 hash, checked, wrong one refused, length rules', async () => {
  const h = await auth.hashPassword('correct horse battery', { iterations: 1000 });
  assert.match(h, /^pbkdf2-sha256\$1000\$/);
  assert.equal(await auth.checkPassword('correct horse battery', h), true);
  assert.equal(await auth.checkPassword('correct horse batterz', h), false);
  assert.equal(await auth.checkPassword('x', 'garbage'), false);
  assert.equal(auth.passwordProblem('short'), 'too_short');
  assert.equal(auth.passwordProblem('a'.repeat(129)), 'too_long');
  assert.equal(auth.passwordProblem('twelve chars'), '');
});

test('setup code: format, hash ignores case, spaces and dashes', async () => {
  const code = auth.newSetupCode();
  assert.match(code, /^GT-[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{5}$/);
  const h = await auth.hashSetupCode(code);
  assert.equal(await auth.hashSetupCode(code.toLowerCase().replace(/-/g, ' ')), h);
  assert.equal(await auth.hashSetupCode(code.slice(3)), h, 'without the GT prefix');
  assert.notEqual(await auth.hashSetupCode(auth.newSetupCode()), h);
});

test('recovery codes: 10, distinct, hashed without dashes', async () => {
  const codes = auth.newRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[a-z2-7]{4}-[a-z2-7]{4}$/);
  assert.equal(await auth.hashRecoveryCode(codes[0]), await auth.hashRecoveryCode(codes[0].replace('-', '').toUpperCase()));
});

test('session cookie: __Host- on https, plain on http, cleared with Max-Age=0', () => {
  const https = new URL('https://yourproduct.dev/_gt/');
  assert.equal(auth.sessionCookie(https, 'abc'), '__Host-gt=abc; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000; Secure');
  assert.equal(auth.sessionCookie(new URL('http://localhost:3000/_gt/'), ''), 'gt=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  const r = new Request('https://yourproduct.dev/_gt/', { headers: { cookie: 'a=1; __Host-gt=tok=en; b=2' } });
  assert.equal(auth.readSessionToken(r), 'tok=en');
});

test('otpauth address and QR', () => {
  const uri = auth.otpauthUri('JBSWY3DPEHPK3PXP', 'yourproduct.dev');
  assert.equal(uri, 'otpauth://totp/Goose%20Tools%3Ayourproduct.dev?secret=JBSWY3DPEHPK3PXP&issuer=Goose%20Tools&algorithm=SHA1&digits=6&period=30');
  const m = qrModules(uri);
  assert.equal(m.length, 4 * 8 + 17, 'version 8: 123 bytes, one over version 7 at level M');
  assert.match(qrSvg(uri), /^<svg [^>]*viewBox="0 0 57 57"/);
  assert.throws(() => qrModules('x'.repeat(214)));
});
