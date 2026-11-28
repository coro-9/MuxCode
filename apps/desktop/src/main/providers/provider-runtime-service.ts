import { join, dirname } from 'node:path';
import type { RuntimeSetupSnapshot } from '@muse-code-desktop/shared-contracts';
import { BundledRuntimeService, verifyBundledFiles, type PreparedRuntime } from './bundled-runtime.js';
import { RuntimeSetupService, runtimeManifest, verifyRuntimeLayout, type NativeId } from './runtime-setup.js';
import { ProviderFault } from './core.js';
import { resolveKimiShell } from './kimi-shell.js';
import { ownedPath } from './owned-path.js';

/** Existing engines stay bundled. ACP binaries require explicit private setup. */
export class ProviderRuntimeService {
  private readonly bundled: BundledRuntimeService;
  private readonly managed: RuntimeSetupService;
  private readonly artifacts;
  private readonly managedRoot: string;
  constructor(stateDir: string, enginesDir: string, assetsDir: string, private readonly emit: (s: RuntimeSetupSnapshot) => void,
    busy: (id: NativeId) => boolean, private readonly shellResolver: () => string = resolveKimiShell) {
    this.bundled = new BundledRuntimeService(enginesDir, assetsDir, emit);
    this.artifacts = runtimeManifest(join(assetsDir, 'runtime', 'manifest.json'));
    this.managedRoot = ownedPath(stateDir, join(stateDir, 'managed-provider-runtimes'));
    this.managed = new RuntimeSetupService(this.managedRoot, this.artifacts.filter(a => a.id === 'kimi' || a.id === 'grok'), {
      emit, busy, discover: () => undefined, activate: async () => {},
    });
  }
  private isManaged(id: NativeId): boolean { return id === 'kimi' || id === 'grok'; }
  private shell(id: NativeId): string | undefined {
    if (id !== 'kimi') return undefined;
    try { return this.shellResolver(); }
    catch (error) {
      this.emit({ providerId: id, phase: 'error', prerequisite: 'A working Git Bash bash.exe is required.', detail: error instanceof ProviderFault ? error.message : 'Setup required: Git Bash could not be verified.' });
      throw error;
    }
  }
  async prepare(id: NativeId): Promise<PreparedRuntime> {
    if (!this.isManaged(id)) return this.bundled.prepare(id);
    const shellPath = this.shell(id);
    const artifact = this.artifacts.find(a => a.id === id && a.architecture === process.arch);
    if (!artifact) throw new ProviderFault('unsupported');
    const root = ownedPath(this.managedRoot, join(this.managedRoot, id, artifact.version));
    if (!verifyRuntimeLayout(root, artifact)) {
      await this.managed.inspect(id);
      throw new ProviderFault('setup-required', 'Setup required: download and verify the official runtime in MuxCode private storage.');
    }
    const signal = new AbortController().signal;
    await verifyBundledFiles(root, artifact, signal);
    const supervisor = await this.bundled.prepareSupervisor(signal);
    const path = ownedPath(root, join(root, artifact.entrypoint));
    this.emit({ providerId: id, phase: 'installed', version: artifact.version, destination: path, publisher: artifact.publisher, detail: 'Official private download; verified before startup. Vendor binary is not bundled with MuxCode.' });
    return { path, version: artifact.version, supervisor, shellPath };
  }
  async inspect(id: NativeId): Promise<void> { if (this.isManaged(id)) { this.shell(id); await this.managed.inspect(id); } else await this.bundled.inspect(id); }
  async start(id: NativeId): Promise<void> { if (this.isManaged(id)) { this.shell(id); await this.managed.start(id); } else await this.bundled.start(id); }
  cancel(id: NativeId): void { this.isManaged(id) ? this.managed.cancel(id) : this.bundled.cancel(id); }
  isPreparing(id: NativeId): boolean { return this.isManaged(id) ? this.managed.isPreparing(id) : this.bundled.isPreparing(id); }
  invalidate(id: NativeId): void { if (!this.isManaged(id)) this.bundled.invalidate(id); }
  async dispose(): Promise<void> { await this.managed.dispose(); await this.bundled.dispose(); }
}
