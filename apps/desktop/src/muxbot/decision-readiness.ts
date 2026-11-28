import type { MuxBotDispatchPlan, MuxBotInvocation, MuxBotJob, MuxBotRouteStep } from './contracts.js';

function resultAdmitted(job: MuxBotJob, step: MuxBotRouteStep, inv: MuxBotInvocation): boolean {
  if (!inv.expectedResultContract) return true; // Historical projection is unchanged.
  const a = inv.acceptedResult, p = a?.provenance, native = inv.nativeFinalResult;
  return a?.state === 'validated' && a.contractId === inv.expectedResultContract.id && a.contractVersion === inv.expectedResultContract.version
    && !!a.payloadHash && !!p && p.projectId === job.projectId && p.jobId === job.id && p.invocationId === inv.id
    && p.botId === inv.botId && p.stepId === step.stepId && p.taskId === (step.taskId ?? null)
    && p.providerId === inv.providerId && p.providerSessionId === inv.providerSessionId && p.providerRunId === inv.providerRunId
    && native?.state === 'completed' && native.providerSessionId === p.nativeSessionId && native.providerTurnId === p.nativeTurnId
    && native.itemIds.length === 1 && JSON.stringify(native.itemIds) === JSON.stringify(p.itemIds);
}

/** Decision-dependent packets and their descendants cannot be prerequisites
 * of that same decision. Everything else required by the materialized graph
 * belongs before it; explicit prerequisites include their dependency closure. */
export function decisionPackageIds(plan: MuxBotDispatchPlan | null | undefined, step: Pick<MuxBotRouteStep, 'decisionKey' | 'requiresTaskIds'>): string[] {
  if (!plan) return [];
  const keys = [...new Set(plan.packets.flatMap(p => p.activation ? [p.activation.source] : []))];
  // Legacy context-only callers may omit the key; admission itself still
  // rejects such a step below. Never mistake absent activation for a match.
  const key = step.decisionKey ?? (keys.length === 1 ? keys[0] : null);
  const after = new Set(plan.packets.filter(p => p.activation && (key === null || p.activation.source === key)).map(p => p.taskId));
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of plan.packets) if (!after.has(p.taskId) && p.dependsOnTaskIds.some(id => after.has(id))) { after.add(p.taskId); changed = true; }
  }
  const ids = new Set([...plan.packets.filter(p => p.required && !after.has(p.taskId)).map(p => p.taskId), ...(step.requiresTaskIds ?? []).filter(id => !after.has(id))]);
  const visit = (id: string) => { for (const dep of plan.packets.find(p => p.taskId === id)?.dependsOnTaskIds ?? []) if (!after.has(dep) && !ids.has(dep)) { ids.add(dep); visit(dep); } };
  for (const id of [...ids]) visit(id);
  return [...ids].sort();
}

/** The admitted author result, shared by packet context and decision gates.
 * A yielded checkpoint, superseded retry or uncommitted partial text is never
 * evidence. Independent review may inspect authorship before packet maturity. */
export function admittedPacketResult(job: MuxBotJob, taskId: string, invocations: readonly MuxBotInvocation[], ownReview = false): { step: MuxBotRouteStep; invocation: MuxBotInvocation } | null {
  if (!ownReview && job.workGraph?.packages[taskId]?.state !== 'completed') return null;
  const steps = job.route.filter(s => s.kind === 'invoke' && s.taskId === taskId && ['execute', 'aggregate'].includes(s.stage));
  const live = steps.filter(s => !steps.some(r => r.recoveryFor === s.stepId));
  const step = live.filter(s => s.status === 'completed' && job.results[s.stepId] !== undefined).at(-1);
  if (!step) return null;
  const invocation = invocations.find(i => i.id === step.invocationId && i.jobId === job.id && i.stepId === step.stepId && i.botId === step.botId && i.status === 'completed' && i.failureCode == null);
  if (invocation && !resultAdmitted(job, step, invocation)) return null;
  return invocation?.resultText?.trim() ? { step, invocation } : null;
}

export interface DecisionReadiness {
  readonly version: 1;
  readonly ready: boolean;
  readonly requiredPackageIds: string[];
  readonly maturePackageIds: string[];
  readonly missingPackageIds: string[];
  readonly failedPackageIds: string[];
  readonly unresolvedObligationIds: string[];
  readonly missingAssistanceIds: string[];
  readonly reason: string | null;
  /** Stable evidence identities bind a decision to its admitted inputs. */
  readonly evidence: { taskId: string; stepId: string; invocationId: string; review: string | null; obligations: string[]; assistance: string[] }[];
}

export function evaluateDecisionReadiness(job: MuxBotJob, step: Pick<MuxBotRouteStep, 'decisionKey' | 'requiresTaskIds'>, invocations: readonly MuxBotInvocation[]): DecisionReadiness {
  const requiredPackageIds = decisionPackageIds(job.dispatchPlan, step);
  const maturePackageIds: string[] = [], missingPackageIds: string[] = [], failedPackageIds: string[] = [], unresolvedObligationIds: string[] = [], missingAssistanceIds: string[] = [];
  const evidence: DecisionReadiness['evidence'] = [];
  const failed = new Set(['failed', 'cancelled', 'interrupted', 'skipped', 'outcome-unknown']);
  for (const id of requiredPackageIds) {
    const packet = job.dispatchPlan?.packets.find(p => p.taskId === id);
    const exec = job.route.filter(s => s.taskId === id && s.kind === 'invoke' && s.stage === 'execute');
    const live = exec.filter(s => !exec.some(r => r.recoveryFor === s.stepId));
    const obligations = Object.values(job.workGraph?.obligations ?? {}).filter(o => o.parentWorkPackageId === id && o.required);
    const unresolved = obligations.filter(o => o.status !== 'resolved' && o.status !== 'waived');
    unresolvedObligationIds.push(...unresolved.map(o => o.requestId));
    const assists = Object.values(job.workGraph?.assist ?? {}).filter(a => a.parentWorkPackageId === id);
    const missing = assists.filter(a => a.state !== 'completed' || a.returned !== true || !a.resultSummary?.trim() || !a.resultInvocationId || !invocations.some(i => i.id === a.resultInvocationId && i.jobId === job.id && i.status === 'completed' && i.failureCode == null && i.resultText?.trim()));
    // A resolved obligation referencing a lost AssistanceResult is still missing.
    const lost = obligations.filter(o => o.status === 'resolved' && o.assistanceId && !assists.some(a => a.assistanceId === o.assistanceId));
    missingAssistanceIds.push(...missing.map(a => a.assistanceId), ...lost.map(o => o.assistanceId!));
    const author = admittedPacketResult(job, id, invocations);
    const review = job.workGraph?.reviews[id];
    const reviewReady = !packet?.review?.required || review?.state === 'passed';
    const isFailed = failed.has(job.workGraph?.packages[id]?.state ?? '') || live.some(s => failed.has(s.status)) || unresolved.some(o => ['failed', 'denied', 'escalated'].includes(o.status)) || ['rejected', 'unresolved', 'blocked'].includes(review?.state ?? '');
    const mature = !!packet && live.length > 0 && live.every(s => s.status === 'completed') && !!author && unresolved.length === 0 && missing.length === 0 && lost.length === 0 && reviewReady;
    if (!mature) { (isFailed ? failedPackageIds : missingPackageIds).push(id); continue; }
    maturePackageIds.push(id);
    evidence.push({ taskId: id, stepId: author.step.stepId, invocationId: author.invocation.id, review: packet.review?.required ? JSON.stringify(review) : null,
      obligations: obligations.map(o => `${o.requestId}:${o.status}:${o.resolutionRef}`).sort(), assistance: assists.map(a => `${a.assistanceId}:${a.resultInvocationId}`).sort() });
  }
  const valid = !!job.dispatchPlan && !!step.decisionKey;
  const ready = valid && missingPackageIds.length === 0 && failedPackageIds.length === 0;
  return { version: 1, ready, requiredPackageIds, maturePackageIds, missingPackageIds, failedPackageIds, unresolvedObligationIds: [...new Set(unresolvedObligationIds)].sort(), missingAssistanceIds: [...new Set(missingAssistanceIds)].sort(), reason: ready ? null : !valid ? 'decision-graph-missing' : 'required-pre-decision-work-incomplete', evidence };
}

/** Legacy/unproven records cannot activate a conditional branch. Re-evaluate
 * the same law, then require the exact admitted evidence set recorded at commit. */
export function decisionRecordReady(job: MuxBotJob, key: string, invocations: readonly MuxBotInvocation[]): boolean {
  const record = job.workGraph?.decisions?.[key];
  const step = job.route.find(s => s.stepId === record?.stepId && s.kind === 'invoke' && s.role === 'manager' && s.stage === 'decide' && s.decisionKey === key && s.status === 'completed' && s.invocationId === record?.invocationId);
  if (!record?.readiness?.ready || record.readiness.version !== 1 || !step || !record.invocationId || !invocations.some(i => i.id === record.invocationId && i.jobId === job.id && i.stepId === step.stepId && i.botId === step.botId && i.status === 'completed' && i.failureCode == null)) return false;
  const author = invocations.find(i => i.id === record.invocationId)!;
  if (!resultAdmitted(job, step, author)) return false;
  if (author.expectedResultContract && (record.resultRef?.invocationId !== author.id || record.resultRef.contractId !== author.acceptedResult?.contractId
    || record.resultRef.contractVersion !== author.acceptedResult?.contractVersion || record.resultRef.payloadHash !== author.acceptedResult?.payloadHash)) return false;
  const now = evaluateDecisionReadiness(job, step, invocations);
  return now.ready && JSON.stringify(now.requiredPackageIds) === JSON.stringify(record.readiness.requiredPackageIds) && JSON.stringify(now.evidence) === JSON.stringify(record.readiness.evidence);
}
