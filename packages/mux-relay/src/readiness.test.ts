import {test,after} from 'node:test';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';
import {makeFixtureRelay,simulateConsent} from './fixture-run.js';
import {RelayStore} from './store.js';
import {MuxRelayService} from './service.js';
import {createMuxRelayServer} from './server.js';
import {startPoller} from './telegram.js';
const d={id:'dev_readiness_fixture',secret:'synthetic-proof-only-000000000000'};
const headers={'x-mux-device-id':d.id,'x-mux-device-proof':d.secret};
const call=(h:any,p:string,b:any={})=>h.service.dispatch('POST',p,{},headers,b);
const defer=()=>{let resolve!:(x:any)=>void;const promise=new Promise<any>(r=>resolve=r);return{promise,resolve};};
async function setup(file?:string){const h=makeFixtureRelay();if(file){h.store=new RelayStore(file);(h.service as any).deps.store=h.store;}await h.service.dispatch('POST','/v1/device/register',{},{},{deviceId:d.id,deviceSecret:d.secret});return h;}
async function begin(h:any){return (await call(h,'/v1/link/begin',{botRef:'bot-readiness'})).json.txId;}
async function active(h:any){const tx=await begin(h);await simulateConsent(h,tx,{id:10101});return h.store.activeBindingForDevice(d.id)!;}
function message(update=501,text='SYNTHETIC_BODY'){return {update_id:update,message:{message_id:update+1,chat:{id:10101,type:'private'},from:{id:10101},text}};}
async function hook(h:any,u:any){(h.service as any).deps.webhookSecret='synthetic_webhook_secret';return h.service.dispatch('POST','/v1/hook/synthetic_webhook_secret',{},{},u);}
const root=fs.mkdtempSync(path.join(tmpdir(),'mux-relay-readiness-'));
after(()=>fs.rmSync(root,{recursive:true,force:true}));
fs.mkdirSync(root,{recursive:true});

test('R01 valid binding: one pending item, ACK, one explicit reply; foreign device and sender denied',async()=>{
 const h=await setup(),b=await active(h);await hook(h,message());await hook(h,message());const p=(await call(h,`/v1/bindings/${b.bindingId}/pending`)).json as any;assert.equal(p.deliveries.length,1);
 assert.equal((await h.service.dispatch('POST',`/v1/bindings/${b.bindingId}/pending`,{},{},{})).status,401);
 const foreign=message(502);foreign.message.from.id=20202;await hook(h,foreign);assert.equal(h.store.pendingFor(b.bindingId).records.length,1);
 await call(h,`/v1/bindings/${b.bindingId}/ack`,{ids:[p.deliveries[0].deliveryId]});assert.equal(h.store.pendingFor(b.bindingId).records.length,0);
 assert.equal(((await call(h,`/v1/bindings/${b.bindingId}/send`,{text:'SYNTHETIC_REPLY'})).json as any).state,'sent');assert.equal(h.tg.sent.filter(x=>x.text==='SYNTHETIC_REPLY').length,1);
});
test('R02 replay after ACK and relay store reload stays rejected across a replacement binding',async()=>{
 const file=path.join(root,'replay.json');const h=await setup(file),b=await active(h);const u=message();await hook(h,u);const ids=h.store.pendingFor(b.bindingId).records.map(x=>x.deliveryId);await call(h,`/v1/bindings/${b.bindingId}/ack`,{ids});await h.store.flush();await new Promise(r=>setImmediate(r));
 const restored=new RelayStore(file);h.store=restored;(h.service as any).deps.store=restored;await hook(h,u);assert.equal(restored.pendingFor(b.bindingId).records.length,0,'ACKed update must not re-enqueue after restart');
 await call(h,`/v1/bindings/${b.bindingId}/revoke`);const next=await active(h);await hook(h,u);assert.equal(restored.pendingFor(next.bindingId).records.length,0,'replay must not cross binding generation');
 await hook(h,message(503));assert.equal(restored.pendingFor(next.bindingId).records.length,1,'fresh current message still arrives');
});
test('R03 Cancel during awaited OIDC exchange wins; fresh subsequent link succeeds',async()=>{
 const h=await setup(),tx=await begin(h),held=defer(),entered=defer();const original=h.oidc.exchange.bind(h.oidc);h.oidc.exchange=async(...args:any[])=>{const identity=await (original as any)(...args);entered.resolve(null);await held.promise;return identity;};
 const completion=simulateConsent(h,tx,{id:10101});await entered.promise;assert.equal((await call(h,`/v1/link/${tx}/cancel`)).status,200);held.resolve(null);await completion;assert.equal(h.store.tx(tx)!.status,'cancelled');assert.equal(h.store.activeBindingForDevice(d.id),undefined);assert.equal(h.tg.sent.length,0);
 h.oidc.exchange=original;assert.ok(await active(h));
});
test('R04 Cancel of pending Start blocks late valid Start; next fresh fallback works',async()=>{
 const h=await setup();h.tg.failSend='error';const tx=await begin(h);await simulateConsent(h,tx,{id:10101});const payload=h.store.tx(tx)!.startPayload;await call(h,`/v1/link/${tx}/cancel`);h.tg.failSend=null;await hook(h,message(510,`/start ${payload}`));assert.equal(h.store.tx(tx)!.status,'cancelled');assert.equal(h.store.activeBindingForDevice(d.id),undefined);
 h.tg.failSend='error';const fresh=await begin(h);await simulateConsent(h,fresh,{id:10101});const nextPayload=h.store.tx(fresh)!.startPayload;h.tg.failSend=null;await hook(h,message(511,`/start ${nextPayload}`));assert.equal(h.store.tx(fresh)!.status,'active');
});
test('R05 link is not active while welcome delivery is undecided; Cancel stays authoritative',async()=>{
 const h=await setup(),tx=await begin(h),held=defer(),entered=defer();const tg=(h.service as any).deps.telegram,original=tg.fetchImpl;tg.fetchImpl=async(...args:any[])=>{if(String(args[0]).endsWith('/sendMessage')){entered.resolve(null);return held.promise;}return original(...args);};
 const completion=simulateConsent(h,tx,{id:10101});await entered.promise;const status=(await call(h,`/v1/link/${tx}/status`)).json as any;const cancel=await call(h,`/v1/link/${tx}/cancel`);held.resolve(new Response(JSON.stringify({ok:false,error_code:403}),{status:403}));await completion;
 assert.notEqual(status.status,'active','unconfirmed welcome must not show successful live connection');assert.equal(cancel.status,200);assert.equal(h.store.tx(tx)!.status,'cancelled');assert.equal(h.store.activeBindingForDevice(d.id),undefined);
});
test('R06 overlapping same callback exchanges once and creates one binding/welcome',async()=>{
 const h=await setup(),tx=await begin(h),held=defer(),entered=defer();const original=h.oidc.exchange.bind(h.oidc);let count=0;h.oidc.exchange=async(...a:any[])=>{count++;const value=await (original as any)(...a);entered.resolve(null);await held.promise;return value;};
 const a=simulateConsent(h,tx,{id:10101});await entered.promise;const b=h.service.dispatch('GET','/v1/oidc/callback',{state:h.store.tx(tx)!.state,code:'same-callback'},{},null);await new Promise(r=>setImmediate(r));held.resolve(null);await Promise.all([a,b]);assert.equal(count,1);assert.equal(h.store.tx(tx)!.status,'active');assert.equal(h.tg.sent.length,1);
});
test('R07 HTTP diagnostics never contain webhook token, transaction id or callback query values',async()=>{
 const h=await setup();const logs:string[]=[];const server=createMuxRelayServer(h.service,{log:x=>logs.push(x)});(h.service as any).deps.webhookSecret='synthetic_webhook_secret';
 const request=async(url:string,method='GET',body?:object)=>new Promise<void>((resolve,reject)=>{const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]) as any;req.url=url;req.method=method;req.headers={};const res={headersSent:false,writeHead(){this.headersSent=true;},end(){resolve();}};server.emit('request',req,res);setTimeout(()=>reject(Error('adapter timeout')),1000).unref();});
 await request('/v1/hook/synthetic_webhook_secret','POST',message(550,'/start'));await request('/v1/link/tx_synthetic_private/go');await request('/v1/oidc/callback?state=SYNTHETIC_STATE&code=SYNTHETIC_CODE&error=SYNTHETIC_ERROR');
 const out=logs.join('\n');assert.ok(!out.includes('synthetic_webhook_secret'));assert.ok(!out.includes('tx_synthetic_private'));assert.ok(!out.includes('SYNTHETIC_'));assert.match(out,/hook/);server.close();
});
test('R08 corrupt persisted store fails closed instead of silently resetting identity',()=>{
 const f=path.join(root,'corrupt.json');fs.writeFileSync(f,'{invalid');assert.throws(()=>new RelayStore(f));assert.equal(fs.readFileSync(f,'utf8'),'{invalid');
});
test('R09 persistence write failure cannot acknowledge successful registration or healthy readiness',async()=>{
 const target=path.join(root,'directory-not-a-file');fs.mkdirSync(target,{recursive:true});const h=makeFixtureRelay();const s=new RelayStore(null);(s as any).file=target;(h.service as any).deps.store=s;const r=await h.service.dispatch('POST','/v1/device/register',{},{},{deviceId:d.id,deviceSecret:d.secret});assert.notEqual(r.status,200);assert.notEqual((await h.service.dispatch('GET','/v1/health',{},{},null)).status,200);assert.throws(()=>s.setUpdateCursor(1));assert.equal(s.updateCursor(),0,'failed cursor persistence must not advance upstream offset');
});
test('R12 disabled OIDC visibly refuses approval redirect; forged webhook is refused',async()=>{
 const h=await setup();(h.oidc as any).enabled=false;const tx=await begin(h);const go=await h.service.dispatch('GET',`/v1/link/${tx}/go`,{},{},null);assert.equal(go.status,503);assert.equal(go.redirect,undefined);assert.equal(h.store.activeBindingForDevice(d.id),undefined);assert.equal((await h.service.dispatch('POST','/v1/hook/forged',{},{},message())).status,404);
});
test('R13 failed durable intake never advances polling cursor beyond failed update',async()=>{
 let cursor=0,attempts=0;const done=defer();let poller:any;const offsets:number[]=[];
 poller=startPoller({token:'synthetic',loadCursor:()=>cursor,saveCursor:c=>{cursor=c;},fetchImpl:(async(_u:any,i:any)=>{offsets.push(JSON.parse(i.body).offset);return new Response(JSON.stringify({ok:true,result:[message(700)]}));}) as typeof fetch,onUpdate:async()=>{attempts++;if(attempts===1)throw Error('synthetic disk failure');poller.stop();done.resolve(null);}});
 await done.promise;await new Promise(r=>setImmediate(r));assert.deepEqual(offsets,[0,0]);assert.equal(cursor,701);
});
test('R14 older binding revoke cannot erase replacement device association',async()=>{
 const h=await setup(),old=await active(h),fresh=await active(h);await call(h,`/v1/bindings/${old.bindingId}/revoke`);assert.equal(h.store.activeBindingForDevice(d.id)?.bindingId,fresh.bindingId);assert.equal((await call(h,`/v1/bindings/${old.bindingId}/pending`)).status,409);
});
test('R15 expired or superseded awaited callback cannot activate; current fresh link works',async()=>{
 for(const reason of ['expiry','superseded']){const h=await setup(),tx=await begin(h),held=defer(),entered=defer(),original=h.oidc.exchange.bind(h.oidc);h.oidc.exchange=async(...args:any[])=>{const r=await (original as any)(...args);entered.resolve(null);await held.promise;return r;};const completion=simulateConsent(h,tx,{id:10101});await entered.promise;if(reason==='expiry')h.store.tx(tx)!.expiresAt=Date.now()-1;else await begin(h);held.resolve(null);await completion;assert.notEqual(h.store.tx(tx)!.status,'active');assert.equal(h.store.activeBindingForDevice(d.id),undefined);h.oidc.exchange=original;assert.ok(await active(h));}
});
test('R16 legacy pending queue supplies replay receipt through upgrade and ACK',async()=>{
 const file=path.join(root,'legacy.json'),h=await setup(file),b=await active(h);await hook(h,message(720));await h.store.flush();const data=JSON.parse(fs.readFileSync(file,'utf8'));delete data.seenUpdates;fs.writeFileSync(file,JSON.stringify(data));h.store=new RelayStore(file);(h.service as any).deps.store=h.store;await call(h,`/v1/bindings/${b.bindingId}/ack`,{ids:h.store.pendingFor(b.bindingId).records.map(x=>x.deliveryId)});await hook(h,message(720));assert.equal(h.store.pendingFor(b.bindingId).records.length,0);
});
test('R17 out-of-order fresh update IDs remain accepted once and invalid IDs are ignored',async()=>{
 const h=await setup(),b=await active(h);await hook(h,message(900));await hook(h,message(850));await hook(h,message(900));await hook(h,message(-1));assert.equal(h.store.pendingFor(b.bindingId).records.length,2);
});
test('R18 omitted bot username resolves the real fallback target; unavailable bot lookup refuses linking',async()=>{
 const h=await setup();(h.service as any).botUsername=null;h.tg.failSend='error';const tx=await begin(h);await simulateConsent(h,tx,{id:10101});const status=(await call(h,`/v1/link/${tx}/status`)).json as any;assert.equal(new URL(status.chatUrl).pathname,'/'+h.tg.botUsername);
 const bad=await setup();(bad.service as any).botUsername=null;(bad.service as any).deps.telegram.fetchImpl=async()=>new Response('{"ok":false}',{status:503});assert.equal((await call(bad,'/v1/link/begin')).status,503);
});
