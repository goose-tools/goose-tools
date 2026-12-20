/**
 * The Worker's entry: /mcp is the chat-app MCP server (mcp-http.js); /check/fetch is the check's fetch endpoint
 * (worker.js). The site's static files are served by Workers assets before this runs, so any other page request is
 * an address without a page: it gets the 404 page (check/public/404.html, built by site/legal/build.py). The free
 * plugin's old zip addresses (/download/...) redirect to its WordPress.org listing (on WordPress.org since 2026-12-14).
 */
import { FETCH_PATH, handle } from './worker.js';
import { handleMcp, MCP_PATH } from './mcp-http.js';

const PLUGIN_LISTING = 'https://wordpress.org/plugins/goose-tools/';

export default {
  /**
   * @param {Request} request
   * @param {any} env
   * @param {{waitUntil?: (p: Promise<unknown>) => void}} [ctx]
   */
  fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === MCP_PATH) return handleMcp(request, env);
    if (path.startsWith('/download/')) return new Response(null, { status: 301, headers: { location: PLUGIN_LISTING, 'cache-control': 'public, max-age=86400' } });
    if (path !== FETCH_PATH && (request.method === 'GET' || request.method === 'HEAD') && env.ASSETS) return notFound(request, env);
    return handle(request, env, ctx);
  },
};

/** The same headers as the policy pages (public/_headers): the 404 page has no scripts. */
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'public, max-age=300',
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
};

/**
 * @param {Request} request
 * @param {any} env
 */
async function notFound(request, env) {
  const page = await env.ASSETS.fetch(new URL('/404', request.url));
  const body = request.method === 'HEAD' || !page.ok ? null : page.body;
  return new Response(body, { status: 404, headers: PAGE_HEADERS });
}
