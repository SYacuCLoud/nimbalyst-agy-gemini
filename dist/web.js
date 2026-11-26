// Text-only backend for the local Gemini web server (scripts/gemini-web/server.py, OpenAI-compatible).
// Model ids look like `antigravity-gemini:web-gemini-4-neon@high`; we send the whole history, the server continues the web chat.
// No tools on purpose: three trials on 2026-11-26 failed. The web app refused, reached for its own Drive tool,
// or said it had no tools right after using one.
import { parseModelKey } from './models.js';

export const WEB_PREFIX = 'web-';
export const BASE = process.env.GEMINI_WEB_URL || 'http://127.0.0.1:8091/v1';

// Replaces the host system prompt, which describes tools this path cannot run.
export const WEB_SYSTEM = 'You have no tools: you cannot read, write or run anything. Work only from the text in this conversation '
  + 'and give the result as your reply. If the task needs files or commands you were not given, '
  + 'say exactly what is missing instead of pretending to have done it.';

export const isWebModel = (key) => !!parseModelKey(key).base?.startsWith(WEB_PREFIX);

/** One chat turn. `history` is replaced with the sent messages plus the reply on success. */
export async function webTurn({ history, message, model, signal, fetchImpl = fetch }) {
  const { base, effort } = parseModelKey(model);
  const messages = [...(history.length ? history : [{ role: 'system', content: WEB_SYSTEM }]), { role: 'user', content: message }];
  const res = await fetchImpl(`${BASE}/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ model: base.slice(WEB_PREFIX.length), messages, reasoning_effort: effort }),
  }).catch((e) => { throw new Error(`Gemini 웹 서버(${BASE})에 닿지 못했어요: ${e.message}`); });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini 웹 서버 오류 ${res.status}: ${body?.error?.message ?? ''}`);
  const text = body.choices?.[0]?.message?.content ?? '';
  history.splice(0, history.length, ...messages, { role: 'assistant', content: text });
  return { text, label: body.system_fingerprint };
}
