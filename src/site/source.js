// Which kind of source sent a page view. A port of the WordPress plugin's Insights\Source (goose-tools/includes/src/
// Insights/Source.php), with the same lists, so both products name sources alike.
//
// Kinds: direct, search, social, ai, campaign, other, internal. AI assistant counts are a minimum: ChatGPT tags its
// links with utm_source=chatgpt.com and often sends no referrer, and some AI apps send neither, so part of their
// visits arrive as direct. Clicks from Google's AI Overviews and AI Mode arrive as Google search.

export const KINDS = ['search', 'ai', 'social', 'campaign', 'other', 'direct', 'internal'];

export const AI_HOSTS = ['chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'claude.ai', 'copilot.microsoft.com', 'gemini.google.com'];

/** @type {[string, RegExp][]} */
export const SEARCH_HOSTS = [
  ['google.com', /^(www\.)?google\.(com?\.)?[a-z]{2,3}$/],
  ['bing.com', /^(www\.|cn\.)?bing\.com$/],
  ['duckduckgo.com', /^(html\.|lite\.)?duckduckgo\.com$/],
  ['search.yahoo.com', /^([a-z]{2}\.)?search\.yahoo\.(com|co\.jp)$/],
  ['yandex.com', /^(www\.)?(yandex\.(ru|com|com\.tr|by|kz|ua)|ya\.ru)$/],
  ['baidu.com', /^(www\.|m\.)?baidu\.com$/],
  ['ecosia.org', /^(www\.)?ecosia\.org$/],
  ['search.brave.com', /^search\.brave\.com$/],
  ['startpage.com', /^(www\.)?startpage\.com$/],
  ['qwant.com', /^(www\.)?qwant\.com$/],
  ['naver.com', /^(m\.)?search\.naver\.com$/],
  ['seznam.cz', /^(www\.|search\.)?seznam\.cz$/],
];

export const SOCIAL_HOSTS = ['facebook.com', 'messenger.com', 'instagram.com', 'threads.net', 'threads.com', 'x.com', 'twitter.com', 't.co', 'linkedin.com', 'lnkd.in', 'reddit.com', 'youtube.com', 'tiktok.com', 'pinterest.com', 'bsky.app', 'news.ycombinator.com', 'quora.com', 'tumblr.com', 'vk.com', 'mastodon.social', 't.me', 'discord.com', 'snapchat.com'];

/**
 * Kind and name of a page view's source. A utm_source tag decides first (an AI host as tag is AI, anything else a
 * campaign), then a referrer from this site (internal), then the referrer's host, then nothing (direct).
 * @param {{internal?: boolean, host?: string, utm?: string}} hit
 * @returns {[kind: string, name: string]} name is '' for direct and internal.
 */
export function classify({ internal = false, host = '', utm = '' }) {
  if (utm) {
    const ai = listed(utm, AI_HOSTS);
    return ai ? ['ai', ai] : ['campaign', utm];
  }
  if (internal) return ['internal', ''];
  if (host) return hostSource(host);
  return ['direct', ''];
}

/**
 * @param {string} host Lower case.
 * @returns {[string, string]}
 */
export function hostSource(host) {
  const ai = listed(host, AI_HOSTS);
  if (ai) return ['ai', ai];
  for (const [name, re] of SEARCH_HOSTS) if (re.test(host)) return ['search', name];
  if (/(^|\.)pinterest\.(com?\.)?[a-z]{2,3}$/.test(host)) return ['social', 'pinterest.com'];
  const social = listed(host, SOCIAL_HOSTS);
  if (social) return ['social', social];
  return ['other', host.replace(/^www\./, '')];
}

/**
 * The list entry a host equals or is a subdomain of, or ''.
 * @param {string} host
 * @param {string[]} hosts
 */
function listed(host, hosts) {
  for (const e of hosts) if (host === e || host.endsWith('.' + e)) return e;
  return '';
}
