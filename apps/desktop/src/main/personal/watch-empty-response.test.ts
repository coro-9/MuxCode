import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {JsonStore} from '@muse-code-desktop/persistence';
import {PersonalStore,PERSONAL_BLANK,type PersonalData,type PersonalProviderFacts} from './store.js';
import {PersonalFileWatches} from './file-watch.js';
import {PersonalAgentRuntime} from './runtime.js';

const facts:PersonalProviderFacts={providerId:'muse',providerLabel:'Meta',connectionId:'watch-empty-connection',generation:1,accountId:'watch-empty-account',accountLabel:'Fixture',plan:'test',accessState:'available',provenance:'subscription',reason:null,models:[{modelId:'fixture-model',displayName:'Fixture model'}]};

test('empty non-cancelled Muse watch response fails the turn and never reports completion',async()=>{
  const root=mkdtempSync(join(tmpdir(),'personal-watch-empty-')),file=join(root,'status.txt'),sandboxRoot=join(root,'sandbox');
  mkdirSync(sandboxRoot,{recursive:true});writeFileSync(file,'ready');
  let now=Date.now(),providerSends=0;const notifications:string[]=[];
  const store=new PersonalStore(new JsonStore<{version:1;data:PersonalData}>(join(root,'personal.json'),{version:1,data:structuredClone(PERSONAL_BLANK)}),{
    now:()=>now,id:(()=>{let n=0;return()=>`watch-empty-${++n}`;})(),providerFacts:async()=>facts,workspaceExists:async()=>true,
  });
  const {bot}=await store.createBot({requestId:'watch-empty-create',name:'Empty response monitor',color:'slate',engine:{kind:'provider',providerId:'muse',modelId:'fixture-model'},permissionPolicy:'ask'}).then(x=>x.detail);
  const scope={providerId:'muse',connectionId:facts.connectionId,generation:facts.generation,runtimeId:'fixture-runtime',accountId:facts.accountId};
  const providers:any={
    subscribe:()=>()=>undefined,
    adapter:()=>({connection:()=>({...scope,state:'connected',authentication:'signed-in',accessState:'available'})}),
    create:async()=>({sessionId:'fixture-session',runtimeSessionId:'fixture-native-session',providerId:'muse',modelId:'fixture-model',connectionId:facts.connectionId,accountId:facts.accountId}),
    markInternal:()=>undefined,binding:()=>({}),send:async()=>{providerSends++;return{text:'',stopped:false};},
    context:async()=>null,release:async()=>undefined,cancel:async()=>undefined,
  };
  const runtime=new PersonalAgentRuntime({store,providers,local:null,localReady:async()=>({ok:false,reason:'unused'}),projectPathFor:async()=>root,sandboxRoot,emit:()=>undefined,notify:(kind)=>{notifications.push(kind);}});
  const watches=new PersonalFileWatches({store,emit:()=>undefined,now:()=>now,runFollowUp:(turnId,context)=>runtime.run(turnId,context)});
  try{
    const task=(await watches.create(bot.id,'Summarize the new report',file,true)).tasks[0]!;
    now+=90_000;
    await watches.drainFollowUps();
    let data=await store.committedSnapshot();
    let saved=(await store.detail(bot.id)).tasks.find(item=>item.id===task.id)!;
    for(let i=0;i<100;i++){
      const turn=data.turns.find(item=>item.watchSource?.taskId===task.id);
      if(turn?.status==='failed'&&saved.watchGrant?.followUp?.outcome==='failed')break;
      await new Promise(resolve=>setTimeout(resolve,10));
      data=await store.committedSnapshot();
      saved=(await store.detail(bot.id)).tasks.find(item=>item.id===task.id)!;
    }
    data=await store.committedSnapshot();
    const turn=data.turns.find(item=>item.watchSource?.taskId===task.id)!;
    saved=(await store.detail(bot.id)).tasks.find(item=>item.id===task.id)!;
    assert.equal(providerSends,1);
    assert.equal(turn.status,'failed');
    assert.equal(turn.error?.code,'empty-response');
    assert.match(turn.error?.message??'',/empty response/i);
    assert.equal(saved.watchGrant?.followUp?.outcome,'failed');
    assert.equal(saved.watchGrant?.followUp?.deliveredRevision,null);
    assert.equal(data.conversations.find(item=>item.botId===bot.id)?.messages.some(message=>message.role==='assistant'),false);
    assert.ok(!notifications.includes('completed'));
    assert.ok(notifications.includes('failure'));
  }finally{
    watches.dispose();await runtime.dispose();rmSync(root,{recursive:true,force:true});
  }
});
