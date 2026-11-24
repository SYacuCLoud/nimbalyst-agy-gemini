// Renderer half. Loaded from a blob URL with an import map, so only bare imports (react) resolve.
import { createElement as h, useEffect, useState } from 'react';

const EXT = 'agy-gemini';
// Provider id the host already maps to the Gemini icon (ProviderIcons.tsx), so no core change is needed.
const PROVIDER = 'antigravity-gemini';
// Same ids as manifest.json (the renderer bundle cannot import the manifest).
const MODEL_IDS = ["antigravity-gemini:gemini-4-neon@high", "antigravity-gemini:gemini-4-neon@medium", "antigravity-gemini:gemini-4-neon@low", "antigravity-gemini:gemini-4-carbon@high", "antigravity-gemini:gemini-4-carbon@medium", "antigravity-gemini:gemini-4-carbon@low", "antigravity-gemini:gemini-4-argon@high", "antigravity-gemini:gemini-4-argon@medium", "antigravity-gemini:gemini-4-argon@low", "antigravity-gemini:gemini-4-hydrogen@high", "antigravity-gemini:gemini-4-hydrogen@medium", "antigravity-gemini:gemini-4-hydrogen@low", "antigravity-gemini:gemini-3.8-flash@high", "antigravity-gemini:gemini-3.8-flash@medium", "antigravity-gemini:gemini-3.8-flash@low"];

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
  if (cur?.enabled && cur?.models && !added.length) return;
  await a.aiSaveSettings?.({ providerSettings: { [PROVIDER]: { ...(cur ?? {}), enabled: true, models: [...(cur?.models ?? []), ...added], offered: MODEL_IDS } } });
}

export async function deactivate() { offStateEvents?.(); offStateEvents = null; }

const pct = (f) => (f == null ? '-' : `${Math.round(f * 100)}%`);
const time = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-');
const muted = { color: 'var(--nim-text-muted)', margin: 0 };
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

function UsageView({ call }) {
  const [{ usage, error, loading }, setState] = useState({ loading: true });
  const load = () => {
    setState((s) => ({ ...s, loading: true }));
    call('get_usage').then((u) => setState({ usage: parse(u) }), (e) => setState({ error: e?.message ?? String(e) }));
  };
  useEffect(load, []);
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13, color: 'var(--nim-text)' } },
    h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
      h('strong', null, usage?.plan ? `Antigravity ${usage.plan}` : 'Gemini 사용량'),
      h('button', { type: 'button', onClick: load, disabled: loading }, loading ? '읽는 중…' : '새로 고침')),
    error && h('p', { style: muted }, error),
    usage && h('p', { style: muted }, `크레딧: 프롬프트 ${usage.promptCredits?.available ?? '-'} / ${usage.promptCredits?.monthly ?? '-'}, 플로 ${usage.flowCredits?.available ?? '-'} / ${usage.flowCredits?.monthly ?? '-'}`),
    usage && h('table', { style: { borderCollapse: 'collapse' } },
      h('thead', null, h('tr', null, ['모델', '사용량', '초기화'].map((t) => h('th', { key: t, style: { textAlign: 'left', paddingRight: 12, whiteSpace: 'nowrap' } }, t)))),
      h('tbody', null, usage.models.map((m) => h('tr', { key: m.label },
        h('td', { style: { paddingRight: 12 } }, m.label), h('td', { style: { paddingRight: 12, whiteSpace: 'nowrap', textAlign: 'right' } }, pct(1 - m.remaining)), h('td', { style: { whiteSpace: 'nowrap' } }, time(m.resetTime)))))),
    usage && h('p', { style: muted }, `읽은 시각 ${time(usage.updatedAt)}`));
}

function UsagePanel({ host }) {
  const call = (name, args) => host.callBackendTool(`${EXT}.${name}`, args);
  return h('div', { style: { padding: 12, overflow: 'auto', height: '100%' } }, h(UsageView, { call }));
}

function AgySettings({ callBackendTool }) {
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
    h(UsageView, { call }));
}

export const panels = { usage: { component: UsagePanel } };
export const settingsPanel = { AgySettings };
