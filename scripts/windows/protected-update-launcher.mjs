import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectZip, physical, verifyRange } from './canonical-zip.mjs';

// Enrolled 1.0.2 PolicyDelivery.exe verifies the installed root launcher by
// this digest before every future policy fetch. It is independent of MAIN.
export const launcherMember = 'lib/net45/muxcode_ExecutionStub.exe';
export const launcherSha256 = '00ac4c7b09f8476ecc9970d89f292373cc0a23561be9b5f5fdf0977276adece6';
const launcherSize = 340480;
const packageSha256 = '54dc2ac531bff88b6eff1cd0b3ed0f940e64ce605eaea8f610f01c7ffbffcde0';
const packageSize = 724782147;
const cache = fileURLToPath(new URL('../../.runtime-artifact-cache/' + packageSha256, import.meta.url));

export function needsProtectedLauncher(filename) {
  const match = /^muse_code_desktop_windows-(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-full\.nupkg$/.exec(path.basename(filename));
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  return major > 1 || major === 1 && (minor > 0 || patch >= 3);
}

export function verifyProtectedLauncher(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== launcherSize ||
      createHash('sha256').update(bytes).digest('hex') !== launcherSha256) {
    throw Error('PACKAGE_INPUT: installed policy service requires the exact released Windows launcher');
  }
}

export async function readProtectedLauncher(archive = process.env.MUXCODE_PREVIOUS_UPDATE_PACKAGE || cache) {
  const file = path.resolve(archive);
  const pins = physical(file);
  if (fs.statSync(file).size !== packageSize) throw Error('PACKAGE_INPUT: previous release package size');
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== packageSha256 || JSON.stringify(physical(file)) !== JSON.stringify(pins)) {
    throw Error('PACKAGE_INPUT: previous release package identity');
  }
  const entry = inspectZip(file).entries.find(e => e.name === launcherMember);
  if (!entry || entry.size !== launcherSize || JSON.stringify(entry.pins) !== JSON.stringify(pins)) {
    throw Error('PACKAGE_INPUT: previous release launcher identity');
  }
  const value = await verifyRange({ ...entry, sha256: launcherSha256 });
  return { name: launcherMember, source: file, pins, offset: entry.offset, size: entry.size,
    compressedSize: entry.compressedSize, method: entry.method, crc32: entry.crc32,
    sha256: value.sha256, compressedSha256: value.compressedSha256 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error('Expected selected NUPKG filename');
  if (needsProtectedLauncher(process.argv[2])) await readProtectedLauncher();
}
