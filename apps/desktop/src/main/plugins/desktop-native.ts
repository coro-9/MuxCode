import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { desktopParameterApproval, googleProductionClient } from './desktop-native-approval.js';

const member = 'assets/google-desktop-oauth.json';
export function packagedDesktopParameter(packaged: boolean, appPath: string, version: unknown, clientId: unknown): string | null {
  const approval = desktopParameterApproval;
  if (!packaged || basename(appPath) !== 'app.asar' || !approval ||
      clientId !== googleProductionClient || approval.clientId !== clientId || approval.version !== version ||
      !/^[a-f0-9]{64}$/.test(approval.parameterSha256) || !/^[a-f0-9]{64}$/.test(approval.provenanceSha256)) return null;
  try {
    const raw = readFileSync(join(appPath, member));
    if (raw.length < 40 || raw.length > 200) return null;
    const item = JSON.parse(raw.toString('utf8')) as {client_secret?: unknown};
    const value = item.client_secret;
    if (typeof value !== 'string' || !/^GOCSPX-[A-Za-z0-9_-]{20,128}$/.test(value) ||
        !raw.equals(Buffer.from(JSON.stringify({client_secret:value}) + '\n')) ||
        createHash('sha256').update(value, 'ascii').digest('hex') !== approval.parameterSha256) return null;
    return value;
  } catch {
    return null;
  }
}
