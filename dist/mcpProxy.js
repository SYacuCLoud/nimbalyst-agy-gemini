// Loopback MCP proxy: agy talks streamable HTTP (JSON responses) to us; we talk to Nimbalyst's MCP
// servers with the per-launch bearer token, expose only the allowlisted tools, and compact their schemas.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ALLOWLIST, compactTool } from './allowlist.js';

const KNOWN_SCHEMA_VERSIONS = [undefined, 1];
const SERVER_PATHS = { 'nimbalyst': '/mcp/core', 'nimbalyst-host': '/mcp/host', 'nimbalyst-trackers': '/mcp/trackers', 'nimbalyst-situational': '/mcp/situational', 'session-tools': '/mcp/ext/session-tools', 'nimbalyst-agy-gemini': '/mcp/ext/agy-gemini' };

/** Find <userData>/mcp-endpoint.json by walking up from the backend dataDir (which lives under userData). */
export function readEndpoint(startDir) {
  const candidates = [];
  for (let d = startDir; d && dirname(d) !== d; d = dirname(d)) candidates.push(join(d, 'mcp-endpoint.json'));
  if (process.env.APPDATA) candidates.push(join(process.env.APPDATA, '@nimbalyst', 'electron', 'mcp-endpoint.json'));
  const file = candidates.find(existsSync);
  if (!file) return { error: 'mcp-endpoint.json 이 없어요' };
  let d;
  try { d = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return { error: `mcp-endpoint.json 을 읽지 못했어요 (${e.message})` }; }
  if (!KNOWN_SCHEMA_VERSIONS.includes(d.schemaVersion)) return { error: `mcp-endpoint.json 의 schemaVersion ${d.schemaVersion} 을 모르는 버전이에요` };
  if (!d.port || !d.token) return { error: 'mcp-endpoint.json 에 port 나 token 이 없어요' };
  try { if (d.pid) process.kill(d.pid, 0); } catch { return { error: `mcp-endpoint.json 의 pid ${d.pid} 가 살아 있지 않아요` }; }
  return { port: d.port, token: d.token };
}

/** Parse a JSON or SSE (`data:` lines) MCP response body into JSON-RPC messages. */
export function parseMcpBody(text, contentType) {
  if (!String(contentType).includes('text/event-stream')) return text.trim() ? [JSON.parse(text)] : [];
  return text.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean).map((l) => JSON.parse(l));
}

/** Minimal streamable-HTTP MCP client for one upstream server. */
function upstream(url, token) {
  let sid = null, seq = 0, ready = null;
  async function post(msg) {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` };
    if (sid) headers['mcp-session-id'] = sid;
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(msg) });
    sid = res.headers.get('mcp-session-id') ?? sid;
    const text = await res.text();
    if (!res.ok) throw new Error(`upstream ${res.status}: ${text.slice(0, 200)}`);
    return msg.id == null ? null : parseMcpBody(text, res.headers.get('content-type')).find((m) => m.id === msg.id);
  }
  async function request(method, params) {
    if (method !== 'initialize') await (ready ??= init());
    const r = await post({ jsonrpc: '2.0', id: ++seq, method, params });
    if (r?.error) throw Object.assign(new Error(r.error.message), { rpc: r.error });
    return r?.result;
  }
  async function init() {
    await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'agy-gemini-proxy', version: '0.1' } });
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }
  return { request };
}

/** startProxy({ upstreamBase: 'http://127.0.0.1:<port>', token }) -> { mcpServersFor(sessionId, workspacePath), close() } */
export async function startProxy({ upstreamBase, token, log, allowlist = ALLOWLIST }) {
  const secret = randomBytes(16).toString('hex');
  const clients = new Map(); // `${sessionId}|${server}|${workspacePath}` -> upstream
  const client = (sessionId, server, workspacePath) => {
    const key = `${sessionId}|${server}|${workspacePath}`;
    if (!clients.has(key)) {
      const q = `?workspacePath=${encodeURIComponent(workspacePath)}&sessionId=${encodeURIComponent(sessionId)}${server === 'nimbalyst-host' ? '&hostExcludeSettings=1' : ''}`;
      clients.set(key, upstream(`${upstreamBase}${SERVER_PATHS[server]}${q}`, token));
    }
    return clients.get(key);
  };

  async function handle(msg, ctx) {
    const allowed = new Set(allowlist[ctx.server] ?? []);
    switch (msg.method) {
      case 'initialize':
        return { protocolVersion: msg.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: ctx.server, version: '0.1' } };
      case 'ping': return {};
      case 'tools/list': {
        const r = await client(ctx.sessionId, ctx.server, ctx.workspacePath).request('tools/list', {});
        return { tools: (r?.tools ?? []).filter((t) => allowed.has(t.name)).map(compactTool) };
      }
      case 'tools/call':
        if (!allowed.has(msg.params?.name)) throw Object.assign(new Error(`Tool not allowed: ${msg.params?.name}`), { code: -32601 });
        return client(ctx.sessionId, ctx.server, ctx.workspacePath).request('tools/call', msg.params);
      default:
        throw Object.assign(new Error(`Method not found: ${msg.method}`), { code: -32601 });
    }
  }

  const server = createServer(async (req, res) => {
    // Path: /<secret>/<b64url sessionId>/<b64url workspacePath>/<server>
    const [, sec, sidB64, wsB64, name] = (req.url || '').split('?')[0].split('/');
    if (sec !== secret || !SERVER_PATHS[name]) { res.writeHead(404).end(); return; }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const ctx = { sessionId: Buffer.from(sidB64, 'base64url').toString(), workspacePath: Buffer.from(wsB64, 'base64url').toString(), server: name };
    let body = '';
    for await (const c of req) body += c;
    let msgs;
    try { msgs = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
    const batch = Array.isArray(msgs);
    const out = [];
    for (const m of batch ? msgs : [msgs]) {
      if (m.id == null) continue; // notifications
      try { out.push({ jsonrpc: '2.0', id: m.id, result: await handle(m, ctx) }); }
      catch (e) { log?.warn?.('[agy-proxy]', m.method, e.message); out.push({ jsonrpc: '2.0', id: m.id, error: e.rpc ?? { code: e.code ?? -32603, message: e.message } }); }
    }
    if (!out.length) { res.writeHead(202).end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(batch ? out : out[0]));
  });
  server.requestTimeout = 0; // interactive tools (PromptForUserInput) block until the user answers
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const b64 = (s) => Buffer.from(s).toString('base64url');
  return {
    mcpServersFor(sessionId, workspacePath) {
      return Object.keys(allowlist).map((name) => ({ type: 'http', name, url: `http://127.0.0.1:${port}/${secret}/${b64(sessionId)}/${b64(workspacePath)}/${name}`, headers: [] }));
    },
    /** In-process MCP call with the same allowlist and compaction (used by the web model's tool loop). */
    call(sessionId, workspacePath, serverName, method, params) { return handle({ method, params }, { sessionId, workspacePath, server: serverName }); },
    close() { server.close(); },
  };
}
