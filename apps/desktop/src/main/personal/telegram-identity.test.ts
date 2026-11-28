import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ensureDeviceProof} from './channels/relay-client.js';
import {createElectronVault, type PluginVault} from '../plugins/vault.js';
function fake(value: string | null, error?: string) {
  const writes: string[]=[];
  const vault: PluginVault={async retrieve(){if(error)throw Error(error);return value;},async store(_k,v){writes.push(v);},async remove(){throw Error('unexpected remove');}};
  return {vault,writes};
}
test('valid existing identity is reused without writing, even with creation permission',async()=>{
  for(const allowCreate of [false,true]){const f=fake('dev_original:'+ 's'.repeat(32));assert.deepEqual(await ensureDeviceProof(f.vault,{allowCreate}),{deviceId:'dev_original',secret:'s'.repeat(32)});assert.equal(f.writes.length,0);}
});
for(const error of ['VAULT_NOT_READY','VAULT_UNAVAILABLE','VAULT_READ_FAILED'])test(error+' never creates a replacement',async()=>{
  const f=fake(null,error);await assert.rejects(ensureDeviceProof(f.vault,{allowCreate:true}),new RegExp(error));assert.equal(f.writes.length,0);
});
test('malformed existing identity is preserved and rejected',async()=>{
  for(const value of ['', 'invalid', 'dev_short:abc']){const f=fake(value);await assert.rejects(ensureDeviceProof(f.vault,{allowCreate:true}),/IDENTITY_INVALID/);assert.equal(f.writes.length,0);}
});
test('absence cannot recreate a linked identity or create without explicit admission',async()=>{
  const f=fake(null);await assert.rejects(ensureDeviceProof(f.vault),/IDENTITY_MISSING/);await assert.rejects(ensureDeviceProof(f.vault,{allowCreate:false}),/IDENTITY_MISSING/);assert.equal(f.writes.length,0);
});
test('genuinely absent first-time identity can be explicitly created',async()=>{
  const f=fake(null),p=await ensureDeviceProof(f.vault,{allowCreate:true});assert.match(p.deviceId,/^dev_/);assert.equal(p.secret.length,43);assert.deepEqual(f.writes,[p.deviceId+':'+p.secret]);
});
test('actual encrypted-file vault propagates decryption failure without replacing ciphertext',async()=>{
  let writes=0;const vault=createElectronVault({root:'fixture',path:{join:(...p)=>p.join('/')},fs:{async mkdir(){},async writeFile(){writes++;},async readFile(){return Buffer.from('existing encrypted bytes');},async unlink(){throw Error('unexpected remove');}},safeStorage:{isEncryptionAvailable:()=>true,encryptString:()=>{throw Error('unexpected encryption');},decryptString:()=>{throw Error('wrong crypto root');}}});
  await assert.rejects(ensureDeviceProof(vault,{allowCreate:true}),/VAULT_READ_FAILED/);assert.equal(writes,0);
});
test('delayed vault read cannot admit creation before absence is established',async()=>{
  let resolve!:(v:string|null)=>void;let writes=0;const vault:PluginVault={retrieve:()=>new Promise(r=>{resolve=r;}),async store(){writes++;},async remove(){}};
  const p=ensureDeviceProof(vault,{allowCreate:true});await Promise.resolve();assert.equal(writes,0);resolve('dev_original:'+ 's'.repeat(32));await p;assert.equal(writes,0);
});
