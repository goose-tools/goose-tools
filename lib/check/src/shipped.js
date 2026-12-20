// Generated from site/features.json by site/drift-check.mjs --write-spec. Do not edit by hand.
// Live pages, the check, the MCP servers and the package show text about a feature only when it is built.
// Design files (the site's non-live builds) show every feature, so the approved designs keep the whole roadmap.
export const BUILT = ["check","remote-mcp","cli-check","local-mcp","setup","dashboard","dashboard-signin","storage","guides","wordpress","any-pro-claim","long-history"];

/** @param {string} id a feature id from site/features.json */
export function shipped(id) {
  if (BUILT.includes(id)) return true;
  return typeof window !== 'undefined' && !!window.goosetoolsCenter && !window.gtLive;
}
