// node test/web-loop.mjs — webLoop with a fake server: one tool call, then a final answer.
import assert from 'node:assert';
import { webLoop } from '../dist/web.js';
const replies = [
  { content: '', tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: '{"path":"AGENTS.md"}' } }] },
  { content: '첫 줄은 # AGENTS.md 예요.' },
];
const sent = [];
const fetchImpl = async (_u, o) => { sent.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ choices: [{ message: replies[sent.length - 1] }] }) }; };
const messages = [{ role: 'user', content: 'q' }];
const evs = [];
for await (const e of webLoop({ messages, model: 'antigravity-gemini:web-gemini-4-neon@low', tools: [{ type: 'function', function: { name: 'read_file' } }],
  runTool: async (n, a) => `${n}:${a.path}`, fetchImpl })) evs.push(e);
assert.deepStrictEqual(evs.map((e) => e.type), ['tool', 'result', 'text']);
assert.strictEqual(evs[1].result, 'read_file:AGENTS.md');
assert.strictEqual(sent[1].messages.at(-1).role, 'tool');
assert.strictEqual(sent[0].tools.length, 1);
assert.strictEqual(messages.length, 4);
console.log('web-loop ok');
