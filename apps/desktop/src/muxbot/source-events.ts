import { MUXBOT_LIMITS, normalizeSearchResultSources, type MuxBotActivityEvent, type MuxBotInvocation, type MuxBotJob, type MuxBotReceiptSource, type MuxBotToolReceipt } from './contracts.js';

/** Keep normalized receipts and their causal events on exactly the same law. */
export function admittedSourceReceipt(receipt: MuxBotToolReceipt, index: number): MuxBotToolReceipt {
  return { ...receipt, receiptId: receipt.receiptId ?? `${receipt.invocationId}#${index}`,
    sources: receipt.state === 'completed' ? receipt.sources ?? normalizeSearchResultSources(receipt, index) : [] };
}

export function sourceReceiptPayload(receipt: MuxBotToolReceipt): Record<string, unknown> {
  return { action: receipt.title, kind: receipt.kind, state: receipt.state, receiptVersion: 1,
    receiptId: receipt.receiptId, invocationId: receipt.invocationId, receiptAt: receipt.at,
    provenance: receipt.provenance, sources: receipt.sources ?? [] };
}

export function eventReceiptSources(payload: Record<string, unknown>): MuxBotReceiptSource[] {
  if (payload.receiptVersion !== 1 || payload.state !== 'completed' || !Array.isArray(payload.sources)) return [];
  return payload.sources.filter((s): s is MuxBotReceiptSource => s !== null && typeof s === 'object' && typeof s.id === 'string' && typeof s.url === 'string');
}

/** Read-only compatibility admission for old histories. This occurs BEFORE
 * cursor slicing, never as a prefix fallback. Require a complete, uniquely
 * attributed invocation tape: start+terminal boundaries, every tool event in
 * receipt order, uncapped retained receipts, matching states/kinds/titles and
 * monotonic bounded receipt times. Missing/ambiguous tapes are unavailable.
 * Neither stored events nor invocations are mutated. New versioned events
 * are authoritative and can NEVER be filled from retained receipts. */
export function reconcileLegacySourceEvents(job: MuxBotJob, invocations: readonly MuxBotInvocation[], events: readonly MuxBotActivityEvent[]): readonly MuxBotActivityEvent[] {
  const bindings = new Map<string, Record<string, unknown>>();
  for (const inv of invocations) {
    if (inv.jobId !== job.id || !inv.stepId || inv.status !== 'completed' || !inv.finishedAt || invocations.filter(i => i.jobId === job.id && i.stepId === inv.stepId).length !== 1) continue;
    const step = job.route.find(s => s.stepId === inv.stepId && s.invocationId === inv.id && s.botId === inv.botId);
    if (!step) continue;
    const own = events.filter(e => e.jobId === job.id && e.stepId === inv.stepId);
    const start = own.find(e => e.kind === 'invocation' && e.payload.action === 'started');
    const end = own.find(e => e.kind === 'output' && e.payload.action === 'result' && e.payload.stopped === false);
    const tape = own.filter(e => e.kind === 'tool');
    const receipts = inv.toolReceipts;
    if (!start || !end || !tape.length || tape.some(e => e.payload.receiptVersion !== undefined) || receipts.length >= MUXBOT_LIMITS.receiptsPerInvocation || receipts.length !== tape.length) continue;
    if (new Set(own.map(e => e.seq)).size !== own.length || new Set(own.map(e => e.eventId)).size !== own.length) continue;
    let priorReceiptAt = Date.parse(inv.startedAt ?? '');
    const finishedAt = Date.parse(inv.finishedAt);
    if (!Number.isFinite(priorReceiptAt) || !Number.isFinite(finishedAt)) continue;
    const valid = tape.every((e, i) => {
      const r = receipts[i], at = Date.parse(r.at);
      const okay = e.seq > start.seq && e.seq < end.seq && (i === 0 || e.seq > tape[i - 1].seq) && e.botId === inv.botId && r.invocationId === inv.id &&
        e.payload.action === r.title && e.payload.kind === r.kind && e.payload.state === r.state && Number.isFinite(at) && at >= priorReceiptAt && at <= finishedAt && at <= Date.parse(e.at);
      priorReceiptAt = at;
      return okay;
    });
    if (!valid) continue;
    for (const [i, e] of tape.entries()) {
      const r = admittedSourceReceipt(receipts[i], i);
      bindings.set(e.eventId, { ...sourceReceiptPayload(r), legacyReceiptBinding: { invocationId: inv.id, receiptIndex: i, eventId: e.eventId } });
    }
  }
  return bindings.size === 0 ? events : events.map(e => bindings.has(e.eventId) ? { ...e, payload: { ...e.payload, ...bindings.get(e.eventId) } } : e);
}
