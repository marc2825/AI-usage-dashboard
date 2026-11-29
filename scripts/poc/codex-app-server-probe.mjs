// PoC: probe `codex app-server` JSON-RPC (initialize -> account/read -> account/rateLimits/read).
// Usage: node scripts/poc/codex-app-server-probe.mjs <path-to-codex> <CODEX_HOME>
// Prints raw responses. Does not read auth.json; authentication is handled by codex itself.
import { spawn } from 'node:child_process';
const bin = process.argv[2];
const env = { ...process.env, CODEX_HOME: process.argv[3] };
const p = spawn(bin, ['-s','read-only','-a','never','app-server'], { env, stdio: ['pipe','pipe','pipe'] });
let buf=''; const pending=new Map(); let id=0;
p.stdout.on('data', d=>{ buf+=d; let i; while((i=buf.indexOf('\n'))>=0){ const line=buf.slice(0,i); buf=buf.slice(i+1); if(!line.trim()) continue; const m=JSON.parse(line); if(m.id!=null && pending.has(m.id)){ pending.get(m.id)(m); pending.delete(m.id);} else console.log('NOTIF', line.slice(0,300)); } });
p.stderr.on('data', d=>process.stderr.write('[stderr] '+String(d).slice(0,300)));
const req=(method, params)=>new Promise(r=>{ const i=++id; pending.set(i,r); p.stdin.write(JSON.stringify({id:i, method, params})+'\n'); });
const t=setTimeout(()=>{console.log('TIMEOUT'); p.kill(); process.exit(2)}, 20000);
console.log('init:', JSON.stringify(await req('initialize', {clientInfo:{name:'aiusage-probe', version:'0.0.1'}})).slice(0,400));
p.stdin.write(JSON.stringify({method:'initialized'})+'\n');
console.log('account/read:', JSON.stringify(await req('account/read', {refreshToken:false})));
console.log('rateLimits:', JSON.stringify(await req('account/rateLimits/read', {excludeResetCreditDetails:true})).slice(0,600));
clearTimeout(t); p.stdin.end(); p.kill();
