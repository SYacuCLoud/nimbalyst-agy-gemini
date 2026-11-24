// Renderer half. Loaded from a blob URL with an import map, so only bare imports (react) resolve.
import { createElement as h, useEffect, useState } from 'react';

const EXT = 'agy-gemini';
// Provider id the host already maps to the Gemini icon (ProviderIcons.tsx), so no core change is needed.
const PROVIDER = 'antigravity-gemini';
// Every model agy offers: [agy model value, display name, has thought_level]. manifest.json lists only the checked ones.
const FAMILIES = [
  ['gemini-4-neon', 'Gemini 4 Neon', 1], ['gemini-4-carbon', 'Gemini 4 Carbon', 1], ['gemini-4-argon', 'Gemini 4 Argon', 1],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', 1], ['gemini-3.8-flash', 'Gemini 3.8 Flash', 1],
  ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', 0], ['gemini-pro-orchestrator', 'Orchestrator (Carbon)', 0],
  ['gemini-pro-orchestrator-argon', 'Orchestrator (Argon)', 0],
  ['claude-opus-5-5', 'Claude Opus 5.5', 1], ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 1],
  ['gpt-oss-120b-medium', 'GPT-OSS 120B (Medium)', 0],
];
export const CATALOG = FAMILIES.flatMap(([v, n, t]) => (t
  ? ['High', 'Medium', 'Low'].map((e) => ({ id: `${PROVIDER}:${v}@${e.toLowerCase()}`, name: `${n} (${e})` }))
  : [{ id: `${PROVIDER}:${v}`, name: n }]));
const MODEL_IDS = CATALOG.map((m) => m.id);

/** Manifest `models` for the checked ids, in catalog order; the first one is the provider default. */
export const manifestModels = (selected) =>
  CATALOG.filter((m) => selected.includes(m.id)).map((m, i) => (i ? m : { ...m, default: true }));

// The host's model picker lists every manifest model and ignores providerSettings.models for extension providers.
// So rewrite manifest.json to the checked models; extensions:list-installed re-reads it and re-registers the provider.
async function syncManifest(selected) {
  const a = api();
  const self = (await a.invoke('extensions:list-installed')).find((e) => e.id === EXT);
  if (!self) return;
  const file = `${self.path}/manifest.json`;
  const man = JSON.parse(await a.invoke('extensions:read-file', file)); // raw file, not the host's scrubbed copy
  const prov = man.contributions.aiAgentProviders.find((p) => p.id === PROVIDER);
  const models = manifestModels(selected);
  if (JSON.stringify(prov.models) === JSON.stringify(models)) return;
  prov.models = models;
  await a.invoke('extensions:write-file', file, JSON.stringify(man, null, 2) + '\n');
  await a.invoke('extensions:list-installed');
}

const api = () => globalThis.window?.electronAPI;
const callTool = (name, args = {}, workspacePath) =>
  api().invoke('extensions:ai-call-backend-tool', { toolName: `${EXT}.${name}`, args, workspacePath, callerExtensionId: EXT });

let offStateEvents = null;

export async function activate() {
  const a = api();
  if (!a) return;
  // The host's stop button never reaches extension providers, so forward every interrupt to the backend.
  // cancel_turn is a no-op for sessions this extension does not run.
  offStateEvents = a.on?.('ai-session-state:event', (ev) => {
    if (ev?.type !== 'session:interrupted' || !ev.sessionId) return;
    callTool('cancel_turn', { sessionId: ev.sessionId }, ev.workspacePath).catch(() => {});
  });
  // Turn the provider on once so it shows in the model picker (user opt-out wins).
  // Models added in a later version are switched on once; `offered` keeps ones the user turned off from coming back.
  const cur = (await a.aiGetSettings?.())?.providerSettings?.[PROVIDER];
  if (cur?.enabled === false) return;
  const added = MODEL_IDS.filter((id) => !(cur?.offered ?? []).includes(id));
  const models = [...(cur?.models ?? []), ...added];
  if (!(cur?.enabled && cur?.models && !added.length)) {
    await a.aiSaveSettings?.({ providerSettings: { [PROVIDER]: { ...(cur ?? {}), enabled: true, models, offered: MODEL_IDS } } });
  }
  await syncManifest(models).catch((e) => console.warn('[agy-gemini] manifest sync failed', e));
}

export async function deactivate() { offStateEvents?.(); offStateEvents = null; }

const muted = { color: 'var(--nim-text-muted)', margin: 0 };
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
// Same thresholds as the gutter badge in agent.js.
const toneVar = (used) => `var(--nim-${used <= 60 ? 'success' : used <= 85 ? 'warning' : 'error'})`;
function resetsIn(iso) {
  if (!iso) return null;
  const min = Math.max(0, Math.round((new Date(iso) - Date.now()) / 60000));
  const d = Math.floor(min / 1440), hr = Math.floor((min % 1440) / 60), m = min % 60;
  return `${d ? `${d}일 ${hr}시간` : hr ? `${hr}시간 ${m}분` : `${m}분`} 뒤 초기화`;
}
const ago = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? '방금 읽음' : `${m}분 전에 읽음`; };
const section = { padding: '12px 16px', borderBottom: '1px solid var(--nim-border)', display: 'flex', flexDirection: 'column', gap: 6 };

function Meter({ title, sub, used, foot }) {
  const c = toneVar(used);
  return h('div', { style: section },
    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' } },
      h('div', null, h('div', { style: { fontWeight: 600 } }, title), sub && h('div', { style: { ...muted, fontSize: 12 } }, sub)),
      h('div', { style: { textAlign: 'right' } },
        h('div', { style: { color: c, fontWeight: 700, fontSize: 18 } }, `${used}%`),
        h('div', { style: { color: c, fontSize: 11 } }, '사용'))),
    h('div', { role: 'progressbar', 'aria-valuenow': used, 'aria-valuemin': 0, 'aria-valuemax': 100, style: { height: 6, borderRadius: 3, background: 'var(--nim-bg-tertiary)', overflow: 'hidden' } },
      h('div', { style: { width: `${Math.min(100, used)}%`, height: '100%', background: c, borderRadius: 3 } })),
    foot && h('div', { style: { ...muted, fontSize: 12 } }, foot));
}

// agy keeps one shared quota for Gemini and one for every other model, so show one meter per pool.
function groups(models) {
  // Same split as summarize() in usage.js: Claude/GPT are the other pool, the rest (incl. Orchestrator) is Gemini.
  const other = (m) => /^(Claude|GPT)/i.test(m.label);
  const pools = [['Gemini', models.filter((m) => !other(m))], ['그 외 모델', models.filter(other)]];
  return pools.filter(([, ms]) => ms.length).map(([title, ms]) => {
    const worst = ms.reduce((x, y) => (y.remaining < x.remaining ? y : x));
    return { title, sub: [...new Set(ms.map((m) => m.label.replace(/\s*\(.*\)$/, '')))].join(', '), used: Math.round((1 - worst.remaining) * 100), foot: resetsIn(worst.resetTime) };
  });
}

const creditsUsed = (c) => (c?.monthly ? Math.round((1 - (c.available ?? 0) / c.monthly) * 100) : null);

function UsageView({ call }) {
  const [{ usage, error, loading }, setState] = useState({ loading: true });
  const load = () => {
    setState((s) => ({ ...s, loading: true }));
    call('get_usage').then((u) => setState({ usage: parse(u) }), (e) => setState({ error: e?.message ?? String(e) }));
  };
  useEffect(load, []);
  const credits = usage && [['프롬프트 크레딧', usage.promptCredits], ['플로 크레딧', usage.flowCredits]]
    .filter(([, c]) => creditsUsed(c) != null)
    .map(([t, c]) => h(Meter, { key: t, title: t, sub: `${c.available} / ${c.monthly} 남음`, used: creditsUsed(c) }));
  return h('div', { style: { display: 'flex', flexDirection: 'column', fontSize: 13, color: 'var(--nim-text)' } },
    h('div', { style: { ...section, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' } },
      h('strong', { style: { fontSize: 15 } }, usage?.plan ? `Antigravity ${usage.plan}` : 'Gemini 사용량'),
      h('button', { type: 'button', onClick: load, disabled: loading, title: '새로 고침', 'aria-label': '새로 고침',
        style: { background: 'none', border: 'none', color: 'var(--nim-text-muted)', cursor: 'pointer', fontSize: 16 } }, loading ? '…' : '↻')),
    error && h('p', { style: { ...muted, padding: '12px 16px' } }, error),
    // Grid so the meters sit side by side in the wide bottom panel and stack in the narrow settings page.
    usage && h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' } },
      groups(usage.models).map((g) => h(Meter, { key: g.title, ...g })), credits),
    usage && h('p', { style: { ...muted, fontSize: 12, padding: '10px 16px' } }, ago(usage.updatedAt)));
}

function UsagePanel({ host }) {
  const call = (name, args) => host.callBackendTool(`${EXT}.${name}`, args);
  return h('div', { style: { overflow: 'auto', height: '100%' } }, h(UsageView, { call }));
}

const EFFORT_SUFFIX = /\s*\((High|Medium|Low)\)$/;

// Checked models show in the chat model picker; the host passes these props to extension settings panels.
function ModelPicker({ config, onModelToggle }) {
  if (!onModelToggle) return null;
  const on = new Set(config?.models ?? []);
  // onModelToggle saves providerSettings (keeps the checks); syncManifest makes the picker follow them.
  const set = (ids, value) => {
    const next = new Set(on);
    for (const id of ids) if (on.has(id) !== value) { onModelToggle(id, value); value ? next.add(id) : next.delete(id); }
    syncManifest([...next]).catch((e) => console.warn('[agy-gemini] manifest sync failed', e));
  };
  const families = new Map();
  for (const m of CATALOG) {
    const f = m.name.replace(EFFORT_SUFFIX, '');
    families.set(f, [...(families.get(f) ?? []), m]);
  }
  const box = (m) => h('label', { key: m.id, style: { display: 'inline-flex', gap: 4, alignItems: 'center', marginRight: 12 } },
    h('input', { type: 'checkbox', checked: on.has(m.id), onChange: (e) => set([m.id], e.target.checked) }),
    m.name.match(EFFORT_SUFFIX)?.[1] ?? '보이기');
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
    h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline' } },
      h('span', { style: { flex: 1 } }, '모델 선택 창에 보일 모델'),
      h('button', { type: 'button', onClick: () => set(MODEL_IDS, true) }, '모두 켜기'),
      h('button', { type: 'button', onClick: () => set(MODEL_IDS, false) }, '모두 끄기')),
    [...families].map(([f, ms]) => h('div', { key: f, style: { display: 'flex' } },
      h('span', { style: { width: 180 } }, f), h('span', null, ms.map(box)))),
    h('span', { style: muted }, '체크를 끈 모델은 대화창의 모델 선택 창에 나오지 않아요.'));
}

function AgySettings({ callBackendTool, ...props }) {
  const call = (name, args) => (callBackendTool ? callBackendTool(`${EXT}.${name}`, args) : callTool(name, args));
  const [rule, setRule] = useState(null);
  useEffect(() => { call('get_settings').then((s) => setRule(parse(s).permissionRule), () => setRule('allow-all')); }, []);
  const change = (e) => { const v = e.target.value; setRule(v); call('set_settings', { permissionRule: v }).catch(() => {}); };
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 16, fontSize: 14, color: 'var(--nim-text)' } },
    h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
      h('span', null, '도구 실행 권한'),
      h('select', { value: rule ?? 'allow-all', onChange: change, disabled: rule == null },
        h('option', { value: 'allow-all' }, '모두 허용'),
        h('option', { value: 'read-only' }, '읽기만 허용 (파일 수정, 명령 실행은 거절)')),
      h('span', { style: muted }, 'agy 가 권한을 물을 때 이 규칙대로 답해요. 님블의 권한 창은 뜨지 않아요.')),
    h(ModelPicker, props),
    h(UsageView, { call }));
}

export const panels = { usage: { component: UsagePanel } };
export const settingsPanel = { AgySettings };
