// Text-only backend for the local Gemini web server (scripts/gemini-web/server.py, OpenAI-compatible, stateless).
// Model ids look like `antigravity-gemini:web-gemini-4-neon@high`; the server needs the whole history every call.
import { parseModelKey } from './models.js';

export const WEB_PREFIX = 'web-';
const BASE = process.env.GEMINI_WEB_URL || 'http://127.0.0.1:8091/v1';

export const isWebModel = (key) => !!parseModelKey(key).base?.startsWith(WEB_PREFIX);

/** One chat turn. `history` is mutated (user + assistant message appended on success). */
export async function webTurn({ history, message, model, signal, fetchImpl = fetch }) {
  const { base, effort } = parseModelKey(model);
  const messages = [...history, { role: 'user', content: message }];
  const res = await fetchImpl(`${BASE}/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    // shortcut: no `tools` sent, so this path is text-only; pass the host tool list here once the server's tool_call parsing is wired to the host's tool loop.
    body: JSON.stringify({ model: base.slice(WEB_PREFIX.length), messages, reasoning_effort: effort }),
  }).catch((e) => { throw new Error(`Gemini 웹 서버(${BASE})에 닿지 못했어요: ${e.message}`); });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini 웹 서버 오류 ${res.status}: ${body?.error?.message ?? ''}`);
  const text = body.choices?.[0]?.message?.content ?? '';
  history.push({ role: 'user', content: message }, { role: 'assistant', content: text });
  return { text, label: body.system_fingerprint };
}
