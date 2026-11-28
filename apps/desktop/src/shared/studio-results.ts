import type { MuxBotInvocation, MuxBotJob } from '../muxbot/contracts.js';

/** Only committed, linked execution records can support an accepted result.
 * Schema validation is not factual verification of a model's claims. */
export function resultSource(job: MuxBotJob, inv: MuxBotInvocation): 'accepted' | 'raw' {
  const step = job.route.find(s => s.stepId === inv.stepId && s.invocationId === inv.id && s.botId === inv.botId);
  if (!step || step.status !== 'completed' || inv.jobId !== job.id || inv.status !== 'completed' || inv.failureCode || !job.results[step.stepId]) return 'raw';
  const a = inv.acceptedResult;
  if (inv.expectedResultContract && (!a || a.state !== 'validated' || a.contractId !== inv.expectedResultContract.id)) return 'raw';
  if (a && (a.state !== 'validated' || !a.provenance || a.provenance.projectId !== job.projectId || a.provenance.jobId !== job.id || a.provenance.stepId !== step.stepId || a.provenance.invocationId !== inv.id || a.provenance.botId !== inv.botId)) return 'raw';
  return 'accepted';
}

export function finalResults(job: MuxBotJob, invocations: readonly MuxBotInvocation[], officeId?: string): readonly MuxBotInvocation[] {
  if (job.state !== 'completed') return [];
  const candidates = invocations.filter(i => resultSource(job, i) === 'accepted' && job.route.some(s => s.invocationId === i.id && (!officeId || s.officeId === officeId)));
  // These are compiler stage identifiers, not substring guesses or text parsing.
  const final = candidates.filter(i => i.stage === 'summarize');
  if (final.length) return final;
  const aggregate = candidates.filter(i => i.stage === 'aggregate');
  return aggregate.length ? aggregate : candidates.filter(i => i.stage === 'execute');
}

/** The accepted final payload can differ from the raw provider transcript. */
export function resultPresentationText(job: MuxBotJob, inv: MuxBotInvocation): string {
  if (resultSource(job, inv) !== 'accepted') return '';
  if (inv.acceptedResult?.state === 'validated') {
    const payload=inv.acceptedResult.payload;
    return typeof payload === 'string' ? payload : payload !== undefined ? JSON.stringify(payload,null,2) : '';
  }
  return inv.resultText ?? job.results[inv.stepId]?.summary ?? '';
}

export function receiptOutcome(receipt: {state: string; exitCode?: number | null}): 'passed' | 'failed' | 'skipped' | 'unresolved' {
  if (receipt.state === 'failed' || (receipt.exitCode != null && receipt.exitCode !== 0)) return 'failed';
  if (receipt.state === 'skipped') return 'skipped';
  return receipt.state === 'completed' || receipt.state === 'done' || receipt.state === 'succeeded' ? 'passed' : 'unresolved';
}
