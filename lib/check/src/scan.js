/**
 * The scanning screen's checklist: one row per check, built from a finished result (view.js).
 * Every row shows what the check found. Nothing here is made up for effect: the screen only paces
 * how fast real rows appear.
 */

/** Crawler tokens as the scorecards name them, and what each one feeds (engine/src/reach.js). */
const ENGINE = { 'OAI-SearchBot': 'ChatGPT search', 'Claude-SearchBot': 'Claude', PerplexityBot: 'Perplexity', Bingbot: 'Bing and Copilot', Googlebot: 'Google Search' };

/** Result words per row kind and state (approved 2026-11-20). */
const SAYS = {
  crawler: { ok: 'Allowed', risk: "Can't read this page", unknown: "Couldn't check" },
  // The page says noindex to this crawler: it can read the page, but is told not to index it.
  crawler_noindex: { risk: 'Told not to index' }, // from the approved "tells ... not to index it" (2026-11-20)
  html_text: { ok: 'Found', attention: 'Empty before JavaScript runs', risk: 'Empty before JavaScript runs' },
  hidden: { ok: 'None', attention: 'Found' },
  sitemap: { ok: 'Listed', attention: 'Not listed', unknown: "Couldn't check" },
  agree: { ok: 'Agree', attention: 'Disagree', unknown: "Couldn't check" },
  hsts: { ok: 'Sent', attention: 'Needs a fix', unknown: "Couldn't check" },
  header: { ok: 'Sent', attention: 'Missing' },
  key: { ok: 'None found', risk: 'Found', unknown: "Couldn't check" },
};
const LABEL = { html_text: 'Text in the HTML', hidden: 'Hidden text', sitemap: 'Sitemap', agree: 'AI signals', hsts: 'Strict-Transport-Security' };

/**
 * What a row the check couldn't see says: the upgrade, not the failure (owner, 2026-12-17). On WordPress, Pro already
 * scans all plugin and theme code, so "Unlock with Pro". Elsewhere the Pro feature that would see it (a check from
 * inside the site after every deploy) is not built yet: grayed out with "--" until it ships.
 * @param {{page: {wordpress?: boolean}}} v
 */
export function unlock(v) {
  return v.page && v.page.wordpress ? 'Unlock with Pro' : '--';
}

/**
 * @typedef {object} ScanRow
 * @property {string} group Part label, as on the scorecards.
 * @property {string} label What was checked.
 * @property {'ok'|'attention'|'risk'|'unknown'} state
 * @property {string} says What was found.
 */

/**
 * @param {ReturnType<typeof import('./view.js').view>} v
 * @returns {{rows: ScanRow[], counts: {urgent: number, recommended: number, unchecked: number, passed: number}}}
 */
export function scanRows(v) {
  /** @type {ScanRow[]} */
  const rows = [{ group: 'Page', label: 'Reading the page', state: v.unreadable ? 'unknown' : 'ok', says: v.unreadable ? "Couldn't read it" : v.page.stack.length ? v.page.stack.join(' on ') : 'Read' }];
  if (!v.unreadable) {
    for (const part of [...v.seo.parts, ...v.security.parts]) {
      for (const a of part.axes) {
        const kind = part.id === 'reach' ? (a.why === 'noindex' ? 'crawler_noindex' : 'crawler') : part.id === 'headers' ? 'header' : part.id === 'keys' ? 'key' : a.id;
        const label = part.id === 'reach' ? ENGINE[a.label] ?? a.label : LABEL[a.id] ?? a.label;
        const says = a.state === 'unknown' ? unlock(v) : SAYS[kind]?.[a.state] ?? '';
        rows.push({ group: part.label, label, state: a.state, says, soon: says === '--' });
      }
    }
  }
  const fixes = v.unreadable ? [] : [...v.seo.fixes, ...v.security.fixes];
  const counts = {
    urgent: fixes.filter((f) => f.state === 'risk').length,
    recommended: fixes.filter((f) => f.state === 'attention').length,
    unchecked: v.unreadable ? 1 : fixes.filter((f) => f.state === 'unknown').length,
    passed: rows.filter((r, i) => i > 0 && r.state === 'ok').length,
  };
  return { rows, counts };
}
