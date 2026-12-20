// `import { site } from '@goosetools/goose-tools/site'`: the /_gt/ route for the owner's site. Node 22.13 or later.
//
// Next.js (App Router), app/%5Fgt/[[...path]]/route.js, written by `npx goose-tools setup`:
//   import { site } from '@goosetools/goose-tools/site';
//   export const runtime = 'nodejs';
//   export const dynamic = 'force-dynamic';
//   export const { GET, POST, HEAD } = site({ setup: '<hash>' });
// (A folder named _gt would be private in Next.js; %5F is its documented way to start a URL segment with "_".)
//
// Node (http, Express, Fastify's raw handler):
//   import { site, nodeHandler } from '@goosetools/goose-tools/site';
//   const gt = nodeHandler(site({ setup: '<hash>' }));
//   http.createServer(async (req, res) => { if (await gt(req, res)) return; ... });
//   app.use(gt); // Express: calls next() for anything outside /_gt/
import { createSite, BASE } from './handler.js';

export { createSite as site, BASE };

const MAX_BODY = 64 * 1024;

/**
 * @param {ReturnType<typeof createSite>} s
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next?: () => void) => Promise<boolean>}
 */
export function nodeHandler(s) {
  return async (req, res, next) => {
    const path = (req.url || '/').split('?')[0];
    if (path !== BASE && !path.startsWith(BASE + '/')) {
      if (next) next();
      return false;
    }
    try {
      return await answer(s, req, res, next);
    } catch (e) {
      // Never take the server down: a dropped upload or a bad Host header ends here, not as an unhandled rejection.
      console.error('goose-tools:', e);
      if (!res.headersSent && !res.destroyed) res.writeHead(path === BASE + '/e' ? 204 : 500, { 'cache-control': 'no-store' }).end();
      return true;
    }
  };
}

/**
 * @param {ReturnType<typeof createSite>} s
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {() => void} [next]
 */
async function answer(s, req, res, next) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (/** @type {any} */ (req.socket).encrypted ? 'https' : 'http');
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else if (v !== undefined) headers.set(k, v);
  }
  let body;
  const parsed = /** @type {any} */ (req);
  if (req.method !== 'GET' && req.method !== 'HEAD' && (parsed._body || req.readableEnded)) {
    // Express: express.json(), urlencoded() or text() came first and read the stream. Rebuild the body from req.body.
    const b = parsed.body;
    body = Buffer.isBuffer(b) || typeof b === 'string' ? b : b && typeof b === 'object' ? (req.url || '').startsWith(BASE + '/e') ? new URLSearchParams(b).toString() : JSON.stringify(b) : undefined;
    headers.delete('content-length');
  } else if (req.method !== 'GET' && req.method !== 'HEAD') {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) {
        res.writeHead((req.url || '').startsWith(BASE + '/e') ? 204 : 413).end(); // counting never answers an error
        return true;
      }
      chunks.push(c);
    }
    body = Buffer.concat(chunks);
  }
  const r = await s.handle(new Request(`${proto}://${host}${req.url}`, { method: req.method, headers, body }));
  if (!r) {
    if (next) next();
    return false;
  }
  const out = /** @type {Record<string, string | string[]>} */ (Object.fromEntries(r.headers));
  const cookies = r.headers.getSetCookie();
  if (cookies.length) out['set-cookie'] = cookies; // each cookie its own header
  res.writeHead(r.status, out);
  res.end(req.method === 'HEAD' ? undefined : Buffer.from(await r.arrayBuffer()));
  return true;
}
