import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {JsonStore} from '@muse-code-desktop/persistence';
import {PersonalStore,PERSONAL_BLANK,type PersonalData} from './store.js';
import {validateChoiceDraft} from '../../shared/genui-choice.js';
const view={version:1,id:'view',blocks:[{id:'decision',type:'choice',mode:'single',prompt:'Pick a topic',options:[{id:'a',label:'Charts'},{id:'b',label:'Diagrams'}]}]};
async function fixture(){const dir=mkdtempSync(join(tmpdir(),'choice-admission-'));let i=0;const store=new PersonalStore(new JsonStore<{version:1;data:PersonalData}>(join(dir,'state.json'),{version:1,data:PERSONAL_BLANK}),{id:()=>`choice-${++i}`});const a=(await store.createBot({requestId:'a',name:'A',color:'slate',engine:{kind:'local'},permissionPolicy:'ask'})).detail.bot;const b=(await store.createBot({requestId:'b',name:'B',color:'slate',engine:{kind:'local'},permissionPolicy:'ask'})).detail.bot;const message=await store.appendAssistant(a.id,'```mux-view\n'+JSON.stringify(view)+'\n```',null,null,null);const source={messageId:message.id,viewId:message.id+':view',blockId:'decision',optionIds:['a'],botRevision:a.revision};return{dir,store,a,b,message,source,text:validateChoiceDraft(message.text,source,a.revision)!};}
test('choice uses ordinary durable send identity and rejects duplicates, foreign recipients and forged selections',async()=>{const f=await fixture();try{
  assert.ok(f.text);
  await assert.rejects(()=>f.store.beginTurn({botId:f.b.id,text:f.text,clientRequestId:'foreign',source:'chat',choiceSource:f.source}));
  await assert.rejects(()=>f.store.beginTurn({botId:f.a.id,text:f.text,clientRequestId:'forged',source:'chat',choiceSource:{...f.source,optionIds:['bad']}}));
  const input={botId:f.a.id,text:f.text,clientRequestId:'choice-send',source:'chat' as const,choiceSource:f.source};
  const first=await f.store.beginTurn(input);assert.equal(first.turn.source,'chat');assert.deepEqual(first.turn.choiceSource,f.source);
  assert.equal((await f.store.beginTurn(input)).duplicate,true);
  await assert.rejects(()=>f.store.beginTurn({...input,choiceSource:{...f.source,optionIds:['b']}}));
  await f.store.patchTurn(first.turn.id,t=>{t.status='completed';t.finishedAt=new Date().toISOString();});
  await assert.rejects(()=>f.store.beginTurn({...input,clientRequestId:'duplicate-card'}));
}finally{rmSync(f.dir,{recursive:true,force:true});}});
test('new bot revision or newer conversation message invalidates an old choice card',async()=>{const f=await fixture();try{
  await f.store.updateBot({botId:f.a.id,name:'Changed'});
  await assert.rejects(()=>f.store.beginTurn({botId:f.a.id,text:f.text,clientRequestId:'changed',source:'chat',choiceSource:f.source}));
  const revision=(await f.store.detail(f.a.id)).bot.revision;
  await f.store.appendAssistant(f.a.id,'A newer answer',null,null,null);
  await assert.rejects(()=>f.store.beginTurn({botId:f.a.id,text:f.text,clientRequestId:'stale',source:'chat',choiceSource:{...f.source,botRevision:revision}}));
}finally{rmSync(f.dir,{recursive:true,force:true});}});
