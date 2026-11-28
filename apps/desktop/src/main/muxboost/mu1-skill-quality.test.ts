import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MuxBoostDeterministicVerifier, draftCitations } from './verifier.js';

// beta.12 MU-1 skill quality: Code Trace and Verify & Review must teach the
// exact acknowledgment contract the deterministic verifier enforces
// (citation or an explicit "not found" / "failed" sentence per tool
// outcome), and that contract must actually verify PASS on held-out
// shapes: positive caller path, import-only path, empty secondary search,
// missing symbol, planted mismatch, tool failure.

const SKILLS = resolve('apps/desktop/assets/skills');

function files(map: Record<string, string>) {
  const hashes = Object.fromEntries(
    Object.entries(map).map(([path, text]) => [
      path,
      createHash('sha256').update(text, 'utf8').digest('hex'),
    ]),
  );
  return {
    hashes,
    readText: async (_projectId: string, path: string) => {
      const text = map[path];
      if (text === undefined) throw Error('missing');
      return { path, text, hash: hashes[path] };
    },
  };
}

describe('MU-1 skill workflow contract (beta.12)', () => {
  it('Code Trace teaches empty/failed-search acknowledgment and stopping', () => {
    const body = readFileSync(resolve(SKILLS, 'code-trace/SKILL.md'), 'utf8');
    assert.match(body, /not found: no additional matches/);
    assert.match(body, /failed: <tool> <exact error>/);
    assert.match(body, /never as an empty result/);
    assert.match(body, /Stop once the required definition/);
    assert.match(body, /No broad extra searches/);
  });
  it('Verify & Review teaches citation plus failed/empty acknowledgment', () => {
    const body = readFileSync(resolve(SKILLS, 'verify-review/SKILL.md'), 'utf8');
    assert.match(body, /not found: <what> returned no matches/);
    assert.match(body, /failed: <tool> <exact error>/);
    assert.match(body, /not the evidence path/);
    assert.match(body, /Distinguish a failed query from an empty result/);
    assert.match(body, /requirement → evidence → verdict/);
    assert.match(body, /acknowledge unavailable evidence/i);
  });
  it('acknowledged empty secondary search verifies PASS (caller path)', async () => {
    const store = files({
      'src/price.ts': 'export function formatPrice(n: number) {\n  return "$" + n;\n}\n',
      'src/cart.ts': 'import { formatPrice } from "./price";\nshow(formatPrice(total));\n',
    });
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Trace the price helper',
      highDraft:
        'Defined in src/price.ts:1. Called from src/cart.ts:2. ' +
        'Secondary search: not found: no additional matches for callers of formatPrice in legacy.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: store.hashes['src/price.ts'] },
        { path: 'src/cart.ts', lineStart: 1, lineEnd: 2, hash: store.hashes['src/cart.ts'] },
      ],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
        { id: 'search-1', operation: 'search_repo', target: 'formatPrice', status: 'OK' },
        {
          id: 'search-2',
          operation: 'search_repo',
          target: 'callers of formatPrice in legacy',
          status: 'NOT_FOUND',
        },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
    });
    assert.deepEqual(result.issues, []);
    assert.equal(result.status, 'PASS');
  });
  it('unacknowledged empty search stays NEEDS_REVISION', async () => {
    const store = files({
      'src/price.ts': 'export function formatPrice(n: number) {\n  return "$" + n;\n}\n',
    });
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Trace the price helper',
      highDraft: 'Defined in src/price.ts:1.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: store.hashes['src/price.ts'] },
      ],
      toolEvents: [
        {
          id: 'search-2',
          operation: 'search_repo',
          target: 'callers of formatPrice in legacy',
          status: 'NOT_FOUND',
        },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
    });
    assert.equal(result.status, 'NEEDS_REVISION');
    assert.ok(result.issues.some((i) => i.code === 'MISSING_TOOL_FAILURE'));
  });
  it('planted mismatch with cited evidence and failed-query acknowledgment passes', async () => {
    const store = files({
      'src/totals.ts':
        'export function total(items: number[]) {\n  let sum = 0;\n  for (const i of items) sum += i;\n  return 7;\n}\n',
    });
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix',
      highDraft:
        'Mismatch: expected 12 but found 7 in src/totals.ts:4. ' +
        'failed: query_json FILTER_FLAG_DENIED, so the queried document is unavailable.',
      sourceRefs: [
        { path: 'src/totals.ts', lineStart: 4, lineEnd: 4, hash: store.hashes['src/totals.ts'] },
      ],
      toolEvents: [
        { id: 'read-1', operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' },
        {
          id: 'query-1',
          operation: 'query_json',
          target: 'config/prices.json',
          status: 'FAILED',
          error: 'FILTER_FLAG_DENIED',
        },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
    });
    assert.deepEqual(result.issues, []);
    assert.equal(result.status, 'PASS');
  });
  it('parses .json citations as .json, never .js', () => {
    const citations = draftCitations('see config/prices.json\nand src/totals.ts:4');
    assert.ok(citations.some((c) => c.path === 'config/prices.json'));
    assert.ok(!citations.some((c) => c.path.endsWith('prices.js')));
    assert.ok(citations.some((c) => c.path === 'src/totals.ts' && c.start === 4));
  });
  it('missing symbol with an explicit not-found sentence passes', async () => {
    const store = files({});
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Trace the missing helper',
      highDraft: 'not found: no additional matches for find_symbol missingHelper. No definition exists.',
      sourceRefs: [],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'missingHelper', status: 'NOT_FOUND' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
    });
    assert.deepEqual(result.issues, []);
    assert.equal(result.status, 'PASS');
  });
});

describe('five built-in MU-1 skills (beta.12.1 protective)', () => {
  it('exactly five skills, unchanged slugs and shared icon/loading', async () => {
    const mod = await import('./local-skills.js');
    assert.equal(mod.LOCAL_SKILLS.length, 5);
    assert.deepEqual(
      mod.LOCAL_SKILLS.map((s) => s.slug),
      ['precision-search', 'code-trace', 'debug-fix', 'minimal-patch', 'verify-review'],
    );
    assert.ok(mod.LOCAL_SKILLS.every((s) => s.builtin === true));
    for (const slug of ['precision-search', 'code-trace', 'debug-fix', 'minimal-patch', 'verify-review']) {
      const body = mod.localSkillBody(slug);
      assert.ok(typeof body === 'string' && body.length > 200);
    }
    assert.equal(mod.localSkillBody('sixth-skill'), null);
  });
});

describe('tool-result normalization (beta.12.1)', () => {
  it('distinguishes results, empty, failure, unsupported, cancelled', async () => {
    const mod = await import('../../muxboost/verification-contracts.js');
    assert.equal(mod.normalizeToolOutcome({ status: 'OK' }, 'p'), 'SUCCESS_WITH_RESULTS');
    assert.equal(mod.normalizeToolOutcome({ status: 'NOT_FOUND' }, 'p'), 'SUCCESS_EMPTY');
    assert.equal(mod.normalizeToolOutcome({ status: 'FAILED', error: 'TIMEOUT' }, 'p'), 'FAILED');
    assert.equal(mod.normalizeToolOutcome({ status: 'DENIED', error: 'READONLY_POLICY' }, 'p'), 'FAILED');
    assert.equal(
      mod.normalizeToolOutcome({ status: 'FAILED', error: 'SKIPPED_UNSUPPORTED_FILE for x' }, 'p'),
      'SKIPPED_UNSUPPORTED',
    );
    assert.equal(
      mod.normalizeToolOutcome({ status: 'FAILED', error: 'FILTER_FLAG_DENIED' }, 'p'),
      'SKIPPED_UNSUPPORTED',
    );
    // An unsupported query is unavailable evidence, never an empty result.
    assert.notEqual(
      mod.normalizeToolOutcome({ status: 'FAILED', error: 'FILTER_FLAG_DENIED' }, 'p'),
      'SUCCESS_EMPTY',
    );
    assert.equal(mod.normalizeToolOutcome({ status: 'CANCELLED' }, 'p'), 'CANCELLED');
    assert.equal(mod.normalizeToolOutcome({ status: 'OK' }, null), 'PROJECT_REQUIRED');
  });
});

describe('Code Trace evidence contract (beta.12.1)', () => {
  it('A: definition + import + caller passes with evidence', async () => {
    const store = files({
      'src/price.ts': 'export function formatPrice(n: number) {\n  return "$" + n;\n}\n',
      'src/cart.ts': 'import { formatPrice } from "./price";\nshow(formatPrice(total));\n',
    });
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Trace formatPrice including its callers',
      highDraft:
        'Defined in src/price.ts:1. Imported by src/cart.ts:1 and called from src/cart.ts:2. ' +
        'Secondary search: not found: no additional matches for callers of formatPrice in legacy.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: store.hashes['src/price.ts'] },
        { path: 'src/cart.ts', lineStart: 1, lineEnd: 2, hash: store.hashes['src/cart.ts'] },
      ],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
        { id: 'search-1', operation: 'search_repo', target: 'formatPrice', status: 'OK' },
        { id: 'search-2', operation: 'search_repo', target: 'callers of formatPrice in legacy', status: 'NOT_FOUND' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.deepEqual(result.issues, []);
    assert.equal(result.status, 'PASS');
  });
  it('B: no-callers passes only when explicitly acknowledged', async () => {
    const store = files({
      'src/price.ts': 'export function formatPrice(n: number) {\n  return "$" + n;\n}\n',
    });
    const verifier = new MuxBoostDeterministicVerifier(store);
    const acknowledged = await verifier.verify({
      userRequest: 'Trace formatPrice including its callers',
      highDraft:
        'Defined in src/price.ts:1. No additional callers found: ' +
        'not found: no additional matches for callers of formatPrice.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: store.hashes['src/price.ts'] },
      ],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
        { id: 'search-1', operation: 'search_repo', target: 'callers of formatPrice', status: 'NOT_FOUND' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(acknowledged.status, 'PASS');
    const silent = await verifier.verify({
      userRequest: 'Trace formatPrice including its callers',
      highDraft: 'Defined in src/price.ts:1.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: store.hashes['src/price.ts'] },
      ],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(silent.status, 'NEEDS_REVISION');
    assert.ok(silent.issues.some((i) => i.code === 'TRACE_EVIDENCE_GAP'));
  });
  it('C: empty secondary search passes only when acknowledged', async () => {
    const store = files({
      'src/price.ts': 'export function formatPrice(n: number) {\n  return "$" + n;\n}\n',
    });
    const verifier = new MuxBoostDeterministicVerifier(store);
    const acknowledged = await verifier.verify({
      userRequest: 'Trace formatPrice',
      highDraft:
        'Defined in src/price.ts:1. ' +
        'not found: no additional matches for legacy callers of formatPrice.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: store.hashes['src/price.ts'] },
      ],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
        { id: 'search-1', operation: 'search_repo', target: 'legacy callers of formatPrice', status: 'NOT_FOUND' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(acknowledged.status, 'PASS');
    // Same empty search, no acknowledgment sentence: the generic
    // unacknowledged-outcome law still applies.
    const silent = await verifier.verify({
      userRequest: 'Trace formatPrice',
      highDraft: 'Defined in src/price.ts:1.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: store.hashes['src/price.ts'] },
      ],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
        { id: 'search-1', operation: 'search_repo', target: 'legacy callers of formatPrice', status: 'NOT_FOUND' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(silent.status, 'NEEDS_REVISION');
  });
  it('D: failed secondary search is unavailable evidence, never empty', async () => {
    const store = files({
      'src/price.ts': 'export function formatPrice(n: number) {\n  return "$" + n;\n}\n',
    });
    const verifier = new MuxBoostDeterministicVerifier(store);
    const stated = await verifier.verify({
      userRequest: 'Trace formatPrice',
      highDraft:
        'Defined in src/price.ts:1. ' +
        'failed: search_repo TIMEOUT, so legacy callers are unavailable — not proven absent.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: store.hashes['src/price.ts'] },
      ],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
        { id: 'search-1', operation: 'search_repo', target: 'legacy callers', status: 'FAILED', error: 'TIMEOUT' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(stated.status, 'PASS');
    // A failure must never ground an "no matches" claim.
    const disguised = await verifier.verify({
      userRequest: 'Trace formatPrice',
      highDraft:
        'Defined in src/price.ts:1. not found: no additional matches for legacy callers. ' +
        'failed: search_repo TIMEOUT.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: store.hashes['src/price.ts'] },
      ],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
        { id: 'search-1', operation: 'search_repo', target: 'legacy callers', status: 'FAILED', error: 'TIMEOUT' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(disguised.status, 'NEEDS_REVISION');
    assert.ok(disguised.issues.some((i) => i.code === 'TRACE_EVIDENCE_GAP'));
  });
  it('E: missing symbol passes only as a truthful not-found', async () => {
    const store = files({});
    const verifier = new MuxBoostDeterministicVerifier(store);
    const truthful = await verifier.verify({
      userRequest: 'Trace the missing helper',
      highDraft: 'not found: no additional matches for find_symbol missingHelper. No definition exists.',
      sourceRefs: [],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'missingHelper', status: 'NOT_FOUND' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(truthful.status, 'PASS');
    const fabricated = await verifier.verify({
      userRequest: 'Trace the missing helper',
      highDraft: 'Defined in src/missing.ts:1. No additional callers found.',
      sourceRefs: [],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'missingHelper', status: 'NOT_FOUND' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(fabricated.status, 'NEEDS_REVISION');
  });
  it('WINDOWS REGRESSION: omitted caller evidence no longer false-PASSes', async () => {
    // Installed beta.12 shape: definition cited, wrong-tool failures
    // acknowledged, but "no additional matches for legacy directory
    // callers" asserted without ever searching. Must be NEEDS_REVISION.
    const store = files({
      'src/price.ts': 'export function formatPrice(n: number) {\n  return "$" + n;\n}\n',
      'src/cart.ts': 'import { formatPrice } from "./price";\nshow(formatPrice(total));\n',
    });
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Trace the price helper including its callers',
      highDraft:
        'Defined in src/price.ts:1-3. failed: query_sqlite SQLITE_ERROR, failed: query_json FILTER_FLAG_DENIED. ' +
        'No additional matches for legacy directory callers.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: store.hashes['src/price.ts'] },
      ],
      toolEvents: [
        { id: 'find-1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
        { id: 'q1', operation: 'query_sqlite', target: 'legacy', status: 'FAILED', error: 'SQLITE_ERROR' },
        { id: 'q2', operation: 'query_json', target: 'legacy', status: 'FAILED', error: 'FILTER_FLAG_DENIED' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(result.status, 'NEEDS_REVISION');
    assert.ok(result.issues.some((i) => i.code === 'TRACE_EVIDENCE_GAP'));
  });
});

describe('Verify & Review evidence contract (beta.12.1)', () => {
  const totals = {
    'src/totals.ts':
      'export function total(items: number[]) {\n  let sum = 0;\n  for (const i of items) sum += i;\n  return 7;\n}\n',
  };
  it('A: planted numeric mismatch with full evidence passes the REVIEW', async () => {
    const store = files(totals);
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix: for inputs [5,7], total must return exactly 12.',
      highDraft:
        'Requirement checked: for inputs [5,7], total must return exactly 12. ' +
        'Evidence: read src/totals.ts:4. Finding: mismatch, expected 12 but found 7 in src/totals.ts:4. ' +
        'failed: query_json FILTER_FLAG_DENIED, so the queried document is unavailable. Final status: fail.',
      sourceRefs: [
        { path: 'src/totals.ts', lineStart: 4, lineEnd: 4, hash: store.hashes['src/totals.ts'] },
      ],
      toolEvents: [
        { id: 'read-1', operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' },
        { id: 'query-1', operation: 'query_json', target: 'config/prices.json', status: 'FAILED', error: 'FILTER_FLAG_DENIED' },
      ],
      explicitRequirements: [
        { id: 'req-total', description: 'total must return exactly 12', check: 'mention', alternatives: ['12'] },
      ],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.deepEqual(result.issues, []);
    assert.equal(result.status, 'PASS');
  });
  it('B: omitted requirement fails the REVIEW', async () => {
    const store = files(totals);
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix',
      highDraft:
        'Requirement checked: totals helper. Evidence: read src/totals.ts:4. ' +
        'Finding: code looks fine. Final status: pass.',
      sourceRefs: [
        { path: 'src/totals.ts', lineStart: 4, lineEnd: 4, hash: store.hashes['src/totals.ts'] },
      ],
      toolEvents: [
        { id: 'read-1', operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' },
      ],
      explicitRequirements: [
        { id: 'req-total', description: 'total must return exactly 12', check: 'mention', alternatives: ['exactly 12'] },
      ],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.equal(result.status, 'NEEDS_REVISION');
    assert.ok(result.issues.some((i) => i.code === 'MISSING_EXPLICIT_REQUIREMENT'));
  });
  it('C: acknowledged empty query passes', async () => {
    const store = files(totals);
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix',
      highDraft:
        'Requirement checked: totals helper. Evidence: read src/totals.ts:4. ' +
        'not found: config/prices.json query returned no matches. Finding: no related config. Final status: pass.',
      sourceRefs: [
        { path: 'src/totals.ts', lineStart: 4, lineEnd: 4, hash: store.hashes['src/totals.ts'] },
      ],
      toolEvents: [
        { id: 'read-1', operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' },
        { id: 'query-1', operation: 'query_json', target: 'config/prices.json', status: 'NOT_FOUND' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.equal(result.status, 'PASS');
  });
  it('D: acknowledged failed query passes as unavailable evidence', async () => {
    const store = files(totals);
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix',
      highDraft:
        'Requirement checked: totals helper. Evidence: read src/totals.ts:4. ' +
        'failed: query_json FILTER_FLAG_DENIED, so the queried document is unavailable. ' +
        'Finding: unresolved pending that document. Final status: fail.',
      sourceRefs: [
        { path: 'src/totals.ts', lineStart: 4, lineEnd: 4, hash: store.hashes['src/totals.ts'] },
      ],
      toolEvents: [
        { id: 'read-1', operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' },
        { id: 'query-1', operation: 'query_json', target: 'config/prices.json', status: 'FAILED', error: 'FILTER_FLAG_DENIED' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.equal(result.status, 'PASS');
  });
  it('E: unacknowledged tool failure fails the REVIEW', async () => {
    const store = files(totals);
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix',
      highDraft:
        'Requirement checked: totals helper. Evidence: read src/totals.ts:4. Finding: pass. Final status: pass.',
      sourceRefs: [
        { path: 'src/totals.ts', lineStart: 4, lineEnd: 4, hash: store.hashes['src/totals.ts'] },
      ],
      toolEvents: [
        { id: 'read-1', operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' },
        { id: 'query-1', operation: 'query_json', target: 'config/prices.json', status: 'FAILED', error: 'FILTER_FLAG_DENIED' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.equal(result.status, 'NEEDS_REVISION');
    assert.ok(result.issues.some((i) => i.code === 'MISSING_TOOL_FAILURE'));
  });
  it('F: grounded no-issue review passes', async () => {
    const store = files({
      'src/totals.ts':
        'export function total(items: number[]) {\n  let sum = 0;\n  for (const i of items) sum += i;\n  return sum;\n}\n',
    });
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix',
      highDraft:
        'Requirement checked: totals helper. Evidence: read src/totals.ts:1-5. ' +
        'Finding: correct, accumulation matches expected behavior in src/totals.ts:2-4. Final status: pass.',
      sourceRefs: [
        { path: 'src/totals.ts', lineStart: 1, lineEnd: 5, hash: store.hashes['src/totals.ts'] },
      ],
      toolEvents: [
        { id: 'read-1', operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.deepEqual(result.issues, []);
    assert.equal(result.status, 'PASS');
  });
  it('G: contradicted failure fails the REVIEW', async () => {
    const store = files(totals);
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix',
      highDraft:
        'Requirement checked: totals helper. All tests passed successfully. Final status: pass.',
      sourceRefs: [
        { path: 'src/totals.ts', lineStart: 4, lineEnd: 4, hash: store.hashes['src/totals.ts'] },
      ],
      toolEvents: [
        { id: 'test-1', operation: 'run_tests', target: 'totals', status: 'FAILED', error: 'ASSERT_MISMATCH' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.equal(result.status, 'NEEDS_REVISION');
    assert.ok(result.issues.some((i) => i.code === 'TOOL_RESULT_CONTRADICTION'));
  });
  it('H: denied tool acknowledged as unavailable passes', async () => {
    const store = files(totals);
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix',
      highDraft:
        'Requirement checked: totals helper. Evidence: read src/totals.ts:4. ' +
        'failed: query_yaml ACCESS_DENIED, so that document is unavailable. ' +
        'Finding: unresolved pending that document. Final status: fail.',
      sourceRefs: [
        { path: 'src/totals.ts', lineStart: 4, lineEnd: 4, hash: store.hashes['src/totals.ts'] },
      ],
      toolEvents: [
        { id: 'read-1', operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' },
        { id: 'query-1', operation: 'query_yaml', target: 'config/prices.yaml', status: 'DENIED', error: 'ACCESS_DENIED' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.equal(result.status, 'PASS');
  });
  it('cited-but-unread file fails the REVIEW', async () => {
    // Installed beta.12 shape: src/totals.ts never read, mismatch never
    // proved, yet paths named. Must be NEEDS_REVISION, never silent PASS.
    const store = files(totals);
    const verifier = new MuxBoostDeterministicVerifier(store);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix: for inputs [5,7], total must return exactly 12.',
      highDraft:
        'Requirement checked. Evidence: config/prices.json and src/totals.ts. ' +
        'failed: query_json FILTER_FLAG_DENIED, so the queried document is unavailable. ' +
        'Finding: unresolved. Final status: fail.',
      sourceRefs: [],
      toolEvents: [
        { id: 'query-1', operation: 'query_json', target: 'config/prices.json', status: 'FAILED', error: 'FILTER_FLAG_DENIED' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.equal(result.status, 'NEEDS_REVISION');
    assert.ok(
      result.issues.some((i) => i.code === 'UNSUPPORTED_FILE_CLAIM' || i.code === 'REVIEW_EVIDENCE_GAP'),
    );
  });
});
