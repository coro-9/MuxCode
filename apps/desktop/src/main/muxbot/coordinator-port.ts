// MuxBot coordinator port (contract §16/§19). The ONLY model-mediated step:
// a single bounded Choice question over a closed option set. Reuses the
// accepted jevAskChoice HTTP core — customer credentials leased by MAIN,
// never sent to the renderer. No retries, no prose
// generation; a timeout or invalid answer is the caller's cue to ask the
// user (waiting-user), never to invent a choice.

import {
  jevAskChoice,
  JEV_MODEL,
  TYPESAFE_API_KEY_ENV,
  type JevProviderOptions,
} from '../jev-savings-provider.js';
import { SavingsDecisionError } from '../savings-decision.js';
import { MUXBOT_LIMITS } from '../../muxbot/contracts.js';

export const MUXBOT_JEV_QUESTION_ID = 'muxbot_choice';
/** Coordinator routing is not latency-critical like the 1200 ms
 * pre-session savings gate, but stays bounded: one call, no retries. */
export const MUXBOT_JEV_TIMEOUT_MS = 8000;

export interface MuxBotChoiceOption {
  readonly id: string;
  readonly label: string;
  readonly description: string;
}

export interface MuxBotChoiceResult {
  readonly choice: string;
  readonly confidence: number | null;
  readonly probabilities?: Record<string, number>;
  readonly model: string | null;
  readonly latencyMs: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

export class MuxBotCoordinatorPort {
  readonly #options: JevProviderOptions;

  constructor(options: JevProviderOptions = {}) {
    this.#options = { timeoutMs: MUXBOT_JEV_TIMEOUT_MS, ...options };
  }

  static fromEnv(
    env: NodeJS.ProcessEnv,
    options: Omit<JevProviderOptions, 'apiKey'> = {},
  ): MuxBotCoordinatorPort | null {
    const key = env[TYPESAFE_API_KEY_ENV];
    if (typeof key !== 'string' || key.trim() === '') return null;
    return new MuxBotCoordinatorPort({ ...options, apiKey: key });
  }

  /** One Choice question over a closed option set. Throws on any failure —
   * the runner maps every failure to an honest user choice or job error. */
  async choose(input: {
    readonly objective: string;
    readonly question: string;
    readonly options: readonly MuxBotChoiceOption[];
  }, signal?: AbortSignal): Promise<MuxBotChoiceResult> {
    if (input.options.length < 1 || input.options.length > 8)
      throw new SavingsDecisionError('invalid-response', 'option bound');
    const criteria: Record<string, string> = {};
    for (const o of input.options) {
      criteria[o.id] = `${o.label} — ${o.description}`.slice(0, 400);
    }
    const raw = await jevAskChoice(
      { ...this.#options, signal: signal ?? this.#options.signal },
      {
        state: [
          'MuxBot task objective:',
          input.objective.slice(0, 4000),
          '',
          `Participants: ${input.options.length}`,
        ].join('\n'),
        model: this.#options.model ?? JEV_MODEL,
        questions: {
          [MUXBOT_JEV_QUESTION_ID]: {
            type: 'choice',
            instructions: input.question.slice(0, 1000),
            criteria,
          },
        },
      },
      MUXBOT_JEV_QUESTION_ID,
    );
    if (!input.options.some((o) => o.id === raw.choice))
      throw new SavingsDecisionError('invalid-response', 'choice outside offered set');
    return {
      choice: raw.choice,
      confidence: raw.confidence,
      ...(raw.probabilities !== undefined ? { probabilities: raw.probabilities } : {}),
      model: raw.model,
      latencyMs: raw.latencyMs,
      inputTokens: raw.inputTokens,
      outputTokens: raw.outputTokens,
    };
  }
}

export function coordinatorUsageNote(): string {
  return `Bounded routing decisions only (${MUXBOT_LIMITS.maxJevPerJob}/task max). Configure your Jev key in Settings. Without it, dispatch uses the Manager's preferred assignment or asks you to choose.`;
}
