/**
 * The Goose Tools rules engine: crawler, exposure and front-end checks as pure functions. No
 * network, no storage, no Node-only APIs, so the same code runs in Node, a Worker and a browser.
 *
 * Facts come from rules/data/*.json through JSON import attributes (with { type: 'json' }). The
 * data files stay the single copy that goose-tools tests against the PHP, and bundlers inline
 * them, so no file is read at run time.
 */
export * as html from './html.js';
export * as robots from './robots.js';
export * as directives from './directives.js';
export * as bots from './bots.js';
export * as reach from './reach.js';
export * as signals from './signals.js';
export * as policies from './policies.js';
export * as hiddenText from './hidden-text.js';
export * as exposure from './exposure.js';
export * as secrets from './secrets.js';
export * as headers from './headers.js';
export * as frontend from './frontend.js';
