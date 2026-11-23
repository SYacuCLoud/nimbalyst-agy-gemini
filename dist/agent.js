// Backend module: runs `agy acp` and maps ACP session/update to Nimbalyst StreamChunks + raw rows.
// Raw rows use the Claude Code shape because extension providers are read by ClaudeCodeRawParser.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createAcp } from './acp.js';

const READ_KINDS = new Set(['read', 'search', 'fetch', 'think']);
// Last sentence of buildDevAgentSystemPrompt (runtime/src/ai/prompt.ts); the session directive follows it.
const DEV_PROMPT_END = 'do not claim to be a different model than you are.';

const textOf = (c) => (Array.isArray(c) ? c : [c]).map((x) => x?.content?.text ?? x?.text ?? '').join('');

/** The host hands every extension a tool-loop prompt; keep only what agy can use. */
export function promptPreamble(systemPrompt, tools) {
  if (!systemPrompt) return '';
  if ((tools || []).some((t) => (t.function?.name ?? t.name) === 'create_session')) return systemPrompt.trim();
  const i = systemPrompt.lastIndexOf(DEV_PROMPT_END);
  return i < 0 ? '' : systemPrompt.slice(i + DEV_PROMPT_END.length).trim();
}

function jsonFile(path, fallback) {
  return {
    read() { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } },
    write(v) { writeFileSync(path, JSON.stringify(v, null, 2)); },
  };
}

export async function activate(ctx) {
  const rc = ctx.runtimeContext ?? {};
  const log = rc.logger ?? console;
  const dataDir = rc.dataDir || join(rc.extensionPath || '.', '.data');
  mkdirSync(dataDir, { recursive: true });
  const sessionStore = jsonFile(join(dataDir, 'sessions.json'), {}); // nimbalyst sessionId -> acp sessionId
  const settings = jsonFile(join(dataDir, 'settings.json'), {});
  const logRaw = (sid, dir, obj, meta) =>
    ctx.services.logRaw(sid, dir, typeof obj === 'string' ? obj : JSON.stringify(obj), { timestamp: Date.now(), ...meta })
      .catch((e) => log.warn?.('[agy-acp] logRaw failed', e));

  function onRequest(method, params) {
    if (method !== 'session/request_permission') return undefined;
    const rule = settings.read().permissionRule ?? 'allow-all';
    const kind = params?.toolCall?.kind ?? 'other';
    const allow = rule === 'allow-all' || READ_KINDS.has(kind);
    const opts = params?.options ?? [];
    const opt = opts.find((o) => String(o.kind).startsWith(allow ? 'allow_once' : 'reject_once'))
      ?? opts.find((o) => String(o.kind).startsWith(allow ? 'allow' : 'reject'));
    log.info?.(`[agy-acp] permission ${kind} -> ${allow ? 'allow' : 'reject'} (${rule})`);
    return { outcome: opt ? { outcome: 'selected', optionId: opt.optionId } : { outcome: 'cancelled' } };
  }

  let acp = null;
  const sessions = new Map(); // nimbalyst sessionId -> { acpId, preambleSent }
  async function getAcp(cwd) {
    if (!acp || acp.isDead()) { acp = createAcp({ cwd, log, onRequest }); sessions.clear(); }
    await acp.ready;
    return acp;
  }

  const methods = {
    async createSession({ sessionId, workspacePath }) {
      // Called every turn by the bridge; reuse the live agy session so the conversation continues.
      const a = await getAcp(workspacePath);
      if (sessions.has(sessionId)) return;
      const stored = sessionStore.read()[sessionId];
      if (stored) {
        try {
          // session/load replays history as session/update; no listener is registered, so it is dropped.
          await a.request('session/load', { sessionId: stored, cwd: workspacePath, mcpServers: [] });
          sessions.set(sessionId, { acpId: stored, preambleSent: true });
          return;
        } catch (e) { log.warn?.('[agy-acp] session/load failed, starting new', e?.message); }
      }
      const r = await a.request('session/new', { cwd: workspacePath, mcpServers: [] });
      sessions.set(sessionId, { acpId: r.sessionId, preambleSent: false });
      sessionStore.write({ ...sessionStore.read(), [sessionId]: r.sessionId });
    },

    async *sendMessage({ sessionId, message, workspacePath, systemPrompt, tools }, call) {
      await methods.createSession({ sessionId, workspacePath });
      const s = sessions.get(sessionId);
      const a = await getAcp(workspacePath);
      await logRaw(sessionId, 'inbound', { prompt: message }, { role: 'user' });

      const preamble = s.preambleSent ? '' : promptPreamble(systemPrompt, tools);
      s.preambleSent = true;
      const prompt = [];
      if (preamble) prompt.push({ type: 'resource', resource: { uri: 'nimbalyst://system-instructions', text: preamble, mimeType: 'text/plain' } });
      prompt.push({ type: 'text', text: message });

      const queue = []; let wake = null; let done = false; let error = null; let stopReason = null;
      const push = (x) => { queue.push(x); wake?.(); };
      const tools_ = new Map();
      let text = '', textBuf = '', thoughtBuf = '';
      const flush = () => {
        if (thoughtBuf.trim()) logRaw(sessionId, 'outbound', { type: 'assistant', message: { content: [{ type: 'thinking', thinking: thoughtBuf }] } }, { role: 'assistant' });
        if (textBuf.trim()) logRaw(sessionId, 'outbound', { type: 'assistant', message: { content: [{ type: 'text', text: textBuf }] } }, { role: 'assistant' });
        thoughtBuf = ''; textBuf = '';
      };
      const startTool = (u) => {
        const tc = { id: u.toolCallId, name: u.title || u.kind || 'tool', arguments: u.rawInput ?? {} };
        tools_.set(u.toolCallId, tc);
        flush();
        logRaw(sessionId, 'outbound', { type: 'assistant', message: { content: [{ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments }] } }, { role: 'assistant' });
        push({ type: 'tool_call', toolCall: tc });
        return tc;
      };
      a.listeners.set(s.acpId, (u) => {
        switch (u.sessionUpdate) {
          case 'agent_message_chunk': {
            const t = textOf(u.content); text += t; textBuf += t;
            if (t) push({ type: 'text', content: t });
            break;
          }
          case 'agent_thought_chunk': thoughtBuf += textOf(u.content); break;
          case 'tool_call': if (!tools_.has(u.toolCallId)) startTool(u); break;
          case 'tool_call_update': {
            const tc = tools_.get(u.toolCallId) ?? startTool(u);
            if (u.status !== 'completed' && u.status !== 'failed') break;
            const result = u.rawOutput ?? textOf(u.content ?? []);
            logRaw(sessionId, 'outbound', { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: tc.id, content: typeof result === 'string' ? result : JSON.stringify(result), is_error: u.status === 'failed' }] } }, { role: 'tool' });
            push({ type: 'tool_call', toolCall: { ...tc, result } });
            break;
          }
        }
      });
      const cancel = () => a.notify('session/cancel', { sessionId: s.acpId });
      call?.signal?.addEventListener('abort', cancel, { once: true });
      a.request('session/prompt', { sessionId: s.acpId, prompt })
        .then((r) => { stopReason = r?.stopReason; done = true; wake?.(); }, (e) => { error = e; done = true; wake?.(); });

      try {
        while (true) {
          if (queue.length) { yield queue.shift(); continue; }
          if (done) break;
          await new Promise((r) => { wake = r; }); wake = null;
        }
        flush();
        if (error) { yield { type: 'error', error: error.message }; return; }
        const final = text.trim() ? text : stopReason === 'cancelled' ? '(cancelled)' : '(no model response)';
        if (!text.trim()) await logRaw(sessionId, 'outbound', { type: 'assistant', message: { content: [{ type: 'text', text: final }] } }, { role: 'assistant' });
        yield { type: 'complete', content: final, isComplete: true };
      } finally {
        a.listeners.delete(s.acpId);
        call?.signal?.removeEventListener('abort', cancel);
      }
    },

    async abort({ sessionId }) {
      const s = sessions.get(sessionId);
      if (s && acp && !acp.isDead()) acp.notify('session/cancel', { sessionId: s.acpId });
    },

    async destroy({ sessionId }) { sessions.delete(sessionId); },
  };
  return { methods };
}

export default { activate };
