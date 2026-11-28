import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  blankRegistry,
  addProject,
  updateConversation,
  validateRegistry,
} from '@muse-code-desktop/domain/projects';
import type {
  ProductPermission,
  ProviderConnection,
  ProviderModel,
} from '@muse-code-desktop/shared-contracts';
import { ProviderCoordinator, ProviderFault, type ProviderAdapter } from './core.js';
import { ProviderConversations, isEmptyLegacyResumeRow } from './conversations.js';
import { AttachmentStore } from '../attachments.js';

const yes = { state: 'supported' as const };

function setup(providerId: 'codex' | 'copilot' = 'codex') {
  const root = mkdtempSync(join(tmpdir(), 'muxbeta12-recovery-'));
  const project = join(root, 'project');
  mkdirSync(project);
  const store = new AttachmentStore();
  store.init(join(root, 'attachments'));
  let reg = addProject(blankRegistry(), project).registry;
  const scope: ProviderConnection = {
    providerId,
    connectionId: 'fixture-connection',
    runtimeId: 'runtime1',
    generation: 1,
    accountId: 'account1',
    state: 'connected',
  };
  const behavior: {
    create: () => Promise<{ id: string; modelId: string }>;
    resume: () => Promise<{ id: string; modelId: string }>;
  } = {
    create: async () => ({ id: 'native-1', modelId: 'fixture-model' }),
    resume: async () => ({ id: 'native-1', modelId: 'fixture-model' }),
  };
  const modes = new Map<string, ProductPermission>();
  const model = (): ProviderModel => ({
    ...scope,
    modelId: 'fixture-model',
    displayName: 'Fixture model',
    isDefault: true,
    capabilities: { images: true },
  });
  const adapter: ProviderAdapter = {
    descriptor: {
      id: providerId,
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
    create: async () => behavior.create(),
    resume: async () => behavior.resume(),
    send: async () => ({ text: 'fixture', stopped: false }),
    subscribe: () => () => {},
    dispose: async () => {},
    approvalModeOf: (runtimeSessionId) => modes.get(runtimeSessionId) ?? 'ask',
    setApprovalMode: async (runtimeSessionId, mode) => {
      modes.set(runtimeSessionId, mode);
      return mode;
    },
  };
  const coordinator = new ProviderCoordinator();
  coordinator.register(adapter);
  const service = () =>
    new ProviderConversations(
      coordinator,
      async () => reg,
      async (next) => {
        reg = validateRegistry(next);
      },
      () => store,
    );
  return {
    service,
    behavior,
    model,
    reg: () => reg,
    setReg: (r: typeof reg) => {
      reg = validateRegistry(r);
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe('legacy session recovery (beta.12)', () => {
  it('detects provably-empty legacy rows conservatively', () => {
    assert.equal(isEmptyLegacyResumeRow({ messages: [], attachments: [] } as never), true);
    assert.equal(
      isEmptyLegacyResumeRow({
        messages: [{ role: 'user', text: '  ', state: 'completed', at: '' }],
        attachments: [],
      } as never),
      true,
    );
    assert.equal(
      isEmptyLegacyResumeRow({
        messages: [{ role: 'user', text: 'hi', state: 'completed', at: '' }],
        attachments: [],
      } as never),
      false,
    );
    // Any text-bearing status/tool event blocks pruning.
    assert.equal(
      isEmptyLegacyResumeRow({
        messages: [{ role: 'status', text: 'working', state: 'completed', at: '' }],
        attachments: [],
      } as never),
      false,
    );
    assert.equal(
      isEmptyLegacyResumeRow({ messages: [], attachments: ['a'] } as never),
      false,
    );
  });

  it('prunes an empty legacy row on resume failure instead of generic transport', async () => {
    const f = setup();
    try {
      const c = await f.service().create(f.reg().projects[0].id, f.model());
      await f.service().open(c.id);
      assert.ok(
        (f.reg().conversations.find((x) => x.id === c.id)?.provider as { runtimeSessionId?: string })
          ?.runtimeSessionId,
      );
      f.behavior.resume = async () => {
        throw new ProviderFault('transport');
      };
      await assert.rejects(f.service().open(c.id), (error: unknown) => {
        assert.ok(error instanceof ProviderFault);
        assert.equal(error.code, 'empty-legacy-pruned');
        return true;
      });
      assert.equal(
        f.reg().conversations.some((x) => x.id === c.id),
        false,
      );
    } finally {
      f.dispose();
    }
  });

  it('prunes an empty legacy row on typed unresumable resume too', async () => {
    const f = setup();
    try {
      const c = await f.service().create(f.reg().projects[0].id, f.model());
      await f.service().open(c.id);
      f.behavior.resume = async () => {
        throw new ProviderFault('session-unresumable', 'dead');
      };
      await assert.rejects(f.service().open(c.id), (error: unknown) => {
        assert.ok(error instanceof ProviderFault);
        assert.equal(error.code, 'empty-legacy-pruned');
        return true;
      });
      assert.equal(
        f.reg().conversations.some((x) => x.id === c.id),
        false,
      );
    } finally {
      f.dispose();
    }
  });

  it('preserves non-empty history with the recoverable unresumable state', async () => {
    const f = setup();
    try {
      const c = await f.service().create(f.reg().projects[0].id, f.model());
      await f.service().open(c.id);
      f.setReg(
        updateConversation(f.reg(), c.id, {
          messages: [
            { role: 'user', text: 'real history', state: 'completed', at: new Date().toISOString() },
          ],
        }),
      );
      f.behavior.resume = async () => {
        throw new ProviderFault('session-unresumable', 'dead');
      };
      await assert.rejects(f.service().open(c.id), (error: unknown) => {
        assert.ok(error instanceof ProviderFault);
        assert.equal(error.code, 'session-unresumable');
        return true;
      });
      const kept = f.reg().conversations.find((x) => x.id === c.id);
      assert.ok(kept);
      assert.equal(
        (kept.provider as { resumable?: boolean }).resumable,
        false,
      );
      assert.equal(kept.messages.length, 1);
    } finally {
      f.dispose();
    }
  });

  it('leaves fresh rows alone on transport failures', async () => {
    const f = setup();
    try {
      const c = await f.service().create(f.reg().projects[0].id, f.model());
      // Never opened: no persisted runtime session, so no prune path.
      // Fresh rows open via create, not resume: fail the create instead.
      f.behavior.create = async () => {
        throw new ProviderFault('transport');
      };
      await assert.rejects(f.service().open(c.id), (error: unknown) => {
        assert.ok(error instanceof ProviderFault);
        assert.equal(error.code, 'transport');
        return true;
      });
      assert.ok(f.reg().conversations.some((x) => x.id === c.id));
    } finally {
      f.dispose();
    }
  });

  it('GITHUB synthetic legacy: non-empty transcript survives typed unresumable', async () => {
    // Models the previously reviewed legacy GitHub Chat 4 shape WITHOUT
    // touching user history: synthetic non-empty transcript + persisted
    // native session id, isolated temp profile/store fixture.
    const f = setup('copilot');
    try {
      const c = await f.service().create(f.reg().projects[0].id, f.model());
      const first = await f.service().open(c.id);
      const nativeId = (
        f.reg().conversations.find((x) => x.id === c.id)?.provider as { runtimeSessionId?: string }
      )?.runtimeSessionId;
      assert.ok(nativeId);
      f.setReg(
        updateConversation(f.reg(), c.id, {
          messages: [
            { role: 'user', text: 'legacy github history', state: 'completed', at: new Date().toISOString() },
            { role: 'assistant', text: 'legacy reply', state: 'completed', at: new Date().toISOString() },
          ],
        }),
      );
      f.behavior.resume = async () => {
        throw new ProviderFault('session-unresumable', 'expired');
      };
      // Fresh service (no cached binding), like a real post-restart open.
      await assert.rejects(f.service().open(c.id), (error: unknown) => {
        assert.ok(error instanceof ProviderFault);
        // Explicit typed error — never a generic transport dead end.
        assert.equal(error.code, 'session-unresumable');
        return true;
      });
      // Recoverable read-only transcript state: history intact, marked.
      const kept = f.reg().conversations.find((x) => x.id === c.id);
      assert.ok(kept);
      assert.equal(kept.messages.length, 2);
      assert.equal((kept.provider as { resumable?: boolean }).resumable, false);
      assert.equal(
        (kept.provider as { runtimeSessionId?: string }).runtimeSessionId,
        nativeId,
      );
      // "Start a new chat" opens a separate ephemeral draft row: no silent
      // replacement session, no auth reset, original row untouched.
      const fresh = await f.service().create(f.reg().projects[0].id, f.model());
      assert.notEqual(fresh.id, c.id);
      assert.ok(f.reg().conversations.some((x) => x.id === c.id));
      assert.equal(f.reg().conversations.find((x) => x.id === c.id)?.messages.length, 2);
      const connection = (await f.service().coordinator.adapter('copilot').inspect()).state;
      assert.equal(connection, 'connected');
      void first;
    } finally {
      f.dispose();
    }
  });

  it('OPENAI synthetic legacy: empty orphan migrates to a fresh draft', async () => {
    // Models the previously reviewed empty OpenAI Chat 7 shape: zero user
    // messages, zero assistant messages, zero tools, zero attachments, but
    // a persisted native id whose backing thread is missing.
    const f = setup('codex');
    try {
      const c = await f.service().create(f.reg().projects[0].id, f.model());
      await f.service().open(c.id);
      const before = f.reg().conversations.find((x) => x.id === c.id)!;
      assert.equal(before.messages.length, 0);
      assert.equal(before.attachments.length, 0);
      assert.ok((before.provider as { runtimeSessionId?: string })?.runtimeSessionId);
      f.behavior.resume = async () => {
        throw new ProviderFault('session-unresumable', 'missing backing thread');
      };
      // Fresh service (no cached binding), like a real post-restart open.
      await assert.rejects(f.service().open(c.id), (error: unknown) => {
        assert.ok(error instanceof ProviderFault);
        // Safe prune/migrate signal — the renderer starts an ephemeral
        // OpenAI draft; nothing non-empty is lost (there was nothing).
        assert.equal(error.code, 'empty-legacy-pruned');
        return true;
      });
      assert.equal(
        f.reg().conversations.some((x) => x.id === c.id),
        false,
      );
    } finally {
      f.dispose();
    }
  });

  it('routes unified approval get/set through the native session', async () => {
    const f = setup();
    try {
      const svc = f.service();
      const c = await svc.create(f.reg().projects[0].id, f.model());
      const b = await svc.open(c.id);
      assert.deepEqual(await svc.approvalState(c.id, b.sessionId), {
        requested: 'ask',
        effectiveMode: 'ask',
      });
      assert.deepEqual(await svc.setApproval(c.id, b.sessionId, 'full'), {
        requested: 'full',
        effectiveMode: 'full',
      });
      assert.deepEqual(await svc.approvalState(c.id, b.sessionId), {
        requested: 'full',
        effectiveMode: 'full',
      });
      await assert.rejects(
        svc.setApproval(c.id, b.sessionId, 'readonly' as never),
        /invalid-input/,
      );
      await assert.rejects(
        svc.approvalState(c.id, 'missing'),
        /stale-binding/,
      );
    } finally {
      f.dispose();
    }
  });
});
