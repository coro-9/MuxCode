// MuxCode first-party bundled skills (MUX-04 connected-provider repair).
//
// Fifteen instruction-only SKILL.md definitions authored by MuxCode (five per
// provider). They ship embedded in the app bundles (no download, no paid
// call to populate UI) and become visible/eligible only on correct
// auth/context. Runtime application happens exclusively through each
// owning provider's supported mechanism; see providers/bundled-skill-store
// (main) and skill-ownership (renderer). Never labeled official vendor
// skills. License: MIT (MuxCode), like the repository.

import type { ProviderId } from './providers.js';

export type BundledSkillTarget = 'muse' | 'codex' | 'copilot' | 'kimi' | 'grok';

/** One bundled definition: stable identity plus the exact SKILL.md text. */
export interface BundledSkillDef {
  readonly id: string;
  readonly provider: BundledSkillTarget;
  readonly version: string;
  readonly source: 'MuxCode bundled';
  readonly license: string;
  readonly scope: string;
  /** Exact SKILL.md document (vendor-compatible frontmatter + body). */
  readonly skmd: string;
  /** sha256 hex of skmd (UTF-8), recorded at author time. */
  readonly sha256: string;
}

export const BUNDLED_SKILLS_VERSION = 1;

const MIT = 'MIT (MuxCode)';

function def(
  id: string,
  provider: BundledSkillTarget,
  version: string,
  scope: string,
  sha256: string,
  skmd: string,
): BundledSkillDef {
  return { id, provider, version, source: 'MuxCode bundled', license: MIT, scope, skmd, sha256 };
}

export const BUNDLED_SKILLS: readonly BundledSkillDef[] = [
  def("muse-repo-map", 'muse', '1.0.0', 'All supported models', '2430ae7db0b0d810bb466e6bf2e1c41f2d12ea6e2a7d1b7634b12f1fbe36789a', "---\nname: muse-repo-map\ndescription: Map a repository and its execution boundaries before changing Muse-assisted code.\n---\n# Muse Repo Map\n\nBuild a read-only map of the code relevant to the request.\n\n1. Find the entrypoints and trace their callers, imports, and data contracts.\n2. Identify which modules own validation, persistence, error handling, and tests.\n3. Distinguish authored source from generated files, dependencies, and fixtures.\n4. Report paths, symbols, their roles, and unresolved questions with evidence.\n5. Keep this investigation read-only; do not change code or configuration.\n"),
  def("muse-test-triage", 'muse', '1.0.0', 'All supported models', 'b296e586ebbbc8f529cc20b3a444069144f9347df7a4349c4fb9b8f457ef569b', "---\nname: muse-test-triage\ndescription: Turn test or build failures into a focused, evidence-backed investigation.\n---\n# Muse Test Triage\n\nNarrow the failure before proposing a fix.\n\n1. Record the exact failing command, exit result, and first meaningful error.\n2. Compare the expected and observed behavior using the smallest useful excerpt.\n3. Separate environment problems from product defects using concrete evidence.\n4. Trace the affected assertion and code path; list the cheapest next checks.\n5. Finish with the leading hypothesis and the check that would disprove it.\nDo not edit code as part of triage unless the user also requested a fix.\n"),
  def("muse-focused-review", 'muse', '1.0.0', 'All supported models', '18d7382345de247460adc610abc5eebb0c5920b685753a4e94edcaef8813d508', "---\nname: muse-focused-review\ndescription: Review a scoped diff for correctness, security, and missing regression coverage.\n---\n# Muse Focused Review\n\nReview the requested change within its stated scope.\n\n1. Read the diff and the callers needed to understand changed behavior.\n2. Check boundary inputs, ownership, error paths, and persisted contracts.\n3. Identify actionable correctness or security defects with file and line evidence.\n4. For each defect, give a concrete trigger and the resulting user impact.\n5. Name missing regression tests and distinguish findings from open questions.\nDo not modify the reviewed files or manufacture findings to fill a quota.\n"),
  def("muse-refactor-safety", 'muse', '1.0.0', 'All supported models', 'c469cc5c3af115ac1822f35247e9b05d1072610142f1139462969881dc0e3e49', "---\nname: muse-refactor-safety\ndescription: Plan a refactor around preserved contracts, incremental changes, and verification.\n---\n# Muse Refactor Safety\n\nDefine a safe refactor before moving implementation.\n\n1. State the public behavior and stored formats that must remain stable.\n2. Map affected symbols, callers, tests, and lifecycle or permission boundaries.\n3. Split the change into small steps with independently verifiable outcomes.\n4. Specify the checks that demonstrate each invariant still holds.\n5. Identify rollback points and separate intentional behavior changes from cleanup.\nAvoid unrelated improvements and preserve existing user work.\n"),
  def("muse-release-readiness", 'muse', '1.0.0', 'All supported models', '5c7c17a69291e0cae03d42bf1c3e1f3a757ba0b5ee11e6e97b9585a717561346', "---\nname: muse-release-readiness\ndescription: Assess release readiness from actual build, test, package, and review evidence.\n---\n# Muse Release Readiness\n\nAssess the candidate using recorded results and the repository release contract.\n\n1. Identify the exact source revision or dirty-tree fingerprint under review.\n2. Run permitted required checks and record their actual outcomes.\n3. Confirm package contents and provenance against the tested source.\n4. Distinguish failed checks, missing evidence, and acceptance requiring a human.\n5. Report a clear readiness decision with concrete blockers and pending review.\nDo not publish, install, authenticate, or run provider inference without authorization.\n"),

  def(
    'codex-repo-map',
    'codex',
    '1.0.0',
    'All supported models',
    '65c5b9dc5949c0b1c609652714152365772a63ea51d423d4bfea505d122837f5',
    `---
name: codex-repo-map
description: Map repository structure, entrypoints, and symbol relationships before changing Codex-driven code.
---
# Codex Repo Map

Build a read-only map of the relevant code before proposing any change.

1. Identify entrypoints: public functions, CLI commands, IPC handlers, and
   request/response boundaries touched by the task.
2. Follow imports and callers at most two levels out; record file paths and
   symbol names, not full file contents.
3. Note ownership: which module owns each contract, and where validation,
   errors, and persistence live.
4. Report: entrypoints, key files with one-line roles, and open questions.
5. Read-only: do not edit code, run migrations, or change configuration.
`,
  ),
  def(
    'codex-test-triage',
    'codex',
    '1.0.0',
    'All supported models',
    'df2426d2aa558a74e3adb3e5089e7415750ecf69dc14d11bfddbab0db9331324',
    `---
name: codex-test-triage
description: Triage failing tests and errors with concise evidence excerpts and next checks.
---
# Codex Test Triage

Turn a failure into a short, evidence-backed triage note.

1. Quote the failing assertion or error plus the minimal surrounding log
   (roughly 10-20 lines); never paste entire logs.
2. State what was expected versus what was observed, with file and line.
3. List the smallest next checks that would confirm or rule out the cause
   (specific test, flag, or probe), ordered cheapest first.
4. Do not fix the code yet; end with a one-paragraph handoff summary.
`,
  ),
  def(
    'codex-focused-review',
    'codex',
    '1.0.0',
    'All supported models',
    '4d016236c300f4e67bfcc3d8ae5c057617204dfb09aa594a32434ef51f6dd1b3',
    `---
name: codex-focused-review
description: Review a scoped diff for correctness, security, and regressions with file and line evidence.
---
# Codex Focused Review

Review only the diff in scope; cite file and line for every finding.

1. Correctness: does the change do what its description claims, including
   edge cases and error paths?
2. Security: untrusted input, injection, path traversal, secret handling,
   and permission checks on every new boundary.
3. Regressions: callers, stored formats, IPC shapes, and public contracts
   affected by the change.
4. Verdict per finding: blocker, suggestion, or nit — each with evidence.
`,
  ),
  def(
    'codex-refactor-safety',
    'codex',
    '1.0.0',
    'All supported models',
    '6ce3488e1bcf2900dc2754edd4263af2176606242dfa7fb2d482f7e204e0a6bf',
    `---
name: codex-refactor-safety
description: Plan a safe refactor with invariants, affected callers, contracts, and a validation plan.
---
# Codex Refactor Safety

Make refactors boring: invariants first, moves second.

1. State the invariants that must hold before and after (public names,
   stored formats, IPC shapes, error codes).
2. Enumerate affected callers and contracts; mark each keep, update, or
   deprecate.
3. Sequence the work in small independently verifiable steps; no step may
   break the build or existing tests.
4. Define the validation plan: which tests, probes, or checks prove each
   step, and how to roll back.
`,
  ),
  def(
    'codex-release-readiness',
    'codex',
    '1.0.0',
    'All supported models',
    'c54aa49cf5d602b911718d8f44bcbb53d350f75ba26dd042c15de58c6ef7fced',
    `---
name: codex-release-readiness
description: Check build and release readiness with evidence-backed blockers and missing checks.
---
# Codex Release Readiness

Answer one question with evidence: is this releasable?

1. Run or inspect the required gates: typecheck, focused tests, contracts,
   and packaging checks. Quote actual results, never assumptions.
2. List blockers with the exact failing check and its output excerpt.
3. List missing checks: gates the change needs but the repo does not run.
4. End with ship, ship-with-notes, or do-not-ship plus the reason.
`,
  ),
  def(
    'copilot-repo-map',
    'copilot',
    '1.0.0',
    'All supported models',
    'ad1234d0401dcf467c8b1e946c25418339f2828a20eb08353c057b59feff1be6',
    `---
name: copilot-repo-map
description: Build a read-only repository and symbol map to ground Copilot-assisted work.
---
# Copilot Repo Map

Ground the work in the actual repository before suggesting changes.

1. Locate the modules, services, and configuration relevant to the task;
   record paths and one-line roles.
2. Map the key symbols (functions, classes, messages) and how they connect
   across files.
3. Flag generated files, vendored code, and test fixtures so they are not
   mistaken for hand-written sources.
4. Read-only: summarize, do not modify.
`,
  ),
  def(
    'copilot-pr-review',
    'copilot',
    '1.0.0',
    'All supported models',
    '276c5b9680740962e4bc564955a6e9b291c5265de3ce9d0b63d5199cfa244493',
    `---
name: copilot-pr-review
description: Review a pull-request-sized diff with evidence and missing-test notes.
---
# Copilot PR Review

A short, fair review tied to evidence.

1. Summarize what the diff changes and why, in three sentences or fewer.
2. Findings first: correctness and safety issues, each with file, line,
   and a quoted excerpt.
3. Missing tests: name the exact test that should exist for each risky
   behavior, including inputs and expected outcome.
4. Close with approve, comment, or request-changes and the reason.
`,
  ),
  def(
    'copilot-issue-to-plan',
    'copilot',
    '1.0.0',
    'All supported models',
    '01bc9d3915204c319543054a23e6d659c1ce73673df09fed0cb5f0a25678100e',
    `---
name: copilot-issue-to-plan
description: Turn an issue into a scoped implementation and validation plan without editing code.
---
# Copilot Issue to Plan

Plan the fix; do not apply it.

1. Restate the issue as observable behavior with reproduction steps.
2. Propose the smallest change that fixes the cause, with affected files
   and the reason each must change.
3. Define validation: tests or checks that fail before and pass after,
   plus any manual verification.
4. List what is explicitly out of scope.
`,
  ),
  def(
    'copilot-test-failure-triage',
    'copilot',
    '1.0.0',
    'All supported models',
    'f3c7361c75d6741914c0c46dbbf8fc7dc9d7b1e7aece5dc9813b70377573386e',
    `---
name: copilot-test-failure-triage
description: Triage build and test failures into evidence and investigation targets.
---
# Copilot Test Failure Triage

Narrow the failure fast.

1. Capture the failing command, exit status, and the first failing
   assertion or error with its file and line.
2. Separate environment failures (missing tools, permissions, network)
   from product failures, with the evidence for each.
3. Name the investigation targets in order: the smallest check that
   confirms each hypothesis.
4. End with the single most likely cause and the check that proves it.
`,
  ),
  def(
    'copilot-doc-sync',
    'copilot',
    '1.0.0',
    'All supported models',
    'b3394cf15bea47a2ac7c91639d2598527edc091ca9ce05fcd2ddce95dc46354c',
    `---
name: copilot-doc-sync
description: Assess documentation impact of a change and plan scoped doc updates.
---
# Copilot Doc Sync

Keep docs honest about the code.

1. List user-facing behaviors the change alters, adds, or removes.
2. For each, name the document that must change and the exact section.
3. Draft the scoped update as insertions and deletions, not a rewrite.
4. Flag versioned or translated content that needs separate handling.
`,
  ),
  def(
    'kimi-repo-map',
    'kimi',
    '1.0.0',
    'All supported models',
    '76d5f656d8bfc57c2081c92519d3acb26604dca97449848c7b458d23e7f5f366',
    `---
name: kimi-repo-map
description: Map a repository structure and its execution boundaries before changing Kimi-assisted code.
---
# Kimi Repo Map

Build a read-only map of the relevant code before proposing changes.

1. Locate entrypoints and trace callers, imports, and data contracts.
2. Identify the modules that own validation, persistence, and errors.
3. Separate authored source from generated files, dependencies, and fixtures.
4. Report paths and symbols with one-line roles and unresolved questions.
5. Keep the investigation read-only; do not change code or configuration.
`,
  ),
  def(
    'kimi-test-triage',
    'kimi',
    '1.0.0',
    'All supported models',
    '989c1be467e653e1ce8e4db7563676f9fef628d4f82e7937ef403122a2eec095',
    `---
name: kimi-test-triage
description: Turn a failing test or build into a focused, evidence-backed investigation.
---
# Kimi Test Triage

Narrow the failure before proposing a fix.

1. Record the exact failing command, exit result, and first real error.
2. Compare expected and observed behavior with the smallest useful excerpt.
3. Separate environment problems from product defects with evidence.
4. Trace the affected assertion and code path; list the cheapest next checks.
5. Finish with the leading hypothesis and the check that would disprove it.
Do not edit code during triage unless the user also asked for a fix.
`,
  ),
  def(
    'kimi-focused-review',
    'kimi',
    '1.0.0',
    'All supported models',
    '222802d6ed4ea34c4aacbc9b5b19766cbde5b0d57fbdf64e7731b350037b5ad2',
    `---
name: kimi-focused-review
description: Review a scoped diff for correctness, security, and missing regression coverage.
---
# Kimi Focused Review

Review the requested change within its stated scope.

1. Read the diff and the callers needed to understand changed behavior.
2. Check boundary inputs, ownership, error paths, and persisted contracts.
3. Identify actionable correctness or security defects with file and line evidence.
4. For each defect, give a concrete trigger and the resulting user impact.
5. Name missing regression tests; distinguish findings from open questions.
Do not modify the reviewed files or pad findings to fill a quota.
`,
  ),
  def(
    'kimi-refactor-safety',
    'kimi',
    '1.0.0',
    'All supported models',
    '4e0e08ed18ea9dc001ca62abce44eae91f4471076cc69645bad9420e7d72f1e3',
    `---
name: kimi-refactor-safety
description: Plan a refactor around preserved contracts, incremental changes, and verification.
---
# Kimi Refactor Safety

Define a safe refactor before moving implementation.

1. State the public behavior and stored formats that must remain stable.
2. Map affected symbols, callers, tests, and lifecycle or permission boundaries.
3. Split the change into small steps with independently verifiable outcomes.
4. Specify the checks that demonstrate each invariant still holds.
5. Identify rollback points; separate intentional changes from cleanup.
Avoid unrelated improvements and preserve existing user work.
`,
  ),
  def(
    'kimi-release-readiness',
    'kimi',
    '1.0.0',
    'All supported models',
    '487c765e589859592dec8e85984671f4c25d9b94dbeeb5b84cecadc40b4bc519',
    `---
name: kimi-release-readiness
description: Assess release readiness from actual build, test, package, and review evidence.
---
# Kimi Release Readiness

Assess the candidate using recorded results, not assumptions.

1. Identify the exact source revision or fingerprint under review.
2. Run the permitted required checks and record their actual outcomes.
3. Confirm package contents and provenance against the tested source.
4. Distinguish failed checks, missing evidence, and items needing a human.
5. Report a clear readiness decision with concrete blockers.
Do not publish, install, authenticate, or run provider inference.
`,
  ),
  def(
    'grok-repo-map',
    'grok',
    '1.0.0',
    'All supported models',
    '10ff2ffa91354ac631667d2b897312e45acbcaeb9314a8dc87a195e9af084343',
    `---
name: grok-repo-map
description: Map a repository and its execution boundaries before changing Grok-assisted code.
---
# Grok Repo Map

Build a read-only map of the code relevant to the request.

1. Find the entrypoints and trace their callers, imports, and data contracts.
2. Identify which modules own validation, persistence, error handling, and tests.
3. Distinguish authored source from generated files, dependencies, and fixtures.
4. Report paths, symbols, their roles, and unresolved questions with evidence.
5. Keep this investigation read-only; do not change code or configuration.
`,
  ),
  def(
    'grok-test-triage',
    'grok',
    '1.0.0',
    'All supported models',
    'e40661541ecc1186b8b6279f08bc24d8a787b03d30a9d27a0026d4d9d6cb2613',
    `---
name: grok-test-triage
description: Turn test or build failures into a focused, evidence-backed investigation.
---
# Grok Test Triage

Narrow the failure before proposing a fix.

1. Record the exact failing command, exit result, and first meaningful error.
2. Compare the expected and observed behavior using the smallest useful excerpt.
3. Separate environment problems from product defects using concrete evidence.
4. Trace the affected assertion and code path; list the cheapest next checks.
5. Finish with the leading hypothesis and the check that would disprove it.
Do not edit code as part of triage unless the user also requested a fix.
`,
  ),
  def(
    'grok-focused-review',
    'grok',
    '1.0.0',
    'All supported models',
    '60e42054309f799ffaa21969188a3118ce8c2e3583117fae3b0cad4c8a2008cc',
    `---
name: grok-focused-review
description: Review a scoped diff for correctness, security, and missing regression coverage.
---
# Grok Focused Review

Review the requested change within its stated scope.

1. Read the diff and the callers needed to understand changed behavior.
2. Check boundary inputs, ownership, error paths, and persisted contracts.
3. Identify actionable correctness or security defects with file and line evidence.
4. For each defect, give a concrete trigger and the resulting user impact.
5. Name missing regression tests and distinguish findings from open questions.
Do not modify the reviewed files or manufacture findings to fill a quota.
`,
  ),
  def(
    'grok-refactor-safety',
    'grok',
    '1.0.0',
    'All supported models',
    '6a56a566d6da253d61ec80b3d8d135456f19bce0687212192f21b376a2fcb31d',
    `---
name: grok-refactor-safety
description: Plan a refactor around preserved contracts, incremental changes, and verification.
---
# Grok Refactor Safety

Define a safe refactor before moving implementation.

1. State the public behavior and stored formats that must remain stable.
2. Map affected symbols, callers, tests, and lifecycle or permission boundaries.
3. Split the change into small steps with independently verifiable outcomes.
4. Specify the checks that demonstrate each invariant still holds.
5. Identify rollback points and separate intentional behavior changes from cleanup.
Avoid unrelated improvements and preserve existing user work.
`,
  ),
  def(
    'grok-release-readiness',
    'grok',
    '1.0.0',
    'All supported models',
    'de88f908c8283ac6afb216f237c85c7ded2eade3071769d6d89dd58798c4862e',
    `---
name: grok-release-readiness
description: Assess release readiness from actual build, test, package, and review evidence.
---
# Grok Release Readiness

Assess the candidate using recorded results and the repository release contract.

1. Identify the exact source revision or dirty-tree fingerprint under review.
2. Run permitted required checks and record their actual outcomes.
3. Confirm package contents and provenance against the tested source.
4. Distinguish failed checks, missing evidence, and acceptance requiring a human.
5. Report a clear readiness decision with concrete blockers and pending review.
Do not publish, install, authenticate, or run provider inference without authorization.
`,
  ),
];

/** Manifest view: identity + provenance, no document bodies. */
export interface BundledSkillManifestEntry {
  readonly id: string;
  readonly provider: BundledSkillTarget;
  readonly version: string;
  readonly source: 'MuxCode bundled';
  readonly license: string;
  readonly scope: string;
  readonly sha256: string;
}

export function bundledSkillsManifest(): BundledSkillManifestEntry[] {
  return BUNDLED_SKILLS.map((s) => ({
    id: s.id,
    provider: s.provider,
    version: s.version,
    source: s.source,
    license: s.license,
    scope: s.scope,
    sha256: s.sha256,
  }));
}

export function bundledSkillsFor(
  provider: BundledSkillTarget,
): BundledSkillDef[] {
  return BUNDLED_SKILLS.filter((s) => s.provider === provider);
}

export function findBundledSkill(id: string): BundledSkillDef | null {
  return BUNDLED_SKILLS.find((s) => s.id === id) ?? null;
}

/** True when the provider id owns bundled skills (never a manufacturer rule). */
export function ownsBundledSkills(provider: ProviderId): boolean {
  return (
    provider === 'muse' ||
    provider === 'codex' ||
    provider === 'copilot' ||
    provider === 'kimi' ||
    provider === 'grok'
  );
}

export interface SkillFrontmatter {
  readonly name: string;
  readonly description: string;
}

/**
 * Parse vendor-compatible frontmatter (name + description) from SKILL.md.
 * Strict and dependency-free: document must open with a --- block holding
 * single-line name: and description: keys. Null = not a valid skill doc.
 */
export function parseSkillFrontmatter(skmd: string): SkillFrontmatter | null {
  const open = '---\n';
  if (!skmd.startsWith(open)) return null;
  const end = skmd.indexOf('\n---', open.length);
  if (end < 0) return null;
  const head = skmd.slice(open.length, end);
  let name: string | null = null;
  let description: string | null = null;
  for (const line of head.split('\n')) {
    const m = /^([A-Za-z0-9_-]+):[ \t]+(\S.*\S|\S)[ \t]*$/.exec(line);
    if (!m) return null;
    if (m[1] === 'name') name = m[2] as string;
    else if (m[1] === 'description') description = m[2] as string;
    else return null;
  }
  if (name === null || description === null) return null;
  return { name, description };
}

const BANNED_FRAGMENTS = [
  'bypass approval',
  'disable sandbox',
  'allow all tool',
  'curl ',
  'wget ',
  'rm -rf',
  'http://',
  'https://',
];

/**
 * Validate the bundled set. Returns error strings (empty = valid):
 * identity, schema, count-per-provider, and instruction-only rules.
 */
export function validateBundledSkills(
  defs: readonly BundledSkillDef[] = BUNDLED_SKILLS,
): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  const perProvider = new Map<BundledSkillTarget, number>();
  for (const d of defs) {
    if (seen.has(d.id)) errors.push(`duplicate id: ${d.id}`);
    seen.add(d.id);
    perProvider.set(d.provider, (perProvider.get(d.provider) ?? 0) + 1);
    if (
      d.provider !== 'muse' &&
      d.provider !== 'codex' &&
      d.provider !== 'copilot' &&
      d.provider !== 'kimi' &&
      d.provider !== 'grok'
    )
      errors.push(`${d.id}: bad provider ${d.provider}`);
    if (!/^\d+\.\d+\.\d+$/.test(d.version))
      errors.push(`${d.id}: bad version ${d.version}`);
    if (d.source !== 'MuxCode bundled')
      errors.push(`${d.id}: bad source ${d.source}`);
    if (!d.license || !d.scope) errors.push(`${d.id}: missing license/scope`);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(d.id))
      errors.push(`${d.id}: bad id shape`);
    const fm = parseSkillFrontmatter(d.skmd);
    if (fm === null) errors.push(`${d.id}: invalid frontmatter`);
    else {
      if (fm.name !== d.id) errors.push(`${d.id}: frontmatter name mismatch`);
      if (fm.description.length === 0 || fm.description.length > 300)
        errors.push(`${d.id}: bad description length`);
    }
    const body = d.skmd.slice(d.skmd.indexOf('\n---', 4) + 4);
    if (body.trim().length < 100 || d.skmd.length > 8000)
      errors.push(`${d.id}: bad body size`);
    const lower = d.skmd.toLowerCase();
    for (const frag of BANNED_FRAGMENTS)
      if (lower.includes(frag)) errors.push(`${d.id}: banned fragment ${frag}`);
  }
  for (const p of ['muse', 'codex', 'copilot', 'kimi', 'grok'] as const)
    if ((perProvider.get(p) ?? 0) !== 5)
      errors.push(`${p}: expected 5 skills, found ${perProvider.get(p) ?? 0}`);
  return errors;
}

/**
 * Runtime application state of bundled skills for one provider's PINNED
 * runtime (never upstream-newest claims):
 * - supported: probed working dispatch on the pinned version.
 * - unverified: mechanism mapped from official docs, probe still pending.
 * - unsupported: no verified mechanism; staged only, never injected.
 */
export type BundledDispatchState = 'supported' | 'unverified' | 'unsupported';

export interface ProviderSkillView {
  readonly id: string;
  readonly description: string | null;
  readonly source: 'MuxCode bundled';
  readonly scope: string;
  readonly version: string;
  /** Enabled = materialized in the MuxCode-managed dir (never global). */
  readonly enabled: boolean;
}

export interface ProviderSkillsReport {
  readonly provider: BundledSkillTarget;
  readonly skills: readonly ProviderSkillView[];
  readonly dispatch: BundledDispatchState;
  readonly dispatchDetail: string;
  readonly unavailable: string | null;
  readonly fetchedAt: string;
  readonly runtime?: import('./provider-skills.js').RuntimeSkillsReport;
}

/**
 * CANONICAL Skill-reference grammar — one law for the shared extractor, the
 * Codex pre-session validator, the ACP/provider rejection path and the
 * renderer Skills picker:
 *
 *   mention name = [a-z] [a-z0-9-]*
 *
 * A name must START with a lowercase letter, then lowercase letters, digits
 * or hyphens. Currency tokens ($87k, $2m, $10K, $84,575, $0.25, $1-$5,
 * $10/day) start with a digit and are never Skill references. Boundary
 * semantics stay per-surface (the picker requires whitespace boundaries; host
 * validators accept refs embedded in prose/parens).
 */
/** The canonical name pattern SOURCE — every surface that composes its own
 * regex (e.g. the Codex link+bare validator) builds from THIS string so the
 * name grammar can never diverge. */
export const SKILL_MENTION_NAME_SRC = '[a-z][a-z0-9-]*';

export const SKILL_MENTION_NAME_RE = new RegExp(`^${SKILL_MENTION_NAME_SRC}$`);

/** True when `name` is a syntactically valid Skill-mention name. */
export const isSkillMentionName = (name: string): boolean => SKILL_MENTION_NAME_RE.test(name);

/** The bare `$name` token grammar (capture group 1 = the name). */
export const SKILL_MENTION_TOKEN_RE = new RegExp(`\\$(${SKILL_MENTION_NAME_SRC})`, 'g');

/** `$skill-name` mentions in draft/turn text, unique and in order. Only
 * canonical names ([a-z][a-z0-9-]*) count — `$`-tokens beginning with a digit
 * are currency shorthand ($87k / $2m / $84,575 / $0.25 / $1-$5 / $10/day),
 * never Skill references. */
export function extractSkillMentions(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(SKILL_MENTION_TOKEN_RE)) {
    const id = m[1] as string;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
