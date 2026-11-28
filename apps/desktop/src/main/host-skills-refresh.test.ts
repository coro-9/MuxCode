import {it} from 'node:test';
import assert from 'node:assert/strict';
import {HostService} from './host-service.js';
const deferred=<T>()=>{let resolve!:(v:T)=>void,reject!:(e:Error)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const session=(id='native')=>({sessionId:id,onApproval:()=>{},onApprovalError:()=>{}});
it('native turn lease starts before admission and survives local Stop until actual terminal settlement',async()=>{
 const host=new HostService(),raw=host as any,ack=deferred<any>(),terminal=deferred<any>(),frame=deferred<void>();raw.status={state:'ready'};raw.connection={command:async()=>({})};raw.sessions.set('local',{hostSessionId:'native',session:{...session(),sendUserTurn:()=>ack.promise}});
 const work=host.sendTurn('local','fixture',()=>{throw Error('Stopped output must be suppressed');});assert.equal(host.hasWork(),true);await assert.rejects(host.changeSkills(async()=>{}),/HOST_BUSY/);
 host.stopTurn('local');ack.resolve({turnId:'turn',completed:terminal.promise,async *items(){},async *deltas(){await frame.promise;yield{delta:'hidden'};}});await Promise.resolve();frame.resolve();assert.equal((await work).stopped,true);assert.equal(host.hasWork(),true);await assert.rejects(host.changeSkills(async()=>{}),/HOST_BUSY/);terminal.resolve({kind:'completed',params:{}});await Promise.resolve();assert.equal(host.hasWork(),false);
});
it('pending session open/resume and model/permission changes block a Skill refresh until settled',async()=>{
 for(const operation of ['open','resume','model','permission']){
  const host=new HostService(),raw=host as any,gate=deferred<any>();raw.status={state:'ready'};raw.client={startSession:()=>gate.promise,resumeSession:()=>gate.promise};raw.connection={command:()=>gate.promise};raw.sessions.set('local',{hostSessionId:'native',session:session()});
  const work=operation==='open'?host.openSession('/workspace'):operation==='resume'?host.resumeSession('native'):operation==='model'?host.selectModel('local','model'):host.setPermission('local','ask');void work.catch(()=>{});assert.equal(host.hasWork(),true);await assert.rejects(host.changeSkills(async()=>{}),/HOST_BUSY/);gate.reject(Error('fixture operation ended'));await assert.rejects(work);assert.equal(host.hasWork(),false);
 }
});
it('refresh admission withholds all new session and mutation operations',async()=>{
 const host=new HostService();(host as any).skillsChanging=true;await assert.rejects(host.openSession('/workspace'),/HOST_BUSY/);await assert.rejects(host.resumeSession('native'),/HOST_BUSY/);await assert.rejects(host.selectModel('local','x'),/HOST_BUSY/);await assert.rejects(host.setPermission('local','ask'),/HOST_BUSY/);await assert.rejects(host.sendTurn('local','x',()=>{}),/HOST_BUSY/);
});
