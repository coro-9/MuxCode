import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Ajv } from 'ajv';
import {
  ECO_REVIEW_SCHEMA, REVIEW_ISSUES, critiqueHighDraft, parseEcoReview, verifyHighDraft,
  type ReviewInput,
} from './reviewer.js';
import type { VerificationResult } from '../../muxboost/verification-contracts.js';

// Literal, nonprivate completions retained from the bounded real Eco schema probe.
// These fixtures replay outputs; this test suite does not perform inference.
const contradictory = '{"status":"NO_ADDITIONAL_ISSUES","issues":[{"type":"POSSIBLE_OVERCLAIM","message":"The draft contains a vague request that does not specify the exact edit to be applied."}]}';
const noIssues = '{"status":"NO_ADDITIONAL_ISSUES","issues":[]}';
const issue = { type: 'POSSIBLE_SOURCE_MISMATCH', message: 'Check the supplied source range.' };
const pass: VerificationResult = { status: 'PASS', issues: [], checksPassed: 1, durationMs: 0 };
const input = (): ReviewInput => ({
  enabled: true,
  request: 'Explain in one short English sentence why an editor should check a file hash before applying an edit.',
  draft: "To ensure the file's integrity hasn't been altered before the edit.",
  evidence: '', sources: [], ecoGpu: true, highGpu: true, deterministic: pass,
});
const validate = new Ajv({ strict: true, allErrors: true }).compile(ECO_REVIEW_SCHEMA);
const validationErrors = () => JSON.stringify(validate.errors);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('Eco review generation schema and retained semantic boundaries', { concurrency: false }, () => {
  it('accepts both truthful statuses, all advisory categories and the four-issue boundary', () => {
    assert.equal(validate(JSON.parse(noIssues)), true, validationErrors());
    for (const type of REVIEW_ISSUES) {
      const value = { status: 'ADVISORY_ISSUES', issues: [{ ...issue, type }] };
      assert.equal(validate(value), true, validationErrors());
      assert.equal(parseEcoReview(value, []).issues[0].type, type);
    }
    assert.equal(validate({ status: 'ADVISORY_ISSUES', issues: Array.from({ length: 4 }, () => issue) }), true, validationErrors());
  });

  it('rejects contradictory status/count pairs in generation, including the real failing output', () => {
    for (const value of [JSON.parse(contradictory), { status: 'ADVISORY_ISSUES', issues: [] }]) {
      assert.equal(validate(value), false, JSON.stringify(value));
      assert.throws(() => parseEcoReview(value, []), /CRITIC_SCHEMA_INVALID/);
    }
  });

  it('keeps the closed object, issue bound, issue type and source index type constraints', () => {
    const invalid = [
      {}, { status: 'NO_ADDITIONAL_ISSUES' }, { issues: [] },
      { status: 'UNKNOWN', issues: [] }, { status: 'NO_ADDITIONAL_ISSUES', issues: [], tools: [] },
      { status: 'ADVISORY_ISSUES', issues: Array.from({ length: 5 }, () => issue) },
      { status: 'ADVISORY_ISSUES', issues: [{ ...issue, type: 'UNKNOWN' }] },
      { status: 'ADVISORY_ISSUES', issues: [{ type: issue.type }] },
      { status: 'ADVISORY_ISSUES', issues: [{ ...issue, message: 42 }] },
      { status: 'ADVISORY_ISSUES', issues: [{ ...issue, approval: true }] },
      { status: 'ADVISORY_ISSUES', issues: [{ ...issue, sourceRef: -1 }] },
      { status: 'ADVISORY_ISSUES', issues: [{ ...issue, sourceRef: 0.5 }] },
    ];
    for (const value of invalid) assert.equal(validate(value), false, JSON.stringify(value));
  });

  it('retains semantic source ownership beyond what a static generation schema can know', () => {
    const value = { status: 'ADVISORY_ISSUES', issues: [{ ...issue, sourceRef: 0 }] };
    assert.equal(validate(value), true, validationErrors());
    assert.throws(() => parseEcoReview(value, []), /CRITIC_SCHEMA_INVALID/);
    const sources = [{ path: 'calc.py', lineStart: 1, lineEnd: 2, hash: 'synthetic-hash' }];
    assert.equal(parseEcoReview(value, sources).issues[0].sourceRef, 0);
    assert.throws(() => parseEcoReview({ status: 'ADVISORY_ISSUES', issues: [{ ...issue, sourceRef: 1 }] }, sources), /CRITIC_SCHEMA_INVALID/);
  });

  it('replays the real baseline as SKIPPED and the schema-variant result as valid at the critic boundary', async () => {
    for (const [raw, expected] of [[contradictory, 'SKIPPED'], [noIssues, 'NO_ADDITIONAL_ISSUES']]) {
      let calls = 0;
      const result = await critiqueHighDraft(input(), async (id, gpu, messages, schema, signal) => {
        calls++; assert.equal(id, 'eco'); assert.equal(gpu, true); assert.equal(signal.aborted, false);
        assert.equal(schema, ECO_REVIEW_SCHEMA);
        const request = JSON.parse(messages[1].content!);
        assert.equal(request.request, input().request); assert.equal(request.draft, input().draft);
        assert.deepEqual(request.sources, []);
        return raw;
      }, new AbortController().signal);
      assert.equal(calls, 1); assert.equal(result.status, expected); assert.deepEqual(result.issues, []);
      if (expected === 'SKIPPED') assert.equal(result.failureKind, 'malformed');
    }
  });

  it('passes a valid advisory result through the unchanged parser without granting any authority', async () => {
    const result = await critiqueHighDraft(input(), async () => JSON.stringify({ status: 'ADVISORY_ISSUES', issues: [issue] }), new AbortController().signal);
    assert.equal(result.status, 'ADVISORY_ISSUES'); assert.deepEqual(result.issues, [issue]);
  });

  it('retains malformed, oversized and absent-source rejection without retry', async () => {
    for (const raw of ['{', 'x'.repeat(5001), JSON.stringify({ status: 'ADVISORY_ISSUES', issues: [{ ...issue, sourceRef: 0 }] })]) {
      let calls = 0;
      const result = await critiqueHighDraft(input(), async () => { calls++; return raw; }, new AbortController().signal);
      assert.equal(result.status, 'SKIPPED'); assert.equal(result.failureKind, 'malformed'); assert.equal(calls, 1);
    }
  });

  it('pre-abort prevents the completion call', async () => {
    const ctl = new AbortController(); ctl.abort(); let calls = 0;
    await assert.rejects(critiqueHighDraft(input(), async () => { calls++; return noIssues; }, ctl.signal), { name: 'AbortError' });
    assert.equal(calls, 0);
  });

  it('Stop rejects a pending critic, fences its late completion and permits a fresh independent critique', async () => {
    const ctl = new AbortController(), late = deferred<string>(); let childSignal: AbortSignal | undefined;
    const pending = critiqueHighDraft(input(), async (_id, _gpu, _messages, _schema, signal) => { childSignal = signal; return late.promise; }, ctl.signal);
    const rejected = assert.rejects(pending, { name: 'AbortError' });
    ctl.abort(); await rejected; assert.equal(childSignal?.aborted, true);
    const fresh = await critiqueHighDraft(input(), async () => noIssues, new AbortController().signal);
    late.resolve(JSON.stringify({ status: 'ADVISORY_ISSUES', issues: [issue] }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fresh.status, 'NO_ADDITIONAL_ISSUES'); assert.deepEqual(fresh.issues, []);
    await assert.rejects(pending, { name: 'AbortError' });
  });

  it('keeps the 30-second timeout and suppresses a late answer after timeout', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const late = deferred<string>(); let signal: AbortSignal | undefined;
    try {
      const pending = critiqueHighDraft(input(), async (_id, _gpu, _messages, _schema, sig) => { signal = sig; return late.promise; }, new AbortController().signal);
      t.mock.timers.tick(30000);
      const result = await pending;
      assert.equal(signal?.aborted, true); assert.equal(result.status, 'SKIPPED'); assert.equal(result.failureKind, 'timeout');
      late.resolve(noIssues); await new Promise(resolve => setImmediate(resolve));
      assert.equal(result.status, 'SKIPPED'); assert.deepEqual(result.issues, []);
    } finally { t.mock.timers.reset(); }
  });

  it('keeps High as the answer owner and never clears a deterministic failure using Eco no-issues', async () => {
    const initial: VerificationResult = { status: 'NEEDS_REVISION', checksPassed: 0, durationMs: 0,
      issues: [{ code: 'UNVERIFIABLE_ASSERTION', severity: 'warning', message: 'Required evidence is absent.' }] };
    const calls: string[] = [], verified: string[] = [];
    const draft = input().draft;
    const result = await verifyHighDraft({
      userRequest: input().request, highDraft: draft, sourceRefs: [], toolEvents: [], explicitRequirements: [],
      projectId: 'synthetic', conversationId: 'synthetic', evidence: '', ecoEnabled: true, ecoGpu: true, highGpu: true,
    }, async request => { verified.push(request.highDraft); return initial; }, async id => {
      calls.push(id); if (id === 'eco') return noIssues; throw Error('SYNTHETIC_HIGH_UNAVAILABLE');
    }, new AbortController().signal);
    assert.deepEqual(calls, ['eco', 'high']); assert.deepEqual(verified, [draft, draft]);
    assert.equal(result.answer, draft); assert.equal(result.details.revised, false);
    assert.equal(result.details.critic.status, 'NO_ADDITIONAL_ISSUES');
    assert.equal(result.details.final.status, 'NEEDS_REVISION'); assert.deepEqual(result.details.final.issues, initial.issues);
  });
});
