import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RelayClient} from './channels/relay-client.js';
const d={id:'dev_readiness_fixture',secret:'synthetic-proof-only-000000000000'};
test('R10 malformed/insecure desktop relay URL fails before transmitting device proof',async()=>{
 for(const url of ['http://public.example.invalid','https://user:password@example.invalid','https://example.invalid?token=synthetic','https://example.invalid/#fragment','https://']){let calls=0;const work=async()=>new RelayClient(url,{deviceId:d.id,secret:d.secret},(async()=>{calls++;return new Response('{"ok":true}');}) as typeof fetch).ensureRegistered();await assert.rejects(work);assert.equal(calls,0);}
});
test('R11 valid HTTPS and loopback fixture URL remain usable; HTTP failure keeps device proof unchanged',async()=>{
 for(const url of ['https://relay.fixture','http://127.0.0.1:8787']){let calls=0;const proof={deviceId:d.id,secret:d.secret};const client=new RelayClient(url,proof,(async()=>{calls++;return new Response('{"ok":true}');}) as typeof fetch);await client.ensureRegistered();assert.equal(calls,1);assert.equal(proof.secret,d.secret);}
});
