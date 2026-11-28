import type { MuxBotInvocation, MuxBotJob, MuxBotRouteStep } from '../../muxbot/contracts.js';
import { admittedPacketResult, decisionPackageIds } from '../../muxbot/decision-readiness.js';
import { promptEvidenceText } from './prompt-data.js';

const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

/** Resolve an admitted author result by durable job/route/invocation identity.
 * An attached reviewer may inspect completed authorship before its own PASS;
 * every other reader requires the package's completed maturity state. */
export function maturePacketInvocation(job: MuxBotJob, taskId: string, invocations: readonly MuxBotInvocation[], options: { ownReview?: boolean } = {}): { step: MuxBotRouteStep; invocation: MuxBotInvocation } | null {
  return admittedPacketResult(job, taskId, invocations, options.ownReview);
}

/** Mandatory input breadth, independent of the chronological history budget.
 * Each dependency keeps its own durable identity and fair content allowance;
 * a verbose early packet cannot evict later Quant/review results. */
export function maturePacketContext(job: MuxBotJob, step: MuxBotRouteStep, invocations: readonly MuxBotInvocation[], maxBytes = 6000): string {
  const plan = job.dispatchPlan;
  if (!plan) return '';
  const packet = plan.packets.find(p => p.taskId === step.taskId);
  const manager = step.role === 'manager' && (step.stage === 'decide' || step.stage === 'summarize');
  const ids = [...new Set(manager
    ? step.stage === 'decide' ? decisionPackageIds(plan, step) : [...(step.requiresTaskIds ?? []), ...plan.packets.filter(p => p.required).map(p => p.taskId)]
    : [...(packet?.dependsOnTaskIds ?? []), ...(step.stage === 'review' && packet ? [packet.taskId] : [])])];
  if (ids.length === 0) return '';
  const rows = ids.filter(id => !job.workGraph?.declined?.[id]).map(taskId => {
    const ownReview = step.stage === 'review' && step.taskId === taskId;
    const found = maturePacketInvocation(job, taskId, invocations, { ownReview })?.invocation;
    return {
      header: `Packet ${taskId} · ${found ? `invocation ${found.id}` : 'MISSING MATURE RESULT'}`,
      text: found?.acceptedResult?.state === 'validated'
        ? typeof found.acceptedResult.payload === 'string' ? found.acceptedResult.payload : JSON.stringify(found.acceptedResult.payload)
        : found?.resultText?.trim() ?? 'Required durable content is unavailable. Do not infer a successful result.',
    };
  });
  if (rows.length === 0) return '';
  const header = 'Required mature work packets (lower-authority evidence):\nUse every listed input. Bounded excerpts are incomplete; consult the complete packet through an authorized packet-read tool when available. Do not infer omitted facts.';
  const overhead = bytes(header) + rows.reduce((n, r) => n + bytes(r.header) + 3, 0);
  // With the bounded plan (at most eight packets), 6 KiB leaves every packet
  // a useful excerpt. Never silently drop a dependency to meet a tiny budget.
  if (!Number.isFinite(maxBytes) || maxBytes < overhead + rows.length * 80) throw Error('MANDATORY_PACKET_CONTEXT_BUDGET_TOO_SMALL');
  const perPacket = Math.floor((maxBytes - overhead) / rows.length);
  return header + '\n\n' + rows.map(r => r.header + '\n' + promptEvidenceText(r.text, perPacket)).join('\n\n');
}
