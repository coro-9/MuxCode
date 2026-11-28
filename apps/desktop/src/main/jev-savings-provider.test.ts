// Jev (TypeSafe) savings provider contract tests — JV-03..JV-06 provider
// leg, request/response shape, timeout law, and key hygiene. No network:
// every case injects a stub fetch. Run via scripts/windows/desktop-tests.ps1.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  JEV_ENDPOINT,
  JEV_MAX_REQUEST_CHARS,
  JEV_MODEL,
  JEV_TIMEOUT_MS,
  JevSavingsProvider,
  TYPESAFE_API_KEY_ENV,
  jevRequestBody,
} from './jev-savings-provider.js';
import { SavingsDecisionError } from './savings-decision.js';

const KEY = 'sk-live-unit-test-key-9f8e7d6c';

function jevBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: 'jev-1.13.0',
    answers: {
      capability_bundle: {
        type: 'choice',
        choice: 'EDIT_VERIFY',
        confidence: 0.86,
        probabilities: { EDIT_VERIFY: 0.8, EDIT: 0.1, ALL: 0.1 },
      },
    },
    usage: { input_tokens: 312, output_tokens: 41 },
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

const INPUT = {
  userRequest: 'Change the heading in note.md and run the tests.',
  projectAttached: true,
  ecoAvailable: true,
};

describe('request contract: one bounded Choice POST, official shape', () => {
  it('POSTs state + jev-latest + one choice question with a Bearer header', async () => {
    const { fetchFn, calls } = fetchReturning(() => jsonResponse(jevBody()));
    const provider = new JevSavingsProvider({ apiKey: KEY, fetchFn });
    await provider.decide(INPUT);
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.url, JEV_ENDPOINT);
    assert.equal(call.init.method, 'POST');
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers['Authorization'], `Bearer ${KEY}`);
    assert.equal(headers['Content-Type'], 'application/json');
    const body = JSON.parse(String(call.init.body));
    assert.equal(body.model, JEV_MODEL);
    assert.equal(Object.keys(body.questions).length, 1);
    const q = body.questions['capability_bundle'];
    assert.equal(q.type, 'choice');
    assert.equal(Object.keys(q.criteria).length, 8);
    assert.ok(String(body.state).includes('User request:\nChange the heading in note.md'));
  });
  it('bounds the routed request text', () => {
    const body = jevRequestBody({
      userRequest: 'x'.repeat(JEV_MAX_REQUEST_CHARS * 3),
      projectAttached: true,
      ecoAvailable: true,
    });
    const requestPart = body.state.split('User request:\n')[1]!.split('\n\n')[0]!;
    assert.equal(requestPart.length, JEV_MAX_REQUEST_CHARS);
  });
});

describe('response parsing: official answer shape -> result', () => {
  it('parses choice, confidence, probabilities, model, and usage', async () => {
    const { fetchFn } = fetchReturning(() => jsonResponse(jevBody()));
    const provider = new JevSavingsProvider({ apiKey: KEY, fetchFn });
    const r = await provider.decide(INPUT);
    assert.equal(r.bundle, 'EDIT_VERIFY');
    assert.equal(r.confidence, 0.86);
    assert.deepEqual(r.probabilities, { EDIT_VERIFY: 0.8, EDIT: 0.1, ALL: 0.1 });
    assert.equal(r.provider, 'jev');
    assert.equal(r.model, 'jev-1.13.0');
    assert.equal(r.inputTokens, 312);
    assert.equal(r.outputTokens, 41);
    assert.equal(r.fallbackUsed, false);
    assert.equal(r.fallbackReason, null);
    assert.ok(r.latencyMs !== null && r.latencyMs >= 0);
  });
  it('tolerates absent optional fields honestly', async () => {
    const { fetchFn } = fetchReturning(() =>
      jsonResponse({
        model: 'jev-1.13.0',
        answers: { capability_bundle: { type: 'choice', choice: 'READ' } },
      }),
    );
    const provider = new JevSavingsProvider({ apiKey: KEY, fetchFn });
    const r = await provider.decide(INPUT);
    assert.equal(r.bundle, 'READ');
    assert.equal(r.confidence, null);
    assert.equal(r.probabilities, undefined);
    assert.equal(r.inputTokens, null);
    assert.equal(r.outputTokens, null);
  });
});

describe('failure law: typed SavingsDecisionError per shape', () => {
  it('JV-05 authentication/payment remain distinct from other HTTP failures', async () => {
    for (const status of [401, 403, 402, 422, 429, 500, 529]) {
      const { fetchFn } = fetchReturning(() => jsonResponse({ error: 'x' }, status));
      const provider = new JevSavingsProvider({ apiKey: KEY, fetchFn });
      await assert.rejects(
        provider.decide(INPUT),
        (e: unknown) => e instanceof SavingsDecisionError && e.reason === (status === 401 || status === 403 ? 'invalid-api-key' : status === 402 ? 'payment-required' : 'http-error'),
      );
    }
  });
  it('transport throw => transport-error', async () => {
    const { fetchFn } = fetchReturning(() => Promise.reject(new Error('ECONNRESET')));
    const provider = new JevSavingsProvider({ apiKey: KEY, fetchFn });
    await assert.rejects(
      provider.decide(INPUT),
      (e: unknown) => e instanceof SavingsDecisionError && e.reason === 'transport-error',
    );
  });
  it('JV-04 abort inside the budget => timeout', async () => {
    const { fetchFn } = fetchReturning(
      (_url, init) =>
        new Promise<Response>((_res, rej) => {
          init.signal?.addEventListener('abort', () =>
            rej(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );
    const provider = new JevSavingsProvider({ apiKey: KEY, fetchFn, timeoutMs: 25 });
    await assert.rejects(
      provider.decide(INPUT),
      (e: unknown) => e instanceof SavingsDecisionError && e.reason === 'timeout',
    );
  });
  it('JV-06 malformed bodies => invalid-response', async () => {
    const cases: unknown[] = [
      'not json at all',
      { answers: {} },
      { answers: { capability_bundle: { type: 'noul', noul: 0.5 } } },
      { answers: { capability_bundle: { type: 'choice', choice: 'BOGUS' } } },
      { answers: { capability_bundle: { type: 'choice', choice: 7 } } },
      [],
      'null',
    ];
    for (const body of cases) {
      const { fetchFn } = fetchReturning(() => jsonResponse(body));
      const provider = new JevSavingsProvider({ apiKey: KEY, fetchFn });
      await assert.rejects(
        provider.decide(INPUT),
        (e: unknown) => e instanceof SavingsDecisionError && e.reason === 'invalid-response',
        JSON.stringify(body),
      );
    }
    // A response that is not JSON at all.
    const fetchFn: typeof fetch = async () =>
      new Response('<html>oops</html>', { status: 200 });
    await assert.rejects(
      new JevSavingsProvider({ apiKey: KEY, fetchFn }).decide(INPUT),
      (e: unknown) => e instanceof SavingsDecisionError && e.reason === 'invalid-response',
    );
  });
  it('JV-03 missing key refuses before any network call', async () => {
    let called = 0;
    const fetchFn: typeof fetch = async () => {
      called++;
      return jsonResponse(jevBody());
    };
    await assert.rejects(
      new JevSavingsProvider({ apiKey: '', fetchFn }).decide(INPUT),
      (e: unknown) => e instanceof SavingsDecisionError && e.reason === 'missing-api-key',
    );
    assert.equal(called, 0);
    assert.equal(JevSavingsProvider.fromEnv({}), null);
    assert.equal(JevSavingsProvider.fromEnv({ [TYPESAFE_API_KEY_ENV]: '  ' }), null);
    const fromEnv = JevSavingsProvider.fromEnv({ [TYPESAFE_API_KEY_ENV]: KEY });
    assert.ok(fromEnv instanceof JevSavingsProvider);
  });
});

describe('timeout budget and single-call discipline', () => {
  it('default timeout is the documented 1200 ms bound', () => {
    assert.equal(JEV_TIMEOUT_MS, 1200);
    assert.ok(JEV_TIMEOUT_MS >= 1000 && JEV_TIMEOUT_MS <= 1500);
  });
  it('one decide() = one HTTP call, no retries', async () => {
    const { fetchFn, calls } = fetchReturning(() => jsonResponse(jevBody()));
    await new JevSavingsProvider({ apiKey: KEY, fetchFn }).decide(INPUT);
    assert.equal(calls.length, 1);
    const { fetchFn: ff2, calls: c2 } = fetchReturning(() =>
      Promise.reject(new Error('boom')),
    );
    await assert.rejects(
      new JevSavingsProvider({ apiKey: KEY, fetchFn: ff2 }).decide(INPUT),
    );
    assert.equal(c2.length, 1);
  });
});
