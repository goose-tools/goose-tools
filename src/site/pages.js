// The /_gt/ page: one HTML shell; the screen (check/design/build/site.jsx) comes from /_gt/app.js.
//
// Built screens: first sign-in with the setup code (approved 2026-11-24), Sign in (approved prototype), the
// dashboard with Performance and Insights (approved 2026-11-24), and the page shown when the data file cannot open.
//
// lib/ui/assets.js is built by `npm run sync` (check/design/build/build.mjs, GT_SITE=1). It is one module of strings,
// so a bundler carries it with the route and nothing is read from disk at run time.
import { CSS, APP_JS, FONTS } from '../../lib/ui/assets.js';

export { APP_JS };

/** @type {Map<string, Uint8Array>} */
const fonts = new Map();

/** @param {string} name */
export function font(name) {
  if (!Object.hasOwn(FONTS, name)) return null;
  if (!fonts.has(name)) fonts.set(name, Uint8Array.from(atob(FONTS[name]), (c) => c.charCodeAt(0)));
  return fonts.get(name);
}

/**
 * @param {'claim' | 'sign-in' | 'dashboard'} kind
 * @param {{twoFactor?: boolean, pro?: boolean}} [o]
 */
export function page(kind, o = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Goose Tools</title>
<style>${CSS}</style>
</head>
<body data-gt-page="${kind}" data-gt-two-factor="${o.twoFactor ? 'true' : 'false'}" data-gt-pro="${o.pro ? 'true' : 'false'}">
<div id="gt-app"></div>
<script src="/_gt/app.js" defer></script>
</body>
</html>
`;
}

/** @param {string} v */
const esc = (v) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * In place of the dashboard when the data file cannot open (a host with no persistent disk). Plain HTML with the screens'
 * own styles: no script, since nothing on it changes. Text approved by the owner, 2026-11-24 and 2026-11-25.
 * @param {string} file
 */
export function noDataPage(file) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Goose Tools</title>
<style>${CSS}</style>
</head>
<body>
<div class="gt-screens"><div class="wrap goosetools"><div class="goosetools-panel"><div class="gs-grid">
<section class="gs-panel gs-panel--wide" aria-labelledby="gt-nodata">
<div class="gs-panel__head"><div><h2 id="gt-nodata">The data file can't be opened</h2><p>Page views are not being counted.</p></div></div>
<p>The file is <code>${esc(file)}</code>. The data file must be on a persistent local disk, on one server.</p>
<p>Set where it goes with the <code>data</code> option in the route, for example <code>site({ setup: '…', data: '/var/data/goose-tools.sqlite' })</code>.</p>
<p>On Vercel, the data can go in your own Postgres database instead, such as Supabase or Neon. Run <code>vercel link</code>, then <code>npx goose-tools setup</code>.</p>
<p><a href="https://www.npmjs.com/package/@goosetools/goose-tools#where-it-runs">See where it runs</a></p>
</section>
</div></div></div></div>
</body>
</html>
`;
}
