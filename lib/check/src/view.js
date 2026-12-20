/**
 * A check result, shaped for the approved results page: the SEO/AEO and Security overviews, each
 * with scorecard parts, What to do rows, What passed groups, a headline and Information.
 *
 * States are the plugin's: ok, attention (Recommended), risk (Urgent), unknown (Couldn't check).
 */
import * as copy from './copy.js';
import { fixSteps } from './fixes.js';

const STATE = { urgent: 'risk', recommended: 'attention', unchecked: 'unknown' };

/** Scorecard parts and their axes (labels approved 2026-11-20). */
const PARTS = {
  reach: { label: 'Crawlers', caption: 'crawlers allowed', group: 'AI and search reach' },
  text: { label: 'Page text', caption: 'checks passed', group: 'Text without JavaScript' },
  robots: { label: 'robots.txt', caption: 'checks passed', group: 'robots.txt and sitemap' },
  https: { label: 'HTTPS', caption: 'checks passed', group: 'HTTPS' /* approved 2026-11-20 */ },
  headers: { label: 'Headers', caption: 'headers sent', group: 'Security headers' },
  keys: { label: 'Keys in JS', caption: 'checks passed', group: 'Keys in public JavaScript' },
};
const ENGINE_AXES = [['OAI-SearchBot', 'oai'], ['Claude-SearchBot', 'claude'], ['PerplexityBot', 'pplx'], ['Bingbot', 'bing'], ['Googlebot', 'google']];
const HEADER_AXES = [['X-Frame-Options', 'xfo'], ['X-Content-Type-Options', 'xcto'], ['Referrer-Policy', 'referrer']];
const KEY_AXES = [['supabase_service_role', 'supabase', 'Supabase service_role'], ['openai', 'openai', 'OpenAI API key'], ['stripe', 'stripe', 'Stripe secret key']];

const FRAMEWORK = { wordpress: 'WordPress', next: 'Next.js', nuxt: 'Nuxt', astro: 'Astro', sveltekit: 'SvelteKit', gatsby: 'Gatsby', hugo: 'Hugo', jekyll: 'Jekyll', eleventy: 'Eleventy', 'vite-react': 'Vite and React', 'vite-vue': 'Vite and Vue', vite: 'Vite', static: 'Static HTML' };
const HOST = { cloudflare: 'Cloudflare', vercel: 'Vercel', fly: 'Fly.io', 'github-pages': 'GitHub Pages', cloudfront: 'Amazon CloudFront', caddy: 'Caddy', nginx: 'nginx', apache: 'Apache' };

/**
 * @param {import('./analyze.js').Result} r
 * @param {number} checkedAt Unix seconds.
 */
export function view(r, checkedAt) {
  const path = r.url ? new URL(r.url).pathname : '/';
  const ctx = { path, cloudflare: Boolean(r.stack.cloudflare), host: r.host, stack: r.stack };
  const has = (id, pred = () => true) => r.findings.find((f) => f.id === id && pred(f));
  const passed = (id, pred = () => true) => r.passed.find((p) => p.id === id && pred(p));

  const axis = (id, label, state) => ({ id, label, state, passed: state === 'ok' ? 1 : 0, total: 1, before: {} });
  const stateOf = (f) => (f ? STATE[f.level] ?? 'ok' : 'ok');
  const robotsDown = has('robots_unreadable');

  const reach = ENGINE_AXES.map(([token, id]) => {
    if (robotsDown) return axis(id, token, 'unknown');
    const refused = has('crawlers_refused', (f) => f.data.engines.some((e) => e.token === token));
    const noindex = has('noindex', (f) => f.data.engines.some((e) => e.token === token));
    // why: the scanning screen says which. A noindexed page can be read; it is only not to be indexed.
    return { ...axis(id, token, refused || noindex ? 'risk' : 'ok'), why: refused ? 'refused' : noindex ? 'noindex' : undefined };
  });
  const text = [axis('html_text', 'Text in the HTML', stateOf(has('empty_page'))), axis('hidden', 'No hidden text', stateOf(has('hidden_text')))];
  const robots = [
    axis('sitemap', 'Sitemap listed', robotsDown ? 'unknown' : stateOf(has('sitemap_missing'))),
    axis('agree', 'Signals agree', robotsDown ? 'unknown' : stateOf(has('signals_disagree'))),
  ];
  const https = [axis('hsts', 'Strict-Transport-Security', stateOf(has('hsts')))];
  const missing = has('headers_missing')?.data.missing ?? [];
  const headers = HEADER_AXES.map(([name, id]) => axis(id, name, missing.includes(name) ? 'attention' : 'ok'));
  const unread = has('scripts_unread');
  const keys = KEY_AXES.map(([type, id, label]) => axis(id, label, has('key_leaked', (f) => f.data.type === type) ? 'risk' : unread ? 'unknown' : 'ok'));

  const part = (id, axes) => {
    const ok = axes.filter((a) => a.state === 'ok').length;
    const state = axes.some((a) => a.state === 'risk') ? 'risk' : ok === axes.length ? 'ok' : axes.some((a) => a.state === 'attention') ? 'attention' : 'unknown';
    return { id, label: PARTS[id].label, caption: PARTS[id].caption, axes, passed: ok, total: axes.length, state, before: {} };
  };

  const rows = (areas) =>
    r.findings
      .filter((f) => areas.includes(f.area) && f.level !== 'info' && !(f.id === 'robots_unreadable' || f.id === 'scripts_unread' || f.id === 'page_unreadable'))
      .map((f) => {
        const t = copy.todo(f, ctx);
        const steps = fixSteps(f, ctx);
        return { id: f.id + (f.id === 'key_leaked' ? '-' + f.data.type : ''), state: STATE[f.level], title: t.title, verdict: t.verdict, found: t.found, pro: t.pro, code: steps.html, button: t.button, cloudflare: Boolean(steps.cloudflare && ctx.cloudflare) };
      });
  const unchecked = (areas) =>
    r.findings
      .filter((f) => areas.includes(f.area) && (f.id === 'robots_unreadable' || f.id === 'scripts_unread'))
      .map((f) => ({
        id: f.id,
        state: 'unknown',
        title: f.id === 'robots_unreadable' ? "Couldn't read robots.txt" /* approved 2026-11-20 */ : copy.scriptsUnreadTitle(f.data),
        verdict: f.id === 'robots_unreadable' ? `${copy.reason(f.data)} Crawler access was not checked.` /* approved 2026-11-20 */ : copy.scriptsUnread(f.data),
      }));

  const axesOf = { reach, text, robots, https, headers, keys };
  const groups = (areas) =>
    areas
      .map((a) => {
        const ax = axesOf[a];
        const items = r.passed.filter((p) => p.area === a && !p.data.info).map(copy.passLine).filter(Boolean);
        if (!items.length) return null;
        const g = { part: a, name: PARTS[a].group, passed: ax.filter((x) => x.state === 'ok').length, total: ax.length, items };
        if (a === 'reach' && items.length === ENGINE_AXES.length) g.lede = `robots.txt allows every search and answer crawler checked. The ${path === '/' ? 'home page' : 'page'} has no noindex.`; // approved
        if (a === 'reach') {
          const u = passed('user_fetchers');
          if (u && u.data.allowed.length === 3 && !u.data.refused.length) g.note = 'ChatGPT-User, Claude-User and Perplexity-User are allowed too. They fetch a page when a person asks for it.'; // approved
        }
        if (a === 'keys') {
          const k = passed('no_key');
          if (k) g.lede = copy.scriptsLede(k.data.scripts, k.data.bytes, k.data.inline, k.data.others, k.data.hosts);
        }
        return g;
      })
      .filter(Boolean);

  const seoFindings = r.findings.filter((f) => ['reach', 'text', 'robots'].includes(f.area) && f.level !== 'info');
  const secFindings = r.findings.filter((f) => ['https', 'headers', 'keys'].includes(f.area));
  const worstState = (fs) => (fs.some((f) => f.level === 'urgent') ? 'risk' : fs.some((f) => f.level === 'recommended') ? 'attention' : fs.some((f) => f.level === 'unchecked') ? 'unknown' : 'ok');

  return {
    page: {
      url: r.url,
      host: r.host,
      checkedAt,
      wordpress: r.stack.framework === 'wordpress',
      woocommerce: Boolean(r.stack.woocommerce),
      stack: [FRAMEWORK[r.stack.framework], r.stack.host && r.stack.host !== 'cloudflare' ? HOST[r.stack.host] + (r.stack.cloudflare ? ' behind Cloudflare' : '') : r.stack.cloudflare ? 'Cloudflare' : null].filter(Boolean),
    },
    unreadable: r.state === 'unchecked' ? copy.reason(r.findings[0].data) : null,
    seo: {
      parts: [part('reach', reach), part('text', text), part('robots', robots)],
      fixes: [...rows(['reach', 'text', 'robots']), ...unchecked(['reach', 'text', 'robots'])],
      groups: groups(['reach', 'text', 'robots']),
      headline: { state: worstState(seoFindings), text: copy.seoHeadline(seoFindings[0] ?? null, path) },
      info: r.findings.filter((f) => f.level === 'info').map((f) => copy.info(f, ctx)).filter(Boolean),
    },
    security: {
      parts: [part('https', https), part('headers', headers), part('keys', keys)],
      fixes: [...rows(['https', 'headers', 'keys']), ...unchecked(['https', 'headers', 'keys'])],
      groups: groups(['https', 'headers', 'keys']),
      headline: { state: worstState(secFindings), text: copy.securityHeadline(secFindings) },
    },
  };
}
