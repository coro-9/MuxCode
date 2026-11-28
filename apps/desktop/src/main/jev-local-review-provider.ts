// Jev (TypeSafe) LOCAL review decision provider — EXPERIMENTAL.
//
// Decides ONE thing per completed MU-1 draft: is a bounded Eco advisory
// review likely to add value? This is not the Adaptive Savings bundle
// decision (pre-session Eco capability exposure for provider sessions)
// and shares none of its semantics — it only reuses the same secure
// TypeSafe HTTP/auth core (jevAskChoice) and MAIN's revocable customer
// credential executor. No developer key, renderer readback or key logging.
//
// Exactly ONE Choice question per decision; the model picks
// SKIP_ECO_REVIEW or RUN_ECO_REVIEW and returns choice + confidence. It
// never generates tool arguments, paths, code, or prose. One bounded
// request, no retries — any failure is the caller's cue to run the review.

import {
  isLocalReviewDecision,
  type LocalReviewDecisionInput,
  type LocalReviewDecisionProvider,
  type LocalReviewDecisionResult,
} from '../muxboost/local-review-contracts.js';
import { SavingsDecisionError } from './savings-decision.js';
import {
  JEV_MODEL,
  TYPESAFE_API_KEY_ENV,
  jevAskChoice,
  type JevProviderOptions,
} from './jev-savings-provider.js';

export const JEV_REVIEW_QUESTION_ID = 'eco_review';
/** The routed request excerpt is bounded tighter than the savings router's: a review decision needs risk shape, not full intent. */
export const JEV_LOCAL_REVIEW_MAX_REQUEST_CHARS = 800;

const REVIEW_CRITERIA: Readonly<Record<string, string>> = {
  SKIP_ECO_REVIEW:
    'The draft is low risk for an additional semantic review: casual conversation, a direct answer already checked by deterministic rules, no project mutation, no failed or denied tools, no source-grounding disputes, and no verifier issues that semantic advice could improve.',
  RUN_ECO_REVIEW:
    'A bounded advisory semantic review is likely to add value: mutations, denied/failed/cancelled tools, contradictions or missing acknowledgments, citations or factual grounding, ambiguous or multi-part requirements, verifier issues, or anything a rule cannot judge.',
};

const REVIEW_INSTRUCTIONS =
  'Decide whether one additional advisory semantic review of this completed draft is likely to catch correctness problems that deterministic checks cannot. Choose the narrower honest answer: skip only when the draft is clearly low risk. When in doubt, run the review.';

function localReviewState(input: LocalReviewDecisionInput): string {
  const request =
    input.request.length > JEV_LOCAL_REVIEW_MAX_REQUEST_CHARS
      ? input.request.slice(0, JEV_LOCAL_REVIEW_MAX_REQUEST_CHARS)
      : input.request;
  return [
    'User request:',
    request,
    '',
    `Task category: ${input.taskCategory}`,
    `Skill: ${input.skillId ?? 'none'}`,
    `Project attached: ${input.projectAttached}`,
    `Attachment present: ${input.attachmentPresent}`,
    `Mutation requested: ${input.mutationRequested}`,
    `Mutation completed: ${input.mutationCompleted}`,
    `Mutation denied/failed: ${input.mutationDeniedOrFailed}`,
    `Tool calls: ${input.toolCalls}`,
    `Tool failures: ${input.toolFailures}`,
    `Outcome kinds: ${input.outcomeKinds.join(', ') || 'none'}`,
    `Verifier status: ${input.verifierStatus}`,
    `Verifier issues: ${input.verifierIssueCount}`,
    `Verifier codes: ${input.verifierCodes.join(', ') || 'none'}`,
    `Sources: ${input.sourceCount}`,
    `Citations: ${input.citationCount}`,
    `Draft bytes: ${input.draftBytes}`,
  ].join('\n');
}

export function jevLocalReviewBody(input: LocalReviewDecisionInput): {
  state: string;
  model: string;
  questions: Record<string, unknown>;
} {
  return {
    state: localReviewState(input),
    model: JEV_MODEL,
    questions: {
      [JEV_REVIEW_QUESTION_ID]: {
        type: 'choice',
        instructions: REVIEW_INSTRUCTIONS,
        criteria: { ...REVIEW_CRITERIA },
      },
    },
  };
}

export class JevLocalReviewProvider implements LocalReviewDecisionProvider {
  readonly id = 'jev';
  /** ECMAScript-private: identical key hygiene as the savings provider. */
  readonly #options: JevProviderOptions;

  constructor(options: JevProviderOptions = {}) {
    this.#options = { ...options };
  }

  /** Explicit fixture compatibility only; no implicit environment access. */
  static fromEnv(
    env: NodeJS.ProcessEnv,
    options: Omit<JevProviderOptions, 'apiKey'> = {},
  ): JevLocalReviewProvider | null {
    const key = env[TYPESAFE_API_KEY_ENV];
    if (typeof key !== 'string' || key.trim() === '') return null;
    return new JevLocalReviewProvider({ ...options, apiKey: key });
  }

  async decide(
    input: LocalReviewDecisionInput,
    signal?: AbortSignal,
  ): Promise<LocalReviewDecisionResult> {
    const raw = await jevAskChoice(
      { ...this.#options, signal: signal ?? this.#options.signal },
      jevLocalReviewBody(input),
      JEV_REVIEW_QUESTION_ID,
    );
    if (!isLocalReviewDecision(raw.choice)) {
      throw new SavingsDecisionError('invalid-response', 'unknown decision');
    }
    return {
      decision: raw.choice,
      confidence: raw.confidence,
      ...(raw.probabilities !== undefined
        ? { probabilities: raw.probabilities }
        : {}),
      provider: this.id,
      model: raw.model,
      latencyMs: raw.latencyMs,
      inputTokens: raw.inputTokens,
      outputTokens: raw.outputTokens,
      fallbackUsed: false,
      fallbackReason: null,
    };
  }
}
