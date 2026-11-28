import test from "node:test";
import assert from "node:assert/strict";
import {mkdir,writeFile,readFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {randomUUID} from "node:crypto";
import {registerReviewGithub} from "../../apps/desktop/src/main/muxboost/review-github.js";
import {providerTask} from "../../apps/desktop/src/main/muxboost/provider-tools.js";
import {RepoTools} from "../../apps/desktop/src/main/muxboost/tools.js";
import {Artifacts} from "../../apps/desktop/src/main/muxboost/artifacts.js";
import {MuxBoostService} from "../../apps/desktop/src/main/muxboost/service.js";
import {atomicJson} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
async function fixture() {
  const root=resolve("scripts/muxboost/.build/pass-five/review-"+randomUUID()),project=join(root,"project");await mkdir(project,{recursive:true});await writeFile(join(project,"muxboost-smoke.txt"),"MUXBOOST_REVIEW_MARKER\n");
  const tools=new RepoTools(new Artifacts(join(root,"store")),async()=>project),handlers=new Map<string,Function>();
  let bridge:any,turns=0,opens=0,cancelled=0,readOnly=false,reply="MUXBOOST_REVIEW_MARKER";const normalBridge={normal:true};
  const provider:any={connection:()=>({state:"connected",generation:1}),configureMuxBoost:(b:any)=>{bridge=b;},create:async()=>{opens++;assert.equal(bridge.diagnosticSessionOptions().availableTools.length,4);return {id:"native-review",modelId:"fixture"};},release:async()=>{},cancel:async()=>{cancelled++;},send:async()=>{
    turns++;
    const context={providerId:"copilot" as const,sessionId:"native-review",turnId:"turn",projectPath:project},scope=await bridge.host.resolve(context);
    const task=providerTask("muxboost_read",{path:"muxboost-smoke.txt",lineStart:1,lineEnd:4},context,scope);
    const r=await bridge.host.execute(task,new AbortController().signal);assert.equal(r.status,"OK");
    await assert.rejects(()=>bridge.host.execute({...task,operation:"ANALYZE",profile:"HIGH"},new AbortController().signal));
    await assert.rejects(()=>bridge.host.resolve({...context,sessionId:"foreign"}));readOnly=true;
    return {text:reply,stopped:false};
  }};
  registerReviewGithub({handle:(n:string,f:Function)=>{handlers.set(n,f);}} as any,{provider,normalBridge:normalBridge as any,tools:()=>tools,enabled:async()=>true,busy:()=>false});
  const invoke=(n:string,v?:unknown)=>handlers.get("muxboost:"+n)!({},v);
  return {root,project,invoke,provider,get:()=>({turns,opens,cancelled,readOnly,restored:bridge===normalBridge}),reply:(text:string)=>{reply=text;}};
}
test("review preparation is inert; wrong/missing consent cannot open a session",async()=>{
  const f=await fixture(),p=await f.invoke("githubReviewPrepare","p");assert.equal(p.providerTurns,1);assert.equal(f.get().opens,0);assert.equal(f.get().turns,0);
  for(const v of [{},{consentId:p.consentId,consent:"yes"},{consentId:"wrong",consent:"RUN_ONE_READ_ONLY_COPILOT_TURN"}])await assert.rejects(()=>f.invoke("githubReviewRun",v));assert.equal(f.get().turns,0);
});
test("one consented fake turn stays read-only, one-use, same-session, restores normal bridge",async()=>{
  const f=await fixture(),p=await f.invoke("githubReviewPrepare","p"),r=await f.invoke("githubReviewRun",{consentId:p.consentId,consent:"RUN_ONE_READ_ONLY_COPILOT_TURN"});
  assert.equal(r.markerMatched,true);assert.equal(r.projectUnchanged,true);assert.equal(r.connectionUnchanged,true);assert.deepEqual(f.get(),{turns:1,opens:1,cancelled:0,readOnly:true,restored:true});assert.equal(await readFile(join(f.project,"muxboost-smoke.txt"),"utf8"),"MUXBOOST_REVIEW_MARKER\n");
  assert.ok(!JSON.stringify(r).includes("MUXBOOST_REVIEW_MARKER"));assert.ok(!("text" in r));await assert.rejects(()=>f.invoke("githubReviewRun",{consentId:p.consentId,consent:"RUN_ONE_READ_ONLY_COPILOT_TURN"}));assert.equal(f.get().turns,1);
});
test("bridge preparation rejects nondisposable directories and changed marker",async()=>{
  const f=await fixture(),p=await f.invoke("githubReviewPrepare","p");await writeFile(join(f.project,"muxboost-smoke.txt"),"changed\n");await assert.rejects(()=>f.invoke("githubReviewRun",{consentId:p.consentId,consent:"RUN_ONE_READ_ONLY_COPILOT_TURN"}));assert.equal(f.get().opens,0);
  const g=await fixture();await writeFile(join(g.project,"other.txt"),"extra\n");await assert.rejects(()=>g.invoke("githubReviewPrepare","p"));assert.equal(g.get().turns,0);
});
test("review first-use switches only master Off; subsequent explicit enable persists",async()=>{
  const f=await fixture(),store=join(f.root,"muxboost");
  await atomicJson(store,"preferences.json",{master:true,eco:{enabled:false,gpu:true},high:{enabled:true,gpu:false},localChat:{high:{gpu:true},ecoReviewer:{enabled:false,gpu:true}}});
  const s=new MuxBoostService(store,async()=>f.project,true);s.downloads.verify=async()=>false;await s.init();assert.equal(s.preferences.master,false);assert.equal(s.preferences.eco.gpu,true);assert.equal(s.preferences.localChat?.high.gpu,true);assert.equal(s.entitlement.source,"free-local");await assert.rejects(s.configure({master:true}),/not installed and verified/);assert.equal(s.preferences.master,true);await s.dispose();
  const r=new MuxBoostService(store,async()=>f.project,true);r.downloads.verify=async()=>false;await r.init();assert.equal(r.preferences.master,true);await r.dispose();
});
