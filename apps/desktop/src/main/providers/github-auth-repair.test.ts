import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CopilotProvider} from './copilot.js';
import {FixturePeer,flush} from './fixtures.js';
import {ProviderFault} from './core.js';
import {officialCopilotHost,copilotCatalogFaultCode} from './copilot-auth.js';
import {subscriptionEnvironment} from './rpc.js';
import {BundledSkillStore} from './bundled-skill-store.js';
import {bundledSkillsFor} from '@muse-code-desktop/shared-contracts';
const auth={isAuthenticated:true,authType:'user',login:'synthetic-oauth-user',host:'https://github.com'};
const models={models:[{id:'a',name:'A'},{id:'b',name:'B'}]};
const deferred=<T>()=>{let resolve!:(v:T)=>void,reject!:(e:Error)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function peer(authenticated=true){const p=new FixturePeer();p.handlers.set('connect',()=>({ok:true,protocolVersion:3,version:'1.0.83'}));p.handlers.set('auth.getStatus',()=>authenticated?auth:{isAuthenticated:false});p.handlers.set('models.list',()=>models);return p;}
async function settle(p:CopilotProvider){for(let i=0;i<20&&p.connection().state!=='connected';i++)await flush();}
describe('IND-GITHUB-001 production lifecycle with synthetic stored OAuth only',()=>{
  for(const host of [undefined,null,'github.com','https://github.com','https://github.com/','https://GITHUB.com:443/'])it(`official host ${host}`,()=>assert.equal(officialCopilotHost(host),true));
  for(const host of ['http://github.com','https://github.com.evil.test','https://github.com@evil.test','https://u@github.com','https://github.com:444','https://github.com/api','https://github.com?x','https://github.com/#x','https://github.com/../','https://github.com\\x','https://%67ithub.com','https://enterprise.test',42])it(`rejects host ${host}`,()=>assert.equal(officialCopilotHost(host),false));
  it('already-stored OAuth becomes Connected only after catalog, with no login or turn',async()=>{
    const p=peer(),catalog=deferred<any>();p.handlers.set('models.list',()=>catalog.promise);let helpers=0;
    const provider=new CopilotProvider(async()=>p,'startup',()=>{helpers++;throw Error('unexpected login');});
    try{const started=provider.inspect();await flush();assert.equal(provider.connection().authentication,'signed-in');assert.equal(provider.connection().state,'connecting');assert.equal(provider.connection().catalogState,'loading');catalog.resolve(models);assert.equal((await started).state,'connected');assert.equal(helpers,0);assert.deepEqual(p.calls.map(x=>x.method),['connect','auth.getStatus','models.list']);}finally{await provider.dispose();}
  });
  it('pre-auth stale runtime is retired; helper completion creates fresh generation with stored OAuth',async()=>{
    let stored=false,helpers=0;const peers:FixturePeer[]=[],done=deferred<void>();
    const provider=new CopilotProvider(async()=>{const p=peer(stored);peers.push(p);return p;},'fresh',()=>{helpers++;return {completion:done.promise,cancel:async()=>{}};});
    try{await provider.inspect();const first=provider.connection();await provider.connect();assert.equal(helpers,1);const pre=peers.at(-1)!;stored=true;assert.equal((await pre.call('auth.getStatus')).isAuthenticated,false);done.resolve();await settle(provider);assert.equal(provider.connection().state,'connected');assert.equal(provider.connection().authentication,'signed-in');assert.ok(provider.connection().generation>first.generation);assert.notEqual(provider.connection().runtimeId,first.runtimeId);assert.equal(peers.length,3);assert.deepEqual(peers.at(-1)!.calls.map(c=>c.method),['connect','auth.getStatus','models.list']);}finally{await provider.dispose();}
  });
  it('Retry catalog failure creates fresh peer and consumes stored OAuth without browser',async()=>{
    const peers:FixturePeer[]=[];let helpers=0;const provider=new CopilotProvider(async()=>{const p=peer();if(!peers.length)p.handlers.set('models.list',()=>{throw new ProviderFault('transport');});peers.push(p);return p;},'retry',()=>{helpers++;throw Error();});
    try{await provider.inspect();assert.equal(provider.connection().authentication,'signed-in');assert.equal(provider.connection().connectionIssue,'catalog-unavailable');await provider.connect();assert.equal(provider.connection().state,'connected');assert.equal(peers.length,2);assert.equal(helpers,0);}finally{await provider.dispose();}
  });
  for(const [code,issue,access]of [['transport','catalog-unavailable','unknown'],['copilot-access-unavailable','access-unavailable','unavailable'],['copilot-policy-blocked','policy-blocked','policy-blocked']])it(`classifies ${code} separately from auth`,async()=>{
    const p=peer();p.handlers.set('models.list',()=>{throw new ProviderFault(code);});const provider=new CopilotProvider(async()=>p);try{const c=await provider.inspect();assert.equal(c.authentication,'signed-in');assert.equal(c.state,'attention');assert.equal(c.connectionIssue,issue);assert.equal(c.accessState,access);}finally{await provider.dispose();}
  });
  it('only exact authoritative catalog statements classify entitlement, never 403/plan/empty list',()=>{
    assert.equal(copilotCatalogFaultCode({message:'You are not licensed to use Copilot.'}),'copilot-access-unavailable');
    assert.equal(copilotCatalogFaultCode({data:{message:'You are not authorized to use this Copilot feature, it requires an enterprise or organization policy to be enabled.'}}),'copilot-policy-blocked');
    for(const x of [{code:403},{message:'Forbidden'},{copilotPlan:'free'},{message:'not licensed'},null])assert.equal(copilotCatalogFaultCode(x),'transport');
  });
  it('ambient token variants are stripped while normal OS identity remains for official OAuth',()=>{
    const source={PATH:'C:/Windows',USERPROFILE:'C:/synthetic-user',LOCALAPPDATA:'C:/synthetic-user/local',GH_TOKEN:'fake',github_token:'fake',COPILOT_GITHUB_TOKEN:'fake',GITHUB_HOST:'enterprise.test',NODE_OPTIONS:'bad'};
    const env=subscriptionEnvironment(source);assert.deepEqual(env,{PATH:source.PATH,USERPROFILE:source.USERPROFILE,LOCALAPPDATA:source.LOCALAPPDATA});assert.equal(source.GH_TOKEN,'fake');
  });
  for(const late of ['auth-required','connection-unavailable','catalog-failure'])it(`late old ${late} cannot overwrite a refreshed generation`,async()=>{
    const old=peer(),next=peer(),wait=deferred<any>();let count=0;
    old.handlers.set(late==='catalog-failure'?'models.list':'auth.getStatus',()=>wait.promise);
    const provider=new CopilotProvider(async()=>count++===0?old:next);
    try{const pending=provider.inspect();await flush();await provider.connect();const current=provider.connection();assert.equal(current.state,'connected');if(late==='auth-required')wait.resolve({isAuthenticated:false});else wait.reject(new ProviderFault('transport'));await pending;assert.deepEqual(provider.connection(),current);}finally{await provider.dispose();}
  });
  it('account status errors do not initiate another browser challenge',async()=>{
    let helpers=0;const provider=new CopilotProvider(async()=>{const p=peer();p.handlers.set('auth.getStatus',()=>{throw Error('opaque');});return p;},'unknown',()=>{helpers++;throw Error();});try{await provider.connect();assert.equal(helpers,0);assert.equal(provider.connection().connectionIssue,'auth-unavailable');assert.equal(provider.connection().state,'error');}finally{await provider.dispose();}
  });
  it('explicit Disconnect is not reclassified by an inadmissible catalog request',async()=>{
    const p=peer(),provider=new CopilotProvider(async()=>p);try{await provider.inspect();await provider.disconnect();const before=provider.connection();await assert.rejects(provider.models(),/auth-required/);assert.deepEqual(provider.connection(),before);assert.equal(before.authentication,'signed-in');assert.equal(before.connectionEnabled,false);}finally{await provider.dispose();}
  });
  it('failed helper and cancelled helper cannot later connect',async()=>{
    for(const cancel of [true,false]){const done=deferred<void>();let stored=false,cancels=0;const provider=new CopilotProvider(async()=>peer(stored),'helper',()=>({completion:done.promise,cancel:async()=>{cancels++;}}));try{await provider.connect();if(cancel){await provider.cancelConnect();stored=true;done.resolve();}else done.reject(Error('synthetic failure'));await flush();await flush();assert.notEqual(provider.connection().state,'connected');assert.ok(cancels>0);}finally{await provider.dispose();}}
  });
  it('five GitHub Skills and disabled toggle survive fresh runtime without other roots',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'mux-auth-skills-'));const store=new BundledSkillStore(dir);const peers:FixturePeer[]=[];
    const provider=new CopilotProvider(async()=>{const p=peer();p.handlers.set('session.create',x=>({sessionId:x.sessionId}));p.handlers.set('session.model.getCurrent',()=>({modelId:'a'}));p.handlers.set('session.metadata.activity',()=>({hasActiveWork:false}));p.handlers.set('session.queue.pendingItems',()=>({items:[],steeringMessages:[]}));peers.push(p);return p;},'skills',undefined,store);
    try{for(const s of bundledSkillsFor('copilot'))store.setEnabled('copilot',s.id,true);assert.equal(store.enabledIds('copilot').length,5);store.setEnabled('copilot',bundledSkillsFor('copilot')[0]!.id,false);const before=store.registration('copilot');assert.equal(store.list('copilot').skills.length,5);assert.equal(before.disabledSkills.length,1);await provider.inspect();await provider.create(dir,'a');await provider.disconnect();await provider.connect();await provider.create(dir,'a');assert.deepEqual(peers.at(-1)!.calls.find(x=>x.method==='session.create')!.params.skillDirectories,before.skillDirectories);assert.deepEqual(peers.at(-1)!.calls.find(x=>x.method==='session.create')!.params.disabledSkills,before.disabledSkills);assert.deepEqual(store.registration('copilot'),before);assert.equal(new Set(before.skillDirectories).size,before.skillDirectories.length);assert.ok(before.skillDirectories.every(x=>!x.includes('openai')&&!x.includes('meta')));}finally{await provider.dispose();rmSync(dir,{recursive:true,force:true});}
  });
});
