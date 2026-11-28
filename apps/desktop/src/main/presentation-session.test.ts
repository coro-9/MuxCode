import {fixtureRunIdentity} from './providers/run-identity.fixture.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HostService } from './host-service.js';
import { ProviderCoordinator, type ProviderAdapter, type ProviderInput, type ProviderTurnResult } from './providers/core.js';
import { RICH_OUTPUT_HINT } from './rich-output-hint.js';
import type { ProviderConnection, ProviderId } from '@muse-code-desktop/shared-contracts';
import type { TurnParts } from './turn-input.js';

type Terminal = 'completed' | 'cancelled';
type HostOutcome = Terminal | Error;
type HostRequest = { readonly input: readonly { readonly type: string; readonly text?: string }[] };

function hasHint(input: ProviderInput): boolean { return input.text.includes(RICH_OUTPUT_HINT); }
function textParts(input: readonly { readonly type: string; readonly text?: string }[]): string[] {
  return input.filter(part => part.type === 'text').map(part => part.text ?? '');
}
function occurrences(value: string, token: string): number { return value.split(token).length - 1; }

function fakeAdapter(id: ProviderId, options: {
  readonly retainsContext?: boolean;
  readonly runtimeSessionId?: string;
  readonly host?: HostService;
  readonly hostSessionId?: string;
} = {}) {
  let modelId = 'model-a';
  let serial = 0;
  const scope: ProviderConnection = {
    providerId: id, connectionId: `${id}-connection`, runtimeId: `${id}-runtime`, generation: 1,
    accountId: 'fixture-account', state: 'connected',
  };
  const inputs: ProviderInput[] = [];
  const outcomes: Array<ProviderTurnResult | Error> = [];
  const calls: string[] = [];
  const yes = { state: 'supported' as const };
  const adapter: ProviderAdapter = {
    ...(options.retainsContext === true ? { presentationContext: 'session' as const } : {}),
    descriptor: { id, name: `Fake ${id}`, runtime: 'unit fixture', capabilities: { resume: yes, modelChange: yes, cancellation: yes, approvals: yes, usage: yes, images: yes, files: yes, commands: yes } },
    connection: () => scope,
    inspect: async () => scope,
    connect: async () => scope,
    disconnect: async () => {},
    models: async () => [],
    create: async (_path, requestedModel) => ({ id: options.runtimeSessionId ?? `${id}-session-${++serial}`, modelId: requestedModel ?? modelId }),
    resume: async (runtimeSessionId, _path, requestedModel) => ({ id: runtimeSessionId, modelId: requestedModel || modelId }),
    selectModel: async (_sessionId, next) => { modelId = next; return next; },
    send: async (sessionId, input) => {
      calls.push('send');
      inputs.push(input);
      if (options.host) {
        const hostId = options.hostSessionId ?? sessionId;
        const strict = input.expectedResultContract !== undefined;
        const result = await options.host.sendTurn(hostId, input.text, () => {}, undefined, undefined, undefined, undefined, strict);
        return { text: result.text, stopped: result.stopped };
      }
      const outcome = outcomes.shift() ?? { text: 'fixture response', stopped: false };
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
    subscribe: () => () => {},
    dispose: async () => {},
  };
  return { adapter, inputs, outcomes, calls, scope };
}

function hostFixture(outcomes: HostOutcome[] = []) {
  const host = new HostService();
  const raw = host as unknown as { sessions: Map<string, unknown>; status: {state:'ready'}; connection: {command: () => Promise<never>} };
  // A live synthetic connection accompanies the synthetic SDK session. No process is spawned.
  raw.status = { state: 'ready' };
  raw.connection = { command: async () => { throw Error('Unexpected native command in presentation fixture'); } };
  const requests: HostRequest[] = [];
  let sequence = 0;
  const session = {
    fold: { items: new Map() },
    sendUserTurn: async (request: HostRequest) => {
      requests.push(request);
      const outcome = outcomes.shift() ?? 'completed';
      if (outcome instanceof Error) throw outcome;
      const turnId = `turn-${++sequence}`;
      return {
        turnId,
        completed: Promise.resolve({ kind: 'completed', params: { sessionId: 'native-host-session', turnId, terminal: outcome } }),
        async *items() {},
        async *deltas() {},
      };
    },
  };
  raw.sessions.set('native-handle', { hostSessionId: 'native-host-session', session, lastTurn: null, requestedPermission: null });
  return { host, requests };
}

async function dispose(coordinator: ProviderCoordinator): Promise<void> { await coordinator.dispose(); }

describe('session-aware presentation guidance', () => {
  it('sends one compact hint on the first ordinary text, then leaves later topics unchanged', async (t) => {
    const coordinator = new ProviderCoordinator(fixtureRunIdentity(t));
    const fixture = fakeAdapter('codex', { retainsContext: true });
    coordinator.register(fixture.adapter);
    try {
      const binding = await coordinator.create('codex', 'C:/fixture/project', 'model-a');
      const first = 'Hello — please keep this concise.';
      const second = 'أريد مقارنة تفاعلية بين طرق تنظيم المعرفة في الموسيقى والرياضيات.';
      await coordinator.send(binding.sessionId, { text: first });
      await coordinator.send(binding.sessionId, { text: second });
      assert.equal(fixture.inputs.length, 2, 'one adapter call per user send');
      assert.ok(hasHint(fixture.inputs[0]!), 'first turn receives the presentation contract');
      assert.equal(occurrences(fixture.inputs[0]!.text, RICH_OUTPUT_HINT), 1, 'the contract appears once');
      assert.equal(fixture.inputs[1]!.text, second, 'second turn has no repeated overhead, regardless of language or topic');
      assert.equal(fixture.calls.length, 2, 'guidance adds no model or tool calls');
    } finally { await dispose(coordinator); }
  });

  it('keeps strict contract turns hint-free without consuming the ordinary session hint', async (t) => {
    const coordinator = new ProviderCoordinator(fixtureRunIdentity(t));
    const fixture = fakeAdapter('codex', { retainsContext: true });
    coordinator.register(fixture.adapter);
    try {
      const binding = await coordinator.create('codex', 'C:/fixture/project', 'model-a');
      await coordinator.send(binding.sessionId, { text: 'structured result', expectedResultContract: { contractId: 'trading.quant', version: 1 } as never, resultScopeId: 'fixture-scope' });
      assert.equal(hasHint(fixture.inputs[0]!), false, 'typed result contract owns the first turn');
      await coordinator.send(binding.sessionId, { text: 'ordinary follow-up' });
      assert.ok(hasHint(fixture.inputs[1]!), 'strict turn did not acknowledge presentation');
      await coordinator.send(binding.sessionId, { text: 'second ordinary follow-up' });
      assert.equal(hasHint(fixture.inputs[2]!), false, 'successful ordinary turn acknowledges it once');
    } finally { await dispose(coordinator); }
  });

  it('does not acknowledge stopped or failed attempts; the next retry receives the same hint', async (t) => {
    for (const firstOutcome of [{ text: '', stopped: true } as const, new Error('synthetic provider failure')]) {
      const coordinator = new ProviderCoordinator(fixtureRunIdentity(t));
      const fixture = fakeAdapter('codex', { retainsContext: true });
      fixture.outcomes.push(firstOutcome);
      coordinator.register(fixture.adapter);
      try {
        const binding = await coordinator.create('codex', 'C:/fixture/project', 'model-a');
        if (firstOutcome instanceof Error) await assert.rejects(coordinator.send(binding.sessionId, { text: 'retry this' }), /synthetic provider failure/);
        else {
          const stopped = await coordinator.send(binding.sessionId, { text: 'retry this' });
          assert.equal(stopped.stopped, true);
        }
        assert.ok(hasHint(fixture.inputs[0]!), 'first attempt receives guidance');
        await coordinator.send(binding.sessionId, { text: 'retry this' });
        assert.ok(hasHint(fixture.inputs[1]!), 'failed or stopped attempt leaves retry guidance available');
        await coordinator.send(binding.sessionId, { text: 'later ordinary turn' });
        assert.equal(hasHint(fixture.inputs[2]!), false, 'successful retry acknowledges guidance');
      } finally { await dispose(coordinator); }
    }
  });

  it('reissues guidance for model changes, new bindings, resumed bindings, and provider changes', async (t) => {
    const coordinator = new ProviderCoordinator(fixtureRunIdentity(t));
    const codex = fakeAdapter('codex', { retainsContext: true });
    const copilot = fakeAdapter('copilot', { retainsContext: true });
    coordinator.register(codex.adapter);
    coordinator.register(copilot.adapter);
    try {
      const first = await coordinator.create('codex', 'C:/fixture/project', 'model-a');
      await coordinator.send(first.sessionId, { text: 'first' });
      await coordinator.send(first.sessionId, { text: 'same binding' });
      assert.ok(hasHint(codex.inputs[0]!));
      assert.equal(hasHint(codex.inputs[1]!), false);

      const changed = await coordinator.selectModel(first.sessionId, 'model-b');
      assert.equal(changed.modelId, 'model-b');
      await coordinator.send(first.sessionId, { text: 'after model change' });
      assert.ok(hasHint(codex.inputs[2]!), 'new binding object after model change receives guidance');

      const created = await coordinator.create('codex', 'C:/fixture/other-project', 'model-b');
      await coordinator.send(created.sessionId, { text: 'new native session' });
      assert.ok(hasHint(codex.inputs[3]!), 'new session gets its own first-turn guidance');

      const resumed = await coordinator.create('codex', 'C:/fixture/project', 'model-b', { runtimeSessionId: 'persisted-native-session', accountId: 'fixture-account' });
      await coordinator.send(resumed.sessionId, { text: 'resumed native session' });
      assert.ok(hasHint(codex.inputs[4]!), 'resumed binding gets guidance again');

      const otherProvider = await coordinator.create('copilot', 'C:/fixture/project', 'model-a');
      await coordinator.send(otherProvider.sessionId, { text: 'provider-specific first turn' });
      assert.ok(hasHint(copilot.inputs[0]!), 'another provider has independent session guidance');
      await coordinator.send(otherProvider.sessionId, { text: 'provider-specific second turn' });
      assert.equal(hasHint(copilot.inputs[1]!), false);
      await coordinator.send(first.sessionId, { text: 'codex still acknowledged' });
      assert.equal(hasHint(codex.inputs[5]!), false, 'provider change does not reset the original binding');
    } finally { await dispose(coordinator); }
  });

  it('keeps the compact fallback on each turn for adapters without retained session context', async (t) => {
    const coordinator = new ProviderCoordinator(fixtureRunIdentity(t));
    const fixture = fakeAdapter('codex', { retainsContext: false });
    coordinator.register(fixture.adapter);
    try {
      const binding = await coordinator.create('codex', 'C:/fixture/project', 'model-a');
      await coordinator.send(binding.sessionId, { text: 'one' });
      await coordinator.send(binding.sessionId, { text: 'two' });
      assert.ok(hasHint(fixture.inputs[0]!));
      assert.ok(hasHint(fixture.inputs[1]!), 'unknown/stateless adapter does not claim once-per-session retention');
    } finally { await dispose(coordinator); }
  });

  it('HostService leaves strict results unhinted, does not acknowledge them, and adds guidance to the first text part', async () => {
    const fixture = hostFixture();
    const imageThenPrompt = [{ type: 'image', mediaType: 'image/png', base64Data: 'AQ==' }] as TurnParts;
    await fixture.host.sendTurn('native-handle', 'strict final', () => {}, undefined, undefined, undefined, undefined, true);
    assert.equal(occurrences(textParts(fixture.requests[0]!.input).join(''), RICH_OUTPUT_HINT), 0, 'strict turn has no display guidance');
    await fixture.host.sendTurn('native-handle', 'ordinary answer', () => {}, imageThenPrompt);
    const parts = fixture.requests[1]!.input;
    assert.equal(parts[0]!.type, 'image', 'non-text parts keep their order');
    assert.equal(occurrences(textParts(parts).join(''), RICH_OUTPUT_HINT), 1, 'guidance is placed on the appended first text part');
    assert.ok(textParts(parts)[0]!.includes('ordinary answer'));
    await fixture.host.sendTurn('native-handle', 'after ordinary ACK', () => {});
    assert.equal(occurrences(textParts(fixture.requests[2]!.input).join(''), RICH_OUTPUT_HINT), 0, 'successful ordinary turn acknowledges host guidance');

    const rawHost = fixture.host as unknown as { status: { state: string }; connection: { command: () => Promise<{ status: string }> } | null; foldFamily: () => { modelId: string } };
    rawHost.status = { state: 'ready' };
    rawHost.connection = { command: async () => ({ status: 'accepted' }) };
    rawHost.foldFamily = () => ({ modelId: 'model-b' });
    const modelChange = await fixture.host.selectModel('native-handle', 'model-b');
    assert.equal(modelChange.applied, true, 'accepted native model change resets presentation acknowledgment');
    await fixture.host.sendTurn('native-handle', 'first turn after model change', () => {});
    assert.ok(textParts(fixture.requests[3]!.input).some(text => text.includes(RICH_OUTPUT_HINT)), 'HostService reissues guidance after model change');
  });

  it('HostService retries guidance after native failure and cancellation', async () => {
    for (const firstOutcome of [new Error('synthetic native failure'), 'cancelled' as const]) {
      const fixture = hostFixture([firstOutcome, 'completed', 'completed']);
      if (firstOutcome instanceof Error) await assert.rejects(fixture.host.sendTurn('native-handle', 'retry host turn', () => {}), /synthetic native failure/);
      else {
        const stopped = await fixture.host.sendTurn('native-handle', 'retry host turn', () => {});
        assert.equal(stopped.stopped, true);
      }
      await fixture.host.sendTurn('native-handle', 'retry host turn', () => {});
      await fixture.host.sendTurn('native-handle', 'later host turn', () => {});
      assert.ok(textParts(fixture.requests[0]!.input).some(text => text.includes(RICH_OUTPUT_HINT)), 'first attempt was guided');
      assert.ok(textParts(fixture.requests[1]!.input).some(text => text.includes(RICH_OUTPUT_HINT)), 'failed/stopped attempt did not acknowledge guidance');
      assert.equal(textParts(fixture.requests[2]!.input).some(text => text.includes(RICH_OUTPUT_HINT)), false, 'successful retry acknowledged guidance');
    }
  });

  it('nested coordinator and HostService deduplicate guidance without extra provider or SDK calls', async (t) => {
    const host = hostFixture();
    const coordinator = new ProviderCoordinator(fixtureRunIdentity(t));
    const fixture = fakeAdapter('muse', { retainsContext: true, host: host.host, hostSessionId: 'native-handle' });
    coordinator.register(fixture.adapter);
    try {
      const binding = await coordinator.create('muse', 'C:/fixture/project', 'model-a');
      await coordinator.send(binding.sessionId, { text: 'simple greeting' });
      await coordinator.send(binding.sessionId, { text: 'بشرح قصير عن موضوع جديد' });
      const sentToNative = host.requests.map(request => textParts(request.input).join(''));
      assert.equal(sentToNative.length, 2, 'one native SDK send per user turn');
      assert.equal(occurrences(sentToNative[0]!, RICH_OUTPUT_HINT), 1, 'nested layers include the contract exactly once');
      assert.equal(occurrences(sentToNative[1]!, RICH_OUTPUT_HINT), 0, 'both layers acknowledge the same successful session turn');
      assert.equal(fixture.calls.length, 2, 'one provider-adapter call per user turn');
    } finally { await dispose(coordinator); }
  });
});
