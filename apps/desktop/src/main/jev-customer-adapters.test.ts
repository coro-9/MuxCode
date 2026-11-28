// CORE-004: five source-established decision contracts, synthetic credentials,
// fixture HTTP only. No environment, vault, model runtime or network access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JevSavingsProvider, jevAskChoice, jevRequestBody, type JevProviderOptions, type JevCredentialExecutor } from './jev-savings-provider.js';
import { JevLocalReviewProvider } from './jev-local-review-provider.js';
import { JevLocalAmplificationProvider } from './jev-local-amplification-provider.js';
import { JevLocalDeliberationProvider } from './jev-local-deliberation-provider.js';
import { MuxBotCoordinatorPort } from './muxbot/coordinator-port.js';
import { SavingsDecisionError, resolveAdaptiveEcoCapabilities } from './savings-decision.js';
import { resolveLocalReviewDecision } from './muxboost/local-review-decision.js';
import { amplificationInput, resolveAmplificationDecision } from './muxboost/local-amplification-policy.js';
import { resolveDeliberation, deliberationRecommendation } from './muxboost/local-deliberation-policy.js';
import { readFileSync } from 'node:fs';
import type { LocalReviewDecisionInput } from '../muxboost/local-review-contracts.js';
import type { DeliberationQuestion, DeliberationDecision } from '../muxboost/local-deliberation-contracts.js';

const FAKE_KEY = 'synthetic-customer-key-core004-never-real';
test('CORE004 deterministic candidate fallback never claims a Jev recommendation', () => {
  const fallback = deliberationRecommendation({ choice: 'USE_MU1_CANDIDATE', fallbackUsed: true });
  assert.match(fallback, /^Deterministic Host fallback recommendation:/);
  assert.doesNotMatch(fallback, /Jev/);
  assert.match(deliberationRecommendation({ choice: 'USE_ECO_CANDIDATE', fallbackUsed: false }), /^Jev recommendation:/);
  const flow = readFileSync('apps/desktop/src/main/muxboost/deliberate-flow.ts', 'utf8');
  assert.match(flow, /deliberationRecommendation\(d2\)/);
  assert.doesNotMatch(flow, /the Jev recommendation|`Jev recommendation:/);
});
const savings = { userRequest: 'Read the synthetic fixture.', projectAttached: true, ecoAvailable: true };
const review: LocalReviewDecisionInput = {
  request: 'Read the synthetic fixture.', taskCategory: 'project-task', skillId: null,
  projectAttached: true, attachmentPresent: false, mutationRequested: false,
  mutationCompleted: false, mutationDeniedOrFailed: false, toolCalls: 1,
  toolFailures: 0, outcomeKinds: [], verifierStatus: 'PASS', verifierIssueCount: 0,
  verifierCodes: [], sourceCount: 1, citationCount: 1, draftBytes: 20,
};
const amplification = amplificationInput('Read the fixture', ['fixture.ts'], false);
const deliberation: DeliberationQuestion = {
  kind: 'STEP_PROGRESS', facts: {} as never, available: ['STOP', 'REPLAN_ONCE'],
};
const surfaces = [
  { question: 'capability_bundle', choice: 'READ', invoke: (o: JevProviderOptions, s: AbortSignal) => new JevSavingsProvider(o).decide(savings, s) },
  { question: 'eco_review', choice: 'RUN_ECO_REVIEW', invoke: (o: JevProviderOptions, s: AbortSignal) => new JevLocalReviewProvider(o).decide(review, s) },
  { question: 'local_amplification', choice: 'CODE_READ_SOLO', invoke: (o: JevProviderOptions, s: AbortSignal) => new JevLocalAmplificationProvider(o).decide(amplification, s) },
  { question: 'local_deliberation', choice: 'STOP', invoke: (o: JevProviderOptions, s: AbortSignal) => new JevLocalDeliberationProvider(o).choose(deliberation, s) },
  { question: 'muxbot_choice', choice: 'office-fixture', invoke: (o: JevProviderOptions, s: AbortSignal) => new MuxBotCoordinatorPort(o).choose({ objective: 'Fixture routing', question: 'Choose an office', options: [{ id: 'office-fixture', label: 'Fixture', description: 'Synthetic option' }] }, s) },
];
const answer = (question: string, choice: string) => new Response(JSON.stringify({
  model: 'jev-1.13.0', answers: { [question]: { type: 'choice', choice, confidence: 0.9 } },
}), { status: 200 });
const reason = (expected: string) => (error: unknown) => error instanceof SavingsDecisionError && error.reason === expected && !String(error).includes(FAKE_KEY);

for (const surface of surfaces) {
  test(`${surface.question}: customer lease supplies one request and stays private`, async () => {
    const controller = new AbortController();
    let leases = 0, calls = 0;
    const withCredential: JevCredentialExecutor = async (signal, work) => {
      leases++;
      assert.equal(signal, controller.signal);
      return work(FAKE_KEY, controller.signal);
    };
    const fetchFn: typeof fetch = async (_url, init) => {
      calls++;
      assert.equal((init?.headers as Record<string, string>).Authorization === `Bearer ${FAKE_KEY}`, true);
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(Object.keys(body.questions), [surface.question]);
      assert.equal(JSON.stringify(body).includes(FAKE_KEY), false);
      return answer(surface.question, surface.choice);
    };
    const result = await surface.invoke({ withCredential, fetchFn }, controller.signal);
    assert.equal(leases, 1);
    assert.equal(calls, 1);
    assert.equal(JSON.stringify(result).includes(FAKE_KEY), false);
  });

  test(`${surface.question}: missing/revoked lease cannot reach transport`, async () => {
    let calls = 0;
    for (const failure of ['missing-api-key', 'credential-revoked'] as const) {
      const withCredential: JevCredentialExecutor = async () => { throw new SavingsDecisionError(failure); };
      await assert.rejects(surface.invoke({ withCredential, fetchFn: async () => { calls++; return answer(surface.question, surface.choice); } }, new AbortController().signal), reason(failure));
    }
    assert.equal(calls, 0);
  });

  test(`${surface.question}: invalid key/payment/transport remain distinct and redacted`, async () => {
    for (const [status, failure] of [[401, 'invalid-api-key'], [403, 'invalid-api-key'], [402, 'payment-required'], [500, 'http-error']] as const) {
      await assert.rejects(surface.invoke({ apiKey: FAKE_KEY, fetchFn: async () => new Response(FAKE_KEY, { status }) }, new AbortController().signal), reason(failure));
    }
    await assert.rejects(surface.invoke({ apiKey: FAKE_KEY, fetchFn: async () => { throw Error(`request failed ${FAKE_KEY}`); } }, new AbortController().signal), reason('transport-error'));
  });

  test(`${surface.question}: Stop rejects a transport that ignores cancellation`, async () => {
    const controller = new AbortController();
    let finish!: (r: Response) => void;
    const operation = surface.invoke({ apiKey: FAKE_KEY, fetchFn: () => new Promise(resolve => { finish = resolve; }) }, controller.signal);
    controller.abort();
    await assert.rejects(operation, reason('cancelled'));
    finish(answer(surface.question, surface.choice));
  });
}

test('malformed customer keys refuse locally without claiming authentication', async () => {
  let calls = 0;
  for (const apiKey of ['bad\nkey', 'bad key', 'x'.repeat(8193)]) {
    await assert.rejects(new JevSavingsProvider({ apiKey, fetchFn: async () => { calls++; return answer('capability_bundle', 'READ'); } }).decide(savings), reason('malformed-api-key'));
  }
  assert.equal(calls, 0);
});

test('deadline includes response body and never accepts a late body', async () => {
  let finish!: (v: unknown) => void;
  const provider = new JevSavingsProvider({ apiKey: FAKE_KEY, timeoutMs: 10, fetchFn: async () => ({ ok: true, json: () => new Promise(resolve => { finish = resolve; }) }) as Response });
  await assert.rejects(provider.decide(savings), reason('timeout'));
  finish({ answers: { capability_bundle: { type: 'choice', choice: 'READ' } } });
});

test('deadline rejects a transport that ignores abort entirely', async () => {
  await assert.rejects(new JevSavingsProvider({ apiKey: FAKE_KEY, timeoutMs: 10, fetchFn: () => new Promise(() => {}) }).decide(savings), reason('timeout'));
});

test('provider response cannot echo secrets through model or probability labels', async () => {
  const result = await new JevSavingsProvider({ apiKey: FAKE_KEY, fetchFn: async () => new Response(JSON.stringify({
    model: `jev-${FAKE_KEY}`, answers: { capability_bundle: { type: 'choice', choice: 'READ', confidence: 0.9, probabilities: { [FAKE_KEY]: 1 } } },
  })) }).decide(savings);
  assert.equal(JSON.stringify(result).includes(FAKE_KEY), false);
  assert.equal(result.probabilities, undefined);
});

test('shared transport refuses a response from a different decision vocabulary', async () => {
  await assert.rejects(jevAskChoice({ apiKey: FAKE_KEY, fetchFn: async () => answer('capability_bundle', 'RUN_ECO_REVIEW') }, jevRequestBody(savings), 'capability_bundle'), reason('invalid-response'));
});

test('missing/rejected/payment fallback preserves local behavior and exact failure state', async () => {
  for (const failure of ['missing-api-key', 'invalid-api-key', 'payment-required', 'timeout', 'credential-revoked'] as const) {
    const withCredential: JevCredentialExecutor = async () => { throw new SavingsDecisionError(failure); };
    const s = await resolveAdaptiveEcoCapabilities({ ecoEnabled: true, adaptiveEnabled: true, input: { initialRequest: 'Fixture' }, provider: new JevSavingsProvider({ withCredential }) });
    assert.equal(s.decision?.bundle, 'ALL'); assert.equal(s.decision?.fallbackUsed, true); assert.equal(s.decision?.fallbackReason, failure);
    const r = await resolveLocalReviewDecision({ ecoEnabled: true, input: review, provider: new JevLocalReviewProvider({ withCredential }) });
    assert.equal(r?.decision, 'RUN_ECO_REVIEW'); assert.equal(r?.fallbackUsed, true); assert.equal(r?.fallbackReason, failure);
    const a = await resolveAmplificationDecision(new JevLocalAmplificationProvider({ withCredential }), amplification, new AbortController().signal, () => true);
    assert.equal(a.fallbackUsed, true); assert.equal(a.reasonCode, `JEV_${failure.replaceAll('-', '_').toUpperCase()}`); assert.equal(a.ecoConsultBudget, 0);
    const d: DeliberationDecision<'STOP'> = await resolveDeliberation<'STOP'>(new JevLocalDeliberationProvider({ withCredential }), deliberation, 'STOP', new AbortController().signal, () => true);
    assert.equal(d.choice, 'STOP'); assert.equal(d.fallbackUsed, true); assert.equal(d.reasonCode, `JEV_${failure.replaceAll('-', '_').toUpperCase()}`);
  }
});

test('adapter instances never serialize key material or credential executor state', () => {
  for (const provider of [new JevSavingsProvider({ apiKey: FAKE_KEY }), new JevLocalReviewProvider({ apiKey: FAKE_KEY }), new JevLocalAmplificationProvider({ apiKey: FAKE_KEY }), new JevLocalDeliberationProvider({ apiKey: FAKE_KEY }), new MuxBotCoordinatorPort({ apiKey: FAKE_KEY })]) {
    assert.equal(JSON.stringify(provider).includes(FAKE_KEY), false);
    assert.equal(JSON.stringify({ ...provider }).includes(FAKE_KEY), false);
  }
});

test('MAIN cancellation without a caller signal cannot become a successful fallback receipt', async () => {
  const withCredential: JevCredentialExecutor = async () => { throw new SavingsDecisionError('cancelled'); };
  await assert.rejects(resolveAdaptiveEcoCapabilities({ ecoEnabled: true, adaptiveEnabled: true, input: { initialRequest: 'Fixture' }, provider: new JevSavingsProvider({ withCredential }) }), reason('cancelled'));
  await assert.rejects(resolveLocalReviewDecision({ ecoEnabled: true, input: review, provider: new JevLocalReviewProvider({ withCredential }) }), reason('cancelled'));
});
