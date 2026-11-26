// Backend module: runs `agy acp` and maps ACP session/update to Nimbalyst StreamChunks + raw rows.
// Raw rows use the Claude Code shape because extension providers are read by ClaudeCodeRawParser.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative, isAbsolute, sep } from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
const execAsync = promisify(exec);
import { createAcp } from './acp.js';
import { applyModel } from './models.js';
import { readEndpoint, startProxy } from './mcpProxy.js';
import { ALLOWLIST } from './allowlist.js';
import { getUsage, withWeb } from './usage.js';
import { isWebModel, webLoop } from './web.js';

const READ_KINDS = new Set(['read', 'search', 'fetch', 'think']);
// Last sentence of buildDevAgentSystemPrompt (runtime/src/ai/prompt.ts); the session directive follows it.
const DEV_PROMPT_END = 'do not claim to be a different model than you are.';

// agy reports Windows paths as `/C:/...` in completed updates.
export const normPath = (p) => String(p).replace(/^\/([A-Za-z]:[\/])/, '$1');

/** Full-file diffs from a completed ACP edit -> Nimbalyst edit-history chunks (baseline, then result). */
export function editSnapshotChunks(toolUseId, content) {
  const diffs = (content ?? []).filter((c) => c?.type === 'diff' && c.path && typeof c.newText === 'string');
  if (!diffs.length) return [];
  return [
    { type: 'pre_edit_snapshot', preEditSnapshot: { toolUseId, authoritative: true, entries: diffs.map((d) => ({ path: normPath(d.path), content: d.oldText ?? '', kind: d.oldText == null ? 'add' : 'update' })) } },
    { type: 'post_edit_snapshot', postEditSnapshot: { toolUseId, entries: diffs.map((d) => ({ path: normPath(d.path), content: d.newText })) } },
  ];
}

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

const ALLOWED = Object.entries(ALLOWLIST).flatMap(([srv, ts]) => ts.map((t) => [srv, t])).sort((a, b) => b[1].length - a[1].length);
export function hostToolName(title) {
  const head = title.replace(/^Run /, '').split(/[\s[(]/)[0];
  const hit = head.startsWith('mcp_') && ALLOWED.find(([, t]) => head.endsWith('_' + t));
  return hit ? `mcp__${hit[0]}__${hit[1]}` : title;
}

// The host hands extension providers the raw documentContext; built-in providers turn it into this note themselves.
export function documentNote(dc) {
  if (!dc?.filePath) return '';
  const sel = typeof dc.textSelection === 'string' ? dc.textSelection : dc.textSelection?.text;
  return '<NIMBALYST_SYSTEM_MESSAGE>\nThe user is currently looking at this document. They are not necessarily asking about it; use judgement.\n'
    + `<ACTIVE_DOCUMENT>${dc.filePath}</ACTIVE_DOCUMENT>\n` + (sel ? `<SELECTED_TEXT>\n${sel}\n</SELECTED_TEXT>\n` : '') + '</NIMBALYST_SYSTEM_MESSAGE>\n\n';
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
  const webHistory = jsonFile(join(dataDir, 'web-history.json'), {}); // nimbalyst sessionId -> OpenAI messages (web models only)
  const sessions = new Map(); // nimbalyst sessionId -> { acpId, preambleSent, configOptions, notice }
  async function getAcp(cwd) {
    if (!acp || acp.isDead()) { acp = createAcp({ cwd, log, onRequest, logFile }); sessions.clear(); }
    await acp.ready;
    return acp;
  }

  // Nimbalyst tools via the allowlist proxy. The endpoint file is re-read at every session start
  // because its token changes per Nimbalyst launch; without it the session runs without Nimbalyst tools.
  let proxy = null, proxyKey = null;
  async function mcpServersFor(sessionId, workspacePath) {
    const ep = readEndpoint(dataDir);
    if (ep.error) { proxy?.close(); proxy = proxyKey = null; return { servers: [], notice: `님블 도구 없이 진행해요: ${ep.error}` }; }
    const key = `${ep.port}|${ep.token}`;
    if (proxyKey !== key) {
      proxy?.close();
      proxy = await startProxy({ upstreamBase: `http://127.0.0.1:${ep.port}`, token: ep.token, log });
      proxyKey = key;
    }
    return { servers: proxy.mcpServersFor(sessionId, workspacePath) };
  }

  // Backend tools. cancel_turn is also open to agents (send_prompt interrupt cannot stop agy turns); it exists because the host's stop button
  // never reaches extension providers (ProviderFactory.getProvider misses the extension-agent key).
  // Web model tools: the host's tool-loop tools (dev file/command tools, or meta-agent tools) plus the
  // same allowlisted Nimbalyst MCP tools agy gets, called in-process through the proxy.
  // The host's devToolExecutor has no run_command (its built-in Gemini provider runs it itself), so do the same.
  async function runCommand(cwd, command) {
    command = typeof command === 'string' ? command.trim() : '';
    if (!command) return 'Error: run_command requires a non-empty "command" string.';
    const { stdout = '', stderr = '', code = 0, killed } = await execAsync(command, { cwd, timeout: 120000, maxBuffer: 10 * 1024 * 1024, windowsHide: true })
      .catch((e) => e);
    if (killed) return `$ ${command}\n[command timed out after 120s]`;
    const body = [stdout && `stdout:\n${stdout}`, stderr && `stderr:\n${stderr}`].filter(Boolean).join('\n\n') || '(no output)';
    return `$ ${command}\nexit code: ${code}\n\n${body}`.slice(0, 48000);
  }

  const webMcpTools = new Map(); // sessionId -> OpenAI tool defs
  const sessionModels = new Map(); // sessionId -> model key from createSession
  async function webTools(sessionId, workspacePath, hostTools = []) {
    const hostNames = new Set(hostTools.map((t) => t.function?.name ?? t.name));
    const { notice } = await mcpServersFor(sessionId, workspacePath);
    if (notice) log.warn?.('[agy-acp] web tools:', notice);
    if (proxy && !webMcpTools.has(sessionId)) {
      const lists = await Promise.all(Object.keys(ALLOWLIST).map((srv) => proxy.call(sessionId, workspacePath, srv, 'tools/list', {})
        .then((r) => (r?.tools ?? []).map((t) => ({ type: 'function', function: { name: `mcp__${srv}__${t.name}`, description: t.description, parameters: t.inputSchema } })),
          (e) => { log.warn?.(`[agy-acp] web tools/list ${srv} failed`, e?.message); return []; })));
      webMcpTools.set(sessionId, lists.flat());
    }
    const runTool = async (name, args) => {
      const m = /^mcp__(.+?)__(.+)$/.exec(name);
      if (m && proxy) {
        const r = await proxy.call(sessionId, workspacePath, m[1], 'tools/call', { name: m[2], arguments: args });
        const out = (r?.content ?? []).map((c) => c.text ?? JSON.stringify(c)).join('\n');
        if (r?.isError) throw new Error(out);
        return out || '(completed)';
      }
      if (!hostNames.has(name)) throw new Error(`Unknown tool: ${name}`);
      if ((name === 'run_command' || name === 'write_file') && settings.read().permissionRule === 'read-only') throw new Error(`${name} is blocked by the read-only permission rule`);
      if (name === 'run_command') return runCommand(workspacePath, args.command);
      // Dev file tools only take workspace-relative paths; models often pass absolute ones.
      if (typeof args.path === 'string' && workspacePath) {
        const rel = relative(workspacePath, normPath(args.path).replace(/\//g, sep));
        if (isAbsolute(args.path) && !rel.startsWith('..') && !isAbsolute(rel)) args = { ...args, path: rel.split(sep).join('/') || '.' };
      }
      // Dev tools (read_file, run_command, ...) need only workspace-files; the rest are meta-agent tools.
      return hostTools.some((t) => t.function?.name === 'create_session')
        ? ctx.services.toolExecutor({ sessionId, workspacePath, name, args })
        : ctx.services.devToolExecutor({ name, args });
    };
    return { tools: [...hostTools, ...(webMcpTools.get(sessionId) ?? [])], runTool };
  }

  const obj = (properties = {}, required = []) => ({ type: 'object', properties, required });
  try {
    await ctx.services.registerMcpTools?.([
      { name: 'cancel_turn', description: 'Stop the running turn of an Antigravity (agy) session, like the stop button. Send queued prompts first with send_prompt; they start right after. No-op for sessions this extension does not run.', inputSchema: obj({ sessionId: { type: 'string' } }, ['sessionId']) },
      { name: 'get_settings', description: 'Extension settings.', panelOnly: true, inputSchema: obj() },
      { name: 'set_settings', description: 'Update extension settings.', panelOnly: true, inputSchema: obj({ permissionRule: { type: 'string', enum: ['allow-all', 'read-only'] } }) },
    ]);
  } catch (e) { log.warn?.('[agy-acp] registerMcpTools failed; stop button and settings will not work', e?.message); }

  const logFile = join(dataDir, 'agy-acp.log');
  async function refreshUsage() {
    const u = await withWeb(getUsage(logFile));
    // 배지는 가장 많이 쓴 Gemini 모델의 사용량(%)
    const pct = u.lowest == null ? null : Math.round((1 - u.lowest) * 100);
    await ctx.services.panels?.setGutterBadge('usage', pct, { tone: pct == null || pct <= 60 ? 'success' : pct <= 85 ? 'warning' : 'error' })
      .catch((e) => log.warn?.('[agy-acp] setGutterBadge failed', e?.message));
    return u;
  }

  const methods = {
    async createSession({ sessionId, workspacePath, model }) {
      // The bridge passes the session model here, not to sendMessage.
      if (model) sessionModels.set(sessionId, model);
      if (isWebModel(model)) return; // web model: no agy session
      // Called every turn by the bridge; reuse the live agy session so the conversation continues.
      const a = await getAcp(workspacePath);
      let s = sessions.get(sessionId);
      if (!s) {
        const { servers, notice } = await mcpServersFor(sessionId, workspacePath);
        const stored = sessionStore.read()[sessionId];
        if (stored) {
          try {
            // session/load replays history as session/update; no listener is registered, so it is dropped.
            const r = await a.request('session/load', { sessionId: stored, cwd: workspacePath, mcpServers: servers });
            s = { acpId: stored, preambleSent: true, configOptions: r?.configOptions, notice };
          } catch (e) { log.warn?.('[agy-acp] session/load failed, starting new', e?.message); }
        }
        if (!s) {
          const r = await a.request('session/new', { cwd: workspacePath, mcpServers: servers });
          s = { acpId: r.sessionId, preambleSent: false, configOptions: r.configOptions, notice };
          sessionStore.write({ ...sessionStore.read(), [sessionId]: r.sessionId });
        }
        sessions.set(sessionId, s);
      }
      if (model) s.applied = await applyModel(a.request, s.acpId, model, s, log);
    },

    async *sendMessage({ sessionId, message, documentContext, workspacePath, systemPrompt, tools, model }, call) {
      model ??= sessionModels.get(sessionId);
      if (isWebModel(model)) { // Gemini web server: no agy process; we run the host's tools ourselves
        await logRaw(sessionId, 'inbound', { prompt: message }, { role: 'user' });
        const all = webHistory.read();
        const messages = [...(all[sessionId] ?? [])];
        if (!messages.length && systemPrompt) messages.push({ role: 'system', content: systemPrompt });
        messages.push({ role: 'user', content: documentNote(documentContext) + message });
        let text = '';
        try {
          const { tools: wt, runTool } = await webTools(sessionId, workspacePath, tools);
          for await (const ev of webLoop({ messages, model, tools: wt, runTool, signal: call?.signal })) {
            if (ev.type === 'text') {
              text += (text ? '\n\n' : '') + ev.text;
              await logRaw(sessionId, 'outbound', { type: 'assistant', message: { content: [{ type: 'text', text: ev.text }] } }, { role: 'assistant', label: ev.label });
              yield { type: 'text', content: ev.text };
            } else if (ev.type === 'tool') {
              await logRaw(sessionId, 'outbound', { type: 'assistant', message: { content: [{ type: 'tool_use', id: ev.call.id, name: ev.call.name, input: ev.call.arguments }] } }, { role: 'assistant' });
              yield { type: 'tool_call', toolCall: ev.call };
            } else {
              await logRaw(sessionId, 'outbound', { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: ev.call.id, content: ev.result, is_error: ev.isError }] } }, { role: 'tool' });
              yield { type: 'tool_call', toolCall: { ...ev.call, result: ev.result } };
            }
          }
          all[sessionId] = messages; webHistory.write(all);
          yield { type: 'complete', content: text || '(no model response)', isComplete: true };
        } catch (e) { yield { type: 'error', error: e.message }; }
        return;
      }
      if (!sessions.has(sessionId)) await methods.createSession({ sessionId, workspacePath, model });
      const s = sessions.get(sessionId);
      const a = await getAcp(workspacePath);
      await logRaw(sessionId, 'inbound', { prompt: message }, { role: 'user' });

      const preamble = s.preambleSent ? '' : promptPreamble(systemPrompt, tools);
      s.preambleSent = true;
      const prompt = [];
      if (preamble) prompt.push({ type: 'resource', resource: { uri: 'nimbalyst://system-instructions', text: preamble, mimeType: 'text/plain' } });
      prompt.push({ type: 'text', text: documentNote(documentContext) + message });

      const queue = []; let wake = null; let done = false; let error = null; let stopReason = null;
      const push = (x) => { queue.push(x); wake?.(); };
      const tools_ = new Map();
      let text = '', textBuf = '', thoughtBuf = '';
      if (s.notice) { text = textBuf = `(${s.notice})

`; push({ type: 'text', content: text }); s.notice = null; }
      const flush = () => {
        if (thoughtBuf.trim()) logRaw(sessionId, 'outbound', { type: 'assistant', message: { content: [{ type: 'thinking', thinking: thoughtBuf }] } }, { role: 'assistant' });
        if (textBuf.trim()) logRaw(sessionId, 'outbound', { type: 'assistant', message: { content: [{ type: 'text', text: textBuf }] } }, { role: 'assistant' });
        thoughtBuf = ''; textBuf = '';
      };
      const startTool = (u) => {
        // agy titles MCP calls `mcp_<server>[_<hash>]_<tool> …`; the host's prompt widgets only match `mcp__<server>__<tool>`.
        const name = hostToolName(u.title || u.kind || 'tool');
        const tc = { id: u.toolCallId, name, arguments: u.rawInput ?? {} };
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
            // agy sends no output for successful MCP calls; the host treats an empty result on a question tool as unanswered.
            const result = u.rawOutput ?? (textOf(u.content ?? []) || `(${u.status})`);
            logRaw(sessionId, 'outbound', { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: tc.id, content: typeof result === 'string' ? result : JSON.stringify(result), is_error: u.status === 'failed' }] } }, { role: 'tool' });
            push({ type: 'tool_call', toolCall: { ...tc, result } });
            if (u.status === 'completed') for (const c of editSnapshotChunks(tc.id, u.content)) push(c);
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
        refreshUsage().catch((e) => log.debug?.('[agy-acp] usage refresh failed', e?.message));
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

    async cancel_turn({ sessionId }) { await methods.abort({ sessionId }); return { ok: true }; },
    async get_settings() { return { permissionRule: 'allow-all', ...settings.read() }; },
    async set_settings(patch) {
      const next = { ...settings.read() };
      if (['allow-all', 'read-only'].includes(patch?.permissionRule)) next.permissionRule = patch.permissionRule;
      settings.write(next);
      return next;
    },
  };
  return { methods };
}

export default { activate };
