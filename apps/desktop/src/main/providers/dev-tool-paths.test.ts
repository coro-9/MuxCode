import {it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join,delimiter,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {trustedToolDirs,bundledToolDirs,codexTrustedPathDirs,TRUSTED_DEV_TOOLS} from './dev-tool-paths.js';
import {privateRuntimeOptions} from './private-runtime.js';

const temporary=():string=>mkdtempSync(join(tmpdir(),'mux-dev-tool-paths-'));

it('trustedToolDirs maps only verified existing executables to their containing directory',()=>{
  const root=temporary();
  try{
    const py=join(root,'py314','python.exe'),node=join(root,'node','node.exe'),git=join(root,'git','git.exe');
    for(const exe of [py,node,git]){mkdirSync(dirname(exe),{recursive:true});writeFileSync(exe,'synthetic, never executed');}
    const resolved=new Map([['python',py],['node',node],['git',git]]);
    const dirs=trustedToolDirs(TRUSTED_DEV_TOOLS,t=>{const exe=resolved.get(t);if(!exe)throw Error('ECO_RUNTIME_UNAVAILABLE');return exe;});
    assert.deepEqual(dirs,[dirname(py),dirname(node),dirname(git)]);
    // Same dir for two tools resolves once; unresolvable tools stay absent.
    const shared=join(root,'shared','node.exe');mkdirSync(dirname(shared));writeFileSync(shared,'x');
    const dup=trustedToolDirs(['python','node','git','missing'],t=>t==='missing'?(()=>{throw Error('ECO_RUNTIME_UNAVAILABLE')})():join(root,'py314','python.exe'));
    assert.deepEqual(dup,[join(root,'py314')]);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('bundledToolDirs exposes only the engine artifact codex-path dir inside the verified root',()=>{
  const root=temporary();
  try{
    const engine=join(root,'codex','9.9.9','bin','codex.exe');
    mkdirSync(dirname(engine),{recursive:true});writeFileSync(engine,'synthetic, never executed');
    assert.deepEqual(bundledToolDirs(engine),[]);
    const helper=join(root,'codex','9.9.9','codex-path','rg.exe');
    mkdirSync(dirname(helper),{recursive:true});writeFileSync(helper,'synthetic, never executed');
    assert.deepEqual(bundledToolDirs(engine),[join(root,'codex','9.9.9','codex-path')]);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('privateRuntimeOptions appends only existing absolute trusted dirs after system dirs, codex-scoped, external PATH still excluded',()=>{
  const root=temporary(),external=join(root,'external'),tools=join(root,'tools');
  mkdirSync(external);mkdirSync(tools);writeFileSync(join(external,'auth.json'),'external canary');
  const source={...process.env,PATH:external,OPENAI_API_KEY:'synthetic-key'},before=JSON.stringify(source);
  try{
    const a=privateRuntimeOptions(join(root,'mux'),'codex',undefined,source,[tools,'relative-tools',join(root,'missing'),tools,external+'\0x']);
    const entries=(a.env.PATH??'').split(delimiter).filter(Boolean);
    assert.equal(entries.filter(e=>e===tools).length,1);
    assert.ok(entries.indexOf(tools)>entries.findIndex(e=>/WindowsPowerShell/i.test(e)));
    assert.ok(!entries.some(e=>e==='relative-tools'||e===join(root,'missing')||e.includes('\0')));
    assert.ok(!a.env.PATH?.includes(external));
    assert.equal(a.env.OPENAI_API_KEY,undefined);
    // Copilot gets no tool dirs unless explicitly supplied.
    const b=privateRuntimeOptions(join(root,'mux'),'copilot',undefined,source);
    assert.ok(!(b.env.PATH??'').includes(tools));
    assert.equal(JSON.stringify(source),before);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('codexTrustedPathDirs combines bundled helpers and resolved tools in one bounded list',()=>{
  const root=temporary();
  try{
    const engine=join(root,'codex','9.9.9','bin','codex.exe');
    mkdirSync(dirname(engine),{recursive:true});writeFileSync(engine,'x');
    mkdirSync(join(root,'codex','9.9.9','codex-path'),{recursive:true});
    // This composition fixture supplies resolver results; native lookup/probes
    // have their own acceptance coverage and must not inspect the host here.
    const resolved=new Map(TRUSTED_DEV_TOOLS.map(tool=>[tool,join(root,tool,tool+'.exe')] as const));
    for(const exe of resolved.values()){mkdirSync(dirname(exe),{recursive:true});writeFileSync(exe,'synthetic, never executed');}
    const seen:string[]=[];
    const dirs=codexTrustedPathDirs(engine,tool=>{seen.push(tool);const exe=resolved.get(tool as typeof TRUSTED_DEV_TOOLS[number]);if(!exe)throw Error('UNEXPECTED_TOOL');return exe;});
    assert.equal(dirs[0],join(root,'codex','9.9.9','codex-path'));
    assert.deepEqual(seen,[...TRUSTED_DEV_TOOLS]);
    assert.deepEqual(dirs,[join(root,'codex','9.9.9','codex-path'),...TRUSTED_DEV_TOOLS.map(tool=>join(root,tool))]);
    for(const dir of dirs)assert.ok(dir.startsWith(join(root))||dir.includes(':'),dir);
  }finally{rmSync(root,{recursive:true,force:true});}
});
