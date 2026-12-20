/**
 * Every sentence the free check shows, keyed by finding id. The analyzer (analyze.js) returns ids
 * and values; this file turns them into words.
 *
 * Status of each entry, in a comment beside it:
 * - approved: shown to the owner in the prototype and approved (2026-11-20). Do not reword.
 * - draft: not yet approved. Nothing marked draft ships before the owner approves it.
 *
 * Rules (owner, standing): short simple sentences, one idea each; American English; no em-dashes;
 * no internal sales terms; the check claims only what it tested ("robots.txt refuses", never
 * "can't read").
 */

const plural = (n, one, many) => (n === 1 ? one : many);
/** "A", "A and B", "A, B and C". */
import { shipped } from './shipped.js';

export function list(items) {
  if (items.length <= 1) return items.join('');
  return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}
/** robots.txt names, shortened: "GPTBot, ClaudeBot, Google-Extended and 29 more". */
export function some(items, shown = 3) {
  return items.length <= shown + 1 ? list(items) : `${items.slice(0, shown).join(', ')} and ${items.length - shown} more`;
}

const STATUS = { 301: 'Moved Permanently', 302: 'Found', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 410: 'Gone', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };
export const status = (n) => (STATUS[n] ? `${n} ${STATUS[n]}` : String(n));

const pagePhrase = (path) => (path === '/' ? 'home page' : 'page');
/** "the home page" or "this page". */
export const where = (path) => (path === '/' ? 'the home page' : 'this page');
const cap = (s) => s[0].toUpperCase() + s.slice(1);

/* ------------------------------------------------------------------ Headlines (all approved 2026-11-20) */

/**
 * SEO/AEO headline: the most serious real finding of the reach, text and robots areas.
 * @param {import('./analyze.js').Finding | null} worst
 * @param {string} path
 */
export function seoHeadline(worst, path) {
  if (!worst) return `robots.txt allows every search and answer crawler checked on ${where(path)}.`; // approved 2026-11-20
  const d = worst.data;
  switch (worst.id) {
    case 'crawlers_refused':
      return `robots.txt refuses ${list(d.engines.map((e) => e.feeds))} on ${where(path)}.`; // approved 2026-11-20
    case 'noindex':
      return `${cap(where(path))} tells ${d.engines.length === d.total ? 'search engines' : list(d.engines.map((e) => e.feeds))} not to index it.`; // approved 2026-11-20
    case 'empty_page':
      return `ChatGPT and Perplexity see an empty ${pagePhrase(path)}. Their crawlers do not run JavaScript.`; // approved
    case 'sitemap_missing':
      return 'robots.txt lists no sitemap. Crawlers use one to find your pages.'; // approved 2026-11-20
    case 'signals_disagree':
      return 'robots.txt rules and AI signals disagree.'; // approved 2026-11-20
    case 'hidden_text':
      return 'This page has text that visitors cannot see.'; // approved 2026-11-20
    case 'robots_unreadable':
      return "Couldn't read robots.txt. Crawler access was not checked."; // approved 2026-11-20
    default:
      return '';
  }
}

/**
 * Security headline: a leaked key first, then the headers.
 * @param {import('./analyze.js').Finding[]} findings Security findings, worst first.
 */
export function securityHeadline(findings) {
  const keys = findings.filter((f) => f.id === 'key_leaked');
  if (keys.length) {
    return keys.length === 1 ? `${/^[AEIOU]/.test(keys[0].data.label) ? 'An' : 'A'} ${keys[0].data.label} is in this page's public JavaScript.` : `${keys.length} secret keys are in this page's public JavaScript.`; // approved 2026-11-20
  }
  const hsts = findings.find((f) => f.id === 'hsts' && f.level === 'recommended');
  const missing = (findings.find((f) => f.id === 'headers_missing')?.data.missing ?? []).length + (hsts && hsts.data.reason === 'missing' ? 1 : 0);
  const unread = findings.some((f) => f.id === 'scripts_unread');
  const keysLine = unread ? "Some of the page's scripts couldn't be read." : "No secret key was found in the page's JavaScript."; // approved 2026-11-20 (second half approved)
  const weak = hsts && hsts.data.reason !== 'missing' ? (hsts.data.reason === 'short' ? `Strict-Transport-Security lasts only ${duration(hsts.data.maxAge)}. ` : 'Strict-Transport-Security has no valid max-age. ') : ''; // approved 2026-11-20
  if (missing) return `${missing} security ${plural(missing, 'header is', 'headers are')} missing. ${weak}${keysLine}`; // approved for 3
  if (weak) return `${weak}${keysLine}`; // approved 2026-11-20
  return `Every security header checked is sent. ${keysLine}`; // approved 2026-11-20
}

/* ------------------------------------------------------------------ What to do */

/**
 * A row in What to do: title, verdict, found line and the Pro note.
 * @param {import('./analyze.js').Finding} f
 * @param {{path: string, cloudflare: boolean}} ctx
 * @returns {{title: string, verdict: string, found?: string, pro?: string, button?: string}}
 */
export function todo(f, ctx) {
  const d = f.data;
  switch (f.id) {
    case 'key_leaked':
      return {
        title: `Revoke the ${d.label}`, // approved 2026-11-20
        verdict: KEY_HARM[d.type] ?? 'Anyone who opens the page can read this key.', // approved 2026-11-20
        // A key in an inline script has the line of the page's HTML, or none when that line is not known.
        found: d.line ? `Found: ${d.masked} in ${shortUrl(d.script)}, line ${d.line}.` /* approved 2026-11-20 */ : `Found: ${d.masked} in ${shortUrl(d.script)}.`, // approved 2026-11-28 (without the line when it is not known)
        pro: shipped('deploy-watch') ? 'Pro checks every deploy for leaked keys. It alerts you within 5 minutes.' : undefined, // approved 2026-11-20
      };
    case 'crawlers_refused':
      return {
        title: `Allow ${list(d.engines.map((e) => e.token))} in robots.txt`, // approved 2026-11-20
        verdict: `robots.txt refuses ${list(d.engines.map((e) => e.token))}. ${list(d.engines.map((e) => e.feeds))} cannot use ${where(ctx.path)} in answers.`, // approved 2026-11-20
        found: d.engines[0].rule ? `Found: ${d.engines[0].rule} for ${list(d.engines.map((e) => e.token))}.` : undefined, // approved 2026-11-20
        pro: shipped('daily-recheck') ? 'Daily rechecks send an alert when robots.txt changes.' : undefined, // approved
      };
    case 'noindex':
      return {
        title: `Remove noindex from ${where(ctx.path)}`, // approved 2026-11-20
        verdict: `${cap(where(ctx.path))} tells ${d.engines.length === d.total ? 'search engines' : list(d.engines.map((e) => e.feeds))} not to index it. It cannot show up in their results or answers.`, // approved 2026-11-20
        found: d.where === 'header' ? 'Found: an X-Robots-Tag header with noindex.' : 'Found: a robots meta tag with noindex.', // approved 2026-11-20
      };
    case 'empty_page':
      return {
        title: 'Put the page text in the HTML', // approved
        verdict: 'This page shows almost no text until JavaScript runs. ChatGPT and Perplexity crawlers do not run JavaScript. They see an empty page. Google runs JavaScript, so Google Search sees the text.', // approved
        found: `Found: ${d.chars} ${plural(d.chars, 'character', 'characters')} of body text.${d.root ? ` The body holds one empty <div id="${d.root}">.` : ''}`, // approved with root
        pro: shipped('deploy-watch') ? 'Pro checks every deploy. It alerts you within 5 minutes if a page goes empty.' : undefined, // approved
      };
    case 'sitemap_missing':
      return {
        title: 'List a sitemap in robots.txt', // approved
        verdict: d.robots ? 'robots.txt lists no sitemap. A Sitemap: line there is where crawlers and agents look for one.' /* approved */ : 'The site has no robots.txt and no sitemap. Crawlers and agents look for a Sitemap: line in robots.txt.', // approved 2026-11-20
        found: d.defaultStatus ? `Found: /sitemap.xml returns ${status(d.defaultStatus)}.` /* approved */ : "Found: /sitemap.xml couldn't be read.", // approved 2026-11-20
      };
    case 'hsts':
      if (f.level === 'unchecked') return { title: "Couldn't check Strict-Transport-Security", verdict: 'This page is served over plain HTTP. Strict-Transport-Security works only over HTTPS.' }; // approved 2026-11-20
      return {
        title: d.reason === 'missing' ? 'Turn on Strict-Transport-Security' /* approved */ : 'Fix Strict-Transport-Security', // approved 2026-11-20
        verdict:
          d.reason === 'missing'
            ? "This site doesn't send a Strict-Transport-Security header. Browsers may connect without encryption first." // approved
            : d.reason === 'invalid'
              ? 'The Strict-Transport-Security header has no valid max-age. Browsers ignore it.' // approved 2026-11-20
              : `Strict-Transport-Security lasts only ${duration(d.maxAge)}. Set max-age to at least 180 days.`, // approved 2026-11-20
        pro: ctx.cloudflare && shipped('cloudflare-plugin') ? 'Pro can turn this on in Cloudflare with one click.' : undefined, // approved
      };
    case 'headers_missing':
      return {
        title: `Add ${list(d.missing)}`, // approved for X-Frame-Options and Referrer-Policy
        verdict: d.missing.map((h) => HEADER_WHY[h]).join(' '), // approved
        found: `Missing: ${d.missing.join(', ')}`, // approved
        pro: ctx.cloudflare && shipped('cloudflare-plugin') ? 'Pro can add these headers in Cloudflare with one click. You can undo it at any time.' : undefined, // approved
      };
    case 'signals_disagree':
      return {
        title: 'Make robots.txt and AI signals agree', // approved 2026-11-20
        verdict: d.ids.map((id) => signalWhy(id, d.values)).filter(Boolean).join(' '), // approved 2026-11-20
      };
    case 'hidden_text':
      return {
        title: 'Remove hidden text', // approved 2026-11-20
        verdict: d.items.some((i) => i.phrase) ? 'This page has text that speaks to AI tools. Visitors cannot see it. Search engines treat hidden text as spam.' : 'This page has text that visitors cannot see. Search engines treat hidden text as spam.', // approved 2026-11-20
        found: `Found: "${d.items[0].text}"`, // approved 2026-11-20
      };
    default:
      return { title: f.id, verdict: '' };
  }
}

const KEY_HARM = {
  supabase_service_role: 'This key skips row level security. Anyone who opens the page can read and change every table.', // approved 2026-11-20
  openai: 'Anyone who opens the page can use this key. The usage is billed to your OpenAI account.', // approved 2026-11-20
  stripe: 'This secret key can act on your Stripe account. Anyone who opens the page can read it.', // approved 2026-11-20
};

const HEADER_WHY = {
  'X-Frame-Options': 'X-Frame-Options stops other sites from showing your pages in a frame.', // approved
  'Referrer-Policy': 'Referrer-Policy controls how much of your page address other sites see.', // approved
  'X-Content-Type-Options': 'X-Content-Type-Options stops browsers from guessing file types.', // approved 2026-11-20
};

const SIGNAL_WHO = { 'ai-train': 'training crawlers', search: 'search crawlers', 'ai-input': 'AI search crawlers and user fetchers' };
/** One disagreement, said plainly. values: the Content-Signal values that apply to every crawler. */
function signalWhy(id, values = {}) {
  if (id.startsWith('signal_')) {
    const key = id.slice(7);
    return values[key] === 'no'
      ? `Content-Signal says ${key}=no. The robots.txt rules still let ${SIGNAL_WHO[key]} in. Crawlers that do not read Content-Signal follow the rules.` // approved 2026-11-20
      : `Content-Signal says ${key}=yes. The robots.txt rules refuse every one of the ${SIGNAL_WHO[key]}.`; // approved 2026-11-20
  }
  return {
    llms_blocked: 'The site publishes llms.txt for AI tools. robots.txt refuses every AI crawler checked.', // approved 2026-11-20
    llms_disallowed: 'robots.txt keeps some AI crawlers from reading llms.txt. The rest of the site is open to them.', // approved 2026-11-20
    llms_opt_out: 'llms.txt asks AI not to use the content. robots.txt lets training crawlers in. Crawlers follow robots.txt.', // approved 2026-11-20
  }[id];
}

/* ------------------------------------------------------------------ Information (no level) */

/**
 * @param {import('./analyze.js').Finding} f
 * @param {{cloudflare: boolean}} ctx
 * @returns {{title: string, line: string, chips?: string[], more?: string} | null}
 */
export function info(f, ctx) {
  const d = f.data;
  if (f.id === 'training_refused') {
    return {
      title: d.searchOk ? 'AI training crawlers are refused. ChatGPT search, Claude and Perplexity can still read this page.' /* approved */ : 'AI training crawlers are refused.', // approved 2026-11-20
      line: `robots.txt refuses ${some(d.tokens)}.${ctx.cloudflare && d.contentSignal ? ' Cloudflare manages that part of the file.' : ''}`, // approved (Cloudflare line only when Cloudflare manages it)
      chips: d.tokens.length > 4 ? d.tokens : undefined,
      more: ctx.cloudflare && d.contentSignal ? 'To change it, edit the robots.txt setting in your Cloudflare dashboard.' /* approved */ : 'To change it, edit robots.txt.', // approved 2026-11-20
    };
  }
  if (f.id === 'llms') {
    if (d.unchecked) return { title: "Couldn't check llms.txt", line: '/llms.txt did not answer. Nothing requires one.' }; // approved 2026-11-20
    if (d.found) return { title: 'llms.txt found', line: '/llms.txt is published. Nothing requires one.' }; // approved 2026-11-20
    // A single-page app answers /llms.txt with its own page: that is not llms.txt.
    if (d.html) return { title: 'No llms.txt', line: '/llms.txt returns a web page. Nothing requires one.' }; // approved 2026-11-28
    return { title: 'No llms.txt', line: `/llms.txt returns ${status(d.status ?? 404)}. Nothing requires one.` }; // approved for 404; the real status since the audit fix
  }
  return null;
}

/* ------------------------------------------------------------------ Couldn't check */

/**
 * Why a page, robots.txt or scripts could not be read.
 * @param {{code: string, status?: number}} p
 */
export function reason(p) {
  switch (p.code) {
    case 'timeout':
      return 'The site took more than 10 seconds to answer.'; // approved 2026-11-20
    case 'fetch_failed':
      return 'The site could not be reached.'; // approved 2026-11-20
    case 'too_many_redirects':
      return 'The address redirects more than 5 times.'; // approved 2026-11-20
    case 'not_html':
      return 'The address is not a web page.'; // approved 2026-11-20
    case 'server_error':
    case 'status':
      return `The site answered ${status(p.status)}.`; // approved 2026-11-20
    default:
      return 'The site could not be reached.'; // approved 2026-11-20
  }
}

/* ------------------------------------------------------------------ What passed */

/**
 * One line in What passed: [bold label, rest, joinWithSpace].
 * @param {import('./analyze.js').Pass} p
 * @returns {[string, string, boolean] | null}
 */
export function passLine(p) {
  const d = p.data;
  switch (p.id) {
    case 'engine_allowed':
      return [d.feeds, `(${d.token}): robots.txt allows ${where(d.path ?? '/')}.`, true]; // approved
    case 'page_text':
      return ['Text in the HTML', 'The page text is there before JavaScript runs.', false]; // approved 2026-11-20
    case 'no_hidden_text':
      return ['No hidden text', 'Nothing in the HTML is hidden from visitors or addressed to AI.', false]; // approved
    case 'sitemap':
      return ['Sitemap', d.listed.length ? `robots.txt lists ${d.listed.length === 1 ? shortUrl(d.listed[0]) : d.listed.length + ' sitemaps'}.` : '/sitemap.xml is there. robots.txt does not list it.', false]; // approved 2026-11-20
    case 'signals_agree':
      return [
        'Signals agree',
        d.contentSignal && d.llms
          ? 'robots.txt rules, Content-Signal lines and llms.txt agree.' // approved 2026-11-20
          : d.contentSignal
            ? 'robots.txt rules and Content-Signal lines agree.' // approved
            : d.llms
              ? 'robots.txt rules and llms.txt agree.' // approved 2026-11-20
              : 'Only robots.txt states AI preferences. There is nothing to disagree.', // approved 2026-11-20
        false,
      ];
    case 'hsts':
      return ['Strict-Transport-Security', `Sent with max-age ${maxAgeOf(d.value)}.`, false]; // approved 2026-11-20
    case 'header':
      // Browsers read only the first value, and act only on nosniff. Any other value is shown as sent.
      return d.name === 'X-Content-Type-Options' && /^\s*nosniff\s*$/i.test(String(d.value).split(',')[0])
        ? ['X-Content-Type-Options', 'Sent as nosniff. Browsers do not guess file types.', false] // approved
        : d.viaCsp
          ? [d.name, 'Content-Security-Policy sets frame-ancestors instead.', false] // approved 2026-11-20
          : [d.name, `Sent as ${d.value}.`, false]; // approved 2026-11-20
    case 'no_key':
      return [KEY_LABEL[d.type], KEY_NONE[d.type], false]; // approved
    default:
      return null;
  }
}

export const KEY_LABEL = { supabase_service_role: 'Supabase service_role key', openai: 'OpenAI API key', stripe: 'Stripe secret key' }; // approved
const KEY_NONE = {
  supabase_service_role: 'None found. Supabase anon keys are public by design. They are not flagged.', // approved
  openai: 'None found.', // approved
  stripe: 'None found. Publishable keys belong in the browser. They are not flagged.', // approved
};

/**
 * "The 1.2 MB app script was read in full." (approved for one script)
 * @param {number} n Same-site scripts read. @param {number} bytes @param {boolean} inline
 * @param {number} [others] Scripts from other sites (not read). @param {string[]} [hosts] Their host names.
 */
export function scriptsLede(n, bytes, inline, others = 0, hosts = []) {
  if (n === 0 && !inline && others) {
    const where = hosts.length <= 3 ? list(hosts) : `${hosts.slice(0, 3).join(', ')} and ${hosts.length - 3} more`;
    return others === 1 ? `The page's one script loads from ${where}.` : `The page's ${others} scripts load from ${where}.`; // approved 2026-11-28
  }
  if (n === 0) return inline ? 'The page loads no scripts from its own site. Its inline scripts were read.' : 'The page loads no scripts.'; // approved 2026-11-20
  const size = bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return n === 1 ? `The ${size} app script was read in full.` /* approved */ : `${n} scripts, ${size} in all, were read in full.`; // approved 2026-11-20
}

/**
 * Some scripts not checked: the row's title counts what was checked (approved 2026-11-28, owner: lead with what the
 * check did, not "Couldn't"), and its line says what was left and what to do. Scripts that failed keep the approved
 * sentence.
 * @param {{unread: {code: string, bytes?: number}[], read?: number, total?: number}} d
 */
export function scriptsUnreadTitle(d) {
  const read = d.read ?? 0;
  const total = Math.max(d.total ?? 0, read + d.unread.filter((u) => u.code !== 'truncated').length);
  return `${read} of ${total} ${plural(total, 'script', 'scripts')} checked`; // approved 2026-11-28
}

/** @param {{unread: {code: string, bytes?: number}[], max?: number}} d */
export function scriptsUnread(d) {
  const failed = d.unread.filter((u) => u.code !== 'skipped' && u.code !== 'truncated').length;
  const skipped = d.unread.filter((u) => u.code === 'skipped').length;
  const cut = d.unread.filter((u) => u.code === 'truncated');
  const out = [];
  if (failed) out.push(`${failed} of the page's scripts couldn't be read. Keys in them were not checked.`); // approved 2026-11-20
  if (skipped) out.push(`The check reads up to ${d.max ?? 8} scripts on a page. Look for keys in the other ${skipped} yourself.`); // approved 2026-11-28
  if (cut.length) {
    const limit = limitSize(cut[0].bytes ?? 0);
    out.push(`The check reads the first ${limit} of each script. ${cut.length} ${plural(cut.length, 'script is', 'scripts are')} longer. Look for keys in the rest of ${cut.length === 1 ? 'it' : 'them'} yourself.`); // approved 2026-11-28
  }
  return out.join(' ');
}

/** The size limit a script was cut at: "2 MB", "1.5 MB" or "512 KB". */
function limitSize(bytes) {
  const mb = bytes / 1024 / 1024;
  if (bytes >= 1024 * 1024) return Number.isInteger(mb) ? `${mb} MB` : `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/* ------------------------------------------------------------------ helpers */

function shortUrl(u) {
  try {
    const x = new URL(u);
    return x.pathname === '/' ? 'the page' : x.pathname;
  } catch {
    return u;
  }
}

function maxAgeOf(v) {
  const m = /max-age\s*=\s*"?(\d+)/i.exec(v || '');
  return m ? duration(Number(m[1])) : 'set';
}

/** Whole days, or hours, minutes or seconds under a day (as frontend.js says it). */
export function duration(seconds) {
  for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]]) {
    const n = Math.floor(seconds / size);
    if (n >= 1) return n === 1 ? `1 ${unit}` : `${n} ${unit}s`;
  }
  return seconds === 1 ? '1 second' : `${seconds} seconds`;
}

/* ------------------------------------------------------------------ The check page itself */

/** Why an address was refused before anything was fetched (codes from guard.js and worker.js). */
export function addressProblem(code) {
  return (
    {
      bad_url: 'That is not a web address. Try one like yourproduct.dev.', // approved 2026-11-20
      bad_scheme: 'Only http and https addresses can be checked.', // approved 2026-11-20
      credentials: 'Remove the user name and password from the address.', // approved 2026-11-20
      bad_port: 'Only ports 80 and 443 can be checked.', // approved 2026-11-20
      private_address: 'That address is on a private network. The check reads public sites only.', // approved 2026-11-20
      blocked_host: 'That name is for local or private networks. The check reads public sites only.', // approved 2026-11-20
      bad_hostname: 'That name is not a public website.', // approved 2026-11-20
      rate_limited: 'Too many checks in one minute. Wait a minute, then check again.', // approved 2026-11-20
      service: 'The check is not answering right now. Try again in a few minutes.', // approved 2026-11-20
    }[code] ?? 'That is not a web address. Try one like yourproduct.dev.' // approved 2026-11-20
  );
}

/** The three steps a check takes, in order (approved 2026-11-20). */
export const STEPS = [
  ['The page and its site files', 'The page, robots.txt, sitemap.xml and llms.txt.'], // approved 2026-11-20
  ["The page's scripts", 'Only to check for secret keys.'], // approved 2026-11-20
  ['The checks', 'They run here, in your browser.'], // approved 2026-11-20
];

/** Empty "What to do" lists, one line per spot so the goose voice stays fresh (approved 2026-11-20). Performance and
 * Insights are for the package dashboard. */
export const ALL_CLEAR = {
  home: 'Nothing to honk about. No fixes needed right now.',
  seo: 'A goose egg. Zero fixes for search and AI answers.',
  security: 'No ruffled feathers. Nothing to fix in security right now.',
  performance: 'Smooth flying. Every kind of page is fast for real visitors.',
  insights: 'Calm waters. Nothing in your visits needs attention.',
};
