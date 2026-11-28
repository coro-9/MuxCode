// Provider ownership follows the executing runtime. Muse imports stay Muse-scoped;
// the immutable Codex/Copilot bundled manifests remain separately owned.
// Native runtime catalog identities are defined in shared-contracts/provider-skills.

import type {
  ProviderId,
  ProviderSkillsReport,
} from '@muse-code-desktop/shared-contracts';
import type { SkillView } from '@muse-code-desktop/shared-contracts';

export type SkillOwner = 'muse' | 'muxcode-core' | 'codex' | 'copilot' | 'kimi' | 'grok';

export interface OwnedSkill {
  readonly id: string;
  readonly description: string | null;
  readonly source: string;
  readonly scope: string | null;
  readonly enabled: boolean | null;
  /** Provider that owns/executes this skill. */
  readonly owner: SkillOwner;
  /** Null = valid for all models of the owner provider (no known constraint). */
  readonly applicableModels: readonly string[] | null;
  readonly ownerLabel: string;
}

export const MUSE_OWNER_LABEL = 'Meta Muse';
export const CORE_OWNER_LABEL = 'MuxCode Core';
export const CODEX_OWNER_LABEL = 'OpenAI Codex';
export const COPILOT_OWNER_LABEL = 'GitHub Copilot';
export const KIMI_OWNER_LABEL = 'Kimi Code';
export const GROK_OWNER_LABEL = 'Grok Build';

const OWNER_LABELS: Record<ProviderId, string> = {
  muse: MUSE_OWNER_LABEL,
  codex: CODEX_OWNER_LABEL,
  copilot: COPILOT_OWNER_LABEL,
  kimi: KIMI_OWNER_LABEL,
  grok: GROK_OWNER_LABEL,
};

/** Prefix of every host-reported skill source for Muse-CLI inventory. */
export const MUSE_SKILL_SOURCE_PREFIX = 'muse skills';

/**
 * Classify one skill row using source evidence. Fail-closed: anything not
 * proven provider-neutral is Muse-scoped (the only runtime that can execute
 * it), so it can never leak into another provider's run.
 */
export function classifySkill(skill: SkillView): OwnedSkill {
  return {
    id: skill.id,
    description: skill.description,
    source: skill.source,
    scope: skill.scope,
    enabled: skill.enabled,
    owner: 'muse',
    applicableModels: null,
    ownerLabel: MUSE_OWNER_LABEL,
  };
}

export function classifySkills(skills: readonly SkillView[]): OwnedSkill[] {
  return skills.map(classifySkill);
}

/**
 * Enabled MuxCode bundled skills for one provider (MUX-04). Only ENABLED
 * entries classify as usable: availability (connected/model) is decided
 * separately by skillsForContext, and per-turn selection stays in draft
 * $mentions. A null/missing report classifies to [] — never a leak.
 */
export function classifyBundledSkills(
  report: ProviderSkillsReport | null,
): OwnedSkill[] {
  if (report === null) return [];
  const owner: SkillOwner = report.provider;
  const ownerLabel = OWNER_LABELS[report.provider];
  return report.skills
    .filter((s) => s.enabled)
    .map((s) => ({
      id: s.id,
      description: s.description,
      source: 'MuxCode bundled',
      scope: s.scope,
      enabled: true as boolean | null,
      owner,
      applicableModels: null as readonly string[] | null,
      ownerLabel,
    }));
}

/**
 * Skills usable under a provider/model context. Muse contexts see Muse-owned
 * skills; Codex/Copilot contexts see only skills explicitly owned by their
 * provider. Model scoping applies where the
 * runtime declares it (applicableModels !== null).
 */
export function skillsForContext(
  skills: readonly OwnedSkill[],
  providerId: ProviderId,
  modelId?: string | null,
): OwnedSkill[] {
  if (providerId !== 'muse') {
    return skills.filter(
      (s) =>
        (s.owner as string) === providerId &&
        (s.applicableModels === null ||
          (modelId != null && s.applicableModels.includes(modelId))),
    );
  }
  return skills.filter(
    (s) =>
      s.owner === 'muse' &&
      (s.applicableModels === null ||
        (modelId != null && s.applicableModels.includes(modelId))),
  );
}

/** True when the provider/model context has no usable skills. */
export function isSkillsEmptyForContext(
  skills: readonly OwnedSkill[],
  providerId: ProviderId,
  modelId?: string | null,
): boolean {
  return skillsForContext(skills, providerId, modelId).length === 0;
}

export interface SkillOwnerGroup {
  readonly owner: SkillOwner;
  readonly ownerLabel: string;
  readonly skills: readonly OwnedSkill[];
}

/**
 * Settings grouping. Only non-empty provider groups are produced — never
 * symmetrical empty Codex/Copilot/Core sections.
 */
export function groupSkillsForSettings(
  skills: readonly OwnedSkill[],
): SkillOwnerGroup[] {
  const groups: SkillOwnerGroup[] = [];
  const muse = skills.filter((s) => s.owner === 'muse');
  if (muse.length > 0) {
    groups.push({ owner: 'muse', ownerLabel: MUSE_OWNER_LABEL, skills: muse });
  }
  const core = skills.filter((s) => s.owner === 'muxcode-core');
  if (core.length > 0) {
    groups.push({ owner: 'muxcode-core', ownerLabel: CORE_OWNER_LABEL, skills: core });
  }
  return groups;
}

/**
 * Switching providers must drop skills the new context cannot execute.
 * Returns the subset of active skill IDs that remain valid; anything else
 * must be deactivated (never silently transferred into the new run).
 */
export function retainSkillsForProviderSwitch(
  activeSkillIds: readonly string[],
  skills: readonly OwnedSkill[],
  nextProviderId: ProviderId,
  nextModelId?: string | null,
): string[] {
  const usable = new Set(
    skillsForContext(skills, nextProviderId, nextModelId).map((s) => s.id),
  );
  return activeSkillIds.filter((id) => usable.has(id));
}
