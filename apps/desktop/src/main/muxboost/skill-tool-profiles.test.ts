import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  TOOL_NOT_APPLICABLE_TO_SKILL,
  SKILL_TOOL_POLICY_LIMIT,
  allowedToolsFor,
  evidenceRepairRequest,
  materialFiles,
  skillToolProfile,
  structuredDataRelevant,
} from './skill-tools.js';
import { ToolLoop } from './tool-loop.js';
import { toolCallKey } from './chat-policy.js';

// beta.12.2 skill tool profiles: the Host gives MU-1 a precise toolbelt per
// selected skill and refuses inapplicable families with a typed policy note
// (never an execution failure). One bounded read-only repair phase fills
// required gaps before the final answer.

describe('skill tool profiles (beta.12.2)', () => {
  it('code-trace disallows structured-data tools for code targets', () => {
    const profile = skillToolProfile('code-trace')!;
    assert.ok(profile);
    assert.deepEqual([...profile.disallowed].sort(), ['query_json', 'query_sqlite', 'query_yaml']);
    const allowed = allowedToolsFor(profile, 'Trace formatPrice in src/price.ts');
    assert.ok(!allowed.has('query_json'));
    assert.ok(!allowed.has('query_yaml'));
    assert.ok(!allowed.has('query_sqlite'));
    assert.ok(allowed.has('find_symbol'));
    assert.ok(allowed.has('search_repo'));
    assert.ok(allowed.has('read_file_range'));
    assert.equal(profile.preferred[0], 'find_symbol');
    assert.equal(profile.repairBudget, 2);
  });
  it('code-trace enables query tools only for data/config targets', () => {
    const profile = skillToolProfile('code-trace')!;
    assert.ok(structuredDataRelevant('trace where this YAML config value comes from'));
    assert.ok(structuredDataRelevant('trace the price value in config/prices.json'));
    assert.ok(!structuredDataRelevant('Trace formatPrice in src/price.ts'));
    const allowed = allowedToolsFor(profile, 'trace where this YAML config value comes from');
    assert.ok(allowed.has('query_yaml'));
  });
  it('verify-review reads first and keeps the config-query attempt', () => {
    const profile = skillToolProfile('verify-review')!;
    assert.equal(profile.preferred[0], 'read_file_range');
    assert.deepEqual(profile.disallowed, []);
    const allowed = allowedToolsFor(profile, 'Review the totals fix');
    assert.ok(allowed.has('query_json'));
    assert.equal(profile.repairBudget, 3);
  });
  it('other skills and unknown ids keep the full belt with no guard', () => {
    for (const id of ['precision-search', 'debug-fix', 'minimal-patch']) {
      const profile = skillToolProfile(id)!;
      assert.deepEqual(profile.disallowed, []);
      assert.equal(profile.repairBudget, 0);
    }
    assert.equal(skillToolProfile(undefined), null);
    assert.equal(skillToolProfile('sixth-skill'), null);
    assert.equal(TOOL_NOT_APPLICABLE_TO_SKILL, 'TOOL_NOT_APPLICABLE_TO_SKILL');
    assert.equal(SKILL_TOOL_POLICY_LIMIT, 'SKILL_TOOL_POLICY');
  });
});

describe('material file detection (beta.12.2)', () => {
  const inventory = ['src/totals.ts', 'src/cart.ts', 'config/prices.json'];
  it('finds explicitly named files', () => {
    assert.deepEqual(materialFiles('Review totals calculation in src/totals.ts', inventory), [
      'src/totals.ts',
    ]);
  });
  it('finds several files across the request', () => {
    assert.deepEqual(
      materialFiles('Verify cart total and tax behavior across cart.ts and totals.ts', inventory),
      ['src/cart.ts', 'src/totals.ts'],
    );
  });
  it('returns nothing without named files', () => {
    assert.deepEqual(materialFiles('Review the totals fix', inventory), []);
    assert.deepEqual(materialFiles('', inventory), []);
    assert.deepEqual(materialFiles(undefined, inventory), []);
  });
  it('ambiguous basenames resolve only when unique', () => {
    const dup = [...inventory, 'legacy/totals.ts'];
    assert.deepEqual(materialFiles('Review totals.ts', dup), []);
    assert.deepEqual(materialFiles('Review totals.ts', inventory), ['src/totals.ts']);
  });
});

describe('evidence repair requests (beta.12.2)', () => {
  it('trace requests a caller search only when missing', () => {
    const missing = evidenceRepairRequest(
      'code-trace',
      'Trace formatPrice including its callers',
      ['src/price.ts'],
      [{ operation: 'find_symbol', target: 'formatPrice', status: 'OK' }],
    );
    assert.equal(missing.length, 1);
    assert.equal(missing[0].kind, 'caller-search');
    const complete = evidenceRepairRequest(
      'code-trace',
      'Trace formatPrice including its callers',
      ['src/price.ts'],
      [
        { operation: 'find_symbol', target: 'formatPrice', status: 'OK' },
        { operation: 'search_repo', target: 'callers', status: 'NOT_FOUND' },
      ],
    );
    assert.deepEqual(complete, []);
  });
  it('trace requests a definition search only when missing', () => {
    const missing = evidenceRepairRequest('code-trace', 'Trace formatPrice', [], []);
    assert.ok(missing.some((g) => g.kind === 'definition'));
    const failedIsNotRetried = evidenceRepairRequest(
      'code-trace',
      'Trace formatPrice',
      ['src/price.ts'],
      [{ operation: 'find_symbol', target: 'formatPrice', status: 'FAILED' }],
    );
    // A failed definition search is acknowledged downstream, never
    // re-requested here — but the caller dimension is still missing.
    assert.ok(!failedIsNotRetried.some((g) => g.kind === 'definition'));
  });
  it('review requests unread material files, capped to budget', () => {
    const gaps = evidenceRepairRequest(
      'verify-review',
      'Review a, b, c, d in f1.ts f2.ts f3.ts f4.ts f5.ts',
      [],
      [],
      ['f1.ts', 'f2.ts', 'f3.ts', 'f4.ts', 'f5.ts'],
    );
    assert.equal(gaps.length, 3);
    assert.ok(gaps.every((g) => g.kind === 'material-read'));
    const covered = evidenceRepairRequest(
      'verify-review',
      'Review the totals fix in src/totals.ts',
      ['src/totals.ts'],
      [{ operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' }],
      ['src/totals.ts'],
    );
    assert.deepEqual(covered, []);
  });
  it('no contract for other skills or missing skill', () => {
    assert.deepEqual(evidenceRepairRequest('debug-fix', 'Fix it', [], []), []);
    assert.deepEqual(evidenceRepairRequest(undefined, 'Trace it', [], []), []);
  });
});

// ── Orchestration with a scripted planner (no model) ─────────────────────

function scriptedRuntime(queue: unknown[]) {
  const seen: unknown[] = [];
  return {
    seen,
    async complete(_id: unknown, _gpu: unknown, _messages: unknown, _opts: unknown) {
      seen.push(_opts);
      const next = queue.shift();
      if (next === undefined) return { choices: [{ message: { content: '{"tool":"answer","arguments":{}}' }, finish_reason: 'stop' }] };
      return { choices: [{ message: { content: JSON.stringify(next) }, finish_reason: 'stop' }] };
    },
  };
}

function fixtureFiles() {
  const price = 'export function formatPrice(n: number) {\n  return "$" + n;\n}\n';
  const cart = 'import { formatPrice } from "./price";\nshow(formatPrice(total));\n';
  const totals =
    'export function total(items: number[]) {\n  let sum = 0;\n  for (const i of items) sum += i;\n  return 7;\n}\n';
  const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  return {
    'src/price.ts': { text: price, hash: hash(price) },
    'src/cart.ts': { text: cart, hash: hash(cart) },
    'src/totals.ts': { text: totals, hash: hash(totals) },
  };
}

function fixtureTools(calls: string[]) {
  const files = fixtureFiles();
  return {
    async list() {
      return { files: Object.keys(files), truncated: false };
    },
    async execute(_projectId: string, value: unknown) {
      const v = value as { tool: string; arguments: Record<string, unknown> };
      calls.push(v.tool);
      if (v.tool === 'find_symbol') {
        return {
          matches: [
            {
              path: 'src/price.ts',
              hash: files['src/price.ts'].hash,
              symbol: { range: { start: { line: 1 }, end: { line: 3 } } },
            },
          ],
        };
      }
      if (v.tool === 'search_repo') {
        const query = String(v.arguments.query ?? '');
        if (/caller|formatPrice/i.test(query)) {
          return {
            matches: [
              {
                path: 'src/cart.ts',
                hash: files['src/cart.ts'].hash,
                range: { start: { line: 2 }, end: { line: 2 } },
              },
            ],
          };
        }
        return { matches: [] };
      }
      if (v.tool === 'read_file_range') {
        const path = String(v.arguments.path);
        const file = (files as Record<string, { text: string; hash: string }>)[path];
        if (!file) throw new Error('missing');
        return { path, hash: file.hash, lineStart: 1, lineEnd: 3 };
      }
      if (v.tool === 'outline_file') {
        return { path: 'src/price.ts', hash: files['src/price.ts'].hash, lineStart: 1, lineEnd: 3 };
      }
      if (v.tool === 'query_json' || v.tool === 'query_yaml') {
        throw new Error('FILTER_FLAG_DENIED');
      }
      if (v.tool === 'query_sqlite') {
        throw new Error('SQLITE_READONLY_REQUIRED');
      }
      throw new Error(`unexpected tool in fixture: ${v.tool}`);
    },
  };
}

describe('tool-guard orchestration (beta.12.2)', () => {
  it('blocks query_* for code tracing without failure accounting', async () => {
    const calls: string[] = [];
    const emitted: Array<{ tool: string; detail: string }> = [];
    const runtime = scriptedRuntime([
      { tool: 'query_json', arguments: { path: 'src/price.ts', filter: '.' } },
      { tool: 'find_symbol', arguments: { query: 'formatPrice' } },
      { tool: 'answer', arguments: {} },
    ]);
    const loop = new ToolLoop(runtime as never, fixtureTools(calls) as never, (e) => {
      if (e.type === 'tool') emitted.push({ tool: e.tool, detail: String((e as { detail?: unknown }).detail ?? '') });
    });
    const flow = await loop.highAgentRead(
      false, 'p', 'Trace formatPrice in src/price.ts', new AbortController().signal,
      undefined, null, null, 'code-trace',
    );
    // The disallowed request never executed: no query_json call, no failure
    // accounting, and the loop continued to real evidence.
    assert.ok(!calls.includes('query_json'));
    assert.ok(calls.includes('find_symbol'));
    assert.ok(flow.sources.some((s) => s.path === 'src/price.ts'));
    assert.ok(!flow.steps.some((s) => (s as { intent?: { tool?: string } }).intent?.tool === 'query_json'));
    assert.ok(emitted.some((e) => e.detail === TOOL_NOT_APPLICABLE_TO_SKILL));
    assert.ok(flow.evidence.includes(TOOL_NOT_APPLICABLE_TO_SKILL));
  });
  it('repeated disallowed requests end the loop cleanly', async () => {
    const calls: string[] = [];
    const runtime = scriptedRuntime([
      { tool: 'query_sqlite', arguments: { path: 'x.db', query: 'SELECT 1' } },
      { tool: 'query_sqlite', arguments: { path: 'x.db', query: 'SELECT 1' } },
    ]);
    const loop = new ToolLoop(runtime as never, fixtureTools(calls) as never);
    const flow = await loop.highAgentRead(
      false, 'p', 'Trace formatPrice in src/price.ts', new AbortController().signal,
      undefined, null, null, 'code-trace',
    );
    assert.ok(!calls.includes('query_sqlite'));
    assert.ok(flow.evidence.includes(SKILL_TOOL_POLICY_LIMIT));
  });
  it('code-trace schema omits query_* but keeps source tools in order', async () => {
    const calls: string[] = [];
    const runtime = scriptedRuntime([]);
    const loop = new ToolLoop(runtime as never, fixtureTools(calls) as never);
    await loop.highAgentRead(
      false, 'p', 'Trace formatPrice in src/price.ts', new AbortController().signal,
      undefined, null, null, 'code-trace',
    );
    const schema = (runtime.seen[0] as { schema: { oneOf: Array<{ properties: { tool: { enum: string[] } } }> } }).schema;
    const names = schema.oneOf.map((b) => b.properties.tool.enum[0]);
    assert.ok(!names.includes('query_json'));
    assert.ok(!names.includes('query_yaml'));
    assert.ok(!names.includes('query_sqlite'));
    assert.ok(names.includes('find_symbol'));
    assert.ok(names.includes('read_file_range'));
    assert.ok(names.indexOf('find_symbol') < names.indexOf('search_repo'));
  });
  it('data/config trace tasks keep query tools available', async () => {
    const calls: string[] = [];
    const runtime = scriptedRuntime([{ tool: 'answer', arguments: {} }]);
    const loop = new ToolLoop(runtime as never, fixtureTools(calls) as never);
    await loop.highAgentRead(
      false, 'p', 'trace where this YAML config value comes from', new AbortController().signal,
      undefined, null, null, 'code-trace',
    );
    const schema = (runtime.seen[0] as { schema: { oneOf: Array<{ properties: { tool: { enum: string[] } } }> } }).schema;
    const names = schema.oneOf.map((b) => b.properties.tool.enum[0]);
    assert.ok(names.includes('query_yaml'));
  });
});

describe('evidence-repair orchestration (beta.12.2)', () => {
  it('repair acquires the missing material read within budget', async () => {
    const calls: string[] = [];
    const runtime = scriptedRuntime([
      { tool: 'read_file_range', arguments: { path: 'src/totals.ts', lineStart: 1, lineEnd: 5 } },
      { tool: 'answer', arguments: {} },
    ]);
    const loop = new ToolLoop(runtime as never, fixtureTools(calls) as never);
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
        },
      ],
      budget: 3,
      skipKeys: new Set(),
      signal: new AbortController().signal,
    });
    assert.ok(calls.includes('read_file_range'));
    assert.ok(repair.sources.some((s) => s.path === 'src/totals.ts'));
    assert.equal(repair.steps.length, 1);
  });
  it('repair never retries a known-failed call', async () => {
    const calls: string[] = [];
    const runtime = scriptedRuntime([
      { tool: 'read_file_range', arguments: { path: 'src/totals.ts', lineStart: 1, lineEnd: 5 } },
    ]);
    const loop = new ToolLoop(runtime as never, fixtureTools(calls) as never);
    const skip = new Set([
      toolCallKey('read_file_range', { path: 'src/totals.ts', lineStart: 1, lineEnd: 5 }),
    ]);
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
        },
      ],
      budget: 3,
      skipKeys: skip,
      signal: new AbortController().signal,
    });
    assert.ok(!calls.includes('read_file_range'));
    assert.equal(repair.sources.length, 0);
    assert.ok(repair.notes.some((n) => n.includes('ALREADY_FAILED')));
  });
  it('WINDOWS TRACE SHAPE: query spiral is stopped, repair recovers evidence', async () => {
    // Installed beta.12.1 shape: find_symbol OK, then query_sqlite /
    // query_json / query_yaml misuse, breaker, no cart.ts or legacy search.
    // New machinery: the first misuse is corrected, the repeat ends the
    // loop cleanly (no CONSECUTIVE_FAILURES spiral), and the bounded
    // repair phase acquires definition + caller evidence afterwards.
    const calls: string[] = [];
    const runtime = scriptedRuntime([
      { tool: 'find_symbol', arguments: { query: 'formatPrice' } },
      { tool: 'query_sqlite', arguments: { path: 'x.db', query: 'SELECT 1' } },
      { tool: 'query_json', arguments: { path: 'src/price.ts', filter: '.' } },
    ]);
    const loop = new ToolLoop(runtime as never, fixtureTools(calls) as never);
    const task = 'Trace formatPrice including its callers in src/price.ts';
    const flow = await loop.highAgentRead(
      false, 'p', task, new AbortController().signal,
      undefined, null, null, 'code-trace',
    );
    // No query tool ever executed; the spiral never reached the breaker.
    assert.ok(!calls.some((c) => c.startsWith('query_')));
    assert.ok(flow.evidence.includes(TOOL_NOT_APPLICABLE_TO_SKILL));
    assert.ok(flow.evidence.includes(SKILL_TOOL_POLICY_LIMIT));
    // Main pass still banked the definition; caller search is the gap.
    const gaps = evidenceRepairRequest(
      'code-trace',
      task,
      flow.sources.map((s) => s.path),
      flow.steps.map((raw) => {
        const step = raw as { intent: { tool: string; arguments: Record<string, unknown> }; status?: string };
        return {
          operation: step.intent.tool,
          target: (step.intent.arguments.path ?? step.intent.arguments.query) as string | undefined,
          status: step.status ?? 'OK',
        };
      }),
    );
    assert.ok(gaps.some((g) => g.kind === 'caller-search'));
    assert.ok(!gaps.some((g) => g.kind === 'definition'));
    const repairRuntime = scriptedRuntime([
      { tool: 'search_repo', arguments: { query: 'callers of formatPrice' } },
      { tool: 'answer', arguments: {} },
    ]);
    const repairLoop = new ToolLoop(repairRuntime as never, fixtureTools(calls) as never);
    const repair = await repairLoop.repairRead({
      gpu: false,
      projectId: 'p',
      skillId: 'code-trace',
      task,
      gaps,
      budget: gaps.length,
      skipKeys: new Set(),
      signal: new AbortController().signal,
    });
    assert.ok(repair.sources.some((s) => s.path === 'src/cart.ts'));
  });
  it('WINDOWS REVIEW SHAPE: unread target triggers repair, then verifier PASS', async () => {
    // Installed beta.12.1 shape: query_json/query_yaml denied, sqlite
    // failed, breaker, src/totals.ts never read. Repair must read it;
    // the grounded review then passes the unchanged verifier.
    const { MuxBoostDeterministicVerifier } = await import('./verifier.js');
    const calls: string[] = [];
    const runtime = scriptedRuntime([
      { tool: 'query_json', arguments: { path: 'config/prices.json', filter: '.expectedTotal' } },
      { tool: 'answer', arguments: {} },
    ]);
    const loop = new ToolLoop(runtime as never, fixtureTools(calls) as never);
    const task = 'Review the totals fix in src/totals.ts: for inputs [5,7], total must return exactly 12.';
    const flow = await loop.highAgentRead(
      false, 'p', task, new AbortController().signal,
      undefined, null, null, 'verify-review',
    );
    // For review the config attempt is allowed and really fails denied.
    assert.ok(calls.includes('query_json'));
    const events = flow.steps.map((raw) => {
      const step = raw as {
        intent: { tool: string; arguments: Record<string, unknown> };
        status?: string;
        error?: string;
      };
      return {
        id: 'e',
        operation: step.intent.tool,
        target: (step.intent.arguments.path ?? step.intent.arguments.query) as string | undefined,
        status: (step.status ?? 'OK') as 'OK' | 'FAILED',
        error: step.error,
      };
    });
    const gaps = evidenceRepairRequest(
      'verify-review',
      task,
      flow.sources.map((s) => s.path),
      events,
      flow.inventory,
    );
    assert.ok(gaps.some((g) => g.kind === 'material-read' && g.path === 'src/totals.ts'));
    const repairRuntime = scriptedRuntime([
      { tool: 'read_file_range', arguments: { path: 'src/totals.ts', lineStart: 1, lineEnd: 5 } },
      { tool: 'answer', arguments: {} },
    ]);
    const repairLoop = new ToolLoop(repairRuntime as never, fixtureTools(calls) as never);
    const repair = await repairLoop.repairRead({
      gpu: false,
      projectId: 'p',
      skillId: 'verify-review',
      task,
      gaps,
      budget: gaps.length,
      skipKeys: new Set(),
      signal: new AbortController().signal,
    });
    assert.ok(repair.sources.some((s) => s.path === 'src/totals.ts'));
    // Final grounded review (as the model would write it from the
    // acquired evidence) passes the unchanged deterministic verifier.
    const files = fixtureFiles();
    const verifier = new MuxBoostDeterministicVerifier({
      readText: async (_projectId: string, path: string) => {
        const file = (files as Record<string, { text: string; hash: string }>)[path];
        if (!file) throw Error('missing');
        return { path, text: file.text, hash: file.hash };
      },
    });
    const result = await verifier.verify({
      userRequest: task,
      highDraft:
        'Requirement checked: for inputs [5,7], total must return exactly 12. ' +
        'Evidence: read src/totals.ts:4. Finding: mismatch, expected 12 but found 7 in src/totals.ts:4. ' +
        'failed: query_json FILTER_FLAG_DENIED, so the queried document is unavailable. Final status: fail.',
      sourceRefs: [
        { path: 'src/totals.ts', lineStart: 4, lineEnd: 4, hash: files['src/totals.ts'].hash },
      ],
      toolEvents: [
        ...events.map((e, i) => ({ ...e, id: `main-${i}`, mutation: false as const })),
        { id: 'repair-0', operation: 'read_file_range', target: 'src/totals.ts', status: 'OK' as const, mutation: false as const },
      ],
      explicitRequirements: [],
      projectId: 'p',
      conversationId: 'c',
      skillId: 'verify-review',
    });
    assert.equal(result.status, 'PASS');
  });
  it('repair is read-only and runs once', async () => {
    const calls: string[] = [];
    const runtime = scriptedRuntime([
      { tool: 'APPLY_PATCH', arguments: { relativePath: 'x.ts', patch: 'p', expectedOldHash: 'h', reason: 'r' } },
      { tool: 'read_file_range', arguments: { path: 'src/cart.ts', lineStart: 1, lineEnd: 2 } },
      { tool: 'read_file_range', arguments: { path: 'src/cart.ts', lineStart: 1, lineEnd: 2 } },
    ]);
    const loop = new ToolLoop(runtime as never, fixtureTools(calls) as never);
    const repair = await loop.repairRead({
      gpu: false,
      projectId: 'p',
      skillId: 'code-trace',
      task: 'Trace formatPrice including its callers',
      gaps: [
        {
          kind: 'caller-search',
          detail: 'Run a reference search.',
          tryTools: ['search_repo'],
        },
      ],
      budget: 2,
      skipKeys: new Set(),
      signal: new AbortController().signal,
    });
    // A mutation request inside repair is refused, never executed.
    assert.ok(!calls.includes('APPLY_PATCH'));
    assert.ok(repair.notes.some((n) => n.includes(TOOL_NOT_APPLICABLE_TO_SKILL)));
  });
});
