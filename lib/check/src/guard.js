/**
 * Guards for the check Worker's `POST /fetch`: refuse server-side request forgery and stay
 * inside the Workers Free plan limits.
 *
 * Rules (spec/standalone.md section 3):
 * - http and https only, ports 80 and 443 only, no user name or password in the URL.
 * - No IP literal in a private, loopback, link-local, CGNAT, multicast or reserved range,
 *   for IPv4 and IPv6. Public IP literals are allowed.
 * - Hostnames must look like public DNS names. Names that are local by definition are refused.
 * - Redirects are followed by hand, at most 5, and every hop is checked again.
 * - Only the first 2 MB of a body is read. Past that, the stream is cut and the result is marked
 *   `truncated`, so a large page is still checked (Googlebot also reads a capped prefix). With
 *   `overflow: 'refuse'` it is refused instead. The whole fetch has 10 seconds.
 *
 * Hostnames that resolve to private addresses:
 * A Worker cannot see the address a hostname resolves to, so this module cannot check it.
 * Cloudflare's Workers security model says every outbound request from a Worker goes through a
 * local proxy that "verifies that the request is either addressed to a public Internet service
 * or to the Worker's zone's own origin server, not to internal services that might be visible
 * on the local machine or network."
 * Source: https://developers.cloudflare.com/workers/reference/security-model/
 * So a public name that points at 10.0.0.1 or 127.0.0.1 (including DNS rebinding) is stopped by
 * the platform, not by this file. What this file does about it:
 * - It refuses names that are private by construction (localhost, .local, .internal,
 *   .home.arpa and other special-use names, single-label names, numeric last labels).
 * - It checks every redirect hop, so a public page cannot hand the Worker a private literal.
 * - It does not look names up over DNS-over-HTTPS. A lookup would not match the address the
 *   platform connects to (rebinding wins that race), and it would cost subrequests from the
 *   Free plan's 50 per request.
 * - The check Worker should run on a zone with no origin server, so "the Worker's zone's own
 *   origin" has nothing behind it.
 * Confirmed on the deployed Worker 2026-11-20 (check/dev/risk3.mjs): public names that point at
 * 127.0.0.1, 10.0.0.1 and 169.254.169.254, and a rebinding name, all got Cloudflare error 1016.
 *
 * Plain JavaScript, no dependencies. Written for the Workers runtime; tests run it in Node.
 */

import { TLDS } from './tlds.js';

export const MAX_REDIRECTS = 5;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const TIMEOUT_MS = 10_000;
export const MAX_URL_LENGTH = 2048;

const ALLOWED_PORTS = new Set(['', '80', '443']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Special-use and private-use names (RFC 6761, RFC 6762, RFC 8375, RFC 7686, and the
 * ICANN reservation of .internal). Matched as the whole name or as its last labels.
 */
const BLOCKED_SUFFIXES = [
  'localhost',
  'local',
  'localdomain',
  'internal',
  'intranet',
  'lan',
  'home',
  'corp',
  'home.arpa',
  'test',
  'example',
  'invalid',
  'onion',
  'arpa',
];

/** A refusal with a stable machine-readable code. */
export class GuardError extends Error {
  /**
   * @param {string} code Short code, for example `private_address`.
   * @param {string} message Plain-language reason.
   */
  constructor(code, message) {
    super(message);
    this.name = 'GuardError';
    this.code = code;
  }
}

/**
 * Parse a dotted-quad IPv4 string into a 32-bit unsigned number.
 * The URL parser has already turned forms like 0x7f.1 or 2130706433 into a dotted quad.
 * @param {string} s
 * @returns {number | null}
 */
function parseIPv4(s) {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

/**
 * IPv4 ranges that are not public (IANA IPv4 Special-Purpose Address Registry, plus multicast
 * and the reserved 240.0.0.0/4 block). Each entry is [network, prefix length].
 * @type {[string, number][]}
 */
const IPV4_BLOCKED = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT shared address space
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, includes cloud metadata 169.254.169.254
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay anycast, deprecated
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, includes broadcast 255.255.255.255
];

const IPV4_BLOCKED_NUMERIC = IPV4_BLOCKED.map(([net, len]) => {
  const n = /** @type {number} */ (parseIPv4(net));
  const size = 2 ** (32 - len);
  return { start: n, end: n + size - 1 };
});

/**
 * @param {string} ip Dotted-quad IPv4 address.
 * @returns {boolean} True when the address is not a public unicast address.
 */
export function isBlockedIPv4(ip) {
  const n = parseIPv4(ip);
  if (n === null) return true;
  return IPV4_BLOCKED_NUMERIC.some((r) => n >= r.start && n <= r.end);
}

/**
 * Expand an IPv6 address (without brackets) into 8 numbers of 16 bits.
 * Accepts an embedded IPv4 tail such as ::ffff:1.2.3.4.
 * @param {string} s
 * @returns {number[] | null}
 */
function parseIPv6(s) {
  let text = s.toLowerCase();
  if (text.includes('%')) return null; // zone ids never appear in URLs we accept
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail);
    if (v4 === null) return null;
    text = `${text.slice(0, lastColon + 1)}${Math.floor(v4 / 65536).toString(16)}:${(v4 % 65536).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  /** @param {string} h */
  const groups = (h) => (h === '' ? [] : h.split(':'));
  /** @param {string[]} g */
  const nums = (g) => g.map((x) => (/^[0-9a-f]{1,4}$/.test(x) ? parseInt(x, 16) : NaN));
  const a = nums(groups(halves[0]));
  const b = halves.length === 2 ? nums(groups(halves[1])) : [];
  if ([...a, ...b].some(Number.isNaN)) return null;
  const total = a.length + b.length;
  if (halves.length === 1) return total === 8 ? a : null;
  if (total > 7) return null;
  return [...a, ...new Array(8 - total).fill(0), ...b];
}

/**
 * IPv6 is public only inside 2000::/3 (global unicast). Inside that block, these are refused:
 * 2001::/23 (IETF protocol assignments, includes Teredo 2001::/32), 2001:db8::/32 and
 * 3fff::/20 (documentation), and 2002::/16 when its embedded IPv4 address is not public (6to4).
 * Everything outside 2000::/3 is refused, which covers ::, ::1, IPv4-mapped ::ffff:0:0/96,
 * NAT64 64:ff9b::/96, discard 100::/64, unique local fc00::/7, link-local fe80::/10,
 * site-local fec0::/10, multicast ff00::/8 and SRv6 5f00::/16.
 * @param {string} ip IPv6 address without brackets.
 * @returns {boolean} True when the address is not a public unicast address.
 */
export function isBlockedIPv6(ip) {
  const g = parseIPv6(ip);
  if (!g) return true;
  if ((g[0] & 0xe000) !== 0x2000) return true; // outside 2000::/3
  if (g[0] === 0x2001 && g[1] < 0x0200) return true; // 2001::/23
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32
  if (g[0] === 0x3fff && g[1] < 0x1000) return true; // 3fff::/20
  if (g[0] === 0x2002) {
    const v4 = `${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}`;
    return isBlockedIPv4(v4);
  }
  return false;
}

/**
 * @param {string} host Hostname as the URL parser returns it (lowercase, punycode).
 * @returns {string | null} Refusal code, or null when the name looks like a public DNS name.
 */
function hostnameProblem(host) {
  if (host.length === 0 || host.length > 253) return 'bad_hostname';
  if (host.endsWith('.')) return 'bad_hostname';
  const labels = host.split('.');
  if (labels.length < 2) return 'blocked_host';
  for (const label of labels) {
    if (label.length < 1 || label.length > 63) return 'bad_hostname';
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return 'bad_hostname';
  }
  const tld = labels[labels.length - 1];
  if (/^\d+$/.test(tld)) return 'bad_hostname';
  for (const suffix of BLOCKED_SUFFIXES) {
    if (host === suffix || host.endsWith('.' + suffix)) return 'blocked_host';
  }
  // The last label must be a real top-level domain (IANA's list, check/src/tlds.js).
  if (!TLDS.has(tld)) return 'bad_hostname';
  return null;
}

/**
 * @typedef {object} TargetOk
 * @property {true} ok
 * @property {URL} url Normalized URL, fragment removed.
 *
 * @typedef {object} TargetRefused
 * @property {false} ok
 * @property {string} code
 * @property {string} reason
 */

/**
 * Check one URL against the rules. Pure: no network, no DNS.
 * @param {string | URL} input
 * @returns {TargetOk | TargetRefused}
 */
export function validateTarget(input) {
  const raw = String(input);
  if (raw.length > MAX_URL_LENGTH) return refuse('bad_url', 'The address is too long.');
  /** @type {URL} */
  let url;
  try {
    url = new URL(raw);
  } catch {
    return refuse('bad_url', 'The address is not a valid URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return refuse('bad_scheme', 'Only http and https addresses can be checked.');
  }
  if (url.username !== '' || url.password !== '') {
    return refuse('credentials', 'Addresses with a user name or password are not fetched.');
  }
  if (!ALLOWED_PORTS.has(url.port)) {
    return refuse('bad_port', 'Only ports 80 and 443 can be checked.');
  }
  const host = url.hostname;
  if (host.startsWith('[')) {
    if (isBlockedIPv6(host.slice(1, -1))) {
      return refuse('private_address', 'The address points to a private or reserved network.');
    }
  } else if (parseIPv4(host) !== null) {
    if (isBlockedIPv4(host)) {
      return refuse('private_address', 'The address points to a private or reserved network.');
    }
  } else {
    const problem = hostnameProblem(host);
    if (problem === 'blocked_host') return refuse(problem, 'The name is for local or private networks.');
    if (problem) return refuse(problem, 'The name is not a valid public hostname.');
  }
  url.hash = '';
  return { ok: true, url };
}

/**
 * @param {string} code
 * @param {string} reason
 * @returns {TargetRefused}
 */
function refuse(code, reason) {
  return { ok: false, code, reason };
}

/**
 * @typedef {object} GuardedResponse
 * @property {string} url Final URL after redirects.
 * @property {number} status
 * @property {Headers} headers
 * @property {Uint8Array} body At most MAX_BODY_BYTES.
 * @property {boolean} truncated True when the body was longer than the limit and was cut.
 * @property {string[]} redirects Every URL that answered with a redirect, in order.
 */

/**
 * @typedef {object} GuardedFetchOptions
 * @property {HeadersInit} [headers] Request headers, for example a User-Agent.
 * @property {typeof fetch} [fetchImpl] Defaults to the global fetch.
 * @property {(url: string | URL) => TargetOk | TargetRefused} [validate] Defaults to validateTarget.
 *   Tests swap it to reach a local server. Production code must not pass it.
 * @property {number} [timeoutMs] Overall limit for every hop and the body. Default 10 seconds.
 * @property {number} [maxBytes] Body limit. Default 2 MB.
 * @property {'truncate' | 'refuse'} [overflow] What to do past the limit. Default 'truncate'.
 * @property {number} [maxRedirects] Default 5.
 */

/**
 * GET a URL under the guard rules. Throws GuardError on any refusal.
 * @param {string | URL} target
 * @param {GuardedFetchOptions} [options]
 * @returns {Promise<GuardedResponse>}
 */
export async function guardedFetch(target, options = {}) {
  const {
    headers,
    fetchImpl = globalThis.fetch,
    validate = validateTarget,
    timeoutMs = TIMEOUT_MS,
    maxBytes = MAX_BODY_BYTES,
    maxRedirects = MAX_REDIRECTS,
    overflow = 'truncate',
  } = options;

  const controller = new AbortController();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const timedOut = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new GuardError('timeout', `No complete answer within ${timeoutMs / 1000} seconds.`));
    }, timeoutMs);
  });
  timedOut.catch(() => {}); // handled through the race below

  try {
    return await Promise.race([run(), timedOut]);
  } finally {
    clearTimeout(timer);
  }

  async function run() {
    /** @type {string[]} */
    const redirects = [];
    let current = String(target);
    for (let hop = 0; ; hop++) {
      const check = validate(current);
      if (!check.ok) throw new GuardError(check.code, check.reason);
      const url = check.url;

      /** @type {Response} */
      let res;
      try {
        res = await fetchImpl(url.href, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch {
        if (controller.signal.aborted) throw new GuardError('timeout', 'The site took too long to answer.');
        throw new GuardError('fetch_failed', 'The site could not be reached.');
      }

      const location = res.headers.get('location');
      if (REDIRECT_STATUSES.has(res.status) && location) {
        await discard(res);
        if (hop >= maxRedirects) {
          throw new GuardError('too_many_redirects', `More than ${maxRedirects} redirects.`);
        }
        redirects.push(url.href);
        try {
          current = new URL(location, url).href;
        } catch {
          throw new GuardError('bad_redirect', 'A redirect pointed to an invalid address.');
        }
        continue;
      }

      const declared = Number(res.headers.get('content-length'));
      if (overflow === 'refuse' && Number.isFinite(declared) && declared > maxBytes) {
        await discard(res);
        throw new GuardError('too_large', `The response is larger than ${maxBytes / 1024 / 1024} MB.`);
      }
      const { body, truncated } = await readCapped(res, maxBytes, overflow, controller.signal);
      return { url: url.href, status: res.status, headers: res.headers, body, truncated, redirects };
    }
  }
}

/**
 * Read a body into memory, stopping as soon as it passes the limit.
 * @param {Response} res
 * @param {number} maxBytes
 * @param {'truncate' | 'refuse'} overflow
 * @param {AbortSignal} signal
 * @returns {Promise<{ body: Uint8Array, truncated: boolean }>}
 */
async function readCapped(res, maxBytes, overflow, signal) {
  if (!res.body) return { body: new Uint8Array(0), truncated: false };
  const reader = res.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let size = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > maxBytes) {
        await reader.cancel().catch(() => {});
        if (overflow === 'refuse') {
          throw new GuardError('too_large', `The response is larger than ${maxBytes / 1024 / 1024} MB.`);
        }
        chunks.push(value.subarray(0, maxBytes - size));
        size = maxBytes;
        truncated = true;
        break;
      }
      size += value.byteLength;
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof GuardError) throw err;
    if (signal.aborted) throw new GuardError('timeout', 'The site took too long to answer.');
    throw new GuardError('fetch_failed', 'The response was cut off.');
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return { body: out, truncated };
}

/**
 * Drop a response body without reading it, so the connection is freed.
 * @param {Response} res
 */
async function discard(res) {
  try {
    await res.body?.cancel();
  } catch {
    // nothing to free
  }
}
