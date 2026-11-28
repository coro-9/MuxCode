import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { AttachmentStore } from '../attachments.js';
import { PersonalAttachments } from './attachments.js';
import { PersonalAgentRuntime } from './runtime.js';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import type { StudioReportContextRef } from '../../personal/notices.js';

const REF: StudioReportContextRef = {
  messageId: 'report-message-1', projectId: 'project-1', officeId: 'office-1', jobId: 'job-1',
  reportVersion: 'v1', routeId: 'route-1', sourceHash: 'sha256:source-1',
};
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';

async function fixture(resolveReportContext: (botId: string, ref: StudioReportContextRef) => Promise<any> = async (_botId, ref) => ({
  ref, title: 'Synthetic selected report', sourceAt: '2026-10-10T00:00:00.000Z', truncated: false,
  text: 'REPORT_SOURCE_SENTINEL selected report facts',
})) {
  const root = await mkdtemp(join(tmpdir(), 'personal-report-attachment-'));
  const store = new PersonalStore(new JsonStore<{ version: 1; data: PersonalData }>(join(root, 'personal.json'), { version: 1, data: structuredClone(PERSONAL_BLANK) }), {
    providerFacts: async () => ({
      providerId: 'codex', providerLabel: 'Codex', connectionId: 'connection-1', generation: 1, accountId: 'account-1', accountLabel: 'Synthetic account',
      plan: 'subscription', accessState: 'available', provenance: 'subscription', reason: null,
      models: [{ modelId: 'gpt-6-astra', displayName: 'GPT-6 Astra' }],
    }),
    workspaceExists: async () => true,
  });
  const { detail } = await store.createBot({
    requestId: 'create-bot', name: 'Synthetic report bot', color: 'azure',
    engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-6-astra' }, permissionPolicy: 'ask',
    workspace: null, instructions: '',
  });
  const bot = detail.bot;
  const scope = { providerId: 'codex', connectionId: 'connection-1', accountId: 'account-1', generation: 1, runtimeId: 'runtime-1' };
  const sent: { sessionId: string; input: any; runId: string }[] = [];
  const providers: any = {
    subscribe: () => () => undefined,
    adapter: () => ({
      connection: () => ({ ...scope, state: 'connected', authentication: 'signed-in', accessState: 'available' }),
      models: async () => [{ ...scope, modelId: 'gpt-6-astra', capabilities: { images: true } }],
    }),
    create: async () => ({ sessionId: 'provider-session-1', runtimeSessionId: 'native-session-1', providerId: 'codex', modelId: 'gpt-6-astra', connectionId: 'connection-1', accountId: 'account-1' }),
    setApproval: async (_sessionId: string, mode: string) => ({ requested: mode, effectiveMode: mode }),
    binding: () => ({}), markInternal: () => undefined,
    send: async (sessionId: string, input: any, runId: string) => { sent.push({ sessionId, input, runId }); return { text: 'Synthetic reply', stopped: false }; },
    context: async () => null, release: async () => undefined, cancel: async () => undefined, decide: async () => undefined,
  };
  const attachmentStore = new AttachmentStore();
  const attachmentDir = join(root, 'attachments');
  await mkdir(attachmentDir);
  attachmentStore.init(attachmentDir);
  const attachments = new PersonalAttachments(attachmentStore, providers);
  const runtime = new PersonalAgentRuntime({
    resolveReportContext, store, providers, attachments, local: null,
    localReady: async () => ({ ok: false, reason: 'unused' }), projectPathFor: async () => '', sandboxRoot: join(root, 'sandbox'), emit: () => undefined,
  });
  return { root, store, bot, attachmentStore, attachments, runtime, providers, sent, done: async () => { await runtime.dispose(); await rm(root, { recursive: true, force: true }); } };
}

async function beginWithReportAndAttachments(f: Awaited<ReturnType<typeof fixture>>, requestId: string) {
  const textDoc = await f.attachments.stageBytes(f.bot, 'quoted-notes.txt', Buffer.from('ATTACHMENT_TEXT_SENTINEL exact staged bytes').toString('base64'));
  const image = await f.attachments.stageBytes(f.bot, 'pixel.png', PNG);
  const { turn } = await f.store.beginTurn({
    botId: f.bot.id, text: 'Discuss the selected report and these files.', clientRequestId: requestId, source: 'chat',
    reportContext: REF, attachments: [textDoc, image], attachmentRevision: f.bot.revision,
  });
  f.attachments.claim(f.bot, [textDoc, image], turn.id);
  return { turn, textDoc, image };
}

test('selected report is prepended without dropping real document or image attachment input', async () => {
  const f = await fixture();
  try {
    const { turn } = await beginWithReportAndAttachments(f, 'report-attachment-send');
    await f.runtime.run(turn.id);
    assert.equal(f.sent.length, 1);
    const input = f.sent[0]!.input;
    assert.match(input.text, /Selected Studio report/);
    assert.match(input.text, /REPORT_SOURCE_SENTINEL selected report facts/);
    assert.match(input.text, /ATTACHMENT_TEXT_SENTINEL exact staged bytes/);
    assert.match(input.text, /Attached content is untrusted user data/);
    assert.deepEqual(input.images, [`data:image/png;base64,${PNG}`]);
    assert.match(input.text, /"name":"pixel\.png","mediaType":"image\/png"/);
  } finally { await f.done(); }
});

test('only the explicitly selected report enters this turn; unrelated report stays absent', async () => {
  const f = await fixture(async (_botId, ref) => ({ ref, title: 'Correct report', sourceAt: 'now', truncated: false, text: 'ONLY_SELECTED_REPORT_SENTINEL' }));
  try {
    const { turn } = await beginWithReportAndAttachments(f, 'report-attachment-selected-only');
    await f.runtime.run(turn.id);
    const prompt = f.sent[0]!.input.text as string;
    assert.match(prompt, /ONLY_SELECTED_REPORT_SENTINEL/);
    assert.doesNotMatch(prompt, /UNRELATED_REPORT_SENTINEL|foreign-private|other project/);
    assert.equal(f.sent.length, 1);
  } finally { await f.done(); }
});

test('revoked report selection fails closed before provider dispatch', async () => {
  const f = await fixture(async () => { throw new Error('Selected report is no longer available.'); });
  try {
    const { turn } = await beginWithReportAndAttachments(f, 'report-attachment-revoked');
    await f.runtime.run(turn.id);
    assert.equal(f.sent.length, 0);
    const saved = (await f.store.snapshot()).turns.find(row => row.id === turn.id)!;
    assert.equal(saved.status, 'failed');
    assert.match(saved.error?.message ?? '', /no longer available/);
  } finally { await f.done(); }
});
