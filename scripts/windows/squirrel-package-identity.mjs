// Package identity comes only from the physical manifests beside this source.
// Callers cannot supply an alternate manifest, AppId, or selected filename.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { physical } from './canonical-zip.mjs';

const require = createRequire(import.meta.url);
const { convertVersion } = require('electron-winstaller');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const need = (ok, message) => { if (!ok) throw Error('SQUIRREL_IDENTITY: ' + message); };
const identity = s => [s.dev, s.ino, s.mode, s.size, s.mtimeMs, s.ctimeMs, s.nlink].join(':');

export function squirrelPackageName(productVersion) {
  need(typeof productVersion === 'string' && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-beta\.[0-9]+(?:\.[0-9]+)*-review)?$/.test(productVersion), 'unsupported Squirrel product version');
  const version = convertVersion(productVersion);
  need(typeof version === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+(?:-beta[0-9]+-review)?$/.test(version), 'unsafe converted package version');
  return `muse_code_desktop_windows-${version}-full.nupkg`;
}

function manifest(file) {
  const pins = physical(file), fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    need(identity(stat) === pins[0][1] && stat.size > 0 && stat.size <= 256 * 1024, 'bounded manifest identity');
    const bytes = Buffer.alloc(stat.size);
    need(fs.readSync(fd, bytes, 0, bytes.length, 0) === bytes.length && fs.readSync(fd, Buffer.alloc(1), 0, 1, bytes.length) === 0, 'manifest changed while reading');
    need(identity(fs.fstatSync(fd)) === pins[0][1] && JSON.stringify(physical(file)) === JSON.stringify(pins), 'manifest identity changed');
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    need(value && typeof value === 'object' && !Array.isArray(value), 'manifest object required');
    return { file, pins, version: value.version };
  } finally { fs.closeSync(fd); }
}

export function selectedSquirrelPackageIdentity() {
  const root = manifest(path.join(ROOT, 'package.json'));
  const app = manifest(path.join(ROOT, 'apps/desktop/package.json'));
  need(root.version === app.version, 'root and desktop product versions differ');
  const packageName = squirrelPackageName(app.version);
  const assertUnchanged = () => {
    for (const input of [root, app]) need(JSON.stringify(physical(input.file)) === JSON.stringify(input.pins), 'selected manifest changed');
  };
  assertUnchanged();
  return Object.freeze({ packageName, assertUnchanged });
}

export function selectedSquirrelPackageName() {
  return selectedSquirrelPackageIdentity().packageName;
}
