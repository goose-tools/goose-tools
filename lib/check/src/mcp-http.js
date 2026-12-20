/**
 * goosetools.app/mcp: the check's MCP server (mcp.js) over Streamable HTTP, for chat apps that connect
 * to a server address (Claude, ChatGPT). Stateless: no sessions, every POST answered on its own, JSON
 * responses only (no SSE stream, since a check sends nothing before its result).
 *
 * Transport rules (MCP 2026-07-28, basic/transports/streamable-http):
 * - POST only. GET and DELETE get 405. A notification gets 202 with no body.
 * - An Origin header that is present and not allowed gets 403.
 * - Modern requests: MCP-Protocol-Version must match _meta, Mcp-Method must match the method, and
 *   tools/call needs Mcp-Name matching the tool (Base64 form decoded). Otherwise 400 with -32020.
 *   An unsupported version is 400 with -32022; an unknown method is 404 with -32601.
 * - Legacy requests (2025-11-25 and earlier): initialize is answered without a session id. Later
 *   requests carry MCP-Protocol-Version; one without it is taken as 2025-03-26, as the spec allows.
 *
 * CPU: the free Workers plan lists 10 ms a request. Warm, the check takes about 0.03 ms a KB of HTML
 * on a laptop; cold (the first run in an isolate, which is most runs at low traffic) it costs several
 * times that. Measured with wrangler tail on 2026-11-24, 18 calls: 3 to 182 ms of CPU, every outcome
 * "ok" (none stopped for CPU). To keep the cost down, this server checks pages up to MCP_MAX_PAGE_KB
 * (256 KB), reads up to MCP_MAX_SCRIPT_KB (1 MB) of scripts, and stops reading one byte past each limit.
 * A larger page is sent to goosetools.app/check, which runs in the visitor's browser. Both limits are
 * vars in wrangler.jsonc.
 */
import { answer, fail, isModern, MODERN, LEGACY, V } from './mcp.js';
import { runCheck, CheckError } from './client.js';
import { handle, FETCH_PATH, MAX_SUBREQUESTS } from './worker.js';

export const MCP_PATH = '/mcp';
export const VERSION = '0.2.1';
const MAX_BODY = 64 * 1024;
const ORIGINS = ['https://goosetools.app'];
const CODES = { headerMismatch: -32020 };

/**
 * @typedef {object} Env
 * @property {{limit: (o: {key: string}) => Promise<{success: boolean}>}} [MCP_RATE_LIMITER] Checks a minute per address.
 * @property {string} [MCP_MAX_PAGE_KB]
 * @property {string} [MCP_MAX_SCRIPT_KB]
 * @property {string} [ALLOWED_ORIGINS] Extra origins, comma-separated, for local development.
 */

/**
 * @param {Request} request
 * @param {Env} env
 * @param {{fetchImpl?: typeof fetch}} [deps] For tests.
 * @returns {Promise<Response>}
 */
export async function handleMcp(request, env = {}, deps = {}) {
  const origin = request.headers.get('origin');
  const allowed = [...ORIGINS, ...(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)];
  if (origin && !allowed.includes(origin)) return json(403, fail(null, -32600, 'Origin not allowed'));
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });

  let msg;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json(413, fail(null, -32600, 'Request too large'));
    msg = JSON.parse(raw);
  } catch {
    return json(400, fail(null, -32700, 'Parse error'));
  }
  if (Array.isArray(msg)) return json(400, fail(null, -32600, 'Batches are not supported'));
  if (!msg || typeof msg !== 'object') return json(400, fail(null, -32600, 'Invalid request'));
  // A notification, or a response to nothing this server sent: accepted, no body.
  if (msg.id === undefined || (msg.method === undefined && ('result' in msg || 'error' in msg))) return new Response(null, { status: 202 });

  const h = (name) => request.headers.get(name);
  /** @type {string} */
  let legacy = '2025-03-26';
  if (isModern(msg)) {
    const mismatch = headerMismatch(msg, h);
    if (mismatch) return json(400, fail(msg.id, CODES.headerMismatch, `Header mismatch: ${mismatch}`));
  } else {
    const asked = h('mcp-protocol-version');
    if (asked && MODERN.includes(asked)) return json(400, fail(msg.id, -32602, 'Missing _meta fields: protocolVersion and clientCapabilities are required.'));
    if (asked && !LEGACY.includes(asked)) return json(400, fail(msg.id, -32600, `Unsupported protocol version: ${asked}`));
    if (asked) legacy = asked;
  }

  const kb = (v, d) => (Number(v) > 0 ? Number(v) : d) * 1024;
  const check = async (/** @type {string} */ url) => {
    if (env.MCP_RATE_LIMITER) {
      const { success } = await env.MCP_RATE_LIMITER.limit({ key: h('cf-connecting-ip') || 'unknown' });
      if (!success) throw new CheckError('rate_limited');
    }
    const maxPageBytes = kb(env.MCP_MAX_PAGE_KB, 256);
    const maxScriptBytes = kb(env.MCP_MAX_SCRIPT_KB, 1024);
    const site = shared(deps.fetchImpl ?? globalThis.fetch.bind(globalThis), MAX_SUBREQUESTS);
    // Reading stops one byte past each limit: a larger page is refused without reading all of it.
    const limits = { fetchImpl: site, cache: null, pageMaxBytes: maxPageBytes + 1, scriptMaxBytes: maxScriptBytes + 1 };
    const endpoint = (/** @type {string} */ path, /** @type {RequestInit} */ init) => handle(new Request('https://goosetools.app' + path, init), {}, {}, limits);
    return runCheck(url, { fetchImpl: /** @type {any} */ (endpoint), endpoint: FETCH_PATH, maxPageBytes, maxScriptBytes });
  };

  let res;
  try {
    res = await answer(msg, { version: VERSION, check, legacy });
  } catch {
    return json(500, fail(msg.id, -32603, 'Internal error'));
  }
  if (!res) return new Response(null, { status: 202 });
  return json(statusOf(res), res);
}

/**
 * Why the mirrored headers do not match the body, or ''.
 * @param {any} msg
 * @param {(name: string) => string | null} h
 */
function headerMismatch(msg, h) {
  const version = h('mcp-protocol-version');
  if (!version) return 'MCP-Protocol-Version is missing';
  if (version !== msg.params._meta[V]) return `MCP-Protocol-Version ${version} does not match the body`;
  const method = h('mcp-method');
  if (!method) return 'Mcp-Method is missing';
  if (method !== msg.method) return `Mcp-Method ${method} does not match the body`;
  if (msg.method === 'tools/call') {
    const name = h('mcp-name');
    if (name === null) return 'Mcp-Name is missing';
    const decoded = decodeHeader(name);
    if (decoded === null) return 'Mcp-Name is not valid';
    if (decoded !== msg.params.name) return `Mcp-Name does not match the body`;
  }
  return '';
}

/**
 * A header value, with the =?base64?...?= form decoded.
 * @param {string} v
 * @returns {string | null}
 */
export function decodeHeader(v) {
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(v);
  if (!m) return v;
  try {
    const bin = atob(m[1]);
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** @param {any} res */
function statusOf(res) {
  if (!res.error) return 200;
  const c = res.error.code;
  if (c === -32601) return 404;
  if (c === -32022 || c === -32020 || c === -32700 || c === -32600) return 400;
  if (c === -32602 && /^Missing _meta/.test(res.error.message)) return 400;
  return 200;
}

/**
 * One fetch budget for the whole check: both calls together stay under the Free plan's 50 subrequests.
 * @param {typeof fetch} f
 * @param {number} max
 * @returns {typeof fetch}
 */
function shared(f, max) {
  let n = 0;
  return /** @type {typeof fetch} */ ((input, init) => (++n > max ? Promise.reject(new Error('subrequest budget')) : f(input, init)));
}

/**
 * @param {number} status
 * @param {object} body
 */
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
