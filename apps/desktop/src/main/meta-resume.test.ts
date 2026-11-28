import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { HostService } from './host-service.js';
import { bindMetaRecovery, isMetaReplayIncompatible, metaResumeInput, type MetaResumeRecovery } from './meta-resume.js';
import { validateRegistry, type ChatMessage, type ProjectRegistry } from '@muse-code-desktop/domain/projects';

const failure = 'provider-private history is incompatible with the active route: reasoning replay `rs_fixture` has no provider attribution after a provider switch; start a fresh turn without opaque reasoning history';
const message = (role: 'user' | 'assistant', text: string): ChatMessage => ({ role, text, state: role === 'user' ? 'sent' : 'completed', at: '2026-09-11T00:00:00.000Z' });
function registry(): ProjectRegistry {
  return validateRegistry({ version: 1, projects: [{ id: 'p', label: 'Fixture', windowsPath: 'D:\\fixture' }], conversations: ['A', 'B'].map(id => ({ id, projectId: 'p', title: id, messages: [message('user', id + ' question'), message('assistant', id + ' answer')], attachments: [], hostSessionId: 'native-' + id })), drafts: { A: 'draft A', B: '' } });
}
type FixtureOptions = { error?: string; kind?: string; text?: string; activity?: boolean; itemKind?: string; persistFail?: boolean; stopOnCreate?: boolean; failReplacement?: boolean };
function fixture(reg: ProjectRegistry, opts: FixtureOptions = {}) {
  const host = new HostService(), raw = host as any;
  const calls: { op: string; id?: string; input?: any; options?: any }[] = [];
  let saved = reg, sequence = 0, localId = '';
  const originals = new Map(reg.conversations.map(c => [c.hostSessionId!, Object.freeze({ reasoning: 'rs_fixture', providerPrivate: 'original-private-artifact' })]));
  function session(id: string, resumed: boolean) {
    const turnId = 'turn-' + ++sequence;
    return {
      sessionId: id, onApproval() {}, onApprovalError() {},
      opening: { result: { session: { approvalMode: { mode: 'promptUnmatched' } } } },
      fold: { items: new Map([['answer', { kind: 'agentMessage', turnId }]]) },
      async sendUserTurn(input: any) {
        calls.push({ op: 'turn', id, input });
        const error = resumed || opts.failReplacement ? { kind: opts.kind ?? 'projectionError', message: opts.error ?? failure } : undefined;
        return {
          turnId, completed: Promise.resolve({ kind: 'completed', params: { error } }),
          async *items() { if ((opts.activity || opts.itemKind) && resumed) yield { kind: opts.itemKind ?? 'toolCall', itemId: 'tool', callId: 'tool', turnId, revision: 1, tool: 'fixture', status: 'completed', visibleOutput: 'tool output' }; },
          async *deltas() { if (!resumed || opts.text) yield { itemId: 'answer', field: 'text', delta: opts.text ?? 'reply' }; },
        };
      },
    };
  }
  raw.status = { state: 'ready', museVersion: '1.0.3' };
  raw.client = {
    async resumeSession({ sessionId }: any) { calls.push({ op: 'resume', id: sessionId }); return session(sessionId, opts.error !== 'none'); },
    async startSession(options: any) {
      const id = 'recovered-' + randomUUID();
      calls.push({ op: 'start', id, options });
      if (opts.stopOnCreate) host.stopTurn(localId);
      return session(id, false);
    },
  };
  raw.connection = {
    async request(_method: string, { sessionId }: any) { calls.push({ op: 'catalog', id: sessionId }); return { providerId: 'meta', models: [{ modelId: 'muse-spark-1.3', isActive: true }] }; },
    async command(op: string, options: any) { calls.push({ op, id: options.sessionId, options }); return { status: 'accepted', effectiveMode: { mode: options.mode } }; },
  };
  async function open(id: string) {
    const c = saved.conversations.find(c => c.id === id)!;
    const recovery: MetaResumeRecovery = {
      workspaceRoot: '/fixture', messages: c.messages, seedPending: c.metaResume?.seedPending ?? false,
      async persist(previous, next, pending) {
        calls.push({ op: 'persist', id: next, options: { previous, pending } });
        if (opts.persistFail) throw new Error('disk refused');
        saved = validateRegistry(JSON.parse(JSON.stringify(bindMetaRecovery(saved, id, previous, next, pending))));
      },
    };
    const opened = await host.resumeSession(c.hostSessionId!, recovery);
    localId = opened.id;
    return opened;
  }
  return { host, raw, calls, originals, open, saved: () => saved };
}

it('R1-01 fresh native session sends normally; no recovery or extra host is created', async () => {
  const f = fixture(registry());
  const fresh = await f.host.openSession('/fixture');
  assert.equal((await f.host.sendTurn(fresh.id, 'تمام', () => {})).text, 'reply');
  assert.deepEqual(f.calls.map(c => c.op), ['start', 'turn']);
  assert.equal(f.host.hasWork(), false);
});

it('R1-02/03/04/05/06 persist and restart A/B twice; exact native resume first, safe recovery stays conversation-bound', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'muxcode-beta6-reg-')), 'projects.json');
  let reg = registry();
  const messages = JSON.stringify(reg.conversations.map(c => c.messages));
  for (let restart = 0; restart < 2; restart++) {
    writeFileSync(path, JSON.stringify(reg));
    const f = fixture(validateRegistry(JSON.parse(readFileSync(path, 'utf8'))));
    for (const id of ['A', 'B']) {
      const previous = f.saved().conversations.find(c => c.id === id)!.hostSessionId;
      const opened = await f.open(id);
      assert.equal(opened.hostSessionId, previous);
      assert.equal(f.calls.at(-1)!.id, previous);
      assert.equal((await f.host.sendTurn(opened.id, id + ' follow-up', () => {})).text, 'reply');
      const next = f.saved().conversations.find(c => c.id === id)!;
      assert.notEqual(next.hostSessionId, previous);
      assert(next.metaResume!.previousHostSessionIds.includes(previous!));
      assert.equal(next.metaResume!.seedPending, false);
      const sent = f.calls.filter(c => c.op === 'turn').at(-1)!;
      assert.equal(sent.id, next.hostSessionId);
      assert(JSON.stringify(sent.input).includes(id + ' answer'));
      assert(!JSON.stringify(sent.input).includes((id === 'A' ? 'B' : 'A') + ' answer'));
    }
    reg = f.saved();
    assert.notEqual(reg.conversations[0]!.hostSessionId, reg.conversations[1]!.hostSessionId);
    assert.equal(JSON.stringify(reg.conversations.map(c => c.messages)), messages);
    assert.deepEqual(reg.drafts, { A: 'draft A', B: '' });
    assert.equal(f.host.hasWork(), false);
    assert([...f.originals.values()].every(v => v.reasoning === 'rs_fixture'));
    assert(f.calls.filter(c => c.op === 'start').every(c => c.options.providerId === 'meta' && c.options.modelId === 'muse-spark-1.3' && c.options.approvalMode === 'promptUnmatched'));
  }
});

it('R1 native resume that works retains its ID and never creates a replacement', async () => {
  const f = fixture(registry(), { error: 'none' }), opened = await f.open('A');
  await f.host.sendTurn(opened.id, 'next', () => {});
  assert(!f.calls.some(c => c.op === 'start' || c.op === 'persist'));
  assert.equal(f.saved().conversations[0]!.hostSessionId, 'native-A');
});

it('R1-07 safe context excludes opaque fields, status/failure text, old tool calls and old attachments; current attachments survive', () => {
  const m = { ...message('assistant', 'visible'), work: [{ secret: 'PRIVATE_TOOL' }], reasoning: 'rs_private', responseOrigin: { secret: 'PRIVATE_ORIGIN' } } as any;
  const input = metaResumeInput([message('user', 'question'), m, { ...message('assistant', 'failure-detail'), state: 'failed' }, { ...message('user', 'status-detail'), role: 'status' }], 'next', [{ type: 'text', text: 'next' }, { type: 'image', mediaType: 'image/png', base64Data: 'AQ==' }]);
  const text = JSON.stringify(input);
  for (const forbidden of ['rs_private', 'PRIVATE_TOOL', 'PRIVATE_ORIGIN', 'failure-detail', 'status-detail']) assert(!text.includes(forbidden));
  assert(text.includes('visible') && text.includes('question') && text.includes('AQ=='));
  assert(metaResumeInput([message('user', 'x'.repeat(100000))], 'next')[0]!.type === 'text');
});

it('R1-08 stale/cross-provider binding is refused; no metadata migration or deletion for ordinary records', () => {
  const reg = registry();
  assert.throws(() => bindMetaRecovery(reg, 'A', 'native-B', 'new', true), /STALE/);
  const foreign = { ...reg, conversations: reg.conversations.map(c => ({ ...c, provider: { providerId: 'codex' } })) };
  assert.throws(() => bindMetaRecovery(foreign, 'A', 'native-A', 'new', true), /STALE/);
  assert.equal(validateRegistry(JSON.parse(JSON.stringify(reg))).conversations[0]!.metaResume, undefined);
});

it('R1-09/10 auth, transport, other projection errors, tool activity, and visible output never trigger recovery', async () => {
  for (const opts of [{ kind: 'authError', error: 'not logged in' }, { kind: 'transportError', error: 'disconnected' }, { error: 'different projection error' }, { text: 'partial output' }, { activity: true }, { itemKind: 'subagent' }, { itemKind: 'reasoning' }, { itemKind: 'future-kind' }]) {
    const f = fixture(registry(), opts), opened = await f.open('A');
    await assert.rejects(f.host.sendTurn(opened.id, 'next', () => {}));
    assert(!f.calls.some(c => c.op === 'start' || c.op === 'persist'));
  }
  assert(!isMetaReplayIncompatible('unknown', failure));
});

it('R1 recovery commits its binding before inference; persistence refusal leaves original binding and sends nothing new', async () => {
  const f = fixture(registry(), { persistFail: true }), opened = await f.open('A');
  await assert.rejects(f.host.sendTurn(opened.id, 'next', () => {}), /disk refused/);
  assert.equal(f.calls.filter(c => c.op === 'turn').length, 1);
  assert.equal(f.raw.sessions.get(opened.id).hostSessionId, 'native-A');
  assert.equal(f.saved().conversations[0]!.hostSessionId, 'native-A');
});

it('R1 Stop during recovery withholds inference; pending seed survives crash/hydration', async () => {
  const f = fixture(registry(), { stopOnCreate: true }), opened = await f.open('A');
  assert.equal((await f.host.sendTurn(opened.id, 'next', () => {})).stopped, true);
  assert.equal(f.calls.filter(c => c.op === 'turn').length, 1);
  assert.equal(f.saved().conversations[0]!.metaResume!.seedPending, true);
  const resumed = fixture(f.saved(), { error: 'none' }), reopened = await resumed.open('A');
  await resumed.host.sendTurn(reopened.id, 'next', () => {});
  assert(JSON.stringify(resumed.calls.find(c => c.op === 'turn')!.input).includes('A answer'));
  assert(!resumed.calls.some(c => c.op === 'start'));
  assert.equal(resumed.saved().conversations[0]!.metaResume!.seedPending, false);
});

it('R1 retries at most once, and rejects native identity substitution', async () => {
  const f = fixture(registry(), { failReplacement: true }), opened = await f.open('A');
  await assert.rejects(f.host.sendTurn(opened.id, 'next', () => {}));
  assert.equal(f.calls.filter(c => c.op === 'start').length, 1);
  f.raw.client.resumeSession = async () => ({ sessionId: 'native-B' });
  await assert.rejects(f.host.resumeSession('native-A'), /different session identity/);
});
