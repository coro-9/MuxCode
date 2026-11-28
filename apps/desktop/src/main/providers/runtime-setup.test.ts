import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,symlinkSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {decodeRuntimeArchive} from './runtime-archive.js';
import {RuntimeSetupService,validateDownloadUrl,downloadRuntime,verifyRuntimeLayout,type RuntimeArtifact} from './runtime-setup.js';
import {BundledSkillStore} from './bundled-skill-store.js';
const hash=(b:Buffer):string=>createHash('sha256').update(b).digest('hex');
function tar(name='bin/codex.exe',type=48,payload=Buffer.from('SYNTHETIC EXECUTABLE - NEVER EXECUTED')):Buffer{
  const h=Buffer.alloc(512);h.write(name);h.write('0000644\0',100);h.write(payload.length.toString(8).padStart(11,'0')+'\0',124);h.fill(32,148,156);h[156]=type;h.write('ustar\0',257);h.write('00',263);const sum=h.reduce((a,b)=>a+b,0);h.write(sum.toString(8).padStart(6,'0')+'\0 ',148);
  return gzipSync(Buffer.concat([h,payload,Buffer.alloc((512-payload.length%512)%512+1024)]));
}
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'mux05-setup-')),bytes=tar(),payload=decodeRuntimeArchive(bytes,'tar.gz')[0];
  const a:RuntimeArtifact={id:'codex',version:'0.153.4',architecture:'x64',publisher:'Synthetic fixture',url:'https://github.com/openai/codex/releases/download/fixture/runtime.tar.gz',metadataUrl:'https://api.github.com/repos/openai/codex/releases/fixture',licenseUrl:'https://github.com/openai/codex/blob/main/LICENSE',sha256:hash(bytes),size:bytes.length,format:'tar.gz',entrypoint:payload.path,files:[{path:payload.path,size:payload.bytes.length,sha256:hash(payload.bytes)}]};
  return {root,bytes,a,cleanup:()=>rmSync(root,{recursive:true,force:true})};
}
// Synthetic archive tests inspect only an explicitly supplied fixture path.
// Preserve actual layout/hash validation, without probing the installed host.
function fixtureDiscovery(a:RuntimeArtifact,preferred?:string):string|undefined{
  if(!preferred)return undefined;
  let root=resolve(preferred);for(const _ of a.entrypoint.split('/'))root=dirname(root);
  return verifyRuntimeLayout(root,a)?root:undefined;
}
describe('MUX-05 managed setup boundaries (synthetic archives, no provider execution)',()=>{
  it('consent is mandatory; duplicate starts join one acquisition and complete inventory promotion',async()=>{
    const f=fixture();let downloads=0,probes=0,activated='';const phases:string[]=[];
    const service=new RuntimeSetupService(f.root,[f.a],{discover:fixtureDiscovery,emit:s=>phases.push(s.phase),busy:()=>false,activate:async(_id,p)=>{activated=p;},download:async()=>{downloads++;return f.bytes;},probe:async()=>{probes++;}});
    try{await assert.rejects(service.start('codex'),/consent/);await service.inspect('codex');const one=service.start('codex'),two=service.start('codex');assert.equal(one,two);await one;assert.equal(downloads,1);assert.equal(probes,1);assert.ok(existsSync(activated));assert.ok(phases.includes('consent'));assert.ok(phases.includes('probing'));assert.equal(phases.at(-1),'installed');assert.equal(verifyRuntimeLayout(join(f.root,'codex',f.a.version),f.a),true);await service.inspect('codex');assert.equal(downloads,1,'compatible complete installation reused');}
    finally{await service.dispose();f.cleanup();}
  });
  it('corrupt/truncated bytes fail before probe, preserving a previous version and releasing lock',async()=>{
    const f=fixture(),old=join(f.root,'codex','old');mkdirSync(old,{recursive:true});writeFileSync(join(old,'keep'),'last-known-good');let probes=0;
    const service=new RuntimeSetupService(f.root,[f.a],{discover:fixtureDiscovery,emit:()=>{},busy:()=>false,activate:async()=>{throw Error('must not activate');},download:async()=>f.bytes.subarray(0,20),probe:async()=>{probes++;}});
    try{await service.inspect('codex');await assert.rejects(service.start('codex'),/integrity/);assert.equal(probes,0);assert.equal(readFileSync(join(old,'keep'),'utf8'),'last-known-good');assert.equal(existsSync(join(f.root,'codex.lock')),false);}
    finally{await service.dispose();f.cleanup();}
  });
  it('cancel only aborts its owned operation, leaves no install, and can retry',async()=>{
    const f=fixture();let aborted=0;const phases:string[]=[];
    const service=new RuntimeSetupService(f.root,[f.a],{discover:fixtureDiscovery,emit:s=>phases.push(s.phase),busy:()=>false,activate:async()=>{},download:async(_a,signal)=>new Promise((_,reject)=>signal.addEventListener('abort',()=>{aborted++;reject(Error('cancelled'));},{once:true})),probe:async()=>{throw Error('must not probe');}});
    try{await service.inspect('codex');const work=service.start('codex');service.cancel('codex');await work;assert.equal(aborted,1);assert.equal(phases.at(-1),'cancelled');assert.equal(existsSync(join(f.root,'codex',f.a.version)),false);assert.equal(existsSync(join(f.root,'codex.lock')),false);await service.inspect('codex');assert.equal(phases.at(-1),'consent');}
    finally{await service.dispose();f.cleanup();}
  });
  it('never activates a new executable while work starts during acquisition',async()=>{
    const f=fixture();let busy=false,activated=0;
    const service=new RuntimeSetupService(f.root,[f.a],{discover:fixtureDiscovery,emit:()=>{},busy:()=>busy,activate:async()=>{activated++;},download:async()=>f.bytes,probe:async()=>{busy=true;}});
    try{await service.inspect('codex');await assert.rejects(service.start('codex'));assert.equal(activated,0);assert.equal(existsSync(join(f.root,'codex',f.a.version)),false);}
    finally{await service.dispose();f.cleanup();}
  });
  it('repair promotes fully verified bytes and preserves the damaged managed directory for recovery',async()=>{
    const f=fixture(),dest=join(f.root,'codex',f.a.version);mkdirSync(join(dest,'bin'),{recursive:true});writeFileSync(join(dest,'bin','codex.exe'),'damaged old bytes');
    const service=new RuntimeSetupService(f.root,[f.a],{discover:fixtureDiscovery,emit:()=>{},busy:()=>false,activate:async()=>{},download:async()=>f.bytes,probe:async()=>{}});
    try{await service.inspect('codex');await service.start('codex');assert.equal(verifyRuntimeLayout(dest,f.a),true);const prior=readdirSync(f.root).find(n=>n.startsWith('.damaged-codex-'));assert.ok(prior);assert.equal(readFileSync(join(f.root,prior,'bin','codex.exe'),'utf8'),'damaged old bytes');}
    finally{await service.dispose();f.cleanup();}
  });
  it('missing architecture produces a provider-local actionable state, not an invented installation',async()=>{
    const f=fixture(),states:string[]=[];const service=new RuntimeSetupService(f.root,[],{discover:fixtureDiscovery,emit:s=>states.push(s.phase+':'+s.detail),busy:()=>false,activate:async()=>{throw Error('must not activate');}});
    try{await assert.rejects(service.inspect('codex'),/Windows x64/);assert.ok(states.at(-1)?.includes('error:Managed setup supports Windows x64'));}
    finally{await service.dispose();f.cleanup();}
  });
  it('rejects traversal, absolute paths, links, Windows ADS, device names, and archive corruption',()=>{
    for(const name of ['../escape','/absolute','C:/absolute','bin/../escape','bin\\escape','bin/file:stream','bin/CON.exe'])assert.throws(()=>decodeRuntimeArchive(tar(name),'tar.gz'),/unsafe/);
    assert.throws(()=>decodeRuntimeArchive(tar('bin/link',50),'tar.gz'));
    assert.throws(()=>decodeRuntimeArchive(Buffer.from('broken'),'zip'));
    assert.equal(decodeRuntimeArchive(tar(),'tar.gz').length,1);
  });
  it('rejects an unexpected redirect before fetching it, and never permits non-HTTPS/userinfo origins',async()=>{
    for(const url of ['http://github.com/a','https://github.com.evil.test/a','https://user@github.com/a','https://github.com:444/a'])assert.throws(()=>validateDownloadUrl(url));
    const f=fixture(),original=globalThis.fetch;let requests=0;
    globalThis.fetch=async()=>{requests++;return new Response(null,{status:302,headers:{location:'https://attacker.invalid/runtime'}});};
    try{await assert.rejects(downloadRuntime(f.a,new AbortController().signal,()=>{}),/origin/);assert.equal(requests,1);}
    finally{globalThis.fetch=original;f.cleanup();}
  });
  it('follows the vendor-approved code.kimi.com to cdn.kimi.com redirect chain',async()=>{
    const f=fixture(),a={...f.a,format:'exe' as const,url:'https://code.kimi.com/kimi-code/binaries/2.0.2/kimi-code-win32-x64.exe'},original=globalThis.fetch;const seen:string[]=[];
    globalThis.fetch=async(u:any)=>{const s=String(u);seen.push(s);if(new URL(s).hostname==='code.kimi.com')return new Response(null,{status:302,headers:{location:'https://cdn.kimi.com/kimi-code/binaries/2.0.2/kimi-code-win32-x64.exe'}});return new Response(f.bytes,{status:200});};
    try{const got=await downloadRuntime(a,new AbortController().signal,()=>{});assert.equal(hash(got),a.sha256);assert.deepEqual(seen.map(s=>new URL(s).hostname),['code.kimi.com','cdn.kimi.com']);}
    finally{globalThis.fetch=original;f.cleanup();}
  });
  it('guards existing compatible external files and never modifies an incompatible external install',async()=>{
    const f=fixture(),external=join(f.root,'external');mkdirSync(join(external,'bin'),{recursive:true});writeFileSync(join(external,'bin/codex.exe'),'incompatible');let activated=0;
    const service=new RuntimeSetupService(join(f.root,'managed'),[f.a],{discover:fixtureDiscovery,emit:()=>{},busy:()=>false,activate:async()=>{activated++;},existing:()=>join(external,'bin/codex.exe'),probe:async()=>{}});
    try{assert.equal((await service.inspect('codex')).phase,'consent');assert.equal(activated,0);assert.equal(readFileSync(join(external,'bin/codex.exe'),'utf8'),'incompatible');writeFileSync(join(external,'bin/codex.exe'),decodeRuntimeArchive(f.bytes,'tar.gz')[0].bytes);assert.equal((await service.inspect('codex')).phase,'installed');assert.equal(activated,1);}
    finally{await service.dispose();f.cleanup();}
  });
  it('skill staging rejects a junction escape for reads, writes and pruning; foreign files remain intact',()=>{
    const f=fixture(),outside=join(f.root,'outside'),state=join(f.root,'state');mkdirSync(outside);mkdirSync(state);writeFileSync(join(outside,'keep'),'preserve');symlinkSync(outside,join(state,'muxcode-skills'),'junction');const store=new BundledSkillStore(state);
    try{assert.throws(()=>store.setEnabled('codex','codex-repo-map',true),/link/);assert.throws(()=>store.enabledPath('codex','codex-repo-map'),/link/);assert.throws(()=>store.list('copilot'),/link/);store.prune('codex');assert.equal(readFileSync(join(outside,'keep'),'utf8'),'preserve');}
    finally{f.cleanup();}
  });
});
