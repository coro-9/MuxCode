import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {createHash} from 'node:crypto';
import {Artifacts,installExeBytes} from './artifacts.js';import {ARTIFACT_PINS} from './pins.js';import {MuxBoostService} from './service.js';
test('P0 100 slow snapshot/status reads share eight verifications; invalidation cannot publish a stale result',async()=>{
  const svc=new MuxBoostService('fixture',async()=>'',false);(svc as any).init=async()=>{};(svc.memory as any).items=async()=>[];
  let n=0,release!:()=>void;const gate=new Promise<void>(r=>release=r);svc.artifacts.verify=async()=>{n++;await gate;return true;};
  const reads=Array.from({length:100},()=>svc.snapshot());await new Promise(r=>setImmediate(r));assert.equal(n,8);release();await Promise.all(reads);
  await svc.snapshot();assert.equal(n,8);svc.artifacts.invalidateReadiness();await svc.snapshot();assert.equal(n,16);
  let release2!:()=>void;svc.artifacts.verify=()=>new Promise<boolean>(r=>release2=()=>r(true));svc.artifacts.invalidateReadiness();const old=svc.artifacts.status('cpu');svc.artifacts.invalidateReadiness();release2();await old;assert.equal(svc.artifacts.cachedStatus('cpu'),undefined);
});
test('P0 cold availability returns Checking under slow IO, without blocking remote display reads',async()=>{
  const svc=new MuxBoostService('fixture',async()=>'',false);(svc as any).initPreferences=async()=>{};svc.preferences.master=true;
  Object.defineProperty(svc, 'entitlement', {get:()=>({entitled:true})});
  (svc as any).init=()=>new Promise(()=>{});
  assert.equal(await svc.availability(),'Checking MU-1…');
});
test('P0 cached ready status never authorizes tampered, missing or foreign executable contents',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'mux-p0-integrity-')),pin=ARTIFACT_PINS.jq, prior={sha256:pin.sha256,bytes:pin.bytes};
  const bytes=Buffer.from('P0 synthetic executable fixture');Object.assign(pin,{sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length});
  try{
    await installExeBytes(dir,'jq',bytes,new AbortController().signal);const a=new Artifacts(dir);assert.equal(await a.status('jq'),true);
    await writeFile(join(dir,pin.directory,pin.executable),'tampered');assert.equal(a.cachedStatus('jq'),true);await assert.rejects(a.executable('jq'),/missing or corrupt/);
    await installExeBytes(dir,'jq',bytes,new AbortController().signal);await writeFile(join(dir,pin.directory,'foreign.dll'),'foreign');await assert.rejects(a.executable('jq'));
    await rm(join(dir,pin.directory),{recursive:true});a.invalidateReadiness();assert.equal(await a.status('jq'),false);
    await installExeBytes(dir,'jq',bytes,new AbortController().signal);a.invalidateReadiness();assert.equal(await a.status('jq'),true);
  }finally{Object.assign(pin,prior);await rm(dir,{recursive:true,force:true});}
});
