import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { ProviderFault } from './core.js';

/** Reject junctions/symlinks in every existing ancestor, including the owned root. */
export function ownedPath(root: string, path: string): string {
  const base = resolve(root), target = resolve(path), rel = relative(base, target);
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
    throw new ProviderFault('invalid-input', 'Managed path escaped its owned directory.');
  let part = target;
  for (;;) {
    try {
      if (lstatSync(part).isSymbolicLink())
        throw new ProviderFault('invalid-input', 'A managed path contains a link.');
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error;
    }
    const parent = resolve(part, '..');
    if (parent === part) break;
    part = parent;
  }
  if (existsSync(base) && realpathSync(base).toLowerCase() !== base.toLowerCase())
    throw new ProviderFault('invalid-input', 'Managed directory identity changed.');
  return target;
}
