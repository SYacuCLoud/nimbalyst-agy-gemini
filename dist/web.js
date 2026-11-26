// Backend for the local Gemini web server (scripts/gemini-web/server.py, OpenAI-compatible, stateless).
// Model ids look like `antigravity-gemini:web-gemini-4-neon@high`; the server needs the whole history every call.
// The server turns `tools` into a prompt section and ```tool_call blocks back into `tool_calls`; we run the tools.
import { parseModelKey } from './models.js';

export const WEB_PREFIX = 'web-';
export const BASE = process.env.GEMINI_WEB_URL || 'http://127.0.0.1:8091/v1';
const MAX_ROUNDS = 25;

export const isWebModel = (key) => !!parseModelKey(key).base?.startsWith(WEB_PREFIX);

/** One request. Returns the assistant message ({ content, tool_calls? }) and the server's model label. */
export async function webChat({ messages, model, tools, signal, fetchImpl = fetch }) {
  const { base, effort } = parseModelKey(model);
  const res = await fetchImpl(`${BASE}/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ model: base.slice(WEB_PREFIX.length), messages, reasoning_effort: effort, ...(tools?.length ? { tools } : {}) }),
  }).catch((e) => { throw new Error(`Gemini 웹 서버(${BASE})에 닿지 못했어요: ${e.message}`); });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini 웹 서버 오류 ${res.status}: ${body?.error?.message ?? ''}`);
  return { message: body.choices?.[0]?.message ?? { content: '' }, label: body.system_fingerprint };
}

/**
 * Tool loop over `messages` (mutated: assistant, tool results appended). Yields
 * { type: 'text', text, label } | { type: 'tool', call: { id, name, arguments } } | { type: 'result', call, result, isError }.
 * `runTool(name, args)` returns a string or throws.
 */
export async function* webLoop({ messages, model, tools, runTool, signal, fetchImpl }) {
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const { message, label } = await webChat({ messages, model, tools, signal, fetchImpl });
    const calls = message.tool_calls ?? [];
    messages.push({ role: 'assistant', content: message.content ?? '', ...(calls.length ? { tool_calls: calls } : {}) });
    if (message.content) yield { type: 'text', text: message.content, label };
    if (!calls.length) return;
    for (const tc of calls) {
      if (signal?.aborted) throw new Error('cancelled');
      let args = {};
      try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { /* model wrote bad JSON; tool reports missing args */ }
      const call = { id: tc.id, name: tc.function?.name, arguments: args };
      yield { type: 'tool', call };
      let result, isError = false;
      try { result = String(await runTool(call.name, args) ?? ''); } catch (e) { result = `Error: ${e.message}`; isError = true; }
      yield { type: 'result', call, result, isError };
      messages.push({ role: 'tool', tool_call_id: tc.id, name: call.name, content: result });
    }
  }
  yield { type: 'text', text: `(도구를 ${MAX_ROUNDS}번 불러서 멈췄어요)` };
}
