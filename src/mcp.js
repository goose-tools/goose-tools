// `npx @goosetools/goose-tools mcp`: the check's MCP server (check/src/mcp.js) over stdio, running the check from this machine.
// Newline-delimited JSON-RPC 2.0 on stdin and stdout, logs on stderr only. No dependencies.
import readline from 'node:readline';
import { checkPage } from './local.js';
import { answer, fail } from '../lib/check/src/mcp.js';

export { TOOL, MODERN, LEGACY } from '../lib/check/src/mcp.js';

/**
 * One stdio session: the legacy version negotiated by initialize, and cancelled requests.
 * @param {{version: string, send: (msg: object) => void, check?: (url: string) => Promise<any>, log?: (s: string) => void}} o
 */
export function createServer({ version, send, check = checkPage, log = () => {} }) {
  /** @type {string | null} */
  let legacy = null;
  const cancelled = new Set();
  const opts = () => ({ version, check, legacy, cancelled: (id) => cancelled.has(id) });

  return {
    /** @param {string} line One line from stdin. */
    async line(line) {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        send(fail(null, -32700, 'Parse error'));
        return;
      }
      if (msg && msg.method === 'notifications/cancelled' && msg.id === undefined && msg.params) cancelled.add(msg.params.requestId);
      try {
        const res = await answer(msg, opts());
        if (msg && msg.method === 'initialize' && res && res.result) legacy = res.result.protocolVersion;
        if (res) send(res);
      } catch (e) {
        log(`goose-tools mcp: ${e && e.stack ? e.stack : e}`);
        if (msg && msg.id !== undefined) send(fail(msg.id, -32603, 'Internal error'));
      }
    },
  };
}

/** Serve on this process's stdin and stdout until stdin closes. */
export function serveStdio(version) {
  const server = createServer({
    version,
    send: (m) => process.stdout.write(JSON.stringify(m) + '\n'),
    log: (s) => process.stderr.write(s + '\n'),
  });
  const pending = new Set();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (l) => {
    const p = server.line(l);
    pending.add(p);
    p.finally(() => pending.delete(p));
  });
  rl.on('close', async () => {
    await Promise.allSettled([...pending]);
    process.exit(0);
  });
}
