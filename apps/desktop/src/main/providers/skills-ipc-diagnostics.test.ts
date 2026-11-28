import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerProviderIpc} from './ipc.js';
import type {ProviderCoordinator} from './core.js';
import type {BundledSkillStore} from './bundled-skill-store.js';

test('skills failure identifies provider/stage without leaking raw errors; recovery is not silenced',async()=>{
  const handlers=new Map<string,Function>(),logs:string[]=[];
  const scope={providerId:'kimi',connectionId:'synthetic',runtimeId:'fixture',generation:1};
  let fail=true;
  const adapter={connection:()=>scope,runtimeSkills:async()=>({scope,skills:[],unavailable:'Synthetic runtime unavailable'}),bundledSkills:async()=>{
    if(fail)throw Error('PRIVATE_PATH_AND_SECRET_SENTINEL');
    return {provider:'kimi',skills:[],dispatch:'unverified',dispatchDetail:'Synthetic',unavailable:null,fetchedAt:'synthetic'};
  }};
  const coordinator={subscribe:()=>()=>{},adapter:()=>adapter} as unknown as ProviderCoordinator;
  const original=console.warn;console.warn=(v)=>logs.push(String(v));
  const dispose=registerProviderIpc({handle:(name:string,fn:Function)=>handlers.set(name,fn)} as never,coordinator,()=>true,()=>{},undefined,{} as BundledSkillStore);
  try {
    await assert.rejects(handlers.get('provider:skills')!({},'kimi'),/^Error: The provider request failed\.$/);
    assert.deepEqual(logs.map(s=>JSON.parse(s)),[{event:'provider_skills_failure',providerId:'kimi',stage:'bundled-catalog',category:'unexpected'}]);
    assert.ok(!logs.join().includes('PRIVATE_PATH_AND_SECRET_SENTINEL'));
    fail=false;
    const recovered=await handlers.get('provider:skills')!({},'kimi');
    assert.equal(recovered.provider,'kimi');assert.deepEqual(recovered.skills,[]);
    assert.equal(logs.length,1);
    await assert.rejects(handlers.get('provider:skills')!({},'not-a-provider'),/invalid-input/);
  }finally{dispose();console.warn=original;}
});
