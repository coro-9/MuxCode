import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import { StudioPersonalReports } from './studio-reports.js';
import { MUXBOT_BLANK, type MuxBotData, type MuxBotStore } from '../muxbot/store.js';
import { PersonalValidationError } from '../../personal/contracts.js';
import type { StudioReportContextRef } from '../../personal/notices.js';
import { parseReportContext } from './report-context.js';

function fixture(resultText = 'A synthetic Studio result.') {
  const dir = mkdtempSync(join(tmpdir(), 'studio-report-context-'));
  const file = join(dir, 'personal.json');
  let id = 0;
  const personal = new PersonalStore(
    new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: PERSONAL_BLANK }),
    { now: () => Date.parse('2026-10-09T10:00:00.000Z'), id: () => `pm${(++id).toString().padStart(8, '0')}` },
  );
  const snapshot: MuxBotData = structuredClone(MUXBOT_BLANK);
  snapshot.selectedProjectId = 'project1';
  snapshot.projects = [{ id: 'project1', name: 'Synthetic project' }] as never;
  snapshot.offices = [{ id: 'office1', projectId: 'project1', name: 'Research', enabled: true }] as never;
  snapshot.jobs = [{
    id: 'job00001', workspaceReadPolicyVersion: 1, projectId: 'project1', state: 'completed', finishedAt: '2026-10-09T10:01:00.000Z',
    route: [{ stepId: 'step0001', kind: 'invoke', officeId: 'office1', status: 'completed', invocationId: 'inv00001', botId: 'worker01' }],
    results: { step0001: { summary: 'A synthetic Studio result.', limitations: null } },
  }] as never;
  snapshot.invocations = [{
    id: 'inv00001', jobId: 'job00001', stepId: 'step0001', botId: 'worker01', stage: 'execute',
    status: 'completed', failureCode: null, resultText,
  }] as never;
  const studio = {
    committedSnapshot: async () => structuredClone(snapshot),
    onChange: (_fn: () => void) => () => undefined,
  } as unknown as MuxBotStore;
  const emitted: unknown[] = [];
  const service = new StudioPersonalReports({ personal, studio, emit: event => emitted.push(event) });
  return {
    dir,
    personal,
    service,
    snapshot,
    emitted,
    studio,
    close: () => { service.dispose(); rmSync(dir, { recursive: true, force: true }); },
  };
}

async function createRecipient(f: ReturnType<typeof fixture>, name = 'Inbox') {
  const { detail } = await f.personal.createBot({
    requestId: `create-${name.toLowerCase()}`,
    name,
    color: 'mint',
    engine: { kind: 'local' },
    permissionPolicy: 'ask',
  });
  return detail.bot;
}

async function deliverReport(f: ReturnType<typeof fixture>, botId: string) {
  await f.service.studioRoute({ projectId: 'project1', officeId: 'office1', botId });
  const messages = (await f.personal.detail(botId)).messages;
  const message = messages.find(m => m.notice?.kind === 'studio-report');
  assert.ok(message, 'synthetic completed run created an explicit routed report');
  return message;
}

function hasCode(code: string) {
  return (error: unknown): boolean => error instanceof PersonalValidationError && error.code === code;
}

test('an old Studio job delivered after upgrade remains readable locally and cannot enter model context', async () => {
  const f = fixture();
  try {
    delete (f.snapshot.jobs[0] as {workspaceReadPolicyVersion?:number}).workspaceReadPolicyVersion;
    const bot = await createRecipient(f), message = await deliverReport(f, bot.id);
    assert.equal(message.localOnlyHistory, 'legacy-google');
    const key = {botId:bot.id, messageId:message.id};
    assert.equal((await f.service.studioReportOpen(key)).jobId,'job00001');
    assert.equal((await f.service.studioReportFetch(key))?.jobId,'job00001');
    await assert.rejects(f.service.studioReportContext(key),hasCode('permission'));
    // A newer source cannot bless a previously delivered old notice.
    Object.assign(f.snapshot.jobs[0]!,{workspaceReadPolicyVersion:1});
    await assert.rejects(f.service.studioReportContext(key),hasCode('permission'));
  } finally { f.close(); }
});

test('the report source generation is rechecked when realizing a previously accepted context', async () => {
  const f = fixture();
  try {
    const bot = await createRecipient(f), message = await deliverReport(f, bot.id);
    const key = {botId:bot.id,messageId:message.id};
    const context = await f.service.studioReportContext(key);
    delete (f.snapshot.jobs[0] as {workspaceReadPolicyVersion?:number}).workspaceReadPolicyVersion;
    await assert.rejects(f.service.studioReportContext({...key,expected:context.ref}),hasCode('permission'));
  } finally {f.close();}
});

test('reads no old Studio job when its generation changes only on the final projection', async () => {
  const f = fixture();
  try {
    const bot = await createRecipient(f), message = await deliverReport(f, bot.id);
    const original = f.studio.committedSnapshot.bind(f.studio);
    let reads = 0;
    f.studio.committedSnapshot = async () => {
      const snapshot = await original();
      if (++reads === 6) delete (snapshot.jobs[0] as { workspaceReadPolicyVersion?: number }).workspaceReadPolicyVersion;
      return snapshot;
    };
    await assert.rejects(f.service.studioReportContext({botId:bot.id, messageId:message.id}), hasCode('permission'));
    assert.equal(reads, 6);
  } finally { f.close(); }
});

test('report context stays bound to its source project after Studio selection changes', async () => {
  const f = fixture();
  try {
    const bot = await createRecipient(f);
    const message = await deliverReport(f, bot.id);
    const first = await f.service.studioReportContext({ botId: bot.id, messageId: message.id });
    f.snapshot.selectedProjectId = 'some-other-project';
    const selectedAgain = await f.service.studioReportContext({ botId: bot.id, messageId: message.id, expected: first.ref });
    assert.equal(selectedAgain.ref.projectId, 'project1');
    assert.equal(selectedAgain.ref.jobId, 'job00001');
    assert.equal(selectedAgain.text, 'A synthetic Studio result.');
  } finally { f.close(); }
});

test('report context denies cross-bot access and stale route generations after revoke or reassignment', async () => {
  const f = fixture();
  try {
    const original = await createRecipient(f, 'Original');
    const other = await createRecipient(f, 'Other');
    const message = await deliverReport(f, original.id);
    const context = await f.service.studioReportContext({ botId: original.id, messageId: message.id });
    await assert.rejects(f.service.studioReportContext({ botId: other.id, messageId: message.id }), hasCode('not-found'));

    await f.personal.setStudioRoute('project1', 'office1', null);
    await assert.rejects(
      f.service.studioReportContext({ botId: original.id, messageId: message.id, expected: context.ref }),
      hasCode('not-found'),
    );
    assert.equal(await f.service.studioDeliveryState({ projectId: 'project1', jobId: 'job00001', officeId: 'office1' }), 'not-requested');

    await f.personal.setStudioRoute('project1', 'office1', other.id);
    await assert.rejects(f.service.studioReportContext({ botId: original.id, messageId: message.id }), hasCode('not-found'));
    const replacement = (await f.personal.committedSnapshot()).studioRoutes[0]!;
    assert.notEqual(replacement.routeId, context.ref.routeId, 'reassignment creates a new consent generation');
    assert.equal(await f.service.studioDeliveryState({ projectId: 'project1', jobId: 'job00001', officeId: 'office1' }), 'pending / not delivered');

    await f.personal.setStudioRoute('project1', 'office1', original.id);
    await assert.rejects(f.service.studioReportContext({ botId: original.id, messageId: message.id }), hasCode('not-found'));
  } finally { f.close(); }
});

test('selected report source text changes are rejected against the original context ref', async () => {
  const f = fixture();
  try {
    const bot = await createRecipient(f);
    const message = await deliverReport(f, bot.id);
    const selected = await f.service.studioReportContext({ botId: bot.id, messageId: message.id });
    (f.snapshot.invocations[0] as { resultText: string }).resultText = 'Changed synthetic source text.';
    await assert.rejects(
      f.service.studioReportContext({ botId: bot.id, messageId: message.id, expected: selected.ref }),
      hasCode('permission'),
    );
  } finally { f.close(); }
});

test('report context discloses bounded full-body truncation and delivery state', async () => {
  const long = 'x'.repeat(25_000);
  const f = fixture(long);
  try {
    assert.equal(await f.service.studioDeliveryState({ projectId: 'project1', jobId: 'job00001', officeId: 'office1' }), 'not-requested');
    const bot = await createRecipient(f);
    const message = await deliverReport(f, bot.id);
    assert.equal(await f.service.studioDeliveryState({ projectId: 'project1', jobId: 'job00001', officeId: 'office1' }), 'delivered');
    const context = await f.service.studioReportContext({ botId: bot.id, messageId: message.id });
    assert.equal(context.text.length, 24_000);
    assert.equal(context.truncated, true);
    assert.equal(context.ref.sourceHash.length, 64);
  } finally { f.close(); }
});

test('changes beyond the 24K excerpt and changes during retrieval fail closed', async () => {
  const f=fixture('x'.repeat(25000));
  try {
    const bot=await createRecipient(f),message=await deliverReport(f,bot.id);
    const selected=await f.service.studioReportContext({botId:bot.id,messageId:message.id});
    (f.snapshot.invocations[0] as {resultText:string}).resultText='x'.repeat(24999)+'y';
    await assert.rejects(f.service.studioReportContext({botId:bot.id,messageId:message.id,expected:selected.ref}),hasCode('permission'));
    const original=f.studio.committedSnapshot.bind(f.studio);let reads=0;
    f.studio.committedSnapshot=async()=>{const value=await original();if(++reads===3)(f.snapshot.invocations[0] as {resultText:string}).resultText='changed during projection';return value;};
    await assert.rejects(f.service.studioReportContext({botId:bot.id,messageId:message.id}),hasCode('permission'));
  } finally {f.close();}
});

test('deleted sources, disabled offices and archived recipients cannot supply report context', async () => {
  const f=fixture();
  try {
    const bot=await createRecipient(f),message=await deliverReport(f,bot.id);
    const selected=await f.service.studioReportContext({botId:bot.id,messageId:message.id});
    f.snapshot.offices[0]!.enabled=false;
    await assert.rejects(f.service.studioReportContext({botId:bot.id,messageId:message.id,expected:selected.ref}),hasCode('not-found'));
    f.snapshot.offices[0]!.enabled=true;
    const removed=f.snapshot.invocations.pop()!;
    await assert.rejects(f.service.studioReportContext({botId:bot.id,messageId:message.id,expected:selected.ref}),hasCode('not-found'));
    f.snapshot.invocations.push(removed);
    await f.personal.setArchived({botId:bot.id,archived:true});
    await assert.rejects(f.service.studioReportContext({botId:bot.id,messageId:message.id,expected:selected.ref}),hasCode('not-found'));
  } finally {f.close();}
});

test('report context parser accepts exact refs and rejects non-objects, missing fields, and extra keys', async () => {
  const f = fixture();
  try {
    const bot = await createRecipient(f);
    const message = await deliverReport(f, bot.id);
    const context = await f.service.studioReportContext({ botId: bot.id, messageId: message.id });
    assert.deepEqual(parseReportContext(context.ref), context.ref);
    assert.equal(parseReportContext(undefined), undefined);
    assert.throws(() => parseReportContext(null), hasCode('invalid-input'));
    assert.throws(() => parseReportContext({ ...context.ref, mode: 'execute' }), hasCode('invalid-input'));
    assert.throws(() => parseReportContext({ ...context.ref, sourceHash: 'short' }), hasCode('invalid-input'));
    assert.throws(() => parseReportContext({ ...context.ref, reportVersion: undefined }), hasCode('invalid-input'));
  } finally { f.close(); }
});

test('Personal beginTurn dedupes the same report ref and rejects a changed report ref', async () => {
  const f = fixture();
  try {
    const bot = await createRecipient(f);
    const message = await deliverReport(f, bot.id);
    const context = await f.service.studioReportContext({ botId: bot.id, messageId: message.id });
    const first = await f.personal.beginTurn({ botId: bot.id, text: 'Discuss this report.', clientRequestId: 'report-send-1', source: 'chat', reportContext: context.ref });
    const duplicate = await f.personal.beginTurn({ botId: bot.id, text: 'Discuss this report.', clientRequestId: 'report-send-1', source: 'chat', reportContext: context.ref });
    assert.equal(first.duplicate, false);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.turn.id, first.turn.id);
    const changed: StudioReportContextRef = { ...context.ref, sourceHash: '0'.repeat(64) };
    await assert.rejects(
      f.personal.beginTurn({ botId: bot.id, text: 'Discuss this report.', clientRequestId: 'report-send-1', source: 'chat', reportContext: changed }),
      hasCode('invalid-input'),
    );
  } finally { f.close(); }
});
