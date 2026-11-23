// Smoke test against the real agy: node test/smoke.mjs  (needs agy login + network, ~2 min)
// Checks: preamble split, text+tool rows, thinking rows, cancel, resume via session/load in a fresh backend.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activate, promptPreamble } from '../dist/agent.js';

assert.equal(promptPreamble('x do not claim to be a different model than you are.\n\nDIRECTIVE', []), 'DIRECTIVE');
assert.equal(promptPreamble('PERSONA', [{ type: 'function', function: { name: 'create_session' } }]), 'PERSONA');
assert.equal(promptPreamble('unknown prompt', []), '');

const dataDir = mkdtempSync(join(tmpdir(), 'agy-smoke-'));
const cwd = process.argv[2] || process.cwd();
async function backend() {
  const rows = [];
  const { methods } = await activate({ runtimeContext: { dataDir, logger: { info() {}, warn: console.warn, debug() {} } }, services: { logRaw: async (...a) => { rows.push(JSON.parse(a[2])); return { id: 0 }; } } });
  return { methods, rows };
}
async function turn(methods, message, signal) {
  const chunks = [];
  for await (const c of methods.sendMessage({ sessionId: 's1', workspacePath: cwd, message }, { signal })) chunks.push(c);
  return chunks;
}

let b = await backend();
let chunks = await turn(b.methods, 'Read package.json in this folder with your file tool and tell me the "name" field only. Remember the word BANANA.');
assert.ok(chunks.some((c) => c.type === 'tool_call'), 'tool chunk');
assert.ok(b.rows.some((r) => r.message?.content?.[0]?.type === 'tool_use'), 'tool_use row');
assert.ok(b.rows.some((r) => r.message?.content?.[0]?.type === 'tool_result'), 'tool_result row');
console.log('turn1:', chunks.at(-1).content, '| thinking rows:', b.rows.filter((r) => r.message?.content?.[0]?.type === 'thinking').length);

const ac = new AbortController();
setTimeout(() => ac.abort(), 4000);
const t0 = Date.now();
chunks = await turn(b.methods, 'Count slowly from 1 to 300, one number per line, and search the web for each number.', ac.signal);
console.log('cancel: ended after', Date.now() - t0, 'ms ->', String(chunks.at(-1)?.content).slice(0, 60));
assert.ok(Date.now() - t0 < 30000, 'cancel stops the turn');

b = await backend(); // fresh backend + agy process: must resume via session/load
chunks = await turn(b.methods, 'What word did I ask you to remember? One word.');
console.log('resume:', chunks.at(-1).content);
assert.match(chunks.at(-1).content, /banana/i);
console.log('OK');
process.exit(0);
