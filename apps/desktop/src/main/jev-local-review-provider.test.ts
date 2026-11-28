// Jev (TypeSafe) local-review provider contract tests — request/response
// shape, timeout law, vocabulary isolation, and key hygiene. No network:
// every case injects a stub fetch. Run via scripts/windows/desktop-tests.ps1.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  JEV_LOCAL_REVIEW_MAX_REQUEST_CHARS,
  JEV_REVIEW_QUESTION_ID,
  JevLocalReviewProvider,
  jevLocalReviewBody,
} from './jev-local-review-provider.js';
import {
  JEV_ENDPOINT,
  JEV_MODEL,
  JEV_TIMEOUT_MS,
  TYPESAFE_API_KEY_ENV,
} from './jev-savings-provider.js';
import { SavingsDecisionError } from './savings-decision.js';
import type { LocalReviewDecisionInput } from '../muxboost/local-review-contracts.js';

const KEY = 'sk-live-unit-test-key-local-review';

const INPUT: LocalReviewDecisionInput = {
  request: 'Change the heading in note.md.',
  taskCategory: 'project-task',
  skillId: null,
  projectAttached: true,
  attachmentPresent: false,
  mutationRequested: true,
  mutationCompleted: true,
  mutationDeniedOrFailed: false,
  toolCalls: 3,
  toolFailures: 0,
  outcomeKinds: ['DENIED'],
  verifierStatus: 'PASS',
  verifierIssueCount: 0,
  verifierCodes: [],
  sourceCount: 2,
  citationCount: 1,
  draftBytes: 412,
};

function jevBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: 'jev-1.13.0',
    answers: {
      [JEV_REVIEW_QUESTION_ID]: {
        type: 'choice',
        choice: 'RUN_ECO_REVIEW',
        confidence: 0.9,
        probabilities: { RUN_ECO_REVIEW: 0.9, SKIP_ECO_REVIEW: 0.1 },
      },
    },
    usage: { input_tokens: 210, output_tokens: 12 },
    ...over,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fetchReturning(
  fn: (url: string, init: RequestInit) => Promise<Response> | Response,
): { fetchFn: typeof fetch; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return fn(String(url), init!);
  };
  return { fetchFn, calls };
}

describe('request contract: one bounded Choice POST, official shape', () => {
  it('POSTs state + jev-latest + one eco_review choice question', async () => {
    const { fetchFn, calls } = fetchReturning(() => jsonResponse(jevBody()));
    const provider = new JevLocalReviewProvider({ apiKey: KEY, fetchFn });
    await provider.decide(INPUT);
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.url, JEV_ENDPOINT);
    assert.equal(call.init.method, 'POST');
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers['Authorization'], `Bearer ${KEY}`);
    const body = JSON.parse(String(call.init.body));
    assert.equal(body.model, JEV_MODEL);
    assert.deepEqual(Object.keys(body.questions), [JEV_REVIEW_QUESTION_ID]);
    const q = body.questions[JEV_REVIEW_QUESTION_ID];
    assert.equal(q.type, 'choice');
    assert.deepEqual(Object.keys(q.criteria).sort(), [
      'RUN_ECO_REVIEW',
      'SKIP_ECO_REVIEW',
    ]);
    // Structured Host facts are routed; the draft itself never is.
    assert.ok(body.state.includes('Mutation requested: true'));
    assert.ok(body.state.includes('Verifier status: PASS'));
    assert.ok(body.state.includes('Tool failures: 0'));
    assert.ok(!body.state.includes('The draft text'));
  });
  it('bounds the routed request excerpt tighter than the savings router', () => {
    const body = jevLocalReviewBody({
      ...INPUT,
      request: 'x'.repeat(JEV_LOCAL_REVIEW_MAX_REQUEST_CHARS * 3),
    });
    const requestPart = body.state
      .split('User request:\n')[1]!
      .split('\n\n')[0]!;
    assert.equal(requestPart.length, JEV_LOCAL_REVIEW_MAX_REQUEST_CHARS);
    assert.ok(JEV_LOCAL_REVIEW_MAX_REQUEST_CHARS < 4000);
  });
});

describe('response parsing: decision vocabulary only', () => {
  it('parses decision, confidence, probabilities, model, and usage', async () => {
    const { fetchFn } = fetchReturning(() => jsonResponse(jevBody()));
    const r = await new JevLocalReviewProvider({ apiKey: KEY, fetchFn }).decide(
      INPUT,
    );
    assert.equal(r.decision, 'RUN_ECO_REVIEW');
    assert.equal(r.confidence, 0.9);
    assert.deepEqual(r.probabilities, {
      RUN_ECO_REVIEW: 0.9,
      SKIP_ECO_REVIEW: 0.1,
    });
    assert.equal(r.provider, 'jev');
    assert.equal(r.model, 'jev-1.13.0');
    assert.equal(r.inputTokens, 210);
    assert.equal(r.outputTokens, 12);
    assert.equal(r.fallbackUsed, false);
    assert.ok(r.latencyMs !== null && r.latencyMs >= 0);
  });
  it('accepts SKIP_ECO_REVIEW', async () => {
    const { fetchFn } = fetchReturning(() =>
      jsonResponse(
        jevBody({
          answers: {
            [JEV_REVIEW_QUESTION_ID]: {
              type: 'choice',
              choice: 'SKIP_ECO_REVIEW',
              confidence: 0.95,
            },
          },
        }),
      ),
    );
    const r = await new JevLocalReviewProvider({ apiKey: KEY, fetchFn }).decide(
      INPUT,
    );
    assert.equal(r.decision, 'SKIP_ECO_REVIEW');
    assert.equal(r.confidence, 0.95);
  });
  it('rejects choices outside the review vocabulary', async () => {
    for (const choice of ['EDIT_VERIFY', 'ALL', 'NONE', 'skip', '']) {
      const { fetchFn } = fetchReturning(() =>
        jsonResponse(
          jevBody({
            answers: {
              [JEV_REVIEW_QUESTION_ID]: { type: 'choice', choice },
            },
          }),
        ),
      );
      await assert.rejects(
        new JevLocalReviewProvider({ apiKey: KEY, fetchFn }).decide(INPUT),
        (e: unknown) =>
          e instanceof SavingsDecisionError && e.reason === 'invalid-response',
        choice,
      );
    }
  });
});

describe('failure law: typed errors, caller falls back to RUN', () => {
  it('authentication/payment remain distinct from other HTTP failures', async () => {
    for (const status of [401, 403, 402, 429, 500]) {
      const { fetchFn } = fetchReturning(() =>
        jsonResponse({ error: 'x' }, status),
      );
      await assert.rejects(
        new JevLocalReviewProvider({ apiKey: KEY, fetchFn }).decide(INPUT),
        (e: unknown) =>
          e instanceof SavingsDecisionError && e.reason === (status === 401 || status === 403 ? 'invalid-api-key' : status === 402 ? 'payment-required' : 'http-error'),
      );
    }
  });
  it('transport throw => transport-error', async () => {
    const { fetchFn } = fetchReturning(() =>
      Promise.reject(new Error('ECONNRESET')),
    );
    await assert.rejects(
      new JevLocalReviewProvider({ apiKey: KEY, fetchFn }).decide(INPUT),
      (e: unknown) =>
        e instanceof SavingsDecisionError && e.reason === 'transport-error',
    );
  });
  it('abort inside the budget => timeout', async () => {
    const { fetchFn } = fetchReturning(
      (_url, init) =>
        new Promise<Response>((_res, rej) => {
          init.signal?.addEventListener('abort', () =>
            rej(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );
    const provider = new JevLocalReviewProvider({
      apiKey: KEY,
      fetchFn,
      timeoutMs: 25,
    });
    await assert.rejects(
      provider.decide(INPUT),
      (e: unknown) =>
        e instanceof SavingsDecisionError && e.reason === 'timeout',
    );
  });
  it('malformed bodies => invalid-response', async () => {
    for (const body of [
      { answers: {} },
      { answers: { [JEV_REVIEW_QUESTION_ID]: { type: 'noul' } } },
      { answers: { [JEV_REVIEW_QUESTION_ID]: { type: 'choice' } } },
      [],
    ]) {
      const { fetchFn } = fetchReturning(() => jsonResponse(body));
      await assert.rejects(
        new JevLocalReviewProvider({ apiKey: KEY, fetchFn }).decide(INPUT),
        (e: unknown) =>
          e instanceof SavingsDecisionError && e.reason === 'invalid-response',
        JSON.stringify(body),
      );
    }
  });
  it('missing key refuses before any network call', async () => {
    let called = 0;
    const fetchFn: typeof fetch = async () => {
      called++;
      return jsonResponse(jevBody());
    };
    await assert.rejects(
      new JevLocalReviewProvider({ apiKey: '', fetchFn }).decide(INPUT),
      (e: unknown) =>
        e instanceof SavingsDecisionError && e.reason === 'missing-api-key',
    );
    assert.equal(called, 0);
    assert.equal(JevLocalReviewProvider.fromEnv({}), null);
    assert.equal(
      JevLocalReviewProvider.fromEnv({ [TYPESAFE_API_KEY_ENV]: ' ' }),
      null,
    );
    assert.ok(
      JevLocalReviewProvider.fromEnv({ [TYPESAFE_API_KEY_ENV]: KEY })
        instanceof JevLocalReviewProvider,
    );
  });
  it('one decide() = one HTTP call, no retries', async () => {
    const { fetchFn, calls } = fetchReturning(() => jsonResponse(jevBody()));
    await new JevLocalReviewProvider({ apiKey: KEY, fetchFn }).decide(INPUT);
    assert.equal(calls.length, 1);
    const { fetchFn: ff2, calls: c2 } = fetchReturning(() =>
      Promise.reject(new Error('boom')),
    );
    await assert.rejects(
      new JevLocalReviewProvider({ apiKey: KEY, fetchFn: ff2 }).decide(INPUT),
    );
    assert.equal(c2.length, 1);
  });
  it('default timeout stays inside the documented Jev band', () => {
    assert.equal(JEV_TIMEOUT_MS, 1200);
  });
});
