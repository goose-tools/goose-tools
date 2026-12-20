/**
 * How to fix each finding, for the stack the check detected. HTML in the approved prototype's
 * markup (gt-steps, gt-code with a Copy button, tabs between ways to fix).
 *
 * Status, in a comment beside each block:
 * - approved: from the approved prototype (2026-11-20), with the site's host filled in.
 * - draft: not yet approved. Nothing marked draft ships before the owner approves it.
 * Facts that still need checking against vendor docs before approval are marked "verify".
 */

import { list } from './copy.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const mono = (s) => `<span class="gt-mono">${esc(s)}</span>`;
export const code = (file, text) => `<div class="gt-code"><div class="gt-code__bar"><span>${esc(file)}</span><button type="button" class="gt-copy" data-copy>Copy</button></div><pre><code>${esc(text)}</code></pre></div>`;
const steps = (items, note) => `<ol class="gt-steps">${items.map((i) => `<li>${i}</li>`).join('\n')}</ol>${note ? `<p class="gt-steps__note">${note}</p>` : ''}`;
const p = (s) => `<p>${s}</p>`;
let tabSeq = 0;
export const tabs = (label, items) => {
  const group = 'fx' + ++tabSeq;
  return `<div class="gs-toggle gs-toggle--compact" role="tablist" aria-label="${esc(label)}">${items.map((t, i) => `<button type="button" role="tab" id="${group}-t${i}" aria-controls="${group}-p${i}" aria-selected="${i === 0}" data-group="${group}">${esc(t.label)}</button>`).join('')}</div>${items.map((t, i) => `<div role="tabpanel" id="${group}-p${i}" aria-labelledby="${group}-t${i}"${i ? ' hidden' : ''}>${t.body}</div>`).join('')}`;
};
const lede = (s) => `<p class="gt-steps__lede">${s}</p>`;
const AGAIN = p('Deploy, then check again.');
const APACHE_AGAIN = p(`Save. If you changed the virtual host, reload Apache. Then check again.`) + code('Terminal', 'sudo apachectl graceful'); // approved 2026-11-20

/**
 * @param {import('./analyze.js').Finding} f
 * @param {{host: string, cloudflare: boolean, stack: {framework: string|null, host: string|null}}} ctx
 * @returns {{html: string, cloudflare?: boolean}}
 */
export function fixSteps(f, ctx) {
  const fw = ctx.stack.framework;
  const host = ctx.stack.host;
  switch (f.id) {
    case 'empty_page':
      if (fw === 'vite-react') return { html: lede('Two ways for Vite and React.') + tabs('Ways to fix', [{ label: 'index.html', body: emptyQuick(ctx) }, { label: 'Prerender', body: EMPTY_PRERENDER }]) }; // approved
      return { html: steps([p('Make the server send this page as HTML, with its text in it. Prerendering at build time or rendering on the server both do that.'), AGAIN]) }; // approved 2026-11-20
    case 'hsts': {
      if (f.level === 'unchecked') return { html: steps([p('Serve the site over HTTPS. Most hosts turn it on in their settings.'), AGAIN]) }; // approved 2026-11-20
      const ways = [];
      const origin = HEADER_WAYS[host] ? host : null;
      if (origin) ways.push({ label: HEADER_WAYS[origin].label, body: HEADER_WAYS[origin].hsts(ctx) });
      if (ctx.cloudflare) ways.push({ label: 'Cloudflare', body: HSTS_CLOUDFLARE }); // approved
      if (!ways.length) ways.push({ label: 'Header', body: steps([p(`Send this header from your server or host on every HTTPS answer.`) + code('Header', 'Strict-Transport-Security: max-age=31536000'), AGAIN]) }); // approved 2026-11-20
      const intro = ways.length > 1 ? lede(`Set it in ${ways.map((w) => w.label).join(' or in ')}. One is enough.`) : ''; // approved wording for two
      return { html: intro + (ways.length > 1 ? tabs('Where to set the header', ways) : ways[0].body), cloudflare: true };
    }
    case 'headers_missing': {
      const missing = f.data.missing;
      const origin = HEADER_WAYS[host] ? host : null;
      if (origin) return { html: HEADER_WAYS[origin].headers(ctx, missing), cloudflare: true };
      return { html: steps([p('Send these headers from your server or host on every answer.') + code('Headers', missing.map((h) => `${h}: ${HEADER_VALUE[h]}`).join('\n')), AGAIN]), cloudflare: true }; // approved 2026-11-20
    }
    case 'sitemap_missing':
      if (fw === 'vite-react' || fw === 'vite-vue' || fw === 'vite') return { html: sitemapVite(ctx) }; // approved
      return {
        html: steps([
          p(`Add ${mono('sitemap.xml')} at the root of the site. List each page in it.`) + code('sitemap.xml', sitemapXml(ctx)),
          (f.data.robots ? p(`Add the Sitemap line to ${mono('robots.txt')}.`) : p(`Add ${mono('robots.txt')} at the root of the site, with this line.`)) + code('robots.txt', `Sitemap: https://${ctx.host}/sitemap.xml`),
          AGAIN,
        ]),
      }; // approved 2026-11-20
    case 'key_leaked':
      return { html: steps([p(`Revoke the key ${KEY_DASHBOARD[f.data.type]}. Create a new one. Anyone may have copied the old one.`), p(`Use the new key only in server code, such as an API route or a serverless function. Never put it in a variable starting with ${mono('VITE_')} or ${mono('NEXT_PUBLIC_')}. Those go into public JavaScript.`), AGAIN]) }; // approved 2026-11-20, verify dashboard names
    case 'crawlers_refused':
      return { html: steps([p(`Open ${mono('robots.txt')}. Remove the Disallow lines for ${list(f.data.engines.map((e) => mono(e.token)))}.`), AGAIN], ctx.cloudflare ? 'If Cloudflare manages your robots.txt, change it in the Cloudflare dashboard instead.' : '') }; // approved 2026-11-20, verify Cloudflare label
    case 'noindex':
      return {
        html:
          f.data.where === 'header'
            ? steps([p('Find where your server or host adds the X-Robots-Tag header. Remove noindex from it.'), AGAIN]) // approved 2026-11-20
            : steps([p('Remove this tag from the page head.') + code('HTML', '<meta name="robots" content="noindex">'), AGAIN]), // approved 2026-11-20
      };
    case 'hidden_text':
      return { html: steps([p('Remove the hidden text from the page. If visitors should read it, show it.'), AGAIN]) }; // approved 2026-11-20
    case 'signals_disagree':
      return { html: steps([p(`Decide what AI tools may do with your pages. Then make the rules in ${mono('robots.txt')}, its Content-Signal line and ${mono('llms.txt')} say the same.`), AGAIN]) }; // approved 2026-11-20
    default:
      return { html: '' };
  }
}

const HEADER_VALUE = { 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Content-Type-Options': 'nosniff' };
const KEY_DASHBOARD = { supabase_service_role: 'in your Supabase project settings', openai: 'on your OpenAI API keys page', stripe: 'in the Stripe Dashboard' }; // approved 2026-11-20, verify

/** Per host: where headers are set. All approved 2026-11-20. */
const HEADER_WAYS = {
  caddy: {
    label: 'Caddy',
    hsts: (ctx) => steps([p("Add the header line to your site's block in the Caddyfile.") + code('Caddyfile', `${ctx.host} {\n    header Strict-Transport-Security "max-age=31536000"\n    # your other lines stay as they are\n}`), p('Reload Caddy, then check again.') + code('Terminal', 'caddy reload')]), // approved
    headers: (ctx, missing) => steps([p("Add the header block to your site's block in the Caddyfile.") + code('Caddyfile', `${ctx.host} {\n    header {\n${missing.map((h) => `        ${h} "${HEADER_VALUE[h]}"`).join('\n')}\n    }\n    # your other lines stay as they are\n}`), p('Reload Caddy, then check again.') + code('Terminal', 'caddy reload')]), // approved
  },
  nginx: {
    label: 'nginx',
    hsts: () => steps([p('Add this line to the server block for HTTPS.') + code('nginx.conf', 'add_header Strict-Transport-Security "max-age=31536000" always;'), p('Reload nginx, then check again.') + code('Terminal', 'sudo nginx -s reload')]), // approved 2026-11-20
    headers: (ctx, missing) => steps([p('Add these lines to the server block.') + code('nginx.conf', missing.map((h) => `add_header ${h} "${HEADER_VALUE[h]}" always;`).join('\n')), p('Reload nginx, then check again.') + code('Terminal', 'sudo nginx -s reload')]), // approved 2026-11-20
  },
  apache: {
    label: 'Apache',
    hsts: () => steps([p(`Add this line to the HTTPS virtual host or ${mono('.htaccess')}. It needs mod_headers.`) + code('.htaccess', 'Header always set Strict-Transport-Security "max-age=31536000"'), APACHE_AGAIN]), // approved 2026-11-20
    headers: (ctx, missing) => steps([p(`Add these lines to the virtual host or ${mono('.htaccess')}. They need mod_headers.`) + code('.htaccess', missing.map((h) => `Header always set ${h} "${HEADER_VALUE[h]}"`).join('\n')), APACHE_AGAIN]), // approved 2026-11-20
  },
  vercel: {
    label: 'Vercel',
    hsts: () => steps([p(`Add a headers rule to ${mono('vercel.json')} at the root of the project.`) + code('vercel.json', vercelJson({ 'Strict-Transport-Security': 'max-age=31536000' })), AGAIN]), // approved 2026-11-20
    headers: (ctx, missing) => steps([p(`Add a headers rule to ${mono('vercel.json')} at the root of the project.`) + code('vercel.json', vercelJson(Object.fromEntries(missing.map((h) => [h, HEADER_VALUE[h]])))), AGAIN]), // approved 2026-11-20
  },
};

function vercelJson(h) {
  return JSON.stringify({ headers: [{ source: '/(.*)', headers: Object.entries(h).map(([key, value]) => ({ key, value })) }] }, null, 2);
}

const HSTS_CLOUDFLARE = steps([
  p('In the Cloudflare dashboard, open SSL/TLS, then Edge Certificates.'),
  p('Find HTTP Strict Transport Security (HSTS). Select Enable HSTS, then I understand, then Next.'),
  p('Set Max Age Header to 6 months or more. Save, then check again.'),
]); // approved

function emptyQuick(ctx) {
  // approved
  return steps(
    [
      p(`Open ${mono('index.html')}.`),
      p(`Put the page's main text inside ${mono('<div id="root">')}.`) + code('index.html', `<body>\n  <div id="root">\n    <h1>Your page title</h1>\n    <p>The first lines visitors read.</p>\n  </div>\n</body>`),
      p('Deploy, then check again. React replaces this text when the app starts.'),
    ],
    'This covers the home page. Prerender covers every route.',
  );
}

const EMPTY_PRERENDER = steps([
  p(`Add ${mono('src/entry-server.jsx')}. It renders the app to HTML.`) + code('src/entry-server.jsx', "import { renderToString } from 'react-dom/server'\nimport App from './App'\n\nexport function render() {\n  return renderToString(<App />)\n}"),
  p(`Add ${mono('prerender.js')}. It writes that HTML into ${mono('dist/index.html')}.`) +
    code('prerender.js', "import fs from 'node:fs'\nimport { render } from './dist-server/entry-server.js'\n\nconst file = 'dist/index.html'\nconst html = fs.readFileSync(file, 'utf8')\nconst app = `<div id=\"root\">${render()}</div>`\nfs.writeFileSync(file, html.replace('<div id=\"root\"></div>', app))"),
  p('Run both after the normal build.') + code('package.json', '"scripts": {\n  "build": "vite build && npm run ssr && node prerender.js",\n  "ssr": "vite build --ssr src/entry-server.jsx --outDir dist-server"\n}'),
  p(`Switch ${mono('src/main.jsx')} from ${mono('createRoot')} to ${mono('hydrateRoot')}.`) + code('src/main.jsx', "import { hydrateRoot } from 'react-dom/client'\nimport App from './App'\n\nhydrateRoot(document.getElementById('root'), <App />)"),
  p('Deploy, then check again.'),
]); // approved

function sitemapXml(ctx) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://${ctx.host}/</loc></url>\n</urlset>`;
}

function sitemapVite(ctx) {
  // approved
  return steps([
    p(`Add ${mono('public/sitemap.xml')}. Vite copies the public folder into the build.`) + code('public/sitemap.xml', sitemapXml(ctx)),
    p(`Add the Sitemap line to ${mono('public/robots.txt')}.`) + code('public/robots.txt', `Sitemap: https://${ctx.host}/sitemap.xml`),
    p('Deploy, then check again.'),
  ]);
}
