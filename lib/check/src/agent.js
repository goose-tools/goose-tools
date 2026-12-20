// The check's result for an agent or a script: plain JSON with every finding, why it matters and its fix for the
// detected stack as Markdown, plus what passed. Built from the same view the check page shows (check/src/view.js),
// so the words and fixes are the approved ones.
import { scanRows } from './scan.js';

const LEVEL = { risk: 'urgent', attention: 'recommended', unknown: 'couldnt_check' };
const ORDER = { urgent: 0, recommended: 1, couldnt_check: 2 };

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/**
 * A fix's HTML (check/src/fixes.js markup) as Markdown: numbered steps, code blocks with their file name, and
 * "Option 1: Vercel" before each way to fix when there are several.
 * @param {string} html
 * @returns {string}
 */
export function fixMarkdown(html) {
  if (!html) return '';
  const blocks = [];
  let s = html.replace(/<div class="gt-code"><div class="gt-code__bar"><span>([\s\S]*?)<\/span><button[^>]*>Copy<\/button><\/div><pre><code>([\s\S]*?)<\/code><\/pre><\/div>/g, (_, file, text) => {
    blocks.push(`\n\n${unescape(file)}:\n\`\`\`\n${unescape(text)}\n\`\`\`\n\n`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  const labels = [];
  s = s.replace(/<div class="gs-toggle[^"]*" role="tablist"[^>]*>([\s\S]*?)<\/div>/g, (_, buttons) => {
    for (const m of buttons.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)) labels.push(unescape(m[1]));
    return '';
  });
  let option = 0;
  s = s.replace(/<div role="tabpanel"[^>]*>([\s\S]*?)<\/div>/g, (_, body) => `\n\nOption ${option + 1}: ${labels[option++] ?? ''}\n\n${body}`);
  s = s.replace(/<ol class="gt-steps">([\s\S]*?)<\/ol>/g, (_, items) => {
    let n = 0;
    return '\n\n' + items.replace(/<li>([\s\S]*?)<\/li>/g, (__, li) => `${++n}. ${li.replace(/<\/p>\s*<p[^>]*>/g, ' ').trim()}\n`) + '\n';
  });
  s = s
    .replace(/<span class="gt-mono">([\s\S]*?)<\/span>/g, '`$1`')
    .replace(/<\/p>/g, '\n\n')
    .replace(/<[^>]+>/g, '');
  s = unescape(s).replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[Number(i)]);
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * @param {ReturnType<typeof import('./view.js').view>} v
 * @param {string} version The package version.
 */
export function forAgent(v, version) {
  const { counts } = scanRows(v);
  const area = (name, a) =>
    v[a].fixes.map((f) => ({
      id: f.id,
      area: name,
      level: LEVEL[f.state],
      title: f.title,
      why: f.verdict ?? null,
      found: f.found ?? null,
      fix: f.code ? fixMarkdown(f.code) : null,
    }));
  const findings = v.unreadable ? [] : [...area('seo', 'seo'), ...area('security', 'security')].sort((a, b) => ORDER[a.level] - ORDER[b.level]);
  const passed = v.unreadable
    ? []
    : ['seo', 'security'].flatMap((a) => v[a].groups.flatMap((g) => g.items.map(([check, detail]) => ({ area: a, group: g.name, check, detail }))));
  return {
    checker: { name: 'goose-tools', version },
    url: v.page.url,
    host: v.page.host,
    checkedAt: new Date(v.page.checkedAt * 1000).toISOString(),
    stack: v.page.stack,
    unreadable: v.unreadable,
    counts: { urgent: counts.urgent, recommended: counts.recommended, couldntCheck: counts.unchecked, passed: v.unreadable ? 0 : counts.passed },
    headlines: v.unreadable ? null : { seo: v.seo.headline.text, security: v.security.headline.text },
    findings,
    passed,
    info: v.unreadable ? [] : v.seo.info.map((i) => ({ title: i.title, detail: i.line })),
    next: v.unreadable ? 'The page could not be read. Nothing was checked.' : findings.length ? 'Apply each fix in the code, deploy, then run the check again to confirm.' : 'Nothing to fix on this page.',
  };
}

/**
 * The same result as readable Markdown, for a person in a terminal or an agent that reads text.
 * @param {ReturnType<typeof forAgent>} r
 */
export function asText(r) {
  if (r.unreadable) return `# ${r.url}\n\nCouldn't check this page. ${r.unreadable}\n\nOpen the address in a browser. Make sure the page loads. If the site uses bot protection, it may refuse this check. Allow it, or check another page. Then check again.`;
  const c = r.counts;
  const head = [`# ${r.url}`, `Checked ${r.checkedAt}${r.stack.length ? ` · ${r.stack.join(', ')}` : ''}`, `${c.urgent} urgent · ${c.recommended} recommended · ${c.couldntCheck} couldn't check · ${c.passed} passed`, `SEO/AEO: ${r.headlines.seo}`, `Security: ${r.headlines.security}`];
  const label = { urgent: 'Urgent', recommended: 'Recommended', couldnt_check: "Couldn't check" };
  const items = r.findings.map((f, i) => [`## ${i + 1}. ${f.title} (${label[f.level]})`, f.why, f.found, f.fix].filter(Boolean).join('\n\n'));
  return [...head, ...items, r.next].join('\n\n');
}
