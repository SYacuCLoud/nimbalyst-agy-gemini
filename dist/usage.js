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

/** Shape the GetUserStatus response; `lowest` is the smallest remaining fraction among Gemini models. */
export function summarize(status) {
  const u = status?.userStatus ?? status ?? {};
  const plan = u.planStatus ?? {};
  const models = (u.cascadeModelConfigData?.clientModelConfigs ?? [])
    .filter((m) => m.quotaInfo)
    .map((m) => ({ label: m.label, remaining: m.quotaInfo.remainingFraction ?? 0, resetTime: m.quotaInfo.resetTime }));
  // Everything except Claude/GPT draws on the Gemini pool (agy's Orchestrator is Gemini too).
  const gemini = models.filter((m) => !/^(Claude|GPT)/i.test(m.label));
  return {
    plan: plan.planInfo?.planName,
    promptCredits: { available: plan.availablePromptCredits, monthly: plan.planInfo?.monthlyPromptCredits },
    flowCredits: { available: plan.availableFlowCredits, monthly: plan.planInfo?.monthlyFlowCredits },
    models,
    lowest: gemini.length ? Math.min(...gemini.map((m) => m.remaining)) : null,
    updatedAt: new Date().toISOString(),
  };
}

export async function getUsage(logFile) {
  let port;
  try { port = portFromLog(readFileSync(logFile, 'utf8')); } catch { port = null; }
  if (!port) throw new Error('agy 언어 서버 포트를 아직 몰라요. Gemini (agy) 세션을 한 번 쓰면 보여요.');
  return summarize(await rpc(port, 'GetUserStatus'));
}
