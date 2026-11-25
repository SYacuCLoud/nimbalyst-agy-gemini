// Quota/credits from agy's embedded language server (GetUserStatus). Its HTTPS port is only
// published in the `--cli_log_file` log, so read the newest port line there.
import https from 'node:https';
import { readFileSync } from 'node:fs';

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
/** `lowest` is the smallest remaining fraction among the Gemini group's buckets. */
export function summarize(status, quota) {
  const u = status?.userStatus ?? status ?? {};
  const plan = u.planStatus ?? {};
  const groups = (quota?.response?.groups ?? []).map((g) => ({
    title: g.displayName,
    models: String(g.description ?? '').replace(/^Models within this group:\s*/, ''),
    gemini: !/^(Claude|GPT)/i.test(g.displayName ?? ''), // agy's Orchestrator is in the Gemini group
    buckets: (g.buckets ?? []).map((b) => ({ window: b.window, remaining: b.remainingFraction ?? 0, resetTime: b.resetTime })), // proto JSON drops 0
  }));
  const gem = groups.filter((g) => g.gemini).flatMap((g) => g.buckets);
  return {
    plan: plan.planInfo?.planName,
    promptCredits: { available: plan.availablePromptCredits, monthly: plan.planInfo?.monthlyPromptCredits },
    flowCredits: { available: plan.availableFlowCredits, monthly: plan.planInfo?.monthlyFlowCredits },
    groups,
    lowest: gem.length ? Math.min(...gem.map((b) => b.remaining)) : null,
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
