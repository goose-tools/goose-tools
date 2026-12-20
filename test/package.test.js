// The package: the local check, the agent result, the MCP server (both protocol eras) and the command line.
// No request leaves the machine: sites are a fake network, and DNS is asked only for localhost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkPage, safeLookup } from '../src/local.js';
import { forAgent, asText, fixMarkdown } from '../lib/check/src/agent.js';
import { createServer, TOOL } from '../src/mcp.js';

const BIN = fileURLToPath(new URL('../bin/goose-tools.js', import.meta.url));
const html = (head, body) => `<!doctype html><html><head>${head}<title>YourProduct</title></head><body>${body}</body></html>`;
const words = 'Plan the best route for your team. Finish each project on time. Share each plan with one link. '.repeat(4);

/** A fake network: url -> [status, headers, body]. Anything else is 404. */
const net = (routes) => async (url) => {
  const r = routes[String(url)];
  if (!r) return new Response('not found', { status: 404 });
  return new Response(r[2] ?? '', { status: r[0], headers: r[1] });
};

const BLOCKED = {
  'https://yourproduct.dev/': [200, { 'content-type': 'text/html', server: 'nginx' }, html('', `<main><h1>YourProduct</h1><p>${words}</p></main>`)],
  'https://yourproduct.dev/robots.txt': [200, { 'content-type': 'text/plain' }, 'User-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n'],
};

test('checkPage runs the real check over the Worker handler, in-process', async () => {
  const v = await checkPage('yourproduct.dev', { fetchImpl: net(BLOCKED), now: () => 1_795_000_000 });
  assert.equal(v.page.url, 'https://yourproduct.dev/');
  assert.ok(v.seo.fixes.some((f) => f.id === 'crawlers_refused' && f.state === 'risk'));
});

test('checkPage refuses localhost before any request', async () => {
  let asked = 0;
  await assert.rejects(checkPage('localhost:3000', { fetchImpl: async () => (asked++, new Response('')) }), (e) => e.name === 'CheckError');
  assert.equal(asked, 0);
});

test('safeLookup refuses a name that resolves to a private address', async () => {
  const err = await new Promise((resolve) => safeLookup('localhost', { all: true }, (e) => resolve(e)));
  assert.equal(err && err.code, 'EPRIVATE');
});

test('forAgent: urgent first, fixes as Markdown, what passed, counts', async () => {
  const r = forAgent(await checkPage('yourproduct.dev', { fetchImpl: net(BLOCKED), now: () => 1_795_000_000 }), '0.1.0');
  assert.equal(r.findings[0].level, 'urgent');
  assert.equal(r.findings[0].id, 'crawlers_refused');
  assert.match(r.findings[0].fix, /^1\. Open `robots.txt`\. Remove the Disallow lines for `OAI-SearchBot`\./);
  const prose = r.findings.map((f) => (f.fix ?? '').replace(/```[\s\S]*?```/g, '')).join('\n');
  assert.ok(!/<[a-z]/i.test(prose), 'no HTML left outside code blocks');
  assert.ok(r.passed.length > 0);
  assert.equal(r.counts.urgent, r.findings.filter((f) => f.level === 'urgent').length);
  assert.equal(r.checkedAt, new Date(1_795_000_000 * 1000).toISOString());
  assert.match(asText(r), /^# https:\/\/yourproduct\.dev\/\n/);
});

test('fixMarkdown: ways to fix become options, code keeps its file name', () => {
  const md = fixMarkdown(
    '<p class="gt-steps__lede">Two ways.</p><div class="gs-toggle gs-toggle--compact" role="tablist" aria-label="Ways"><button type="button" role="tab">Vercel</button><button type="button" role="tab">Cloudflare</button></div>' +
      '<div role="tabpanel" id="a"><ol class="gt-steps"><li><p>Add a <span class="gt-mono">_headers</span> file.</p><div class="gt-code"><div class="gt-code__bar"><span>_headers</span><button type="button" class="gt-copy" data-copy>Copy</button></div><pre><code>/*\n  X-Frame-Options: SAMEORIGIN &amp; more</code></pre></div></li>\n<li><p>Deploy.</p></li></ol></div>' +
      '<div role="tabpanel" id="b" hidden><ol class="gt-steps"><li><p>Open the dashboard.</p></li></ol></div>',
  );
  assert.equal(
    md,
    'Two ways.\n\nOption 1: Vercel\n\n1. Add a `_headers` file.\n\n_headers:\n```\n/*\n  X-Frame-Options: SAMEORIGIN & more\n```\n\n2. Deploy.\n\nOption 2: Cloudflare\n\n1. Open the dashboard.',
  );
});

/** An MCP server with a fake check; returns the messages it sent. */
function mcp(check) {
  const out = [];
  const s = createServer({ version: '0.1.0', send: (m) => out.push(m), check: check ?? (async () => checkPage('yourproduct.dev', { fetchImpl: net(BLOCKED), now: () => 1_795_000_000 })) });
  return { out, send: (m) => s.line(JSON.stringify(m)) };
}
const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };

test('MCP legacy: initialize, tools/list, tools/call', async () => {
  const { out, send } = mcp();
  await send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  await send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  await send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'check_site', arguments: { url: 'yourproduct.dev' } } });
  assert.equal(out.length, 3, 'no reply to the notification');
  assert.equal(out[0].result.protocolVersion, '2025-06-18');
  assert.deepEqual(out[0].result.capabilities, { tools: {} });
  assert.equal(out[0].result.resultType, undefined);
  assert.deepEqual(out[1].result.tools, [TOOL]);
  assert.equal(out[2].result.isError, false);
  assert.equal(out[2].result.structuredContent.findings[0].id, 'crawlers_refused');
  assert.equal(out[2].result.content[0].type, 'text');
});

test('MCP legacy: an unknown version gets the latest legacy one', async () => {
  const { out, send } = mcp();
  await send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1.0.0' } });
  assert.equal(out[0].result.protocolVersion, '2025-11-25');
});

test('MCP modern: discover, list, call, with resultType and serverInfo', async () => {
  const { out, send } = mcp();
  await send({ jsonrpc: '2.0', id: 'd', method: 'server/discover', params: { _meta: META } });
  await send({ jsonrpc: '2.0', id: 'l', method: 'tools/list', params: { _meta: META } });
  await send({ jsonrpc: '2.0', id: 'c', method: 'tools/call', params: { name: 'check_site', arguments: { url: 'yourproduct.dev' }, _meta: META } });
  assert.deepEqual(out[0].result.supportedVersions.slice(0, 2), ['2026-07-28', '2025-11-25']);
  for (const m of out) {
    assert.equal(m.result.resultType, 'complete');
    assert.equal(m.result._meta['io.modelcontextprotocol/serverInfo'].name, 'goose-tools');
  }
  assert.equal(out[2].result.structuredContent.counts.urgent, 1);
});

test('MCP modern: unsupported version, missing _meta fields, unknown tool, bad arguments', async () => {
  const { out, send } = mcp();
  await send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } } });
  await send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } });
  await send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope', arguments: {}, _meta: META } });
  await send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'check_site', arguments: {}, _meta: META } });
  await send({ jsonrpc: '2.0', id: 5, method: 'tools/list' });
  assert.equal(out[0].error.code, -32022);
  assert.equal(out[0].error.data.requested, '1900-01-01');
  assert.equal(out[1].error.code, -32602);
  assert.equal(out[2].error.code, -32602);
  assert.equal(out[3].result.isError, true);
  assert.equal(out[4].error.code, -32602, 'no _meta and no initialize');
});

test('MCP: a refused address is a tool error in the check\'s own words', async () => {
  const { out, send } = mcp((url) => checkPage(url, { fetchImpl: net({}) }));
  await send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_site', arguments: { url: 'localhost:3000' }, _meta: META } });
  assert.equal(out[0].result.isError, true);
  assert.match(out[0].result.content[0].text, /public sites only/);
});

test('MCP: a cancelled call sends nothing more', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { out, send } = mcp(async () => {
    await gate;
    return checkPage('yourproduct.dev', { fetchImpl: net(BLOCKED) });
  });
  const call = send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'check_site', arguments: { url: 'yourproduct.dev' }, _meta: META } });
  await send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } });
  release();
  await call;
  assert.equal(out.length, 0);
});

test('MCP: parse errors and invalid requests', async () => {
  const out = [];
  const s = createServer({ version: '0.1.0', send: (m) => out.push(m) });
  await s.line('{not json');
  await s.line(JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'ping' }));
  assert.equal(out[0].error.code, -32700);
  assert.equal(out[1].error.code, -32600);
});

test('command line: --version, --help, and a refused address', () => {
  const v = spawnSync(process.execPath, [BIN, '--version'], { encoding: 'utf8' });
  assert.equal(v.stdout.trim(), JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  const h = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.match(h.stdout, /claude mcp add goose-tools -- npx -y @goosetools\/goose-tools mcp/);
  const c = spawnSync(process.execPath, [BIN, 'check', 'localhost:3000', '--json'], { encoding: 'utf8' });
  assert.equal(c.status, 2);
  assert.equal(JSON.parse(c.stdout).error.code, 'blocked_host');
});

test('command line: mcp over real stdio answers initialize and exits when stdin closes', () => {
  const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } }) + '\n';
  const r = spawnSync(process.execPath, [BIN, 'mcp'], { input, encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).result.serverInfo.name, 'goose-tools');
});
