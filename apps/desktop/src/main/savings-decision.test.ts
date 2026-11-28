// Adaptive Savings V0 targeted tests (JV-01..JV-24).
//
// Covers the provider-neutral decision law (savings-decision.ts), the
// deterministic bundle -> Phase-3 capability mapping, the confidence /
// failure fallback law, NONE suppression, key hygiene, the no-extra-
// primary-round invariant, settings persistence, and provider
// replaceability. JV-23 (existing security/binding/approval/cancellation
// suite stays green) is proven by running the full desktop suite, not by
// a single case here. Run on Windows via scripts/windows/desktop-tests.ps1.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  JEV_MIN_CONFIDENCE,
  SAVINGS_BUNDLES,
  SAVINGS_BUNDLE_CAPABILITIES,
  SavingsDecisionError,
  emitAdaptiveSavingsDecision,
  isSavingsBundle,
  resolveAdaptiveEcoCapabilities,
  savingsToolNames,
  type AdaptiveEcoGate,
  type SavingsBundle,
  type SavingsDecisionInput,
  type SavingsDecisionProvider,
  type SavingsDecisionResult,
} from './savings-decision.js';
import {
  ECO_CAPABILITIES,
  ECO_CAPABILITY_TOOL,
  resolveEcoSessionPolicy,
  type EcoCapability,
} from './eco-tool-subset.js';
import { ECO_MCP_TOOL_NAMES } from './eco-mcp-tools.js';
import { ecoMcpServersForSession } from './providers/muse.js';
import { validatePreferences } from './muxboost/service.js';
import {
  JevSavingsProvider,
  TYPESAFE_API_KEY_ENV,
  jevRequestBody,
} from './jev-savings-provider.js';

const ALL6: readonly EcoCapability[] = [...ECO_CAPABILITIES];

function decisionResult(over: Partial<SavingsDecisionResult> = {}): SavingsDecisionResult {
  return {
    bundle: 'READ',
    confidence: 0.9,
    provider: 'stub',
    model: 'stub-1',
    latencyMs: 12,
    inputTokens: 100,
    outputTokens: 20,
    fallbackUsed: false,
    fallbackReason: null,
    ...over,
  };
}

class StubProvider implements SavingsDecisionProvider {
  readonly id: string;
  readonly calls: SavingsDecisionInput[] = [];
  private readonly result: SavingsDecisionResult;
  private readonly error: unknown;
  constructor(
    id: string,
    result: Partial<SavingsDecisionResult> = {},
    error: unknown = null,
  ) {
    this.id = id;
    this.result = decisionResult({ provider: id, ...result });
    this.error = error;
  }
  async decide(input: SavingsDecisionInput): Promise<SavingsDecisionResult> {
    this.calls.push(input);
    if (this.error !== null) throw this.error;
    return this.result;
  }
}

function gate(over: Partial<AdaptiveEcoGate> = {}): AdaptiveEcoGate {
  return {
    ecoEnabled: true,
    adaptiveEnabled: true,
    provider: new StubProvider('stub'),
    input: { initialRequest: 'Read probe.txt and tell me its first line.' },
    ...over,
  };
}

function toolNamesFor(capabilities: readonly string[]): readonly string[] {
  return resolveEcoSessionPolicy({
    ecoEnabled: true,
    projectPresent: true,
    explicitCapabilities: capabilities,
  }).toolNames;
}

function captureStderr<T>(fn: () => T): { value: T; lines: string[] } {
  const lines: string[] = [];
  const original = process.stderr.write;
  (process.stderr as { write: (chunk: unknown) => boolean }).write = (chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    return { value: fn(), lines };
  } finally {
    process.stderr.write = original;
  }
}

describe('JV-01/JV-02: OFF gates bypass the decision layer entirely', () => {
  it('JV-01 Adaptive OFF never calls the provider and passes the env signal through', async () => {
    const provider = new StubProvider('stub');
    const r = await resolveAdaptiveEcoCapabilities(
      gate({ adaptiveEnabled: false, provider, envSignal: ['write', 'test'] }),
    );
    assert.equal(provider.calls.length, 0);
    assert.equal(r.decision, null);
    assert.equal(r.suppressEcoServer, false);
    assert.deepEqual(r.explicitCapabilities, ['write', 'test']);
    const r2 = await resolveAdaptiveEcoCapabilities(
      gate({ adaptiveEnabled: false, provider }),
    );
    assert.equal(provider.calls.length, 0);
    assert.equal(r2.explicitCapabilities, undefined);
  });
  it('JV-02 Eco OFF never calls the provider and still yields zero tools', async () => {
    const provider = new StubProvider('stub');
    const r = await resolveAdaptiveEcoCapabilities(
      gate({ ecoEnabled: false, provider }),
    );
    assert.equal(provider.calls.length, 0);
    assert.equal(r.decision, null);
    assert.equal(r.suppressEcoServer, false);
    // The session binding for an OFF session remains a plain (null) one.
    assert.equal(
      ecoMcpServersForSession(false, 'C:\\proj', 'C:\\app\\s.js', {
        explicitCapabilities: r.explicitCapabilities,
      }),
      null,
    );
  });
});

describe('JV-03..JV-07: every failure shape falls back to ALL6', () => {
  const expectAll6 = (r: Awaited<ReturnType<typeof resolveAdaptiveEcoCapabilities>>, reason: string) => {
    assert.equal(r.suppressEcoServer, false);
    assert.equal(r.decision?.fallbackUsed, true);
    assert.equal(r.decision?.fallbackReason, reason);
    assert.equal(r.decision?.bundle, 'ALL');
    assert.deepEqual([...toolNamesFor(r.explicitCapabilities!)], [...ECO_MCP_TOOL_NAMES]);
  };
  it('JV-03 missing key: provider null and fromEnv absent => ALL6', async () => {
    assert.equal(JevSavingsProvider.fromEnv({}), null);
    assert.equal(JevSavingsProvider.fromEnv({ [TYPESAFE_API_KEY_ENV]: '   ' }), null);
    const r = await resolveAdaptiveEcoCapabilities(gate({ provider: null }));
    expectAll6(r, 'missing-api-key');
    assert.equal(r.decision?.provider, 'none');
  });
  it('JV-04 provider timeout => ALL6', async () => {
    const r = await resolveAdaptiveEcoCapabilities(
      gate({ provider: new StubProvider('jev', {}, new SavingsDecisionError('timeout')) }),
    );
    expectAll6(r, 'timeout');
  });
  it('JV-05 HTTP/API failure => ALL6', async () => {
    const r = await resolveAdaptiveEcoCapabilities(
      gate({ provider: new StubProvider('jev', {}, new SavingsDecisionError('http-error', 'HTTP 500')) }),
    );
    expectAll6(r, 'http-error');
    const r2 = await resolveAdaptiveEcoCapabilities(
      gate({ provider: new StubProvider('jev', {}, new Error('socket reset')) }),
    );
    expectAll6(r2, 'provider-error');
  });
  it('JV-06 malformed result => ALL6', async () => {
    const bogus = new StubProvider('jev', { bundle: 'BOGUS' as SavingsBundle });
    const r = await resolveAdaptiveEcoCapabilities(gate({ provider: bogus }));
    expectAll6(r, 'invalid-response');
    const r2 = await resolveAdaptiveEcoCapabilities(
      gate({ provider: new StubProvider('jev', {}, new SavingsDecisionError('invalid-response')) }),
    );
    expectAll6(r2, 'invalid-response');
  });
  it('JV-07 confidence below threshold => ALL6 (decision facts retained)', async () => {
    const provider = new StubProvider('jev', {
      bundle: 'READ',
      confidence: JEV_MIN_CONFIDENCE - 0.01,
      probabilities: { READ: 0.5, ALL: 0.5 },
    });
    const r = await resolveAdaptiveEcoCapabilities(gate({ provider }));
    expectAll6(r, 'low-confidence');
    assert.deepEqual(r.decision?.probabilities, { READ: 0.5, ALL: 0.5 });
    assert.equal(r.decision?.inputTokens, 100);
    const missing = await resolveAdaptiveEcoCapabilities(
      gate({ provider: new StubProvider('jev', { confidence: null }) }),
    );
    expectAll6(missing, 'low-confidence');
    const boundary = await resolveAdaptiveEcoCapabilities(
      gate({ provider: new StubProvider('jev', { bundle: 'READ', confidence: JEV_MIN_CONFIDENCE }) }),
    );
    assert.equal(boundary.decision?.fallbackUsed, false);
    assert.deepEqual(boundary.explicitCapabilities, ['read']);
  });
});

describe('JV-08..JV-15: deterministic bundle -> Phase-3 capability subset', () => {
  const cases: Array<[SavingsBundle, readonly string[], readonly string[]]> = [
    ['NONE', [], []],
    ['READ', ['read'], ['eco_read_file']],
    ['EDIT', ['read', 'write', 'patch'], ['eco_read_file', 'eco_write_file', 'eco_patch_file']],
    ['EDIT_VERIFY', ['read', 'write', 'patch', 'test'], ['eco_read_file', 'eco_write_file', 'eco_patch_file', 'eco_run_test']],
    ['VERIFY', ['read', 'test'], ['eco_read_file', 'eco_run_test']],
    ['WINDOWS', ['windows'], ['eco_windows_os_info']],
    ['VSCODE', ['vscode'], ['eco_vscode_open']],
    ['ALL', ALL6, ECO_MCP_TOOL_NAMES],
  ];
  for (const [bundle, capabilities, tools] of cases) {
    it(`${bundle} => ${capabilities.join('+') || 'zero'} capabilities`, async () => {
      const r = await resolveAdaptiveEcoCapabilities(
        gate({ provider: new StubProvider('jev', { bundle, confidence: 0.95 }) }),
      );
      assert.equal(r.decision?.fallbackUsed, false);
      if (bundle === 'NONE') {
        // JV-08: NONE suppresses the Eco MCP server for the session —
        // zero Eco tools while global Eco Mode stays ON. Passing the
        // resolved (empty) allowlist to the policy is a deliberate
        // non-path: it would mean invalid-allowlist => ALL6, which is why
        // suppression bypasses the binding call entirely.
        assert.equal(r.suppressEcoServer, true);
        assert.deepEqual(r.explicitCapabilities, []);
        assert.equal(
          ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\s.js', {
            explicitCapabilities: r.explicitCapabilities,
          })!.toolDecision.fallbackReason,
          'invalid-allowlist',
        );
        return;
      }
      assert.equal(r.suppressEcoServer, false);
      assert.deepEqual(r.explicitCapabilities, [...capabilities]);
      const decision = resolveEcoSessionPolicy({
        ecoEnabled: true,
        projectPresent: true,
        explicitCapabilities: r.explicitCapabilities,
      });
      assert.deepEqual([...decision.capabilities], [...capabilities]);
      assert.deepEqual([...decision.toolNames], [...tools]);
      assert.equal(decision.fallbackUsed, false);
      if (bundle === 'ALL') {
        // JV-15/JV-22: ALL resolves the ordinary ALL6 exposure — not
        // narrowed, no allowlist env, byte-identical wire to before.
        assert.equal(decision.narrowed, false);
        const bound = ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\s.js', {
          explicitCapabilities: r.explicitCapabilities,
        });
        assert.ok(bound);
        assert.equal('MUXCODE_ECO_TOOL_ALLOWLIST' in bound!.servers['muxcode-eco']!.env!, false);
      } else {
        assert.equal(decision.narrowed, true);
        const bound = ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\s.js', {
          explicitCapabilities: r.explicitCapabilities,
        });
        assert.equal(
          bound!.servers['muxcode-eco']!.env!['MUXCODE_ECO_TOOL_ALLOWLIST'],
          tools.join(','),
        );
      }
    });
  }
  it('the mapping covers exactly the spec table and nothing else', () => {
    assert.deepEqual(
      Object.keys(SAVINGS_BUNDLE_CAPABILITIES).slice().sort(),
      [...SAVINGS_BUNDLES].slice().sort(),
    );
    for (const b of SAVINGS_BUNDLES) {
      for (const c of SAVINGS_BUNDLE_CAPABILITIES[b])
        assert.ok((ECO_CAPABILITIES as readonly string[]).includes(c), `${b}:${c} is canonical`);
    }
    assert.equal(isSavingsBundle('EDIT_VERIFY'), true);
    assert.equal(isSavingsBundle('bogus'), false);
    assert.deepEqual(savingsToolNames(['read', 'test']), ['eco_read_file', 'eco_run_test']);
  });
});

describe('JV-16: canonical Phase-3 declarations unchanged', () => {
  it('mapped names are exactly the canonical capability->tool table', () => {
    for (const c of ECO_CAPABILITIES)
      assert.ok(ECO_MCP_TOOL_NAMES.includes(ECO_CAPABILITY_TOOL[c]));
    assert.deepEqual(
      Object.values(ECO_CAPABILITY_TOOL).slice().sort(),
      [...ECO_MCP_TOOL_NAMES].slice().sort(),
    );
    // Capability ordering stays canonical for every bundle: subsets are
    // filtered from ECO_CAPABILITIES order, never reordered by Jev.
    for (const b of SAVINGS_BUNDLES) {
      const caps = SAVINGS_BUNDLE_CAPABILITIES[b];
      const order = ECO_CAPABILITIES.filter((c) => caps.includes(c));
      assert.deepEqual([...caps], [...order], `${b} keeps canonical order`);
    }
  });
});

describe('JV-17/JV-18/JV-24: provider-neutral, no model-specific branching', () => {
  it('JV-17 decision law carries no MiniCPM/model identifiers', () => {
    const src =
      resolveAdaptiveEcoCapabilities.toString() +
      emitAdaptiveSavingsDecision.toString() +
      savingsToolNames.toString();
    assert.ok(
      !/minicpm|spark|gguf|llama|qwen|gpt[-_]?[0-9o]|claude/i.test(src),
      'no model-specific branching in the decision law',
    );
  });
  it('JV-18 no primary-provider branching in the decision law', () => {
    const src = resolveAdaptiveEcoCapabilities.toString();
    assert.ok(
      !/\b(muse|codex|copilot|openai|github|anthropic|hostService|primaryModel)\b/i.test(src),
      'no primary-provider branching',
    );
  });
  it('JV-24 the provider seam is replaceable without touching the policy', async () => {
    const a = new StubProvider('provider-a', { bundle: 'VERIFY', confidence: 0.9 });
    const b = new StubProvider('provider-b', { bundle: 'VERIFY', confidence: 0.9 });
    for (const p of [a, b]) {
      const r = await resolveAdaptiveEcoCapabilities(gate({ provider: p }));
      assert.deepEqual(r.explicitCapabilities, ['read', 'test']);
      assert.equal(r.decision?.provider, p.id);
    }
    // A backend-mediated provider (Desktop -> MuxCode backend -> service)
    // needs no shape change: the interface is one async decide() call.
    const backendStub: SavingsDecisionProvider = {
      id: 'muxcode-backend',
      decide: async () => decisionResult({ provider: 'muxcode-backend', bundle: 'READ', confidence: 1 }),
    };
    const r = await resolveAdaptiveEcoCapabilities(gate({ provider: backendStub }));
    assert.deepEqual(r.explicitCapabilities, ['read']);
  });
});

describe('JV-19: the API key never enters renderer/settings/log surfaces', () => {
  const KEY = 'sk-test-secret-0123456789abcdef';
  it('the key is not serializable from the provider object', () => {
    const provider = new JevSavingsProvider({ apiKey: KEY });
    const serialized = JSON.stringify(provider);
    assert.ok(!serialized.includes(KEY), 'key absent from serialization');
    assert.ok(!serialized.toLowerCase().includes('apikey'));
    assert.ok(!Object.keys(provider).some((k) => /key|token|secret/i.test(k)));
  });
  it('the key never appears in the request body or telemetry', async () => {
    const captured: { url: string; init: RequestInit }[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      captured.push({ url: String(url), init: init! });
      return new Response(
        JSON.stringify({
          model: 'jev-x',
          answers: {
            capability_bundle: { type: 'choice', choice: 'READ', confidence: 0.9, probabilities: { READ: 1 } },
          },
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };
    const provider = new JevSavingsProvider({ apiKey: KEY, fetchFn });
    const result = await provider.decide({
      userRequest: 'Read probe.txt please',
      projectAttached: true,
      ecoAvailable: true,
    });
    assert.equal(captured.length, 1);
    const call = captured[0]!;
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers['Authorization'], `Bearer ${KEY}`);
    assert.ok(!String(call.init.body).includes(KEY), 'key not in request body');
    assert.ok(!String(call.url).includes(KEY), 'key not in URL');
    assert.ok(!JSON.stringify(result).includes(KEY), 'key not in result');
    const { lines } = captureStderr(() =>
      emitAdaptiveSavingsDecision({
        adaptiveSavingsEnabled: true,
        decision: result,
        resolvedCapabilities: ['read'],
        promptSha256: 'a'.repeat(64),
        promptBytes: 23,
      }),
    );
    assert.equal(lines.length, 1);
    assert.ok(!lines[0]!.includes(KEY), 'key absent from telemetry');
    assert.ok(!lines[0]!.includes('Authorization'), 'no auth header in telemetry');
    assert.ok(!lines[0]!.includes('Read probe.txt'), 'prompt text never logged');
  });
  it('decision result shape carries no credential fields', () => {
    // inputTokens/outputTokens are required usage metadata (spec §11);
    // what must be absent is anything that could carry the API secret.
    for (const key of Object.keys(decisionResult())) {
      assert.ok(
        !/api.?key|secret|authorization|credential|bearer|password/i.test(key),
        `no credential-shaped field ${key}`,
      );
    }
  });
});

describe('JV-20: no extra primary-model round is introduced', () => {
  it('one decision per session-open, fully resolved before the binding exists', async () => {
    const provider = new StubProvider('jev', { bundle: 'READ', confidence: 0.95 });
    const order: string[] = [];
    const timed: SavingsDecisionProvider = {
      id: 'jev',
      decide: async (input) => {
        order.push('decide');
        return provider.decide(input);
      },
    };
    const r = await resolveAdaptiveEcoCapabilities(gate({ provider: timed }));
    order.push('bind');
    const bound = ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\s.js', {
      explicitCapabilities: r.explicitCapabilities,
    });
    order.push('first-primary-request');
    assert.ok(bound !== null);
    assert.deepEqual(order, ['decide', 'bind', 'first-primary-request']);
    assert.equal(provider.calls.length, 1, 'exactly one decision call');
  });
  it('the decision modules never reference the primary session/turn path', () => {
    const src =
      resolveAdaptiveEcoCapabilities.toString() +
      emitAdaptiveSavingsDecision.toString() +
      JevSavingsProvider.prototype.decide.toString();
    assert.ok(
      !/sendTurn|openSession|session\/start|turn\/start|hostService|HostService/.test(src),
      'no primary session or turn calls inside the decision layer',
    );
  });
});

describe('JV-21: the Adaptive Savings toggle persists', () => {
  it('validatePreferences accepts, defaults, and round-trips the flag', () => {
    const base = {
      master: false,
      assist: { enabled: false, mode: 'balanced' },
      eco: { enabled: true, gpu: false },
      high: { enabled: true, gpu: false },
      localChat: { high: { gpu: false }, ecoReviewer: { enabled: false, gpu: false } },
    };
    const legacy = validatePreferences(base);
    assert.equal(legacy.eco.adaptiveSavings, false, 'missing key defaults OFF');
    const on = validatePreferences({
      ...base,
      eco: { enabled: true, gpu: false, adaptiveSavings: true },
    });
    assert.equal(on.eco.adaptiveSavings, true);
    const roundTrip = validatePreferences(JSON.parse(JSON.stringify(on)));
    assert.equal(roundTrip.eco.adaptiveSavings, true);
    assert.throws(
      () =>
        validatePreferences({
          ...base,
          eco: { enabled: true, gpu: false, adaptiveSavings: 'yes' },
        }),
      /INVALID_MODEL_PREFERENCES|UNKNOWN_ARGUMENT/,
    );
    assert.throws(
      () => validatePreferences({ ...base, eco: { enabled: true, gpu: false, jev: true } }),
      /UNKNOWN_ARGUMENT/,
    );
    // The high-model object never grows the Eco-only flag.
    assert.equal('adaptiveSavings' in legacy.high, false);
  });
});

describe('JV-22: the ordinary ALL6 fallback remains functional', () => {
  it('fallback resolution produces the ordinary ALL6 binding', async () => {
    const r = await resolveAdaptiveEcoCapabilities(
      gate({ provider: new StubProvider('jev', {}, new SavingsDecisionError('timeout')) }),
    );
    const bound = ecoMcpServersForSession(true, 'C:\\proj', 'C:\\app\\s.js', {
      explicitCapabilities: r.explicitCapabilities,
    });
    assert.ok(bound !== null);
    assert.equal(bound!.toolDecision.narrowed, false);
    assert.deepEqual([...bound!.toolDecision.toolNames], [...ECO_MCP_TOOL_NAMES]);
    assert.equal('MUXCODE_ECO_TOOL_ALLOWLIST' in bound!.servers['muxcode-eco']!.env!, false);
  });
});

describe('telemetry: one bounded honest record per decision', () => {
  it('emit carries decision facts, never prompts or secrets', () => {
    const { lines } = captureStderr(() =>
      emitAdaptiveSavingsDecision({
        adaptiveSavingsEnabled: true,
        decision: decisionResult({ bundle: 'EDIT_VERIFY', confidence: 0.88 }),
        resolvedCapabilities: SAVINGS_BUNDLE_CAPABILITIES.EDIT_VERIFY,
        promptSha256: 'b'.repeat(64),
        promptBytes: 42,
      }),
    );
    const e = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.equal(e['event'], 'adaptive_savings_decision');
    assert.equal(e['adaptiveSavingsEnabled'], true);
    assert.equal(e['decisionProvider'], 'stub');
    assert.equal(e['decisionModel'], 'stub-1');
    assert.equal(e['decisionBundle'], 'EDIT_VERIFY');
    assert.equal(e['decisionConfidence'], 0.88);
    assert.equal(e['decisionLatencyMs'], 12);
    assert.equal(e['decisionInputTokens'], 100);
    assert.equal(e['decisionOutputTokens'], 20);
    assert.equal(e['fallbackUsed'], false);
    assert.equal(e['fallbackReason'], null);
    assert.deepEqual(e['resolvedCapabilities'], ['read', 'write', 'patch', 'test']);
    assert.deepEqual(
      e['exposedEcoToolNames'],
      ['eco_read_file', 'eco_write_file', 'eco_patch_file', 'eco_run_test'],
    );
    assert.equal(e['promptSha256'], 'b'.repeat(64));
    assert.equal(e['promptBytes'], 42);
  });
  it('the request body is the minimal structured state only', () => {
    const body = jevRequestBody({
      userRequest: 'Change note.md heading',
      projectAttached: true,
      ecoAvailable: true,
    });
    assert.equal(body.model, 'jev-latest');
    assert.ok(body.state.includes('User request:\nChange note.md heading'));
    assert.ok(body.state.includes('Project attached: true'));
    assert.ok(body.state.includes('Eco available: true'));
    const q = body.questions['capability_bundle'] as Record<string, unknown>;
    assert.equal(q['type'], 'choice');
    const criteria = q['criteria'] as Record<string, string>;
    assert.deepEqual(Object.keys(criteria).sort(), [...SAVINGS_BUNDLES].sort());
  });
});
