// Separate read-only post-gate for the declared STORE0 serializer. Never executes Setup.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { inspectSetup, physical } from './setup-rewrite.mjs';
import { selectedSquirrelPackageIdentity } from './squirrel-package-identity.mjs';
const require = createRequire(import.meta.url);
const { locateSetupPayload, readZipDirectory } = require('./setup-resource.cjs');
const need = (ok, message) => { if (!ok) throw Error('CANONICAL_SETUP: ' + message); };
const CHUNK = 256 * 1024;
const pins = {
  'Update.exe': { size: 1899520, sha256: '76359cd4b0349a83337b941332ad042c90351c2bb0a4628307740324c97984cc' },
  'setupIcon.ico': { size: 84321, sha256: '2f00bea3b009bb113fce60f2dab997c107dc5d5defd151b7046d67d62ade1bbc' },
  'background.gif': { size: 266798, sha256: 'a12b67cd73467184d3ccfc473a5c476ac79e90251d7fa4d46a8e15d4c7922b47' },
};
const fingerprint = s => [s.dev, s.ino, s.mode, s.size, s.mtimeMs, s.ctimeMs, s.nlink].join(':');
function open(file) {
  const pin = physical(file), fd = fs.openSync(pin.file, 'r');
  try { need(fingerprint(pin.stat) === fingerprint(fs.fstatSync(fd)), 'opened input identity changed'); }
  catch (e) { fs.closeSync(fd); throw e; }
  return { ...pin, fd };
}
function unchanged(io) {
  const now = physical(io.file);
  need(fingerprint(io.stat) === fingerprint(now.stat) && fingerprint(io.stat) === fingerprint(fs.fstatSync(io.fd)) && JSON.stringify(io.ancestors) === JSON.stringify(now.ancestors), 'original input changed');
}
function read(io, offset, size) {
  need(Number.isSafeInteger(offset) && Number.isSafeInteger(size) && offset >= 0 && size >= 0 && offset + size <= io.stat.size && size <= CHUNK, 'bounded read');
  const b = Buffer.alloc(size); need(fs.readSync(io.fd, b, 0, size, offset) === size, 'short read'); return b;
}
function stream(io, offset, size, accept) {
  need(Number.isSafeInteger(offset) && Number.isSafeInteger(size) && offset >= 0 && size >= 0 && offset + size <= io.stat.size, 'stream range');
  while (size) { const count = Math.min(size, CHUNK); accept(read(io, offset, count)); offset += count; size -= count; }
}
function digest(io, algorithms = ['sha256']) {
  const hashes = algorithms.map(a => crypto.createHash(a)); stream(io, 0, io.stat.size, b => hashes.forEach(h => h.update(b)));
  return { file: io.file, size: io.stat.size, ...Object.fromEntries(algorithms.map((a, i) => [a, hashes[i].digest('hex')])) };
}

export function verifyCanonicalSetup({ setup, nupkg, releases }) {
  const selection = selectedSquirrelPackageIdentity(), PACKAGE = selection.packageName;
  need(path.basename(nupkg) === PACKAGE, 'selected package basename');
  let peIo, packageIo, releaseIo;
  try {
    peIo = open(setup); packageIo = open(nupkg); releaseIo = open(releases);
    // Shared code/resource preservation checker is named in the receipt; ZIP
    // body/range/metadata verification below is a separate reader implementation.
    const preservation = inspectSetup(setup);
    need(preservation.paddingProfile === 'CANONICAL_ZERO', 'canonical zero padding required');
    const located = locateSetupPayload(setup), payload = located.payload;
    need(payload.offset === preservation.payloadOffset && payload.size === preservation.payloadSize, 'independent PE locators disagree');
    const directory = readZipDirectory(setup, payload), packageInfo = digest(packageIo, ['sha256', 'sha1']), releaseInfo = digest(releaseIo);
    const releaseBytes = Buffer.from('\ufeff' + packageInfo.sha1.toUpperCase() + ' ' + PACKAGE + ' ' + packageInfo.size);
    need(releaseInfo.size === releaseBytes.length && releaseInfo.sha256 === crypto.createHash('sha256').update(releaseBytes).digest('hex'), 'external RELEASES binding');
    const expected = { ...pins, [PACKAGE]: packageInfo, RELEASES: releaseInfo }, names = Object.keys(expected).sort();
    need(directory.entries.length === 5, 'exact five members required');
    let nextOffset = 0; const entries = [];
    for (let i = 0; i < names.length; i++) {
      const e = directory.entries[i], name = names[i], pin = expected[name], nameBytes = Buffer.from(name);
      need(e.name === name, 'exact ordinal filename inventory');
      need(e.versionMadeBy === 20 && e.versionNeeded === 20 && e.flags === 0 && e.compression === 0 && e.dosTime === 0 && e.dosDate === 33 && e.extraBytes === 0 && e.commentBytes === 0 && e.disk === 0 && e.internalAttributes === 0 && e.externalAttributes === 0, 'MUXCODE_SETUP_STORE0_V1 metadata');
      need(e.localOffset === nextOffset && e.size === pin.size && e.compressedSize === e.size, 'contiguous stored body extent');
      const local = read(peIo, payload.offset + nextOffset, 30 + nameBytes.length);
      need(local.readUInt32LE(0) === 0x04034b50 && local.readUInt16LE(4) === 20 && local.readUInt16LE(6) === 0 && local.readUInt16LE(8) === 0 && local.readUInt16LE(10) === 0 && local.readUInt16LE(12) === 33 && local.readUInt32LE(14) === e.crc32 && local.readUInt32LE(18) === e.size && local.readUInt32LE(22) === e.size && local.readUInt16LE(26) === nameBytes.length && local.readUInt16LE(28) === 0 && local.subarray(30).equals(nameBytes), 'local and central metadata disagree');
      const body = nextOffset + local.length;
      need(body + e.size <= directory.centralOffset, 'entry escapes data area');
      const hash = crypto.createHash('sha256'); let crc = 0;
      stream(peIo, payload.offset + body, e.size, b => { crc = zlib.crc32(b, crc); hash.update(b); });
      need(crc === e.crc32 && hash.digest('hex') === pin.sha256, 'embedded CRC or independent identity mismatch');
      entries.push({ name, size: e.size, sha256: pin.sha256, crc32: crc }); nextOffset = body + e.size;
    }
    need(nextOffset === directory.centralOffset, 'hidden pre-central bytes');
    const setupInfo = digest(peIo);
    for (const io of [peIo, packageIo, releaseIo]) unchanged(io);
    selection.assertUnchanged();
    return {
      status: 'CANONICAL_SETUP_EXTERNAL_PAYLOAD_BINDING_PASS', serializer: 'MUXCODE_SETUP_STORE0_V1', epoch: '1980-01-01T00:00:00Z',
      setup: setupInfo, nupkg: packageInfo, releases: releaseInfo, embedded: { offset: payload.offset, size: payload.size, entries },
      preservation: { checker: 'setup-rewrite.mjs inspectSetup (shared independently reviewed supplier profile)', independentLocator: 'setup-resource.cjs locateSetupPayload', profileSha256: preservation.profileSha256, code: preservation.preservedCode, nonDataResources: preservation.nonDataResources, versionResource: preservation.versionResource, padding: 'CANONICAL_ZERO' },
      installerExecuted: false,
      limitations: ['Separate full NUPKG/loose identity validation remains required.', 'This read-only gate does not establish installation behavior or signing.', 'No writer receipt or separate ZIP digest is trusted for embedded payload acceptance.'],
    };
  } finally { for (const io of [peIo, packageIo, releaseIo]) if (io) fs.closeSync(io.fd); }
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) throw Error('Use canonical-artifact-stage.mjs through the official package flow.');
