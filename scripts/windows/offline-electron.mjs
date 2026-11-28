import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { checkedPath } from './package-input-policy.mjs';

// Optional build input, never an application preference. Offline packaging
// uses the same selected Electron version and archive checksum as npm.
export function verifiedElectronZipDirectory(root, directory) {
  if (directory === undefined) return undefined;
  if (!directory || !isAbsolute(directory)) throw Error('OFFLINE_ELECTRON: absolute physical cache directory required');
  const read = file => JSON.parse(readFileSync(checkedPath(root,file),'utf8'));
  const selected = read('package.json').devDependencies?.electron;
  if (!/^\d+\.\d+\.\d+$/.test(selected ?? '') || read('node_modules/electron/package.json').version !== selected || read('package-lock.json').packages?.['node_modules/electron']?.version !== selected)
    throw Error('OFFLINE_ELECTRON: selected/installed/locked version mismatch');
  const name = `electron-v${selected}-win32-x64.zip`;
  const expected = read('node_modules/electron/checksums.json')[name];
  if (!/^[a-f0-9]{64}$/.test(expected ?? '')) throw Error('OFFLINE_ELECTRON: selected archive checksum missing');
  const physical = checkedPath(directory), file = checkedPath(physical,name);
  const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (actual !== expected) throw Error('OFFLINE_ELECTRON: archive checksum mismatch');
  return physical;
}
