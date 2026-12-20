/**
 * What a site is built with and where it is served from, so each finding shows the fix for that
 * stack. Read from the page's HTML and response headers only. A guess, never a claim: when
 * nothing matches, the fix steps fall back to the general ones.
 *
 * Signals used (each a default output of the tool named):
 * - WordPress: /wp-content/ or /wp-includes/ paths, its generator meta tag, or the api.w.org Link header.
 *   WooCommerce: its plugin path or its woocommerce classes, on a WordPress page.
 * - Next.js: /_next/static/, __NEXT_DATA__, <div id="__next">.
 * - Nuxt: /_nuxt/, <div id="__nuxt">.
 * - Astro: /_astro/, <meta name="generator" content="Astro ...">.
 * - SvelteKit: /_app/immutable/.
 * - Gatsby: <div id="___gatsby">.
 * - Hugo, Jekyll, Eleventy: their generator meta tag.
 * - Vite: a module script from /assets/ (Vite's default build folder). React when the page has
 *   <div id="root">, Vue when <div id="app">.
 * - Hosts: cf-ray (Cloudflare), x-vercel-id (Vercel), fly-request-id
 *   (Fly.io), x-amz-cf-id (CloudFront), and the Server header (GitHub Pages, Caddy, nginx, Apache).
 */

/**
 * @param {string} html
 * @param {Headers} headers
 * @returns {{framework: string | null, host: string | null, cloudflare: boolean, woocommerce: boolean}}
 */
export function detect(html, headers) {
  const fw = framework(html, headers);
  const head = html.slice(0, 200000);
  return { framework: fw, host: host(headers), cloudflare: headers.has('cf-ray'), woocommerce: fw === 'wordpress' && /\/plugins\/woocommerce\/|\bwoocommerce\b/i.test(head) };
}

/**
 * @param {string} html
 * @param {Headers} [headers]
 */
function framework(html, headers) {
  const head = html.slice(0, 200000);
  const generator = /<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)/i.exec(head)?.[1] ?? /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']generator["']/i.exec(head)?.[1] ?? '';
  if (/\/wp-(?:content|includes)\//.test(head) || /^WordPress\b/i.test(generator) || /api\.w\.org/.test(headers?.get('link') || '')) return 'wordpress';
  if (/\/_next\/static\/|__NEXT_DATA__|id=["']__next["']/.test(head)) return 'next';
  if (/\/_nuxt\/|id=["']__nuxt["']/.test(head)) return 'nuxt';
  if (/\/_astro\//.test(head) || /^Astro\b/i.test(generator)) return 'astro';
  if (/\/_app\/immutable\//.test(head)) return 'sveltekit';
  if (/id=["']___gatsby["']/.test(head)) return 'gatsby';
  if (/^Hugo\b/i.test(generator)) return 'hugo';
  if (/^Jekyll\b/i.test(generator)) return 'jekyll';
  if (/^Eleventy\b/i.test(generator)) return 'eleventy';
  if (/<script[^>]+type=["']module["'][^>]+src=["'][^"']*\/assets\/[^"']+\.js/i.test(head) || /<script[^>]+src=["'][^"']*\/assets\/[^"']+\.js["'][^>]+type=["']module["']/i.test(head)) {
    if (/id=["']root["']/.test(head)) return 'vite-react';
    if (/id=["']app["']/.test(head)) return 'vite-vue';
    return 'vite';
  }
  if (!/<script\b/i.test(head)) return 'static';
  return null;
}

/** @param {Headers} headers */
function host(headers) {
  const server = (headers.get('server') || '').toLowerCase();
  if (headers.has('x-vercel-id') || server === 'vercel') return 'vercel';
  if (headers.has('fly-request-id')) return 'fly';
  if (server === 'github.com') return 'github-pages';
  if (headers.has('x-amz-cf-id')) return 'cloudfront';
  if (server.startsWith('caddy')) return 'caddy';
  if (server.startsWith('nginx')) return 'nginx';
  if (server.startsWith('apache')) return 'apache';
  if (server === 'cloudflare') return 'cloudflare';
  return null;
}
