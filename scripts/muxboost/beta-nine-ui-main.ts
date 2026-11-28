import {app,BrowserWindow,ipcMain} from 'electron';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fixture} from './beta-nine-fixture.js';
import {addConversation,updateConversation,setDraft} from '@muse-code-desktop/domain/projects';
import {defaultProfile} from '@muse-code-desktop/domain/profile';
import {createTwoFilesPatch} from 'diff';
import {shaText} from '../../apps/desktop/src/main/muxboost/owned-paths.js';
async function main():Promise<void>{
app.disableHardwareAcceleration();
const out=resolve('scripts/muxboost/.build/beta9/ui'),shots=resolve('evidence/muxboost-beta9-ux-integration/screenshots');await mkdir(shots,{recursive:true});
console.log('fixture-start');let win:BrowserWindow;const f=await fixture(e=>{if(win&&!win.isDestroyed())win.webContents.send('muxboost:event',e);});console.log('fixture-ready');let cloudTurns=0;let prefs:any={lastConversationId:f.cloudId};
app.setPath('userData',join(f.root,'electron'));app.setPath('sessionData',join(f.root,'electron'));console.log('waiting-electron');await app.whenReady();console.log('electron-ready');
win=new BrowserWindow({title:'MuxCode',width:1360,height:960,show:false,webPreferences:{preload:join(out,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
const errors:string[]=[];win.webContents.on('console-message',(_e,level,message)=>{if(level>=2){errors.push(message);console.error('Renderer:',message);}});
const conn=(id:string)=>({providerId:id,connectionId:id+'-connection',accountId:'fixture',runtimeId:'fixture',generation:1,state:'connected',authentication:'authenticated'});
const names:any={muse:'Meta Muse',codex:'OpenAI Codex',copilot:'GitHub Copilot'};
const bind=(id:string,modelId:string)=>({...conn(id),sessionId:id+'-fixture-session',projectPath:f.project,modelId});
ipcMain.handle('review:call',async(_e,name,...args)=>{
 const [id,value]=args;
 if(name==='boot')return {snap:await f.deps.loadRegistry(),prefs,projectId:(await f.deps.loadRegistry()).conversations.find(c=>c.id===prefs.lastConversationId)?.projectId??f.projectId,conversationId:prefs.lastConversationId};
 if(name==='savePrefs'){prefs={...prefs,...id};return;}
 if(name==='listRecent')return f.deps.loadRegistry();
 if(name==='getProfile')return defaultProfile();
 if(name==='getNativeState')return null;
 if(name==='providerList')return Object.keys(names).map(id=>({descriptor:{id,name:names[id]},connection:conn(id)}));
 if(name==='providerModels')return [{...conn(id),modelId:id+'-model',displayName:id==='muse'?'Muse fixture':id==='codex'?'Codex fixture':'Copilot fixture'}];
 if(name==='providerSkills'||name==='skills'||name==='skillList')return {skills:[],bundled:[],fetchedAt:new Date().toISOString()};
 if(name==='providerUsage')return {...conn(id),state:'unavailable',buckets:[]};
 if(name==='providerContext')return {...conn(id),sessionId:value,modelId:id+'-model',state:'unavailable'};
 if(name==='providerCommandSnapshot')throw Error('No fixture commands');
 if(name==='updateConversation'){let r=await f.deps.loadRegistry();if(value.draft!==undefined)r=setDraft(r,id,value.draft,value.draftRevision);r=updateConversation(r,id,value);await f.deps.saveRegistry(r);return r.conversations.find(c=>c.id===id);}
 if(name==='addConversation'||name==='providerConversationNew'){let r=await f.deps.loadRegistry();const added=addConversation(r,id,name==='addConversation'?'Meta fixture chat':'New cloud fixture');r=added.registry;if(value?.providerId)r=updateConversation(r,added.conversation.id,{provider:value});await f.deps.saveRegistry(r);return r.conversations.at(-1);}
 if(name==='providerConversationOpen'){const c=(await f.deps.loadRegistry()).conversations.find(c=>c.id===id)!;if(c.localBackend)throw Error('Local entered cloud open');return bind(c.provider?.providerId as string,c.provider?.modelId as string);}
 if(name==='resumeSession'){if((await f.deps.loadRegistry()).conversations.find(c=>c.id===id)?.localBackend)throw Error('Local entered Meta resume');return {ok:true,sessionId:'muse-fixture-session',hostSessionId:'fixture',windowsPath:f.project};}
 if(name==='modelCatalog')return {models:[{id:'muse-model',label:'Muse fixture'}],effectiveModelId:'muse-model'};
 if(name==='selectModel')return {applied:true,effectiveModelId:value};
 if(name==='sendTurn'||name==='providerSend'){cloudTurns++;throw Error('Cloud inference prohibited');}
 if(name==='reportWork'||name==='emitNotification'||name==='providerUsageVisible')return;
 if(name==='getPermission')return {requested:'ask',effective:'ask'};
 console.log('unused fixture capability',name);return null;
});
const handle=(name:string,fn:(...args:any[])=>any)=>ipcMain.handle('muxboost:'+name,(_e,...args)=>fn(...args));
handle('snapshot',async()=>({...await f.service.snapshot(),diagnostics:{models:{eco:{path:'C:/fixture/models/eco/model.gguf',sha256:'e'.repeat(64)},high:{path:'C:/fixture/models/high/model.gguf',sha256:'a'.repeat(64)}},importWarnings:f.main.importWarnings}}));
handle('configure',p=>f.service.configure(p));handle('importLocalChats',()=>f.main.importLegacy());handle('newLocalConversation',id=>f.main.create(id));handle('openLocalConversation',id=>f.main.open(id));handle('sendLocalConversation',(id,text)=>f.main.send(id,text));handle('stopLocalConversation',id=>f.main.stop(id));handle('decideLocalAction',(b,c)=>f.service.actions.decide(b,c));handle('stop',()=>f.service.stop());
handle('githubReviewPrepare',()=>{throw Error('No provider test in author pass');});handle('preview',()=>Promise.resolve('Fixture local context'));
const js=(code:string)=>win.webContents.executeJavaScript(code),pause=(n=100)=>new Promise(r=>setTimeout(r,n));
const until=async(fn:()=>Promise<boolean>,label='UI condition',limit=200)=>{for(let i=0;i<limit;i++){if(await fn())return;await pause();}throw Error('Timed out: '+label);};
const has=(text:string)=>js(`document.body.innerText.includes(${JSON.stringify(text)})`);
const click=async(label:string)=>{await js(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}||b.querySelector('.pop-main')?.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)});if(!b||b.disabled)throw Error('Button unavailable: '+${JSON.stringify(label)});b.click()})()`);await pause();};
const picker=async()=>{await js(`document.querySelector('.model-trigger').click()`);await pause();};
const draft=async(text:string)=>{await js(`(()=>{const t=document.querySelector('#composer-input');if(!t)throw Error('No main composer');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(text)});t.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause();};
const snap=async(name:string)=>{await pause(250);await writeFile(join(shots,name+'.png'),(await win.webContents.capturePage()).toPNG());};
const checks:Record<string,boolean>={};const check=(name:string,ok:boolean)=>{if(!ok)throw Error(name);checks[name]=true;console.log('PASS',name);};
const watchdog=setTimeout(()=>{console.error('UI fixture timeout');app.exit(1);},240000);let realRuntime:any;
try {
 await f.service.configure({master:false});await win.loadFile(join(out,'index.html'));win.setPosition(-10000,-10000);win.showInactive();await until(()=>has('Cloud history stays here.'),'shell');console.log('font',await js(`JSON.stringify({font:getComputedStyle(document.body).font,family:getComputedStyle(document.body).fontFamily,stack:getComputedStyle(document.documentElement).getPropertyValue('--font-stack'),prose:getComputedStyle(document.documentElement).getPropertyValue('--font-prose')})`));await until(()=>js(`!!document.querySelector('.model-trigger')`),'picker');await picker();check('PICK-01 Off hides local model',!await has('MuxBoost Local'));await picker();
 await f.service.configure({master:true});await pause(900);await picker();await until(()=>has('MuxBoost Local'));await snap('main-picker-providers');await click('MuxBoost Local');await snap('main-picker-high');check('PICK-02 High selectable, Eco absent',await has('High Performance')&&!await has('Smart Eco System'));
 const before=(await f.deps.loadRegistry()).conversations.length;await click('High Performance');await until(()=>has('High Performance · Local'));check('PICK-03 creates exactly one local conversation',(await f.deps.loadRegistry()).conversations.length===before+1);check('PICK-05 no transferred history',!await has('Cloud history stays here.'));const localId=prefs.lastConversationId;
 check('CHAT-08 no cloud quota/auth UI',await js(`!document.querySelector('.profile-quota')&&!document.querySelector('.context-trigger')`));
 // One real CPU turn, driven through the actual main composer and Shell.
 const general=await f.main.create(null);prefs.lastConversationId=general.id;win.reload();await until(()=>has('High Performance · Local'),'general local shell');await until(()=>js(`!!document.querySelector('#composer-input')`));
 realRuntime=await f.real();await draft('Say hello in one short sentence.');const started=Date.now();await click('Send');await until(()=>js(`document.querySelectorAll('.msg.assistant').length>0`),'real High response',1000);
 const cpu=await f.main.open(general.id);check('CHAT-01 real High answer in main shell',cpu.messages.at(-1)?.role==='assistant');check('CHAT-02 actual CPU backend',realRuntime.backend==='CPU'||realRuntime.downloads?.states.high.backend==='CPU'||(await f.service.snapshot()).models.high.backend==='CPU');
 await writeFile(join(out,'cpu.json'),JSON.stringify({durationMs:Date.now()-started,answer:cpu.messages.at(-1)?.text,model:'High Performance',backend:'CPU'},null,2));await snap('main-local-cpu');await realRuntime.unload();f.simulated();prefs.lastConversationId=localId;win.reload();await until(()=>has('High Performance · Local'));await until(()=>js(`!!document.querySelector('#composer-input')`));
 f.state.steps=[{tool:'read_file_range',arguments:{path:'hello.txt',lineStart:1,lineEnd:1}},{tool:'APPLY_PATCH',arguments:{relativePath:'hello.txt',patch:createTwoFilesPatch('a/hello.txt','b/hello.txt','before\n','after\n'),expectedOldHash:shaText('before\n'),reason:'Review a disposable change'}},{tool:'answer',arguments:{}}];f.state.answer='I updated hello.txt:1.';
 await draft('Update hello.txt to after.');await click('Send');await until(()=>has('Approval required'),'patch approval');check('CHAT-04 approval is in normal main chat',await js(`!!document.querySelector('.approval-card')&&!!document.querySelector('#composer-input')&&!document.querySelector('.settings-view')`));await snap('main-approval');await click('Approve change');await until(()=>has('Host action results:'),'approved result');check('CHAT-04 patch applied',await readFile(join(f.project,'hello.txt'),'utf8')==='after\n');
 f.state.steps=[{tool:'WRITE_FILE',arguments:{relativePath:'hello.txt',content:'denied\n',reason:'Disposable deny review'}}];f.state.answer='The requested write was denied.';await draft('Change hello.txt again.');await click('Send');await until(()=>has('Approval required'));await click('Deny');await until(()=>has('DENIED'));check('CHAT-05 denied bytes unchanged',await readFile(join(f.project,'hello.txt'),'utf8')==='after\n');
 f.state.steps=[{tool:'WRITE_FILE',arguments:{relativePath:'hello.txt',content:'stopped\n',reason:'Disposable stop review'}}];await draft('Change and stop.');await click('Send');await until(()=>has('Approval required'));await click('Stop');await until(()=>has('Stopped'));check('CHAT-06 Stop cancels with no late write',f.service.actions.approvals().length===0&&await readFile(join(f.project,'hello.txt'),'utf8')==='after\n');await until(()=>js(`!document.querySelector('.approval-card')`),'cancelled approval removed');check('CHAT-06 stopped approval card removed',await js(`!document.querySelector('.approval-card')`));check('CHAT-07 verifier visible',await has('Verified locally')||await has('Local verification'));await js(`document.querySelectorAll('.tool-timeline-toggle').forEach(b=>{if(b.getAttribute('aria-expanded')==='false')b.click()});true`);await snap('main-local-timeline');
 const count=(await f.deps.loadRegistry()).conversations.length;await picker();await click('OpenAI Codex');await click('Codex fixture');await until(()=>has('Codex fixture'));check('PICK-04 local to cloud creates one new conversation',(await f.deps.loadRegistry()).conversations.length===count+1);check('PICK-05 cloud has no local transcript',!await has('Host action results:'));
 prefs.lastConversationId=localId;await win.reload();await until(()=>has('Host action results:'),'local relaunch history');check('PICK-06 restores full local messages on renderer relaunch',await has('High Performance · Local'));
 await click('Profile');await click('Settings');await until(()=>has('MuxBoost'));await click('MuxBoost');await until(()=>has('Subscription Assist'));check('SET-01 settings only',await js(`!document.querySelector('textarea')&&!document.querySelector('.tool-timeline')&&!document.querySelector('.approval-card')`));check('SET-02 no preview or legacy chat tabs',!await has('Send locally')&&!await has('Local assist preview')&&!await has('Local Chat'));check('SET-06 technical content absent',!await has('SHA-256')&&!await has('ripgrep')&&!await has('Voice')&&!await has('Test GitHub'));
 await snap('settings-wide');win.setSize(980,900);await pause();check('SET narrow no horizontal overflow',await js(`document.documentElement.scrollWidth<=innerWidth`));await snap('settings-narrow');await click('Manage local models ›');check('SET-05 model management reachable',await has('Installed'));await snap('model-management');
 await click('Runtime & Diagnostics');await until(()=>has('MuxBoost diagnostics'));await js(`Array.from(document.querySelectorAll('summary')).find(s=>s.textContent==='MuxBoost diagnostics').click();true`);await snap('diagnostics');check('SET-06 diagnostics relocated',await has('Models and performance')&&await has('Provider assist diagnostics'));
 check('BRAND-01 MuxCode title',win.getTitle()==='MuxCode'&&await js(`document.title==='MuxCode'`));check('CORE no cloud inference',cloudTurns===0);check('renderer no runtime errors',errors.length===0);
 await writeFile(join(out,'results.json'),JSON.stringify({checks,cloudTurns,errors},null,2));console.log('All UI checks passed');
}catch(error){console.error(error);await writeFile(join(out,'failure.json'),JSON.stringify({error:String(error),checks,errors,body:await js('document.body.innerText').catch(()=>null)},null,2));process.exitCode=1;}
finally{clearTimeout(watchdog);await realRuntime?.unload();await f.service.dispose();win.destroy();app.exit(process.exitCode??0);}


}
void main().catch(e=>{console.error(e);app.exit(1);});


