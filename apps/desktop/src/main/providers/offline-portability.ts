import type { App } from 'electron';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { RuntimeRegistry } from './runtime-registry.js';
import { privateRuntimeOptions } from './private-runtime.js';
import { ownedPath } from './owned-path.js';
import { safeToolText } from '@muse-code-desktop/shared-contracts';

export function proofRoot(root: string, payload: string): string {
  if (!isAbsolute(root)) throw Error('An absolute, fresh proof directory is required.');
  const rel = relative(resolve(payload), resolve(root));
  if (rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))) throw Error('Proof state must be outside the replaceable payload.');
  return ownedPath(root, root);
}

/** Review-only command. No normal services, profile migration, login or provider turn. */
export async function offlinePortabilityProof(app: App, requestedRoot: string): Promise<void> {
  let root: string | undefined;
  let registry: RuntimeRegistry | undefined;
  try {
    if (!app.isPackaged) throw Error('Portability proof requires a genuinely packaged application.');
    root = proofRoot(requestedRoot, dirname(process.resourcesPath));
    if (existsSync(root) && readdirSync(root).length) throw Error('Refusing to reuse a populated proof directory.');
    mkdirSync(root, { recursive: true });
    const state = ownedPath(root, join(root, 'state'));
    const chromium = ownedPath(root, join(root, 'chromium'));
    mkdirSync(chromium);
    app.setPath('appData', root);
    app.setPath('userData', chromium);
    app.setPath('sessionData', chromium);
    app.disableHardwareAcceleration();
    await app.whenReady();
    const appPath = app.getAppPath();
    if (!appPath.endsWith('app.asar')) throw Error('Expected the packaged ASAR entrypoint.');
    const assets = join(appPath, 'assets'), engines = join(process.resourcesPath, 'provider-engines');
    registry = new RuntimeRegistry(state, assets, () => false, engines);
    const providers: Record<string, unknown> = {};
    for (const id of ['kimi', 'grok'] as const) {
      let outcome = 'unexpected-ready';
      try { await registry.setup!.prepare(id); }
      catch (error) { outcome = safeToolText(error instanceof Error ? error.message : String(error), 2000) ?? 'unavailable'; }
      const options = privateRuntimeOptions(state, id);
      if (existsSync(join(engines, id))) throw Error('Excluded vendor executable was bundled.');
      if (!options.home.startsWith(state + sep)) throw Error('Private home escaped proof state.');
      if (!['consent', 'error'].includes(registry[id].connection().setup?.phase ?? '')) throw Error('Fresh ACP state must require setup or its missing prerequisite.');
      providers[id] = {
        outcome, connection: registry[id].connection(), privateHome: options.home,
        updaterDisabled: id === 'kimi' ? options.env.KIMI_CODE_NO_AUTO_UPDATE === '1' : options.env.GROK_DISABLE_AUTOUPDATER === '1',
        bundled: false, resolver: 'private-managed-only',
      };
    }
    const previousNoAsar = process.noAsar;
    let appAsarSha256: string;
    try { process.noAsar = true; appAsarSha256 = createHash('sha256').update(readFileSync(appPath)).digest('hex'); }
    finally { process.noAsar = previousNoAsar; }
    const result = {
      status: 'PASS', appIsPackaged: app.isPackaged, version: app.getVersion(), execPath: process.execPath,
      appPath, resourcesPath: process.resourcesPath, cwd: process.cwd(), isolatedState: state,
      appAsarSha256,
      providers, setupRun: false, providerTurns: 0, installedAcceptance: 'NOT_RUN',
    };
    writeFileSync(ownedPath(root, join(root, 'portability.json')), JSON.stringify(result, null, 2), { flag: 'wx' });
    await registry.setup?.dispose();
    app.exit(0);
  } catch (error) {
    if (root && !existsSync(join(root, 'portability-error.json'))) writeFileSync(ownedPath(root, join(root, 'portability-error.json')), JSON.stringify({ error: safeToolText(error instanceof Error ? error.message : String(error)) }), { flag: 'wx' });
    await registry?.setup?.dispose();
    app.exit(1);
  }
}
