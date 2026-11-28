import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HostService } from '../host-service.js';
import type { AuthService } from '../auth-service.js';
import { MuseProvider } from './muse.js';
import { ProviderFault } from './core.js';
function setup(review=false) {
  let proven = true,
    ready = true;
  const calls: string[] = [];
  // Live host sessions visible to the adapter (HostService.sessions stand-in).
  let live: string[] = ['host-live'];
  const seen: Array<string | undefined> = [];
  let outage: string | null = null;
  let catalogModels: { id: string; label: string; isDefault: boolean; contextLimit: number | null }[] = [
    { id: 'live-model', label: 'Live model', isDefault: true, contextLimit: 123 },
  ];
  let gate: { resolve: () => void } | null = null;
  const host = {
    awake:async()=>{},withLiveHost:async<T>(work:()=>Promise<T>)=>work(),
    getStatus: () => ({ state: ready ? 'ready' : 'stopped' }),
    openSession: async (p: string) => {
      calls.push('open:' + p);
      if (!live.includes('local')) live.push('local');
      return { id: 'local', hostSessionId: 'official' };
    },
    resumeSession: async (id: string) => {
      calls.push('resume:' + id);
      if (!live.includes('resumed')) live.push('resumed');
      return { id: 'resumed', hostSessionId: id };
    },
    anyLiveSessionId: () => {
      const [first] = live;
      return first ?? null;
    },
    modelCatalog: async (id?: string) => {
      seen.push(id);
      if (id !== undefined && !live.includes(id)) throw new Error('HOST_UNKNOWN_SESSION');
      if (gate !== null) {
        const g = gate;
        await new Promise<void>((resolve) => {
          g.resolve = resolve;
        });
      }
      return {
        effectiveModelId: 'live-model',
        models: catalogModels,
        provider: '',
        source: 'host',
        profile: null,
        unavailable: outage,
      };
    },
    selectModel: async (_s: string, m: string) => ({
      applied: true,
      effectiveModelId: m,
    }),
    sendTurn: async (_s: string, p: string, delta: (s: string) => void) => {
      delta(p);
      return { text: p, turnId: 'turn', stopped: false };
    },
    stopTurn: (s: string) => {
      calls.push('stop:' + s);
    },
    decideApproval: async (id: string, c: string) => {
      calls.push('approval:' + id + ':' + c);
      return { terminal: true };
    },
  } as unknown as HostService;
  (host as any).openSessionWithMcp=host.openSession;
  (host as any).hasWork=()=>false;
  (host as any).stop=async()=>{};
  (host as any).stopIfIdle=async()=>true;
  const auth = {
    status: () => ({
      state: proven && ready ? 'authenticated' : 'signed-out',
      lastProven: proven,
      detail: 'fixture',
    }),
    isFlowActive: () => false,
    beginLogin: async () => {
      calls.push('login');
      return { started: true };
    },
    cancelLogin: () => {
      calls.push('cancel-login');
    },
  } as unknown as AuthService;
  const a = new MuseProvider(host, auth, async (p) => {
    calls.push('map:' + p);
    return 'D:/project-mapped';
  },'synthetic-connection',review?{ensure:async()=>host,hosts:()=>[host]}:undefined);
  return {
    a,
    host,
    calls,
    seen,
    set: (p: boolean, r: boolean) => {
      proven = p;
      ready = r;
    },
    setLive: (ids: string[]) => {
      live = [...ids];
    },
    setOutage: (message: string | null) => {
      outage = message;
    },
    setModels: (models: typeof catalogModels) => {
      catalogModels = models;
    },
    gateCatalog: () => {
      const g = { resolve: () => undefined };
      gate = g;
      return () => {
        gate = null;
        g.resolve();
      };
    },
  };
}
describe('thin Muse facade', () => {
  it('declared final contract adds a scoped encoded envelope and requests authoritative host items', async () => {
    const f = setup(); const s = await f.a.create('D:/project');
    const expectedResultContract = { id: 'trading.quant', version: 1 as const, kind: 'json' as const, jsonSchema: { type: 'object', $schema: 'https://example.test/schema' } };
    f.host.sendTurn = async (_sid, prompt, onDelta, _input, _activity, _reasoning, _receipt, requireFinalResult) => {
      assert.equal(requireFinalResult, true); assert.ok(prompt.includes('Host result boundary:'));
      assert.ok(prompt.includes('"scopeId":{"const":"inv"}')); assert.ok(prompt.includes('\\u0024schema')); assert.ok(!prompt.includes('$schema'));
      onDelta('Checking.');
      return { text: 'Checking.', turnId: 'turn', stopped: false, nativeSessionId: 'native', completedAgentItems: [{ itemId: 'final', text: JSON.stringify({ muxResult: { contractId: expectedResultContract.id, version: 1, scopeId: 'inv' }, payload: { analysis: 'WAIT', intent: null } }) }] };
    };
    const result = await f.a.send(s.id, { text: 'analyze', expectedResultContract, resultScopeId: 'inv' }, { delta: () => {}, approval: () => {}, resolved: () => {} });
    assert.equal(result.text, 'Checking.'); assert.equal(result.finalResult?.state, 'completed'); assert.equal(result.finalResult?.providerSessionId, 'native');
    await assert.rejects(f.a.send(s.id, { text: 'analyze', expectedResultContract }, { delta: () => {}, approval: () => {}, resolved: () => {} }), error => error instanceof ProviderFault && error.code === 'invalid-input');
  });
  it('Stop or disconnect during native Skill preparation prevents a subsequent host turn',async()=>{
    for(const action of ['stop','disconnect']){const f=setup(),s=await f.a.create('D:/project');let release!:()=>void,entered!:()=>void;const started=new Promise<void>(r=>entered=r),wait=new Promise<void>(r=>release=r);f.a.configureSkills({prepare:async()=>{entered();await wait;}} as any);let output='';const work=f.a.send(s.id,{text:'fixture'},{delta:t=>output+=t,approval:()=>{},resolved:()=>{}});await started;if(action==='stop')await f.a.cancel(s.id);else await f.a.disconnect();release();if(action==='stop')assert.equal((await work).stopped,true);else await assert.rejects(work);assert.equal(output,'');}
  });
  it('retains lastProven AND hostReady; proven but stopped never logs in twice', async () => {
    const f = setup();
    assert.equal(f.a.connection().state, 'connected');
    f.set(true, false);
    assert.equal(f.a.connection().state, 'attention');
    await f.a.connect();
    assert.deepEqual(f.calls, []);
  });
  it('delegates mapping/session/model/turn/stop/approval without constructing a host', async () => {
    const f = setup();
    const s = await f.a.create('D:/project');
    assert.equal(s.modelId, 'live-model');
    assert.deepEqual(f.calls, ['map:D:/project', 'open:D:/project-mapped']);
    assert.equal((await f.a.models(s.id))[0]?.modelId, 'live-model');
    let delta = '';
    await f.a.send(
      s.id,
      { text: 'hello' },
      {
        delta: (t) => {
          delta += t;
        },
        approval: () => {},
        resolved: () => {},
      },
    );
    assert.equal(delta, 'hello');
    await f.a.cancel(s.id);
    await f.a.decide(s.id, 'one', 'deny');
    assert.ok(f.calls.includes('stop:local'));
    assert.ok(f.calls.includes('approval:one:deny'));
  });
  it('disconnects only routing and invalidates old generations, leaving official auth untouched', async () => {
    const f = setup(),
      old = f.a.connection();
    await f.a.disconnect();
    assert.equal(f.a.connection().state, 'disconnected');
    assert.ok(f.a.connection().generation > old.generation);
    assert.deepEqual(f.calls, []);
    await f.a.connect();
    assert.equal(f.a.connection().state, 'connected');
    assert.deepEqual(f.calls, []);
  });
  it('returns unavailable quota without creating a session or model turn', async () => {
    const f = setup();
    assert.equal((await f.a.usage()).state, 'unavailable');
    assert.deepEqual(f.calls, []);
    await f.a.dispose();
    assert.deepEqual(f.calls, []);
  });
});

describe('Muse catalog session resolution (provider-neutral catalog)', () => {
  it('filters retired Spark 1.2 while exposing exact dynamically discovered models and labels', async () => {
    const f = setup();
    f.setModels([
      { id: 'muse-spark-1.2', label: 'Spark 1.2', isDefault: false, contextLimit: null },
      { id: 'muse-spark-1.2-contributor', label: 'Spark 1.2 contributor', isDefault: false, contextLimit: null },
      { id: 'muse-spark-1.3', label: 'Spark 1.3', isDefault: true, contextLimit: null },
      { id: 'muse-spark-1.3-contributor', label: 'Spark 1.3 contributor', isDefault: false, contextLimit: null },
      { id: 'muse-wonder', label: 'Muse Wonder', isDefault: false, contextLimit: 200000 },
    ]);
    const first = await f.a.models();
    assert.deepEqual(first.map((model) => model.modelId), [
      'muse-spark-1.3', 'muse-spark-1.3-contributor', 'muse-wonder',
    ]);
    assert.equal(first.find((model) => model.modelId === 'muse-wonder')?.displayName, 'Muse Wonder');
    f.setModels([
      { id: 'muse-spark-1.3', label: 'Spark 1.3', isDefault: true, contextLimit: null },
      { id: 'muse-full', label: 'Muse Full', isDefault: false, contextLimit: null },
    ]);
    assert.deepEqual((await f.a.models()).map((model) => model.modelId), ['muse-spark-1.3', 'muse-full']);
  });

  it('uses the official sessionless model/list query through the production host', async () => {
    const host = new HostService();
    const requests: {method: string; params: unknown}[] = [];
    Object.assign(host, {
      status: {state: 'ready'},
      connection: {request: async (method: string, params: unknown) => {
        requests.push({method, params});
        return {models: [{modelId: 'sessionless-model', displayLabel: 'Sessionless model', isDefault: true, cost:null},{modelId:'priced',cost:{providerField:'opaque'}}], providerId: 'muse', source: 'host', profileId: null};
      }},
    });
    const result = await host.modelCatalog();
    assert.equal(result.models[0]?.id, 'sessionless-model');
    assert.equal(result.models[0]?.billingPresent,false);assert.equal(result.models[1]?.billingPresent,true);assert.equal(Object.hasOwn(result.models[1]??{},'cost'),false);
    assert.equal(result.effectiveModelId, null);
    assert.deepEqual(requests, [{method: 'model/list', params: {}}]);
    assert.equal(host.anyLiveSessionId(), null);
  });
  it('resolves the catalog with no caller session from any live host session', async () => {
    const f = setup();
    const models = await f.a.models();
    assert.equal(models[0]?.modelId, 'live-model');
    assert.deepEqual(f.seen, ['host-live']);
  });

  it('prefers the caller session and falls back without fabricating', async () => {
    const f = setup();
    const s = await f.a.create('D:/project');
    assert.equal((await f.a.models(s.id))[0]?.modelId, 'live-model');
    assert.equal(f.seen[0], 'local');
  });

  it('discovers globally when connected but sessionless without creating a session', async () => {
    const f = setup();
    f.setLive([]);
    assert.equal((await f.a.models())[0]?.modelId, 'live-model');
    assert.deepEqual(f.seen, [undefined]);
    assert.deepEqual(f.calls, []);
  });

  it('never treats a foreign runtime id as a valid session', async () => {
    const f = setup();
    const models = await f.a.models('codex-thread-id');
    assert.equal(models[0]?.modelId, 'live-model');
    assert.deepEqual(f.seen, ['codex-thread-id', 'host-live']);
    f.setLive([]);
    assert.equal((await f.a.models('codex-thread-id'))[0]?.modelId, 'live-model');
    assert.deepEqual(f.seen.slice(-2), ['codex-thread-id', undefined]);
  });

  it('surfaces host catalog outages instead of an empty list', async () => {
    const f = setup();
    f.setOutage('host catalog unavailable: fixture outage');
    await assert.rejects(f.a.models(), /fixture outage/);
  });

  it('drops late catalog results across connection generations', async () => {
    const f = setup();
    const release = f.gateCatalog();
    const pending = f.a.models();
    f.set(false, true);
    release();
    await assert.rejects(
      pending,
      (err: unknown) =>
        err instanceof ProviderFault && err.code === 'stale-binding',
    );
  });
});

it('PP5 actual Muse adapter suppresses evidence-triggered skill expansion only for review sessions',async()=>{const f=setup(true);let preparations=0;f.a.configureSkills({prepare:async()=>{preparations++;}} as any);const surface=f.a.readOnlyReviewSurface(),s=await f.a.create('D:/review',undefined,{purpose:'read-only-review',toolSurface:surface});const sink={delta:()=>{},approval:()=>{},resolved:()=>{}};const r=await f.a.send(s.id,{text:'Evidence $skill /skill',readOnlyReview:true},sink);assert.equal(r.text,'Evidence $skill /skill');assert.equal(preparations,0);await assert.rejects(()=>f.a.send(s.id,{text:'forged normal'},sink));await f.a.release(s.id);const normal=await f.a.create('D:/normal');await f.a.send(normal.id,{text:'ordinary $skill'},sink);assert.equal(preparations,1);await f.a.release(normal.id);});
