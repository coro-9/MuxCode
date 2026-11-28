import {it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {JsonStore} from '@muse-code-desktop/persistence';
import {PersonalStore,PERSONAL_BLANK,type PersonalData} from './store.js';
import {PersonalChannels} from './channels/runner.js';
import {createMemoryVault} from '../plugins/vault.js';

function fixture(prepareVault?:()=>Promise<void>,enabled=true,legacyRelayAvailable=true){
 const file=join(mkdtempSync(join(tmpdir(),'channel-startup-')),'personal.json');
 const data=structuredClone(PERSONAL_BLANK);
 data.config.channels.telegram.enabled=enabled;
 data.config.channels.telegram.transport='shared';
 data.config.channels.telegram.shared={bindingId:'bind_test',telegramUserId:'123',telegramName:'Synthetic',telegramUsername:null,botUsername:'test_bot',generation:1,linkedAt:'2026-01-01T00:00:00.000Z'};
 writeFileSync(file,JSON.stringify({version:1,data}));
 const store=new PersonalStore(new JsonStore<{version:1;data:PersonalData}>(file,{version:1,data:PERSONAL_BLANK}));
 // Historical relay lifecycle remains explicitly fixture-enabled. Production
 // supplies no relay URL; the separate preservation assertion below covers it.
 const channels=new PersonalChannels({store,runtime:{} as never,vault:createMemoryVault(),prepareVault,relayUrl:()=>legacyRelayAvailable?'https://relay.fixture.invalid':null});
 let starts=0,resumes=0;
 channels.telegramRelay.start=()=>{starts++;};
 channels.telegramLink.resume=()=>{resumes++;};
 return {store,channels,counts:()=>({starts,resumes})};
}
it('cold startup loads persisted enabled channels before reading config',async()=>{
 const f=fixture();assert.equal(f.store.config().channels.telegram.enabled,false);
 await f.channels.start();assert.deepEqual(f.counts(),{starts:1,resumes:1});await f.channels.dispose();
});
it('startup waits for the persistent vault before resuming a saved binding',async()=>{
 let release!:()=>void;const ready=new Promise<void>(r=>{release=r;});const f=fixture(()=>ready);
 const started=f.channels.start();await new Promise(r=>setTimeout(r,20));assert.equal(f.counts().starts,0);
 release();await started;assert.equal(f.counts().starts,1);await f.channels.dispose();
});
it('failed vault readiness cannot start channels or resume link activity',async()=>{
 const f=fixture(async()=>{throw Error('VAULT_UNAVAILABLE');});
 await assert.rejects(f.channels.start(),/VAULT_UNAVAILABLE/);assert.deepEqual(f.counts(),{starts:0,resumes:0});await f.channels.dispose();
});
it('disposal while vault initialization is pending prevents a late restart',async()=>{
 let release!:()=>void;const ready=new Promise<void>(r=>{release=r;});const f=fixture(()=>ready);
 const started=f.channels.start();await new Promise(r=>setTimeout(r,20));await f.channels.dispose();release();await started;assert.deepEqual(f.counts(),{starts:0,resumes:0});
});
it('saved disabled channel remains disabled after startup',async()=>{
 const f=fixture(undefined,false);await f.channels.start();assert.equal(f.counts().starts,0);assert.equal(f.store.config().channels.telegram.enabled,false);await f.channels.dispose();
});
it('production without a relay keeps historical shared binding dormant and unchanged',async()=>{
 const f=fixture(undefined,true,false);await f.store.snapshot();const before=f.store.config();
 await f.channels.start();assert.deepEqual(f.counts(),{starts:0,resumes:0});assert.deepEqual(f.store.config(),before);
 const view=await f.channels.view();assert.equal(view.channels.telegram.paired,null);assert.equal(view.channels.telegram.credentialSet,false);
 await f.channels.dispose();
});
