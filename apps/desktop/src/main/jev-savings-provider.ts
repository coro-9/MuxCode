// Jev (TypeSafe) Adaptive Savings decision provider — EXPERIMENTAL.
//
// Direct Desktop → TypeSafe call against the official HTTP API
// (POST https://api.typesafe.ai/v1/systemone, model jev-latest). This is
// existing protocol, with customer-owned credentials leased by MAIN's
// protected vault. No environment/developer key or central relay is used.
//
// Exactly ONE Choice question is asked per decision: the model picks a
// capability bundle and returns choice + probabilities + confidence. It
// never generates tool arguments, paths, code, shell commands, or prose.
// One bounded request, no retries — a timeout or any failure is the
// caller's cue to fall back to ALL6.

import {
  SavingsDecisionError,
  isSavingsBundle,
  type SavingsBundle,
  type SavingsDecisionInput,
  type SavingsDecisionProvider,
  type SavingsDecisionResult,
} from './savings-decision.js';

export const TYPESAFE_API_KEY_ENV = 'TYPESAFE_API_KEY';
export const JEV_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
export const JEV_MODEL = 'jev-latest';
/**
 * Bounded pre-session decision budget: one short call, no retries. 1200 ms
 * sits inside the documented 1000–1500 ms target band — long enough for a
 * fast classification on a normal connection, short enough that a stall
 * costs less than one session-open beat before the ALL6 fallback.
 */
export const JEV_TIMEOUT_MS = 1200;
/** Routed request text is bounded; routing needs intent, not the full draft. */
export const JEV_MAX_REQUEST_CHARS = 4000;

const QUESTION_ID = 'capability_bundle';

const BUNDLE_CRITERIA: Readonly<Record<SavingsBundle, string>> = {
  NONE: 'No helper capability is useful. Simple conversation or explanation, or work the primary coding model can do without project or tool execution.',
  READ: 'Inspect or read project files or existing project content. No mutation required.',
  EDIT: 'Inspect and modify project files. Verification or testing is not explicitly required.',
  EDIT_VERIFY: 'Inspect and modify project files and run tests or verification.',
  VERIFY: 'Run tests, checks, or verification, possibly reading relevant project files, without intended project modification.',
  WINDOWS: 'Read the supported structured Windows OS metadata capability (caption, version, build number).',
  VSCODE: 'Open or navigate a project, file, or location using the existing VS Code connector.',
  ALL: 'Multiple capability families may be needed, the intent is ambiguous, or a narrow selection would risk blocking useful helper work.',
};

const BUNDLE_INSTRUCTIONS =
  'Which helper capability bundle is most appropriate for assisting the primary coding model with this user request? Choose the narrowest bundle that can safely help. If uncertain or the request may require multiple unrelated capabilities, choose ALL.';

function requestState(input: SavingsDecisionInput): string {
  const request =
    input.userRequest.length > JEV_MAX_REQUEST_CHARS
      ? input.userRequest.slice(0, JEV_MAX_REQUEST_CHARS)
      : input.userRequest;
  return [
    'User request:',
    request,
    '',
    `Project attached: ${input.projectAttached}`,
    `Eco available: ${input.ecoAvailable}`,
  ].join('\n');
}

export function jevRequestBody(input: SavingsDecisionInput): {
  state: string;
  model: string;
  questions: Record<string, unknown>;
} {
  return {
    state: requestState(input),
    model: JEV_MODEL,
    questions: {
      [QUESTION_ID]: {
        type: 'choice',
        instructions: BUNDLE_INSTRUCTIONS,
        criteria: { ...BUNDLE_CRITERIA },
      },
    },
  };
}

function intOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : null;
}

function probabilitiesOrUndefined(
  value: unknown, allowed: ReadonlySet<string>,
): Record<string, number> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (
    entries.length === 0 ||
    entries.some(
      ([k, v]) => !allowed.has(k) || typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1,
    )
  )
    return undefined;
  return Object.fromEntries(entries) as Record<string, number>;
}

/** MAIN owns credential scope, generation, revocation and lease cancellation. */
export type JevCredentialExecutor = <T>(
  signal: AbortSignal | undefined,
  work: (apiKey: string, signal: AbortSignal) => Promise<T>,
) => Promise<T>;

export interface JevProviderOptions {
  /** Synthetic fixtures only. Production injects withCredential. */
  readonly apiKey?: string;
  readonly withCredential?: JevCredentialExecutor;
  readonly signal?: AbortSignal;
  readonly endpoint?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
}

/**
 * Raw official answer for ONE Choice question. The shared Jev HTTP/auth
 * core: one bounded POST, one AbortController timeout, strict JSON and
 * answer-shape parsing. Vocabulary validation stays with each caller so a
 * second decision surface can never accept the first's choices.
 */
export interface JevRawChoice {
  readonly choice: string;
  readonly confidence: number | null;
  readonly probabilities?: Record<string, number>;
  readonly model: string | null;
  readonly latencyMs: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

/**
 * Ask jev-latest exactly one Choice question. `questionId` must match the
 * single key inside `body.questions`. Throws SavingsDecisionError
 * (missing/malformed/invalid key, payment, timeout, transport, response or cancellation) —
 * callers map failures to their own safe fallback; this helper never
 * retries and never invents a choice.
 */
export async function jevAskChoice(
  options: JevProviderOptions,
  body: { state: string; model: string; questions: Record<string, unknown> },
  questionId: string,
): Promise<JevRawChoice> {
  if (options.withCredential) {
    return options.withCredential(options.signal, (apiKey, signal) =>
      askWithCredential({ ...options, apiKey, signal }, body, questionId));
  }
  return askWithCredential(options, body, questionId);
}

async function askWithCredential(
  options: JevProviderOptions,
  body: { state: string; model: string; questions: Record<string, unknown> },
  questionId: string,
): Promise<JevRawChoice> {
  if (!options.apiKey?.trim()) throw new SavingsDecisionError('missing-api-key');
  // Local safety validation is not provider authentication or entitlement.
  if (options.apiKey.length > 8192 || /[\s\x00-\x1f\x7f]/.test(options.apiKey))
    throw new SavingsDecisionError('malformed-api-key');
  const endpoint = options.endpoint ?? JEV_ENDPOINT;
  const model = options.model ?? JEV_MODEL;
  const timeoutMs = options.timeoutMs ?? JEV_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? Date.now;
  const started = now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const check = () => {
    if (options.signal?.aborted) throw new SavingsDecisionError('cancelled');
    if (controller.signal.aborted) throw new SavingsDecisionError('timeout');
  };
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      try { check(); } catch (error) { reject(error); }
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  let response: Response, parsed: unknown;
  try {
    check();
    response = await Promise.race([fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    }), aborted]);
    check();
    if (!response.ok) {
      const reason = response.status === 401 || response.status === 403 ? 'invalid-api-key'
        : response.status === 402 ? 'payment-required' : 'http-error';
      throw new SavingsDecisionError(reason);
    }
    // Keep the same deadline through body consumption; ignore late transports.
    try { parsed = await Promise.race([response.json(), aborted]); }
    catch (error) {
      check();
      if (error instanceof SavingsDecisionError) throw error;
      throw new SavingsDecisionError('invalid-response');
    }
    check();
  } catch (error) {
    check();
    // Never include transport/server error text: it may echo Authorization.
    if (error instanceof SavingsDecisionError) throw new SavingsDecisionError(error.reason);
    throw new SavingsDecisionError('transport-error');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
  const latencyMs = Math.max(0, now() - started);
  const root =
    parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  const answers =
    root?.answers !== null &&
    typeof root?.answers === 'object' &&
    !Array.isArray(root.answers)
      ? (root.answers as Record<string, unknown>)
      : null;
  const answer =
    answers?.[questionId] !== null &&
    typeof answers?.[questionId] === 'object' &&
    !Array.isArray(answers[questionId])
      ? (answers[questionId] as Record<string, unknown>)
      : null;
  if (answer === null || answer.type !== 'choice') {
    throw new SavingsDecisionError('invalid-response', 'missing choice answer');
  }
  if (typeof answer.choice !== 'string') {
    throw new SavingsDecisionError('invalid-response', 'non-string choice');
  }
  const question = body.questions[questionId] as { criteria?: Record<string, unknown> } | undefined;
  const allowed = new Set(Object.keys(question?.criteria ?? {}));
  if (!allowed.has(answer.choice)) throw new SavingsDecisionError('invalid-response');
  const confidence =
    typeof answer.confidence === 'number' &&
    Number.isFinite(answer.confidence) &&
    answer.confidence >= 0 &&
    answer.confidence <= 1
      ? answer.confidence
      : null;
  const probabilities = probabilitiesOrUndefined(answer.probabilities, allowed);
  const usage =
    root?.usage !== null &&
    typeof root?.usage === 'object' &&
    !Array.isArray(root.usage)
      ? (root.usage as Record<string, unknown>)
      : null;
  return {
    choice: answer.choice,
    confidence,
    ...(probabilities !== undefined ? { probabilities } : {}),
    model: typeof root?.model === 'string' && /^jev-[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(root.model)
      && !root.model.includes(options.apiKey) ? root.model : model,
    latencyMs,
    inputTokens: intOrNull(usage?.input_tokens),
    outputTokens: intOrNull(usage?.output_tokens),
  };
}

export class JevSavingsProvider implements SavingsDecisionProvider {
  readonly id = 'jev';
  /**
   * ECMAScript-private on purpose: the key can never leak through
   * JSON.stringify, spread, or structured clone of this object. It is
   * leased per operation by MAIN and used only in the Authorization header.
   * A direct apiKey is retained only for explicit synthetic fixture callers.
   */
  readonly #options: JevProviderOptions;

  constructor(options: JevProviderOptions = {}) {
    this.#options = { ...options };
  }

  /**
   * Explicit fixture compatibility only; never reads the process environment.
   * Production obtains every key through MAIN's revocable credential executor.
   */
  static fromEnv(
    env: NodeJS.ProcessEnv,
    options: Omit<JevProviderOptions, 'apiKey'> = {},
  ): JevSavingsProvider | null {
    const key = env[TYPESAFE_API_KEY_ENV];
    if (typeof key !== 'string' || key.trim() === '') return null;
    return new JevSavingsProvider({ ...options, apiKey: key });
  }

  async decide(input: SavingsDecisionInput, signal?: AbortSignal): Promise<SavingsDecisionResult> {
    const raw = await jevAskChoice(
      { ...this.#options, signal: signal ?? this.#options.signal },
      jevRequestBody(input),
      QUESTION_ID,
    );
    if (!isSavingsBundle(raw.choice)) {
      throw new SavingsDecisionError('invalid-response', 'unknown bundle');
    }
    return {
      bundle: raw.choice,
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
