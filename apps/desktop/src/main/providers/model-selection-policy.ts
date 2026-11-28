/** Shared retirement policy for models offered to a new selection. */
export function isNewModelSelectionAllowed(
  providerId: 'codex' | 'muse' | 'grok' | 'kimi',
  modelId: string,
): boolean {
  // Owner-excluded older Grok families remain valid historical runtime IDs.
  if (providerId === 'grok') return !/^grok-4\.[56](?:-[a-z0-9][a-z0-9-]*)?$/.test(modelId);
  // Current Kimi rows are supplied by the installed authenticated ACP catalog.
  if (providerId === 'kimi') return true;
  if (providerId === 'codex') return modelId !== 'gpt-6-sol';
  // Retire the Spark 1.2 family, including contributor and future named
  // variants, while keeping the provider's live 1.3 and newer entries.
  return !/^muse-spark-1\.2(?:-[a-z0-9][a-z0-9-]*)?$/.test(modelId);
}
