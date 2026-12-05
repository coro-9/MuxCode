import {RunIdentityStore} from '../../../../../packages/run-identity/src/index.mjs';
import { describe, it } from 'node:test';
import { fenceLegacyProviderContext } from '../project-registry-store.js';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  blankRegistry,
  addProject,
  updateConversation,
  validateRegistry,
} from '@muse-code-desktop/domain/projects';
import type {
  ProviderModel,
  ProviderEvent,
  ProviderConnection,
  ProviderUsageSnapshot,
} from '@muse-code-desktop/shared-contracts';
import { ProviderCoordinator, type ProviderAdapter } from './core.js';
import {
  ProviderConversations,
  canonicalWorkspace,
  readProviderOwner,
} from './conversations.js';
import { AttachmentStore } from '../attachments.js';
import { ProviderUsage } from './usage.js';
import { secureIpc } from './secure-ipc.js';
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'mux-provider-fixture-'));
  const project = join(root, 'project');
  mkdirSync(project);
  const store = new AttachmentStore();
  store.init(join(root, 'attachments'));
  let reg = addProject(blankRegistry(), project).registry;
  let scope: ProviderConnection = {
    providerId: 'codex',
    connectionId: 'fixture-connection',
    runtimeId: 'runtime1',
    generation: 1,
    accountId: 'account1',
    state: 'connected',
  };
  const calls: { method: string; args: any[] }[] = [],
    listeners = new Set<(e: ProviderEvent) => void>();
  const model = (): ProviderModel => ({
    ...scope,
    modelId: 'fixture-model',
    displayName: 'Fixture model',
    isDefault: true,
    capabilities: { images: true },
  });
  const yes = { state: 'supported' as const };
  const adapter: ProviderAdapter = {
    descriptor: {
      id: 'codex',
      name: 'Fixture',
      runtime: 'Fixture',
      capabilities: {
        resume: yes,
        modelChange: yes,
        cancellation: yes,
        approvals: yes,
        usage: yes,
        images: yes,
        files: yes,
        commands: yes,
      },
    },
    connection: () => scope,
    inspect: async () => scope,
    connect: async () => scope,
    disconnect: async () => {},
    models: async () => [model()],
    create: async (...args) => {
      calls.push({ method: 'create', args });
      return { id: randomUUID(), modelId: 'fixture-model' };
    },
    resume: async (...args) => {
      calls.push({ method: 'resume', args });
      return { id: args[0], modelId: 'fixture-model' };
    },
    send: async (...args) => {
      calls.push({ method: 'send', args });
      return { text: 'fixture response', stopped: false };
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose: async () => {},
  };
  const coordinator = new ProviderCoordinator(new RunIdentityStore(join(root,'run-identity')));
  coordinator.register(adapter);
  const service = new ProviderConversations(
    coordinator,
    async () => reg,
    async (next) => {
      reg = validateRegistry(next);
    },
    () => store,
  );
  return {
    root,
    project,
    store,
    model,
    adapter,
    coordinator,
    service,
    calls,
    reg: () => reg,
    setReg: (r: typeof reg) => {
      reg = r;
    },
    scope: () => scope,
    setScope: (s: Partial<ProviderConnection>) => {
      scope = { ...scope, ...s };
    },
    emit: (e: ProviderEvent) => {
      for (const l of listeners) l(e);
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}
describe('main-owned provider conversation routing', () => {
  it('creates empty owned conversation and resumes only its persisted official session/account/project', async () => {
    const f = setup();
    try {
      const c = await f.service.create(f.reg().projects[0].id, f.model());
      assert.deepEqual(c.messages, []);
      assert.deepEqual(c.attachments, []);
      assert.equal(c.hostSessionId, undefined);
      assert.equal(f.calls.length, 0);
      const b = await f.service.open(c.id);
      assert.equal(f.calls[0].method, 'create');
      const saved = f.reg();
      const second = new ProviderConversations(
        f.coordinator,
        async () => saved,
        async () => {},
        () => f.store,
      );
      const resumed = await second.open(c.id);
      assert.equal(resumed.runtimeSessionId, b.runtimeSessionId);
      assert.equal(f.calls[1].method, 'resume');
      f.setScope({ accountId: 'other', generation: 2 });
      await assert.rejects(f.service.open(c.id), /account that owns/);
      assert.equal(f.calls.length, 2);
    } finally {
      f.dispose();
    }
  });
  it('opens a fresh official session for an upgraded chat and sends only its new request', async () => {
    const f = setup();
    try {
      const c = await f.service.create(f.reg().projects[0].id, f.model());
      const legacy = updateConversation(f.reg(), c.id, {
        provider: {...c.provider, runtimeSessionId: 'private-old-session', runtimeId: 'old-runtime', generation: 9, resumable: false},
        messages: [{id: 'old', role: 'assistant', text: 'PRIVATE_OLD_MESSAGE', state: 'completed', at: '2026-01-01'}],
      });
      f.setReg(fenceLegacyProviderContext({...legacy, providerContextVersion: undefined, drafts: {[c.id]: 'PRIVATE_DRAFT'}}));
      const session = await f.service.open(c.id);
      await f.service.send(c.id, session.sessionId, randomUUID(), 'new request', []);
      assert.deepEqual(f.calls.map(call => call.method), ['create', 'send']);
      assert.match(JSON.stringify(f.calls), /new request/);
      assert.doesNotMatch(JSON.stringify(f.calls), /PRIVATE_|private-old-session/);
      const stored = f.reg().conversations.find(chat => chat.id === c.id)!;
      assert.equal(stored.messages[0].text, 'PRIVATE_OLD_MESSAGE');
      assert.equal(stored.provider?.accountId, c.provider?.accountId);
      assert.equal(stored.provider?.runtimeSessionId, session.runtimeSessionId);
    } finally { f.dispose(); }
  });
  it('preserves unknown provider ownership instead of falling back to Muse', () => {
    const f = setup();
    try {
      const unknown = {
        version: 99,
        providerId: 'future-provider',
        future: 'preserved',
      };
      assert.throws(() => readProviderOwner(unknown), /unsupported/);
      const reg = {
        ...f.reg(),
        conversations: [
          {
            id: 'future',
            projectId: f.reg().projects[0].id,
            title: 'Future',
            createdAt: 'x',
            updatedAt: 'x',
            pinned: false,
            archived: false,
            messages: [],
            attachments: [],
            provider: unknown,
          },
        ],
      };
      assert.deepEqual(
        validateRegistry(reg).conversations[0].provider,
        unknown,
      );
    } finally {
      f.dispose();
    }
  });
  it('refuses foreign attachment ownership and sends only explicitly submitted staged content', async () => {
    const f = setup();
    try {
      const c = await f.service.create(f.reg().projects[0].id, f.model()),
        b = await f.service.open(c.id);
      const foreign = f.store.stageText(
        'other-conversation',
        'secret other draft',
        'other.txt',
      );
      f.setReg(
        updateConversation(f.reg(), c.id, { attachments: [foreign.id] }),
      );
      await assert.rejects(
        f.service.send(c.id, b.sessionId, randomUUID(), 'hello', [foreign.id]),
        /another conversation/,
      );
      assert.equal(f.calls.filter((c) => c.method === 'send').length, 0);
      const own = f.store.stageText(
        c.id,
        'only submitted fixture',
        'owned.txt',
      );
      f.setReg(
        updateConversation(f.reg(), c.id, {
          attachments: [own.id, foreign.id],
        }),
      );
      await f.service.send(c.id, b.sessionId, randomUUID(), 'hello', [own.id]);
      const sent = f.calls.find((c) => c.method === 'send')!.args[1];
      assert.match(sent.text, /only submitted fixture/);
      assert.doesNotMatch(sent.text, /secret other draft/);
    } finally {
      f.dispose();
    }
  });
  it('uses canonical project identity across filesystem aliases and refuses stale model targets', async () => {
    const f = setup();
    try {
      const alias = join(f.root, 'alias');
      symlinkSync(
        f.project,
        alias,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      assert.equal(canonicalWorkspace(alias), canonicalWorkspace(f.project));
      const release = f.coordinator.reserveProject(canonicalWorkspace(alias));
      assert.throws(
        () => f.coordinator.reserveProject(canonicalWorkspace(f.project)),
        /busy/,
      );
      release();
      const target = f.model();
      f.setScope({ generation: 2 });
      await assert.rejects(
        f.service.create(f.reg().projects[0].id, target),
        /stale-binding/,
      );
    } finally {
      f.dispose();
    }
  });
});
describe('main quota owner and IPC authority', () => {
  it('drops actual old-account and disposed in-flight replies without publishing', async () => {
    for (const disposal of [false, true]) {
      const f = setup();
      try {
        let finish!: (u: ProviderUsageSnapshot) => void;
        f.adapter.usage = () => new Promise((r) => (finish = r));
        const emitted: ProviderUsageSnapshot[] = [];
        const usage = new ProviderUsage(f.coordinator, (u) => emitted.push(u));
        const old = {
          ...f.scope(),
          state: 'available' as const,
          fetchedAt: '2026-09-08T00:00:00Z',
          buckets: [],
        };
        const read = usage.read('codex');
        if (disposal) usage.dispose();
        else {
          f.setScope({ accountId: 'account2', generation: 2 });
          f.emit({ type: 'connection', connection: f.scope() });
        }
        finish(old);
        assert.equal((await read).state, 'unavailable');
        assert.equal(emitted.length, 0);
        usage.dispose();
      } finally {
        f.dispose();
      }
    }
  });
  it('retains a project lock after an unconfirmed runtime exit until successful disconnect', async () => {
    const f = setup();
    try {
      const { ProviderFault } = await import('./core.js');
      f.adapter.send = async () => {
        throw new ProviderFault('runtime-stop-failed');
      };
      const c = await f.service.create(f.reg().projects[0].id, f.model()),
        b = await f.service.open(c.id);
      await assert.rejects(
        f.service.send(c.id, b.sessionId, randomUUID(), 'x', []),
      );
      assert.throws(() => f.coordinator.reserveProject(f.project), /busy/);
      await f.coordinator.disconnect('codex');
      const release = f.coordinator.reserveProject(f.project);
      release();
    } finally {
      f.dispose();
    }
  });
  it('deduplicates reads, lets newer push beat old poll, and drops old-account replies', async () => {
    const f = setup();
    try {
      let resolve!: (u: ProviderUsageSnapshot) => void,
        calls = 0;
      f.adapter.usage = () => {
        calls++;
        return new Promise((r) => (resolve = r));
      };
      const emitted: ProviderUsageSnapshot[] = [];
      const usage = new ProviderUsage(f.coordinator, (u) => emitted.push(u));
      const snapshot = (remainingPercent: number): ProviderUsageSnapshot => ({
        ...f.scope(),
        state: 'available',
        fetchedAt: '2026-09-08T00:00:00Z',
        buckets: [
          { id: 'actual', label: 'Actual', unlimited: false, remainingPercent },
        ],
      });
      const read = usage.read('codex'),
        duplicate = usage.read('codex');
      assert.equal(calls, 1);
      const pushed = snapshot(24);
      f.emit({ type: 'usage', usage: pushed });
      resolve(snapshot(99));
      assert.equal((await read).buckets[0].remainingPercent, 24);
      assert.equal((await duplicate).buckets[0].remainingPercent, 24);
      assert.equal(emitted.at(-1)?.buckets[0].remainingPercent, 24);
      usage.dispose();
    } finally {
      f.dispose();
    }
  });
  it('validates sender before invoking and serializes registry writes without blocking unrelated reads', async () => {
    const handlers = new Map<string, Function>();
    const raw = {
      handle: (name: string, fn: Function) => handlers.set(name, fn),
    };
    const valid = { sender: 'main', senderFrame: 'main-frame' };
    const ipc = secureIpc(raw as any, (e) => e === (valid as any));
    let release!: () => void;
    const order: string[] = [];
    ipc.handle('conv:update', async () => {
      order.push('start');
      await new Promise<void>((r) => (release = r));
      order.push('end');
    });
    ipc.handle('provider:conversationNew', async () => {
      order.push('new');
    });
    ipc.handle('provider:list', async () => {
      order.push('list');
    });
    await assert.rejects(handlers.get('conv:update')!({}, 1), /IPC_SENDER/);
    const first = handlers.get('conv:update')!(valid);
    await new Promise((r) => setImmediate(r));
    const next = handlers.get('provider:conversationNew')!(valid);
    await handlers.get('provider:list')!(valid);
    assert.deepEqual(order, ['start', 'list']);
    release();
    await first;
    await next;
    assert.deepEqual(order, ['start', 'list', 'end', 'new']);
  });
});

describe('provider connections are independent, never exclusive', () => {
  function adapters() {
    const disconnected: string[] = [];
    const yes = { state: 'supported' as const };
    const states = new Map<string, ProviderConnection['state']>([
      ['muse', 'connected'],
      ['codex', 'connected'],
      ['copilot', 'connected'],
      ['kimi', 'connected'],
      ['grok', 'connected'],
    ]);
    const coordinator = new ProviderCoordinator();
    for (const id of ['muse', 'codex', 'copilot', 'kimi', 'grok'] as const) {
      const connection = (): ProviderConnection => ({
        providerId: id,
        connectionId: `${id}-connection`,
        generation: 1,
        runtimeId: `${id}-runtime`,
        state: states.get(id) ?? 'disconnected',
      });
      const adapter: ProviderAdapter = {
        descriptor: {
          id,
          name: id,
          runtime: id,
          capabilities: {
            resume: yes,
            modelChange: yes,
            cancellation: yes,
            approvals: yes,
            usage: yes,
            images: yes,
            files: yes,
            commands: yes,
          },
        },
        connection,
        inspect: async () => connection(),
        connect: async () => connection(),
        disconnect: async () => {
          disconnected.push(id);
          states.set(id, 'disconnected');
        },
        models: async () => [],
        create: async () => ({ id: randomUUID(), modelId: 'm' }),
        send: async () => ({ text: '', stopped: false }),
        subscribe: () => () => undefined,
        dispose: async () => {},
      };
      coordinator.register(adapter);
    }
    return { coordinator, disconnected, states };
  }

  it('disconnecting one provider leaves the others connected', async () => {
    const f = adapters();
    await f.coordinator.disconnect('muse');
    assert.deepEqual(f.disconnected, ['muse']);
    assert.deepEqual(
      f.coordinator.list().map((r) => `${r.descriptor.id}:${r.connection.state}`),
      ['muse:disconnected', 'codex:connected', 'copilot:connected', 'kimi:connected', 'grok:connected'],
    );
  });

  it('model discovery is per-provider and never crosses ownership', async () => {
    const f = adapters();
    for (const id of ['muse', 'codex', 'copilot', 'kimi', 'grok'] as const) {
      assert.deepEqual(await f.coordinator.adapter(id).models(), []);
    }
    assert.deepEqual(
      f.coordinator.list().filter((r) => r.connection.state === 'connected').length,
      5,
      'reading catalogs disconnects nothing',
    );
  });
});
