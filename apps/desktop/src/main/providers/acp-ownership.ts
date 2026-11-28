import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ownedPath } from './owned-path.js';
import { ProviderFault } from './core.js';

/** MuxCode metadata only. Never open, parse, or fingerprint vendor credentials. */
export function accountEpoch(home: string, rotate = false): string {
  if (!home) throw new ProviderFault('unavailable', 'A private account metadata home is required.');
  const file = ownedPath(home, join(home, '.muxcode-account-epoch.json'));
  if (!rotate && existsSync(file)) {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (data.version !== 1 || typeof data.epoch !== 'string' || !/^[a-f0-9-]{36}$/.test(data.epoch)) throw Error();
      return `muxcode-account-epoch:${data.epoch}`;
    } catch {
      throw new ProviderFault('invalid-input', 'Account ownership metadata needs attention. Sign in explicitly to establish a new account epoch.');
    }
  }
  mkdirSync(ownedPath(home, home), { recursive: true });
  const epoch = randomUUID();
  const temp = ownedPath(home, file + '.' + randomUUID() + '.tmp');
  writeFileSync(temp, JSON.stringify({ version: 1, epoch }), { flag: 'wx', mode: 0o600 });
  renameSync(temp, file);
  return `muxcode-account-epoch:${epoch}`;
}

/** Public protocol identity only, if a future verified runtime provides one. */
export function safeAccountIdentifier(value: unknown): string | undefined {
  return typeof value === 'string' && /^[^\s<>"'`\\\x00-\x1f]{1,256}$/.test(value) ? value : undefined;
}
