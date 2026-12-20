// Signing in to /_gt/ (spec section 4, "Trust answers"): a password stored only as a hash, authenticator-app codes
// (TOTP, RFC 6238) and 10 one-time recovery codes, all with the runtime's Web Crypto. No library, no outside service.
//
// First sign-in uses a setup code (owner, 2026-11-24): `npx goose-tools setup` prints a one-time code and puts only
// its SHA-256 in the route file. On the deployed site the owner enters the code, picks a password and adds the
// authenticator. The code then stops working. 100 random bits, so its hash in the site's repository gives nothing away.
//
// The checks run inside the route, not in middleware, so a middleware bypass (CVE-2025-29927) cannot skip them.

const enc = new TextEncoder();
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** PBKDF2-HMAC-SHA256 iterations (OWASP Password Storage Cheat Sheet: 600,000). */
export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 128;
export const RECOVERY_CODES = 10;
export const SESSION_DAYS = 30;
/** TOTP: 30-second steps, 6 digits, HMAC-SHA1 (RFC 6238 defaults, what authenticator apps expect). */
const STEP = 30;
const DIGITS = 6;

/** @param {number} n */
export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** @param {Uint8Array} bytes */
export function base32(bytes) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** @param {string} s Base32, spaces and case ignored. */
export function fromBase32(s) {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  const out = [];
  let bits = 0;
  let value = 0;
  for (const c of clean) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error('not base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** @param {Uint8Array | ArrayBuffer} b */
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b)));
/** @param {string} s */
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** @param {Uint8Array | ArrayBuffer} b */
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** @param {string} s */
export async function sha256(s) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

/**
 * Equal strings, in time that does not depend on where they differ.
 * @param {string} a
 * @param {string} b
 */
export function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* ------------------------------------------------------------------ Setup code */

/** A new setup code, "GT-XXXXX-XXXXX-XXXXX-XXXXX" (20 base32 characters, 100 bits). */
export function newSetupCode() {
  const s = base32(randomBytes(13)).slice(0, 20);
  return 'GT-' + s.match(/.{5}/g).join('-');
}

/** The form a setup code is hashed in: upper case, no spaces or dashes, no "GT" prefix. */
export function setupCodeKey(code) {
  return String(code).toUpperCase().replace(/[\s-]/g, '').replace(/^GT/, '');
}

/** @param {string} code */
export function hashSetupCode(code) {
  return sha256('goose-tools setup ' + setupCodeKey(code));
}

/* ------------------------------------------------------------------ Password */

/** @param {string} password */
export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) return 'too_short';
  if (password.length > MAX_PASSWORD) return 'too_long';
  return '';
}

/**
 * @param {string} password
 * @param {{iterations?: number, salt?: Uint8Array}} [o]
 * @returns {Promise<string>} "pbkdf2-sha256$iterations$salt$hash", base64 parts.
 */
export async function hashPassword(password, o = {}) {
  const iterations = o.iterations ?? PBKDF2_ITERATIONS;
  const salt = o.salt ?? randomBytes(16);
  const bits = await derive(password, salt, iterations);
  return `pbkdf2-sha256$${iterations}$${b64(salt)}$${b64(bits)}`;
}

/**
 * @param {string} password
 * @param {string} stored
 */
export async function checkPassword(password, stored) {
  const [kind, it, salt, hash] = String(stored).split('$');
  if (kind !== 'pbkdf2-sha256' || !salt || !hash || typeof password !== 'string' || password.length > MAX_PASSWORD) return false;
  const bits = await derive(password, unb64(salt), Number(it));
  return same(b64(bits), hash);
}

/**
 * @param {string} password
 * @param {Uint8Array} salt
 * @param {number} iterations
 */
async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

/* ------------------------------------------------------------------ Authenticator codes (TOTP) */

/** A new authenticator key: 20 random bytes as base32 (RFC 4226 recommends 160 bits). */
export function newTotpKey() {
  return base32(randomBytes(20));
}

/**
 * The otpauth:// address an authenticator app reads from the QR code.
 * @param {string} key Base32.
 * @param {string} host The site, shown in the app.
 */
export function otpauthUri(key, host) {
  const label = encodeURIComponent(`Goose Tools:${host}`);
  return `otpauth://totp/${label}?secret=${key}&issuer=${encodeURIComponent('Goose Tools')}&algorithm=SHA1&digits=${DIGITS}&period=${STEP}`;
}

/**
 * The code for one time step.
 * @param {string} key Base32.
 * @param {number} step
 */
export async function totpAt(key, step) {
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(step));
  const k = await crypto.subtle.importKey('raw', fromBase32(key), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, msg));
  const off = mac[mac.length - 1] & 15;
  const n = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(n % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * The time step a code matches, one step either side allowed for clock drift, or -1.
 * @param {string} key
 * @param {string} code
 * @param {number} [nowMs]
 */
export async function totpStep(key, code, nowMs = Date.now()) {
  const c = String(code).replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return -1;
  const now = Math.floor(nowMs / 1000 / STEP);
  for (const step of [now, now - 1, now + 1]) if (same(await totpAt(key, step), c)) return step;
  return -1;
}

/* ------------------------------------------------------------------ Recovery codes */

/** @returns {string[]} 10 codes, "xxxx-xxxx" as the approved Sign in screen shows them (40 bits each; one use, and
 * failed tries wait). */
export function newRecoveryCodes() {
  return Array.from({ length: RECOVERY_CODES }, () => base32(randomBytes(5)).toLowerCase().replace(/^(.{4})/, '$1-'));
}

/** @param {string} code */
export function hashRecoveryCode(code) {
  return sha256('goose-tools recovery ' + String(code).toUpperCase().replace(/[\s-]/g, ''));
}

/* ------------------------------------------------------------------ Sessions */

/** A new session token for the cookie, and the hash the store keeps. */
export async function newSession() {
  const token = b64(randomBytes(32)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { token, hash: await sha256('goose-tools session ' + token) };
}

/** @param {string} token */
export function sessionHash(token) {
  return sha256('goose-tools session ' + token);
}

/**
 * The cookie's name: __Host- on https (locked to this host, path / and Secure), plain on http://localhost.
 * @param {URL} url
 */
export function cookieName(url) {
  return url.protocol === 'https:' ? '__Host-gt' : 'gt';
}

/**
 * @param {URL} url
 * @param {string} token '' clears it.
 */
export function sessionCookie(url, token) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  const age = token ? SESSION_DAYS * 86400 : 0;
  return `${cookieName(url)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`;
}

/**
 * The session token in a request's cookies, or ''.
 * @param {Request} request
 */
export function readSessionToken(request) {
  return readCookie(request, cookieName(new URL(request.url)));
}

/**
 * A cookie's value, or ''.
 * @param {Request} request
 * @param {string} name
 */
function readCookie(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return '';
}

/* ------------------------------------------------------------------ Known browsers */

// A browser that signed in before carries a device cookie (OWASP, "Slow down online guessing attacks with device
// cookies"). Its failed tries count apart from everyone else's, so a stranger's wrong passwords never make the owner
// wait.

/** Known browsers kept, newest first. */
export const DEVICES = 10;

/** @param {URL} url */
const deviceName = (url) => (url.protocol === 'https:' ? '__Host-gtd' : 'gtd');

/**
 * @param {URL} url
 * @param {string} token
 */
export function deviceCookie(url, token) {
  return `${deviceName(url)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${400 * 86400}${url.protocol === 'https:' ? '; Secure' : ''}`;
}

/** @param {Request} request */
export function readDeviceToken(request) {
  return readCookie(request, deviceName(new URL(request.url)));
}

/** @param {string} token */
export function deviceHash(token) {
  return sha256('goose-tools device ' + token);
}
