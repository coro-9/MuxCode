import { redactSecretShape } from '../../muxbot/contracts.js';
import { PersonalValidationError, pmId } from '../../personal/contracts.js';
import type { CodingNoticeDraft, CodingNoticeTarget, CodingRouteLease, CodingRouteView } from '../../personal/notices.js';
import type { ProviderEvent } from '@muse-code-desktop/shared-contracts';
import type { ProviderCoordinator } from '../providers/core.js';
import type { ProviderConversations } from '../providers/conversations.js';
import { PersonalStore } from './store.js';

const MAX_LEASES = 2000;
const safeSummary = (value: unknown): string => redactSecretShape(String(value ?? ''))
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
  .trim().slice(0, 1200);
const runKey = (sessionId: string, runId: string) => `${sessionId}\0${runId}`;
const approvalKey = (conversationId: string, runId: string, approvalId: string) => `coding:approval:${conversationId}:${runId}:${approvalId}`;

interface RunContext { readonly conversationId: string; readonly projectId: string; readonly sessionId: string; readonly runId: string }
interface NoticeSource { readonly conversationId: string; readonly projectId: string; readonly title: string; readonly projectName: string }
interface NoticeConversationResolver {
  setNoticeObserver(observer: ((context: RunContext) => void) | null): void;
  noticeSource(conversationId: string, sessionId?: string): Promise<NoticeSource | null>;
  pendingNotice(conversationId: string, runId: string, approvalId: string): Promise<boolean>;
}

/** Explicit, per-Coding-conversation relay into Personal. Host events are
 * durable notices only; this service never alters the Coding transcript. */
export class CodingPersonalNotices {
  private unsubscribe: (() => void) | null = null;
  private started = false;
  private disposed = false;
  private readonly leases = new Map<string, CodingRouteLease & { sessionId: string; runId: string }>();
  private readonly eventTails = new Map<string, Promise<void>>();
  private deliveryErrors = 0;

  /** Bounded, content-free observability for health surfaces and tests. */
  get diagnosticStats(): { readonly activeLeases: number; readonly pendingEventQueues: number; readonly deliveryErrors: number } {
    return { activeLeases: this.leases.size, pendingEventQueues: this.eventTails.size, deliveryErrors: this.deliveryErrors };
  }

  constructor(private readonly deps: {
    readonly personal: PersonalStore;
    readonly providers: ProviderCoordinator;
    readonly conversations: ProviderConversations & NoticeConversationResolver;
    readonly emit: (event: import('../../personal/contracts.js').PersonalEvent) => void;
  }) {}

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.deps.conversations.setNoticeObserver(context => this.beginRun(context));
    this.unsubscribe = this.deps.providers.subscribe(event => {
      if (!('binding' in event) || !['completed', 'approval', 'approval-resolved', 'failed'].includes(event.type)) return;
      const key = runKey(event.binding.sessionId, event.runId);
      // Ignore unrelated provider traffic before allocating per-run work.
      if (!this.leases.has(key)) return;
      const previous = this.eventTails.get(key) ?? Promise.resolve();
      const work = previous.catch(() => undefined).then(() => this.onProviderEvent(event)).catch(() => { this.deliveryErrors++; }).finally(() => {
        if (event.type === 'completed' || event.type === 'failed') this.leases.delete(key);
      });
      this.eventTails.set(key, work);
      void work.finally(() => { if (this.eventTails.get(key) === work) this.eventTails.delete(key); });
    });
    void this.deps.personal.expireCodingApprovalsOnStartup().then(ids => {
      for (const botId of ids) this.deps.emit({ type: 'conversation', botId });
    }).catch(() => undefined);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.(); this.unsubscribe = null;
    this.deps.conversations.setNoticeObserver(null);
    this.leases.clear();
  }

  /** Synchronous by contract; runs without an explicit committed recipient
   * at dispatch time are never retroactively routed at completion. */
  beginRun(context: RunContext): void {
    if (this.disposed || this.leases.size >= MAX_LEASES) return;
    const key = runKey(context.sessionId, context.runId);
    if (this.leases.has(key)) return;
    const lease = this.deps.personal.captureCodingRoute(context.conversationId, context.projectId);
    if (!lease) return;
    this.leases.set(key, { ...lease, sessionId: context.sessionId, runId: context.runId });
  }

  async codingRouteView(input: { conversationId: string }): Promise<CodingRouteView> {
    const conversationId = pmId(input.conversationId, 'conversationId');
    const source = await this.deps.conversations.noticeSource(conversationId);
    if (!source) throw new PersonalValidationError('not-found', 'Coding conversation is unavailable.');
    const data = await this.deps.personal.committedSnapshot();
    const route = data.codingRoutes.find(r => r.conversationId === conversationId && r.projectId === source.projectId && r.botId !== null);
    const recipient = route?.botId ? data.bots.find(b => b.id === route.botId) : undefined;
    return {
      conversationId, projectId: source.projectId, title: source.title,
      route: route?.botId ? { botId: route.botId, botName: recipient?.name ?? null, eligible: !!recipient?.enabled && recipient.archivedAt === null } : null,
      recipients: data.bots.filter(b => b.enabled && b.archivedAt === null).map(b => ({ botId: b.id, name: b.name, eligible: true as const })),
    };
  }

  async codingRoute(input: { conversationId: string; botId: string | null }): Promise<CodingRouteView> {
    const conversationId = pmId(input.conversationId, 'conversationId');
    const source = await this.deps.conversations.noticeSource(conversationId);
    if (!source) throw new PersonalValidationError('not-found', 'Coding conversation is unavailable.');
    const botId = input.botId === null ? null : pmId(input.botId, 'botId');
    await this.deps.personal.setCodingRoute({
      conversationId, projectId: source.projectId, botId,
      validateSource: async () => {
        const current = await this.deps.conversations.noticeSource(conversationId);
        return current?.projectId === source.projectId;
      },
    });
    this.deps.emit({ type: 'list' });
    return this.codingRouteView({ conversationId });
  }

  async codingNoticeOpen(input: { botId: string; messageId: string }): Promise<CodingNoticeTarget> {
    const botId = pmId(input.botId, 'botId'); const messageId = pmId(input.messageId, 'messageId');
    const data = await this.deps.personal.committedSnapshot();
    const bot = data.bots.find(b => b.id === botId);
    const message = data.conversations.find(c => c.botId === botId)?.messages.find(m => m.id === messageId);
    const notice = message?.notice;
    if (!bot?.enabled || bot.archivedAt !== null || message?.role !== 'system' || (notice?.kind !== 'coding-completed' && notice?.kind !== 'coding-approval'))
      throw new PersonalValidationError('not-found', 'Coding notice is unavailable.');
    const route = data.codingRoutes.find(r => r.conversationId === notice.conversationId);
    if (!route || route.projectId !== notice.projectId || route.botId !== botId || route.routeId !== notice.routeId)
      throw new PersonalValidationError('not-found', 'Coding notice route is no longer active.');
    const source = await this.deps.conversations.noticeSource(notice.conversationId);
    if (!source || source.projectId !== notice.projectId)
      throw new PersonalValidationError('not-found', 'Coding conversation is no longer available.');
    let status: CodingNoticeTarget['status'];
    if (notice.kind === 'coding-completed') status = 'completed';
    else if (notice.status !== 'pending') status = notice.status;
    else status = await this.deps.conversations.pendingNotice(notice.conversationId, notice.runId, notice.approvalId) ? 'pending' : 'expired';
    if (notice.kind === 'coding-approval' && notice.status === 'pending' && status === 'expired')
      await this.deps.personal.updateCodingApprovalNotice(approvalKey(notice.conversationId, notice.runId, notice.approvalId), 'expired');
    // Authorization may have changed while source/pending/status checks awaited.
    const latest = await this.deps.personal.committedSnapshot();
    const latestBot = latest.bots.find(b => b.id === botId);
    const latestRoute = latest.codingRoutes.find(r => r.conversationId === notice.conversationId);
    if (!latestBot?.enabled || latestBot.archivedAt !== null || latestRoute?.projectId !== notice.projectId || latestRoute.botId !== botId || latestRoute.routeId !== notice.routeId)
      throw new PersonalValidationError('not-found', 'Coding notice route is no longer active.');
    return { conversationId: notice.conversationId, projectId: notice.projectId, status };
  }

  private async onProviderEvent(event: ProviderEvent): Promise<void> {
    if (this.disposed) return;
    if (!('binding' in event) || (event.type !== 'completed' && event.type !== 'approval' && event.type !== 'approval-resolved' && event.type !== 'failed')) return;
    const leaseKey = runKey(event.binding.sessionId, event.runId);
    const lease = this.leases.get(leaseKey);
    if (!lease) return;
    const source = await this.deps.conversations.noticeSource(lease.conversationId, lease.sessionId);
    if (!source || source.projectId !== lease.projectId || source.conversationId !== lease.conversationId) {
      const bots = await this.deps.personal.expireCodingApprovalsForRun(lease.conversationId, lease.runId);
      for (const botId of bots) this.deps.emit({ type: 'conversation', botId });
      this.leases.delete(leaseKey);
      return;
    }
    if (event.type === 'approval') {
      const eventKey = approvalKey(lease.conversationId, lease.runId, event.approval.id);
      const notice: CodingNoticeDraft = {
        kind: 'coding-approval', eventId: eventKey, routeId: lease.routeId,
        conversationId: lease.conversationId, projectId: lease.projectId,
        projectName: safeSummary(source.projectName), title: safeSummary(source.title), runId: lease.runId,
        sourceAt: new Date().toISOString(), status: 'pending', approvalId: event.approval.id,
        summary: 'This Coding conversation is waiting for approval. Open Coding to review the request.',
      };
      const message = await this.deps.personal.appendCodingNotice({
        lease, eventKey, notice, text: notice.summary,
        validateSource: async () => {
          const current = await this.deps.conversations.noticeSource(lease.conversationId, lease.sessionId);
          return current?.projectId === lease.projectId && await this.deps.conversations.pendingNotice(lease.conversationId, lease.runId, event.approval.id);
        },
      });
      if (message) this.deps.emit({ type: 'conversation', botId: lease.botId });
      return;
    }
    if (event.type === 'approval-resolved') {
      const botId = await this.deps.personal.updateCodingApprovalNotice(approvalKey(lease.conversationId, lease.runId, event.approvalId), 'resolved');
      if (botId) this.deps.emit({ type: 'conversation', botId });
      return;
    }
    if (event.type === 'failed' || event.type === 'completed' && event.stopped) {
      const bots = await this.deps.personal.expireCodingApprovalsForRun(lease.conversationId, lease.runId);
      for (const botId of bots) this.deps.emit({ type: 'conversation', botId });
      this.leases.delete(leaseKey);
      return;
    }
    const summary = safeSummary(event.text);
    if (summary) {
      const eventKey = `coding:completed:${lease.conversationId}:${lease.runId}`;
      const notice: CodingNoticeDraft = {
        kind: 'coding-completed', eventId: eventKey, routeId: lease.routeId,
        conversationId: lease.conversationId, projectId: lease.projectId,
        projectName: safeSummary(source.projectName), title: safeSummary(source.title), runId: lease.runId,
        sourceAt: new Date().toISOString(), status: 'completed', summary,
      };
      const message = await this.deps.personal.appendCodingNotice({
        lease, eventKey, notice, text: summary,
        validateSource: async () => (await this.deps.conversations.noticeSource(lease.conversationId, lease.sessionId))?.projectId === lease.projectId,
      });
      if (message) this.deps.emit({ type: 'conversation', botId: lease.botId });
    }
    const bots = await this.deps.personal.expireCodingApprovalsForRun(lease.conversationId, lease.runId);
    for (const botId of bots) this.deps.emit({ type: 'conversation', botId });
    this.leases.delete(leaseKey);
  }
}
