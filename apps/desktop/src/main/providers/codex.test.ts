import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CodexProvider, officialCodexLoginUrl } from './codex.js';
import { FixturePeer, flush } from './fixtures.js';
import { codexQuota, copilotQuota } from './quota.js';
import { RpcDecoder, subscriptionEnvironment } from './rpc.js';
import { officialCodexConfig } from './codex-config.fixture.js';
import { resultContract } from '../trading/result-contract.js';
import { codexOutputSchema } from './codex-output-schema.js';
import rejectedSchema from './fixtures/codex-attempt2-rejected-quant-schema.json' with { type: 'json' };
const scope = {
  providerId: 'codex' as const,
  connectionId: 'c',
  runtimeId: 'r',
  generation: 1,
};
function fixture(
  account: unknown = {
    type: 'chatgpt',
    email: 'fixture@example.test',
    planType: 'plus',
  },
) {
  const peer = new FixturePeer();
  peer.handlers.set('initialize', (p) => {
    assert.deepEqual(p.capabilities, { experimentalApi: true });
    return {
      userAgent: 'muxcode/0.158.0 (Windows; x86_64) (muxcode; 0.1.0)',
      codexHome: 'C:/fixture',
      platformFamily: 'windows',
      platformOs: 'windows',
    };
  });
  peer.handlers.set('account/read', () => ({ account }));
  peer.handlers.set('thread/start', (p) => ({
    thread: { id: 'thread' },
    model: p.model ?? 'dynamic',
    modelProvider: 'openai',
  }));
  peer.handlers.set('config/read', () => ({
    config: structuredClone(officialCodexConfig),
  }));
  const provider = new CodexProvider(async () => peer, 'fixture-connection');
  return { provider, peer };
}
describe('Codex managed subscription protocol', () => {
  it('real Quant contract projects a strict nullable-price schema while preserving native containment and raw result', async () => {
    const { provider, peer } = fixture(); await provider.inspect();
    peer.handlers.set('model/list', () => ({ data: [{ id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'Luna', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'max' }], defaultReasoningEffort: 'max' }], nextCursor: null }));
    await provider.models();
    const surface = { tools: [], handle: async () => ({ success: true, text: 'fixture' }), onCard: () => () => {}, decide: () => false, setApprovalMode: () => {}, dispose: () => {} };
    await provider.create('C:\\fixture', 'gpt-6-luna', { toolSurface: { kind: 'codex-dynamic', surface, threadPolicy: { sandbox: 'read-only', approvalPolicy: 'never' }, config: { web_search: 'disabled' }, policyHash: 'fixture' } });
    const contract = resultContract('trading.quant'), before = JSON.stringify(contract), raw = JSON.stringify({ analysis: 'Synthetic typed final', intent: { symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '0.1', price: null } });
    peer.handlers.set('turn/start', p => {
      assert.deepEqual(p.outputSchema, codexOutputSchema(contract.jsonSchema!));
      assert.equal(p.model, 'gpt-6-luna'); assert.equal(p.effort, 'max');
      assert.equal(p.approvalPolicy, 'never'); assert.deepEqual(p.sandboxPolicy, { type: 'readOnly' });
      setImmediate(() => { peer.event('item/completed', { threadId: 'thread', turnId: 'nullable', item: { type: 'agentMessage', id: 'final', phase: 'final_answer', text: raw } }); peer.event('turn/completed', { threadId: 'thread', turn: { id: 'nullable', status: 'completed' } }); });
      return { turn: { id: 'nullable' } };
    });
    const result = await provider.send('thread', { text: 'fixture', expectedResultContract: contract, resultScopeId: 'i', reasoning: { mode: 'native', nativeValue: 'max' } }, { delta() {}, approval() {}, resolved() {} });
    assert.equal(result.finalResult?.text, raw); assert.equal(result.text, raw); assert.equal(JSON.stringify(contract), before);
    const calls = peer.calls.filter(c => c.method === 'turn/start').length;
    await assert.rejects(provider.send('thread', { text: 'fixture', expectedResultContract: { ...contract, jsonSchema: rejectedSchema.schema } }, { delta() {}, approval() {}, resolved() {} }), /CODEX_OUTPUT_SCHEMA_UNSUPPORTED/);
    assert.equal(peer.calls.filter(c => c.method === 'turn/start').length, calls, 'rejected original schema cannot reach provider turn/start');
    assert.equal(provider.connection().state, 'connected'); await provider.dispose();
  });
  it('typed outputSchema follows native completed final identity without duplicating streamed text', async () => {
    const { provider, peer } = fixture(); await provider.inspect(); await provider.create('C:\\fixture');
    const expectedResultContract = { id: 'trading.quant', version: 1 as const, kind: 'json' as const, jsonSchema: { type: 'object', properties: { analysis: { type: 'string' } }, required: ['analysis'], additionalProperties: false } };
    peer.handlers.set('turn/start', p => {
      assert.deepEqual(p.outputSchema, expectedResultContract.jsonSchema);
      assert.equal(p.approvalPolicy, 'on-request'); assert.equal(p.sandboxPolicy.type, 'workspaceWrite');
      // Notifications before turn/start reply are buffered and correlated.
      peer.event('item/agentMessage/delta', { threadId: 'thread', turnId: 'typed', itemId: 'progress', delta: 'Checking. ' });
      peer.event('item/completed', { threadId: 'thread', turnId: 'typed', item: { type: 'agentMessage', id: 'progress', phase: 'commentary', text: 'Checking. ' } });
      return { turn: { id: 'typed' } };
    });
    const displayed: string[] = [];
    const pending = provider.send('thread', { text: 'analyze', expectedResultContract, resultScopeId: 'inv' }, { delta: value => displayed.push(value), approval: () => {}, resolved: () => {} });
    await flush();
    peer.event('item/completed', { threadId: 'thread', turnId: 'wrong', item: { type: 'agentMessage', id: 'foreign', phase: 'final_answer', text: '{"analysis":"foreign"}' } });
    peer.event('item/agentMessage/delta', { threadId: 'thread', turnId: 'typed', itemId: 'final', delta: '{"analysis":' });
    const completion = { threadId: 'thread', turnId: 'typed', item: { type: 'agentMessage', id: 'final', phase: 'final_answer', text: '{"analysis":"WAIT"}' } };
    peer.event('item/completed', completion); peer.event('item/completed', completion);
    peer.event('turn/completed', { threadId: 'thread', turn: { id: 'typed', status: 'completed' } });
    peer.event('item/agentMessage/delta', { threadId: 'thread', turnId: 'typed', itemId: 'late', delta: 'late' });
    const result = await pending;
    assert.equal(result.text, 'Checking. {"analysis":"WAIT"}'); assert.equal(displayed.join(''), result.text);
    assert.equal(result.finalResult?.text, '{"analysis":"WAIT"}'); assert.deepEqual(result.finalResult?.itemIds, ['final']);
    assert.equal(result.finalResult?.providerTurnId, 'typed'); await provider.dispose();
  });
  it('serializes Astra native effort and its explicit Auto default only on normal turn/start',async()=>{
    const {provider,peer}=fixture();await provider.inspect();
    peer.handlers.set('model/list',()=>({data:[{id:'gpt-6-astra',model:'gpt-6-astra',displayName:'GPT-6-Astra',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'medium'},{reasoningEffort:'xhigh'}],defaultReasoningEffort:'medium'}],nextCursor:null}));
    await provider.models();await provider.create('C:\\fixture','gpt-6-astra');let n=0;const receipts:any[]=[];
    peer.handlers.set('turn/start',p=>{const id='effort-'+(++n);assert.equal(p.model,'gpt-6-astra');assert.equal(p.threadId,'thread');assert.equal(p.effort,n===1?'low':'medium');setImmediate(()=>peer.event('turn/completed',{threadId:'thread',turn:{id,status:'completed'}}));return {turn:{id}};});
    for(const reasoning of [{mode:'native',nativeValue:'low'},{mode:'providerDefault'}] as const)await provider.send('thread',{text:'x',reasoning},{delta:()=>{},approval:()=>{},resolved:()=>{},reasoning:r=>receipts.push(r)});
    assert.equal(n,2);assert.equal(receipts.filter(r=>r.acknowledged).length,2);assert.ok(receipts.every(r=>r.effectiveNativeValue===null));assert.ok(!peer.calls.some(c=>c.method==='turn/steer'||c.method.startsWith('config/write')));await provider.dispose();
  });
  it('pins the official client-originator release and never forwards raw user-agent text', async () => {
    for (const userAgent of [
      'muxcode/0.153.4 (Windows)',
      'codex/0.158.0 (Windows)',
      'muxcode/0.158.0-malformed',
    ]) {
      const { provider, peer } = fixture();
      peer.handlers.set('initialize', () => ({
        userAgent,
        codexHome: 'fixture',
        platformFamily: 'windows',
        platformOs: 'windows',
      }));
      await provider.inspect();
      assert.equal(provider.connection().state, 'unsupported');
      assert.equal(provider.connection().version, undefined);
      await provider.dispose();
    }
  });
  it('accepts the pinned official endpoint and refuses custom routing before reading auth', async () => {
    for (const [url, expected] of [
      [officialCodexConfig.chatgpt_base_url, 'connected'],
      ['https://foreign.test/backend-api/codex', 'attention'],
    ] as const) {
      const { provider, peer } = fixture();
      peer.handlers.set('config/read', () => ({
        config: { model_provider: 'openai', chatgpt_base_url: url },
      }));
      await provider.inspect();
      assert.equal(provider.connection().state, expected);
      if (expected === 'attention')
        assert.equal(
          peer.calls.some((c) => c.method === 'account/read'),
          false,
        );
      await provider.dispose();
    }
  });
  it('deduplicates simultaneous connect and accepts completion before the login reply', async () => {
    const { provider, peer } = fixture(null);
    peer.handlers.set('account/login/start', () => {
      peer.handlers.set('account/read', () => ({
        account: { type: 'chatgpt', email: 'fixture@example.test' },
      }));
      peer.event('account/login/completed', {
        loginId: 'early',
        success: true,
      });
      return {
        type: 'chatgpt',
        loginId: 'early',
        authUrl: 'https://auth.openai.com/authorize',
      };
    });
    await Promise.all([provider.connect(), provider.connect()]);
    await flush();
    assert.equal(
      peer.calls.filter((c) => c.method === 'account/login/start').length,
      1,
    );
    assert.equal(provider.connection().state, 'connected');
    await provider.dispose();
  });
  it('cancels before process creation completes without starting OAuth', async () => {
    const { peer } = fixture(null);
    let finish!: (p: FixturePeer) => void;
    const provider = new CodexProvider(() => new Promise((r) => (finish = r)));
    const start = provider.connect();
    await provider.cancelConnect();
    finish(peer);
    await start;
    assert.equal(peer.calls.length, 0);
    assert.equal(provider.connection().state, 'disconnected');
    await provider.dispose();
  });
  it('sends required schema fields and retains approval until server acknowledgement', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    await provider.create('C:\\fixture');
    peer.handlers.set('turn/start', (p) => {
      assert.deepEqual(p.input[0].text_elements, []);
      assert.equal(p.sandboxPolicy.excludeTmpdirEnvVar, true);
      assert.equal(p.sandboxPolicy.excludeSlashTmp, true);
      return { turn: { id: 't' } };
    });
    let approval = '',
      resolved = 0;
    const work = provider.send(
      'thread',
      { text: 'fixture' },
      {
        delta: () => {},
        approval: (id) => {
          approval = id;
        },
        resolved: () => {
          resolved++;
        },
      },
    );
    await flush();
    peer.event(
      'item/commandExecution/requestApproval',
      { threadId: 'thread', turnId: 't', command: 'echo fixture' },
      1,
    );
    assert.equal(
      await provider.decide('thread', approval, 'accept'),
      'submitted',
    );
    assert.equal(resolved, 0);
    peer.event('serverRequest/resolved', { threadId: 'thread', requestId: 1 });
    assert.equal(resolved, 1);
    peer.event('turn/completed', {
      threadId: 'thread',
      turn: { id: 't', status: 'completed' },
    });
    await work;
    peer.handlers.set('thread/unsubscribe', () => ({ status: 'unsubscribed' }));
    await provider.release('thread');
    await assert.rejects(
      provider.send(
        'thread',
        { text: 'x' },
        { delta: () => {}, approval: () => {}, resolved: () => {} },
      ),
    );
    await provider.dispose();
  });
  it('initializes exactly once, observes official account and never logs it out', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    await provider.connect();
    assert.equal(peer.calls.filter((c) => c.method === 'initialize').length, 1);
    assert.equal(provider.connection().state, 'connected');
    assert.equal(provider.connection().plan, 'plus');
    assert.equal(
      peer.calls.some(
        (c) =>
          c.method.includes('logout') || c.method === 'account/login/start',
      ),
      false,
    );
    await provider.dispose();
  });
  it('rejects api key, external token and unknown credential modes', async () => {
    for (const type of [
      'apiKey',
      'chatgptAuthTokens',
      'amazonBedrock',
      'personalAccessToken',
    ]) {
      const { provider } = fixture({ type });
      await provider.inspect();
      assert.equal(provider.connection().state, 'attention');
      await assert.rejects(provider.create('C:\\fixture'));
      await provider.dispose();
    }
  });
  it('cancels a pending start, cancels its eventual loginId, ignores old completion', async () => {
    const { provider, peer } = fixture(null);
    let finish!: (v: any) => void;
    peer.handlers.set(
      'account/login/start',
      () => new Promise((r) => (finish = r)),
    );
    peer.handlers.set('account/login/cancel', () => ({}));
    const started = provider.connect('device');
    await flush();
    await provider.cancelConnect();
    finish({
      type: 'chatgptDeviceCode',
      loginId: 'old',
      verificationUrl: 'https://auth.openai.com/codex/device',
      userCode: 'ABCD-EFGH',
    });
    await started;
    peer.event('account/login/completed', { loginId: 'old', success: true });
    await flush();
    assert.equal(provider.connection().state, 'disconnected');
    assert.equal(
      peer.calls.filter((c) => c.method === 'account/login/cancel').length,
      1,
    );
    await provider.dispose();
  });
  it('paginates the live catalog without global model IDs', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    peer.handlers.set('model/list', (p) =>
      p.cursor
        ? {
            data: [
              {
                model: 'second',
                displayName: 'Second',
                inputModalities: ['text', 'image'],
              },
            ],
            nextCursor: null,
          }
        : {
            data: [
              {
                model: 'first',
                displayName: 'First',
                inputModalities: ['text'],
                isDefault: true,
              },
            ],
            nextCursor: 'next',
          },
    );
    const rows = await provider.models();
    // The engine's model/list is the only runnable truth: no static direct
    // GPT-6 set is injected when the authoritative catalog omits it
    // (the injection advertised gpt-6-luna, which the runtime then rejected
    // with a semantic HTTP 400).
    assert.deepEqual(
      rows.map((m) => m.modelId),
      ['first', 'second'],
    );
    assert.deepEqual(
      rows.map((m) => m.capabilities.images),
      [false, true],
    );
    await provider.dispose();
  });

  it('filters retired direct ids and admits only engine-advertised current GPT-6 ids', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    peer.handlers.set('model/list', () => ({
      data: [
        { model: 'gpt-5.6-sol', displayName: 'GPT-5.6 Sol' },
        { model: 'gpt-5.6-luna', displayName: 'GPT-5.6 Luna' },
        { model: 'gpt-5.6-terra', displayName: 'GPT-5.6 Terra' },
        { model: 'gpt-5.5', displayName: 'GPT-5.5' },
        { model: 'gpt-6-sol', displayName: 'GPT-6 Sol' },
        { model: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', isDefault: true },
        { model: 'gpt-6-astra', displayName: 'GPT-6 Astra' },
        { model: 'gpt-6-luna', displayName: 'GPT-6 Luna' },
        { model: 'custom-engine', displayName: 'Custom Engine' },
      ],
      nextCursor: null,
    }));
    const rows = await provider.models();
    const ids = rows.map((m) => m.modelId);
    for (const stale of ['gpt-5.6-sol', 'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.5'])
      assert.ok(!ids.includes(stale), `${stale} must leave the new-selection catalog`);
    assert.ok(!ids.includes('gpt-6-sol'), 'retired gpt-6-sol leaves new selection');
    assert.ok(ids.includes('gpt-6.1-sol'), 'native GPT-6.1 Sol remains selectable');
    for (const retained of ['gpt-6-astra', 'gpt-6-luna'])
      assert.ok(ids.includes(retained), `${retained} is retained when advertised`);
    assert.ok(ids.includes('custom-engine'), 'non-deprecated engine ids are untouched');
    assert.equal(rows.find((m) => m.modelId === 'gpt-6.1-sol')?.isDefault, true);
    await provider.dispose();
  });
  it('buffers early events, rejects old-turn approval, cancels original turn and awaits terminal', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    await provider.create('C:\\fixture');
    let started!: (v: any) => void;
    peer.handlers.set('turn/start', () => new Promise((r) => (started = r)));
    peer.handlers.set('turn/interrupt', () => ({}));
    const deltas: string[] = [],
      prompts: string[] = [];
    let settled = false;
    const work = provider
      .send(
        'thread',
        { text: 'hello' },
        {
          delta: (t) => deltas.push(t),
          approval: (id) => prompts.push(id),
          resolved: () => {},
        },
      )
      .then((r) => {
        settled = true;
        return r;
      });
    await flush();
    peer.event('item/agentMessage/delta', {
      threadId: 'thread',
      turnId: 'turn',
      delta: 'new',
    });
    peer.event(
      'item/commandExecution/requestApproval',
      { threadId: 'thread', turnId: 'old', command: 'old' },
      9,
    );
    started({ turn: { id: 'turn' } });
    await flush();
    assert.deepEqual(deltas, ['new']);
    assert.deepEqual(peer.rejected, [9]);
    await provider.cancel('thread');
    assert.equal(settled, false);
    peer.event(
      'item/commandExecution/requestApproval',
      { threadId: 'thread', turnId: 'turn', command: 'echo ok' },
      10,
    );
    await provider.decide('thread', prompts[0], 'accept');
    assert.deepEqual(peer.answers, [
      { id: 10, result: { decision: 'accept' } },
    ]);
    peer.event('turn/completed', {
      threadId: 'thread',
      turn: { id: 'turn', status: 'interrupted' },
    });
    assert.equal((await work).stopped, true);
    assert.equal(peer.calls.at(-1)?.params.turnId, 'turn');
    await provider.dispose();
  });
  it('invalidates sessions and active turns when the official account changes', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    await provider.create('C:\\fixture');
    peer.handlers.set('turn/start', () => ({ turn: { id: 't' } }));
    const work = provider.send(
      'thread',
      { text: 'x' },
      { delta: () => {}, approval: () => {}, resolved: () => {} },
    );
    const rejected = assert.rejects(work);
    await flush();
    peer.handlers.set('account/read', () => ({
      account: { type: 'chatgpt', email: 'new@example.test' },
    }));
    peer.event('account/updated', { authMode: 'chatgpt' });
    await rejected;
    assert.equal(provider.connection().state, 'disconnected');
    assert.equal(provider.connection().accountLabel, 'new@example.test');
    assert.equal(provider.connection().authentication,'signed-in');
    assert.equal(provider.connection().connectionEnabled,false);
    await provider.dispose();
  });
  it('serializes dynamicTools at thread/start and answers item/tool/call in-thread', async () => {
    const { provider, peer } = fixture();
    const calls: { tool: string; args: unknown }[] = [];
    const surface = {
      tools: [
        {
          type: 'function' as const,
          name: 'eco_read_file',
          description: 'bounded read',
          inputSchema: { type: 'object' },
        },
      ],
      handle: async (tool: string, args: unknown) => {
        calls.push({ tool, args });
        return { success: true, text: 'ECO_READ_OK path=x.txt\nhello' };
      },
      onCard: () => () => {},
      decide: () => false,
      setApprovalMode: () => {},
      dispose: () => {},
    };
    provider.configureEcoTools({ resolveThreadTools: async () => surface });
    await provider.inspect();
    await provider.create('C:\\fixture', 'gpt-5.6-luna', {
      initialRequest: 'read x.txt',
    });
    const start = peer.calls.find((c) => c.method === 'thread/start')!;
    assert.deepEqual(start.params.dynamicTools, surface.tools);
    peer.handlers.set('turn/start', () => ({ turn: { id: 't' } }));
    const work = provider.send(
      'thread',
      { text: 'x' },
      { delta: () => {}, approval: () => {}, resolved: () => {} },
    );
    await flush();
    peer.event(
      'item/tool/call',
      {
        threadId: 'thread',
        turnId: 't',
        callId: 'call-1',
        tool: 'eco_read_file',
        arguments: { path: 'x.txt' },
      },
      77,
    );
    await flush();
    assert.deepEqual(calls, [{ tool: 'eco_read_file', args: { path: 'x.txt' } }]);
    assert.deepEqual(peer.answers.at(-1), {
      id: 77,
      result: {
        success: true,
        contentItems: [
          { type: 'inputText', text: 'ECO_READ_OK path=x.txt\nhello' },
        ],
      },
    });
    peer.event('turn/completed', {
      threadId: 'thread',
      turn: { id: 't', status: 'completed' },
    });
    await work;
    await provider.dispose();
  });
  it('omits dynamicTools without a surface, on resume, and fails unknown calls closed', async () => {
    const { provider, peer } = fixture();
    provider.configureEcoTools({
      resolveThreadTools: async (input) => {
        // Fresh create resolves a surface; resume (and Eco OFF) never does.
        if (input.initialRequest === 'none') return null;
        return {
          tools: [
            {
              type: 'function' as const,
              name: 'eco_read_file',
              description: 'd',
              inputSchema: { type: 'object' },
            },
          ],
          handle: async () => ({ success: true, text: 'ok' }),
          onCard: () => () => {},
          decide: () => false,
          setApprovalMode: () => {},
          dispose: () => {},
        };
      },
    });
    await provider.inspect();
    await provider.create('C:\\fixture', 'm', { initialRequest: 'none' });
    assert.ok(
      !('dynamicTools' in peer.calls.find((c) => c.method === 'thread/start')!.params),
    );
    peer.handlers.set('thread/resume', (p) => ({
      thread: { id: p.threadId },
      model: 'm',
      modelProvider: 'openai',
    }));
    await provider.resume('old-thread', 'C:\\fixture', 'm');
    const resume = peer.calls.find((c) => c.method === 'thread/resume')!;
    assert.ok(!('dynamicTools' in resume.params));
    // A tool call on a thread with no surface is a bounded tool error,
    // never a transport rejection.
    peer.handlers.set('turn/start', () => ({ turn: { id: 't' } }));
    const work = provider.send(
      'thread',
      { text: 'x' },
      { delta: () => {}, approval: () => {}, resolved: () => {} },
    );
    await flush();
    peer.event(
      'item/tool/call',
      {
        threadId: 'thread',
        turnId: 't',
        callId: 'c',
        tool: 'eco_read_file',
        arguments: {},
      },
      55,
    );
    await flush();
    assert.deepEqual(peer.answers.at(-1), {
      id: 55,
      result: {
        success: false,
        contentItems: [{ type: 'inputText', text: 'ECO_TOOL_UNAVAILABLE' }],
      },
    });
    // Stale-turn tool requests are fenced like every other request.
    peer.event(
      'item/tool/call',
      {
        threadId: 'thread',
        turnId: 'other',
        callId: 'c',
        tool: 'eco_read_file',
        arguments: {},
      },
      56,
    );
    await flush();
    assert.ok(peer.rejected.includes(56));
    peer.event('turn/completed', {
      threadId: 'thread',
      turn: { id: 't', status: 'completed' },
    });
    await work;
    await provider.dispose();
  });
  it('surfaces parked Eco cards through the approval channel and settles them on decide', async () => {
    const { provider, peer } = fixture();
    let cardFn: ((c: { key: string; title: string; detail: string }) => void) | null =
      null;
    const decided: { key: string; choice: string }[] = [];
    const surface = {
      tools: [
        {
          type: 'function' as const,
          name: 'eco_write_file',
          description: 'd',
          inputSchema: { type: 'object' },
        },
      ],
      handle: async () => ({ success: true, text: 'ECO_WRITE_OK' }),
      onCard: (fn: (c: { key: string; title: string; detail: string }) => void) => {
        cardFn = fn;
        return () => {
          cardFn = null;
        };
      },
      decide: (key: string, choice: 'approve' | 'deny') => {
        decided.push({ key, choice });
        return true;
      },
      setApprovalMode: () => {},
      dispose: () => {},
    };
    provider.configureEcoTools({ resolveThreadTools: async () => surface });
    await provider.inspect();
    await provider.create('C:\\fixture', 'm', { initialRequest: 'edit' });
    peer.handlers.set('turn/start', () => ({ turn: { id: 't' } }));
    const prompts: string[] = [],
      resolvedKeys: string[] = [];
    const work = provider.send(
      'thread',
      { text: 'x' },
      {
        delta: () => {},
        approval: (id) => prompts.push(id),
        resolved: (id) => resolvedKeys.push(id),
      },
    );
    await flush();
    cardFn!({ key: 'eco-card:k1', title: 'Eco file change', detail: 'diff' });
    assert.equal(prompts.length, 1);
    assert.equal(
      await provider.decide('thread', 'eco-card:k1', 'accept'),
      'submitted',
    );
    assert.deepEqual(decided, [{ key: 'eco-card:k1', choice: 'approve' }]);
    assert.deepEqual(resolvedKeys, ['eco-card:k1']);
    await assert.rejects(
      provider.decide('thread', 'eco-card:k1', 'accept'),
      /stale-binding/,
    );
    peer.event('turn/completed', {
      threadId: 'thread',
      turn: { id: 't', status: 'completed' },
    });
    await work;
    await provider.dispose();
  });
  it('allows only exact official HTTPS login hosts without userinfo', () => {
    for (const u of [
      'http://auth.openai.com',
      'https://auth.openai.com.attacker.test',
      'https://user@chatgpt.com',
      'https://chatgpt.com:444',
    ])
      assert.equal(officialCodexLoginUrl(u), false);
    assert.equal(
      officialCodexLoginUrl('https://auth.openai.com/codex/device'),
      true,
    );
  });
});
describe('subscription wire boundaries', () => {
  it('removes token/BYOK precedence only in child copies', () => {
    const original = {
      Path: 'safe',
      GH_TOKEN: 'secret',
      GITHUB_TOKEN: 'secret',
      COPILOT_GITHUB_TOKEN: 'secret',
      OPENAI_API_KEY: 'secret',
      COPILOT_PROVIDER_BASE_URL: 'https://foreign',
      NODE_OPTIONS: '--require x',
      USERPROFILE: 'fixture',
    };
    const env = subscriptionEnvironment(original);
    assert.deepEqual(env, { Path: 'safe', USERPROFILE: 'fixture' });
    assert.equal(original.GH_TOKEN, 'secret');
  });
  it('parses fragmented UTF8, multiple LSP frames and JSONL; rejects unsafe lengths', () => {
    for (const framing of ['jsonl', 'lsp'] as const) {
      const received: any[] = [];
      const decoder = new RpcDecoder(framing, (m) => received.push(m));
      const msg = Buffer.from(
        JSON.stringify({ id: 1, result: { text: 'مرحبا' } }),
      );
      const wire =
        framing === 'jsonl'
          ? Buffer.concat([msg, Buffer.from('\n')])
          : Buffer.concat([
              Buffer.from(`Content-Length: ${msg.length}\r\n\r\n`),
              msg,
            ]);
      const all = Buffer.concat([wire, wire]);
      for (const b of all) decoder.push(Buffer.from([b]));
      assert.equal(received.length, 2);
      assert.equal(received[0].result.text, 'مرحبا');
    }
    assert.throws(() =>
      new RpcDecoder('lsp', () => {}).push(
        Buffer.from('Content-Length: 999999999\r\n\r\n'),
      ),
    );
  });
  it('uses server windows, map precedence, absent data and direct remaining quota', () => {
    const c = codexQuota(scope, {
      rateLimits: { primary: { usedPercent: 0 } },
      rateLimitsByLimitId: {
        test: {
          limitName: 'Test',
          primary: {
            usedPercent: 37,
            windowDurationMins: 17,
            resetsAt: 1700000000,
          },
          secondary: { usedPercent: 200 },
        },
      },
    });
    assert.deepEqual(
      c.buckets.map((b) => b.remainingPercent),
      [63, undefined],
    );
    // Malformed 200% is unknown, while a valid exhausted window remains 0%.
    assert.equal(codexQuota(scope,{rateLimits:{primary:{usedPercent:100}}}).buckets[0]?.remainingPercent,0);
    assert.equal(c.buckets[0].windowMinutes, 17);
    assert.equal(codexQuota(scope, {}).state, 'unavailable');
    const g = copilotQuota(scope, {
      quotaSnapshots: {
        dynamic: { remainingPercentage: 21, entitlementRequests: 100 },
        unlimited: { entitlementRequests: -1, remainingPercentage: 0 },
        missing: {},
      },
    });
    assert.equal(g.buckets[0].remainingPercent, 21);
    assert.equal(g.buckets[1].unlimited, true);
    assert.equal(g.buckets[2].remainingPercent, undefined);
    assert.equal(g.state, 'partial');
  });
});

it('PP5 actual Codex adapter preserves review text and suppresses automatic skill items',async()=>{const {peer}=fixture();const provider=new CodexProvider(async()=>peer,'fixture-connection',undefined,'C:/fixture');await provider.inspect();peer.handlers.set('model/list',()=>({data:[{model:'synthetic-model',displayName:'Synthetic',isDefault:true}],nextCursor:null}));const surface=provider.readOnlyReviewSurface();await provider.create('C:/fixture','synthetic-model',{purpose:'read-only-review',toolSurface:surface});let skillReads=0;(provider as any).skillItemsForTurn=async()=>{skillReads++;throw Error('SKILL_MUST_NOT_RESOLVE');};peer.handlers.set('turn/start',p=>{assert.deepEqual(p.input,[{type:'text',text:'Evidence $skill /skill',text_elements:[]}]);assert.equal(p.approvalPolicy,'never');setImmediate(()=>{peer.event('item/completed',{threadId:'thread',turnId:'review',item:{type:'agentMessage',id:'reply',text:'SYNTHETIC'}});peer.event('turn/completed',{threadId:'thread',turn:{id:'review',status:'completed'}});});return{turn:{id:'review'}};});const result=await provider.send('thread',{text:'Evidence $skill /skill',readOnlyReview:true},{delta:()=>{},approval:()=>{},resolved:()=>{}});assert.equal(result.text,'SYNTHETIC');assert.equal(skillReads,0);await assert.rejects(()=>provider.send('thread',{text:'wrong-purpose'},{delta:()=>{},approval:()=>{},resolved:()=>{}}));await provider.dispose();});
