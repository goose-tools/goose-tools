// The free check, run on this machine: the same code as goosetools.app/check (lib/, from scripts/sync.mjs). The
// check page's client calls the Worker's handler in-process instead of over the network, so every guard rule
// still applies: public http and https addresses only, redirects checked hop by hop, 2 MB per file, 10 seconds,
// at most 45 requests. Requests name the check in their User-Agent (GooseToolsCheck/1.0) and never pose as a
// crawler. Nothing is sent to goosetools.app.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { Readable } from 'node:stream';
import { runCheck } from '../lib/check/src/client.js';
import { handle } from '../lib/check/src/worker.js';
import { isBlockedIPv4, isBlockedIPv6 } from '../lib/check/src/guard.js';

/**
 * A DNS lookup that refuses any name resolving to a private, local or reserved address. It runs when each
 * connection opens, so a name that changes its answer between checks (DNS rebinding) is caught too.
 * @type {import('node:net').LookupFunction}
 */
export function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err, address, family);
    const list = Array.isArray(address) ? address : [{ address, family }];
    const bad = list.find((a) => (a.family === 6 ? isBlockedIPv6(a.address) : isBlockedIPv4(a.address)));
    if (bad) return callback(Object.assign(new Error('The address points to a private network.'), { code: 'EPRIVATE' }), address, family);
    return callback(null, address, family);
  });
}

/**
 * fetch() for the guard, over node:http and node:https with safeLookup. GET only, redirects not followed (the guard
 * follows them), no compression asked for. Returns a web Response.
 * @param {string} url
 * @param {{method?: string, headers?: Record<string, string>, signal?: AbortSignal}} [init]
 * @returns {Promise<Response>}
 */
export function nodeFetch(url, init = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!lib) return reject(new Error('Only http and https.'));
    const req = lib.request(u, { method: init.method ?? 'GET', headers: init.headers ?? {}, lookup: safeLookup, signal: init.signal }, (res) => {
      const headers = new Headers();
      for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
      const empty = res.statusCode === 204 || res.statusCode === 304 || init.method === 'HEAD';
      resolve(new Response(empty ? null : /** @type {ReadableStream} */ (Readable.toWeb(res)), { status: res.statusCode, headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Run the free check on one page from this machine.
 * @param {string} input What the person or agent typed, for example "yourproduct.dev".
 * @param {{fetchImpl?: typeof fetch, now?: () => number}} [opts] fetchImpl replaces the network (tests).
 */
export function checkPage(input, opts = {}) {
  const site = opts.fetchImpl ?? nodeFetch;
  const endpoint = async (path, init) => handle(new Request('http://local' + path, init), {}, {}, { fetchImpl: site, cache: null });
  return runCheck(input, { fetchImpl: endpoint, endpoint: '/check/fetch', now: opts.now });
}
