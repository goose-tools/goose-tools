// `npx goose-tools setup`: adds the /_gt/ dashboard to the owner's site. Shows every change before writing it
// (spec section 4): the route file, the script tag, .gitignore and the AGENTS.md section. For a stack it does not
// know, it writes the same steps to GOOSE-TOOLS-SETUP.md for the owner's coding agent instead.
//
// The setup code (owner, 2026-11-24): printed once here, and only its SHA-256 goes into the route file.
//
// All text approved by the owner, 2026-11-24: the terminal text, the AGENTS.md section and the
// GOOSE-TOOLS-SETUP.md steps, then --new-code, the host and middleware lines.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { newSetupCode, hashSetupCode } from './site/auth.js';

const SCRIPT_TAG = '<script src="/_gt/s.js" defer></script>';
const AGENTS_MARK = '<!-- goose-tools -->';
/** The setup value in a route file or the steps file. */
const SETUP_VALUE = /setup: '[0-9a-f]{64}'/;
/** Files that show a host which cannot keep the data file yet (README, "Where it runs"). */
const PLANNED_HOSTS = [
  ['Vercel', ['vercel.json', '.vercel/project.json']],
  ['Cloudflare', ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc', 'open-next.config.ts']],
  ['AWS Amplify', ['amplify.yml']],
  ['Google App Engine', ['app.yaml']],
  ['Firebase App Hosting', ['apphosting.yaml']],
];
/** Approved by the owner, 2026-11-25 (the README's "Where it runs", step 5 of spec/standalone-database.md). */
const WHERE_IT_RUNS = `Where it runs

On a server with a disk, the data is a SQLite file on a persistent local disk. Network file shares don't work. This
covers your own server or VPS (AWS EC2 and Lightsail, Azure Virtual Machines, Google Compute Engine, DigitalOcean
Droplets, Hetzner and others), Docker with a volume, Render with a persistent disk, Railway with a volume, and Fly.io
with a volume on one machine. If your site runs on several servers, each keeps its own file, so run one instance for
full totals.

On Vercel, the data goes in your own Postgres database, such as Supabase or Neon.

Planned:
- Setup for other hosts with no persistent disk: AWS Lambda, Amplify and App Runner, Google Cloud Run and App Engine,
  Azure App Service, Heroku and DigitalOcean App Platform.
- The Cloudflare plugin, for Cloudflare Workers.
`;
/**
 * Hosts with no disk that lasts: the data goes in the site's own Postgres (spec/standalone-database.md section 2).
 * The other hosts above still print WHERE_IT_RUNS.
 */
const DB_HOSTS = new Set(['Vercel']);
/**
 * The Postgres clients the route can use, in the order setup picks one: [package, its import, the line that opens it
 * with `url`].
 */
const CLIENTS = /** @type {const} */ ([
  ['postgres', `import postgres from 'postgres';`, `// prepare: false for Supabase's transaction pooler. One connection per function instance.\nconst db = postgres(url, { prepare: false, max: 1 });`],
  ['pg', `import pg from 'pg';`, `// One connection per function instance.\nconst db = new pg.Pool({ connectionString: url, max: 1 });`],
  ['@neondatabase/serverless', `import { neon } from '@neondatabase/serverless';`, `const db = neon(url);`],
]);
/**
 * With no name in the .env files, the route reads the first of these that is set: Vercel's database integrations set
 * their variables for Production and Preview only, so `vercel env pull` brings none (step 4 test, 2026-11-25). Neon's
 * sets DATABASE_URL, Supabase's POSTGRES_URL. GOOSE_TOOLS_DATABASE_URL always comes first, as setup says.
 */
const RUNTIME_VARS = { Vercel: ['GOOSE_TOOLS_DATABASE_URL', 'DATABASE_URL', 'POSTGRES_URL'] };
/**
 * Connection string names, in the order setup picks one: a database just for Goose Tools (the owner's choice, so
 * first), Neon's integration on Vercel (pooled), Supabase's on Vercel (its pooler), then Neon's names with a custom
 * prefix.
 */
const DB_VARS = ['GOOSE_TOOLS_DATABASE_URL', 'DATABASE_URL', 'POSTGRES_URL'];
const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local', '.env.development', '.env.development.local'];
/** The default daily limit on counted views on these hosts (spec/standalone-database.md section 5). */
const CAP = 10000;
const NEW_CODE_WHY = 'A new setup code. Signing in with it replaces your password and two-factor sign-in.';

/**
 * Variable names set in the project's .env files. Only the names are read: a value never leaves this function.
 * @param {string} root
 * @returns {Set<string>}
 */
export function envNames(root) {
  const names = new Set();
  for (const f of ENV_FILES) {
    let text = '';
    try {
      text = fs.readFileSync(path.join(root, f), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
      if (m) names.add(m[1]);
    }
  }
  return names;
}

/** @param {Set<string>} names @returns {string | undefined} */
function pickVar(names) {
  return DB_VARS.find((v) => names.has(v)) ?? [...names].sort().find((v) => /^[A-Z0-9_]+_DATABASE_URL$/.test(v));
}

/**
 * What setup would change in a project, without writing anything.
 * @param {string} root
 * @param {string} hash
 * @param {{newCode?: boolean}} [o] newCode: put a new setup code in place of the old one (a lost password or data file).
 * @returns {{stack: string, host?: [string, string], db?: {client: string, env: string, found: boolean, names: string[]}, needsClient?: boolean, changes: {file: string, action: 'create' | 'edit' | 'append', content: string, why: string}[], manual: string[]}}
 */
export function plan(root, hash, o = {}) {
  const pkg = readJson(path.join(root, 'package.json'));
  if (!pkg) return { stack: 'none', changes: [], manual: ['There is no package.json here. Run setup in the folder of your site.'] };
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const appDir = ['app', 'src/app'].map((d) => path.join(root, d)).find((d) => fs.existsSync(d) && fs.statSync(d).isDirectory());
  // The Pages Router gets no route, so setup writes nothing: no AGENTS.md section about a dashboard, no setup code.
  if (deps.next && !appDir) return { stack: 'next-pages', changes: [], manual: ['This site uses the Next.js Pages Router. Setup supports the App Router for now.'] };
  const changes = [];
  const manual = [];
  // The host: one that cannot keep the data file is [name, the file that shows it].
  /** @type {[string, string] | undefined} */
  let host;
  for (const [name, files] of PLANNED_HOSTS) {
    const f = files.find((x) => fs.existsSync(path.join(root, x)));
    if (f) {
      host = [name, f];
      break;
    }
  }
  /** @type {{client: string, env: string, found: boolean, names: string[]} | undefined} */
  let db;
  if (host && DB_HOSTS.has(host[0])) {
    const client = CLIENTS.find(([name]) => deps[name])?.[0];
    // No Postgres client: setup names the one to add and stops. It installs nothing in the owner's project.
    if (!client) return { stack: 'unknown', host, needsClient: true, changes: [], manual: [] };
    const env = pickVar(envNames(root));
    // Approved by the owner, 2026-11-25: the route reads GOOSE_TOOLS_DATABASE_URL first at run time, then the name found
    // in the .env files, or with none found, the names the host's database integrations set.
    const names = env ? [...new Set(['GOOSE_TOOLS_DATABASE_URL', env])] : RUNTIME_VARS[/** @type {'Vercel'} */ (host[0])];
    db = { client, env: env ?? 'DATABASE_URL', found: Boolean(env), names };
    if (!env) manual.push(`If none of them is set, set DATABASE_URL on ${host[0]} to your database's connection string. On Supabase, use the transaction pooler (port 6543).`);
    // Approved by the owner, 2026-11-24: postgres and pg use SSL only when the connection string asks for it, and the
    // route cannot set it without weakening a string that already checks the certificate (step 3 review).
    manual.push('Check that the connection string has sslmode=require. Sign-in data then travels encrypted.');
    // Approved by the owner, 2026-11-24: before 1.2.0, neon() throws when the route loads if the variable is not set.
    if (client === '@neondatabase/serverless') {
      const v = String(readJson(path.join(root, 'node_modules', '@neondatabase', 'serverless', 'package.json'))?.version ?? '');
      const [major, minor] = v.split('.').map(Number);
      if (v && (major < 1 || (major === 1 && minor < 2))) manual.push('Update the Neon client to version 1.2 or later: npm install @neondatabase/serverless@latest');
    }
  }
  if (!pkg.dependencies || !pkg.dependencies['@goosetools/goose-tools']) manual.push('Run npm install @goosetools/goose-tools, so the route can load it.');
  let stack = 'unknown';

  if (deps.next && appDir) {
    stack = 'next';
    const rel = path.relative(root, appDir);
    const route = path.join(rel, '%5Fgt', '[[...path]]', 'route.js');
    // Already set up: the route and its setup code stay as they are, unless a new code is asked for.
    const old = fs.existsSync(path.join(root, route)) ? fs.readFileSync(path.join(root, route), 'utf8') : null;
    const oldValue = old && SETUP_VALUE.exec(old);
    if (old === null) {
      changes.push({ file: route, action: 'create', why: 'The dashboard at /_gt/ and the page-view counter.', content: nextRoute(hash, db) });
    } else if (db && oldValue && !/\bdb\b/.test(old)) {
      // Approved by the owner, 2026-11-25 (step 6 review): a data file route on a host with no persistent disk, written
      // before the host was known (a site linked to Vercel through Git only), switches to the database. It keeps its
      // setup value, so the setup code already given still works, unless a new code is asked for.
      changes.push({ file: route, action: 'edit', why: 'Keeps the data in your Postgres database.', content: nextRoute(o.newCode ? hash : oldValue[0].slice(8, -1), db) });
    } else if (o.newCode) {
      if (oldValue) changes.push({ file: route, action: 'edit', why: NEW_CODE_WHY, content: old.replace(SETUP_VALUE, `setup: '${hash}'`) });
      else manual.push(`Put this setup value in your server code, in place of the old one: ${hash}`);
    }
    const layout = ['layout.tsx', 'layout.jsx', 'layout.js', 'layout.ts'].map((f) => path.join(appDir, f)).find((f) => fs.existsSync(f));
    const source = layout ? fs.readFileSync(layout, 'utf8') : '';
    // Middleware that runs on every path (an i18n or auth matcher) would redirect /_gt/. Next.js 16 calls it proxy.
    if (['middleware', 'src/middleware', 'proxy', 'src/proxy'].flatMap((f) => [f + '.ts', f + '.js']).some((f) => fs.existsSync(path.join(root, f)))) {
      manual.push('Leave /_gt/ out of your middleware or proxy matcher, so page views and the dashboard reach it.');
    }
    if (source.includes('/_gt/s.js')) {
      // Already added.
    } else if (layout && /<\/body>/.test(source)) {
      changes.push({ file: path.relative(root, layout), action: 'edit', why: 'Counts each page view.', content: source.replace(/(\s*)<\/body>/, `$1  ${SCRIPT_TAG}$1</body>`) });
    } else {
      manual.push(`Add this line inside <body> in your root layout: ${SCRIPT_TAG}`);
    }
  } else {
    stack = deps.express ? 'express' : 'node';
  }

  const ignore = path.join(root, '.gitignore');
  const ignored = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  // With the site's own database there is no data file to keep out of git.
  if (!db && !/^\/?\.goose-tools\/?$/m.test(ignored)) {
    changes.push({ file: '.gitignore', action: fs.existsSync(ignore) ? 'append' : 'create', why: 'Keeps the data file out of git.', content: `${ignored && !ignored.endsWith('\n') ? '\n' : ''}.goose-tools/\n` });
  }

  const agents = path.join(root, 'AGENTS.md');
  const agentsText = fs.existsSync(agents) ? fs.readFileSync(agents, 'utf8') : '';
  if (!agentsText.includes(AGENTS_MARK)) {
    changes.push({ file: 'AGENTS.md', action: fs.existsSync(agents) ? 'append' : 'create', why: 'Tells your coding agent about Goose Tools.', content: (agentsText && !agentsText.endsWith('\n') ? '\n' : '') + (agentsText ? '\n' : '') + agentsSection() });
  }

  // Already set up: the steps file and its setup code stay as they are, unless a new code is asked for.
  const steps = path.join(root, 'GOOSE-TOOLS-SETUP.md');
  if ((stack === 'express' || stack === 'node') && fs.existsSync(steps) && o.newCode) {
    const old = fs.readFileSync(steps, 'utf8');
    if (SETUP_VALUE.test(old)) changes.push({ file: 'GOOSE-TOOLS-SETUP.md', action: 'edit', why: NEW_CODE_WHY, content: old.replace(SETUP_VALUE, `setup: '${hash}'`) });
    manual.push(`Put this setup value in your server code, in place of the old one: ${hash}`);
  } else if ((stack === 'express' || stack === 'node') && !fs.existsSync(steps)) {
    changes.push({ file: 'GOOSE-TOOLS-SETUP.md', action: 'create', why: 'The steps for your coding agent, since setup cannot edit your server code itself.', content: nodeSteps(hash, stack, db) });
    // The steps file was deleted after setup: the server code still holds the old value.
    if (o.newCode) manual.push(`Put this setup value in your server code, in place of the old one: ${hash}`);
  }
  return { stack, host, db, changes, manual };
}

/**
 * The route's database lines and its site() options.
 * @param {string} hash @param {{client: string, env: string, names?: string[]} | undefined} db @param {boolean} [inline]
 */
function siteParts(hash, db, inline = false) {
  if (!db) return { lines: '', options: `{ setup: '${hash}' }` };
  const [, imp, open] = /** @type {readonly [string, string, string]} */ (CLIENTS.find(([name]) => name === db.client));
  const url = (db.names ?? [db.env]).map((n) => `process.env.${n}`).join(' || ');
  // Inline in the steps for the owner's own server file, where a `url` of its own may already be declared.
  const lines = inline ? `${imp}\n\n${open.replace(/\burl\b/, url)}\n` : `${imp}\n\nconst url = ${url};\n${open}\n`;
  return { lines, options: `{ setup: '${hash}', db, dailyLimit: ${CAP} }` };
}

/** @param {string} hash @param {{client: string, env: string, names?: string[]}} [db] */
export function nextRoute(hash, db) {
  const { lines, options } = siteParts(hash, db);
  const cap = db ? `// The data goes in your own Postgres, in its own goose_tools tables. dailyLimit: at most ${CAP.toLocaleString('en-US')} counted views a day.\n` : '';
  return `// Goose Tools: the dashboard at /_gt/ and the page-view counter. Written by \`npx goose-tools setup\`.
// The setup value is the SHA-256 of a one-time code. It is safe to commit.
${cap}import { site } from '@goosetools/goose-tools/site';
${lines}
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const { GET, POST, HEAD } = site(${options});
`;
}

/** @param {string} hash @param {string} stack @param {{client: string, env: string, names?: string[]}} [db] */
function nodeSteps(hash, stack, db) {
  const mount = stack === 'express' ? "app.use(gt); // before your other routes" : 'http.createServer(async (req, res) => {\n  if (await gt(req, res)) return;\n  // ...your server\n});';
  const { lines, options } = siteParts(hash, db, true);
  return `# Add Goose Tools to this site

1. In the server's entry file, add:

\`\`\`js
import { site, nodeHandler } from '@goosetools/goose-tools/site';
${lines ? lines + '\n' : '\n'}const gt = nodeHandler(site(${options}));
${mount}
\`\`\`

2. In every page's HTML, add this line inside \`<body>\`:

\`\`\`html
${SCRIPT_TAG}
\`\`\`

3. Deploy. Then open /_gt/ on the live site and enter the setup code.
`;
}

export function agentsSection() {
  return `${AGENTS_MARK}
## Goose Tools

This site uses Goose Tools (https://goosetools.app). The dashboard is at /_gt/.

- Check the live site: \`npx @goosetools/goose-tools check <url> --json\`. Each finding includes its fix for this stack.
- Apply fixes in the code. The owner reviews and deploys them. Then check again to confirm.
- Do not edit app/%5Fgt/ or remove the /_gt/s.js script tag.
`;
}

/** @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Write the planned changes.
 * @param {string} root
 * @param {ReturnType<typeof plan>['changes']} changes
 */
export function apply(root, changes) {
  for (const c of changes) {
    const file = path.join(root, c.file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (c.action === 'append') fs.appendFileSync(file, c.content);
    else fs.writeFileSync(file, c.content, { flag: c.action === 'create' ? 'wx' : 'w' });
  }
}

/**
 * @param {{root?: string, yes?: boolean, newCode?: boolean, out?: (s: string) => void, ask?: (q: string) => Promise<string>}} [o]
 * @returns {Promise<number>} Exit code.
 */
export async function runSetup(o = {}) {
  const root = o.root ?? process.cwd();
  const out = o.out ?? ((s) => process.stdout.write(s + '\n'));
  const code = newSetupCode();
  const hash = await hashSetupCode(code);
  const p = plan(root, hash, { newCode: o.newCode });

  out('Goose Tools setup\n');
  if (p.needsClient && p.host) {
    // Approved by the owner, 2026-11-24 (step 3 of spec/standalone-database.md).
    out(`This project deploys to ${p.host[0]} (${p.host[1]}). ${p.host[0]} has no disk for the data file.`);
    out('The data can go in your own Postgres database instead, such as Supabase or Neon.\n');
    out('Add a Postgres client to your site first:');
    out('  npm install postgres');
    out('Then run setup again.');
    return 1;
  }
  out('Before you install:');
  out('- No install scripts and no dependencies.');
  if (p.db && p.host) {
    // Approved by the owner, 2026-11-24 (step 3 of spec/standalone-database.md).
    out('- Your data stays in your own Postgres database, in its own goose_tools tables. Nothing is sent to us.');
    out('- Each page view is one small write to your database.');
    out(`- Counting stops at ${CAP.toLocaleString('en-US')} views a day. It starts again at midnight UTC.`);
    out('- You can change the limit in the route file.');
  } else {
    out('- Your data stays in your site: a SQLite file in .goose-tools/. Nothing is sent to us.');
    out('- Your host must keep that file between deploys.');
    out('- Each page view is one small write to that file.');
  }
  // Two-factor sign-in can be skipped at first sign-in (handler.js), so the code is not always asked for.
  out('- /_gt/ needs your password. With two-factor sign-in on, it also needs an authenticator code.\n');
  const told = p.manual.some((m) => m.includes(hash));
  if (!p.changes.length && !told) {
    if (p.stack === 'none' || p.stack === 'next-pages') {
      p.manual.forEach((m) => out(m));
      return 1;
    }
    out('Goose Tools is already set up here.');
    out('For a new setup code, run: npx goose-tools setup --new-code');
    for (const m of p.manual) out(`  You: ${m}`);
    return 0;
  }
  if (p.db && p.host) {
    // Approved by the owner, 2026-11-24 (step 3 of spec/standalone-database.md).
    out(`This project deploys to ${p.host[0]} (${p.host[1]}).`);
    // Approved by the owner, 2026-11-25 (the line with no name found).
    out(p.db.found ? `The route connects with ${p.db.client} and ${p.db.env}, found in your .env files.` : `The route connects with ${p.db.client} and the first of these set on ${p.host[0]}: ${p.db.names.join(', ')}.`);
    // Two sites on one database share one sign-in: a claim from either replaces the other's (step 3 review).
    out('Each site needs its own database. Two sites on one database share one sign-in.');
    out('For a database just for Goose Tools, set GOOSE_TOOLS_DATABASE_URL. It is used first when set.\n');
  } else if (p.host) {
    // Approved by the owner, 2026-11-24.
    out(`This project deploys to ${p.host[0]} (${p.host[1]}). ${p.host[0]} can't keep the data file yet.\n`);
    out(WHERE_IT_RUNS);
  }
  if (p.changes.length) out('Setup will make these changes:');
  for (const c of p.changes) out(`  ${c.action === 'create' ? 'Create' : c.action === 'edit' ? 'Edit  ' : 'Add to'} ${c.file}  (${c.why})`);
  for (const m of p.manual) out(`  You: ${m}`);
  out('');

  let yes = o.yes || !p.changes.length;
  if (!yes) {
    const ask = o.ask ?? (async (q) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      // Input that ends with no answer (an agent's shell, a pipe) is a "no": the question never resolves on its own.
      const a = await new Promise((resolve) => {
        rl.once('close', () => resolve(''));
        rl.question(q).then(resolve, () => resolve(''));
      });
      rl.close();
      return a;
    });
    yes = /^y(es)?$/i.test((await ask('Make these changes? (y/N) ')).trim());
  }
  if (!yes) {
    out('Nothing was changed.');
    return 1;
  }
  apply(root, p.changes);
  if (p.changes.length) out('Done.\n');
  // The code is shown only when its hash was just written, or the owner was told where to put it.
  if (p.changes.some((c) => c.content.includes(hash)) || told) {
    out('Your setup code (shown once, keep it until you sign in):');
    out(`  ${code}\n`);
  }
  // Approved by the owner, 2026-11-24: when the steps file was written, the agent step comes first.
  const next = ['Deploy your site.', 'Open /_gt/ on the live site.', 'Enter the setup code. Pick a password and add your authenticator app.'];
  if (p.changes.some((c) => c.file === 'GOOSE-TOOLS-SETUP.md')) next.unshift('Ask your coding agent to follow GOOSE-TOOLS-SETUP.md.');
  out('Next:');
  next.forEach((line, i) => out(`${i + 1}. ${line}`));
  return 0;
}
