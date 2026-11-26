// Usage-only backend module. The provider module (agent.js) starts lazily on the first agy turn,
// but this one starts with the workspace, so the gutter badge has a number right after launch.
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { freshUsage, withWeb } from './usage.js';

export async function activate(ctx) {
  const rc = ctx.runtimeContext ?? {};
  const log = rc.logger ?? console;
  const dataDir = rc.dataDir || join(rc.extensionPath || '.', '.data');
  mkdirSync(dataDir, { recursive: true });

  const fetchUsage = () => freshUsage({ dataDir, cwd: rc.workspacePath || dataDir, log });

  // The panel shows `last` at once, then the fresh value; one fetch at a time so a click during the launch fetch shares it.
  let last = null, inflight = null;
  const refresh = () => (inflight ??= doRefresh().finally(() => { inflight = null; }));
  async function doRefresh() {
    const u = last = await withWeb(fetchUsage());
    const pct = u.lowest == null ? null : Math.round((1 - u.lowest) * 100); // same badge as agent.js
    await ctx.services.panels?.setGutterBadge('usage', pct, { tone: pct == null || pct <= 60 ? 'success' : pct <= 85 ? 'warning' : 'error' })
      .catch((e) => log.warn?.('[agy-usage] setGutterBadge failed', e?.message));
    return u;
  }

  try {
    await ctx.services.registerMcpTools?.([{ name: 'get_usage', description: 'Gemini quota and credits.', panelOnly: true, inputSchema: { type: 'object', properties: {} } },
      { name: 'get_cached_usage', description: 'Last fetched Gemini quota, or null.', panelOnly: true, inputSchema: { type: 'object', properties: {} } }]);
  } catch (e) { log.warn?.('[agy-usage] registerMcpTools failed', e?.message); }

  refresh().catch((e) => log.warn?.('[agy-usage] usage at launch failed', e?.message));
  return { methods: { get_usage: refresh, get_cached_usage: async () => last } };
}

export default { activate };
