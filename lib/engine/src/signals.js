/**
 * Whether the site's AI signals agree (port of Crawlers/Signals.php). Three places can state a
 * preference: robots.txt rules per crawler, Content-Signal lines in robots.txt (Cloudflare's
 * Content Signals Policy: search, ai-input, ai-train, each yes or no), and an llms.txt file.
 * Providers that do not read Content-Signal or llms.txt follow robots.txt alone.
 *
 * Only clear contradictions are flagged: a signal of "no" while robots.txt lets every crawler of
 * that kind in, or "yes" while robots.txt keeps them all out. Mixed rules are not a contradiction.
 *
 * Mapping: ai-train = training crawlers; search = search crawlers (the AI search crawlers plus
 * Googlebot and Bingbot); ai-input = using content in AI answers, which the user fetchers and the
 * AI search crawlers do.
 *
 * The PHP regexes have no u flag: \s and \b are ASCII, and \R also matches the byte 0x85. The
 * llms.txt text is read as a byte string so both stay true here.
 */
import { WS, sprintf, toBytes } from './php.js';
import { allowed, generalSignals } from './robots.js';
import { tokens, TRAINING, SEARCH, USER } from './bots.js';

/** Wording in an llms.txt that asks AI not to use the content. */
const OPT_OUT = new RegExp(
  `\\b(do not|don't|must not|may not)${WS}+(use|train|crawl|scrape|index)\\b|\\bno${WS}+(ai${WS}+)?training\\b|` +
    `\\bnot${WS}+(be${WS}+)?used${WS}+(for|to|in)${WS}+(ai${WS}+|model${WS}+)?train|\\bopt(ed)?[\\t\\n\\v\\f\\r -]out\\b|\\bdisallow(ed)?\\b`,
  'i',
);

/** Wording about AI, training, crawling or models. */
const AI_CONTEXT = new RegExp(
  `\\b(ai|a\\.i|artificial intelligence|llms?|(large${WS}+)?language${WS}+models?|models?|machine${WS}+learning|` +
    'train(s|ed|ing)?|crawl(s|ed|ing|ers?)?|scrap(e|es|ed|ing|ers?)|bots?)\\b',
  'i',
);

/** The site's own content as the object, which an llms.txt addresses to AI by its nature. */
const CONTENT_OBJECT = new RegExp(`\\b(this|our|the|my|its)${WS}+(content|site|website|pages?|material|text|articles?|posts?|work)\\b`, 'i');

/** Sentence ends, or a line break (PHP \R: \r\n, \n, \v, \f, \r and the byte 0x85). */
const SENTENCES = new RegExp(`[.!?]+(?:${WS}|$)|\\r\\n|[\\n\\v\\f\\r\\x85]`);

/**
 * @typedef {object} Finding
 * @property {string} id
 * @property {string} level recommended, ok or unchecked.
 * @property {string} sentence
 */

/**
 * Check.
 * @param {import('./robots.js').RobotsTxt} robots The robots.txt crawlers get.
 * @param {string | null | false} llms llms.txt contents, null when there is none, false when it
 *   could not be checked.
 * @returns {Finding[]}
 */
export function check(robots, llms) {
  /** @type {Finding[]} */
  const out = [];
  const training = stance(robots, tokens(TRAINING));
  const search = stance(robots, [...tokens(SEARCH), 'Googlebot', 'bingbot']);
  const input = stance(robots, [...tokens(USER), ...tokens(SEARCH)]);
  const signals = generalSignals(robots);
  /** @type {[string, string, string][]} */
  const map = [
    ['ai-train', training, 'training crawlers (GPTBot, ClaudeBot, Google-Extended)'],
    ['search', search, 'search crawlers (OAI-SearchBot, Claude-SearchBot, PerplexityBot, Googlebot, Bingbot)'],
    ['ai-input', input, 'AI search crawlers and user-requested fetchers'],
  ];
  for (const [key, st, who] of map) {
    if (!Object.hasOwn(signals, key)) continue;
    if (signals[key] === 'no' && st === 'allowed') {
      out.push(
        item(
          'signal_' + key,
          'recommended',
          sprintf('robots.txt says %1$s=no in a Content-Signal line, but its rules let all %2$s in. Crawlers that do not read Content-Signal follow the rules.', key, who),
        ),
      );
    } else if (signals[key] === 'yes' && st === 'blocked') {
      out.push(item('signal_' + key, 'recommended', sprintf('robots.txt says %1$s=yes in a Content-Signal line, but its rules block all %2$s.', key, who)));
    }
  }
  if (llms === false) {
    out.push(item('llms_unchecked', 'unchecked', "Couldn't check whether the site has an llms.txt file, because the site could not request itself."));
  } else if (typeof llms === 'string') {
    const ai = [...tokens(TRAINING), ...tokens(SEARCH), ...tokens(USER)].filter((t) => t !== 'Google-Extended');
    if (stance(robots, ai) === 'blocked') {
      out.push(
        item('llms_blocked', 'recommended', 'The site publishes llms.txt for AI tools, but robots.txt blocks every AI crawler checked, so the file sends the opposite signal.'),
      );
    } else {
      const kept = ai.filter((t) => allowed(robots, t, '/') && !allowed(robots, t, '/llms.txt'));
      if (kept.length) {
        out.push(item('llms_disallowed', 'recommended', sprintf('robots.txt keeps %s from reading llms.txt, while the rest of the site is open to them.', kept.join(', '))));
      }
    }
    if (optsOut(llms) && training === 'allowed') {
      out.push(item('llms_opt_out', 'recommended', 'llms.txt asks AI not to use the content, but robots.txt lets all training crawlers in. Crawlers follow robots.txt, not llms.txt.'));
    }
  }
  if (!out.length) {
    if (Object.keys(signals).length === 0 && llms === null) {
      out.push(item('agree', 'ok', 'Only robots.txt states AI preferences here (no Content-Signal lines, no llms.txt), so there is nothing to disagree.'));
    } else {
      out.push(item('agree', 'ok', 'robots.txt rules, Content-Signal lines and llms.txt agree.'));
    }
  }
  return out;
}

/**
 * Whether an llms.txt asks AI not to use the content: one sentence (or line) has opt-out wording
 * and either wording about AI, training, crawling or models, or the site's content as its object.
 * @param {string} llms
 * @returns {boolean}
 */
function optsOut(llms) {
  for (const sentence of toBytes(llms).split(SENTENCES)) {
    if (OPT_OUT.test(sentence) && (AI_CONTEXT.test(sentence) || CONTENT_OBJECT.test(sentence))) return true;
  }
  return false;
}

/**
 * Whether robots.txt lets a set of crawlers fetch the home page: allowed (all), blocked (none) or mixed.
 * @param {import('./robots.js').RobotsTxt} robots
 * @param {string[]} list Tokens.
 * @returns {string}
 */
export function stance(robots, list) {
  let yes = 0;
  for (const t of list) if (allowed(robots, t, '/')) yes++;
  if (list.length === yes) return 'allowed';
  return yes === 0 ? 'blocked' : 'mixed';
}

/**
 * @param {string} id
 * @param {string} level
 * @param {string} sentence
 * @returns {Finding}
 */
function item(id, level, sentence) {
  return { id, level, sentence };
}
