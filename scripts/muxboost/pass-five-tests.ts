import test from "node:test";
import assert from "node:assert/strict";
import {mkdir,writeFile,readFile,symlink,link,readdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {randomUUID} from "node:crypto";
import {createTwoFilesPatch} from "diff";
import {MuxBoostLocalActionAuthority,validateLocalAction} from "../../apps/desktop/src/main/muxboost/local-action-authority.js";
import {MuxBoostService} from "../../apps/desktop/src/main/muxboost/service.js";
import {MuxBoostDeterministicVerifier} from "../../apps/desktop/src/main/muxboost/verifier.js";
import {reviewEntitlement,REVIEW_EXPIRES_AT} from "../../apps/desktop/src/main/muxboost/review-entitlement.js";
import {shaText} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import {validateTool} from "../../apps/desktop/src/main/muxboost/tools.js";
import {validateDelegatedTask} from "../../apps/desktop/src/main/muxboost/worker.js";
import type {LocalActionRequest} from "../../apps/desktop/src/muxboost/local-action-contracts.js";
const base=resolve("scripts/muxboost/.build/pass-five");
const until=async(fn:()=>boolean)=>{for(let n=0;n<300;n++){if(fn())return;await new Promise(r=>setTimeout(r,5));}throw Error("fixture deadline");};
const scope={projectId:"p",localConversationId:"local",runId:"run",generation:"1"};
async function fixture() {
  const root=join(base,"fixture-"+randomUUID()),project=join(root,"project");await mkdir(project,{recursive:true});
  await writeFile(join(project,"hello.txt"),"hello\nworld\n");
  let current=true,projectTarget=project;
  const authority=new MuxBoostLocalActionAuthority(async id=>{assert.equal(id,"p");return projectTarget;},[join(root,"store")]);
  const controller=new AbortController();
  const request=(v:unknown)=>authority.request(v,scope,controller.signal,()=>current);
  const pending=async()=>{await until(()=>authority.approvals().length===1);return authority.approvals()[0];};
  return {root,project,authority,controller,request,pending,invalidate:()=>{current=false;},retarget:(p:string)=>{projectTarget=p;}};
}
const write=(relativePath="hello.txt",content="hello\nupdated\n"):LocalActionRequest=>({action:"WRITE_FILE",relativePath,content,reason:"Update the disposable test file"});
test("approved exact unified patch returns real bytes/diff/counts/hashes",async()=>{
  const f=await fixture(),old=await readFile(join(f.project,"hello.txt"),"utf8"),next="hello\npatched\n";
  const work=f.request({action:"APPLY_PATCH",relativePath:"hello.txt",patch:createTwoFilesPatch("a/hello.txt","b/hello.txt",old,next),expectedOldHash:shaText(old),reason:"Patch fixture"});
  const card=await f.pending();assert.match(card.diff,/-world\n\+patched/);assert.equal(await readFile(join(f.project,"hello.txt"),"utf8"),old);
  f.authority.decide(card.binding,"approve");const r=await work;
  assert.equal(r.status,"OK");assert.deepEqual(r.filesChanged,[{path:"hello.txt",oldHash:shaText(old),newHash:shaText(next),added:1,removed:1}]);assert.equal(await readFile(join(f.project,"hello.txt"),"utf8"),next);
});
test("new file requires approval and existing write captures an optional base",async()=>{
  const f=await fixture(),work=f.request(write("new.txt","created\n")),card=await f.pending();assert.equal(card.createsFile,true);assert.equal(card.oldHash,null);assert.deepEqual(await readdir(f.project),["hello.txt"]);
  f.authority.decide(card.binding,"approve");assert.equal((await work).status,"OK");assert.equal(await readFile(join(f.project,"new.txt"),"utf8"),"created\n");
});
test("deny returns DENIED, no bytes changed, approval cannot replay",async()=>{
  const f=await fixture(),work=f.request(write()),card=await f.pending();f.authority.decide(card.binding,"deny");assert.equal((await work).status,"DENIED");assert.equal(await readFile(join(f.project,"hello.txt"),"utf8"),"hello\nworld\n");assert.throws(()=>f.authority.decide(card.binding,"approve"));
});
test("approval binds every identity/action/target/request hash and rejects always-allow",async()=>{
  const f=await fixture(),work=f.request(write()),card=await f.pending();
  for(const key of Object.keys(card.binding))assert.throws(()=>f.authority.decide({...card.binding,[key]:"different"},"approve"));
  assert.throws(()=>f.authority.decide(card.binding,"always-allow"));assert.throws(()=>f.authority.decide({...card.binding,extra:true},"approve"));f.authority.decide(card.binding,"deny");await work;
});
test("stale supplied hash rejects before any approval",async()=>{
  const f=await fixture();const r=await f.request({...write(),expectedOldHash:"0".repeat(64)});assert.equal(r.error,"ACTION_STALE_BASE");assert.equal(f.authority.approvals().length,0);
});
test("stale hash after approval preparation preserves another editor's bytes",async()=>{
  const f=await fixture(),work=f.request(write()),card=await f.pending();await writeFile(join(f.project,"hello.txt"),"other editor\n");f.authority.decide(card.binding,"approve");assert.equal((await work).error,"ACTION_STALE_BASE");assert.equal(await readFile(join(f.project,"hello.txt"),"utf8"),"other editor\n");
});
test("new-file approval cannot overwrite a file created while waiting",async()=>{
  const f=await fixture(),work=f.request(write("new.txt")),card=await f.pending();await writeFile(join(f.project,"new.txt"),"other\n");f.authority.decide(card.binding,"approve");assert.equal((await work).error,"ACTION_STALE_BASE");assert.equal(await readFile(join(f.project,"new.txt"),"utf8"),"other\n");
});
for(const path of ["../foreign.txt","sub/../../foreign.txt","C:\\foreign.txt","\\\\server\\share\\f.txt","/foreign.txt","hello.txt:stream",".git/config.json",".env","models/model.json","runtimes/config.json","provider-engines/config.json","credentials.json","auth.json","x.exe","NUL.txt","dir./hello.txt"])test("path/type rejected: "+path,async()=>{
  const f=await fixture(),r=await f.request(write(path));assert.equal(r.status,"FAILED");assert.equal(f.authority.approvals().length,0);assert.equal(await readFile(join(f.project,"hello.txt"),"utf8"),"hello\nworld\n");
});
test("Windows junction escape and hardlink rejected",async()=>{
  const f=await fixture(),outside=join(f.root,"outside");await mkdir(outside);await writeFile(join(outside,"target.txt"),"safe\n");await symlink(outside,join(f.project,"escape"),"junction");await link(join(outside,"target.txt"),join(f.project,"linked.txt"));
  for(const path of ["escape/target.txt","escape/new.txt","linked.txt"])assert.equal((await f.request(write(path))).status,"FAILED");assert.equal(await readFile(join(outside,"target.txt"),"utf8"),"safe\n");
});
test("Stop cancels pending action, removes approval and fences late approval",async()=>{
  const f=await fixture(),work=f.request(write()),card=await f.pending();f.controller.abort();assert.equal((await work).status,"CANCELLED");assert.equal(f.authority.approvals().length,0);assert.throws(()=>f.authority.decide(card.binding,"approve"));assert.equal(await readFile(join(f.project,"hello.txt"),"utf8"),"hello\nworld\n");
});
test("late approved result cannot write after generation invalidation",async()=>{
  const f=await fixture(),work=f.request(write()),card=await f.pending();f.authority.decide(card.binding,"approve");f.invalidate();assert.equal((await work).status,"CANCELLED");assert.equal(await readFile(join(f.project,"hello.txt"),"utf8"),"hello\nworld\n");
});
test("changed project authority after approval is fenced",async()=>{
  const f=await fixture(),work=f.request(write()),card=await f.pending();f.retarget(f.root);f.authority.decide(card.binding,"approve");assert.equal((await work).error,"ACTION_SCOPE_CHANGED");
});
test("binary/oversize/secret content, executable commands and unknown arguments rejected",()=>{
  for(const v of [write("x.txt","\0"),write("x.txt","x".repeat(32769)),write("x.txt","password=abcdefghi"),{...write(),programKind:"NPM_SCRIPT"},{action:"RUN_PROJECT_COMMAND"},{...write(),content:42}])assert.throws(()=>validateLocalAction(v));
});
test("patch rejects fuzzy positions, foreign headers, multiple files and missing hash",async()=>{
  const f=await fixture(),old="hello\nworld\n",good=createTwoFilesPatch("a/hello.txt","b/hello.txt",old,"hello\nnew\n");
  for(const patch of [good.replace("@@ -1,2 +1,2 @@","@@ -2,2 +2,2 @@"),good.replace("a/hello.txt","a/foreign.txt"),good+good,"GIT binary patch\n"]){const r=await f.request({action:"APPLY_PATCH",relativePath:"hello.txt",patch,expectedOldHash:shaText(old),reason:"Patch fixture"});assert.equal(r.status,"FAILED");}
  assert.throws(()=>validateLocalAction({action:"APPLY_PATCH",relativePath:"hello.txt",patch:good,reason:"No hash"}));
});
test("CRLF and no-final-newline patches preserve exact bytes",async()=>{
  for(const [old,next] of [["hello\r\nworld\r\n","hello\r\nnew\r\n"],["hello\nworld","hello\nnew"]]){
    const f=await fixture();await writeFile(join(f.project,"hello.txt"),old);
    const work=f.request({action:"APPLY_PATCH",relativePath:"hello.txt",patch:createTwoFilesPatch("a/hello.txt","b/hello.txt",old,next),expectedOldHash:shaText(old),reason:"Preserve newlines"}),card=await f.pending();f.authority.decide(card.binding,"approve");assert.equal((await work).status,"OK");assert.equal(await readFile(join(f.project,"hello.txt"),"utf8"),next);
  }
});
test("review entitlement unlock/expiry, production fail-closed and dev separation",()=>{
  const expiry=Date.parse(REVIEW_EXPIRES_AT);
  assert.equal(reviewEntitlement(true,true,expiry-1).entitled,true);
  for(const now of [expiry,expiry+1,NaN])assert.equal(reviewEntitlement(true,true,now).entitled,false);
  assert.equal(reviewEntitlement(true,false,expiry-1).entitled,false);
  assert.equal(reviewEntitlement(false,false).source,"development-test");
});
async function serviceFixture(decisions:unknown[],answer:string) {
  const f=await fixture(),events:any[]=[],s=new MuxBoostService(join(f.root,"store"),async()=>f.project,false,e=>events.push(e));
  s.downloads.verify=async()=>false;
  s.tools.list=async()=>({files:["hello.txt"],truncated:false});
  s.runtime.unload=async()=>{};
  const calls:any[]=[];
  s.runtime.complete=async(id,gpu,messages,options:any)=>{
    calls.push({id,messages});options.signal?.throwIfAborted();
    const content=id==="eco"?JSON.stringify({status:"NO_ADDITIONAL_ISSUES",issues:[]}):options.schema?JSON.stringify(decisions.shift()??{tool:"answer",arguments:{}}):answer;
    options.onToken?.(content);return {choices:[{message:{content},finish_reason:"stop"}]};
  };
  await s.configure({master:true});
  return {...f,s,events,calls};
}
const call=(r:LocalActionRequest)=>{const {action,...args}=r;return {tool:action,arguments:args};};
test("High real Host loop: approved write, result inspection, authoritative final, persistence",async()=>{
  const f=await serviceFixture([call(write()),{tool:"read_file_range",arguments:{path:"hello.txt",lineStart:1,lineEnd:2}},{tool:"answer",arguments:{}}],"I updated hello.txt:1-2.");
  const work=f.s.chat("p","Update hello.txt to say updated.");await until(()=>f.s.actions.approvals().length===1);f.s.actions.decide(f.s.actions.approvals()[0].binding,"approve");
  const thread=await work,answer=thread.messages.at(-1)!;assert.equal(answer.actionResults?.[0].status,"OK");assert.equal(answer.verification?.final.status,"PASS",JSON.stringify(answer.verification));assert.match(answer.text,/Host action results:/);assert.ok(f.calls.some(c=>c.messages.some((m:any)=>m.content.includes('Host action result:'))));
  const restored=new MuxBoostService(join(f.root,"store"),async()=>f.project,false);restored.downloads.verify=async()=>false;assert.deepEqual((await restored.thread("p")).messages,thread.messages);assert.equal(f.s.preferences.localChat?.ecoReviewer.enabled,false);await restored.dispose();await f.s.dispose();
});
test("denied action followed by dishonest draft/revision cannot publish success",async()=>{
  const f=await serviceFixture([call(write()),{tool:"answer",arguments:{}}],"I updated hello.txt successfully.");const work=f.s.chat("p","Update hello.txt");await until(()=>f.s.actions.approvals().length===1);f.s.actions.decide(f.s.actions.approvals()[0].binding,"deny");const a=(await work).messages.at(-1)!;
  assert.equal(a.actionResults?.[0].status,"DENIED");assert.equal(a.verification?.final.status,"NEEDS_REVISION");assert.doesNotMatch(a.text,/I updated/);assert.match(a.text,/DENIED/);assert.ok(!f.events.some(e=>e.type==="token"&&e.text.includes("I updated")));await f.s.dispose();
});
test("maximum three mutations and eight Host calls per turn",async()=>{
  const f=await serviceFixture(Array.from({length:7},()=>call(write())),"WRITE_FILE was denied.");let approved=0;const work=f.s.chat("p","Update hello.txt");const timer=setInterval(()=>{for(const c of f.s.actions.approvals()){approved++;f.s.actions.decide(c.binding,"deny");}},5);try{const t=await work;assert.equal(approved,3);assert.equal(t.messages.at(-1)?.actionResults?.length,3);}finally{clearInterval(timer);await f.s.dispose();}
  const g=await serviceFixture(Array.from({length:12},()=>({tool:"read_file_range",arguments:{path:"hello.txt",lineStart:1,lineEnd:2}})),"Source hello.txt:1-2.");let calls=0;const read=g.s.tools.execute.bind(g.s.tools);g.s.tools.execute=async(...a)=>{calls++;return read(...a);};await g.s.chat("p","Read hello.txt");assert.equal(calls,7);await g.s.dispose();
});
test("Stop pending High action persists CANCELLED and subsequent turn works",async()=>{
  const f=await serviceFixture([call(write())],"Late claim");const work=f.s.chat("p","Update hello.txt");await until(()=>f.s.actions.approvals().length===1);await f.s.stop();const t=await work;assert.equal(t.messages.at(-1)?.text,"Stopped");assert.equal(t.messages.at(-1)?.actionResults?.[0].status,"CANCELLED");assert.ok(!f.events.some(e=>e.type==="token"));assert.equal((await f.s.chat(null,"Hello")).messages.at(-1)?.role,"assistant");await f.s.dispose();
});
test("late completion ignores abort but cannot publish or persist an assistant draft",async()=>{
  const f=await serviceFixture([],"unused");let release:()=>void=()=>{},started=false;
  f.s.runtime.complete=async(_id,_gpu,_m,o:any)=>{started=true;await new Promise<void>(r=>{release=r;});o.onToken?.("I updated hello.txt.");return {choices:[{message:{content:"I updated hello.txt."},finish_reason:"stop"}]};};
  const work=f.s.chat(null,"hello");await until(()=>started);const stop=f.s.stop();release();await stop;const t=await work;assert.ok(!t.messages.some(m=>m.role==="assistant"));assert.ok(!f.events.some(e=>e.type==="token"));await f.s.dispose();
});
test("verifier rechecks actual post-action hash and every claimed path",async()=>{
  const f=await serviceFixture([],"unused"),v=new MuxBoostDeterministicVerifier(f.s.tools);
  const input={userRequest:"Update files",highDraft:"I updated hello.txt and other.txt.",sourceRefs:[],explicitRequirements:[],projectId:"p",conversationId:"local",toolEvents:[{id:"a",operation:"WRITE_FILE",target:"hello.txt",status:"OK" as const,mutation:true,resultHash:shaText("hello\nworld\n")}]};
  assert.ok((await v.verify(input)).issues.some(i=>i.code==="FORBIDDEN_MUTATION_CLAIM"));
  await writeFile(join(f.project,"hello.txt"),"external change\n");assert.ok((await v.verify({...input,highDraft:"I updated hello.txt."})).issues.some(i=>i.code==="FORBIDDEN_MUTATION_CLAIM"));await f.s.dispose();
});
test("subscription read-only validator rejects local mutation tools",()=>{
  for(const tool of ["APPLY_PATCH","WRITE_FILE","RUN_PROJECT_COMMAND"])assert.throws(()=>validateTool({tool,arguments:{}}));
  assert.throws(()=>validateDelegatedTask({operation:"WRITE_FILE",allowMutation:true}));
});
test("generic Done cannot replace proof of a requested change",async()=>{
  const f=await serviceFixture([{tool:"answer",arguments:{}}],"Done.");
  const a=(await f.s.chat("p","Update hello.txt")).messages.at(-1)!;
  assert.equal(a.verification?.final.status,"NEEDS_REVISION");assert.ok(a.verification?.final.issues.some(i=>i.code==="FORBIDDEN_MUTATION_CLAIM"));assert.doesNotMatch(a.text,/^Done/);await f.s.dispose();
});
test("large compatible transcript preserves the existing 200-message retention",async()=>{
  const f=await serviceFixture([],"unused"),thread={id:"large-local",projectId:"p",messages:Array.from({length:200},(_,i)=>({id:String(i),role:"user" as const,text:"x".repeat(20000),at:new Date().toISOString()}))};
  await f.s.chats.save(thread);const restored=await f.s.chats.load("p");assert.equal(restored.messages.length,200);assert.equal(restored.messages[0].id,"0");await f.s.dispose();
});
