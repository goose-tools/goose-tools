#!/usr/bin/env node
// goose-tools command line. Commands:
//   goose-tools check <url> [--json]   Run the free check on one page from this machine.
//   goose-tools mcp                    Serve the check to an AI agent over MCP (stdio).
//   goose-tools setup [--yes] [--new-code]  Add the /_gt/ dashboard to this site; --new-code replaces the setup code.
//   goose-tools --version | --help
import fs from 'node:fs';

const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `goose-tools ${version}

Usage:
  npx @goosetools/goose-tools check <url>          Check one page for search, AI answers and security.
  npx @goosetools/goose-tools check <url> --json   The same result as JSON, for scripts and agents.
  npx @goosetools/goose-tools mcp                  Let an AI agent run the check (MCP server over stdio).
  npx goose-tools setup                            Add the private dashboard at /_gt/ to this site.
  npx goose-tools setup --new-code                 Get a new setup code, if you lost your password or your data file.

Add it to Claude Code:
  claude mcp add goose-tools -- npx -y @goosetools/goose-tools mcp

The check reads only public files, the same ones any browser can get. It runs on this
machine and changes nothing. Nothing is sent to goosetools.app.
`;

const [cmd, ...rest] = process.argv.slice(2);

if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
  process.stdout.write(HELP);
} else if (cmd === '--version' || cmd === '-v') {
  process.stdout.write(version + '\n');
} else if (cmd === 'setup') {
  const { runSetup } = await import('../src/setup.js');
  process.exitCode = await runSetup({ yes: rest.includes('--yes') || rest.includes('-y'), newCode: rest.includes('--new-code') });
} else if (cmd === 'mcp') {
  const { serveStdio } = await import('../src/mcp.js');
  serveStdio(version);
} else if (cmd === 'check') {
  const json = rest.includes('--json');
  const url = rest.find((a) => !a.startsWith('--'));
  if (!url) {
    process.stderr.write('Add the page to check, for example: npx @goosetools/goose-tools check yourproduct.dev\n');
    process.exit(2);
  }
  const [{ checkPage }, { forAgent, asText }, { addressProblem }] = await Promise.all([import('../src/local.js'), import('../lib/check/src/agent.js'), import('../lib/check/src/copy.js')]);
  try {
    const result = forAgent(await checkPage(url), version);
    process.stdout.write((json ? JSON.stringify(result, null, 2) : asText(result)) + '\n');
    // Exit code for scripts and CI: 1 when anything is urgent, otherwise 0.
    process.exitCode = result.counts.urgent > 0 ? 1 : 0;
  } catch (e) {
    const text = e && e.name === 'CheckError' ? addressProblem(e.code) : `The check could not run: ${(e && e.message) || e}`;
    if (json) process.stdout.write(JSON.stringify({ error: { code: (e && e.code) || 'error', message: text } }, null, 2) + '\n');
    else process.stderr.write(text + '\n');
    process.exitCode = 2;
  }
} else {
  process.stderr.write(`Unknown command: ${cmd}\n\n${HELP}`);
  process.exitCode = 2;
}
