import test from 'node:test';
import assert from 'node:assert/strict';
import {registerPersonal} from './ipc.js';

test('watch grant IPC uses host picker, rechecks selection, and denies foreign task mutation', async () => {
  const handlers = new Map<string, (...args: any[]) => any>();
  let selected = 'bot1', picked: string | null = null, changeSelection = false;
  const calls: unknown[] = [];
  const registration = registerPersonal({handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn)} as never, {
    store: {onChange: () => () => undefined, committedSnapshot: async () => ({selectedBotId: selected, bots: [{id:'bot1',enabled:true,archivedAt:null}]}),
      detail: async () => ({tasks:[{id:'task1'}]}), snapshot: async () => ({turns:[],tasks:[]}), persistenceState: () => 'saved'},
    runtime: {liveTurnId: () => null}, scheduler: {}, providers: {subscribe: () => () => undefined, list: () => []}, emit: () => undefined,
    localStatus: async () => ({ok:true,reason:null}),
    pickWatchFile: async () => { if(changeSelection) selected='bot2'; return picked; },
    watches: {create: async (...args: unknown[]) => {calls.push(args);return {bot:{id:'bot1',enabled:true,archivedAt:null,engine:{kind:'local'}}};}, revoke: async (...args:unknown[]) => {calls.push(args);}},
  } as never);
  const invoke = (method: string, input: unknown) => handlers.get('personal:'+method)!(null,input);
  try {
    assert.deepEqual(await invoke('watchCreate',{botId:'bot1',prompt:'Track metadata',path:'C:/private.txt'}),{ok:true,value:null});
    assert.equal(calls.length,0,'cancel does not create a grant');
    picked='C:/synthetic/fixture.txt'; changeSelection=true;
    assert.equal((await invoke('watchCreate',{botId:'bot1',prompt:'Track metadata'})).ok,false);
    assert.equal(calls.length,0,'selection changed while picker was open');
    selected='bot1';changeSelection=false;
    assert.equal((await invoke('watchCreate',{botId:'bot1',prompt:'Track metadata',path:'C:/private.txt'})).ok,true);
    assert.deepEqual(calls,[['bot1','Track metadata','C:/synthetic/fixture.txt']]);
    for(const method of ['watchRevoke','taskDelete','taskUpdate']) assert.equal((await invoke(method,{botId:'bot1',taskId:'foreign',enabled:false})).ok,false);
    assert.equal(calls.length,1);
  } finally {registration.dispose();}
});
