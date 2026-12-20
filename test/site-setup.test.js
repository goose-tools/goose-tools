// `npx goose-tools setup` on made-up projects in a temporary folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plan, apply, runSetup, nextRoute } from '../src/setup.js';

const HASH = 'a'.repeat(64);

/** @param {Record<string, string>} files */
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-setup-'));
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), c);
  }
  return root;
}

const LAYOUT = `export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
      </body>
    </html>
  );
}
`;

test('Next.js App Router: route file, script tag, .gitignore, AGENTS.md', () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: { next: '16.0.0', '@goosetools/goose-tools': '0.1.0' } }), 'app/layout.tsx': LAYOUT, '.gitignore': 'node_modules\n' });
  const p = plan(root, HASH);
  assert.equal(p.stack, 'next');
  assert.deepEqual(p.manual, []);
  assert.deepEqual(p.changes.map((c) => [c.action, c.file]), [
    ['create', path.join('app', '%5Fgt', '[[...path]]', 'route.js')],
    ['edit', path.join('app', 'layout.tsx')],
    ['append', '.gitignore'],
    ['create', 'AGENTS.md'],
  ]);
  apply(root, p.changes);
  assert.equal(fs.readFileSync(path.join(root, 'app/%5Fgt/[[...path]]/route.js'), 'utf8'), nextRoute(HASH));
  const layout = fs.readFileSync(path.join(root, 'app/layout.tsx'), 'utf8');
  assert.match(layout, /\{children\}\n {8}<script src="\/_gt\/s.js" defer><\/script>\n {6}<\/body>/);
  assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), 'node_modules\n.goose-tools/\n');
  assert.match(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /npx @goosetools\/goose-tools check <url> --json/);
  // Run again: nothing left to do.
  assert.deepEqual(plan(root, HASH).changes, []);
});

test('src/app, and a missing install is a step for the owner', () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: { next: '16.0.0' } }), 'src/app/layout.js': LAYOUT });
  const p = plan(root, HASH);
  assert.equal(p.changes[0].file, path.join('src', 'app', '%5Fgt', '[[...path]]', 'route.js'));
  assert.match(p.manual[0], /npm install @goosetools\/goose-tools/);
});

test('plain Node and Express get steps for the coding agent', () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: { express: '5.0.0', '@goosetools/goose-tools': '0.1.0' } }) });
  const p = plan(root, HASH);
  assert.equal(p.stack, 'express');
  const steps = p.changes.find((c) => c.file === 'GOOSE-TOOLS-SETUP.md');
  assert.match(steps.content, /app\.use\(gt\)/);
  assert.match(steps.content, new RegExp(HASH));
});

test('no package.json: nothing planned', () => {
  const p = plan(project({}), HASH);
  assert.equal(p.changes.length, 0);
});

test('runSetup asks first; "no" changes nothing, "y" writes and prints the code once', async () => {
  const files = { 'package.json': JSON.stringify({ dependencies: { next: '16.0.0', '@goosetools/goose-tools': '0.1.0' } }), 'app/layout.js': LAYOUT };
  const noRoot = project(files);
  const out1 = [];
  assert.equal(await runSetup({ root: noRoot, out: (s) => out1.push(s), ask: async () => 'n' }), 1);
  assert.equal(fs.existsSync(path.join(noRoot, 'AGENTS.md')), false);
  assert.ok(!out1.join('\n').includes('GT-'), 'no code shown when nothing was written');

  const root = project(files);
  const out = [];
  assert.equal(await runSetup({ root, out: (s) => out.push(s), ask: async () => 'y' }), 0);
  const text = out.join('\n');
  const code = text.match(/GT-[A-Z2-7]{5}(-[A-Z2-7]{5}){3}/)[0];
  const { hashSetupCode } = await import('../src/site/auth.js');
  assert.match(fs.readFileSync(path.join(root, 'app/%5Fgt/[[...path]]/route.js'), 'utf8'), new RegExp(await hashSetupCode(code)));
});

test('setup twice on Express: the steps file stays, nothing throws', async () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: { express: '5.0.0', '@goosetools/goose-tools': '0.1.0' } }) });
  assert.equal(await runSetup({ root, yes: true, out: () => {} }), 0);
  const first = fs.readFileSync(path.join(root, 'GOOSE-TOOLS-SETUP.md'), 'utf8');
  await runSetup({ root, yes: true, out: () => {} });
  assert.equal(fs.readFileSync(path.join(root, 'GOOSE-TOOLS-SETUP.md'), 'utf8'), first);
  assert.equal(plan(root, HASH).changes.length, 0);
});

test('--new-code: the route gets a new setup value; nothing else changes', async () => {
  const files = { 'package.json': JSON.stringify({ dependencies: { next: '16.0.0', '@goosetools/goose-tools': '0.1.0' } }), 'app/layout.js': LAYOUT };
  const root = project(files);
  await runSetup({ root, yes: true, out: () => {} });
  const route = path.join(root, 'app/%5Fgt/[[...path]]/route.js');
  const before = fs.readFileSync(route, 'utf8');
  const again = [];
  await runSetup({ root, yes: true, out: (s) => again.push(s) });
  assert.match(again.join('\n'), /npx goose-tools setup --new-code/);
  const out = [];
  assert.equal(await runSetup({ root, yes: true, newCode: true, out: (s) => out.push(s) }), 0);
  const code = out.join('\n').match(/GT-[A-Z2-7]{5}(-[A-Z2-7]{5}){3}/)[0];
  const { hashSetupCode } = await import('../src/site/auth.js');
  const after = fs.readFileSync(route, 'utf8');
  assert.notEqual(after, before);
  assert.equal(after, before.replace(/setup: '[0-9a-f]{64}'/, `setup: '${await hashSetupCode(code)}'`));
});

test('--new-code on Express: the value to put in the server code, and its code', async () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: { express: '5.0.0', '@goosetools/goose-tools': '0.1.0' } }) });
  await runSetup({ root, yes: true, out: () => {} });
  const out = [];
  await runSetup({ root, yes: true, newCode: true, out: (s) => out.push(s) });
  const text = out.join('\n');
  const code = text.match(/GT-[A-Z2-7]{5}(-[A-Z2-7]{5}){3}/)[0];
  const { hashSetupCode } = await import('../src/site/auth.js');
  assert.match(text, new RegExp(`in place of the old one: ${await hashSetupCode(code)}`));
});

test('Next.js middleware: setup says to leave /_gt/ out of its matcher', () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: { next: '16.0.0', '@goosetools/goose-tools': '0.1.0' } }), 'app/layout.js': LAYOUT, 'middleware.ts': 'export function middleware() {}\n' });
  assert.ok(plan(root, HASH).manual.some((m) => m.includes('middleware or proxy matcher')));
});

test('a host that cannot keep the file yet: setup says so before its changes', async () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: { next: '16.0.0', '@goosetools/goose-tools': '0.1.0' } }), 'app/layout.js': LAYOUT, 'wrangler.toml': '' });
  assert.deepEqual(plan(root, HASH).host, ['Cloudflare', 'wrangler.toml']);
  const out = [];
  await runSetup({ root, out: (s) => out.push(s), ask: async () => 'n' });
  const text = out.join('\n');
  assert.ok(text.indexOf("Cloudflare can't keep the data file yet") < text.indexOf('Setup will make these changes:'));
  assert.match(text, /Where it runs/);
  assert.equal(plan(project({ 'package.json': '{}' }), HASH).host, undefined);
});

test('Next lines: the coding agent step comes first only when the steps file is written', async () => {
  const express = project({ 'package.json': JSON.stringify({ dependencies: { express: '5.3.0', '@goosetools/goose-tools': '0.1.0' } }), 'server.js': "import express from 'express';\n" });
  const out = [];
  await runSetup({ root: express, out: (s) => out.push(s), ask: async () => 'y' });
  const text = out.join('\n');
  assert.match(text, /Next:\n1\. Ask your coding agent to follow GOOSE-TOOLS-SETUP\.md\.\n2\. Deploy your site\./);
  const next = project({ 'package.json': JSON.stringify({ dependencies: { next: '16.4.6', '@goosetools/goose-tools': '0.1.0' } }), 'app/layout.js': LAYOUT });
  const out2 = [];
  await runSetup({ root: next, out: (s) => out2.push(s), ask: async () => 'y' });
  assert.match(out2.join('\n'), /Next:\n1\. Deploy your site\./);
});

test('review fixes: Next.js 16 proxy file, Pages Router re-run, --new-code after the steps file was deleted', async () => {
  const next = { 'package.json': JSON.stringify({ dependencies: { next: '16.4.6', '@goosetools/goose-tools': '0.1.0' } }), 'app/layout.js': LAYOUT };
  assert.ok(plan(project({ ...next, 'proxy.ts': 'export function proxy() {}' }), HASH).manual.some((m) => m.includes('middleware or proxy matcher')));
  assert.ok(plan(project({ ...next, 'src/proxy.js': 'export function proxy() {}' }), HASH).manual.some((m) => m.includes('middleware or proxy matcher')));

  const pages = project({ 'package.json': JSON.stringify({ dependencies: { next: '16.4.6', '@goosetools/goose-tools': '0.1.0' } }), 'pages/index.js': 'export default function I() { return null; }' });
  await runSetup({ root: pages, out: () => {}, ask: async () => 'y' });
  const again = [];
  assert.equal(await runSetup({ root: pages, out: (s) => again.push(s), ask: async () => 'y' }), 1);
  assert.ok(!again.join('\n').includes('already set up'));

  const express = project({ 'package.json': JSON.stringify({ dependencies: { express: '5.3.0', '@goosetools/goose-tools': '0.1.0' } }), 'server.js': "import express from 'express';\n" });
  await runSetup({ root: express, out: () => {}, ask: async () => 'y' });
  fs.rmSync(path.join(express, 'GOOSE-TOOLS-SETUP.md'));
  assert.ok(plan(express, HASH, { newCode: true }).manual.some((m) => m.includes('in place of the old one')));
});

test('Next.js Pages Router: setup writes nothing, shows no setup code and no next steps', async () => {
  for (const extra of [{}, { 'vercel.json': '{}' }]) {
    const root = project({ 'package.json': JSON.stringify({ dependencies: { next: '16.4.6', '@goosetools/goose-tools': '0.1.0' } }), 'pages/index.js': 'export default function I() { return null; }', '.gitignore': 'node_modules\n', ...extra });
    const p = plan(root, HASH);
    assert.equal(p.stack, 'next-pages');
    assert.deepEqual(p.changes, []);
    assert.deepEqual(p.manual, ['This site uses the Next.js Pages Router. Setup supports the App Router for now.']);
    const out = [];
    assert.equal(await runSetup({ root, out: (s) => out.push(s), ask: async () => 'y' }), 1);
    const text = out.join('\n');
    assert.match(text, /Setup supports the App Router for now\.$/);
    assert.ok(!fs.existsSync(path.join(root, 'AGENTS.md')), 'No AGENTS.md section about a dashboard that is not there');
    assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), 'node_modules\n');
    assert.ok(!/Next:|setup code|Done\.|Postgres client/.test(text), text);
  }
});

test('setup says the authenticator code is needed only with two-factor sign-in on (it can be skipped)', async () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: { next: '16.4.6', '@goosetools/goose-tools': '0.1.0' } }), 'app/layout.js': LAYOUT });
  const out = [];
  await runSetup({ root, out: (s) => out.push(s), ask: async () => 'n' });
  assert.ok(out.includes('- /_gt/ needs your password. With two-factor sign-in on, it also needs an authenticator code.\n'));
  assert.ok(!out.join('\n').includes('needs your password and an authenticator code'));
});

const NEXT = (deps) => JSON.stringify({ dependencies: { next: '16.4.6', '@goosetools/goose-tools': '0.1.0', ...deps } });

test('Vercel with no Postgres client: setup names the one to add and changes nothing', async () => {
  for (const hostFile of ['vercel.json', '.vercel/project.json']) {
    const root = project({ 'package.json': NEXT({}), 'app/layout.js': LAYOUT, [hostFile]: '' });
    const out = [];
    assert.equal(await runSetup({ root, out: (s) => out.push(s), ask: async () => 'y' }), 1);
    assert.match(out.join('\n'), /npm install postgres\nThen run setup again\./);
    assert.ok(!fs.existsSync(path.join(root, 'app', '%5Fgt')), 'Nothing written');
    assert.ok(!out.join('\n').includes('setup code'), 'No setup code shown');
  }
});

test('Vercel with Postgres.js and Supabase: the route connects with POSTGRES_URL, with the daily limit, and no data file', async () => {
  const root = project({ 'package.json': NEXT({ postgres: '3.4.7' }), 'app/layout.js': LAYOUT, 'vercel.json': '{}', '.gitignore': 'node_modules\n', '.env.local': '# from vercel env pull\nPOSTGRES_URL="postgres://user:secret-value@host:6543/db"\nSUPABASE_URL=https://x.supabase.co\n' });
  const p = plan(root, HASH);
  assert.deepEqual(p.db, { client: 'postgres', env: 'POSTGRES_URL', found: true, names: ['GOOSE_TOOLS_DATABASE_URL', 'POSTGRES_URL'] });
  assert.deepEqual(p.manual, ['Check that the connection string has sslmode=require. Sign-in data then travels encrypted.']);
  assert.ok(!p.changes.some((c) => c.file === '.gitignore'), 'No data file to keep out of git');
  const route = p.changes.find((c) => c.file.endsWith('route.js')).content;
  assert.match(route, /import postgres from 'postgres';/);
  assert.match(route, /^const url = process\.env\.GOOSE_TOOLS_DATABASE_URL \|\| process\.env\.POSTGRES_URL;$/m);
  assert.match(route, /const db = postgres\(url, \{ prepare: false, max: 1 \}\);/);
  assert.match(route, /site\(\{ setup: 'a{64}', db, dailyLimit: 10000 \}\)/);
  const out = [];
  await runSetup({ root, out: (s) => out.push(s), ask: async () => 'n' });
  const text = out.join('\n');
  assert.ok(!text.includes('secret-value') && !text.includes('supabase.co'), 'Values are never shown');
  assert.match(text, /The route connects with postgres and POSTGRES_URL, found in your \.env files\./);
  assert.match(text, /Counting stops at 10,000 views a day\. It starts again at midnight UTC\./);
  assert.match(text, /Each site needs its own database\. Two sites on one database share one sign-in\.\nFor a database just for Goose Tools, set GOOSE_TOOLS_DATABASE_URL\. It is used first when set\./);
  assert.ok(!text.includes('SQLite'));
});

test('the connection string name: Neon first, then Supabase, a custom prefix; DATABASE_URL when none is found', () => {
  const pick = (env, deps = { pg: '8.23.1' }) => plan(project({ 'package.json': NEXT(deps), 'app/layout.js': LAYOUT, 'vercel.json': '', '.env': env }), HASH);
  assert.equal(pick('POSTGRES_URL=a\nDATABASE_URL=b\n').db.env, 'DATABASE_URL');
  assert.equal(pick('DATABASE_URL=b\nGOOSE_TOOLS_DATABASE_URL=c\n').db.env, 'GOOSE_TOOLS_DATABASE_URL', 'A database just for Goose Tools comes first');
  assert.equal(pick('export MYDB_DATABASE_URL=a\n').db.env, 'MYDB_DATABASE_URL');
  assert.equal(pick('MYDB_DATABASE_URL=a\nMYDB_DATABASE_URL_UNPOOLED=b\n').db.env, 'MYDB_DATABASE_URL');
  const none = pick('# DATABASE_URL=commented out\nOTHER=1\n');
  assert.deepEqual(none.db, { client: 'pg', env: 'DATABASE_URL', found: false, names: ['GOOSE_TOOLS_DATABASE_URL', 'DATABASE_URL', 'POSTGRES_URL'] });
  assert.ok(none.manual.some((m) => m.startsWith('If none of them is set, set DATABASE_URL on Vercel')));
  const route = none.changes.find((c) => c.file.endsWith('route.js')).content;
  assert.match(route, /^const url = process\.env\.GOOSE_TOOLS_DATABASE_URL \|\| process\.env\.DATABASE_URL \|\| process\.env\.POSTGRES_URL;$/m);
  assert.match(route, /new pg\.Pool\(\{ connectionString: url, max: 1 \}\)/);
  assert.deepEqual(pick('DATABASE_URL=b\nGOOSE_TOOLS_DATABASE_URL=c\n').db.names, ['GOOSE_TOOLS_DATABASE_URL'], 'Named once');
  assert.equal(pick('DATABASE_URL=a\n', { '@neondatabase/serverless': '1.2.1' }).db.client, '@neondatabase/serverless');
  assert.equal(pick('DATABASE_URL=a\n', { pg: '8', postgres: '3' }).db.client, 'postgres', 'Postgres.js first when both are there');
});

test('the route setup writes loads and runs with each client', async () => {
  for (const client of ['postgres', 'pg', '@neondatabase/serverless']) {
    const route = nextRoute(HASH, { client, env: 'DATABASE_URL' });
    assert.ok(!route.includes('undefined'));
    // Each import is a real export of that package's current API (checked in its docs and source).
    assert.match(route, client === 'postgres' ? /^import postgres from 'postgres';$/m : client === 'pg' ? /^import pg from 'pg';$/m : /^import \{ neon \} from '@neondatabase\/serverless';$/m);
  }
  // pg and Postgres.js are installed in this repo: the route's own lines open a store that answers.
  const { site } = await import('../src/site/index.js');
  for (const [name, make] of [['pg', async () => new (await import('pg')).default.Pool({ connectionString: 'postgres://nobody@127.0.0.1:1/none', max: 1 })], ['postgres', async () => (await import('postgres')).default('postgres://nobody@127.0.0.1:1/none', { prepare: false, max: 1 })]]) {
    const db = await make();
    const s = site({ setup: HASH, db, dailyLimit: 10000 });
    assert.equal((await s.handle(new Request('https://yourproduct.dev/_gt/s.js'))).status, 200, name);
    await (db.end?.() ?? Promise.resolve());
  }
});

test('the Neon client before 1.2: a step to update it, since it throws when the route loads without its variable', () => {
  const neon = (version) => {
    const files = { 'package.json': NEXT({ '@neondatabase/serverless': '^1.0.0' }), 'app/layout.js': LAYOUT, 'vercel.json': '{}', '.env': 'DATABASE_URL=x\n' };
    if (version) files['node_modules/@neondatabase/serverless/package.json'] = JSON.stringify({ version });
    return plan(project(files), HASH).manual.some((m) => m.includes('npm install @neondatabase/serverless@latest'));
  };
  assert.equal(neon('1.1.0'), true);
  assert.equal(neon('0.10.4'), true);
  assert.equal(neon('1.2.0'), false);
  assert.equal(neon('1.2.1'), false);
  assert.equal(neon('2.0.0'), false);
  assert.equal(neon(''), false, 'Not installed yet: nothing to say');
});

test('input that ends with no answer is a "no": nothing changes, no Node warning (step 4)', async () => {
  const { spawnSync } = await import('node:child_process');
  const root = project({ 'package.json': JSON.stringify({ dependencies: { next: '16.4.6', '@goosetools/goose-tools': '0.1.0' } }), 'app/layout.js': LAYOUT });
  const bin = new URL('../bin/goose-tools.js', import.meta.url).pathname;
  const r = spawnSync(process.execPath, [bin, 'setup'], { cwd: root, input: '', encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Nothing was changed\./);
  assert.doesNotMatch(r.stderr, /unsettled top-level await/);
  assert.equal(fs.existsSync(path.join(root, 'app', '%5Fgt')), false);
});

test('Vercel with no name in the .env files: the route reads the names its database integrations set, in order (step 4)', async () => {
  const root = project({ 'package.json': NEXT({ postgres: '4.1.1' }), 'app/layout.js': LAYOUT, '.vercel/project.json': '{}', '.env.local': 'VERCEL_OIDC_TOKEN="x"\n' });
  const p = plan(root, HASH);
  assert.deepEqual(p.db.names, ['GOOSE_TOOLS_DATABASE_URL', 'DATABASE_URL', 'POSTGRES_URL']);
  const route = p.changes.find((c) => c.file.endsWith('route.js')).content;
  assert.match(route, /^import postgres from 'postgres';\n\nconst url = process\.env\.GOOSE_TOOLS_DATABASE_URL \|\| process\.env\.DATABASE_URL \|\| process\.env\.POSTGRES_URL;\n\/\/ prepare: false/m);
  const out = [];
  await runSetup({ root, out: (s) => out.push(s), ask: async () => 'n' });
  const text = out.join('\n');
  assert.match(text, /^The route connects with postgres and the first of these set on Vercel: GOOSE_TOOLS_DATABASE_URL, DATABASE_URL, POSTGRES_URL\.$/m);
  assert.match(text, /^  You: If none of them is set, set DATABASE_URL on Vercel to your database's connection string\. On Supabase, use the transaction pooler \(port 6543\)\.$/m);
});

test('the route reads GOOSE_TOOLS_DATABASE_URL first at run time, then the next name that is set', async () => {
  const route = nextRoute(HASH, { client: 'pg', env: 'DATABASE_URL', names: ['GOOSE_TOOLS_DATABASE_URL', 'DATABASE_URL', 'POSTGRES_URL'] });
  const expr = /^const url = (.*);$/m.exec(route)[1];
  const read = (env) => new Function('process', `return ${expr};`)({ env });
  assert.equal(read({ POSTGRES_URL: 'b' }), 'b');
  assert.equal(read({ DATABASE_URL: 'a', POSTGRES_URL: 'b' }), 'a');
  assert.equal(read({ GOOSE_TOOLS_DATABASE_URL: 'g', DATABASE_URL: 'a' }), 'g');
  assert.equal(read({ GOOSE_TOOLS_DATABASE_URL: '', DATABASE_URL: 'a' }), 'a', 'An empty value is not set');
});

test('the steps for an Express server put the names in the client call: no `url` of its own in the owner\'s file', () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: { express: '5.1.0', postgres: '4.1.1', '@goosetools/goose-tools': '0.1.0' } }), '.vercel/project.json': '{}' });
  const steps = plan(root, HASH).changes.find((c) => c.file === 'GOOSE-TOOLS-SETUP.md').content;
  assert.match(steps, /^const db = postgres\(process\.env\.GOOSE_TOOLS_DATABASE_URL \|\| process\.env\.DATABASE_URL \|\| process\.env\.POSTGRES_URL, \{ prepare: false, max: 1 \}\);$/m);
  assert.doesNotMatch(steps, /const url/);
});

test('a data file route on Vercel, written before Vercel was known, switches to the database and keeps its setup value (step 6 review)', async () => {
  const root = project({ 'package.json': NEXT({ postgres: '4.1.1' }), 'app/layout.js': LAYOUT });
  apply(root, plan(root, HASH).changes);
  const route = path.join('app', '%5Fgt', '[[...path]]', 'route.js');
  assert.doesNotMatch(fs.readFileSync(path.join(root, route), 'utf8'), /\bdb\b/, 'No host known: the data file');
  fs.mkdirSync(path.join(root, '.vercel'));
  fs.writeFileSync(path.join(root, '.vercel', 'project.json'), '{}');
  const p = plan(root, 'b'.repeat(64));
  const edit = p.changes.find((c) => c.file === route);
  assert.equal(edit.action, 'edit');
  assert.equal(edit.why, 'Keeps the data in your Postgres database.');
  assert.match(edit.content, /site\(\{ setup: 'a{64}', db, dailyLimit: 10000 \}\)/, 'The setup code already given still works');
  const out = [];
  assert.equal(await runSetup({ root, out: (s) => out.push(s), yes: true }), 0);
  const text = out.join('\n');
  assert.doesNotMatch(text, /already set up/);
  assert.doesNotMatch(text, /Your setup code/, 'No new code: the old one still works');
  assert.match(fs.readFileSync(path.join(root, route), 'utf8'), /const db = postgres\(url/);
  assert.equal(plan(root, HASH).changes.some((c) => c.file === route), false, 'Run again: nothing to switch');
  const fresh = plan(root, 'c'.repeat(64), { newCode: true }).changes.find((c) => c.file === route);
  assert.match(fresh.content, /setup: 'c{64}', db/, '--new-code still replaces the value');
});
