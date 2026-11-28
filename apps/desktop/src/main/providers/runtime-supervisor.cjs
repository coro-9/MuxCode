'use strict';
// MuxCode's private Windows process owner. No provider protocol or auth is changed.
// The supervisor joins its job BEFORE spawning the engine, so descendants inherit it.
const {spawn}=require('node:child_process');
const {isAbsolute}=require('node:path');
function fail(){process.exit(73);}
try{
  const [parentText,executable,...args]=process.argv.slice(2),parentPid=Number(parentText);
  if(process.platform!=='win32'||process.arch!=='x64'||!Number.isSafeInteger(parentPid)||parentPid<1||!isAbsolute(executable))fail();
  const koffi=require('koffi'),kernel=koffi.load('kernel32.dll');
  const createJob=kernel.func('void * __stdcall CreateJobObjectW(void *, const void *)');
  const setJob=kernel.func('int __stdcall SetInformationJobObject(void *, int, const void *, uint32)');
  const assign=kernel.func('int __stdcall AssignProcessToJobObject(void *, void *)');
  const current=kernel.func('void * __stdcall GetCurrentProcess()');
  const open=kernel.func('void * __stdcall OpenProcess(uint32, int, uint32)');
  const wait=kernel.func('uint32 __stdcall WaitForSingleObject(void *, uint32)');
  const job=createJob(null,null),parent=open(0x00100000,0,parentPid);
  // Win64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION: 144 bytes, LimitFlags offset 16.
  const limits=Buffer.alloc(144);limits.writeUInt32LE(0x00002000,16);
  if(!job||!parent||!setJob(job,9,limits,limits.length)||!assign(job,current())||wait(parent,0)!==0x102)fail();
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(executable,args,{env,cwd:process.cwd(),shell:false,windowsHide:true,stdio:'pipe'});
  // No handle is inheritable. Only this supervisor owns the unnamed job handle.
  // Its normal exit, crash, or parent-death exit closes that handle and kills the tree.
  setInterval(()=>{if(wait(parent,0)!==0x102)process.exit(74);},250).unref();
  process.stdin.pipe(child.stdin);child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr);
  child.stdin.on('error',()=>{});process.stdout.on('error',()=>process.exit(75));process.stderr.on('error',()=>{});
  child.once('error',fail);
  let exitCode=1,finishing=false;
  const finish=()=>{
    if(finishing)return;finishing=true;
    // Flush already-forwarded output before closing the job. A descendant may
    // hold a pipe open forever, so both pipe draining and flushing are bounded.
    const deadline=setTimeout(()=>process.exit(exitCode),500);
    let pending=2;const flushed=()=>{if(--pending===0){clearTimeout(deadline);process.exit(exitCode);}};
    process.stdout.write('',flushed);process.stderr.write('',flushed);
  };
  child.once('exit',code=>{exitCode=code??1;setTimeout(finish,500).unref();});
  child.once('close',finish);
}catch{fail();}
