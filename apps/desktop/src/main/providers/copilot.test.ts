import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CopilotProvider, isUnresumableError } from './copilot.js';
import { FixturePeer, flush } from './fixtures.js';
function fixture(
  auth: Record<string, unknown> = {
    isAuthenticated: true,
    authType: 'user',
    login: 'fixture-user',
    host: 'https://github.com',
  },
  version = '1.0.83',
  protocolVersion = 3,
) {
  const peer = new FixturePeer();
  peer.handlers.set('connect', () => ({ ok: true, version, protocolVersion }));
  peer.handlers.set('auth.getStatus', () => auth);
  peer.handlers.set('models.list', () => ({models:[]}));
  peer.handlers.set('session.create', (p) => ({ sessionId: p.sessionId }));
  peer.handlers.set('session.detach', () => ({ success: true }));
  peer.handlers.set('session.model.getCurrent', () => ({
    modelId: 'live-model',
  }));
  peer.handlers.set('session.metadata.activity', () => ({
    hasActiveWork: false,
    abortable: false,
  }));
  peer.handlers.set('session.queue.pendingItems', () => ({
    items: [],
    steeringMessages: [],
  }));
  return { peer, provider: new CopilotProvider(async () => peer, 'fixture') };
}
describe('Copilot v1.0.13 / CLI 1.0.83 subscription bridge', () => {
  it('configures native effort on the same idle session, reads model back, then submits; Auto resolves explicitly',async()=>{
    const {provider,peer}=fixture();await provider.inspect();
    peer.handlers.set('models.list',()=>({models:[{id:'live-model',name:'Fixture',capabilities:{supports:{reasoningEffort:true}},supportedReasoningEfforts:['low','high'],defaultReasoningEffort:'low'}]}));
    await provider.models();const s=await provider.create('C:\\fixture');let n=0;
    peer.handlers.set('session.model.switchTo',p=>{assert.equal(p.sessionId,s.id);assert.equal(p.modelId,'live-model');assert.equal(p.reasoningEffort,n===0?'high':'low');return {modelId:'live-model'};});
    peer.handlers.set('session.send',()=>{n++;return {messageId:'effort-'+n};});
    for(const reasoning of [{mode:'native',nativeValue:'high'},{mode:'providerDefault'}] as const){const work=provider.send(s.id,{text:'x',reasoning},{delta:()=>{},approval:()=>{},resolved:()=>{}});await flush();peer.event('session.event',{sessionId:s.id,event:{id:'r'+n,parentId:null,type:'user.message',data:{messageId:'effort-'+n}}});peer.event('session.event',{sessionId:s.id,event:{id:'end'+n,parentId:'r'+n,type:'session.idle',data:{}}});await work;}
    assert.equal(n,2);peer.handlers.set('session.model.switchTo',()=>({deferred:true}));await assert.rejects(provider.send(s.id,{text:'x',reasoning:{mode:'native',nativeValue:'high'}},{delta:()=>{},approval:()=>{},resolved:()=>{}}));assert.equal(n,2);await provider.dispose();
  });
  it('only classifies session-specific missing/expired failures as unresumable', () => {
    for (const message of ['Session not found: fixture-id', 'Unknown session', 'Session expired', 'No such session', 'Session does not exist']) {
      assert.equal(isUnresumableError(new Error(message)), true, message);
    }
    for (const message of ['MU-1 tool artifact not found', 'Skill file not found', 'Module not found', 'Connection timeout', 'session.resume: tool artifact not found']) {
      assert.equal(isUnresumableError(new Error(message)), false, message);
    }
  });
  it('private sessions explicitly disable ambient configuration discovery on create and resume',async()=>{
    const {peer}=fixture(),privateConfig='C:\\MuxCode\\providers\\github\\copilot-home',provider=new CopilotProvider(async()=>peer,'private',undefined,undefined,privateConfig);
    peer.handlers.set('session.resume',p=>({sessionId:p.sessionId}));
    try{await provider.inspect();const created=await provider.create('C:\\scratch');await provider.resume('mux-owned-session','C:\\scratch',created.modelId);for(const call of peer.calls.filter(c=>['session.create','session.resume'].includes(c.method))){assert.equal(call.params.configDir,privateConfig);assert.equal(call.params.configDirectory,undefined);assert.equal(call.params.enableConfigDiscovery,false);}assert.ok(peer.calls.every(c=>!['session.send','account.login','account.logout'].includes(c.method)));}finally{await provider.dispose();}
  });
  it('refuses active or queued sessions and late active-resume events', async () => {
    for (const active of [true, false]) {
      const { provider, peer } = fixture();
      await provider.inspect();
      peer.handlers.set('session.metadata.activity', () => ({
        hasActiveWork: active,
      }));
      peer.handlers.set('session.queue.pendingItems', () => ({
        items: active ? [] : [{}],
        steeringMessages: [],
      }));
      await assert.rejects(provider.create('C:\\fixture'), /active or queued/);
      assert.equal(peer.calls.at(-1)?.method, 'session.detach');
      await provider.dispose();
    }
    const { provider, peer } = fixture();
    await provider.inspect();
    peer.handlers.set('session.resume', (p) => ({ sessionId: p.sessionId }));
    await provider.resume('saved', 'C:\\fixture', 'm');
    peer.event('session.event', {
      sessionId: 'saved',
      event: { type: 'session.resume', data: { alreadyInUse: true } },
    });
    await assert.rejects(
      provider.send(
        'saved',
        { text: 'x' },
        { delta: () => {}, approval: () => {}, resolved: () => {} },
      ),
    );
    await provider.dispose();
  });
  it('retries a refused detach before opening another session, without cancelling foreign work', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    peer.handlers.set('session.metadata.activity', () => ({
      hasActiveWork: true,
    }));
    peer.handlers.set('session.detach', () => ({ success: false }));
    await assert.rejects(provider.create('C:\\fixture'));
    await assert.rejects(provider.create('C:\\fixture'));
    assert.equal(
      peer.calls.filter((c) => c.method === 'session.create').length,
      1,
    );
    assert.ok(
      !peer.calls.some(
        (c) => c.method === 'session.abort' || c.method === 'session.destroy',
      ),
    );
    peer.handlers.set('session.detach', () => ({ success: true }));
    peer.handlers.set('session.metadata.activity', () => ({
      hasActiveWork: false,
    }));
    await provider.create('C:\\fixture');
    assert.equal(
      peer.calls.filter((c) => c.method === 'session.create').length,
      2,
    );
    await provider.dispose();
  });
  it('deduplicates login and waits for cancellation of the owned login process', async () => {
    const { provider } = fixture({ isAuthenticated: false });
    let logins = 0,
      exit!: () => void;
    provider.configureLogin(() => {
      logins++;
      return {
        completion: new Promise(() => {}),
        cancel: () => new Promise<void>((r) => (exit = r)),
      };
    });
    await Promise.all([provider.connect(), provider.connect()]);
    assert.equal(logins, 1);
    let done = false;
    const cancel = provider.cancelConnect().then(() => {
      done = true;
    });
    await flush();
    assert.equal(done, false);
    exit();
    await cancel;
    assert.equal(provider.connection().state, 'disconnected');
    await provider.dispose();
  });
  it('reports a failed login factory and can retry', async () => {
    const { provider } = fixture({ isAuthenticated: false });
    provider.configureLogin(() => {
      throw Error('fixture');
    });
    await assert.rejects(provider.connect());
    assert.equal(provider.connection().state, 'error');
    await provider.dispose();
  });
  it('retains a login child after cancellation failure and retries without another login', async () => {
    const { provider } = fixture({ isAuthenticated: false });
    let attempts = 0,
      cancels = 0,
      canExit = false;
    provider.configureLogin(() => {
      attempts++;
      return {
        completion: new Promise(() => {}),
        cancel: async () => {
          cancels++;
          if (!canExit) throw Error('still running');
        },
      };
    });
    await provider.connect();
    await assert.rejects(provider.cancelConnect(), /has not exited/);
    await provider.connect();
    assert.equal(attempts, 1);
    assert.equal(provider.connection().state, 'error');
    canExit = true;
    await provider.disconnect();
    assert.equal(cancels, 2);
    assert.equal(provider.connection().state, 'disconnected');
    await provider.dispose();
  });
  it('retains a child when login completion times out before process exit', async () => {
    const { provider } = fixture({ isAuthenticated: false });
    let fail!: (error: Error) => void,
      canExit = false,
      attempts = 0;
    provider.configureLogin(() => {
      attempts++;
      return {
        completion: new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
        cancel: async () => {
          if (!canExit) throw Error('still running');
        },
      };
    });
    await provider.connect();
    fail(Error('timeout'));
    await flush();
    assert.equal(provider.connection().state, 'error');
    await provider.connect();
    assert.equal(attempts, 1);
    canExit = true;
    await provider.dispose();
    assert.equal(provider.connection().state, 'disconnected');
  });
  it('routes subagent permission and runtime resolution within the owned message chain', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    const s = await provider.create('C:\\fixture');
    peer.handlers.set('session.send', () => ({ messageId: 'sent' }));
    let prompts = 0,
      resolved = 0;
    const work = provider.send(
      s.id,
      { text: 'x' },
      {
        delta: () => {},
        approval: (_id, title) => {
          prompts++;
          assert.match(title, /sub-agent/);
        },
        resolved: () => {
          resolved++;
        },
      },
    );
    await flush();
    const emit = (
      id: string,
      parentId: string | null,
      type: string,
      data: object,
      agentId?: string,
    ) =>
      peer.event('session.event', {
        sessionId: s.id,
        event: { id, parentId, type, data, agentId },
      });
    emit('r', null, 'user.message', { messageId: 'sent' });
    emit(
      'p',
      'r',
      'permission.requested',
      { requestId: 'req', permissionRequest: { kind: 'shell' } },
      'child',
    );
    emit('c', 'p', 'permission.completed', { requestId: 'req' }, 'child');
    assert.equal(prompts, 1);
    assert.equal(resolved, 1);
    emit('end', 'c', 'session.idle', {});
    await work;
    peer.handlers.set('session.detach', () => ({ success: true }));
    await provider.release(s.id);
    assert.equal(peer.calls.at(-1)?.method, 'session.detach');
    await provider.dispose();
  });
  it('requires the pinned protocol and rejects credential precedence fallbacks', async () => {
    for (const [version, protocol] of [
      ['1.0.83', 2],
      ['1.0.84', 3],
    ] as const) {
      const { provider } = fixture(undefined, version, protocol);
      await provider.inspect();
      assert.equal(provider.connection().state, 'unsupported');
      await provider.dispose();
    }
    for (const authType of ['env', 'api-key', 'token', 'gh-cli', 'hmac']) {
      const { provider } = fixture({
        isAuthenticated: true,
        authType,
        login: 'fixture',
      });
      await provider.inspect();
      assert.equal(provider.connection().state, 'attention');
      await provider.dispose();
    }
  });
  it('does not infer a plan or a catalog default, checks live vision support', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    assert.equal(provider.connection().accountLabel, 'fixture-user');
    assert.equal(provider.connection().plan, undefined);
    peer.handlers.set('models.list', () => ({
      models: [
        {
          id: 'remote',
          name: 'Remote',
          capabilities: { supports: { vision: true } },
        },
      ],
    }));
    assert.equal((await provider.models())[0].capabilities.images, true);
    assert.equal((await provider.models())[0].isDefault, false);
    await provider.dispose();
  });
  it('cancellation fences late OAuth completion and preserves credentials', async () => {
    const { provider } = fixture({ isAuthenticated: false });
    let finish!: () => void,
      cancelled = false;
    provider.configureLogin((challenge) => {
      challenge('https://github.com/login/device', 'ABCD-EFGH');
      return {
        completion: new Promise<void>((r) => (finish = r)),
        cancel: () => {
          cancelled = true;
        },
      };
    });
    await provider.connect();
    assert.equal(provider.connection().state, 'connecting');
    await provider.cancelConnect();
    finish();
    await flush();
    assert.equal(cancelled, true);
    assert.equal(provider.connection().state, 'disconnected');
    assert.equal(provider.connection().login, undefined);
    await provider.dispose();
  });
  it('anchors events to send messageId, deduplicates/reorders, rejects old-chain terminal and permissions', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    const session = await provider.create('C:\\fixture');
    let finish!: (v: any) => void;
    peer.handlers.set('session.send', () => new Promise((r) => (finish = r)));
    peer.handlers.set('session.abort', () => ({ success: true }));
    peer.handlers.set(
      'session.permissions.handlePendingPermissionRequest',
      () => ({ success: true }),
    );
    const deltas: string[] = [],
      approvals: string[] = [];
    let settled = false;
    const work = provider
      .send(
        session.id,
        { text: 'x' },
        {
          delta: (t) => deltas.push(t),
          approval: (key) => approvals.push(key),
          resolved: () => {},
        },
      )
      .then((r) => {
        settled = true;
        return r;
      });
    await flush();
    const event = (
      id: string,
      parentId: string | null,
      type: string,
      data: object,
    ) =>
      peer.event('session.event', {
        sessionId: session.id,
        event: {
          id,
          parentId,
          type,
          data,
          timestamp: new Date().toISOString(),
        },
      });
    event('old', 'old-parent', 'session.idle', {});
    event('delta', 'root', 'assistant.message_delta', {
      deltaContent: 'hello',
      messageId: 'assistant',
    });
    event('root', null, 'user.message', { messageId: 'sent' });
    event('delta', 'root', 'assistant.message_delta', {
      deltaContent: 'hello',
      messageId: 'assistant',
    });
    finish({ messageId: 'sent' });
    await flush();
    assert.deepEqual(deltas, ['hello']);
    assert.equal(settled, false);
    event('permission', 'delta', 'permission.requested', {
      requestId: 'req',
      permissionRequest: { kind: 'shell', fullCommandText: 'echo hello' },
    });
    assert.equal(approvals.length, 1);
    await provider.decide(session.id, approvals[0], 'approve');
    assert.deepEqual(peer.calls.at(-1)?.params.result, {
      kind: 'approve-once',
      approvedInteractively: true,
    });
    await provider.cancel(session.id);
    assert.equal(settled, false);
    event('terminal', 'permission', 'session.idle', { aborted: true });
    assert.equal((await work).stopped, true);
    await provider.dispose();
  });
  it('sends the byte-identical request unless adaptive assist injects a bounded supplement same-turn', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    const s = await provider.create('C:\\fixture');
    const sends: Record<string, unknown>[] = [];
    peer.handlers.set('session.send', (p) => {
      sends.push(p);
      return { messageId: 'm' + sends.length };
    });
    const run = async () => {
      const work = provider.send(
        s.id,
        { text: 'ORIGINAL_TASK' },
        { delta: () => {}, approval: () => {}, resolved: () => {} },
      );
      await flush();
      const n = sends.length;
      peer.event('session.event', {
        sessionId: s.id,
        event: { id: 'r' + n, parentId: null, type: 'user.message', data: { messageId: 'm' + n } },
      });
      peer.event('session.event', {
        sessionId: s.id,
        event: { id: 'e' + n, parentId: 'r' + n, type: 'session.idle', data: {} },
      });
      await work;
    };
    // No bridge: exact original, no displayPrompt.
    await run();
    assert.equal(sends.at(-1)!.prompt, 'ORIGINAL_TASK');
    assert.equal(sends.at(-1)!.displayPrompt, undefined);
    // Bridge returning a supplement: prompt carries it, displayPrompt preserves the user text.
    provider.configureMuxBoost({
      registration: async () => undefined,
      turnContext: async () => ({
        textForProvider: 'SUPPLEMENT_BODY',
        byteCount: Buffer.byteLength('SUPPLEMENT_BODY'),
        sourceCount: 1,
        engineUsed: 'deterministic',
        durationMs: 1,
        truncated: false,
      }),
    } as never);
    await run();
    assert.equal(sends.at(-1)!.prompt, 'ORIGINAL_TASK\n\nSUPPLEMENT_BODY');
    assert.equal(sends.at(-1)!.displayPrompt, 'ORIGINAL_TASK');
    // Bridge abstaining or throwing: byte-identical original.
    provider.configureMuxBoost({
      registration: async () => undefined,
      turnContext: async () => undefined,
    } as never);
    await run();
    assert.equal(sends.at(-1)!.prompt, 'ORIGINAL_TASK');
    assert.equal(sends.at(-1)!.displayPrompt, undefined);
    provider.configureMuxBoost({
      registration: async () => undefined,
      turnContext: async () => {
        throw Error('prep failed');
      },
    } as never);
    await run();
    assert.equal(sends.at(-1)!.prompt, 'ORIGINAL_TASK');
    assert.equal(sends.at(-1)!.displayPrompt, undefined);
    // Malformed supplement (byteCount lies): rejected, original sent.
    provider.configureMuxBoost({
      registration: async () => undefined,
      turnContext: async () => ({
        textForProvider: 'SUPPLEMENT_BODY',
        byteCount: 1,
        sourceCount: 1,
        engineUsed: 'deterministic',
        durationMs: 1,
        truncated: false,
      }),
    } as never);
    await run();
    assert.equal(sends.at(-1)!.prompt, 'ORIGINAL_TASK');
    assert.equal(sends.at(-1)!.displayPrompt, undefined);
    assert.equal(sends.length, 5);
    await provider.dispose();
  });
  it('never reports an abort response as terminal and surfaces refused stop', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    const s = await provider.create('C:\\fixture');
    peer.handlers.set('session.send', () => ({ messageId: 'm' }));
    peer.handlers.set('session.abort', () => ({ success: false }));
    const work = provider.send(
      s.id,
      { text: 'x' },
      { delta: () => {}, approval: () => {}, resolved: () => {} },
    );
    const rejected = assert.rejects(work);
    await flush();
    await assert.rejects(provider.cancel(s.id));
    await provider.dispose();
    await rejected;
  });
});

it('P0 catalog reads publish only meaningful model/status changes and recover after failure',async()=>{
  const {provider,peer}=fixture();await provider.inspect();let events=0;
  const off=provider.subscribe(e=>{if(e.type==='connection')events++;});
  peer.handlers.set('models.list',()=>({models:[{id:'one',name:'One'}]}));
  await provider.models();const first=events;assert.equal(first,1);
  for(let i=0;i<20;i++)await provider.models();assert.equal(events,first);
  peer.handlers.set('models.list',()=>({models:[{id:'two',name:'Two'}]}));await provider.models();assert.equal(events,first+1);
  peer.handlers.set('models.list',()=>{throw Error('offline');});await assert.rejects(provider.models());const failed=events;
  await assert.rejects(provider.models());assert.equal(events,failed);
  peer.handlers.set('models.list',()=>({models:[{id:'two',name:'Two'}]}));await provider.models();assert.equal(events,failed+1);
  await provider.models();assert.equal(events,failed+1);off();await provider.dispose();
});
