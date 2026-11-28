// Unit tests, no network or agy: node test/unit.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseModelKey, clampEffort, applyModel } from '../dist/models.js';
import { compactTool } from '../dist/allowlist.js';
import { parseMcpBody, readEndpoint, startProxy } from '../dist/mcpProxy.js';

// models
assert.deepEqual(parseModelKey('antigravity-gemini:gemini-4-neon@high'), { base: 'gemini-4-neon', effort: 'high' });
assert.deepEqual(parseModelKey('gemini-3.8-flash@LOW'), { base: 'gemini-3.8-flash', effort: 'low' });
assert.deepEqual(parseModelKey('antigravity-gemini:default'), { base: undefined, effort: undefined });
assert.deepEqual(parseModelKey('antigravity-gemini:gpt-oss-120b-medium'), { base: 'gpt-oss-120b-medium', effort: undefined });
assert.equal(clampEffort('xhigh', ['low', 'medium', 'high']), 'high');
assert.equal(clampEffort('medium', ['low', 'high']), 'low');
assert.equal(clampEffort('high', []), undefined);
{
  const calls = [];
  const sel = (id, cur, vals) => ({ id, type: 'select', currentValue: cur, options: vals.map((value) => ({ value })) });
  const state = { configOptions: [sel('model', 'gemini-4-neon', ['gemini-4-neon', 'gemini-3.8-flash']), sel('thought_level', 'high', ['low', 'medium', 'high', 'xhigh'])] };
  const request = async (m, p) => {
    calls.push(p);
    // after switching to flash, xhigh disappears
    if (p.configId === 'model') return { configOptions: [sel('model', p.value, ['gemini-4-neon', 'gemini-3.8-flash']), sel('thought_level', 'high', ['low', 'medium', 'high'])] };
    return {};
  };
  assert.deepEqual(await applyModel(request, 's', 'antigravity-gemini:gemini-3.8-flash@xhigh', state), { model: 'gemini-3.8-flash', thought_level: 'high' });
  assert.deepEqual(calls, [{ sessionId: 's', configId: 'model', value: 'gemini-3.8-flash' }]); // high already current
}

// compact
const pfui = compactTool({
  name: 'PromptForUserInput',
  description: 'Ask the user for structured input via a composable widget with typed fields; the answer payload is keyed by field id. The "fields" argument is an ARRAY OF OBJECTS ({ type, id, label, ... }), never an array of strings — per-type required properties are documented on the field schema.\n\nField types: multiSelect.',
  inputSchema: { type: 'object', required: ['fields'], properties: { fields: { type: 'array', description: 'long', items: { type: 'object', properties: { type: { type: 'string', enum: ['a', 'b'], description: 'x' }, description: { type: 'string', description: 'y' } } } } } },
});
assert.match(pfui.description, /^Ask the user .* ARRAY OF OBJECTS/);
assert.ok(!/Field types/.test(pfui.description));
assert.equal(compactTool({ name: 'a2ui-panel_show', description: 'Show UI. Example: [..].', inputSchema: {} }).description, 'Show UI. Example: [..].');
assert.deepEqual(pfui.inputSchema, { type: 'object', required: ['fields'], properties: { fields: { type: 'array', items: { type: 'object', properties: { type: { type: 'string', enum: ['a', 'b'] }, description: { type: 'string' } } } } } });
assert.equal(compactTool({ name: 'x', description: 'One. Two.', inputSchema: {} }).description, 'One.');

// SSE body parse
assert.deepEqual(parseMcpBody('event: message\ndata: {"id":1,"result":{}}\n\n', 'text/event-stream'), [{ id: 1, result: {} }]);

// endpoint file
const dir = mkdtempSync(join(tmpdir(), 'agy-unit-'));
const deep = join(dir, 'extension-data', 'agy');
process.env.APPDATA = join(dir, 'none');
assert.match(readEndpoint(deep).error, /없어요/);
writeFileSync(join(dir, 'mcp-endpoint.json'), JSON.stringify({ pid: process.pid, port: 1, token: 't', schemaVersion: 9 }));
assert.match(readEndpoint(deep).error, /schemaVersion 9/);
writeFileSync(join(dir, 'mcp-endpoint.json'), JSON.stringify({ pid: process.pid, port: 1, token: 't' }));
assert.deepEqual(readEndpoint(deep), { port: 1, token: 't' });

// proxy against a fake upstream (SSE responses, checks auth + query)
const seen = [];
const up = createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const m = JSON.parse(b);
  seen.push({ url: req.url, auth: req.headers.authorization, method: m.method });
  if (m.id == null) { res.writeHead(202).end(); return; }
  const result = m.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'up' } }
    : m.method === 'tools/list' ? { tools: [{ name: 'notify_user', description: 'Send a notification. More text.', inputSchema: { type: 'object', properties: { body: { type: 'string', description: 'd' } } } }, { name: 'secret_tool', description: 'no', inputSchema: {} }] }
    : { content: [{ type: 'text', text: `called ${m.params.name}` }] };
  res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'up-1' }).end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n\n`);
});
await new Promise((r) => up.listen(0, '127.0.0.1', r));
const proxy = await startProxy({ upstreamBase: `http://127.0.0.1:${up.address().port}`, token: 'tok' });
const host = proxy.mcpServersFor('sess-1', 'C:\\ws').find((s) => s.name === 'nimbalyst-host');
const rpc = async (method, params) => (await (await fetch(host.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }) })).json());
assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion, '2025-06-18');
const tools = (await rpc('tools/list', {})).result.tools;
assert.deepEqual(tools.map((t) => t.name), ['notify_user']);
assert.equal(tools[0].description, 'Send a notification.');
assert.equal(tools[0].inputSchema.properties.body.description, undefined);
assert.equal((await rpc('tools/call', { name: 'notify_user', arguments: {} })).result.content[0].text, 'called notify_user');
assert.equal((await rpc('tools/call', { name: 'secret_tool', arguments: {} })).error.code, -32601);
assert.ok(seen.every((s) => s.auth === 'Bearer tok'));
assert.ok(seen.some((s) => s.url === '/mcp/host?workspacePath=C%3A%5Cws&sessionId=sess-1&hostExcludeSettings=1'));
assert.equal((await fetch(host.url.replace(/\/[0-9a-f]{32}\//, '/wrong/'), { method: 'POST', body: '{}' })).status, 404);
proxy.close(); up.close();
console.log('unit OK');

// usage
const { portFromLog, summarize } = await import('../dist/usage.js');
assert.equal(portFromLog('x Language server listening on random port at 1111 for HTTPS\ny Language server listening on random port at 2222 for HTTPS'), 2222);
assert.equal(portFromLog('nothing'), null);
const u = summarize({ userStatus: { planStatus: { planInfo: { planName: 'Pro', monthlyPromptCredits: 50000 }, availablePromptCredits: 500 } } },
  { response: { groups: [
    { displayName: 'Gemini Models', description: 'Models within this group: Gemini 4 Neon, Orchestrator (Neon)', buckets: [{ window: 'weekly', remainingFraction: 0.3, resetTime: 'r' }, { window: '5h' }] },
    { displayName: 'Claude and GPT models', buckets: [{ window: 'weekly', remainingFraction: 1 }] }] } });
assert.equal(u.plan, 'Pro'); assert.equal(u.lowest, 0); assert.equal(u.groups.length, 2);
assert.equal(u.groups[0].models, 'Gemini 4 Neon, Orchestrator (Neon)'); assert.equal(u.groups[1].gemini, false);
assert.deepEqual(u.promptCredits, { available: 500, monthly: 50000 });
// gutter badge uses Gemini's 5h bucket even when weekly usage is higher; falls back to weekly if 5h is absent
assert.equal(summarize({}, { response: { groups: [{ displayName: 'Gemini Models', buckets: [{ window: 'weekly', remainingFraction: 0.66 }, { window: '5h', remainingFraction: 0.75 }] }] } }).lowest, 0.75);
assert.equal(summarize({}, { response: { groups: [{ displayName: 'Gemini Models', buckets: [{ window: 'weekly', remainingFraction: 0.66 }] }] } }).lowest, 0.66);
const { keepLower } = await import('../dist/usage.js');
const grp = (remaining, resetTime) => ({ groups: [{ title: 'G', buckets: [{ window: 'weekly', remaining, resetTime }] }] });
const b0 = (x) => x.groups[0].buckets[0];
assert.equal(b0(keepLower(grp(0.02, '2026-11-30T00:00:00Z'), grp(1, '2026-12-03T00:00:00Z'), Date.parse('2026-11-26T00:00:00Z'))).remaining, 0.02); // blank answer
assert.equal(b0(keepLower(grp(0.02, '2026-11-30T00:00:00Z'), grp(1, '2026-12-07T00:00:00Z'), Date.parse('2026-12-01T00:00:00Z'))).remaining, 1); // window reset
assert.equal(b0(keepLower(grp(0.5, '2026-11-30T00:00:00Z'), grp(0.4, 'x'), Date.parse('2026-11-26T00:00:00Z'))).remaining, 0.4); // real use
assert.equal(b0(keepLower(grp(0.02, '2026-11-30T00:00:00Z'), grp(0.992, '2026-12-03T00:00:00Z'), Date.parse('2026-11-27T00:00:00Z'))).remaining, 0.992); // early reset, already used
assert.equal(b0(keepLower(null, grp(1, 'x'))).remaining, 1);
console.log('usage unit OK');

// edit snapshots
const { editSnapshotChunks, normPath } = await import('../dist/agent.js');
assert.equal(normPath('/C:/a/b.txt'), 'C:/a/b.txt');
assert.equal(normPath('C:\a\b.txt'), 'C:\a\b.txt');
const [pre, post] = editSnapshotChunks('t1', [{ type: 'diff', path: '/C:/x/new.txt', newText: 'hello' }, { type: 'diff', path: '/C:/x/a.txt', oldText: 'a', newText: 'b' }]);
assert.deepEqual(pre.preEditSnapshot.entries, [{ path: 'C:/x/new.txt', content: '', kind: 'add' }, { path: 'C:/x/a.txt', content: 'a', kind: 'update' }]);
assert.deepEqual(post.postEditSnapshot.entries, [{ path: 'C:/x/new.txt', content: 'hello' }, { path: 'C:/x/a.txt', content: 'b' }]);
assert.deepEqual(editSnapshotChunks('t2', [{ type: 'content' }]), []);
console.log('snapshot unit OK');

// agy tool titles -> host mcp__ names (prompt widgets match on these)
{
  const { hostToolName } = await import('../dist/agent.js');
  assert.equal(hostToolName('Run mcp_nimbalyst_PromptForUserInput [{"id":"ok"}]'), 'mcp__nimbalyst__PromptForUserInput');
  assert.equal(hostToolName('mcp_nimbalyst_5184d493_PromptForUserInput'), 'mcp__nimbalyst__PromptForUserInput');
  assert.equal(hostToolName('mcp_nimbalyst_host_get_session_status'), 'mcp__nimbalyst-host__get_session_status');
  assert.equal(hostToolName('Read a.txt'), 'Read a.txt');
}

// document context note
{
  const { documentNote } = await import('../dist/agent.js');
  assert.equal(documentNote(undefined), '');
  assert.match(documentNote({ filePath: 'C:/w/a.md', textSelection: { text: 'sel' } }), /<ACTIVE_DOCUMENT>C:\/w\/a\.md<\/ACTIVE_DOCUMENT>\n<SELECTED_TEXT>\nsel\n/);
}
console.log('agent unit OK');

// agy rejects tool names over 64 chars: mcp_<server>_<8-char hash>_<tool>
{
  const { ALLOWLIST } = await import('../dist/allowlist.js');
  for (const [srv, ts] of Object.entries(ALLOWLIST)) for (const t of ts) assert.ok(`mcp_${srv}_12345678_${t}`.length <= 64, `${srv}/${t} too long for agy`);
}
console.log('allowlist name length OK');
