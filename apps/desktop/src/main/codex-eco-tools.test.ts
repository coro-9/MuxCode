import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createCodexEcoToolsHost,
  type CodexEcoSurface,
} from './codex-eco-tools.js';
import type { SavingsDecisionResult } from './savings-decision.js';

// The shared authority rejects roots under protected segments (appdata,
// windows, ...), so the fixture root falls back to the repo working tree
// there — same pattern as eco-mcp-tools.test.ts.
const blockedRoot =
  /^(?:\.git|\.codex|\.ssh|\.aws|\.azure|node_modules|models?|runtimes?|provider-engines|credentials?|secrets?|appdata|windows|program files(?: \(x86\))?)$/i;
const base = tmpdir()
  .split(/[\\/]/)
  .some((p) => blockedRoot.test(p))
  ? process.cwd()
  : tmpdir();

let root = '';
const events: Record<string, unknown>[] = [];
const fakeVscode = {
  openProject: async () => ({ opened: true as const }),
  openFile: async () => ({ opened: true as const }),
};

function decision(bundle: string, confidence = 0.95): SavingsDecisionResult {
  return {
    bundle: bundle as SavingsDecisionResult['bundle'],
    confidence,
    provider: 'jev-fixture',
    model: 'jev-fixture-model',
    latencyMs: 1,
    inputTokens: 10,
    outputTokens: 2,
    fallbackUsed: false,
    fallbackReason: null,
  };
}

function host(opts: {
  enabled: boolean;
  adaptive: boolean;
  bundle?: string;
  envSignal?: readonly string[];
}) {
  return createCodexEcoToolsHost({
    ecoLive: () => opts.enabled,
    ecoSessionPrefs: async () => ({
      enabled: opts.enabled,
      adaptiveSavings: opts.adaptive,
    }),
    jev: () => ({
      id: 'jev-fixture',
      decide: async () => decision(opts.bundle ?? 'ALL'),
    }),
    envSignal: () => opts.envSignal,
    vscode: fakeVscode,
    onEvent: (e) => {
      events.push(e);
    },
  });
}

const surfaceFor = (
  h: ReturnType<typeof host>,
  initialRequest = 'read acceptance.txt',
): Promise<CodexEcoSurface | null> =>
  h.resolveThreadTools({
    projectPath: root,
    initialRequest,
    approvalMode: 'ask',
    generation: 3,
  });

const neverAbort = new AbortController().signal;

before(() => {
  root = mkdtempSync(join(base, 'codex-eco-'));
  writeFileSync(join(root, 'probe.txt'), 'FIRST-LINE-SENTINEL\nsecond\n', 'utf8');
});

after(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

describe('Codex dynamic-tools Adaptive Savings bridge', () => {
  it('turning Eco OFF revokes an existing surface before a later read', async () => {
    const prefs = { enabled: true, adaptive: false };
    const surface = await surfaceFor(host(prefs));
    assert.ok(surface);
    prefs.enabled = false;
    const result = await surface.handle('eco_read_file', { path: 'probe.txt' }, { signal: neverAbort, live: () => true });
    assert.equal(result.success, false);
    assert.equal(result.text, 'ECO_DISABLED');
    assert.ok(!result.text.includes('FIRST-LINE-SENTINEL'));
    surface.dispose();
  });
  it('Eco OFF resolves no surface (plain thread/start, zero tools)', async () => {
    const surface = await surfaceFor(host({ enabled: false, adaptive: true, bundle: 'READ' }));
    assert.equal(surface, null);
  });
  it('adaptive NONE suppresses the surface; Eco ON + Adaptive OFF exposes ALL6', async () => {
    const none = await surfaceFor(
      host({ enabled: true, adaptive: true, bundle: 'NONE' }),
    );
    assert.equal(none, null);
    const plain = await surfaceFor(host({ enabled: true, adaptive: false }));
    assert.ok(plain);
    assert.deepEqual(
      plain!.tools.map((t) => t.name),
      [
        'eco_read_file',
        'eco_write_file',
        'eco_patch_file',
        'eco_run_test',
        'eco_windows_os_info',
        'eco_vscode_open',
      ],
    );
    plain!.dispose();
  });
  it('Jev bundle -> dynamicTools subset (READ, EDIT_VERIFY) with official spec shape', async () => {
    const read = await surfaceFor(
      host({ enabled: true, adaptive: true, bundle: 'READ' }),
    );
    assert.ok(read);
    assert.deepEqual(
      read!.tools.map((t) => t.name),
      ['eco_read_file'],
    );
    const spec = read!.tools[0]!;
    assert.equal(spec.type, 'function');
    assert.equal(typeof spec.description, 'string');
    const schema = spec.inputSchema as Record<string, unknown>;
    assert.equal(schema.type, 'object');
    assert.ok(
      typeof (schema.properties as Record<string, unknown>).path === 'object',
    );
    read!.dispose();

    const editVerify = await surfaceFor(
      host({ enabled: true, adaptive: true, bundle: 'EDIT_VERIFY' }),
    );
    assert.deepEqual(
      editVerify!.tools.map((t) => t.name),
      ['eco_read_file', 'eco_write_file', 'eco_patch_file', 'eco_run_test'],
    );
    editVerify!.dispose();
  });
  it('deterministic env signal outranks Jev; low-confidence falls back to ALL6', async () => {
    const env = await surfaceFor(
      host({ enabled: true, adaptive: true, bundle: 'READ', envSignal: ['test'] }),
    );
    assert.deepEqual(
      env!.tools.map((t) => t.name),
      ['eco_run_test'],
    );
    env!.dispose();
    const low = await createCodexEcoToolsHost({
      ecoLive: () => true,
      ecoSessionPrefs: async () => ({ enabled: true, adaptiveSavings: true }),
      jev: () => ({
        id: 'jev-fixture',
        decide: async () => decision('NONE', 0.1),
      }),
      envSignal: () => undefined,
      vscode: fakeVscode,
      onEvent: () => {},
    }).resolveThreadTools({
      projectPath: root,
      initialRequest: 'x',
      approvalMode: 'ask',
      generation: 1,
    });
    // Low confidence is not a valid NONE: conservative ALL6, never zero-tool.
    assert.equal(low!.tools.length, 6);
    low!.dispose();
  });
  it('handle() executes a bounded read through the real executor and returns text', async () => {
    const surface = await surfaceFor(
      host({ enabled: true, adaptive: true, bundle: 'READ' }),
    );
    const r = await surface!.handle(
      'eco_read_file',
      { path: 'probe.txt' },
      { signal: neverAbort, live: () => true, hostSessionId: 'thread-1' },
    );
    assert.equal(r.success, true);
    assert.ok(r.text.includes('FIRST-LINE-SENTINEL'));
    assert.ok(r.text.startsWith('ECO_READ_OK'));
    // Unknown tool names fail closed inside the surface.
    const bad = await surface!.handle(
      'eco_run_test',
      { runner: 'node' },
      { signal: neverAbort, live: () => true },
    );
    assert.equal(bad.success, false);
    assert.ok(bad.text.includes('ECO_UNKNOWN_TOOL'));
    surface!.dispose();
    assert.ok(
      events.some(
        (e) => e.event === 'eco.completed' || e.event === 'eco.tool.completed',
      ),
    );
  });
  it('a mutation under ask parks a card, surfaces it, and only user approval commits', async () => {
    const surface = await surfaceFor(
      host({ enabled: true, adaptive: true, bundle: 'EDIT_VERIFY' }),
      'write out.txt then test',
    );
    const parked: { key: string; title: string; detail: string }[] = [];
    surface!.onCard((c) => parked.push(c));
    const pending = surface!.handle(
      'eco_write_file',
      { path: 'out.txt', content: 'written-by-eco', reason: 'qualification fixture' },
      { signal: neverAbort, live: () => true },
    );
    // The call cannot complete while the card is parked: it must surface first.
    for (let i = 0; i < 200 && parked.length === 0; i++)
      await new Promise((r) => setImmediate(r));
    assert.equal(parked.length, 1);
    assert.ok(parked[0]!.key.startsWith('eco-card:'));
    assert.equal(existsSync(join(root, 'out.txt')), false);
    // Stale/foreign keys never settle a real card.
    assert.equal(surface!.decide('eco-card:foreign', 'approve'), false);
    assert.equal(surface!.decide(parked[0]!.key, 'approve'), true);
    const r = await pending;
    assert.equal(r.success, true);
    assert.equal(readFileSync(join(root, 'out.txt'), 'utf8'), 'written-by-eco');
    surface!.dispose();
  });
  it('Eco OFF while a write awaits approval cannot commit the pending mutation', async () => {
    const prefs={enabled:true,adaptive:false};
    const surface=await surfaceFor(host(prefs));
    const parked:{key:string}[]=[];surface!.onCard(c=>parked.push(c));
    const pending=surface!.handle('eco_write_file',{path:'revoked.txt',content:'MUST_NOT_WRITE',reason:'synthetic revocation'},{signal:neverAbort,live:()=>true});
    for(let i=0;i<200&&parked.length===0;i++)await new Promise(r=>setImmediate(r));
    assert.equal(parked.length,1);
    prefs.enabled=false;
    surface!.decide(parked[0]!.key,'approve');
    assert.equal((await pending).success,false);
    assert.equal(existsSync(join(root,'revoked.txt')),false);
    surface!.dispose();
  });
  it('deny leaves the file untouched; dispose settles parked cards', async () => {
    const surface = await surfaceFor(
      host({ enabled: true, adaptive: true, bundle: 'EDIT_VERIFY' }),
      'write denied.txt',
    );
    const parked: { key: string }[] = [];
    surface!.onCard((c) => parked.push(c));
    const pending = surface!.handle(
      'eco_write_file',
      { path: 'denied.txt', content: 'nope', reason: 'deny fixture' },
      { signal: neverAbort, live: () => true },
    );
    for (let i = 0; i < 200 && parked.length === 0; i++)
      await new Promise((r) => setImmediate(r));
    assert.equal(parked.length, 1);
    assert.equal(surface!.decide(parked[0]!.key, 'deny'), true);
    const r = await pending;
    assert.equal(r.success, false);
    assert.throws(() => readFileSync(join(root, 'denied.txt'), 'utf8'));
    surface!.dispose();
  });
});
