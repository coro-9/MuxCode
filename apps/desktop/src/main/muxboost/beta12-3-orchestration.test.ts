// beta.12.3 orchestration regression: tool-event materiality (Code Trace)
// and safe read-range normalization / correctable input (Verify & Review).
// The deterministic verifier is unchanged in strength: material failures
// still demand acknowledgment; only redundant post-sufficiency noise and
// mechanically correctable input stop being false friction.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MuxBoostDeterministicVerifier } from './verifier.js';
import { RepoTools, CorrectableInputError } from './tools.js';
import { ToolLoop } from './tool-loop.js';
import { normalizeToolOutcome } from '../../muxboost/verification-contracts.js';
import {
  TOOL_NOT_APPLICABLE_TO_SKILL,
  EVIDENCE_ALREADY_SUFFICIENT,
  evidenceRepairRequest,
  isCorrectableInputError,
  scopeTokens,
  secondaryScopes,
  toolEventMateriality,
  traceSufficiency,
} from './skill-tools.js';

function store(files: Record<string, string>) {
  const hashes: Record<string, string> = {};
  for (const [p, t] of Object.entries(files))
    hashes[p] = createHash('sha256').update(t, 'utf8').digest('hex');
  return {
    hashes,
    readText: async (_projectId: string, path: string) => {
      const text = files[path];
      if (text === undefined) throw Error('missing');
      return { path, text, hash: hashes[path] };
    },
  };
}

function scriptedRuntime(queue: unknown[]) {
  return {
    async complete() {
      const next = queue.shift();
      if (next === undefined)
        return { choices: [{ message: { content: '{"tool":"answer","arguments":{}}' }, finish_reason: 'stop' }] };
      return { choices: [{ message: { content: JSON.stringify(next) }, finish_reason: 'stop' }] };
    },
  };
}

async function projectWith(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'mux-b123-'));
  for (const [p, text] of Object.entries(files)) {
    const parent = p.split('/').slice(0, -1).join('/');
    if (parent) await mkdir(join(dir, parent), { recursive: true });
    await writeFile(join(dir, p), text);
  }
  const tools = new RepoTools({} as never, async () => dir);
  (tools as { list: unknown }).list = async () => ({
    files: Object.keys(files),
    truncated: false,
  });
  return { dir, tools, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

const LINES = (n: number, tag = 'line') =>
  Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join('\n');

describe('tool outcome taxonomy (beta.12.3)', () => {
  it('distinguishes correctable input and policy rejection from failures', () => {
    assert.equal(
      normalizeToolOutcome({ status: 'FAILED', error: 'READ_RANGE_TOO_LARGE: {}' }, 'p'),
      'CORRECTABLE_INPUT',
    );
    assert.equal(
      normalizeToolOutcome({ status: 'FAILED', error: 'INVALID_INTEGER' }, 'p'),
      'CORRECTABLE_INPUT',
    );
    assert.equal(
      normalizeToolOutcome({ status: 'FAILED', error: 'TOOL_NOT_APPLICABLE_TO_SKILL' }, 'p'),
      'POLICY_REJECTED',
    );
    assert.equal(
      normalizeToolOutcome({ status: 'FAILED', error: 'EVIDENCE_ALREADY_SUFFICIENT' }, 'p'),
      'POLICY_REJECTED',
    );
    // True execution failures stay FAILED.
    assert.equal(normalizeToolOutcome({ status: 'FAILED', error: 'ENOENT' }, 'p'), 'FAILED');
    assert.equal(normalizeToolOutcome({ status: 'FAILED', error: 'TIMEOUT' }, 'p'), 'FAILED');
  });
  it('isCorrectableInputError only matches typed corrections', () => {
    assert.ok(isCorrectableInputError('READ_RANGE_TOO_LARGE: {}'));
    assert.ok(isCorrectableInputError('INVALID_READ_RANGE: {}'));
    assert.ok(isCorrectableInputError('INVALID_INTEGER'));
    assert.ok(!isCorrectableInputError('ENOENT'));
    assert.ok(!isCorrectableInputError('FILTER_FLAG_DENIED'));
    assert.ok(!isCorrectableInputError('SKIPPED_UNSUPPORTED_FILE: x.png'));
    assert.ok(!isCorrectableInputError(undefined));
  });
});

describe('read-range normalization (beta.12.3)', () => {
  it('clamps an oversized end to EOF when the resulting span fits 120 lines', async () => {
    const { tools, cleanup } = await projectWith({ 'src/totals.ts': LINES(73) });
    try {
      const r = await tools.read('p', 'src/totals.ts', 1, 1000);
      assert.equal(r.lineStart, 1);
      assert.equal(r.lineEnd, 73);
      assert.ok(r.text.includes('73: line 73'));
      assert.equal(r.truncated, false);
    } finally {
      await cleanup();
    }
  });
  it('returns typed READ_RANGE_TOO_LARGE with a suggested window for >120 on a longer file', async () => {
    const { tools, cleanup } = await projectWith({ 'src/big.ts': LINES(200) });
    try {
      await assert.rejects(
        tools.read('p', 'src/big.ts', 1, 1000),
        (error: unknown) => {
          assert.ok(error instanceof CorrectableInputError);
          const e = error as CorrectableInputError;
          assert.equal(e.code, 'READ_RANGE_TOO_LARGE');
          assert.equal(e.correction.requestedStart, 1);
          assert.equal(e.correction.requestedEnd, 1000);
          assert.equal(e.correction.maxLines, 120);
          assert.equal(e.correction.actualLineCount, 200);
          assert.equal(e.correction.suggestedStart, 1);
          assert.equal(e.correction.suggestedEnd, 120);
          return true;
        },
      );
      // The 120-line law itself is never relaxed.
      const ok = await tools.read('p', 'src/big.ts', 1, 120);
      assert.equal(ok.lineEnd, 120);
      await assert.rejects(tools.read('p', 'src/big.ts', 1, 121), CorrectableInputError);
    } finally {
      await cleanup();
    }
  });
  it('returns typed INVALID_READ_RANGE metadata for bad ranges and clamps end inside EOF', async () => {
    const { tools, cleanup } = await projectWith({ 'src/mid.ts': LINES(50) });
    try {
      await assert.rejects(tools.read('p', 'src/mid.ts', 10, 5), (e: unknown) => {
        assert.ok(e instanceof CorrectableInputError);
        assert.equal((e as CorrectableInputError).code, 'INVALID_READ_RANGE');
        return true;
      });
      await assert.rejects(tools.read('p', 'src/mid.ts', 60, 80), (e: unknown) => {
        assert.equal((e as CorrectableInputError).code, 'INVALID_READ_RANGE');
        const c = (e as CorrectableInputError).correction;
        assert.equal(c.actualLineCount, 50);
        assert.equal(c.suggestedEnd, 50);
        return true;
      });
      // start inside file, end past EOF, short tail: clamps and reads.
      const tail = await tools.read('p', 'src/mid.ts', 45, 200);
      assert.equal(tail.lineEnd, 50);
    } finally {
      await cleanup();
    }
  });
  it('keeps the binary/unsupported guard before range checks', async () => {
    const { tools, cleanup } = await projectWith({ 'img/logo.png': 'not really png' });
    try {
      await assert.rejects(tools.read('p', 'img/logo.png', 1, 10), /SKIPPED_UNSUPPORTED_FILE/);
    } finally {
      await cleanup();
    }
  });
});

describe('tool event materiality (beta.12.3)', () => {
  const all = [
    { operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
    { operation: 'read_file_range', target: 'src/price.ts', status: 'OK' },
    { operation: 'search_repo', target: 'formatPrice', status: 'OK' },
    { operation: 'read_file_range', target: 'legacy/readme.txt', status: 'OK' },
  ];
  it('classifies a covered post-sufficiency probe as REDUNDANT', () => {
    const probe = { operation: 'find_symbol', target: 'formatPrice in legacy', status: 'NOT_FOUND' };
    assert.equal(
      toolEventMateriality(probe, [...all, probe], 'code-trace', 3, 'Trace formatPrice including its callers'),
      'REDUNDANT',
    );
  });
  it('keeps a failed required caller search REQUIRED_EVIDENCE', () => {
    const probe = { operation: 'search_repo', target: 'formatPrice', status: 'FAILED', error: 'TIMEOUT' };
    assert.equal(
      toolEventMateriality(probe, [...all.slice(0, 2), probe], 'code-trace', 1, 'Trace formatPrice including its callers'),
      'REQUIRED_EVIDENCE',
    );
  });
  it('marks policy rejections and uncovered supporting probes', () => {
    const policy = { operation: 'query_json', target: 'x', status: 'FAILED', error: TOOL_NOT_APPLICABLE_TO_SKILL };
    assert.equal(toolEventMateriality(policy, [policy], 'code-trace', 0), 'POLICY_REJECTED');
    const novel = { operation: 'search_repo', target: 'unrelated area', status: 'FAILED', error: 'TIMEOUT' };
    assert.equal(
      toolEventMateriality(novel, [...all, novel], 'code-trace', 2, 'Trace formatPrice'),
      'SUPPORTING_EVIDENCE',
    );
    // Non-trace skills keep the conservative default.
    assert.equal(
      toolEventMateriality(novel, [novel], 'verify-review', 2, 'Review it'),
      'SUPPORTING_EVIDENCE',
    );
  });
  it('extracts scope tokens and named secondary scopes', () => {
    assert.deepEqual([...scopeTokens('legacy/readme.txt')].sort(), ['legacy', 'readme']);
    assert.ok(scopeTokens('formatPrice in legacy').has('legacy'));
    assert.ok(!scopeTokens('the directory').size);
    assert.deepEqual(secondaryScopes('check the legacy directory for any use'), ['legacy']);
    assert.deepEqual(secondaryScopes('trace callers in src/price.ts'), []);
  });
});

describe('trace evidence sufficiency gate (beta.12.3)', () => {
  it('completes only when every requested dimension has an outcome', () => {
    const gate = traceSufficiency(
      'Trace formatPrice defined in src/price.ts, find callers, check the legacy directory for any use',
      ['src/price.ts', 'src/cart.ts', 'legacy/readme.txt'],
    );
    assert.equal(gate.done(), false);
    gate.observe('find_symbol', { query: 'formatPrice' });
    gate.observe('read_file_range', { path: 'src/price.ts', lineStart: 1, lineEnd: 3 });
    gate.observe('search_repo', { query: 'formatPrice' });
    assert.equal(gate.done(), false); // legacy scope still uncovered
    gate.observe('read_file_range', { path: 'legacy/readme.txt', lineStart: 1, lineEnd: 2 });
    assert.equal(gate.done(), true);
    assert.equal(gate.covered('formatPrice in legacy'), true);
    assert.equal(gate.covered('formatPrice in experimental'), false);
  });
});

describe('Code Trace materiality verifier cases (beta.12.3)', () => {
  const price = 'export function formatPrice(n: number) {\n  return "$" + n;\n}\n';
  const cart = 'import { formatPrice } from "./price";\nshow(formatPrice(total));\n';
  const readme = 'No code references live here.\n';
  const baseEvents = () => [
    { id: 'e1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' as const },
    { id: 'e2', operation: 'read_file_range', target: 'src/price.ts', status: 'OK' as const },
    { id: 'e3', operation: 'search_repo', target: 'formatPrice', status: 'OK' as const },
    { id: 'e5', operation: 'read_file_range', target: 'legacy/readme.txt', status: 'OK' as const },
  ];
  const baseRefs = (s: ReturnType<typeof store>) => [
    { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: s.hashes['src/price.ts'] },
    { path: 'src/cart.ts', lineStart: 1, lineEnd: 2, hash: s.hashes['src/cart.ts'] },
    { path: 'legacy/readme.txt', lineStart: 1, lineEnd: 1, hash: s.hashes['legacy/readme.txt'] },
  ];
  it('A: complete evidence + redundant NOT_FOUND probe omitted from answer -> PASS', async () => {
    const s = store({ 'src/price.ts': price, 'src/cart.ts': cart, 'legacy/readme.txt': readme });
    const verifier = new MuxBoostDeterministicVerifier(s);
    const result = await verifier.verify({
      userRequest: 'Trace formatPrice including its callers',
      highDraft:
        'Definition: src/price.ts:1-3 defines formatPrice. Called from src/cart.ts:2. ' +
        'Caller search completed with one hit; the legacy directory was read and contains no references.',
      sourceRefs: baseRefs(s),
      toolEvents: [
        ...baseEvents(),
        { id: 'e4', operation: 'find_symbol', target: 'formatPrice in legacy', status: 'NOT_FOUND' as const },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.deepEqual(result.issues, []);
    assert.equal(result.status, 'PASS');
  });
  it('B: failed required caller search omitted from answer -> NEEDS_REVISION', async () => {
    const s = store({ 'src/price.ts': price });
    const verifier = new MuxBoostDeterministicVerifier(s);
    const result = await verifier.verify({
      userRequest: 'Trace formatPrice including its callers',
      highDraft: 'Defined in src/price.ts:1-3.',
      sourceRefs: [{ path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: s.hashes['src/price.ts'] }],
      toolEvents: [
        { id: 'e1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' as const },
        { id: 'e3', operation: 'search_repo', target: 'formatPrice', status: 'FAILED' as const, error: 'SEARCH_TIMEOUT' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(result.status, 'NEEDS_REVISION');
    assert.ok(result.issues.some((i) => i.code === 'MISSING_TOOL_FAILURE'));
  });
  it('C: required empty caller search explicitly acknowledged -> PASS', async () => {
    const s = store({ 'src/price.ts': price });
    const verifier = new MuxBoostDeterministicVerifier(s);
    const result = await verifier.verify({
      userRequest: 'Trace formatPrice including its callers',
      highDraft:
        'Defined in src/price.ts:1-3. Callers: none found — ' +
        'not found: no additional matches for callers of formatPrice.',
      sourceRefs: [{ path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: s.hashes['src/price.ts'] }],
      toolEvents: [
        { id: 'e1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' as const },
        { id: 'e3', operation: 'search_repo', target: 'callers of formatPrice', status: 'NOT_FOUND' as const },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(result.status, 'PASS');
  });
  it('C2: required empty probe acknowledged by scoped paraphrase (installed-run shape) -> PASS', async () => {
    const s = store({ 'src/price.ts': price, 'src/cart.ts': cart });
    const verifier = new MuxBoostDeterministicVerifier(s);
    // Mirrors the installed beta.12.3 acceptance turn: the requested legacy
    // caller probe executed and returned empty; the answer acknowledged the
    // empty outcome by naming the scope ("legacy directories") rather than
    // the literal query string "formatPrice in legacy".
    const result = await verifier.verify({
      userRequest:
        'Trace formatPrice: prove its definition, import, and caller. Check the legacy directory once for additional callers.',
      highDraft:
        'Definition: src/price.ts:1-3 defines formatPrice. Import at src/cart.ts:1. ' +
        'Called from src/cart.ts:2. Legacy directory check: no additional callers ' +
        'found in legacy directories.',
      sourceRefs: [
        { path: 'src/price.ts', lineStart: 1, lineEnd: 3, hash: s.hashes['src/price.ts'] },
        { path: 'src/cart.ts', lineStart: 1, lineEnd: 2, hash: s.hashes['src/cart.ts'] },
      ],
      toolEvents: [
        { id: 'e1', operation: 'find_symbol', target: 'formatPrice', status: 'OK' as const },
        { id: 'e2', operation: 'read_file_range', target: 'src/price.ts', status: 'OK' as const },
        { id: 'e3', operation: 'find_import', target: 'formatPrice', status: 'OK' as const },
        { id: 'e4', operation: 'search_repo', target: 'formatPrice', status: 'OK' as const },
        { id: 'e5', operation: 'find_symbol', target: 'formatPrice in legacy', status: 'NOT_FOUND' as const },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(result.status, 'PASS');
  });
  it('D: redundant probe exemption cannot ground a fabricated citation -> NEEDS_REVISION', async () => {
    const s = store({ 'src/price.ts': price, 'src/cart.ts': cart, 'legacy/readme.txt': readme });
    const verifier = new MuxBoostDeterministicVerifier(s);
    const result = await verifier.verify({
      userRequest: 'Trace formatPrice including its callers',
      highDraft:
        'Definition: src/price.ts:1-3. Called from src/cart.ts:2. ' +
        'The redundant probe shows formatPrice is also defined in legacy/impl.ts:5.',
      sourceRefs: baseRefs(s),
      toolEvents: [
        ...baseEvents(),
        { id: 'e4', operation: 'find_symbol', target: 'formatPrice in legacy', status: 'FAILED' as const, error: 'SYMBOL_INDEX_TIMEOUT' },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'code-trace',
    });
    assert.equal(result.status, 'NEEDS_REVISION');
    assert.ok(result.issues.some((i) => i.code === 'NONEXISTENT_SOURCE' || i.code === 'UNSUPPORTED_FILE_CLAIM'));
    assert.ok(!result.issues.some((i) => i.code === 'MISSING_TOOL_FAILURE'));
  });
});

describe('evidence repair classification (beta.12.3)', () => {
  it('correctable attempt keeps the material-read gap open and marked', () => {
    const gaps = evidenceRepairRequest(
      'verify-review',
      'Review the totals fix in src/totals.ts',
      [],
      [
        {
          operation: 'read_file_range',
          target: 'src/totals.ts',
          status: 'FAILED',
          error: 'READ_RANGE_TOO_LARGE: {"suggestedEnd":73}',
        },
      ],
      ['src/totals.ts', 'config/prices.json'],
    );
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].kind, 'material-read');
    assert.equal(gaps[0].correctable, true);
  });
  it('terminal failure suppresses the gap; a successful read covers it', () => {
    const terminal = evidenceRepairRequest(
      'verify-review',
      'Review the totals fix in src/totals.ts',
      [],
      [{ operation: 'read_file_range', target: 'src/totals.ts', status: 'FAILED', error: 'ENOENT' }],
      ['src/totals.ts'],
    );
    assert.equal(terminal.length, 0);
    const covered = evidenceRepairRequest(
      'verify-review',
      'Review the totals fix in src/totals.ts',
      [],
      [{ operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' }],
      ['src/totals.ts'],
    );
    assert.equal(covered.length, 0);
  });
});

describe('Verify & Review normalization cases (beta.12.3)', () => {
  it('A: oversized read on a <=120-line material file clamps to EOF inside the loop', async () => {
    const { tools, cleanup } = await projectWith({ 'src/totals.ts': LINES(73) });
    try {
      const runtime = scriptedRuntime([
        { tool: 'read_file_range', arguments: { path: 'src/totals.ts', lineStart: 1, lineEnd: 1000 } },
        { tool: 'answer', arguments: {} },
      ]);
      const loop = new ToolLoop(runtime as never, tools as never);
      const flow = await loop.highAgentRead(
        false, 'p', 'Review the totals fix in src/totals.ts', new AbortController().signal,
        undefined, null, null, 'verify-review',
      );
      const read = flow.sources.find((s) => s.path === 'src/totals.ts');
      assert.ok(read);
      assert.equal(read!.lineEnd, 73);
      // No failure accounting at all: the clamped read simply executed.
      assert.ok(!flow.steps.some((s) => (s as { status?: string }).status === 'FAILED'));
    } finally {
      await cleanup();
    }
  });
  it('B: >120 material file auto-corrects inside bounded repair via a search-hit hint', async () => {
    const { tools, cleanup } = await projectWith({ 'src/big.ts': LINES(200) });
    try {
      const priorSteps = [
        {
          intent: { tool: 'search_repo', arguments: { query: 'needle' } },
          result: { matches: [{ path: 'src/big.ts', range: { start: { line: 150 } } }] },
        },
      ];
      const loop = new ToolLoop(scriptedRuntime([]) as never, tools as never);
      const repair = await loop.repairRead({
        gpu: false,
        projectId: 'p',
        skillId: 'verify-review',
        task: 'Review the totals fix in src/big.ts',
        gaps: [
          {
            kind: 'material-read',
            detail: 'Read the material file src/big.ts.',
            tryTools: ['read_file_range'],
            path: 'src/big.ts',
            correctable: true,
          },
        ],
        budget: 1,
        skipKeys: new Set(),
        signal: new AbortController().signal,
        priorSteps,
      });
      const src = repair.sources.find((s) => s.path === 'src/big.ts');
      assert.ok(src);
      assert.equal(src!.lineStart, 140);
      assert.equal(src!.lineEnd, 180);
      assert.ok(repair.notes.some((n) => n.includes('auto-corrected')));
    } finally {
      await cleanup();
    }
  });
  it('B2: <=120 material file auto-corrects straight to EOF with no model call', async () => {
    const { tools, cleanup } = await projectWith({ 'src/totals.ts': LINES(73) });
    try {
      let calls = 0;
      const spy = { async complete() { calls++; return { choices: [{ message: { content: '{"tool":"answer","arguments":{}}' }, finish_reason: 'stop' }] }; } };
      const loop = new ToolLoop(spy as never, tools as never);
      const repair = await loop.repairRead({
        gpu: false,
        projectId: 'p',
        skillId: 'verify-review',
        task: 'Review the totals fix in src/totals.ts',
        gaps: [
          {
            kind: 'material-read',
            detail: 'Read the material file src/totals.ts.',
            tryTools: ['read_file_range'],
            path: 'src/totals.ts',
            correctable: true,
          },
        ],
        budget: 1,
        skipKeys: new Set(),
        signal: new AbortController().signal,
      });
      assert.equal(calls, 0);
      const src = repair.sources.find((s) => s.path === 'src/totals.ts');
      assert.ok(src && src.lineStart === 1 && src.lineEnd === 73);
    } finally {
      await cleanup();
    }
  });
  it('C: an identical invalid request is suppressed once, never executed twice', async () => {
    const { tools, cleanup } = await projectWith({ 'src/big.ts': LINES(200) });
    try {
      let executed = 0;
      const realExecute = tools.execute.bind(tools);
      tools.execute = (async (...args: Parameters<typeof realExecute>) => {
        executed++;
        return realExecute(...args);
      }) as typeof realExecute;
      const runtime = scriptedRuntime([
        { tool: 'read_file_range', arguments: { path: 'src/big.ts', lineStart: 1, lineEnd: 1000 } },
        { tool: 'read_file_range', arguments: { path: 'src/big.ts', lineStart: 1, lineEnd: 1000 } },
        { tool: 'read_file_range', arguments: { path: 'src/big.ts', lineStart: 1, lineEnd: 120 } },
        { tool: 'answer', arguments: {} },
      ]);
      const loop = new ToolLoop(runtime as never, tools as never);
      const flow = await loop.highAgentRead(
        false, 'p', 'Review the totals fix in src/big.ts', new AbortController().signal,
        undefined, null, null, 'verify-review',
      );
      // Executed once for the correctable attempt and once for the valid read.
      assert.equal(executed, 2);
      assert.ok(flow.evidence.includes('CORRECTABLE_INPUT'));
      assert.ok(!flow.evidence.includes('ALREADY_FAILED'));
      const src = flow.sources.find((s) => s.path === 'src/big.ts');
      assert.ok(src && src.lineEnd === 120);
    } finally {
      await cleanup();
    }
  });
  it('D: unacquired material read after correction budget -> NEEDS_REVISION via REVIEW_EVIDENCE_GAP', async () => {
    const s = store({
      'src/totals.ts': 'export function total(items: number[]) {\n  return 7;\n}\n',
    });
    const verifier = new MuxBoostDeterministicVerifier(s);
    const result = await verifier.verify({
      userRequest: 'Review the totals fix in src/totals.ts: for inputs [5,7], total must return exactly 12.',
      highDraft:
        'Requirement checked: total must return exactly 12. ' +
        'Finding: unresolved pending source. Final status: fail.',
      sourceRefs: [],
      toolEvents: [
        {
          id: 'read-1',
          operation: 'read_file_range',
          target: 'src/totals.ts',
          status: 'FAILED' as const,
          error: 'READ_RANGE_TOO_LARGE: {"requestedStart":1,"requestedEnd":1000,"maxLines":120,"actualLineCount":73,"suggestedStart":1,"suggestedEnd":73}',
        },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.equal(result.status, 'NEEDS_REVISION');
    assert.ok(result.issues.some((i) => i.code === 'REVIEW_EVIDENCE_GAP'));
    // The correctable attempt itself owes no failure acknowledgment.
    assert.ok(!result.issues.some((i) => i.code === 'MISSING_TOOL_FAILURE'));
  });
  it('post-sufficiency covered discovery returns EVIDENCE_ALREADY_SUFFICIENT, never executed', async () => {
    const price = 'export function formatPrice(n: number) {\n  return "$" + n;\n}\n';
    const cart = 'import { formatPrice } from "./price";\n';
    const readme = 'notes only\n';
    const { tools, cleanup } = await projectWith({
      'src/price.ts': price,
      'src/cart.ts': cart,
      'legacy/readme.txt': readme,
    });
    try {
      let executed: string[] = [];
      const realExecute = tools.execute.bind(tools);
      tools.execute = (async (projectId: string, value: unknown, signal?: AbortSignal) => {
        const v = value as { tool: string; arguments: Record<string, unknown> };
        executed.push(v.tool);
        if (v.tool === 'find_symbol')
          return { matches: [{ path: 'src/price.ts', hash: 'h1', symbol: { range: { start: { line: 1 }, end: { line: 3 } } } }] };
        if (v.tool === 'search_repo')
          return { matches: [{ path: 'src/cart.ts', hash: 'h2', range: { start: { line: 1 }, end: { line: 1 } } }] };
        return realExecute(projectId, value, signal);
      }) as typeof realExecute;
      const runtime = scriptedRuntime([
        { tool: 'find_symbol', arguments: { query: 'formatPrice' } },
        { tool: 'read_file_range', arguments: { path: 'src/price.ts', lineStart: 1, lineEnd: 3 } },
        { tool: 'search_repo', arguments: { query: 'formatPrice' } },
        { tool: 'read_file_range', arguments: { path: 'legacy/readme.txt', lineStart: 1, lineEnd: 1 } },
        // Sufficiency is now complete; this probe's scope is fully covered.
        { tool: 'find_symbol', arguments: { query: 'formatPrice in legacy' } },
        { tool: 'answer', arguments: {} },
      ]);
      const loop = new ToolLoop(runtime as never, tools as never);
      const flow = await loop.highAgentRead(
        false, 'p',
        'Trace formatPrice defined in src/price.ts, find its callers, and check the legacy directory for any use',
        new AbortController().signal,
        undefined, null, null, 'code-trace',
      );
      // The covered post-sufficiency probe never reached execution.
      assert.equal(executed.filter((t) => t === 'find_symbol').length, 1);
      assert.ok(flow.evidence.includes(EVIDENCE_ALREADY_SUFFICIENT));
    } finally {
      await cleanup();
    }
  });
});
