import { createHash } from 'node:crypto';
import type { MuxAcceptedResult, MuxResultContract, MuxResultProvenance, NativeFinalResult } from '../../muxbot/result-contracts.js';

export function resultPayloadHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/** Exactly one completed native final is parsed once; no transcript recovery. */
export function acceptNativeResult(
  contract: MuxResultContract,
  candidate: NativeFinalResult | undefined,
  provenance: MuxResultProvenance,
  schema?: { parse(value: unknown): unknown },
): MuxAcceptedResult {
  const base = { contractId: contract.id, contractVersion: contract.version, provenance };
  if (!candidate || candidate.state !== 'completed') return {
    ...base,
    state: candidate?.state === 'ambiguous' ? 'ambiguous' : candidate?.state === 'interrupted' ? 'interrupted' : 'invalid',
    errorCode: candidate?.errorCode ?? 'RESULT_FINAL_MISSING',
  };
  if (!candidate.text?.trim() || candidate.itemIds.length !== 1 || !candidate.providerSessionId || !candidate.providerTurnId ||
      candidate.providerSessionId !== provenance.nativeSessionId || candidate.providerTurnId !== provenance.nativeTurnId ||
      JSON.stringify(candidate.itemIds) !== JSON.stringify(provenance.itemIds) ||
      ![provenance.projectId, provenance.jobId, provenance.stepId, provenance.botId, provenance.providerId, provenance.providerSessionId, provenance.invocationId].every(value => typeof value === 'string' && value.length > 0) ||
      candidate.mechanism !== (provenance.providerId === 'codex' ? 'codex-item' : provenance.providerId === 'muse' ? 'muse-envelope' : '') ||
      provenance.providerRunId !== provenance.invocationId) {
    return { ...base, state: 'invalid', errorCode: 'RESULT_PROVENANCE_INVALID' };
  }
  if (candidate.text.length > 64 * 1024) return { ...base, state: 'invalid', errorCode: 'RESULT_PAYLOAD_TOO_LARGE' };
  try {
    if (contract.kind === 'json' && !schema) return { ...base, state: 'invalid', errorCode: 'RESULT_SCHEMA_MISSING' };
    const text = candidate.text.trim();
    const wholeFence = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/.exec(text);
    const parsed: unknown = contract.kind === 'json' ? JSON.parse(wholeFence ? wholeFence[1] : text) : candidate.text;
    const payload = schema ? schema.parse(parsed) : parsed;
    return { ...base, state: 'validated', payload, payloadHash: resultPayloadHash(payload), validatedAt: new Date().toISOString() };
  } catch {
    return { ...base, state: 'invalid', errorCode: 'RESULT_PAYLOAD_INVALID' };
  }
}
