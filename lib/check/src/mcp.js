/**
 * The check as an MCP server: one read-only tool, check_site. Shared by both transports:
 * - stdio, in the npm package (`npx @goosetools/goose-tools mcp`, package/src/mcp.js);
 * - Streamable HTTP, at goosetools.app/mcp for chat apps (mcp-http.js).
 *
 * Both protocol eras are served (MCP 2026-07-28, "Versioning and Compatibility"):
 * - Modern (2026-07-28): every request carries _meta io.modelcontextprotocol/protocolVersion and
 *   clientCapabilities, server/discover is implemented, and results carry resultType "complete"
 *   and serverInfo in _meta.
 * - Legacy (2025-11-25 and earlier): an initialize handshake, then requests without _meta.
 */
import { CheckError } from './client.js';
import { addressProblem } from './copy.js';
import { forAgent, asText } from './agent.js';

export const MODERN = ['2026-07-28'];
export const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const V = 'io.modelcontextprotocol/protocolVersion';
export const CAPS = 'io.modelcontextprotocol/clientCapabilities';
const SERVER_INFO = 'io.modelcontextprotocol/serverInfo';
const MISSING_META = 'Missing _meta fields: protocolVersion and clientCapabilities are required.';

export const INSTRUCTIONS =
  'check_site runs the free Goose Tools check on one public page: search and AI crawler access, page text without JavaScript, robots.txt and sitemap, HTTPS, security headers and secret keys in public JavaScript. Each finding has its fix for the detected stack. Apply fixes in the code, let the owner review and deploy, then run check_site again to confirm.';

export const TOOL = {
  name: 'check_site',
  title: 'Check a site',
  description:
    "Run the free Goose Tools check on one public page, for example https://yourproduct.dev/. Finds what keeps search engines and AI answers (ChatGPT, Claude, Perplexity, Bing, Google) out, missing security headers and secret keys in the page's JavaScript. Returns each finding with why it matters and the fix for the site's stack, plus what passed. Reads only public files, the same ones any browser can get. Changes nothing.",
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The page to check. A full address or a domain, for example yourproduct.dev.' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};

/** Why a check did not run, in words an agent can pass on. */
function refusal(e) {
  if (e instanceof CheckError || (e && e.name === 'CheckError')) {
    if (e.code === 'too_large') return 'This page is too large to check here. Check it at https://goosetools.app/check instead.';
    return addressProblem(e.code);
  }
  return `The check could not run: ${(e && e.message) || 'unknown error'}.`;
}

/**
 * Whether a message is a modern request (protocol version in _meta).
 * @param {any} msg
 */
export function isModern(msg) {
  const meta = msg && msg.params && msg.params._meta;
  return Boolean(meta && typeof meta === 'object' && V in meta);
}

/**
 * @typedef {object} Options
 * @property {string} version The server's version.
 * @property {(url: string) => Promise<any>} check Runs the check; resolves to check/src/view.js output.
 * @property {string | null} legacy The legacy version in force for requests without _meta, or null
 *   when an initialize must come first (stdio, before the handshake).
 * @property {(id: unknown) => boolean} [cancelled] Whether the client cancelled this request.
 */

/**
 * Answer one JSON-RPC message.
 * @param {any} msg
 * @param {Options} o
 * @returns {Promise<object | null>} The response, or null for a notification or a cancelled call.
 */
export async function answer(msg, o) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    if (msg && typeof msg === 'object' && msg.id !== undefined && msg.method === undefined && ('result' in msg || 'error' in msg)) return null; // a response to nothing we sent
    return fail(msg && typeof msg === 'object' ? msg.id : null, -32600, 'Invalid request');
  }
  const { id, method, params } = msg;
  if (id === undefined) return null; // notifications get no reply
  const serverInfo = { name: 'goose-tools', title: 'Goose Tools', version: o.version };
  const modern = isModern(msg);
  const reply = (result) => ({ jsonrpc: '2.0', id, result: modern ? { resultType: 'complete', ...result, _meta: { [SERVER_INFO]: serverInfo } } : result });

  if (modern) {
    const meta = params._meta;
    if (typeof meta[V] !== 'string' || !(CAPS in meta)) return fail(id, -32602, MISSING_META);
    if (!MODERN.includes(meta[V])) return fail(id, -32022, 'Unsupported protocol version', { supported: [...MODERN, ...LEGACY], requested: meta[V] });
    switch (method) {
      case 'server/discover':
        return reply({ supportedVersions: [...MODERN, ...LEGACY], capabilities: { tools: {} }, instructions: INSTRUCTIONS });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: [TOOL] });
      case 'tools/call':
        return callTool(id, params, o, reply);
      default:
        return fail(id, -32601, `Method not found: ${method}`);
    }
  }

  switch (method) {
    case 'initialize': {
      const asked = params && params.protocolVersion;
      return reply({ protocolVersion: LEGACY.includes(asked) ? asked : LEGACY[0], capabilities: { tools: {} }, serverInfo, instructions: INSTRUCTIONS });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return o.legacy ? reply({ tools: [TOOL] }) : fail(id, -32602, MISSING_META);
    case 'tools/call':
      return o.legacy ? callTool(id, params, o, reply) : fail(id, -32602, MISSING_META);
    case 'server/discover':
      return fail(id, -32602, MISSING_META);
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

/**
 * @param {unknown} id
 * @param {any} params
 * @param {Options} o
 * @param {(result: object) => object} reply
 */
async function callTool(id, params, o, reply) {
  if (!params || params.name !== TOOL.name) return fail(id, -32602, `Unknown tool: ${params && params.name}`);
  const args = params.arguments;
  if (!args || typeof args.url !== 'string' || !args.url.trim()) {
    return reply({ content: [{ type: 'text', text: 'Send url, the page to check, for example yourproduct.dev.' }], isError: true });
  }
  let result;
  try {
    result = forAgent(await o.check(args.url), o.version);
  } catch (e) {
    if (o.cancelled && o.cancelled(id)) return null;
    return reply({ content: [{ type: 'text', text: refusal(e) }], isError: true });
  }
  if (o.cancelled && o.cancelled(id)) return null;
  return reply({ content: [{ type: 'text', text: asText(result) }], structuredContent: result, isError: false });
}

/**
 * @param {unknown} id
 * @param {number} code
 * @param {string} message
 * @param {unknown} [data]
 */
export function fail(id, code, message, data) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } };
}
