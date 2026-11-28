import type { ProviderId, ProviderScope } from './providers.js';
import type { ProviderSkillsReport } from './bundled-skills.js';

export type SkillSourceClass = 'MUXCODE_BUNDLED' | 'PROVIDER_RUNTIME_SYSTEM' | 'PROVIDER_PLUGIN' | 'EXTERNAL_USER_PROFILE' | 'PROJECT_LOCAL_EXTERNAL' | 'UNKNOWN_EXTERNAL';
/** Renderer supplies identity and scope only. Main resolves the canonical owned path. */
export interface SkillSelection { readonly skillId:string; readonly providerId:ProviderId; readonly scope:ProviderScope; }

/** Provider ownership and source are identity, never inferred from a display name. */
export interface ScopedProviderSkill {
  readonly skillId: string;
  readonly providerId: ProviderId;
  readonly source: 'muxcode-bundled' | 'provider-runtime';
  readonly sourceClass?: SkillSourceClass;
  readonly displayName: string;
  readonly description: string | null;
  readonly enabled: boolean;
  readonly providerWide: boolean;
  readonly applicableModelIds?: readonly string[];
  readonly toggleSupported: boolean;
  readonly sourceLabel: string;
  readonly pluginId?: string;
}
export interface RuntimeSkillsReport {
  readonly skills: readonly ScopedProviderSkill[];
  readonly unavailable: string | null;
  readonly scope: ProviderScope;
  readonly quarantinedCount?: number;
}
export function providerSkillCatalog(report: ProviderSkillsReport | null): readonly ScopedProviderSkill[] {
  if (!report) return [];
  return [
    ...report.skills.map(s => ({skillId:s.id,providerId:report.provider,source:'muxcode-bundled' as const,sourceClass:'MUXCODE_BUNDLED' as const,displayName:s.id,description:s.description,enabled:s.enabled,providerWide:true,toggleSupported:true,sourceLabel:'MuxCode bundled'})),
    ...(report.runtime?.skills ?? []).filter(s=>s.providerId===report.provider&&s.source==='provider-runtime'),
  ];
}
export function skillApplies(skill: ScopedProviderSkill, provider: ProviderId, modelId: string | null): boolean {
  return skill.providerId===provider && modelId!==null && (skill.providerWide || skill.applicableModelIds?.includes(modelId)===true);
}
