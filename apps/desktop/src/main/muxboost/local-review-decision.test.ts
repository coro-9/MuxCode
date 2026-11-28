// Local review gate law tests — resolver fallbacks, structured-input
// assembly, preference validation, and the verifyHighDraft integration.
// No network and no model: providers are stubs, verify/complete are
// injected. Run via scripts/windows/desktop-tests.ps1.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOCAL_REVIEW_MIN_CONFIDENCE,
  localReviewInput,
  resolveLocalReviewDecision,
} from './local-review-decision.js';
import { localCompute } from './compute.js';
import { verifyHighDraft } from './reviewer.js';
import { SavingsDecisionError } from '../savings-decision.js';
import type {
  LocalReviewDecisionProvider,
  LocalReviewDecisionResult,
} from '../../muxboost/local-review-contracts.js';
import type { VerificationResult } from '../../muxboost/verification-contracts.js';

function result(
  decision: 'SKIP_ECO_REVIEW' | 'RUN_ECO_REVIEW',
  over: Partial<LocalReviewDecisionResult> = {},
): LocalReviewDecisionResult {
  return {
    decision,
    confidence: 0.9,
    provider: 'stub',
    model: 'stub-1',
    latencyMs: 5,
    inputTokens: 10,
    outputTokens: 2,
    fallbackUsed: false,
    fallbackReason: null,
    ...over,
  };
}

function providerReturning(
  value: LocalReviewDecisionResult | (() => Promise<LocalReviewDecisionResult>),
  calls: { n: number } = { n: 0 },
): LocalReviewDecisionProvider {
  return {
    id: 'stub',
    decide: async () => {
      calls.n++;
      return typeof value === 'function' ? value() : value;
    },
  };
}

const INPUT = localReviewInput({
  request: 'Read hello.txt exactly.',
  taskCategory: 'project-task',
  skillId: null,
  projectAttached: true,
  attachmentPresent: false,
  toolEvents: [
    { id: '1', operation: 'read_file_range', status: 'OK' },
    { id: '2', operation: 'read_file_range', status: 'FAILED', error: 'READ_RANGE_TOO_LARGE' },
    { id: '3', operation: 'search_repo', status: 'FAILED', error: 'disk gone' },
    { id: '4', operation: 'apply_patch', status: 'DENIED' },
  ],
  mutationRequested: true,
  mutationCompleted: false,
  mutationDeniedOrFailed: true,
  verifierStatus: 'NEEDS_REVISION',
  verifierIssues: [{ code: 'OVERSTATED_SUCCESS' }, { code: 'OVERSTATED_SUCCESS' }],
  sourceCount: 1,
  citationCount: 0,
  draft: 'Done.',
});

describe('resolveLocalReviewDecision: gate law', () => {
  it('Eco OFF => no provider call, null record', async () => {
    const calls = { n: 0 };
    const out = await resolveLocalReviewDecision({
      ecoEnabled: false,
      provider: providerReturning(result('SKIP_ECO_REVIEW'), calls),
      input: INPUT,
    });
    assert.equal(out, null);
    assert.equal(calls.n, 0);
  });
  it('missing provider => RUN fallback missing-api-key', async () => {
    const out = await resolveLocalReviewDecision({
      ecoEnabled: true,
      provider: null,
      input: INPUT,
    });
    assert.equal(out?.decision, 'RUN_ECO_REVIEW');
    assert.equal(out?.fallbackUsed, true);
    assert.equal(out?.fallbackReason, 'missing-api-key');
    assert.equal(out?.provider, 'none');
  });
  it('valid high-confidence SKIP passes through', async () => {
    const out = await resolveLocalReviewDecision({
      ecoEnabled: true,
      provider: providerReturning(result('SKIP_ECO_REVIEW', { confidence: 0.9 })),
      input: INPUT,
    });
    assert.equal(out?.decision, 'SKIP_ECO_REVIEW');
    assert.equal(out?.fallbackUsed, false);
  });
  it('valid high-confidence RUN passes through', async () => {
    const out = await resolveLocalReviewDecision({
      ecoEnabled: true,
      provider: providerReturning(result('RUN_ECO_REVIEW', { confidence: 0.75 })),
      input: INPUT,
    });
    assert.equal(out?.decision, 'RUN_ECO_REVIEW');
    assert.equal(out?.fallbackUsed, false);
  });
  it('low confidence => safe RUN fallback', async () => {
    for (const confidence of [0, LOCAL_REVIEW_MIN_CONFIDENCE - 0.01, null]) {
      const out = await resolveLocalReviewDecision({
        ecoEnabled: true,
        provider: providerReturning(result('SKIP_ECO_REVIEW', { confidence })),
        input: INPUT,
      });
      assert.equal(out?.decision, 'RUN_ECO_REVIEW');
      assert.equal(out?.fallbackReason, 'low-confidence');
    }
  });
  it('confidence exactly at the threshold is honored', async () => {
    const out = await resolveLocalReviewDecision({
      ecoEnabled: true,
      provider: providerReturning(
        result('SKIP_ECO_REVIEW', { confidence: LOCAL_REVIEW_MIN_CONFIDENCE }),
      ),
      input: INPUT,
    });
    assert.equal(out?.decision, 'SKIP_ECO_REVIEW');
  });
  it('typed provider errors map to their RUN fallback reasons', async () => {
    for (const reason of ['timeout', 'http-error', 'transport-error', 'invalid-response'] as const) {
      const out = await resolveLocalReviewDecision({
        ecoEnabled: true,
        provider: providerReturning(async () => {
          throw new SavingsDecisionError(reason);
        }),
        input: INPUT,
      });
      assert.equal(out?.decision, 'RUN_ECO_REVIEW');
      assert.equal(out?.fallbackReason, reason, reason);
    }
  });
  it('non-typed provider throw => provider-error RUN fallback', async () => {
    const out = await resolveLocalReviewDecision({
      ecoEnabled: true,
      provider: providerReturning(async () => {
        throw new Error('kaboom');
      }),
      input: INPUT,
    });
    assert.equal(out?.decision, 'RUN_ECO_REVIEW');
    assert.equal(out?.fallbackReason, 'provider-error');
  });
  it('decision outside the vocabulary => invalid-response RUN fallback', async () => {
    const bogus = result('RUN_ECO_REVIEW') as unknown as Record<string, unknown>;
    bogus.decision = 'EDIT_VERIFY';
    const out = await resolveLocalReviewDecision({
      ecoEnabled: true,
      provider: providerReturning(bogus as unknown as LocalReviewDecisionResult),
      input: INPUT,
    });
    assert.equal(out?.decision, 'RUN_ECO_REVIEW');
    assert.equal(out?.fallbackReason, 'invalid-response');
  });
  it('provider-reported fallback is always normalized to RUN', async () => {
    const out = await resolveLocalReviewDecision({
      ecoEnabled: true,
      provider: providerReturning(
        result('SKIP_ECO_REVIEW', {
          fallbackUsed: true,
          fallbackReason: 'timeout',
          confidence: 0.99,
        }),
      ),
      input: INPUT,
    });
    assert.equal(out?.decision, 'RUN_ECO_REVIEW');
    assert.equal(out?.fallbackUsed, true);
    assert.equal(out?.fallbackReason, 'timeout');
  });
});

describe('localReviewInput: structured Host facts only', () => {
  it('counts true failures, not correctable-input or policy outcomes', () => {
    // INPUT tool events: OK, READ_RANGE_TOO_LARGE (correctable), real
    // failure, DENIED. Only the real failure counts toward toolFailures.
    assert.equal(INPUT.toolCalls, 4);
    assert.equal(INPUT.toolFailures, 1);
  });
  it('bounds and dedupes outcome kinds and verifier codes', () => {
    assert.ok(INPUT.outcomeKinds.length <= 4);
    assert.deepEqual(INPUT.verifierCodes, ['OVERSTATED_SUCCESS']);
  });
  it('carries bounded request text and byte counts, never the draft', () => {
    assert.equal(INPUT.request, 'Read hello.txt exactly.');
    assert.equal(INPUT.draftBytes, Buffer.byteLength('Done.'));
    assert.ok(!JSON.stringify(INPUT).includes('Done.'));
  });
});

describe('localCompute: gate preference validation', () => {
  it('defaults gate to always and preserves explicit choices', () => {
    const d = localCompute(undefined);
    assert.equal(d.ecoReviewer.gate, 'always');
    const legacy = localCompute({
      high: { gpu: true },
      ecoReviewer: { enabled: true, gpu: false },
    });
    assert.equal(legacy.ecoReviewer.gate, 'always');
    const gated = localCompute({
      high: { gpu: false },
      ecoReviewer: { enabled: true, gpu: false, gate: 'jev' },
    });
    assert.equal(gated.ecoReviewer.gate, 'jev');
  });
  it('rejects unknown gate values and unknown keys', () => {
    assert.throws(() =>
      localCompute({
        high: { gpu: false },
        ecoReviewer: { enabled: true, gpu: false, gate: 'nope' },
      }),
    );
    assert.throws(() =>
      localCompute({
        high: { gpu: false },
        ecoReviewer: { enabled: true, gpu: false, surprise: 1 },
      }),
    );
  });
});

describe('verifyHighDraft integration: gate between verifier and critic', () => {
  const pass: VerificationResult = {
    status: 'PASS',
    issues: [],
    checksPassed: 2,
    durationMs: 1,
  };
  const input = (over: Record<string, unknown> = {}) => ({
    userRequest: 'Read hello.txt exactly.',
    highDraft: 'hello.txt contains: hi',
    sourceRefs: [],
    toolEvents: [],
    explicitRequirements: [],
    projectId: 'p',
    conversationId: 'c',
    evidence: 'read_file_range hello.txt => hi',
    ecoEnabled: true,
    ecoGpu: false,
    highGpu: false,
    ...over,
  });
  const verifyOk = async () => pass;
  const criticOk = async (id: string) =>
    id === 'eco' ? '{"status":"NO_ADDITIONAL_ISSUES","issues":[]}' : 'revised';

  it('SKIP decision => critic never invoked, status SKIPPED, decision recorded', async () => {
    const completed: string[] = [];
    const verified: number[] = [];
    const out = await verifyHighDraft(
      {
        ...input(),
        reviewDecision: async () => result('SKIP_ECO_REVIEW', { confidence: 0.9 }),
      },
      async () => {
        verified.push(1);
        return pass;
      },
      async (id: string) => {
        completed.push(id);
        return criticOk(id);
      },
      new AbortController().signal,
    );
    assert.equal(out.details.critic.status, 'SKIPPED');
    assert.ok(out.details.critic.diagnostic?.includes('local review decision'));
    assert.equal(out.details.reviewDecision?.decision, 'SKIP_ECO_REVIEW');
    assert.deepEqual(completed, []); // no Eco call, no revision call
    assert.equal(verified.length, 1); // initial verify only; no revision => no re-verify
    assert.equal(out.answer, 'hello.txt contains: hi');
  });
  it('RUN decision => exactly one Eco critic invocation', async () => {
    const completed: string[] = [];
    const out = await verifyHighDraft(
      {
        ...input(),
        reviewDecision: async () => result('RUN_ECO_REVIEW', { confidence: 0.9 }),
      },
      verifyOk,
      async (id: string) => {
        completed.push(id);
        return criticOk(id);
      },
      new AbortController().signal,
    );
    assert.deepEqual(completed, ['eco']);
    assert.equal(out.details.critic.status, 'NO_ADDITIONAL_ISSUES');
    assert.equal(out.details.reviewDecision?.decision, 'RUN_ECO_REVIEW');
  });
  it('gate throw fails safe: the critic still runs', async () => {
    const completed: string[] = [];
    const out = await verifyHighDraft(
      {
        ...input(),
        reviewDecision: async () => {
          throw new Error('gate exploded');
        },
      },
      verifyOk,
      async (id: string) => {
        completed.push(id);
        return criticOk(id);
      },
      new AbortController().signal,
    );
    assert.deepEqual(completed, ['eco']);
    assert.equal(out.details.reviewDecision, undefined);
  });
  it('Eco OFF => the gate callback is never consulted', async () => {
    let consulted = 0;
    const out = await verifyHighDraft(
      {
        ...input({ ecoEnabled: false }),
        reviewDecision: async () => {
          consulted++;
          return result('SKIP_ECO_REVIEW');
        },
      },
      verifyOk,
      async (id: string) => {
        throw new Error(`unexpected model call: ${id}`);
      },
      new AbortController().signal,
    );
    assert.equal(consulted, 0);
    assert.equal(out.details.critic.status, 'OFF');
    assert.equal(out.details.reviewDecision, undefined);
  });
  it('no gate wired => Always behavior is unchanged', async () => {
    const completed: string[] = [];
    const out = await verifyHighDraft(
      input(),
      verifyOk,
      async (id: string) => {
        completed.push(id);
        return criticOk(id);
      },
      new AbortController().signal,
    );
    assert.deepEqual(completed, ['eco']);
    assert.equal(out.details.reviewDecision, undefined);
  });
});
