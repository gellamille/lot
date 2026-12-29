// No external requests or secret values in output. The history mode requires
// a full, trusted git checkout. It never evaluates files from older commits.
import { mkdirSync, copyFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const root=fileURLToPath(new URL('../',import.meta.url));
process.chdir(root);
const text=(name)=>readFileSync(name,'utf8');
const errors=new Set();
const ignored=new Set(['node_modules','.next','.git','.vercel','.cache','.turbo','coverage','dist','build','outputs','output','.gradle','DerivedData','.codex-npm-cache','.temp']);
function walk(path='.') {
  const files=[];
  for(const entry of readdirSync(path,{withFileTypes:true})){
    if(ignored.has(entry.name)||entry.isSymbolicLink())continue;
    const name=join(path,entry.name);
    if(entry.isDirectory())files.push(...walk(name));
    else if(entry.isFile())files.push(name);
  }
  return files;
}
const secretPatterns=[
  /-----BEGIN (?:OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----/,
  /\b(?:sb_secret_[a-zA-Z0-9_-]{20,}|gh[pousr]_[a-zA-Z0-9]{32,}|github_pat_[a-zA-Z0-9_]{40,}|sk-(?:proj-|svcacct-)?[a-zA-Z0-9_-]{30,}|sk_live_[a-zA-Z0-9]{16,}|re_[A-Za-z0-9]{8}_[A-Za-z0-9]{18,}|AKIA[A-Z0-9]{16})\b/,
  /(?:postgres(?:ql)?|rediss?|mysql):\/\/[^\s:/'"]+:[^\s$<>:'"@]{10,}@(?!localhost\b|127\.0\.0\.1|[\w.-]+\.example\b)[A-Za-z0-9.-]+/i,
  /(?:^|\s|["'])(?:DATABASE_PASSWORD|SUPABASE_SERVICE_ROLE_KEY|AI_GATEWAY_API_KEY|RESEND_API_KEY|CRON_SECRET|TELEGRAM_BOT_TOKEN|OPENAI_API_KEY)\s*["']?[ \t]*[:=][ \t]*["']?[A-Za-z0-9_.-]{24,}/m
];
const code=/\.(?:[cm]?[jt]sx?|py|rb|sh|kt|kts|swift|properties|plist|json|jsonc|xml|md|sql|txt|env|example|toml|pem|key|html?|ya?ml|conf|gradle|pbxproj|xcconfig|css|prisma)$/i;
const localEnv=/(^|\/)\.env(?:$|\.(?!example$|sample$|template$))/;
function suspect(s){
  if(secretPatterns.some(re=>re.test(s)))return true;
  for(const m of s.matchAll(/\beyJ[\w-]{8,}\.([\w-]{8,})\.[\w-]{12,}/g)){
    try { if(JSON.parse(Buffer.from(m[1],'base64url').toString('utf8')).role==='service_role')return true; } catch { /* not a JWT */ }
  }
  return false;
}
assert.ok(suspect('sb_'+'secret_'+'x'.repeat(30)));
assert.ok(!suspect('sb_'+'publishable_'+'x'.repeat(30)));
for(const name of Object.keys(process.env)){
  if(/^NEXT_PUBLIC_.*(?:SERVICE_ROLE|SECRET|PRIVATE_KEY|DATABASE_URL|ACCESS_TOKEN|PASSWORD|AI_GATEWAY_API_KEY|OPENAI_API_KEY)/i.test(name)
     &&process.env[name])errors.add('privileged public environment variable: '+name);
}
const files=walk();
let checked=0;
for(const name of files){
  if(localEnv.test(name)){
    if(process.env.VERCEL==='1'||process.env.GITHUB_ACTIONS==='true')errors.add('unexpected env file: '+name);
    continue;
  }
  if(!code.test(name)&&!/(^|\/)\.(?:npmrc|netrc)$/.test(name))continue;
  const source=text(name);
  if(suspect(source))errors.add('credential review: '+name);
  if(/\.[cm]?[jt]sx?$/.test(name)&&/^\s*["']use client["']/m.test(source)&&
      /process\.env\.(?:DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY|AI_GATEWAY_API_KEY|RESEND_API_KEY|OPENAI_API_KEY|CRON_SECRET)\b/.test(source))errors.add('client secret reference: '+name);
  checked++;
}
if(process.argv.includes('--history')){
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:128*1024*1024});
  assert.equal(git('rev-parse','--is-shallow-repository').trim(),'false','full clone required');
  const seen=new Set();
  for(const line of git('rev-list','--objects','--all').split('\n')){
    const split=line.indexOf(' ');
    if(split<0)continue;
    const id=line.slice(0,split),name=line.slice(split+1);
    if(localEnv.test(name))errors.add('historical env file: '+id.slice(0,12));
    if(seen.has(id)||(!code.test(name)&&!localEnv.test(name)&&!/(^|\/)\.(?:npmrc|netrc)$/.test(name)))continue;
    if(git('cat-file','-t',id).trim()!=='blob')continue;
    seen.add(id);
    if(suspect(git('cat-file','blob',id)))errors.add('historical credential review: '+id.slice(0,12));
  }
  console.log('History blobs checked:',seen.size);
}
if(errors.size)throw Error([...errors].join('\n'));
console.log('Source and environment checks passed:',checked,'files');
const page=text('index.html');
assert.ok(/SUPABASE_PUBLISHABLE_KEY\s*=\s*["']sb_publishable_/.test(page));
assert.ok(!/SUPABASE_SERVICE_ROLE_KEY|sb_secret_/.test(page));
assert.match(text('gellamille_lot_v5_migration.sql'),/alter table public\.partners enable row level security/i);

// Only the five files referenced by the installed web app are public.
if (process.argv.includes('--build')) {
  const assets=['index.html','manifest.json','sw.js','icon-192.png','icon-512.png'];
  mkdirSync('dist',{recursive:true});
  for (const asset of assets) copyFileSync(asset,join('dist',asset));
  assert.deepEqual(readdirSync('dist').sort(),[...assets].sort());
  for (const asset of assets) assert.ok(readFileSync(asset).equals(readFileSync(join('dist',asset))));
}
