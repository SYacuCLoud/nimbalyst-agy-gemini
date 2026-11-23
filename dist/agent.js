// Backend module: runs `agy acp` and maps ACP session/update to Nimbalyst StreamChunks.
// Step 0 (path check): text, tool cards, logRaw rows. No MCP, effort, usage, cancel-to-agy yet.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const AGY = [join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')]
  .find(existsSync) || 'agy';

function createAcp(cwd, log) {
  const proc = spawn(AGY, ['acp', '--dangerously-skip-permissions'], { cwd, windowsHide: true });
  const pending = new Map();
  const listeners = new Map(); // acpSessionId -> fn(update)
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
      } else if (m.method === 'session/request_permission' && m.id != null) {
        // shortcut: auto-allow; step 1 adds a rule setting.
        const opt = (m.params?.options || []).find((o) => String(o.kind).startsWith('allow')) || m.params?.options?.[0];
        write({ id: m.id, result: { outcome: opt ? { outcome: 'selected', optionId: opt.optionId } : { outcome: 'cancelled' } } });
      } else if (m.id != null && m.method) {
        write({ id: m.id, error: { code: -32601, message: `unsupported: ${m.method}` } });
      }
    }
  });
  const request = (method, params) => dead ? Promise.reject(dead) : new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject }); write({ id, method, params });
  });
  const ready = request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  return { proc, request, listeners, ready, isDead: () => !!dead };
}

const textOf = (c) => (Array.isArray(c) ? c : [c]).map((x) => x?.content?.text ?? x?.text ?? '').join('');

export async function activate(ctx) {
  const log = ctx.runtimeContext?.logger ?? console;
  const logRaw = (sid, dir, obj, meta) =>
    ctx.services.logRaw(sid, dir, typeof obj === 'string' ? obj : JSON.stringify(obj), { timestamp: Date.now(), ...meta })
      .catch((e) => log.warn?.('[agy-acp] logRaw failed', e));
  let acp = null;
  const sessions = new Map(); // nimbalyst sessionId -> { acpId, cwd }

  async function getAcp(cwd) {
    if (!acp || acp.isDead()) acp = createAcp(cwd, log);
    await acp.ready;
    return acp;
  }

  const methods = {
    async createSession({ sessionId, workspacePath }) {
      // Called every turn; keep the agy session so the conversation continues.
      const s = sessions.get(sessionId);
      if (s && acp && !acp.isDead()) return;
      const a = await getAcp(workspacePath);
      const r = await a.request('session/new', { cwd: workspacePath, mcpServers: [] });
      sessions.set(sessionId, { acpId: r.sessionId, cwd: workspacePath });
    },

    async *sendMessage({ sessionId, message, workspacePath }) {
      if (!sessions.has(sessionId)) await methods.createSession({ sessionId, workspacePath });
      const { acpId } = sessions.get(sessionId);
      const a = await getAcp(workspacePath);
      await logRaw(sessionId, 'inbound', { prompt: message }, { role: 'user' });

      const queue = []; let wake = null; let done = false; let error = null;
      const push = (x) => { queue.push(x); wake?.(); };
      const tools = new Map();
      let text = '';
      a.listeners.set(acpId, (u) => {
        if (u.sessionUpdate === 'agent_message_chunk') {
          const t = textOf(u.content); text += t; if (t) push({ type: 'text', content: t });
        } else if (u.sessionUpdate === 'tool_call') {
          const tc = { id: u.toolCallId, name: u.title || u.kind || 'tool', arguments: u.rawInput ?? {} };
          tools.set(u.toolCallId, tc);
          logRaw(sessionId, 'outbound', { type: 'assistant', message: { content: [{ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments }] } }, { role: 'assistant' });
          push({ type: 'tool_call', toolCall: tc });
        } else if (u.sessionUpdate === 'tool_call_update' && (u.status === 'completed' || u.status === 'failed')) {
          const tc = tools.get(u.toolCallId); if (!tc) return;
          const result = u.rawOutput ?? textOf(u.content ?? []);
          logRaw(sessionId, 'outbound', { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: tc.id, content: typeof result === 'string' ? result : JSON.stringify(result), is_error: u.status === 'failed' }] } }, { role: 'tool' });
          push({ type: 'tool_call', toolCall: { ...tc, result } });
        }
      });
      a.request('session/prompt', { sessionId: acpId, prompt: [{ type: 'text', text: message }] })
        .then(() => { done = true; wake?.(); }, (e) => { error = e; done = true; wake?.(); });

      try {
        while (true) {
          if (queue.length) { yield queue.shift(); continue; }
          if (done) break;
          await new Promise((r) => { wake = r; }); wake = null;
        }
        if (error) { yield { type: 'error', error: error.message }; return; }
        const final = text.trim() ? text : '(no model response)';
        await logRaw(sessionId, 'outbound', { type: 'assistant', message: { content: [{ type: 'text', text: final }] } }, { role: 'assistant' });
        yield { type: 'complete', content: final, isComplete: true };
      } finally {
        a.listeners.delete(acpId);
      }
    },

    async abort({ sessionId }) {
      const s = sessions.get(sessionId);
      if (s && acp && !acp.isDead()) acp.request('session/cancel', { sessionId: s.acpId }).catch(() => {});
    },

    async destroy({ sessionId }) { sessions.delete(sessionId); },
  };
  return { methods };
}

export default { activate };
