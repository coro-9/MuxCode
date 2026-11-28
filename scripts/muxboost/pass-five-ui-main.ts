import {app,BrowserWindow,ipcMain} from "electron";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {randomUUID} from "node:crypto";
import {MuxBoostService} from "../../apps/desktop/src/main/muxboost/service.js";
async function main():Promise<void> {
app.disableHardwareAcceleration();
const out=resolve("scripts/muxboost/.build/pass-five-ui"),fixture=join(out,"fixture-"+randomUUID()),project=join(fixture,"project");
await mkdir(project,{recursive:true});await writeFile(join(project,"hello.txt"),"before\n");
app.setPath("userData",join(fixture,"electron"));app.setPath("sessionData",join(fixture,"electron"));await app.whenReady();
const win=new BrowserWindow({width:1360,height:1000,show:false,webPreferences:{preload:join(out,"preload.cjs"),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
const checks:Record<string,boolean>={},s=new MuxBoostService(join(fixture,"store"),async()=>project,true,e=>win.webContents.send("muxboost:event",e));
s.downloads.verify=async()=>true;s.artifacts.verify=async()=>true;s.downloads.states.high.state="READY";s.downloads.states.eco.state="READY";
s.tools.list=async()=>({files:["hello.txt"],truncated:false});s.runtime.unload=async()=>{};
let phase=0,answer="I updated hello.txt:1.",content="after\n";
s.runtime.complete=async(id,_gpu,_m,o:any)=>{o.signal.throwIfAborted();const text=id==="eco"?'{"status":"NO_ADDITIONAL_ISSUES","issues":[]}':o.schema?JSON.stringify(phase++===0?{tool:"WRITE_FILE",arguments:{relativePath:"hello.txt",content,reason:"Apply the requested disposable change"}}:{tool:"answer",arguments:{}}):answer;o.onToken?.(text);return {choices:[{message:{content:text},finish_reason:"stop"}]};};
const bind=(name:string,fn:(...a:any[])=>unknown)=>ipcMain.handle("muxboost:"+name,(e,...a)=>{if(e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame)throw Error("IPC_SENDER");return fn(...a);});
bind("snapshot",()=>s.snapshot());bind("configure",p=>s.configure(p));bind("thread",p=>s.thread(p));bind("chat",(p,t)=>s.chat(p,t));bind("stop",()=>s.stop());bind("decideLocalAction",(b,c)=>s.actions.decide(b,c));
let providerRuns=0;
bind("githubReviewPrepare",()=>({consentId:"fixture-consent",projectId:"p",prompt:"One read-only marker turn",providerTurns:1,notice:"Submits ONE GitHub turn; may consume usage."}));
bind("githubReviewRun",()=>{providerRuns++;throw Error("UI fixture must not run a provider turn");});
const js=(code:string)=>win.webContents.executeJavaScript(code),pause=()=>new Promise(r=>setTimeout(r,100));
const until=async(fn:()=>Promise<boolean>)=>{for(let i=0;i<80;i++){if(await fn())return;await pause();}throw Error("UI deadline");};
const has=(text:string)=>js(`document.body.innerText.includes(${JSON.stringify(text)})`);
const click=async(label:string)=>{await js(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!b||b.disabled)throw Error('Button unavailable: '+${JSON.stringify(label)});b.click()})()`);await pause();};
const check=(name:string,ok:boolean)=>{checks[name]=ok;if(!ok)throw Error(name);};
const draft=async(text:string)=>{await js(`(()=>{const t=document.querySelector('textarea[aria-label="Local message"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(text)});t.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause();};
const watchdog=setTimeout(()=>{console.error("UI watchdog");app.exit(1);},60000);
try {
  await win.loadFile(join(out,"index.html"));await until(()=>has("Review entitlement"));
  check("review label and initial master Off",await has("Review entitlement")&&!s.preferences.master);
  check("Eco critic Off and verifier always on",s.preferences.localChat?.ecoReviewer.enabled===false&&await has("Deterministic verification always runs"));
  check("truthful Meta/OpenAI previews",await has("Automatic local tool bridge deferred for installed App Server")&&await has("Preview ready"));
  await s.configure({master:true});await until(async()=>await js("!document.querySelector('.mb-top input').disabled && document.querySelector('.mb-top input').checked"));
  await click("Test GitHub MuxBoost bridge");check("GitHub consent preview inert",await has("I consent")&&providerRuns===0);await click("Cancel");
  await click("Open High local chat");await draft("Update hello.txt to after");await click("Send locally");await until(()=>has("Approval required"));
  check("reviewable Code Diff before mutation",await has("-before")&&await has("+after")&&(await readFile(join(project,"hello.txt"),"utf8"))==="before\n");
  win.setPosition(-10000,-10000);win.showInactive();await pause();
  await js("document.querySelector('.approval-card').scrollIntoView({block:'center'});true");
  await writeFile(join(out,"approval-wide.png"),(await win.webContents.capturePage()).toPNG());
  win.setSize(820,1000);await pause();check("820px approval no horizontal overflow",await js("document.documentElement.scrollWidth<=innerWidth"));await writeFile(join(out,"approval-narrow.png"),(await win.webContents.capturePage()).toPNG());
  await click("Approve change");await until(()=>has("Host action results:"));check("approved action changes fixture and shows verified truth",(await readFile(join(project,"hello.txt"),"utf8"))==="after\n"&&(await s.thread("p")).messages.at(-1)?.verification?.final.status==="PASS");
  phase=0;content="denied\n";answer="WRITE_FILE hello.txt was denied.";await draft("Change again");await click("Send locally");await until(()=>has("Approval required"));await click("Deny");await until(()=>has("DENIED"));check("Deny preserves bytes",(await readFile(join(project,"hello.txt"),"utf8"))==="after\n");
  phase=0;content="stopped\n";await draft("Change again then stop");await click("Send locally");await until(()=>has("Approval required"));await click("Stop");await until(()=>has("Stopped"));check("Stop cancels pending approval",s.actions.approvals().length===0&&(await readFile(join(project,"hello.txt"),"utf8"))==="after\n");
  await js("document.querySelectorAll('.mb-tool').forEach(d=>d.open=true);true");check("timeline and verification details visible",await has("Local verification")&&await has("Host · WRITE_FILE"));
  check("local chat has no cloud quota/account UI",!(await has("Weekly quota"))&&!(await has("Sign in")));
  const thread=await s.thread("p");await win.reload();await until(()=>has("Review entitlement"));await click("Local Chat");await until(()=>has("Host · WRITE_FILE"));check("persistent action transcript reloads",JSON.stringify(await s.thread("p"))===JSON.stringify(thread));
  await writeFile(join(out,"local-chat.png"),(await win.webContents.capturePage()).toPNG());check("no paid turn invoked",providerRuns===0);
  console.log(JSON.stringify({checks,count:Object.keys(checks).length}));
} catch(e) {console.error(e);process.exitCode=1;}
finally {clearTimeout(watchdog);await s.dispose();await writeFile(join(out,"results.json"),JSON.stringify(checks,null,2));win.destroy();app.exit(process.exitCode??0);}
}
void main().catch(e=>{console.error(e);app.exit(1);});
