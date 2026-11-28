// OS-credential vault for plugin tokens (beta.11).
// Tokens are encrypted with Electron safeStorage (DPAPI on Windows) before
// touching disk. There is intentionally no plaintext backend: the only
// alternative is an in-memory vault for tests and session-only use.

export interface PluginVault {
  store(key: string, secret: string): Promise<void>;
  retrieve(key: string): Promise<string | null>;
  remove(key: string): Promise<void>;
}

export function validateVaultKey(key: unknown): string {
  if (typeof key !== "string" || !/^[a-z]{2,24}$/.test(key))
    throw new Error("PLUGIN_VAULT_KEY_DENIED");
  return key;
}

export function validateVaultSecret(secret: unknown): string {
  if (
    typeof secret !== "string" ||
    secret.length < 1 ||
    secret.length > 8192 ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(secret)
  )
    throw new Error("PLUGIN_SECRET_DENIED");
  return secret;
}

/** In-memory vault: tests and session-only use. Never persisted. */
export function createMemoryVault(): PluginVault {
  const secrets = new Map<string, string>();
  return {
    async store(key, secret) {
      secrets.set(validateVaultKey(key), validateVaultSecret(secret));
    },
    async retrieve(key) {
      return secrets.get(validateVaultKey(key)) ?? null;
    },
    async remove(key) {
      secrets.delete(validateVaultKey(key));
    },
  };
}

interface SafeStorage {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Encrypted-file vault backed by Electron safeStorage. Ciphertext files
 * live under <root>/plugin-secrets/<key>.bin; plaintext never touches disk.
 */
export function createElectronVault(
  deps: {
    root: string;
    safeStorage: SafeStorage;
    fs: {
      mkdir(path: string, opts: { recursive: true }): Promise<unknown>;
      writeFile(path: string, data: Buffer | string): Promise<void>;
      readFile(path: string): Promise<Buffer>;
      unlink(path: string): Promise<void>;
    };
    path: { join(...parts: string[]): string };
  },
): PluginVault {
  if (!deps.safeStorage.isEncryptionAvailable())
    throw new Error("VAULT_UNAVAILABLE");
  const fileFor = (key: string) =>
    deps.path.join(deps.root, "plugin-secrets", `${validateVaultKey(key)}.bin`);
  return {
    async store(key, secret) {
      const value = validateVaultSecret(secret);
      await deps.fs.mkdir(deps.path.join(deps.root, "plugin-secrets"), { recursive: true });
      const encrypted = deps.safeStorage.encryptString(value);
      await deps.fs.writeFile(fileFor(key), Buffer.from(encrypted));
    },
    async retrieve(key) {
      try {
        const encrypted = await deps.fs.readFile(fileFor(key));
        return deps.safeStorage.decryptString(encrypted);
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null;
        throw new Error("VAULT_READ_FAILED");
      }
    },
    async remove(key) {
      try {
        await deps.fs.unlink(fileFor(key));
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
      }
    },
  };
}

/** Electron safeStorage loader: dynamic import so unit tests never touch it. */
export async function loadElectronSafeStorage(): Promise<SafeStorage> {
  const electron = (await import("electron")) as {
    safeStorage?: SafeStorage;
  };
  if (!electron?.safeStorage) throw new Error("VAULT_UNAVAILABLE");
  return electron.safeStorage;
}
