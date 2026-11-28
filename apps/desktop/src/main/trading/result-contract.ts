import { z } from 'zod';
import type { MuxResultContract } from '../../muxbot/result-contracts.js';
import type { MuxBotRouteStep } from '../../muxbot/contracts.js';
import { decisionSchema, evidenceSchema, intentSchema, reviewSchema } from './risk.js';

export const quantResultSchema = z.object({ analysis: z.string().min(1).max(16000), intent: intentSchema.nullable() }).strict();
export const challengeResultSchema = z.object({ challenge: z.string().min(1).max(16000), contradictoryEvidence: z.array(z.string().max(4000)).max(30), supported: z.boolean() }).strict();
export const journalResultSchema = z.object({
  version: z.literal(1), decisionRef: z.string().min(1).max(128), reviewRef: z.string().min(1).max(128),
  evidenceHash: z.string().regex(/^[a-f0-9]{64}$/), outcomeHash: z.string().regex(/^[a-f0-9]{64}$/),
  verdict: decisionSchema.shape.verdict, review: reviewSchema.shape.verdict,
  report: z.string().trim().min(1).max(16000),
}).strict();
const schemas: Record<string, z.ZodType> = {
  'trading.research': evidenceSchema, 'trading.quant': quantResultSchema,
  'trading.challenge': challengeResultSchema, 'trading.risk': reviewSchema,
  'trading.decision': decisionSchema.superRefine((decision, ctx) => {
    const nontrade = decision.verdict === 'WAIT' || decision.verdict === 'NO_TRADE';
    if (nontrade !== (decision.intent === null)) ctx.addIssue({ code: 'custom', message: 'Decision verdict and intent must agree.' });
  }), 'trading.intent': intentSchema,
  'trading.journal': journalResultSchema,
  'mux.review': z.object({ verdict: z.enum(['PASS', 'CHALLENGE', 'REJECT']), reasons: z.array(z.string().min(1)).min(1) }).strict(),
};
export function resultSchema(id: string): z.ZodType | undefined { return schemas[id]; }
export function resultContract(id: string): MuxResultContract {
  const schema = resultSchema(id);
  return schema ? { id, version: 1, kind: 'json', jsonSchema: z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown> }
    : { id, version: 1, kind: 'narrative' };
}
/** Domain contracts are attached to declared stage identity, never guessed
 * from arbitrary Manager-authored packet prose or a seat's display name. */
export function tradingStageContract(step: Pick<MuxBotRouteStep, 'stage' | 'taskId' | 'role'>): MuxResultContract {
  if (step.stage === 'decide' && step.role === 'manager') return resultContract('trading.decision');
  if (step.stage === 'summarize' && step.role === 'manager' || step.stage === 'journal') return resultContract('trading.journal');
  if (step.stage === 'review') return resultContract(step.taskId === 'proposal' ? 'trading.risk' : 'mux.review');
  if (step.stage === 'execute') {
    const id = ({ research: 'research', quant: 'quant', challenge: 'challenge', risk: 'risk', proposal: 'intent' } as Record<string, string>)[step.taskId ?? ''];
    if (id) return resultContract('trading.' + id);
  }
  return resultContract('mux.narrative');
}
