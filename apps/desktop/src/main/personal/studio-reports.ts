import { createHash } from 'node:crypto';
import { PersonalValidationError, pmId } from '../../personal/contracts.js';
import { redactSecretShape } from '../../muxbot/contracts.js';
import type { StudioReportFetchResult, StudioReportNotice, StudioReportOpenResult, StudioReportRecipient, StudioReportRouteView } from '../../personal/notices.js';
import type { MuxBotData } from '../muxbot/store.js';
import { PersonalStore } from './store.js';
import type { MuxBotStore } from '../muxbot/store.js';
import type { PersonalEvent } from '../../personal/contracts.js';
import type {StudioReportContext,StudioReportContextRef} from '../../personal/notices.js';
import {resultPresentationText,resultSource} from '../../shared/studio-results.js';
import {
  BUILT_IN_TRADING_ERROR_CODE,
  BUILT_IN_TRADING_POLICY,
  BUILT_IN_TRADING_UNAVAILABLE_MESSAGE,
  isBuiltInTradingJob,
  isBuiltInTradingOffice,
  isBuiltInTradingProject,
  type BuiltInTradingPolicy,
} from '../../shared/built-in-trading-policy.js';

const SUMMARY_CHARS = 1200;
const safeText = (value: unknown, max = SUMMARY_CHARS): string => redactSecretShape(String(value ?? ''))
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
  .trim().slice(0, max);
const reportVersion = (report: StudioReportFetchResult): string => createHash('sha256')
  .update(JSON.stringify([report.jobId, report.sourceAt, report.provenance.stepIds, report.summary])).digest('hex').slice(0, 24);

/** Explicit opt-in bridge from durably completed Studio work to a Personal inbox. */
export class StudioPersonalReports {
  private reconcilePromise: Promise<void> | null = null;
  private queued = false;
  private rerun = false;
  private disposed = false;
  private unsubStudio: (() => void) | null = null;
  private unsubPersonal: (() => void) | null = null;
  private eligibilityKey = '';

  constructor(private readonly deps: {
    readonly personal: PersonalStore;
    readonly studio: MuxBotStore;
    readonly emit: (event: PersonalEvent) => void;
    readonly builtInTradingPolicy?: BuiltInTradingPolicy;
  }) {}

  private isTradingQuarantined(): boolean {
    return (this.deps.builtInTradingPolicy ?? BUILT_IN_TRADING_POLICY).enabled === false;
  }
  private denyTrading(): never {
    throw new PersonalValidationError(BUILT_IN_TRADING_ERROR_CODE, BUILT_IN_TRADING_UNAVAILABLE_MESSAGE);
  }
  private isQuarantinedScope(s: MuxBotData, projectId: string, officeId?: string, jobId?: string): boolean {
    if (!this.isTradingQuarantined()) return false;
    const project = s.projects.find((p) => p.id === projectId);
    if (isBuiltInTradingProject(project)) return true;
    if (officeId && isBuiltInTradingOffice(s.offices.find((o) => o.id === officeId && o.projectId === projectId))) return true;
    if (jobId) {
      const job = s.jobs.find((j) => j.id === jobId && j.projectId === projectId);
      if (job && isBuiltInTradingJob(job, project, s.offices, s.bots, s.invocations)) return true;
    }
    return false;
  }

  start(): void {
    if (this.disposed || this.unsubStudio) return;
    this.unsubStudio = this.deps.studio.onChange(() => this.scheduleReconcile());
    this.unsubPersonal = this.deps.personal.onChange(() => { void this.checkEligibilityChange(); });
    void this.reconcile();
  }
  dispose(): void { this.disposed = true; this.unsubStudio?.(); this.unsubStudio = null; this.unsubPersonal?.(); this.unsubPersonal = null; }

  private scheduleReconcile(): void {
    if (this.disposed || this.queued) return;
    if (this.reconcilePromise) { this.rerun = true; return; }
    this.queued = true;
    queueMicrotask(() => { this.queued = false; void this.reconcile(); });
  }
  private async checkEligibilityChange(): Promise<void> {
    if (this.disposed) return;
    try {
      const p = await this.deps.personal.committedSnapshot();
      const key = JSON.stringify([p.studioRoutes, p.bots.map(b => [b.id, b.enabled, b.archivedAt])]);
      if (this.eligibilityKey && key !== this.eligibilityKey) this.scheduleReconcile();
      this.eligibilityKey = key;
    } catch { /* next committed change or startup retries */ }
  }

  async studioRouteView(input: { projectId: string; officeId: string }): Promise<StudioReportRouteView> {
    const projectId = pmId(input.projectId, 'projectId'); const officeId = pmId(input.officeId, 'officeId');
    const [s, p] = await Promise.all([this.deps.studio.committedSnapshot(), this.deps.personal.committedSnapshot()]);
    const project = s.projects.find(x => x.id === projectId);
    const office = s.offices.find(x => x.id === officeId && x.projectId === projectId && x.enabled);
    if (!project || !office) throw new PersonalValidationError('not-found', 'Studio office not found.');
    if (this.isQuarantinedScope(s, projectId, officeId)) this.denyTrading();
    const recipients: StudioReportRecipient[] = p.bots.filter(b => b.enabled && b.archivedAt === null).map(b => ({ botId: b.id, name: b.name, eligible: true }));
    const route = p.studioRoutes.find(r => r.projectId === projectId && r.officeId === officeId && r.botId !== null);
    const routedBot = route ? p.bots.find(b => b.id === route.botId) : undefined;
    const lastDeliveredAt = route?.botId ? p.conversations.find(c => c.botId === route.botId)?.messages.filter(m => m.notice?.kind === 'studio-report' && m.notice.routeId === route.routeId).map(m => m.notice!.sentAt).sort().at(-1) ?? null : null;
    return { projectId, officeId, officeName: office.name, route: route?.botId ? { botId: route.botId, botName: routedBot?.name ?? null, eligible: !!routedBot?.enabled && routedBot.archivedAt === null, lastDeliveredAt } : null, recipients };
  }

  async studioRoute(input: { projectId: string; officeId: string; botId: string | null }): Promise<StudioReportRouteView> {
    const projectId = pmId(input.projectId, 'projectId'); const officeId = pmId(input.officeId, 'officeId');
    const snapshot = await this.deps.studio.committedSnapshot();
    const office = snapshot.offices.find(x => x.id === officeId && x.projectId === projectId && x.enabled);
    if (!snapshot.projects.some(x => x.id === projectId) || !office) throw new PersonalValidationError('not-found', 'Studio office not found.');
    if (this.isQuarantinedScope(snapshot, projectId, officeId)) this.denyTrading();
    if (input.botId !== null) {
      const bot = (await this.deps.personal.committedSnapshot()).bots.find(b => b.id === pmId(input.botId, 'botId'));
      if (!bot || !bot.enabled || bot.archivedAt !== null) throw new PersonalValidationError('not-found', 'Eligible Personal MuxBot not found.');
    }
    await this.deps.personal.setStudioRoute(projectId, officeId, input.botId);
    await this.checkEligibilityChange();
    await this.reconcile();
    this.deps.emit({ type: 'list' });
    return this.studioRouteView({ projectId, officeId });
  }

  async reconcile(): Promise<void> {
    if (this.disposed) return;
    if (this.reconcilePromise) { this.rerun = true; return this.reconcilePromise; }
    const work = (async () => {
      do {
        this.rerun = false;
        await this.reconcileOnce();
      } while (this.rerun && !this.disposed);
    })();
    this.reconcilePromise = work;
    try { await work; }
    finally { if (this.reconcilePromise === work) this.reconcilePromise = null; }
  }

  private async reconcileOnce(): Promise<void> {
    try {
      const p = await this.deps.personal.committedSnapshot();
      this.eligibilityKey = JSON.stringify([p.studioRoutes, p.bots.map(b => [b.id, b.enabled, b.archivedAt])]);
      const eligible = p.studioRoutes.filter(r => r.botId && p.bots.some(b => b.id === r.botId && b.enabled && b.archivedAt === null));
      if (!eligible.length) return;
      const s = await this.deps.studio.committedSnapshot();
      for (const route of eligible) {
        if (!route.botId) continue;
        if (this.isQuarantinedScope(s, route.projectId, route.officeId)) continue;
        // Equal wall-clock milliseconds are ambiguous: route creation may
        // have followed the completion, so never treat a tie as consent to
        // backfill an earlier report.
        for (const job of s.jobs.filter(j => j.projectId === route.projectId && j.state === 'completed' && j.finishedAt && j.finishedAt > route.updatedAt)) {
          if (this.isQuarantinedScope(s, route.projectId, route.officeId, job.id)) continue;
          const report = await this.derive(route.projectId, route.officeId, job.id, s);
          if (!report) continue;
          const version = reportVersion(report);
          const eventId = `studio:${job.projectId}:${job.id}:${version}`;
          const deliveryKey = `${eventId}:${route.officeId}:${route.botId}`;
          if (p.studioReportReceipts[deliveryKey]) continue;
          const notice: Omit<StudioReportNotice, 'sentAt'> = {
            kind: 'studio-report', eventId, reportVersion: version, deliveryKey, routeId: route.routeId,
            ...(job.workspaceReadPolicyVersion === 1 ? {workspaceReadPolicyVersion: 1 as const} : {}),
            projectId: report.projectId, officeId: report.officeId, jobId: report.jobId,
            projectName: report.projectName, officeName: report.officeName,
            title: report.title, status: 'completed', sourceAt: report.sourceAt,
            summary: report.summary, provenance: report.provenance,
          };
          const message = await this.deps.personal.appendStudioReport({
            botId: route.botId, projectId: route.projectId, officeId: route.officeId,
            routeId: route.routeId, completionAt: report.sourceAt, deliveryKey, notice,
            text: `${report.projectName} / ${report.officeName}: ${report.summary}`,
            validateSource: async () => {
              const latest = await this.derive(route.projectId, route.officeId, job.id);
              return latest !== null && reportVersion(latest) === version;
            },
          });
          if (message) this.deps.emit({ type: 'conversation', botId: route.botId });
        }
      }
    } catch { /* transient persistence failures are retried by next durable change/start */ }
    finally { /* the outer promise drains changes that arrived mid-pass */ }
  }

  async studioReportOpen(input: { botId: string; messageId: string }): Promise<StudioReportOpenResult> {
    const { notice } = await this.authorizedNotice(input);
    return { projectId: notice.projectId, officeId: notice.officeId, jobId: notice.jobId };
  }
  async studioReportFetch(input: { botId: string; messageId: string }): Promise<StudioReportFetchResult | null> {
    const { report } = await this.authorizedNotice(input);
    return report;
  }

  async studioReportContext(input:{botId:string;messageId:string;expected?:StudioReportContextRef}):Promise<StudioReportContext> {
    if (this.isTradingQuarantined() && input.expected) {
      const pre = await this.deps.studio.committedSnapshot();
      if (this.isQuarantinedScope(pre, input.expected.projectId, input.expected.officeId, input.expected.jobId)) {
        this.denyTrading();
      }
    }
    const {notice,report}=await this.authorizedNotice(input, true);
    const projectSource=(snapshot:MuxBotData)=>{
      const job=snapshot.jobs.find(j=>j.id===notice.jobId&&j.projectId===notice.projectId&&j.state==='completed');
      if(!job||!snapshot.projects.some(p=>p.id===notice.projectId)||!snapshot.offices.some(o=>o.id===notice.officeId&&o.projectId===notice.projectId&&o.enabled))throw new PersonalValidationError('not-found','Report run is unavailable.');
      if (job.workspaceReadPolicyVersion !== 1) throw new PersonalValidationError('permission', 'This earlier Studio report is available for local viewing. Its data sources cannot be verified for model use.');
      const digest=createHash('sha256').update(JSON.stringify([notice.projectId,notice.officeId,notice.jobId,notice.reportVersion,notice.routeId,report.provenance.stepIds]));
      const parts=report.provenance.stepIds.map(stepId=>{
        const step=job.route.find(s=>s.stepId===stepId&&s.officeId===notice.officeId);
        const inv=snapshot.invocations.find(i=>i.id===step?.invocationId&&i.jobId===job.id&&i.stepId===stepId&&i.botId===step?.botId);
        if(!inv||resultSource(job,inv)!=='accepted')throw new PersonalValidationError('not-found','Report evidence is unavailable.');
        const text=resultPresentationText(job,inv);
        // Bind the complete accepted source, including changes beyond the
        // visible excerpt. Only the bounded/redacted projection leaves host.
        digest.update(JSON.stringify([stepId,inv.id,inv.acceptedResult??null,text]));
        return safeText(text,24000);
      });
      return {parts,sourceHash:digest.digest('hex')};
    };
    const {parts,sourceHash}=projectSource(await this.deps.studio.committedSnapshot());
    const full=parts.join('\n\n');
    const ref:StudioReportContextRef={messageId:input.messageId,projectId:notice.projectId,officeId:notice.officeId,jobId:notice.jobId,reportVersion:notice.reportVersion,routeId:notice.routeId,sourceHash};
    if(input.expected&&Object.keys(ref).some(k=>ref[k as keyof StudioReportContextRef]!==input.expected![k as keyof StudioReportContextRef]))throw new PersonalValidationError('permission','Selected report changed or its grant was revoked. Select it again.');
    // Recheck the current recipient/source generation after projection.
    const latest=await this.authorizedNotice(input, true);
    if(latest.notice.routeId!==notice.routeId||latest.notice.reportVersion!==notice.reportVersion)throw new PersonalValidationError('permission','Report changed during retrieval.');
    if(projectSource(await this.deps.studio.committedSnapshot()).sourceHash!==sourceHash)throw new PersonalValidationError('permission','Report evidence changed during retrieval.');
    return {ref,title:report.projectName+' / '+report.officeName,text:full.slice(0,24000),truncated:full.length>24000||parts.some(p=>p.length>=24000),sourceAt:report.sourceAt};
  }

  async studioDeliveryState(input:{projectId:string;jobId:string;officeId?:string}):Promise<string> {
    const [s,p]=await Promise.all([this.deps.studio.committedSnapshot(),this.deps.personal.committedSnapshot()]);
    if (this.isQuarantinedScope(s, input.projectId, input.officeId, input.jobId)) this.denyTrading();
    if(!s.jobs.some(j=>j.id===input.jobId&&j.projectId===input.projectId))throw new PersonalValidationError('not-found','Run unavailable.');
    const routes=p.studioRoutes.filter(r=>r.projectId===input.projectId&&(!input.officeId||r.officeId===input.officeId)&&r.botId);
    if(!routes.length)return 'not-requested';
    const states=routes.map(r=>{
      if(!p.bots.some(b=>b.id===r.botId&&b.enabled&&b.archivedAt===null))return 'unavailable';
      const notice=p.conversations.find(c=>c.botId===r.botId)?.messages.some(m=>m.notice?.kind==='studio-report'&&m.notice.jobId===input.jobId&&m.notice.officeId===r.officeId&&m.notice.routeId===r.routeId);
      if(notice)return 'delivered';
      const job=s.jobs.find(j=>j.id===input.jobId)!;
      return job.finishedAt&&job.finishedAt<=r.updatedAt?'not-requested (recipient configured after completion)':'pending / not delivered';
    });
    return [...new Set(states)].join('; ');
  }

  private async authorizedNotice(input: { botId: string; messageId: string }, forModel = false): Promise<{ notice: StudioReportNotice; report: StudioReportFetchResult }> {
    const botId = pmId(input.botId, 'botId'); const messageId = pmId(input.messageId, 'messageId');
    const [p, s] = await Promise.all([this.deps.personal.committedSnapshot(), this.deps.studio.committedSnapshot()]);
    const bot = p.bots.find(b => b.id === botId);
    const msg = p.conversations.find(c => c.botId === botId)?.messages.find(m => m.id === messageId);
    const notice = msg?.notice?.kind === 'studio-report' ? msg.notice : undefined;
    if (notice && this.isQuarantinedScope(s, notice.projectId, notice.officeId, notice.jobId)) {
      this.denyTrading();
    }
    const route = notice && p.studioRoutes.find(r => r.projectId === notice.projectId && r.officeId === notice.officeId);
    const office = notice && s.offices.find(o => o.id === notice.officeId && o.projectId === notice.projectId && o.enabled);
    if (!bot?.enabled || bot.archivedAt !== null || msg?.role !== 'system' || notice?.kind !== 'studio-report' || route?.botId !== botId || route.routeId !== notice.routeId || !office)
      throw new PersonalValidationError('not-found', 'Studio report is unavailable.');
    if (forModel && (msg.localOnlyHistory || notice.workspaceReadPolicyVersion !== 1 ||
        !s.jobs.some(job => job.id === notice.jobId && job.projectId === notice.projectId && job.workspaceReadPolicyVersion === 1)))
      throw new PersonalValidationError('permission', 'This earlier Studio report is available for local viewing. Its data sources cannot be verified for model use.');
    const report = await this.derive(notice.projectId, notice.officeId, notice.jobId);
    if (!report || reportVersion(report) !== notice.reportVersion) throw new PersonalValidationError('not-found', 'Studio report is no longer available.');
    const latest = await this.deps.personal.committedSnapshot();
    const latestBot = latest.bots.find(b => b.id === botId);
    const latestRoute = latest.studioRoutes.find(r => r.projectId === notice.projectId && r.officeId === notice.officeId);
    if (!latestBot?.enabled || latestBot.archivedAt !== null || latestRoute?.botId !== botId || latestRoute.routeId !== notice.routeId)
      throw new PersonalValidationError('not-found', 'Studio report is unavailable.');
    if (forModel) {
      const latestMessage = latest.conversations.find(c => c.botId === botId)?.messages.find(m => m.id === messageId);
      if (latestMessage?.localOnlyHistory || latestMessage?.notice?.kind !== 'studio-report' ||
          latestMessage.notice.workspaceReadPolicyVersion !== 1 || latestMessage.notice.jobId !== notice.jobId ||
          latestMessage.notice.routeId !== notice.routeId || latestMessage.notice.reportVersion !== notice.reportVersion)
        throw new PersonalValidationError('permission', 'Studio report access changed during retrieval.');
    }
    return { notice, report };
  }

  private async derive(projectId: string, officeId: string, jobId: string, snapshot?: MuxBotData): Promise<StudioReportFetchResult | null> {
    const s: MuxBotData = snapshot ?? await this.deps.studio.committedSnapshot();
    const project = s.projects.find(p => p.id === projectId);
    const office = s.offices.find(o => o.id === officeId && o.projectId === projectId && o.enabled);
    const job = s.jobs.find(j => j.id === jobId && j.projectId === projectId && j.state === 'completed' && !!j.finishedAt);
    if (!project || !office || !job) return null;
    if (this.isQuarantinedScope(s, projectId, officeId, jobId)) return null;
    const accepted = job.route.filter(step => step.officeId === officeId && step.kind === 'invoke' && step.status === 'completed' && !/brief|planning|dispatch/i.test(step.stage)).flatMap(step => {
      const inv = s.invocations.find(i => i.id === step.invocationId && i.jobId === jobId && i.stepId === step.stepId && i.botId === step.botId);
      const result = job.results[step.stepId]?.summary;
      if (!inv || inv.status !== 'completed' || inv.failureCode !== null || !result || (inv.expectedResultContract && inv.acceptedResult?.state !== 'validated')) return [];
      if (inv.acceptedResult && (inv.acceptedResult.provenance.projectId !== projectId || inv.acceptedResult.provenance.jobId !== jobId || inv.acceptedResult.provenance.stepId !== step.stepId || inv.acceptedResult.provenance.botId !== step.botId)) return [];
      return [{ stepId: step.stepId, result }];
    });
    if (!accepted.length) return null;
    const summary = safeText(accepted.map(x => x.result).join('\n\n'));
    if (!summary) return null;
    return {
      projectId, officeId, jobId, projectName: safeText(project.name, 80), officeName: safeText(office.name, 80),
      title: 'Completed Studio work', status: 'completed', sourceAt: job.finishedAt!, summary,
      provenance: { stepIds: accepted.map(x => x.stepId) },
    };
  }
}
