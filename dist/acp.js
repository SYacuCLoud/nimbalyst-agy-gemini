// Minimal ACP (JSON-RPC over stdio) client for `agy acp`.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const AGY = [join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')]
  .find(existsSync) || 'agy';

/**
 * onRequest(method, params) answers agent->client requests (e.g. session/request_permission).
 * listeners: acpSessionId -> fn(update) for session/update notifications.
 */
export function createAcp({ cwd, log, onRequest, logFile }) {
  const proc = spawn(AGY, ['acp', ...(logFile ? ['--cli_log_file', logFile] : [])], { cwd, windowsHide: true });
  const pending = new Map();
  const listeners = new Map();
  let buf = '', seq = 0, dead = null;
  const write = (m) => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  proc.stderr.on('data', (d) => log.debug?.('[agy-acp] stderr', String(d).slice(0, 500)));
  proc.on('exit', (code) => {
    dead = new Error(`agy acp exited (${code})`);
    for (const p of pending.values()) p.reject(dead);
    pending.clear();
  });
  proc.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id != null && !m.method) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (p) m.error ? p.reject(new Error(m.error.message || JSON.stringify(m.error))) : p.resolve(m.result);
      } else if (m.method === 'session/update') {
        listeners.get(m.params?.sessionId)?.(m.params.update);
      } else if (m.id != null && m.method) {
        Promise.resolve(onRequest?.(m.method, m.params))
          .then((result) => write(result === undefined
            ? { id: m.id, error: { code: -32601, message: `unsupported: ${m.method}` } }
            : { id: m.id, result }))
          .catch((e) => write({ id: m.id, error: { code: -32603, message: String(e?.message || e) } }));
      }
    }
  });
  const request = (method, params) => dead ? Promise.reject(dead) : new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject }); write({ id, method, params });
  });
  const notify = (method, params) => { if (!dead) write({ method, params }); };
  const ready = request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  return { proc, request, notify, listeners, ready, isDead: () => !!dead };
}
