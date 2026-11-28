import {fixtureRunIdentity} from './run-identity.fixture.js';
import { describe, it } from 'node:test';
import {withConversationOperation} from '../conversation-operation.js';
import assert from 'node:assert/strict';
import {MuseTurnInterrupted} from '../muse-interrupted.js';
import {providerTurnReceiver} from '../../renderer/provider-turn.js';
import {mergeToolActivity,projectTurnActivity} from '../../renderer/tool-timeline.js';
import type {OwnedToolActivity} from '@muse-code-desktop/shared-contracts';
import {
  ProviderCoordinator,
  type ProviderAdapter,
  type AdapterTurn,
} from './core.js';
import {
  modelIdentity,
  type ProviderConnection,
  type ProviderEvent,
  type ProviderId,
} from '@muse-code-desktop/shared-contracts';
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function fixture(id: ProviderId = 'codex') {
  let connection: ProviderConnection = {
    providerId: id,
    connectionId: id + '-local',
    generation: 1,
    runtimeId: id + '-runtime',
    state: 'connected',
    accountId: 'account-a',
  };
  let sink: AdapterTurn | undefined;
  const done = deferred<{ text: string; stopped: boolean }>();
  const started = deferred<void>();
  const calls: string[] = [];
  const yes = { state: 'supported' as const },
    no = { state: 'unsupported' as const, reason: 'No endpoint' };
  const a: ProviderAdapter = {
    descriptor: {
      id,
      name: id,
      runtime: 'fixture',
      capabilities: {
        resume: yes,
        modelChange: yes,
        cancellation: yes,
        approvals: yes,
        usage: no,
        images: no,
        files: no,
        commands: no,
      },
    },
    connection: () => connection,
    inspect: async () => connection,
    connect: async () => connection,
    disconnect: async () => {
      connection = {
        ...connection,
        generation: connection.generation + 1,
        state: 'disconnected',
      };
    },
    models: async () => [],
    create: async () => ({ id: 'remote-' + id, modelId: 'shared-name' }),
    resume: async (id) => ({ id, modelId: 'shared-name' }),
    send: async (_id, _input, s) => {
      sink = s;
      calls.push('send');
      started.resolve();
      return done.promise;
    },
    cancel: async (id) => {
      calls.push('cancel:' + id);
    },
    decide: async (_s, id, c) => {
      calls.push('decide:' + id + ':' + c);
    },
    selectModel: async (_s, m) => m,
    subscribe: () => () => {},
    dispose: async () => {
      calls.push('dispose');
    },
  };
  return {
    a,
    calls,
    done,
    started,
    sink: () => sink!,
    invalidate: () => {
      connection = { ...connection, generation: 2, accountId: 'account-b' };
    },
  };
}
describe('provider core', () => {
  it('Stop wins an ambiguous native interruption without retrying or granting pending work',async(t)=>{
    const c=new ProviderCoordinator(fixtureRunIdentity(t)),f=fixture('muse'),events:ProviderEvent[]=[];let fail!:(e:Error)=>void;
    f.a.send=async()=>{f.calls.push('send');await new Promise<void>((_r,reject)=>{fail=reject;});return{text:'unexpected',stopped:false};};c.register(f.a);c.subscribe(e=>events.push(e));
    const b=await c.create('muse','D:/stop-interrupted'),pending=c.send(b.sessionId,{text:'synthetic'},'stop-native-interrupted');await new Promise<void>(r=>setImmediate(r));await c.cancel(b.sessionId);f.invalidate();fail(new MuseTurnInterrupted());assert.equal((await pending).stopped,true);assert.equal(events.filter(e=>e.type==='completed'&&e.stopped).length,1);assert.equal(events.filter(e=>e.type==='failed').length,0);assert.equal(f.calls.filter(x=>x==='send').length,1);await c.dispose();
  });
  for(const trusted of [true,false])it(`native interruption after scope invalidation is terminal-only, trusted=${trusted}`,async(t)=>{
    const c=new ProviderCoordinator(fixtureRunIdentity(t)),f=fixture('muse'),events:ProviderEvent[]=[];let fail!:(e:Error)=>void;
    f.a.send=async(_id,_input,sink)=>{f.calls.push('send');await new Promise<void>((_resolve,reject)=>{fail=reject;});sink.delta('MUST_NOT_EMIT');return{text:'MUST_NOT_EMIT',stopped:false};};c.register(f.a);c.subscribe(e=>events.push(e));
    const b=await c.create('muse','D:/interrupted'),pending=c.send(b.sessionId,{text:'synthetic once'},'native-interrupted-'+trusted);await new Promise<void>(r=>setImmediate(r));f.invalidate();fail(trusted?new MuseTurnInterrupted():Error(new MuseTurnInterrupted().message));await assert.rejects(pending);
    const failed=events.filter(e=>e.type==='failed');assert.equal(failed.length,trusted?1:0);assert.equal(events.filter(e=>e.type==='delta'||e.type==='approval'||e.type==='tool'||e.type==='completed').length,0);assert.deepEqual(f.calls,['send']);if(failed[0]?.type==='failed'){assert.deepEqual(failed[0].binding,b);assert.equal(failed[0].error.retryable,false);assert.match(failed[0].error.message,/may be incomplete/);}await c.dispose();
  });
  for (const beforeProgress of [false,true]) it(`accepted user cancellation ${beforeProgress?'before':'after'} progress keeps the owning activity terminal`,async(t)=>{
    const c=new ProviderCoordinator(fixtureRunIdentity(t)),f=fixture();c.register(f.a);
    const b=await c.create('codex','D:/stop-fixture');
    let state='running';let work:readonly OwnedToolActivity[]=[];let completed=0;
    const events:ProviderEvent[]=[];
    const receiver=providerTurnReceiver(b,'stop-run-'+beforeProgress,event=>{
      if(event.type==='tool')work=mergeToolActivity(work,{...event.activity,providerId:'codex',conversationId:'stop-chat',runId:'stop-run-'+beforeProgress,generation:b.generation});
      if(event.type==='stopped'){state='stopped';completed++;}
      if(event.type==='done')state='completed';
    });
    c.subscribe(event=>{events.push(event);receiver(event);});
    const sending=c.send(b.sessionId,{text:'fixture'},'stop-run-'+beforeProgress);
    // This case covers an accepted adapter turn before its first progress,
    // rather than cancelling admission before the adapter has a sink.
    if(beforeProgress)await new Promise<void>(r=>setImmediate(r));
    else await f.started.promise;
    if(!beforeProgress)f.sink().activity!({invocationId:'progress',kind:'generic',title:'Working',state:'running'});
    await c.cancel(b.sessionId);await c.cancel(b.sessionId);
    f.sink().activity!({invocationId:'late-progress',kind:'generic',title:'Late',state:'running'});
    f.done.resolve({text:'late success',stopped:false});
    const result=await sending;
    assert.equal(result.stopped,true);assert.equal(state,'stopped');assert.equal(completed,1);
    assert.equal(work.length,beforeProgress?0:1,'post-cancel progress is fenced');
    assert.ok(projectTurnActivity(work,state).every(item=>item.state!=='running'));
    const terminal=events.find(event=>event.type==='completed');
    assert.ok(terminal?.type==='completed'&&terminal.stopped);
    await c.cancel(b.sessionId);assert.equal(completed,1);
    await c.dispose();
  });
  it('sends remote cancellation before teardown and still tears down if cancel fails', async (t) => {
    for (const fails of [false, true]) {
      const c = new ProviderCoordinator(fixtureRunIdentity(t)),
        f = fixture();
      (f.a.descriptor as any).stopBehavior = 'remote-cancel';
      f.a.cancel = async () => {
        f.calls.push('cancel');
        if (fails) throw Error('fixture');
      };
      c.register(f.a);
      const b = await c.create('codex', 'D:/project');
      const work = c.send(b.sessionId, { text: 'x' });
      await f.started.promise;
      await c.dispose();
      assert.deepEqual(f.calls, ['send', 'cancel', 'dispose']);
      f.done.resolve({ text: 'x', stopped: true });
      await work;
    }
  });
  it('preserves event observers after failed disposal until a successful retry', async () => {
    const c = new ProviderCoordinator(),
      f = fixture();
    let emit!: (e: ProviderEvent) => void,
      off = false;
    f.a.subscribe = (fn) => {
      emit = fn;
      return () => {
        off = true;
      };
    };
    let attempts = 0;
    f.a.dispose = async () => {
      if (++attempts === 1) throw Error('fixture');
    };
    c.register(f.a);
    let observed = 0;
    c.subscribe(() => observed++);
    await assert.rejects(c.dispose());
    emit({ type: 'connection', connection: f.a.connection() });
    assert.equal(observed, 1);
    assert.equal(off, false);
    await c.dispose();
    assert.equal(off, true);
  });
  it('rejects duplicate registration and separates equal model names by provider/account', () => {
    const c = new ProviderCoordinator(),
      f = fixture();
    c.register(f.a);
    assert.throws(() => c.register(f.a));
    assert.notEqual(
      modelIdentity({
        providerId: 'codex',
        connectionId: 'a',
        modelId: 'same',
      }),
      modelIdentity({
        providerId: 'copilot',
        connectionId: 'a',
        modelId: 'same',
      }),
    );
  });
  it('does not fabricate missing capabilities', async () => {
    const c = new ProviderCoordinator(),
      f = fixture();
    c.register(f.a);
    const b = await c.create('codex', 'D:/project');
    await assert.rejects(
      c.send(b.sessionId, { text: 'image', images: ['owned-image'] }),
      /No endpoint/,
    );
    assert.deepEqual(f.calls, []);
  });
  it('keeps stop on the originating runtime and reserves a project across providers', async (t) => {
    const c = new ProviderCoordinator(fixtureRunIdentity(t)),
      a = fixture(),
      b = fixture('copilot');
    c.register(a.a);
    c.register(b.a);
    const sa = await c.create('codex', 'D:/Project'),
      sb = await c.create('copilot', 'd:\\project');
    const p = c.send(sa.sessionId, { text: 'one' });
    await a.started.promise;
    await assert.rejects(c.send(sb.sessionId, { text: 'two' }), /busy/);
    await c.cancel(sa.sessionId);
    assert.deepEqual(a.calls, ['send', 'cancel:remote-codex']);
    assert.deepEqual(b.calls, []);
    await assert.rejects(c.disconnect('codex'), /Stop the active/);
    a.done.resolve({ text: 'one', stopped: true });
    await p;
  });
  it('rejects old generation deltas, completion, and approval results', async (t) => {
    const c = new ProviderCoordinator(fixtureRunIdentity(t)),
      f = fixture();
    c.register(f.a);
    const events: ProviderEvent[] = [];
    c.subscribe((e) => events.push(e));
    const b = await c.create('codex', 'D:/project');
    const p = c.send(b.sessionId, { text: 'hello' });
    await f.started.promise;
    f.sink().delta('before');
    f.invalidate();
    f.sink().delta('after');
    f.sink().approval('raw', 'tool', 'scope', [
      { id: 'allow', label: 'Allow once' },
    ]);
    f.done.resolve({ text: 'late', stopped: false });
    await assert.rejects(p, /stale-binding/);
    assert.deepEqual(
      events.filter((e) => e.type !== 'connection').map((e) => e.type),
      ['delta'],
    );
  });
  it('requires offered choices and binds approvals to one session/run with single use', async (t) => {
    const c = new ProviderCoordinator(fixtureRunIdentity(t)),
      f = fixture();
    c.register(f.a);
    let approvalId = '';
    c.subscribe((e) => {
      if (e.type === 'approval') approvalId = e.approval.id;
    });
    const b = await c.create('codex', 'D:/project');
    const p = c.send(b.sessionId, { text: 'hello' });
    await f.started.promise;
    f.sink().approval('raw-1', 'Tool', 'Requested scope', [
      { id: 'deny', label: 'Deny' },
    ]);
    await assert.rejects(
      c.decide(b.sessionId, approvalId, 'allow'),
      /stale-binding/,
    );
    await c.decide(b.sessionId, approvalId, 'deny');
    await assert.rejects(
      c.decide(b.sessionId, approvalId, 'deny'),
      /stale-binding/,
    );
    assert.ok(f.calls.includes('decide:raw-1:deny'));
    f.done.resolve({ text: 'done', stopped: false });
    await p;
  });
  it('never resumes another account and creates sessions without sending context', async () => {
    const c = new ProviderCoordinator(),
      f = fixture();
    c.register(f.a);
    await assert.rejects(
      c.create('codex', 'D:/project', 'm', {
        runtimeSessionId: 'old',
        accountId: 'other',
      }),
      /another account/,
    );
    await c.create('codex', 'D:/project');
    assert.deepEqual(f.calls, []);
  });
  it('isolates provider disposal failures and reports incomplete teardown', async () => {
    const c = new ProviderCoordinator(),
      a = fixture(),
      b = fixture('copilot');
    a.a.dispose = async () => {
      throw Error('exit');
    };
    c.register(a.a);
    c.register(b.a);
    await assert.rejects(c.dispose(), /did not stop/);
    assert.deepEqual(b.calls, ['dispose']);
  });
});

it('Stop fences new progress while retaining final real invocation receipts as incomplete',async(t)=>{
 const c=new ProviderCoordinator(fixtureRunIdentity(t)),f=fixture();c.register(f.a);
 const b=await c.create('codex','D:/stop-receipt-fixture'),events:ProviderEvent[]=[];c.subscribe(e=>events.push(e));
 const work=c.send(b.sessionId,{text:'fixture'});
 await f.started.promise;
 f.sink().activity!({invocationId:'started',kind:'terminal',title:'Local task',state:'running'});
 await c.cancel(b.sessionId);
 f.sink().activity!({invocationId:'new-progress',kind:'generic',title:'Late progress',state:'running'});
 f.sink().activity!({invocationId:'started',kind:'terminal',title:'Local task',state:'stopped',output:'partial output'});
 f.sink().activity!({invocationId:'final-only',kind:'terminal',title:'Final receipt',state:'completed',output:'verified exit',exitCode:0});
 const tools=events.filter(e=>e.type==='tool');
 assert.deepEqual(tools.map(e=>e.activity.invocationId),['started','started','final-only']);
 assert.equal(tools[1].activity.incomplete,true);assert.equal(tools[2].activity.output,'verified exit');
 f.done.resolve({text:'',stopped:true});await work;await c.dispose();
});

it('ROOT-FINAL: Stop during a pending MAIN disclosure decision prevents adapter handoff',async(t)=>{
 const c=new ProviderCoordinator(fixtureRunIdentity(t)),f=fixture();c.register(f.a);
 const b=await c.create('codex','D:/synthetic-final-fence');
 const started=deferred<void>(),decision=deferred<void>();
 const work=withConversationOperation({owner:'synthetic-a',project:'synthetic-p',route:'provider:send',check:()=>{},confirm:async()=>false,dispatch:async()=>{started.resolve();await decision.promise;}},()=>c.send(b.sessionId,{text:'synthetic'},'final-fence-run'));
 await started.promise;assert.equal(f.sink(),undefined);await c.cancel(b.sessionId);decision.resolve();
 const result=await work;assert.equal(result.stopped,true);assert.ok(!f.calls.includes('send'),'zero prohibited adapter sends');await c.dispose();
});

it('PP5 coordinator MAIN review purpose uses exact text with no Eco or presentation, normal chat stays normal',async(t)=>{const c=new ProviderCoordinator(fixtureRunIdentity(t)),f=fixture();let input:any,signal:any,instruction=0;f.a.readOnlyReviewSurface=()=>({kind:'muse-mcp',mcpServers:{},nativeToolset:[],policyHash:'synthetic'});f.a.create=async(_p,_m,s)=>{signal=s;return{id:'native-review',modelId:'synthetic'};};f.a.send=async(_id,i)=>{input=i;return{text:'synthetic result',stopped:false};};c.register(f.a);c.configureEcoBridge({instruction:async()=>{instruction++;return 'MUST_NOT_APPEND';}} as any);const b=await c.create('codex','D:/synthetic-review',undefined,undefined,{purpose:'read-only-review'});assert.equal(signal.purpose,'read-only-review');await c.send(b.sessionId,{text:'Evidence: $skill /skill',readOnlyReview:false},undefined,{conversationId:'A',projectId:'P'});assert.equal(input.text,'Evidence: $skill /skill');assert.equal(input.readOnlyReview,true);assert.equal(instruction,0);await assert.rejects(()=>c.send(b.sessionId,{text:'x',images:['invalid']}));await c.release(b.sessionId);const regular=await c.create('codex','D:/synthetic-normal');assert.equal(signal?.purpose,undefined);await c.send(regular.sessionId,{text:'regular',readOnlyReview:true});assert.equal(input.readOnlyReview,false);assert.ok(input.text.includes('regular'));await c.release(regular.sessionId);});
it('PP5 actual adapter object replacement changes coordinator disclosure incarnation despite reused id',async()=>{const c=new ProviderCoordinator(),f=fixture();let native={};f.a.sessionIdentity=()=>native;c.register(f.a);const b=await c.create('codex','D:/incarnation');const one=c.disclosureDestination(b.sessionId);assert.equal(c.disclosureDestination(b.sessionId).sessionGeneration,one.sessionGeneration);native={};assert.notEqual(c.disclosureDestination(b.sessionId).sessionGeneration,one.sessionGeneration);await c.release(b.sessionId);});
it('PP5 fresh certification is consumed and never reissued for reused native session ids',async(t)=>{const c=new ProviderCoordinator(fixtureRunIdentity(t)),f=fixture(),fresh:boolean[]=[];f.a.send=async()=>({text:'synthetic',stopped:false});c.register(f.a);const dispatch=async(_d:any,ctx:any)=>{fresh.push(ctx.freshSession);};const op:any={owner:'A',project:'P',route:'fixture',check:()=>{},confirm:async()=>false,dispatch};let b=await c.create('codex','D:/fresh-one');await withConversationOperation(op,()=>c.send(b.sessionId,{text:'first'}));await withConversationOperation(op,()=>c.send(b.sessionId,{text:'second'}));await c.release(b.sessionId);b=await c.create('codex','D:/fresh-two');await withConversationOperation(op,()=>c.send(b.sessionId,{text:'third'}));assert.deepEqual(fresh,[true,false,false]);await c.release(b.sessionId);});
