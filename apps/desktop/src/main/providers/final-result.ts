import type { MuxResultContract, NativeFinalResult } from '../../muxbot/result-contracts.js';
import { promptJson } from '../muxbot/prompt-data.js';

export interface CompletedAgentItem {
  readonly itemId: string;
  readonly text: string;
  readonly phase?: string | null;
  readonly truncated?: boolean;
  readonly invalid?: boolean;
}

export function codexFinalResult(session: string, turn: string, items: readonly CompletedAgentItem[], stopped: boolean, contract?: MuxResultContract): NativeFinalResult {
  const base = { providerSessionId: session, providerTurnId: turn, mechanism: 'codex-item' as const };
  if (stopped) return { ...base, state: 'interrupted', text: null, itemIds: [], errorCode: 'RESULT_TURN_INTERRUPTED' };
  const explicit = items.filter(item => item.phase === 'final_answer');
  // Pinned 0.158.0 outputSchema constrains the final assistant message. When
  // phase is absent, only a sole completed item can establish this boundary.
  // Never select a convenient JSON object among unknown-phase messages.
  const candidates = explicit.length ? explicit : contract?.kind === 'json' && contract.jsonSchema && items.length === 1 && items[0].phase == null ? items : [];
  if (candidates.length > 1) return { ...base, state: 'ambiguous', text: null, itemIds: candidates.map(item => item.itemId), errorCode: 'RESULT_MULTIPLE_FINAL_ITEMS' };
  if (!candidates.length) return { ...base, state: items.length > 1 && items.some(item => item.phase == null) ? 'ambiguous' : 'missing', text: null, itemIds: [], errorCode: 'RESULT_FINAL_MISSING' };
  const item = candidates[0];
  if (item.invalid || item.truncated || !item.text.trim()) return { ...base, state: 'invalid', text: null, itemIds: [item.itemId], errorCode: 'RESULT_FINAL_INVALID' };
  return { ...base, state: 'completed', text: item.text, itemIds: [item.itemId] };
}

/** Muse MSP has completed agent items but no final/commentary phase. The
 * explicit per-invocation envelope supplies that missing role, without
 * treating arbitrary prose or JSON-looking tools as a result candidate. */
export function museResultInstruction(contract: MuxResultContract, scopeId: string): string {
  const envelopeSchema = {
    type: 'object', additionalProperties: false, required: ['muxResult', 'payload'],
    properties: {
      muxResult: { type: 'object', additionalProperties: false, required: ['contractId', 'version', 'scopeId'],
        properties: { contractId: { const: contract.id }, version: { const: contract.version }, scopeId: { const: scopeId } } },
      payload: contract.kind === 'narrative' ? { type: 'string', minLength: 1 } : contract.jsonSchema ?? {},
    },
  };
  return '\n\nHost result boundary: Preserve progress in separate messages. After all work is complete, emit exactly one final assistant message containing one complete JSON envelope. ' +
    'Task-specific output requirements apply to payload inside this envelope. ' +
    (contract.kind === 'narrative' ? 'Put the complete narrative in the payload string. ' : 'Put the requested JSON value directly in payload; do not serialize it into an escaped JSON string. ') +
    'Use readable, indented multi-line JSON. Separate array elements and object properties with commas; close each object and array before its separator. ' +
    'Before emitting, check matching braces, brackets, double quotes, commas and all required fields. Do not add Markdown fences, comments, labels or text outside the envelope. ' +
    'Never emit another muxResult envelope in progress, examples, or tool output. The entire final envelope must satisfy this JSON schema data: ' + promptJson(envelopeSchema);
}

export function museFinalResult(session: string, turn: string, items: readonly CompletedAgentItem[], stopped: boolean, contract: MuxResultContract, scopeId: string): NativeFinalResult {
  const base = { providerSessionId: session, providerTurnId: turn, mechanism: 'muse-envelope' as const };
  if (stopped) return { ...base, state: 'interrupted', text: null, itemIds: [], errorCode: 'RESULT_TURN_INTERRUPTED' };
  const candidates: { item: CompletedAgentItem; envelope: unknown; parseFailed: boolean }[] = [];
  for (const item of items) {
    let envelope: unknown;
    try { envelope = JSON.parse(item.text); } catch {
      // Marker recognition only; never extract or repair a JSON substring.
      if (/^\s*\{\s*"muxResult"\s*:/.test(item.text)) candidates.push({ item, envelope: null, parseFailed: true });
      continue;
    }
    if (envelope && typeof envelope === 'object' && !Array.isArray(envelope) && Object.hasOwn(envelope, 'muxResult')) candidates.push({ item, envelope, parseFailed: false });
  }
  if (candidates.length !== 1) return { ...base, state: candidates.length ? 'ambiguous' : 'missing', text: null, itemIds: candidates.map(candidate => candidate.item.itemId), errorCode: candidates.length ? 'RESULT_MULTIPLE_ENVELOPES' : 'RESULT_ENVELOPE_MISSING' };
  const { item, envelope, parseFailed } = candidates[0];
  const record = envelope as { muxResult?: { contractId?: unknown; version?: unknown; scopeId?: unknown }; payload?: unknown } | null;
  const identity = record?.muxResult;
  if (parseFailed || item.invalid || item.truncated || !record || Object.keys(record).sort().join(',') !== 'muxResult,payload' ||
      !identity || Object.keys(identity).sort().join(',') !== 'contractId,scopeId,version' || identity.contractId !== contract.id || identity.version !== contract.version || identity.scopeId !== scopeId ||
      (contract.kind === 'narrative' && typeof record.payload !== 'string')) {
    return { ...base, state: 'invalid', text: null, rawText: item.text, itemIds: [item.itemId], errorCode: 'RESULT_ENVELOPE_INVALID' };
  }
  return { ...base, state: 'completed', text: contract.kind === 'narrative' ? record.payload as string : JSON.stringify(record.payload), rawText: item.text, itemIds: [item.itemId] };
}
