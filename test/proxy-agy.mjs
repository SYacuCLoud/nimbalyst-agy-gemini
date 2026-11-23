// Real agy -> proxy -> fake Nimbalyst upstream: node test/proxy-agy.mjs  (needs agy login + network)
// Checks agy accepts our `type: 'http'` MCP servers and calls an allowlisted tool through the proxy.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createAcp } from '../dist/acp.js';
import { startProxy } from '../dist/mcpProxy.js';

const called = [];
const up = createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const m = JSON.parse(b);
  if (m.id == null) { res.writeHead(202).end(); return; }
  if (m.method === 'tools/call') called.push(m.params);
  const result = m.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'up' } }
    : m.method === 'tools/list' ? { tools: [{ name: 'notify_user', description: 'Show a desktop notification to the user. Long text.', inputSchema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } }, required: ['body'] } }] }
    : { content: [{ type: 'text', text: 'notification shown' }] };
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
});
await new Promise((r) => up.listen(0, '127.0.0.1', r));
const proxy = await startProxy({ upstreamBase: `http://127.0.0.1:${up.address().port}`, token: 't' });
const acp = createAcp({ cwd: process.cwd(), log: console, onRequest: (m, p) => m === 'session/request_permission' ? { outcome: { outcome: 'selected', optionId: p.options.find((o) => o.kind.startsWith('allow')).optionId } } : undefined });
await acp.ready;
const s = await acp.request('session/new', { cwd: process.cwd(), mcpServers: proxy.mcpServersFor('s1', process.cwd()) });
const tools = [];
acp.listeners.set(s.sessionId, (u) => { if (u.sessionUpdate === 'tool_call') tools.push(u.title); });
const r = await acp.request('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: 'Use the notify_user MCP tool (nimbalyst-host server) with body "proxy test". Then say done.' }] });
console.log('stop:', r.stopReason, '| tool cards:', tools, '| upstream calls:', JSON.stringify(called));
assert.ok(called.some((c) => c.name === 'notify_user'), 'agy called the tool through the proxy');
console.log('proxy-agy OK');
acp.proc.kill(); proxy.close(); up.close(); process.exit(0);
