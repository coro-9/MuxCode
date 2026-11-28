// Skill-scoped tool profiles (beta.12.2). A selected Skill defines a
// precise professional toolbelt: preferred order, allowed set, and
// disallowed families for the turn. The Host enforces these capabilities;
// MU-1 remains the planner and chooses within them. Only what the five
// built-in Skills need — no generic policy framework.

/** Typed Host refusal when a skill turn requests an inapplicable tool. */
export const TOOL_NOT_APPLICABLE_TO_SKILL = 'TOOL_NOT_APPLICABLE_TO_SKILL';

/** Clean stop when the model repeats disallowed requests after correction. */
export const SKILL_TOOL_POLICY_LIMIT = 'SKILL_TOOL_POLICY';

/**
 * Typed non-failure when requested evidence is already complete and an
 * extra probe on covered scope is declined. Never an execution failure.
 */
export const EVIDENCE_ALREADY_SUFFICIENT = 'EVIDENCE_ALREADY_SUFFICIENT';

const CORRECTABLE_MARKERS = [
  'READ_RANGE_TOO_LARGE',
  'INVALID_READ_RANGE',
  'INVALID_INTEGER',
  'INVALID_RANGE',
  'INVALID_TEXT',
  'UNKNOWN_ARGUMENT',
  'RANGE_OUTSIDE_FILE',
];

/**
 * True when a tool error is a typed input correction: the tool never
 * executed, so it is not an execution failure, never counts toward the
 * consecutive-failure breaker, and never terminally fails an evidence
 * requirement.
 */
export function isCorrectableInputError(detail: unknown): boolean {
  const s = typeof detail === 'string' ? detail : '';
  return CORRECTABLE_MARKERS.some((m) => s.includes(m));
}

export interface SkillToolProfile {
  readonly skillId: string;
  /** Ordered preference for discovery; also the schema branch order. */
  readonly preferred: readonly string[];
  /** Full allowlist for the turn (always includes 'answer'). */
  readonly allowed: readonly string[];
  /** Refused with TOOL_NOT_APPLICABLE_TO_SKILL, never executed. */
  readonly disallowed: readonly string[];
  /** Evidence-repair budget for the one bounded repair phase (0 = none). */
  readonly repairBudget: number;
}

const CODE_TOOLS = [
  'find_symbol',
  'find_import',
  'outline_file',
  'structural_search',
  'search_repo',
  'read_file_range',
  'find_files',
] as const;

const HISTORY_TOOLS = ['git_log', 'git_file_at'] as const;

const DATA_TOOLS = ['query_json', 'query_yaml', 'query_sqlite'] as const;

const PROFILES: Record<string, SkillToolProfile> = {
  'code-trace': {
    skillId: 'code-trace',
    preferred: [...CODE_TOOLS, ...HISTORY_TOOLS],
    allowed: ['answer', ...CODE_TOOLS, ...HISTORY_TOOLS],
    disallowed: [...DATA_TOOLS],
    repairBudget: 2,
  },
  'verify-review': {
    skillId: 'verify-review',
    // Reads first: a review judges only what Host actually read.
    preferred: ['read_file_range', ...CODE_TOOLS, ...HISTORY_TOOLS],
    allowed: ['answer', 'read_file_range', ...CODE_TOOLS, ...DATA_TOOLS, ...HISTORY_TOOLS],
    disallowed: [],
    repairBudget: 3,
  },
  // The remaining built-ins keep the full read belt with no guard.
  'precision-search': {
    skillId: 'precision-search',
    preferred: ['search_repo', 'structural_search', 'find_files', 'read_file_range'],
    allowed: [
      'answer', ...CODE_TOOLS, ...DATA_TOOLS, ...HISTORY_TOOLS,
    ],
    disallowed: [],
    repairBudget: 0,
  },
  'debug-fix': {
    skillId: 'debug-fix',
    preferred: ['read_file_range', 'search_repo', 'structural_search', 'find_symbol'],
    allowed: [
      'answer', ...CODE_TOOLS, ...DATA_TOOLS, ...HISTORY_TOOLS,
    ],
    disallowed: [],
    repairBudget: 0,
  },
  'minimal-patch': {
    skillId: 'minimal-patch',
    preferred: ['read_file_range', 'find_symbol', 'search_repo'],
    allowed: [
      'answer', ...CODE_TOOLS, ...DATA_TOOLS, ...HISTORY_TOOLS,
    ],
    disallowed: [],
    repairBudget: 0,
  },
};

export function skillToolProfile(skillId: string | undefined | null): SkillToolProfile | null {
  if (!skillId) return null;
  return PROFILES[skillId] ?? null;
}

// ── Structured-data exception (deterministic, no LLM) ────────────────────
// query_* tools stay disallowed for code tracing UNLESS the trace target
// itself lives in a structured data/config format. The task text decides,
// never model whim: an explicit data-format path or a data-value question.

const DATA_EXT = /\.(json|yaml|yml|sqlite|sqlite3?|db|toml|ini|cfg|conf)\b/i;
const DATA_WORDS = /\b(json|yaml|yml|sqlite|config|configuration)\b/i;

/** True when the task itself targets structured data/config content. */
export function structuredDataRelevant(task: unknown): boolean {
  if (typeof task !== 'string') return false;
  return DATA_EXT.test(task) || (DATA_WORDS.test(task) && /\b(value|key|field|table|query|where|from)\b/i.test(task));
}

/** Allowed set for a skill turn, with the data exception applied. */
export function allowedToolsFor(profile: SkillToolProfile | null, task: string): Set<string> {
  if (!profile) return new Set();
  const allowed = new Set(profile.allowed);
  if (profile.disallowed.length && structuredDataRelevant(task)) {
    for (const tool of profile.disallowed) allowed.add(tool);
  }
  return allowed;
}

// ── Material file detection (deterministic, no LLM) ──────────────────────
// Identifies explicitly named or directly referenced files in a review
// request so the Host can require their acquisition before completeness.

const PATH_TOKEN =
  /[A-Za-z0-9_@.+-]+(?:[\\/][A-Za-z0-9_@.+-]+)+\.(?:tsx?|jsx?|mjs|cjs|json|ya?ml|toml|md|txt|css|html|sql|ps1|sh|py|rs|go|java|cs|cpp|hpp|c|h)\b/g;
const BARE_TOKEN =
  /(?:^|[\s"'`(\[])([A-Za-z0-9_@+-]+\.(?:tsx?|jsx?|mjs|cjs|json|ya?ml|toml|md|txt|css|html|sql|ps1|sh|py|rs|go|java|cs|cpp|hpp|c|h))\b/g;

function candidates(task: string): string[] {
  const found = new Set<string>();
  for (const m of task.matchAll(PATH_TOKEN)) found.add(m[0].replace(/\\/g, '/'));
  for (const m of task.matchAll(BARE_TOKEN)) found.add(m[1]);
  return [...found].slice(0, 12);
}

/**
 * Explicitly named material files, resolved against the project inventory
 * when available: exact relative match wins, else a unique basename match,
 * else a raw slash-path is kept as stated. Deterministic; capped at 8.
 */
export function materialFiles(task: unknown, inventory: readonly string[] = []): string[] {
  if (typeof task !== 'string' || !task.trim()) return [];
  const lower = new Map(inventory.map((f) => [f.toLowerCase(), f] as const));
  const byBase = new Map<string, string[]>();
  for (const f of inventory) {
    const base = f.split('/').pop()!.toLowerCase();
    byBase.set(base, [...(byBase.get(base) ?? []), f]);
  }
  const out: string[] = [];
  for (const raw of candidates(task)) {
    const hit = lower.get(raw.toLowerCase());
    if (hit) {
      if (!out.includes(hit)) out.push(hit);
      continue;
    }
    const base = raw.split('/').pop()!.toLowerCase();
    const uniq = byBase.get(base);
    if (uniq && uniq.length === 1 && !out.includes(uniq[0])) {
      out.push(uniq[0]);
      continue;
    }
    if (raw.includes('/') && !out.includes(raw)) out.push(raw);
  }
  return out.slice(0, 8);
}

// ── Scope tokens + trace evidence sufficiency (beta.12.3) ────────────────
// Deterministic scope vocabulary: significant tokens of a tool target
// (file stem, directory, identifier). Generic words never count as scope,
// so a probe is only "covered" when the SAME concrete scope was already
// established by another successful Host event.

const SCOPE_STOP = new Set([
  'the', 'and', 'for', 'not', 'found', 'additional', 'caller', 'callers',
  'reference', 'references', 'match', 'matches', 'search', 'searched',
  'directory', 'directories', 'folder', 'file', 'files', 'where',
  'defined', 'definition', 'imports', 'import', 'trace', 'helper', 'with',
  'from', 'that', 'this', 'all', 'any', 'src', 'test', 'tests',
  // Extensions are never scope: 'readme.txt' scopes as {legacy, readme}.
  'txt', 'json', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'sql', 'html',
  'css', 'scss', 'xml', 'csv', 'jsx', 'tsx', 'mjs', 'cjs', 'ps1', 'sh',
]);

/** Significant lowercase tokens (len>=3) of a tool target or claim. */
export function scopeTokens(target: unknown): Set<string> {
  const out = new Set<string>();
  if (typeof target !== 'string') return out;
  for (const t of target.toLowerCase().split(/[^a-z0-9]+/))
    if (t.length >= 3 && !SCOPE_STOP.has(t)) out.add(t);
  return out;
}

/**
 * Secondary named scopes in a task: explicit `<name> directory|folder`
 * phrases and slash-path prefixes. `src` is generic and never required.
 */
export function secondaryScopes(task: string): string[] {
  const out = new Set<string>();
  if (typeof task !== 'string') return [];
  for (const m of task.matchAll(/([\w@.+-]+)\s+(?:directory|folder|directories|subtree|area)\b/gi))
    out.add(m[1].toLowerCase());
  for (const m of task.matchAll(/([\w@.+-]+)\//g)) out.add(m[1].toLowerCase());
  return [...out].filter((s) => s.length >= 2 && !SCOPE_STOP.has(s));
}

export interface TraceSufficiency {
  /** Record a successful Host tool execution. */
  observe(tool: string, args: Record<string, unknown>): void;
  /** True once every requested trace dimension has a completed outcome. */
  done(): boolean;
  /** True when every scope token of a target was already covered. */
  covered(target: string): boolean;
}

/**
 * Live evidence-sufficiency gate for a code-trace turn: definition
 * dimension, caller/reference dimension when requested, material files
 * named in the task, and named secondary scopes (e.g. "the legacy
 * directory"). Observed ONLY from successful Host executions — the model
 * never self-certifies sufficiency.
 */
export function traceSufficiency(
  task: string,
  inventory: readonly string[],
): TraceSufficiency {
  const callerWanted = /\bcallers?\b|\breferences?\b/i.test(task);
  const materialNeeded = materialFiles(task, inventory).map((p) =>
    p.split('/').pop()!.toLowerCase(),
  );
  const scopeNeeded = secondaryScopes(task);
  const coveredTokens = new Set<string>();
  const materialDone = new Set<string>();
  const scopeDone = new Set<string>();
  let def = false;
  let caller = false;
  return {
    observe(tool, args) {
      const target = String(args.path ?? args.query ?? args.pattern ?? '');
      for (const t of scopeTokens(target)) coveredTokens.add(t);
      if (DEFINITION_OPS.has(tool)) def = true;
      if (CALLER_OPS.has(tool)) caller = true;
      const lower = target.toLowerCase();
      for (const m of materialNeeded) if (lower.includes(m)) materialDone.add(m);
      for (const s of scopeNeeded) if (lower.includes(s)) scopeDone.add(s);
    },
    done() {
      return (
        def &&
        (!callerWanted || caller) &&
        materialNeeded.every((m) => materialDone.has(m)) &&
        scopeNeeded.every((s) => scopeDone.has(s))
      );
    },
    covered(target) {
      const t = [...scopeTokens(target)];
      return t.length > 0 && t.every((x) => coveredTokens.has(x));
    },
  };
}

// ── Tool-event materiality (beta.12.3) ───────────────────────────────────
// Deterministic Host-side classification — MU-1 never self-declares it.
// REQUIRED_EVIDENCE / SUPPORTING_EVIDENCE failures still demand
// acknowledgment; REDUNDANT and POLICY_REJECTED events do not.

export type EventMateriality =
  | 'REQUIRED_EVIDENCE'
  | 'SUPPORTING_EVIDENCE'
  | 'REDUNDANT'
  | 'POLICY_REJECTED';

const POLICY_MARKERS = [
  TOOL_NOT_APPLICABLE_TO_SKILL,
  EVIDENCE_ALREADY_SUFFICIENT,
  SKILL_TOOL_POLICY_LIMIT,
];

/**
 * Classify one Host tool event. An event is REDUNDANT only when every
 * concrete scope token of its target was already established by a
 * different completed Host event AND required evidence exists (a Host
 * source ref or a completed definition probe). Everything else stays
 * material: definition ops and requested caller/reference dimensions are
 * REQUIRED_EVIDENCE, the rest SUPPORTING_EVIDENCE.
 */
export function toolEventMateriality(
  event: {
    operation: string;
    target?: string;
    error?: string;
    status?: string;
  },
  all: readonly { operation: string; target?: string; status?: string }[],
  skillId: string | null,
  sourceRefCount: number,
  task = '',
): EventMateriality {
  const err = event.error ?? '';
  if (POLICY_MARKERS.some((m) => err.includes(m))) return 'POLICY_REJECTED';
  if (skillId !== 'code-trace')
    return sourceRefCount > 0 ? 'SUPPORTING_EVIDENCE' : 'REQUIRED_EVIDENCE';
  const tokens = [...scopeTokens(event.target)];
  const established =
    sourceRefCount > 0 ||
    all.some(
      (o) => o !== event && o.status === 'OK' && DEFINITION_OPS.has(o.operation),
    );
  const covered =
    tokens.length > 0 &&
    tokens.every((t) =>
      all.some(
        (o) =>
          o !== event &&
          (o.status === 'OK' || o.status === 'NOT_FOUND') &&
          scopeTokens(o.target).has(t),
      ),
    );
  // An op serving a REQUIRED dimension (definition; caller/reference when
  // the task asks) is redundant only when that dimension already has a
  // completed outcome from a different event AND the probe's scope was
  // covered — a failed caller search on a covered identifier is still
  // required evidence, not noise.
  const callerWanted = /\bcallers?\b|\breferences?\b/i.test(task);
  const dimOps = DEFINITION_OPS.has(event.operation)
    ? DEFINITION_OPS
    : CALLER_OPS.has(event.operation) && callerWanted
      ? CALLER_OPS
      : null;
  if (dimOps) {
    const dimDone = all.some(
      (o) =>
        o !== event &&
        dimOps.has(o.operation) &&
        (o.status === 'OK' || o.status === 'NOT_FOUND'),
    );
    return dimDone && covered ? 'REDUNDANT' : 'REQUIRED_EVIDENCE';
  }
  return covered && established ? 'REDUNDANT' : 'SUPPORTING_EVIDENCE';
}

// ── Deterministic range hints for bounded repair (beta.12.3) ────────────

export interface RangeHint {
  start: number;
  end: number;
}

/** Last lineStart a prior step requested for a path, or null. */
export function requestedStartFor(
  priorSteps: readonly unknown[],
  path: string,
): number | null {
  const base = path.split('/').pop()!.toLowerCase();
  let start: number | null = null;
  for (const raw of priorSteps) {
    const s = raw as {
      intent?: { tool?: string; arguments?: Record<string, unknown> };
    };
    if (s.intent?.tool !== 'read_file_range') continue;
    if (!String(s.intent.arguments?.path ?? '').toLowerCase().includes(base))
      continue;
    const v = Number(s.intent.arguments?.lineStart);
    if (Number.isInteger(v) && v >= 1) start = v;
  }
  return start;
}

/**
 * Strongest deterministic hint for which window of a material file
 * matters: an explicit user line/range in the task first, then a prior
 * Host search hit or symbol range for that path. Always a <=120-line
 * window; null when no precise hint exists.
 */
export function materialRangeHint(
  path: string,
  task: string,
  priorSteps: readonly unknown[] = [],
): RangeHint | null {
  const variants = [path, path.split('/').pop() ?? path]
    .filter((v, i, a) => v && a.indexOf(v) === i)
    .map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  for (const v of variants) {
    const m = task.match(
      new RegExp(v + '(?::|#L)(\\d+)(?:[-–](?:L)?(\\d+))?', 'i'),
    );
    if (m) {
      const start = Math.max(1, Number(m[1]));
      return { start, end: Math.min(m[2] ? Number(m[2]) : start + 39, start + 119) };
    }
  }
  const base = path.split('/').pop()!.toLowerCase();
  const windowAt = (line: number): RangeHint => {
    const start = Math.max(1, line - 10);
    return { start, end: Math.min(line + 30, start + 119) };
  };
  for (const raw of priorSteps) {
    const r = (
      raw as {
        result?: {
          path?: string;
          lineStart?: number;
          matches?: {
            path?: string;
            symbol?: { range?: { start?: { line?: number } } };
            range?: { start?: { line?: number } };
          }[];
          files?: {
            path?: string;
            symbols?: { range?: { start?: { line?: number } } }[];
          }[];
        };
      }
    ).result;
    for (const m of r?.matches ?? []) {
      if (!m.path?.toLowerCase().endsWith(base)) continue;
      const line = m.symbol?.range?.start?.line ?? m.range?.start?.line;
      if (line) return windowAt(line);
    }
    for (const f of r?.files ?? []) {
      if (!f.path?.toLowerCase().endsWith(base)) continue;
      const line = f.symbols?.[0]?.range?.start?.line;
      if (line) return windowAt(line);
    }
    if (r?.path?.toLowerCase().endsWith(base) && Number.isInteger(r.lineStart))
      return { start: r.lineStart!, end: r.lineStart! + 119 };
  }
  return null;
}

// ── Evidence checklist + one bounded repair request ──────────────────────
// Derived ONLY from Host tool events and source refs — never from model
// self-certification. Missing categories become ONE bounded read-only
// repair phase; the deterministic verifier still judges the final state.

export interface EvidenceGap {
  readonly kind: 'definition' | 'caller-search' | 'material-read';
  /** Human/model-readable instruction for the repair phase. */
  readonly detail: string;
  /** Tools the repair phase may use for this gap. */
  readonly tryTools: readonly string[];
  /** Material path for material-read gaps. */
  readonly path?: string;
  /**
   * True when a prior attempt failed on correctable arguments only: the
   * requirement is unresolved, not failed — the Host may mechanically
   * normalize the bounds ONCE before any model-corrected request.
   */
  readonly correctable?: boolean;
}

const DEFINITION_OPS = new Set(['find_symbol', 'outline_file', 'find_import']);
// Reference-finding ops: a bare definition lookup does NOT cover callers.
const CALLER_OPS = new Set([
  'search_repo',
  'structural_search',
  'find_import',
  'find_files',
]);
const READ_OPS = new Set([
  'read_file_range',
  'outline_file',
  'git_file_at',
  'search_repo',
  'structural_search',
  'find_symbol',
  'find_import',
  'find_files',
  'query_json',
  'query_yaml',
  'query_sqlite',
]);

interface TurnEvent {
  readonly operation: string;
  readonly target?: string;
  readonly status: string;
  readonly error?: string;
}

/**
 * Missing required evidence for a skill turn, capped to the skill's repair
 * budget. Empty array = complete (or no contract for this skill). Events
 * that already ran — including FAILED ones — are NOT re-requested: a
 * failure is acknowledged downstream, never retried endlessly.
 */
export function evidenceRepairRequest(
  skillId: string | undefined | null,
  task: string,
  sourcePaths: readonly string[],
  events: readonly TurnEvent[],
  inventory: readonly string[] = [],
): EvidenceGap[] {
  const profile = skillToolProfile(skillId);
  if (!profile || profile.repairBudget <= 0) return [];
  const gaps: EvidenceGap[] = [];
  const ran = (ops: ReadonlySet<string>): TurnEvent[] =>
    events.filter((e) => ops.has(e.operation) && e.status !== 'CANCELLED');

  if (skillId === 'code-trace') {
    const definitionRan = ran(DEFINITION_OPS).length > 0;
    if (sourcePaths.length === 0 && !definitionRan) {
      gaps.push({
        kind: 'definition',
        detail: 'Locate the trace target definition (or prove it missing) with find_symbol/outline_file, then read its range.',
        tryTools: ['find_symbol', 'outline_file', 'read_file_range'],
      });
    }
    if (/\bcallers?\b/i.test(task) && ran(CALLER_OPS).length === 0) {
      gaps.push({
        kind: 'caller-search',
        detail: 'The request asks for callers: run a reference search (search_repo/structural_search) before claiming anything about callers.',
        tryTools: ['search_repo', 'structural_search', 'find_symbol'],
      });
    }
  } else if (skillId === 'verify-review') {
    for (const path of materialFiles(task, inventory)) {
      const base = path.split('/').pop()!.toLowerCase();
      const attempts = ran(READ_OPS).filter((e) =>
        (e.target ?? '').toLowerCase().includes(base),
      );
      // ACQUIRED only by a successful Host read — a path mention, an
      // outline glimpse, or an oversized/correctable attempt never counts.
      if (attempts.some((e) => e.status === 'OK')) continue;
      // A non-correctable terminal failure (missing file, denied path,
      // binary/oversize skip) is evidence truly unavailable: it is
      // acknowledged downstream, never retried here.
      const terminal = attempts.some(
        (e) => e.status === 'FAILED' && !isCorrectableInputError(e.error),
      );
      if (terminal) continue;
      const correctable = attempts.some(
        (e) => e.status === 'FAILED' && isCorrectableInputError(e.error),
      );
      gaps.push({
        kind: 'material-read',
        detail: `Read the material file ${path} with read_file_range before claiming the review is complete.`,
        tryTools: ['read_file_range'],
        path,
        ...(correctable ? { correctable: true } : {}),
      });
    }
  }
  return gaps.slice(0, profile.repairBudget);
}
