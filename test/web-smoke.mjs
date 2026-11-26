// Needs the Gemini web server on 8091: node test/web-smoke.mjs  (checks history carry-over and the web path)
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { activate } from '../dist/agent.js';
const rows=[]; const dataDir=mkdtempSync(join(tmpdir(),'w-'));
const { methods } = await activate({ runtimeContext:{dataDir,logger:{info(){},warn:console.warn,debug(){}}}, services:{logRaw:async(...a)=>{rows.push(a[2]);return{id:0}}} });
const model='antigravity-gemini:web-gemini-4-neon@low';
for (const q of ['내 비밀 단어는 BANANA 야. 기억해.','내 비밀 단어가 뭐였지? 한 단어로.']) {
  for await (const c of methods.sendMessage({sessionId:'s',workspacePath:'.',message:q,model},{})) console.log(c.type, String(c.content??c.error).slice(0,80));
}
console.log(rows.at(-1).slice(0,200)); process.exit(0);
