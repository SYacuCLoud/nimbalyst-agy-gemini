// Quota/credits from agy's embedded language server (GetUserStatus). Its HTTPS port is only
// published in the `--cli_log_file` log, so read the newest port line there.
import https from 'node:https';
import { readFileSync, writeFileSync, openSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createAcp } from './acp.js';

export function portFromLog(text) {
  const m = [...String(text).matchAll(/Language server listening on random port at (\d+) for HTTPS\b/g)].pop();
  return m ? Number(m[1]) : null;
}

function rpc(port, method) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port, method: 'POST', path: `/exa.language_server_pb.LanguageServerService/${method}`,
      rejectUnauthorized: false, // self-signed loopback cert
      headers: { 'Content-Type': 'application/json' }, timeout: 15000,
    }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => res.statusCode === 200 ? resolve(JSON.parse(b)) : reject(new Error(`${method} ${res.statusCode}`)));
    });
    req.on('timeout', () => req.destroy(new Error(`${method} timed out`)));
    req.on('error', reject);
    req.end('{}');
  });
}

// GetUserStatus has plan/credits but only a stale weekly fraction per model; the live weekly and
// 5-hour buckets (what `agy` /usage shows) come from RetrieveUserQuotaSummary.
/** Remaining fraction for the gutter badge: Gemini's 5-hour bucket (falls back to any Gemini bucket if missing). */
function badgeRemaining(groups) {
  const gem = (groups ?? []).filter((g) => g.gemini).flatMap((g) => g.buckets);
  const short = gem.filter((b) => b.window === '5h');
  const pool = short.length ? short : gem;
  return pool.length ? Math.min(...pool.map((b) => b.remaining)) : null;
}

/** `lowest` is the remaining fraction for the gutter badge (Gemini 5-hour bucket). */
export function summarize(status, quota) {
  const u = status?.userStatus ?? status ?? {};
  const plan = u.planStatus ?? {};
  const groups = (quota?.response?.groups ?? []).map((g) => ({
    title: g.displayName,
    models: String(g.description ?? '').replace(/^Models within this group:\s*/, ''),
    gemini: !/^(Claude|GPT)/i.test(g.displayName ?? ''), // agy's Orchestrator is in the Gemini group
    buckets: (g.buckets ?? []).map((b) => ({ window: b.window, remaining: b.remainingFraction ?? 0, resetTime: b.resetTime })), // proto JSON drops 0
  }));
  return {
    plan: plan.planInfo?.planName,
    promptCredits: { available: plan.availablePromptCredits, monthly: plan.planInfo?.monthlyPromptCredits },
    flowCredits: { available: plan.availableFlowCredits, monthly: plan.planInfo?.monthlyFlowCredits },
    groups,
    lowest: badgeRemaining(groups),
    updatedAt: new Date().toISOString(),
  };
}

export async function getUsage(logFile) {
  let port;
  try { port = portFromLog(readFileSync(logFile, 'utf8')); } catch { port = null; }
  if (!port) throw new Error('agy 언어 서버 포트를 아직 몰라요. Gemini (agy) 세션을 한 번 쓰면 보여요.');
  const [status, quota] = await Promise.all([rpc(port, 'GetUserStatus'), rpc(port, 'RetrieveUserQuotaSummary')]);
  return summarize(status, quota);
}

// About half of agy's language servers get a blank Gemini quota from the backend (100% left, windows
// starting now) and keep it for their lifetime. Only an untouched 1 before the previous reset time is
// that blank answer; any other rise is a real early reset (seen 2026-11-27: 0.02 -> 0.992), so take it.
export function keepLower(prev, next, now = Date.now()) {
  const old = new Map((prev?.groups ?? []).flatMap((g) => g.buckets.map((b) => [`${g.title}|${b.window}`, b])));
  return { ...next, groups: next.groups.map((g) => ({ ...g, buckets: g.buckets.map((b) => {
    const p = old.get(`${g.title}|${b.window}`);
    return p && Date.parse(p.resetTime) > now && p.remaining < b.remaining && b.remaining >= 1 ? p : b;
  }) })) };
}

export async function freshUsage({ dataDir, cwd, log }) {
  const last = join(dataDir, 'usage-last.json');
  let prev = null;
  try { prev = JSON.parse(readFileSync(last, 'utf8')); } catch { /* first run */ }
  const u = keepLower(prev, await agyUsage({ dataDir, cwd, log }));
  u.lowest = badgeRemaining(u.groups);
  try { writeFileSync(last, JSON.stringify(u)); } catch { /* best effort */ }
  return u;
}

// A throwaway agy, not the provider's long-running one, so a blank answer does not stick for hours.
async function agyUsage({ dataDir, cwd, log }) {
  const logFile = join(dataDir, 'agy-usage.log');
  const acp = createAcp({ cwd, log, logFile });
  try {
    await acp.ready;
    // agy boots its language server on the first session/new, not on initialize.
    await acp.request('session/new', { cwd, mcpServers: [] });
    for (let i = 0; ; i++) {
      try { return await getUsage(logFile); } catch (e) { if (i >= 10) throw e; }
      await new Promise((r) => setTimeout(r, 1000)); // port line can land just after initialize
    }
  } finally { acp.proc.kill(); }
}

// The server lives in a Nimbalyst Runs target, which does not start with Nimbalyst, so start it here when it is down.
const WEB_SERVER = 'C:/_PLM/scripts/gemini-web/server.py';
let lastStart = 0;
export function startWebServer(now = Date.now()) {
  if (now - lastStart < 120000) return false; // server needs a few seconds to listen; don't stack starts
  lastStart = now;
  try {
    const log = openSync(join(process.env.LOCALAPPDATA || '.', 'gemini-web', 'server.log'), 'a');
    // pythonw: python.exe would open its own console window, since detached uv has none to hand down
    const p = spawn('uv', ['run', '--python', '3.13', '--no-project', 'pythonw', '-I', WEB_SERVER, '--port', '8091'],
      { detached: true, windowsHide: true, stdio: ['ignore', log, log] });
    p.on('error', () => {}); // uv missing: stay without web group
    p.unref();
    return true;
  } catch { return false; }
}

// Gemini web app (Pro subscription) quota from the local web server's GET /v1/usage (RPC qpEbW).
export async function webGroups(base = process.env.GEMINI_WEB_URL || 'http://127.0.0.1:8091/v1') {
  try {
    const r = await fetch(`${base}/usage`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return [];
    const { quotas = [] } = await r.json();
    return quotas.filter((q) => typeof q.usedPercent === 'number').map((q) => ({
      title: `Gemini 웹 앱 (${q.id})`, label: 'Gemini 웹 앱', models: `웹 앱 Pro 한도: ${q.remaining}/${q.total} 남음`, gemini: false, web: true,
      buckets: [{ window: 'web', remaining: 1 - q.usedPercent / 100, resetTime: q.resetAt ? new Date(q.resetAt * 1000).toISOString() : undefined }],
    }));
  } catch (e) {
    if (e?.cause?.code === 'ECONNREFUSED' && !process.env.GEMINI_WEB_URL) startWebServer();
    return []; // web server not running yet: no web group this round
  }
}

/** agy usage (may fail when no agy is reachable) plus the web app group. */
export async function withWeb(agyUsage) {
  const [agy, web] = await Promise.all([agyUsage.then((u) => u, (e) => ({ error: e.message })), webGroups()]);
  if (agy.error && !web.length) throw new Error(agy.error);
  return { lowest: null, updatedAt: new Date().toISOString(), ...agy, groups: [...(agy.groups ?? []), ...web] };
}
