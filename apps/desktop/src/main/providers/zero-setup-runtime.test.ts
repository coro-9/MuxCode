import { officialCodexConfig } from './codex-config.fixture.js';
import {it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,copyFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {privateRuntimeOptions,assertCodexPrivateCompatibility} from './private-runtime.js';
import {verifyBundledFiles} from './bundled-runtime.js';
import {StdioPeer} from './rpc.js';
import {CodexProvider} from './codex.js';
import {RuntimeRegistry,CODEX_ARGS} from './runtime-registry.js';
import {FixturePeer,flush} from './fixtures.js';
const runFile=promisify(execFile);

const temporary=():string=>mkdtempSync(join(tmpdir(),'mux-zero-setup-'));
const hash=(value:string):string=>createHash('sha256').update(value).digest('hex');
it('private child homes override all external auth/config/cache and PATH inputs without changing the parent',()=>{
  const root=temporary(),external=join(root,'external');mkdirSync(external);writeFileSync(join(external,'auth.json'),'external canary');
  const source={...process.env,CODEX_HOME:external,CODEX_SQLITE_HOME:external,COPILOT_HOME:external,COPILOT_CACHE_HOME:external,COPILOT_SKILLS_DIRS:external,GITHUB_TOKEN:'synthetic-token',COPILOT_GITHUB_TOKEN:'synthetic-token',OPENAI_API_KEY:'synthetic-key',NODE_OPTIONS:'--inspect',PATH:external,PSModulePath:external},before=JSON.stringify(source);
  try{const a=privateRuntimeOptions(join(root,'mux'),'codex',undefined,source),b=privateRuntimeOptions(join(root,'mux'),'copilot',undefined,source);assert.notEqual(a.home,external);assert.notEqual(a.home,b.home);assert.equal(a.env.CODEX_HOME,a.home);assert.equal(a.env.CODEX_SQLITE_HOME,a.home);assert.equal(b.env.COPILOT_HOME,b.home);assert.ok(b.env.COPILOT_CACHE_HOME?.startsWith(join(root,'mux')));for(const env of[a.env,b.env]){assert.equal(env.GITHUB_TOKEN,undefined);assert.equal(env.COPILOT_GITHUB_TOKEN,undefined);assert.equal(env.OPENAI_API_KEY,undefined);assert.equal(env.NODE_OPTIONS,undefined);assert.equal(env.COPILOT_SKILLS_DIRS,undefined);assert.equal(env.PSModulePath,undefined);assert.ok(!env.PATH?.includes(external));}const shell=join(root,'bundle','pwsh.exe');assert.equal(privateRuntimeOptions(join(root,'mux'),'copilot',shell,source).env.PSModulePath,join(root,'bundle','Modules'));assert.equal(JSON.stringify(source),before);assert.equal(readFileSync(join(external,'auth.json'),'utf8'),'external canary');}
  finally{rmSync(root,{recursive:true,force:true});}
});
it('global executable metadata is ignored and external selection cannot regain execution authority',async()=>{
  const root=temporary(),path=join(root,'external','codex.exe');mkdirSync(join(root,'external'));writeFileSync(path,'must never execute');
  const file=join(root,'provider-runtimes.json'),data=JSON.stringify({version:1,entries:{codex:{path,connectionId:'external-owner'}},requiresSignIn:{codex:true},pendingLogoutAccountIds:{codex:'a'.repeat(64)}});writeFileSync(file,data);
  const registry=new RuntimeRegistry(root);
  try{assert.notEqual(registry.codex.connection().connectionId,'external-owner');assert.equal(registry.codex.connection().pendingLogoutAccountId,undefined);await registry.codex.inspect();assert.equal(readFileSync(file,'utf8'),data);assert.equal(readFileSync(path,'utf8'),'must never execute');assert.ok(CODEX_ARGS.includes('cli_auth_credentials_store="file"'));assert.ok(CODEX_ARGS.includes('project_root_markers=[]'));}
  finally{await registry.codex.dispose();await registry.copilot.dispose();rmSync(root,{recursive:true,force:true});}
});
it('corrupt, partial, and escaping bundled engine inventory fails before execution',async()=>{
  const root=temporary();const artifact={version:'fixture',entrypoint:'codex.exe',files:[{path:'codex.exe',size:4,sha256:hash('good')},{path:'helper.exe',size:4,sha256:hash('help')}]};
  try{writeFileSync(join(root,'codex.exe'),'good');await assert.rejects(verifyBundledFiles(root,artifact,new AbortController().signal));writeFileSync(join(root,'helper.exe'),'help');await verifyBundledFiles(root,artifact,new AbortController().signal);writeFileSync(join(root,'codex.exe'),'evil');await assert.rejects(verifyBundledFiles(root,artifact,new AbortController().signal),/integrity/);await assert.rejects(verifyBundledFiles(root,{...artifact,files:[{path:'../escape.exe',size:4,sha256:hash('good')}]},new AbortController().signal),/escaped/);}
  finally{rmSync(root,{recursive:true,force:true});}
});
it('PowerShell installer profile retains every runtime, help and license asset while omitting only 13 DLL developer XML files',()=>{
  const dir=resolve('apps/desktop/assets/runtime'),full=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8')).artifacts.find((a:any)=>a.id==='powershell'),bundled=JSON.parse(readFileSync(join(dir,'powershell-bundled-manifest.json'),'utf8'));
  assert.equal(bundled.sha256,full.sha256);assert.equal(bundled.omittedDocumentation.length,13);assert.equal(bundled.files.length+bundled.omittedDocumentation.length,full.files.length);
  for(const f of full.files){const omitted=bundled.omittedDocumentation.some((d:any)=>d.path===f.path);if(omitted){assert.match(f.path,/\.xml$/);assert.ok(full.files.some((d:any)=>d.path.toLowerCase()===f.path.replace(/\.xml$/,'.dll').toLowerCase()));assert.ok(!/help|license|notice/i.test(f.path));}else assert.deepEqual(bundled.files.find((d:any)=>d.path===f.path),f);}
});
it('preparation events preserve the exact legacy metadata before an intent subscriber saves',async()=>{
  const root=temporary(),file=join(root,'provider-runtimes.json'),original=JSON.stringify({version:1,entries:{codex:{path:'C:\\external\\codex.exe',connectionId:'legacy'}},intents:{codex:true},requiresSignIn:{codex:true},pendingLogoutAccountIds:{codex:'a'.repeat(64)}});
  writeFileSync(file,original);const registry=new RuntimeRegistry(root);const off=registry.codex.subscribe(e=>{if(e.type==='connection')registry.rememberIntent('codex',e.connection.connectionEnabled??true,e.connection.requiresSignIn,e.connection.pendingLogoutAccountId);});
  try{registry.codex.setSetup({providerId:'codex',phase:'checking'});assert.equal(readFileSync(file+'.pre-private','utf8'),original);registry.codex.setSetup({providerId:'codex',phase:'installed'});assert.equal(readFileSync(file+'.pre-private','utf8'),original);}finally{off();await registry.codex.dispose();await registry.copilot.dispose();rmSync(root,{recursive:true,force:true});}
});
it('Codex requires the native-proven V3 quarantine policy before spawning',()=>{
  assert.doesNotThrow(()=>assertCodexPrivateCompatibility(CODEX_ARGS));
  for(const flag of ['skills.include_instructions=false','features.plugins=false','features.remote_plugin=false','features.skill_search=false','features.skill_mcp_dependency_install=false'])assert.throws(()=>assertCodexPrivateCompatibility(CODEX_ARGS.filter(a=>a!==flag)),/quarantine policy/);
});

function codexPeer():FixturePeer{const peer=new FixturePeer();peer.handlers.set('initialize',()=>({userAgent:'muxcode/0.158.0 (fixture)',codexHome:'fixture',platformFamily:'windows',platformOs:'windows'}));peer.handlers.set('config/read',()=>({config:structuredClone(officialCodexConfig)}));peer.handlers.set('account/read',()=>({account:{type:'chatgpt',email:'fixture@example.invalid',planType:'fixture'}}));return peer;}
it('one app-server startup coalesces concurrent inspections; crash invalidates state and bounded restart never replays work',async()=>{
  let starts=0;const peers:FixturePeer[]=[];const provider=new CodexProvider(async()=>{starts++;const peer=codexPeer();peers.push(peer);return peer;});
  try{await Promise.all([provider.inspect(),provider.inspect(),provider.inspect()]);assert.equal(starts,1);const first=provider.connection();await peers[0].close();assert.equal(provider.connection().state,'error');assert.ok(provider.connection().generation>first.generation);await new Promise(r=>setTimeout(r,600));assert.equal(starts,2);assert.equal(provider.connection().state,'connected');assert.notEqual(provider.connection().runtimeId,first.runtimeId);await peers[1].close();await new Promise(r=>setTimeout(r,1100));assert.equal(starts,3);await peers[2].close();await new Promise(r=>setTimeout(r,1100));assert.equal(starts,3);assert.equal(provider.connection().state,'error');assert.ok(peers.flatMap(p=>p.calls).every(c=>!['thread/start','turn/start'].includes(c.method)));}
  finally{await provider.dispose();}
});
it('handshake rejects an engine that reports a different Codex home',async()=>{
  const peer=codexPeer(),provider=new CodexProvider(async()=>peer,undefined,undefined,join(tmpdir(),'private-codex'));
  try{await provider.inspect();assert.equal(provider.connection().state,'unsupported');assert.equal(peer.calls.some(c=>c.method==='account/read'),false);}finally{await provider.dispose();}
});

it('two native fixture processes use distinct homes; official RPC names scope auth and graceful EOF never kills the external process',async()=>{
  const root=temporary(),external=join(root,'external'),owned=join(root,'mux');mkdirSync(external);mkdirSync(owned);
  const script=join(root,'fixture.cjs');
  writeFileSync(script,`const fs=require('fs'),path=require('path'),readline=require('readline');const home=process.env.CODEX_HOME;const file=path.join(home,'fixture-account.json');if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify({signedIn:false}));function reply(id,result){process.stdout.write(JSON.stringify({id,result})+'\\n');}readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.method==='account/login/start'){fs.writeFileSync(file,JSON.stringify({signedIn:true}));reply(m.id,{type:'chatgpt',loginId:'synthetic',authUrl:'https://auth.openai.com/synthetic'});}else if(m.method==='account/logout'){fs.writeFileSync(file,JSON.stringify({signedIn:false}));reply(m.id,{});}else reply(m.id,{pid:process.pid,home,...JSON.parse(fs.readFileSync(file))});});process.stdin.on('end',()=>{fs.writeFileSync(path.join(home,'graceful-exit'),'EOF');process.exit(0);});`);
  // Two distinctly named native executable copies simulate separate installations.
  const externalExe=join(external,'codex.exe'),muxExe=join(owned,'codex.exe');copyFileSync(process.execPath,externalExe);copyFileSync(process.execPath,muxExe);
  const a=new StdioPeer(externalExe,[script],'jsonl',{cwd:external,env:{...process.env,CODEX_HOME:external}}),options=privateRuntimeOptions(owned,'codex'),b=new StdioPeer(muxExe,[script],'jsonl',options);
  try{const firstA=await a.call('fixture/status'),firstB=await b.call('fixture/status');assert.notEqual(firstA.pid,firstB.pid);assert.notEqual(firstA.home,firstB.home);await a.call('account/login/start',{type:'chatgpt'});await b.call('account/login/start',{type:'chatgpt'});await b.call('account/logout');assert.equal((await a.call('fixture/status')).signedIn,true);assert.equal((await b.call('fixture/status')).signedIn,false);await b.close();assert.equal((await a.call('fixture/status')).pid,firstA.pid);assert.ok(existsSync(join(options.home,'graceful-exit')));const c=new StdioPeer(muxExe,[script],'jsonl',options);try{await a.close();assert.equal((await c.call('fixture/status')).home,options.home);}finally{await c.close();}}
  finally{await a.close();await b.close();rmSync(root,{recursive:true,force:true});}
});
it('Windows job supervision reaps an engine grandchild after graceful root exit',async()=>{
  const root=temporary(),script=join(root,'tree.cjs'),supervisor=resolve('apps/desktop/src/main/providers/runtime-supervisor.cjs');let leaf=0;
  writeFileSync(script,`const {spawn}=require('child_process');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});require('readline').createInterface({input:process.stdin}).on('line',line=>process.stdout.write(JSON.stringify({id:JSON.parse(line).id,result:{pid:child.pid}})+'\\n'));process.stdin.on('end',()=>process.exit(0));`);
  const peer=new StdioPeer(process.execPath,[script],'jsonl',{cwd:root,env:process.env,supervisor});
  try{leaf=(await peer.call('fixture/tree')).pid;assert.ok(Number.isInteger(leaf));await peer.close();assert.throws(()=>process.kill(leaf,0));}
  finally{await peer.close();if(leaf)try{process.kill(leaf,0);await runFile(join(process.env.SystemRoot??'C:\\Windows','System32/taskkill.exe'),['/PID',String(leaf),'/T','/F'],{windowsHide:true});}catch{}rmSync(root,{recursive:true,force:true});}
});
it('Windows job supervision drains a large final JSON-RPC frame before closing the job',async()=>{
  const root=temporary(),script=join(root,'final-frame.cjs'),supervisor=resolve('apps/desktop/src/main/providers/runtime-supervisor.cjs');
  writeFileSync(script,`require('readline').createInterface({input:process.stdin}).once('line',line=>{const id=JSON.parse(line).id;process.stdout.write(JSON.stringify({id,result:{text:'x'.repeat(750000)}})+'\\n',()=>process.exit(0));});`);
  const peer=new StdioPeer(process.execPath,[script],'jsonl',{cwd:root,env:process.env,supervisor});
  try{const result=await peer.call('fixture/final-frame');assert.equal(result.text.length,750000);assert.equal(result.text,'x'.repeat(750000));}
  finally{await peer.close();rmSync(root,{recursive:true,force:true});}
});
it('Windows job supervision reaps owned descendants when its MuxCode parent process dies',async()=>{
  const root=temporary(),engine=join(root,'engine.cjs'),launcher=join(root,'launcher.cjs'),supervisor=resolve('apps/desktop/src/main/providers/runtime-supervisor.cjs');let leaf=0;
  writeFileSync(engine,`const {spawn}=require('child_process');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});process.stdout.write(JSON.stringify({pid:child.pid})+'\\n');setInterval(()=>{},1000);`);
  writeFileSync(launcher,`const {spawn}=require('child_process');const child=spawn(process.execPath,[${JSON.stringify(supervisor)},String(process.pid),process.execPath,${JSON.stringify(engine)}],{windowsHide:true,stdio:'pipe'});child.stdout.pipe(process.stdout);setInterval(()=>{},1000);`);
  const parent=spawn(process.execPath,[launcher],{cwd:root,windowsHide:true,stdio:'pipe'});
  try{leaf=await new Promise((accept,reject)=>{const timer=setTimeout(()=>reject(Error('Supervisor tree did not start')),5000);parent.stdout.once('data',bytes=>{clearTimeout(timer);accept(JSON.parse(bytes.toString()).pid);});parent.once('error',reject);});assert.ok(Number.isInteger(leaf));parent.kill();await new Promise(r=>setTimeout(r,700));assert.throws(()=>process.kill(leaf,0));}
  finally{parent.kill();if(leaf)try{process.kill(leaf,0);await runFile(join(process.env.SystemRoot??'C:\\Windows','System32/taskkill.exe'),['/PID',String(leaf),'/T','/F'],{windowsHide:true});}catch{}rmSync(root,{recursive:true,force:true});}
});
