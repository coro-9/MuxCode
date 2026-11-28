import { blankRegistry, pruneEmptyConversations, validateRegistry, type ProjectRegistry } from '@muse-code-desktop/domain/projects';

interface RegistryFile { version: 1; registry: ProjectRegistry }
interface RegistryStore {
  load(): Promise<{ data: RegistryFile }>;
  save(value: RegistryFile): Promise<void>;
}

/** Complete legacy cleanup before admitting IPC; live reads must preserve new drafts. */
export async function openProjectRegistry(store: RegistryStore) {
  const loadRegistry = async (): Promise<ProjectRegistry> => {
    try { return validateRegistry((await store.load()).data.registry); }
    catch { return blankRegistry(); }
  };
  const saveRegistry = async (reg: ProjectRegistry): Promise<void> => {
    await store.save({ version: 1, registry: validateRegistry(reg) });
  };
  const { registry, pruned } = pruneEmptyConversations(await loadRegistry());
  if (pruned > 0) await saveRegistry(registry).catch(() => undefined);
  return { loadRegistry, saveRegistry };
}
