// Model ids look like `antigravity-gemini:gemini-4-neon@high`; agy takes `model` and `thought_level` config options.
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh'];

export function parseModelKey(key) {
  const id = String(key ?? '').replace(/^antigravity-gemini:/, '');
  const [base, effort] = id.split('@');
  return { base: base && base !== 'default' ? base : undefined, effort: effort?.toLowerCase() };
}

/** Requested effort if allowed, else the nearest lower allowed one, else the lowest allowed. */
export function clampEffort(wanted, allowed) {
  if (!wanted || !allowed?.length) return undefined;
  if (allowed.includes(wanted)) return wanted;
  for (let i = EFFORT_ORDER.indexOf(wanted) - 1; i >= 0; i--) if (allowed.includes(EFFORT_ORDER[i])) return EFFORT_ORDER[i];
  return allowed[0];
}

const selectValues = (opt) => (opt?.options ?? []).map((o) => o.value);

/** Apply model + effort to an ACP session. `state.configOptions` is kept current. Returns what was set. */
export async function applyModel(request, sessionId, modelKey, state, log) {
  const { base, effort } = parseModelKey(modelKey);
  const find = (id) => state.configOptions?.find((o) => o.id === id);
  const set = async (configId, value) => {
    const r = await request('session/set_config_option', { sessionId, configId, value });
    if (Array.isArray(r?.configOptions)) state.configOptions = r.configOptions;
  };
  const out = {};
  try {
    const m = find('model');
    if (base && m && selectValues(m).includes(base)) {
      if (m.currentValue !== base) await set('model', base);
      out.model = base;
    }
    const t = find('thought_level');
    const level = clampEffort(effort, selectValues(t));
    if (level) {
      if (t.currentValue !== level) await set('thought_level', level);
      out.thought_level = level;
    }
  } catch (e) { log?.warn?.('[agy-acp] set_config_option failed', e?.message); }
  return out;
}
