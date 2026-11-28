import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore, PersistenceError } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import { StudioPersonalReports } from './studio-reports.js';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from '../muxbot/store.js';
import { MuxBotRunner } from '../muxbot/runner.js';
import type { BotInvoker } from '../muxbot/invoker.js';

function fixture(routeTime = '2026-10-09T10:00:00.000Z') {
  const dir = mkdtempSync(join(tmpdir(), 'studio-reports-'));
  const file = join(dir, 'personal-muxbot.json');
  let id = 0;
  const personal = new PersonalStore(new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: PERSONAL_BLANK }), {
    now: () => Date.parse(routeTime), id: () => `pm${(++id).toString().padStart(8, '0')}`,
  });
  const snapshot: MuxBotData = {
    schemaVersion: 1, revision: 1, selectedProjectId: 'project1',
    projects: [{ id: 'project1', name: 'Demo project' }] as never,
    offices: [{ id: 'office1', projectId: 'project1', name: 'Research', enabled: true }] as never,
    bots: [],
    jobs: [{ id: 'job00001', projectId: 'project1', state: 'completed', finishedAt: '2026-10-09T10:01:00.000Z',
      route: [{ stepId: 'step0001', kind: 'invoke', officeId: 'office1', status: 'completed', invocationId: 'inv00001', botId: 'mbot0001' }],
      results: { step0001: { summary: 'A bounded completion result.', limitations: null } } }] as never,
    invocations: [{ id: 'inv00001', jobId: 'job00001', stepId: 'step0001', botId: 'mbot0001', status: 'completed', failureCode: null }] as never,
    events: [], artifacts: [], links: [], runIndex: [], usage: [], requestIndex: {},
  };
  const listeners = new Set<() => void>();
  const studio = {
    committedSnapshot: async () => structuredClone(snapshot),
    onChange: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
  } as unknown as import('../muxbot/store.js').MuxBotStore;
  const emitted: unknown[] = [];
  const service = new StudioPersonalReports({ personal, studio, emit: e => emitted.push(e) });
  return { dir, personal, service, emitted, snapshot, close: () => { service.dispose(); rmSync(dir, { recursive: true, force: true }); } };
}

describe('Studio Personal report routing', () => {
  it('requires opt-in, delivers a durable deduped system notice, and revalidates grant for fetch/open', async () => {
    const f = fixture();
    try {
      const { detail } = await f.personal.createBot({ requestId: 'create01', name: 'Milo', color: 'mint', engine: { kind: 'local' }, permissionPolicy: 'ask' });
      f.service.start();
      await f.service.reconcile();
      assert.equal((await f.personal.detail(detail.bot.id)).messages.length, 0, 'no report before explicit route');
      await f.service.studioRoute({ projectId: 'project1', officeId: 'office1', botId: detail.bot.id });
      const messages = (await f.personal.detail(detail.bot.id)).messages;
      assert.equal(messages.length, 1);
      assert.equal(messages[0]!.role, 'system');
      assert.equal(messages[0]!.notice?.kind, 'studio-report');
      assert.equal(messages[0]!.notice?.summary, 'A bounded completion result.');
      const msgId = messages[0]!.id;
      await f.service.reconcile();
      assert.equal((await f.personal.detail(detail.bot.id)).messages.length, 1, 'replay deduped');
      assert.deepEqual(await f.service.studioReportOpen({ botId: detail.bot.id, messageId: msgId }), { projectId: 'project1', officeId: 'office1', jobId: 'job00001' });
      assert.equal((await f.service.studioReportFetch({ botId: detail.bot.id, messageId: msgId }))?.provenance.stepIds[0], 'step0001');
      const other = await f.personal.createBot({ requestId: 'create03', name: 'Other', color: 'mint', engine: { kind: 'local' }, permissionPolicy: 'ask' });
      await assert.rejects(f.service.studioReportOpen({ botId: other.detail.bot.id, messageId: msgId }), 'a foreign bot cannot open another conversation\'s report');
      await assert.rejects(f.service.studioRouteView({ projectId: 'project2', officeId: 'office1' }), 'office/project mismatch is rejected');
      await f.personal.updateBot({ botId: detail.bot.id, enabled: false });
      const unavailable = await f.service.studioRouteView({ projectId: 'project1', officeId: 'office1' });
      assert.equal(unavailable.route?.botId, detail.bot.id, 'configured route remains visible after pause');
      assert.equal(unavailable.route?.eligible, false);
      assert.equal(unavailable.route?.lastDeliveredAt, messages[0]!.at);
      await f.personal.updateBot({ botId: detail.bot.id, enabled: true });
      await f.service.studioRoute({ projectId: 'project1', officeId: 'office1', botId: null });
      await assert.rejects(f.service.studioReportOpen({ botId: detail.bot.id, messageId: msgId }));
      assert.ok(f.emitted.some(e => (e as { type?: string }).type === 'conversation'));
    } finally { f.close(); }
  });

  it('ignores unaccepted or incomplete office results until acceptance is durable', async () => {
    const f = fixture();
    try {
      const { detail } = await f.personal.createBot({ requestId: 'create02', name: 'Milo', color: 'mint', engine: { kind: 'local' }, permissionPolicy: 'ask' });
      f.snapshot.invocations[0]!.expectedResultContract = { contractId: 'c', contractVersion: 1 } as never;
      f.service.start();
      await f.service.studioRoute({ projectId: 'project1', officeId: 'office1', botId: detail.bot.id });
      assert.equal((await f.personal.detail(detail.bot.id)).messages.length, 0, 'required acceptance validation absent');
      f.snapshot.invocations[0]!.acceptedResult = { state: 'validated', provenance: { projectId: 'project1', jobId: 'job00001', stepId: 'step0001', botId: 'mbot0001' } } as never;
      await f.service.reconcile();
      assert.equal((await f.personal.detail(detail.bot.id)).messages.length, 1);
    } finally { f.close(); }
  });

  it('does not backfill a completed job when a recipient route is created later', async () => {
    const f = fixture('2026-10-09T10:02:00.000Z');
    try {
      const { detail } = await f.personal.createBot({ requestId: 'create05', name: 'Milo', color: 'mint', engine: { kind: 'local' }, permissionPolicy: 'ask' });
      f.service.start();
      await f.service.studioRoute({ projectId: 'project1', officeId: 'office1', botId: detail.bot.id });
      assert.equal((await f.personal.detail(detail.bot.id)).messages.length,0);
    } finally { f.close(); }
  });

  it('fails closed when route creation and job completion share the same millisecond', async () => {
    const f = fixture('2026-10-09T10:01:00.000Z');
    try {
      const { detail } = await f.personal.createBot({ requestId: 'botreq-equal', name: 'Milo', color: 'mint', engine: { kind: 'local' }, permissionPolicy: 'ask' });
      f.service.start();
      // The fixture's completed job has this exact timestamp. Creating the
      // route after that job with a tied millisecond must not imply consent.
      await f.service.studioRoute({ projectId: 'project1', officeId: 'office1', botId: detail.bot.id });
      assert.equal((await f.personal.detail(detail.bot.id)).messages.length, 0);
    } finally { f.close(); }
  });
});

it('routes a real runner completion from committed stores and survives service restart without duplication', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-personal-e2e-'));
  const personalFile = join(dir, 'personal.json'); const studioFile = join(dir, 'studio.json');
  let pid = 0;
  const personal = new PersonalStore(new JsonStore<{version:1;data:PersonalData}>(personalFile,{version:1,data:PERSONAL_BLANK}), {
    id: () => `pm${(++pid).toString().padStart(8,'0')}`,
  });
  const studio = new MuxBotStore(new JsonStore<{version:1;data:MuxBotData}>(studioFile,{version:1,data:MUXBOT_BLANK}));
  const project = await studio.createProject({requestId:'pr1',name:'End-to-end',templateId:'coding'});
  const office = project.offices.find(o => o.type === 'work')!;
  await studio.assignBot({projectId:project.project.id,officeId:office.id,slotKey:'worker-1',name:'Worker',engineKind:'local'});
  const worker = (await studio.projectDetail(project.project.id)).bots.find(b=>b.name==='Worker')!;
  const { detail } = await personal.createBot({requestId:'botreq1',name:'Inbox',color:'mint',engine:{kind:'local'},permissionPolicy:'ask'});
  const emitted: unknown[] = [];
  const reports = new StudioPersonalReports({personal,studio,emit:e=>emitted.push(e)});
  reports.start();
  try {
    await reports.studioRoute({projectId:project.project.id,officeId:office.id,botId:detail.bot.id});
    const invoker = { invoke: async () => ({ text:'Durably completed office result.', stopped:false, providerSessionId:'local-session', providerRunId:'local-run' }), cancel:async()=>{}, preflight:async()=>{} } as unknown as BotInvoker;
    const runner = new MuxBotRunner({store:studio,invoker,coordinator:null,workspace:{projectPathFor:async()=>{throw new Error('no workspace');}},emit:()=>{}});
    const job = await runner.start({projectId:project.project.id,clientRequestId:'run1',objective:'Perform work',targetMode:'office',targetOfficeId:office.id,targetBotId:null,selectedWorkerIds:[worker.id],advisorIds:[]});
    const end = Date.now()+5000;
    while (Date.now()<end && (await studio.getJob(project.project.id,job.id)).job.state!=='completed') await new Promise(r=>setTimeout(r,10));
    assert.equal((await studio.getJob(project.project.id,job.id)).job.state,'completed');
    for(let i=0;i<50 && !(await personal.detail(detail.bot.id)).messages.some(m=>m.notice?.kind==='studio-report' && m.notice.jobId===job.id);i++) await new Promise(r=>setTimeout(r,20));
    const message=(await personal.detail(detail.bot.id)).messages.find(m=>m.notice?.kind==='studio-report' && m.notice.jobId===job.id);
    assert.equal(message?.notice?.kind==='studio-report' ? message.notice.summary : null,'Durably completed office result.');
    reports.dispose();
    const restart = new StudioPersonalReports({personal,studio,emit:e=>emitted.push(e)});
    restart.start(); await restart.reconcile();
    assert.equal((await personal.detail(detail.bot.id)).messages.filter(m=>m.notice?.kind==='studio-report' && m.notice.jobId===job.id).length,1);
    restart.dispose();
    assert.ok(emitted.some(e=>(e as {type?:string}).type==='conversation'));
  } finally { reports.dispose(); rmSync(dir,{recursive:true,force:true,maxRetries:60,retryDelay:100}); }
});

it('fails closed on a lost route generation at atomic append and on a Studio snapshot ahead of disk', async () => {
  const f = fixture();
  try {
    const { detail } = await f.personal.createBot({ requestId: 'create04', name: 'Milo', color: 'mint', engine: { kind: 'local' }, permissionPolicy: 'ask' });
    await f.personal.setStudioRoute('project1','office1',detail.bot.id);
    const route=(await f.personal.committedSnapshot()).studioRoutes[0]!;
    await f.personal.setStudioRoute('project1','office1',null);
    const notice={kind:'studio-report' as const,eventId:'event0001',reportVersion:'v1',deliveryKey:'delivery0001',routeId:route.routeId,
      projectId:'project1',officeId:'office1',jobId:'job00001',projectName:'Demo',officeName:'Research',title:'Completed Studio work',
      status:'completed' as const,sourceAt:'2026-10-09T10:01:00.000Z',summary:'result',provenance:{stepIds:['step0001']}};
    const message=await f.personal.appendStudioReport({botId:detail.bot.id,projectId:'project1',officeId:'office1',routeId:route.routeId,
      completionAt:notice.sourceAt,deliveryKey:notice.deliveryKey,notice,text:'result',validateSource:async()=>true});
    assert.equal(message,null,'a revocation committed before append defeats stale consent');
    assert.equal((await f.personal.detail(detail.bot.id)).messages.length,0);
  } finally { f.close(); }

  const dir=mkdtempSync(join(tmpdir(),'studio-failed-save-')); const file=join(dir,'studio.json');
  const disk=new JsonStore<{version:1;data:MuxBotData}>(file,{version:1,data:MUXBOT_BLANK});
  const studio=new MuxBotStore(disk); await studio.load();
  disk.save=async()=>{throw new PersistenceError('save',file,'EIO',new Error('simulated disk failure'));};
  try {
    await assert.rejects(studio.createProject({requestId:'r1',name:'Unsaved',templateId:'coding'}));
    await assert.rejects(studio.committedSnapshot(),/not durably committed/,'routing cannot inspect source memory ahead of disk');
  } finally { rmSync(dir,{recursive:true,force:true,maxRetries:60,retryDelay:100}); }
});
