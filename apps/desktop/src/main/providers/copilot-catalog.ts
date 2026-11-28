import {
  safeToolText,
  type ProviderScope,
  type ProviderModel,
  type ProviderCatalogDiagnostics,
} from "@muse-code-desktop/shared-contracts";
import { ProviderFault } from "./core.js";
import {catalogReasoning} from './reasoning.js';
export function copilotCatalog(
  raw: unknown,
  scope: ProviderScope,
): {
  models: readonly ProviderModel[];
  diagnostics: ProviderCatalogDiagnostics;
} {
  if (
    !raw ||
    typeof raw !== "object" ||
    !Array.isArray((raw as { models?: unknown }).models)
  )
    throw new ProviderFault("transport");
  const models: ProviderModel[] = [],
    rows: Array<ProviderCatalogDiagnostics["rows"][number]> = [],
    ids = new Set<string>();
  for (const [index, value] of (
    raw as { models: unknown[] }
  ).models.entries()) {
    const m =
      value && typeof value === "object" ? (value as Record<string, any>) : {};
    const id =
      typeof m.id === "string" && m.id.length > 0 && m.id.length <= 256
        ? m.id
        : undefined;
    const name =
      typeof m.name === "string" && m.name.length > 0 && m.name.length <= 256
        ? m.name
        : undefined;
    const decision =
      !id || !name
        ? "invalid-entry"
        : m.policy?.state === "disabled"
          ? "policy-disabled"
          : ids.has(id)
            ? "duplicate"
            : "included";
    rows.push({
      index,
      id: safeToolText(id, 256),
      name: safeToolText(name, 256),
      decision,
      billingPresent: m.billing !== undefined,
      capabilitiesPresent: m.capabilities !== undefined,
    });
    if (decision !== "included") continue;
    ids.add(id!);
    const limit = m.capabilities?.limits?.max_context_window_tokens;
    models.push({
      ...scope,
      modelId: id!,
      displayName: safeToolText(name, 256)!,
      isDefault: false,
      reasoning: catalogReasoning({version:'1.0.83'},m.supportedReasoningEfforts,m.defaultReasoningEffort,m.capabilities?.supports?.reasoningEffort),
      capabilities: {
        images: m.capabilities?.supports?.vision === true,
        contextLimit:
          typeof limit === "number" && Number.isFinite(limit) && limit > 0
            ? limit
            : undefined,
      },
    });
  }
  return {
    models,
    diagnostics: {
      source: "Copilot 1.0.83 models.list",
      observedAt: new Date().toISOString(),
      runtimeId: scope.runtimeId,
      generation: scope.generation,
      rows,
      normalizedModelIds: models.map((m) => m.modelId),
      classification:
        models.length === 0
          ? "EMPTY_CATALOG"
          : models.length === 1
            ? "UPSTREAM_SINGLE_AVAILABLE_MODEL"
            : "MULTIPLE_AVAILABLE_MODELS",
    },
  };
}
