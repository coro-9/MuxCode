import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EcoLeaseHost,connectEcoLease} from './eco-revocation.js';

const revoked=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(signal.aborted){resolve();return;}
  const timer=setTimeout(()=>reject(Error('Revocation timeout')),1500);
  signal.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});
});
test('Eco OFF revokes every existing child and ON never restores an old lease',async()=>{
  let enabled=true;const host=new EcoLeaseHost(()=>enabled);
  try{
    const grant=await host.grant();assert.ok(grant);
    const a=await connectEcoLease(grant),b=await connectEcoLease(grant);
    assert.equal(a.signal.aborted,false);
    enabled=false;host.refresh();await Promise.all([revoked(a.signal),revoked(b.signal)]);
    assert.equal(await host.grant(),null);
    enabled=true;await assert.rejects(connectEcoLease(grant),/ECO_LEASE_UNAVAILABLE/);
    const fresh=await host.grant();assert.ok(fresh);assert.notEqual(fresh.token,grant.token);
    const c=await connectEcoLease(fresh);assert.equal(c.signal.aborted,false);c.close();
  }finally{host.dispose();}
});
test('MAIN shutdown and access expiry cancel children; invalid tokens cannot join',async()=>{
  let enabled=true;const host=new EcoLeaseHost(()=>enabled);
  try{
    const grant=await host.grant();assert.ok(grant);
    await assert.rejects(connectEcoLease({...grant,token:'00000000-0000-0000-0000-000000000000'}));
    const a=await connectEcoLease(grant);enabled=false;await revoked(a.signal);
    enabled=true;const next=await host.grant();assert.ok(next);const b=await connectEcoLease(next);host.dispose();await revoked(b.signal);
  }finally{host.dispose();}
});
test('missing lease fails closed without a network request',async()=>{
  await assert.rejects(connectEcoLease({endpoint:'',token:''}),/ECO_LEASE_REQUIRED/);
  const host=new EcoLeaseHost(()=>false);try{assert.equal(await host.grant(),null);}finally{host.dispose();}
});
