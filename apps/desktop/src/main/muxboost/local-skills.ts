// Built-in MU-1 skills (Agent Skills / SKILL.md style). Progressive loading:
// names + descriptions are cheap metadata; full SKILL.md bodies load only
// when a skill is selected for a turn. Bodies are bundled inline as text so
// packaged builds need no extra resource wiring. Exactly five skills.

import precisionSearchBody from '../../../assets/skills/precision-search/SKILL.md';
import codeTraceBody from '../../../assets/skills/code-trace/SKILL.md';
import debugFixBody from '../../../assets/skills/debug-fix/SKILL.md';
import minimalPatchBody from '../../../assets/skills/minimal-patch/SKILL.md';
import verifyReviewBody from '../../../assets/skills/verify-review/SKILL.md';

export interface LocalSkillMeta {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly builtin: true;
}

export const LOCAL_SKILLS: readonly LocalSkillMeta[] = [
  {
    slug: 'precision-search',
    name: 'Precision Search',
    description: 'Find the smallest correct code set with deterministic tools.',
    builtin: true,
  },
  {
    slug: 'code-trace',
    name: 'Code Trace',
    description: 'Trace a feature or bug flow with cited evidence.',
    builtin: true,
  },
  {
    slug: 'debug-fix',
    name: 'Debug & Fix',
    description: 'Turn an exact failure into a minimal verified fix.',
    builtin: true,
  },
  {
    slug: 'minimal-patch',
    name: 'Minimal Patch',
    description: 'Precise low-risk edits with hash-checked apply.',
    builtin: true,
  },
  {
    slug: 'verify-review',
    name: 'Verify & Review',
    description: 'Check work against evidence; never PASS without it.',
    builtin: true,
  },
];

const BODIES: Readonly<Record<string, string>> = {
  'precision-search': precisionSearchBody,
  'code-trace': codeTraceBody,
  'debug-fix': debugFixBody,
  'minimal-patch': minimalPatchBody,
  'verify-review': verifyReviewBody,
};

export function isLocalSkillSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && Object.hasOwn(BODIES, slug);
}

/** Full SKILL.md body, loaded only when selected for a turn. */
export function localSkillBody(slug: string): string | null {
  return isLocalSkillSlug(slug) ? BODIES[slug] : null;
}

/** Bounded context block for the selected skills of one turn. */
export function localSkillsContext(slugs: readonly string[]): string | null {
  const bodies = slugs.filter(isLocalSkillSlug).map((s) => BODIES[s]);
  if (bodies.length === 0) return null;
  const joined = bodies.join('\n\n---\n\n');
  // Cap: five skills are ~4KB total; never let skill context crowd out code.
  return joined.slice(0, 6000);
}
