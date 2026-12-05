import { pruneEmptyConversations, validateRegistry, type ProjectRegistry } from '@muse-code-desktop/domain/projects';

interface RegistryFile { version: 1; registry: ProjectRegistry }
interface RegistryStore {
  load(): Promise<{ data: RegistryFile }>;
  save(value: RegistryFile): Promise<void>;
}

/** Old remote sessions can carry private connector results even when their visible transcript is empty. */
export function fenceLegacyProviderContext(reg: ProjectRegistry): ProjectRegistry {
  if (reg.providerContextVersion === 1) return reg;
  const conversations = reg.conversations.map(c => {
    if (c.localBackend) return {...c, legacyContext: true as const}; // LocalChats versions its own transcript.
    const provider = c.provider && {...c.provider};
    if (provider?.version === 1) {
      for (const key of ['runtimeSessionId', 'runtimeId', 'generation', 'resumable']) delete provider[key];
    }
    return {...c, legacyContext: true as const, hostSessionId: undefined, metaResume: undefined, provider,
      messages: c.messages.map(m => ({...m, localOnlyHistory: 'legacy' as const}))};
  });
  return {...reg, providerContextVersion: 1, conversations};
}

/** Complete legacy cleanup before admitting IPC; live reads must preserve new drafts. */
export async function openProjectRegistry(store: RegistryStore) {
  const read = async () => validateRegistry((await store.load()).data.registry);
  const saveRegistry = async (reg: ProjectRegistry): Promise<void> => {
    await store.save({ version: 1, registry: fenceLegacyProviderContext(validateRegistry(reg)) });
  };
  const original = await read();
  // Prune using the original native bindings as evidence that a row has content.
  const { registry, pruned } = pruneEmptyConversations(original);
  if (original.providerContextVersion !== 1) await saveRegistry(fenceLegacyProviderContext(registry));
  else if (pruned > 0) await saveRegistry(registry).catch(() => undefined);
  const loadRegistry = async () => fenceLegacyProviderContext(await read());
  return { loadRegistry, saveRegistry };
}
