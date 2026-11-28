// Evidence prototype. No executable is loaded or run. All I/O is bounded streaming.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { selectedSquirrelPackageIdentity } from './squirrel-package-identity.mjs';
import { selectedSetupVersionResource, deriveSetupVersionProfile } from './setup-version-resource.mjs';

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const fail = message => { throw new Error(`SETUP_REWRITE: ${message}`); };
const need = (value, message) => { if (!value) fail(message); };
const profileBytes = fs.readFileSync(new URL('./setup-profile.json', import.meta.url));
need(sha(profileBytes) === 'c878a6dcc9a5ba8dbc4de7f82e8fc99f51cda6f64825a0f1f1649c166cb0fadd', 'unapproved static profile');
const P = JSON.parse(profileBytes);
const CHUNK = 256 * 1024, align = (n, a) => Math.ceil(n / a) * a;
const FILE_PIN = Symbol('original qualified file identity');
const ZIP_PIN = Symbol('original external input identities');
const STATIC_FILES = {
  'Update.exe': { size: 1899520, sha256: '76359cd4b0349a83337b941332ad042c90351c2bb0a4628307740324c97984cc' },
  'setupIcon.ico': { size: 84321, sha256: '2f00bea3b009bb113fce60f2dab997c107dc5d5defd151b7046d67d62ade1bbc' },
  'background.gif': { size: 266798, sha256: 'a12b67cd73467184d3ccfc473a5c476ac79e90251d7fa4d46a8e15d4c7922b47' },
};

export function physical(file, directory = false) {
  need(typeof file === 'string' && path.isAbsolute(file), 'absolute physical path required');
  const full = path.resolve(file), root = path.parse(full).root;
  need(path.resolve(file) === file && !file.includes('\0'), 'canonical absolute physical path required');
  let at = root; const ancestors = [];
  const rootStat = fs.lstatSync(root); ancestors.push([root, rootStat.dev, rootStat.ino, rootStat.mode]);
  for (const part of full.slice(root.length).split(path.sep).filter(Boolean)) {
    at = path.join(at, part); const st = fs.lstatSync(at), real = fs.realpathSync.native(at);
    need(!st.isSymbolicLink() && (process.platform === 'win32' ? real.toLowerCase() === at.toLowerCase() : real === at), 'linked path');
    if (at !== full || directory) ancestors.push([at, st.dev, st.ino, st.mode]);
  }
  const stat = fs.lstatSync(full);
  need(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1, 'single-link physical file required');
  return { file: full, stat, ancestors };
}
function same(a, b) { return ['size', 'mtimeMs', 'ctimeMs', 'ino', 'dev', 'mode', 'nlink'].every(k => a[k] === b[k]); }
function stablePath(pin) {
  const now = physical(pin.file);
  need(same(pin.stat, now.stat) && JSON.stringify(pin.ancestors) === JSON.stringify(now.ancestors), 'input changed');
}
function open(file) {
  const info = physical(file), fd = fs.openSync(info.file, 'r');
  try { need(same(info.stat, fs.fstatSync(fd)), 'open identity changed'); }
  catch (e) { fs.closeSync(fd); throw e; }
  return { ...info, fd };
}
function stable(io) { need(same(io.stat, fs.fstatSync(io.fd)), 'input changed'); stablePath(io); }
function read(io, at, size) {
  need(Number.isSafeInteger(at) && Number.isSafeInteger(size) && at >= 0 && size >= 0 && at + size <= io.stat.size && size <= CHUNK, 'bounded read range');
  const b = Buffer.alloc(size); need(fs.readSync(io.fd, b, 0, size, at) === size, 'short read'); return b;
}
function range(io, at, size, consume) {
  need(Number.isSafeInteger(at) && Number.isSafeInteger(size) && at >= 0 && size >= 0 && at + size <= io.stat.size, 'stream range');
  while (size) { const length = Math.min(size, CHUNK); consume(read(io, at, length)); at += length; size -= length; }
}
function digestRange(io, at, size, algorithm = 'sha256') {
  const hash = crypto.createHash(algorithm); range(io, at, size, b => hash.update(b)); return hash.digest('hex');
}
function zero(io, at, size) { range(io, at, size, b => need(b.every(x => x === 0), 'nonzero unowned padding')); }
function normalizedHeader(header) {
  const result = Buffer.from(header); for (const at of P.mutableHeaderOffsets) result.fill(0, at, at + 4); return result;
}
function resources(prefix) {
  const claimed = [], visited = new Set(), leaves = [], identities = new Set();
  const claim = (at, size) => { need(at >= 0 && size > 0 && at + size <= prefix.length, 'resource metadata bounds'); claimed.push([at, at + size]); return prefix.subarray(at, at + size); };
  function key(raw) {
    if (!(raw & 0x80000000)) { need(raw <= 65535, 'resource numeric key'); return raw; }
    const at = raw & 0x7fffffff, count = claim(at, 2).readUInt16LE(0);
    need(count > 0 && count <= 256, 'resource string bounds'); return claim(at + 2, count * 2).toString('utf16le');
  }
  function visit(at, keys = []) {
    need(keys.length < 3 && !visited.has(at), 'resource cycle/depth'); visited.add(at);
    const h = claim(at, 16), named = h.readUInt16LE(12), count = named + h.readUInt16LE(14);
    need(count > 0 && count < 64, 'resource entry count'); const entries = claim(at + 16, count * 8);
    const siblings = new Set();
    for (let i = 0; i < count; i++) {
      const raw = entries.readUInt32LE(i * 8), target = entries.readUInt32LE(i * 8 + 4);
      need(Boolean(raw & 0x80000000) === (i < named), 'resource key ordering');
      const k = key(raw), id = `${typeof k}:${String(k).toLowerCase()}`; need(!siblings.has(id), 'resource alias'); siblings.add(id);
      const next = [...keys, k];
      if (target & 0x80000000) visit(target & 0x7fffffff, next);
      else {
        need(next.length === 3, 'resource leaf depth'); const data = claim(target, 16), identity = JSON.stringify(next);
        need(!identities.has(identity), 'duplicate resource'); identities.add(identity);
        leaves.push({ keys: next, descriptor: target, rva: data.readUInt32LE(0), size: data.readUInt32LE(4), codepage: data.readUInt32LE(8), reserved: data.readUInt32LE(12) });
      }
    }
  }
  visit(0); claimed.sort((a, b) => a[0] - b[0]); let end = 0;
  for (const [start, stop] of claimed) { need(start >= end, 'overlapping resource metadata'); need(prefix.subarray(end, start).every(x => x === 0), 'resource prefix slack'); end = stop; }
  need(prefix.subarray(end).every(x => x === 0), 'resource prefix trailing slack'); return leaves;
}

function inspect(io) {
  const versionResource=selectedSetupVersionResource(), P=deriveSetupVersionProfile(JSON.parse(profileBytes),versionResource.bytes);
  const header = read(io, 0, P.headerSize);
  need(sha(normalizedHeader(header)) === P.normalizedHeaderSha256, 'unapproved PE header/code identity');
  const op = P.optionalAt, st = P.sectionAt;
  const sections = Array.from({ length: 5 }, (_, i) => {
    const at = st + i * 40;
    return { name: header.toString('ascii', at, at + 8).replace(/\0.*$/, ''), virtualSize: header.readUInt32LE(at + 8), rva: header.readUInt32LE(at + 12), size: header.readUInt32LE(at + 16), offset: header.readUInt32LE(at + 20) };
  });
  const rsrc = sections[3], reloc = sections[4];
  need(rsrc.virtualSize === header.readUInt32LE(op + 116) && rsrc.size === align(rsrc.virtualSize, 512), 'resource extents');
  need(reloc.offset === rsrc.offset + rsrc.size && reloc.rva === align(rsrc.rva + rsrc.virtualSize, 4096), 'relocation layout');
  need(io.stat.size === reloc.offset + reloc.size, 'overlay/truncation');
  need(header.readUInt32LE(op + 136) === reloc.rva && header.readUInt32LE(op + 140) === reloc.virtualSize, 'relocation directory');
  need(header.readUInt32LE(op + 56) === align(reloc.rva + reloc.virtualSize, 4096), 'image size');
  need(header.readUInt32LE(op + 8) === sections.slice(1).reduce((n, s) => n + s.size, 0), 'initialized data size');
  for (const expected of P.sections) {
    const s = sections.find(x => x.name === expected.name);
    need(s.size === expected.size && s.virtualSize === expected.virtualSize && (s.name === '.reloc' || s.offset === expected.offset && s.rva === expected.rva), 'preserved section shape');
    need(digestRange(io, s.offset, s.size) === expected.sha256, `pinned ${s.name} bytes`);
  }
  const preservedRva = (rva, size) => {
    need(size > 0 && rva < P.resourceRva && rva + size <= P.resourceRva, 'pointer enters moved range');
    const matches = sections.slice(0, 3).filter(s => rva >= s.rva && rva + size <= s.rva + s.size);
    need(matches.length === 1, 'pointer outside preserved raw sections'); return matches[0].offset + rva - matches[0].rva;
  };
  // Every directory other than the two deliberately moved directories is pinned
  // by the vendor header and must still live entirely in preserved raw sections.
  for (let i = 0; i < 16; i++) {
    if (i === 2 || i === 5) continue;
    const rva = header.readUInt32LE(op + 96 + i * 8), size = header.readUInt32LE(op + 100 + i * 8);
    if (rva || size) preservedRva(rva, size);
  }
  const debugRva = header.readUInt32LE(op + 144), debugSize = header.readUInt32LE(op + 148);
  need(debugSize % 28 === 0, 'debug directory size');
  const debug = read(io, preservedRva(debugRva, debugSize), debugSize);
  for (let at = 0; at < debug.length; at += 28) {
    const size = debug.readUInt32LE(at + 16), rva = debug.readUInt32LE(at + 20), raw = debug.readUInt32LE(at + 24);
    if (size) need(preservedRva(rva, size) === raw, 'debug raw pointer enters moved/outside range');
    else need(rva === 0 && raw === 0, 'empty debug pointer');
  }
  const relocationBytes = read(io, reloc.offset, reloc.virtualSize); let cursor = 0, count = 0;
  while (cursor < relocationBytes.length) {
    need(cursor + 8 <= relocationBytes.length, 'relocation block header');
    const page = relocationBytes.readUInt32LE(cursor), size = relocationBytes.readUInt32LE(cursor + 4);
    need(page % 4096 === 0 && size >= 8 && size % 2 === 0 && cursor + size <= relocationBytes.length, 'relocation block size');
    for (let at = cursor + 8; at < cursor + size; at += 2) {
      const entry = relocationBytes.readUInt16LE(at), type = entry >>> 12;
      need(type === 0 || type === 3, 'relocation type');
      if (type) { const target = page + (entry & 4095); need(target + 4 <= P.resourceRva, 'relocation target moves'); count++; }
    }
    cursor += size;
  }
  need(count === 3033, 'relocation count'); zero(io, reloc.offset + reloc.virtualSize, reloc.size - reloc.virtualSize);
  const prefix = read(io, P.resourceOffset, P.resourcePrefixSize), leaves = resources(prefix), normalizedPrefix = Buffer.from(prefix);
  need(leaves.length === P.resources.length, 'resource inventory count');
  const data = leaves.find(r => JSON.stringify(r.keys) === '["DATA",131,1033]');
  need(data && data.rva === P.resourceRva + P.resourcePrefixSize && data.size >= 256 && data.size < 2 ** 31, 'DATA-first payload');
  const tailRelative = align(P.resourcePrefixSize + data.size, 4), tailOffset = P.resourceOffset + tailRelative;
  need(rsrc.virtualSize === tailRelative + P.tailSize, 'resource tail extent');
  for (let i = 0; i < leaves.length; i++) {
    const r = leaves[i], expected = P.resources[i];
    need(JSON.stringify(r.keys) === JSON.stringify(expected.keys) && r.descriptor === expected.descriptor && r.reserved === 0 && r.codepage === expected.codepage, 'resource identity/metadata');
    normalizedPrefix.writeUInt32LE(0, r.descriptor);
    if (i === 0) normalizedPrefix.writeUInt32LE(0, r.descriptor + 4);
    else need(r.size === expected.size && r.rva === P.resourceRva + tailRelative + expected.tailOffset, 'non-DATA resource layout');
    // Only the expected local VERSIONINFO size varies in this otherwise pinned
    // resource table. Normalize that one size back to the reviewed base table.
    if(JSON.stringify(r.keys)==='[16,1,1033]') normalizedPrefix.writeUInt32LE(JSON.parse(profileBytes).resources[i].size,r.descriptor+4);
  }
  need(sha(normalizedPrefix) === P.normalizedResourcePrefixSha256, 'resource metadata/padding identity');
  const tail = read(io, tailOffset, P.tailSize), canonicalTail = Buffer.from(tail);
  // Derive the complete expected original tail from individually pinned leaves
  // plus the exact selected writer's alignment pattern. No unknown byte escapes.
  const expectedOriginalTail=Buffer.alloc(tail.length);let expectedEnd=0;
  for(const r of P.resources.slice(1)){
    need(r.tailOffset>=expectedEnd&&r.tailOffset-expectedEnd<=3,'resource tail overlap/slack');
    Buffer.from('PADDINGX').copy(expectedOriginalTail,expectedEnd,0,r.tailOffset-expectedEnd);
    const leaf=tail.subarray(r.tailOffset,r.tailOffset+r.size);need(leaf.length===r.size&&sha(leaf)===r.sha256,'non-DATA resource bytes');leaf.copy(expectedOriginalTail,r.tailOffset);expectedEnd=r.tailOffset+r.size;
  }
  need(tail.length-expectedEnd>=0&&tail.length-expectedEnd<=3,'resource tail trailing slack');Buffer.from('PADDINGX').copy(expectedOriginalTail,expectedEnd,0,tail.length-expectedEnd);
  const originalTail = sha(tail) === sha(expectedOriginalTail);
  let tailEnd = 0;
  const padding = (start, end) => {
    const gap = tail.subarray(start, end);
    // Selected writer emits only these exact <=3-byte PADDINGX prefixes.
    // Original mode requires the complete pinned tail, not arbitrary such bytes.
    need(gap.length <= 3 && (originalTail ? gap.equals(Buffer.from('PADDINGX').subarray(0, gap.length)) : gap.every(x => x === 0)), 'resource tail slack');
    canonicalTail.fill(0, start, end);
  };
  for (const r of P.resources.slice(1)) {
    need(r.tailOffset >= tailEnd, 'resource tail overlap'); padding(tailEnd, r.tailOffset);
    need(sha(tail.subarray(r.tailOffset, r.tailOffset + r.size)) === r.sha256, 'non-DATA resource bytes'); tailEnd = r.tailOffset + r.size;
  }
  padding(tailEnd, tail.length);
  // The selected writer may emit this <=3-byte prefix after DATA, but only
  // the complete pinned original tail/code profile can authorize it. Derived
  // images retain zero padding; zero-only legacy fixtures remain supported.
  const dataPadding = read(io, P.resourceOffset + P.resourcePrefixSize + data.size, tailRelative - P.resourcePrefixSize - data.size);
  need(dataPadding.length <= 3 && (dataPadding.every(x => x === 0) || originalTail && dataPadding.equals(Buffer.from('PADDINGX').subarray(0, dataPadding.length))), 'DATA resource alignment padding');
  // Selected Win32 writer uses this exact 16-byte repeating sequence only in
  // the final <512-byte section-alignment gap (observed raw03/raw04). Permit it
  // only alongside the complete pinned original resource tail. Output remains
  // all zero; no arbitrary unowned bytes, partial pattern or mixed form passes.
  const rawPadding = read(io, rsrc.offset + rsrc.virtualSize, rsrc.size - rsrc.virtualSize);
  const rawPattern = Buffer.from('PADDINGXXPADDING');
  need(rawPadding.length < 512 && (rawPadding.every(x => x === 0) || originalTail && rawPadding.every((x, i) => x === rawPattern[i % rawPattern.length])), 'resource raw-alignment padding');
  stable(io);versionResource.assertUnchanged();
  return { header, prefix, tail, canonicalTail, originalTail, sections, data, tailRelative, relocationBytes, payloadOffset: P.resourceOffset + P.resourcePrefixSize, profile:P, versionResource:{version:versionResource.version,size:versionResource.bytes.length,sha256:versionResource.sha256} };
}

export function inspectSetup(file) {
  const io = open(file); try { const v = inspect(io); return { policy: P.policy, paddingProfile: v.originalTail ? 'EXACT_PINNED_ORIGINAL_PADDINGX' : 'CANONICAL_ZERO', bytes: io.stat.size, payloadOffset: v.payloadOffset, payloadSize: v.data.size, sections: v.sections, profileSha256: sha(profileBytes), preservedCode: P.sections, nonDataResources: v.profile.resources.slice(1), versionResource:v.versionResource }; } finally { fs.closeSync(io.fd); }
}

function whole(file, algorithms = ['sha256']) {
  const io = open(file);
  try {
    const hashes = algorithms.map(a => crypto.createHash(a)); range(io, 0, io.stat.size, b => hashes.forEach(h => h.update(b))); stable(io);
    const result = { file: io.file, size: io.stat.size, ...Object.fromEntries(algorithms.map((a, i) => [a, hashes[i].digest('hex')])) };
    Object.defineProperty(result, FILE_PIN, { value: { file: io.file, stat: io.stat, ancestors: io.ancestors } }); return result;
  }
  finally { fs.closeSync(io.fd); }
}

export function verifyCanonicalSetupZip({ archive, nupkg, releases }) {
  const selection = selectedSquirrelPackageIdentity(), PACKAGE = selection.packageName;
  need(path.basename(nupkg) === PACKAGE, 'selected package filename');
  const packageInfo = whole(nupkg, ['sha256', 'sha1']), releaseInfo = whole(releases);
  const expectedRelease = Buffer.from('\ufeff' + packageInfo.sha1.toUpperCase() + ' ' + PACKAGE + ' ' + packageInfo.size);
  need(releaseInfo.size === expectedRelease.length && releaseInfo.sha256 === sha(expectedRelease), 'RELEASES binding');
  const expected = { ...STATIC_FILES, [PACKAGE]: packageInfo, RELEASES: releaseInfo }, names = Object.keys(expected).sort();
  const io = open(archive);
  try {
    const end = read(io, io.stat.size - 22, 22);
    need(end.readUInt32LE(0) === 0x06054b50 && end.readUInt16LE(4) === 0 && end.readUInt16LE(6) === 0 && end.readUInt16LE(8) === 5 && end.readUInt16LE(10) === 5 && end.readUInt16LE(20) === 0, 'canonical ZIP EOCD');
    const centralSize = end.readUInt32LE(12), centralOffset = end.readUInt32LE(16);
    need(centralSize <= 4096 && centralOffset + centralSize + 22 === io.stat.size, 'canonical ZIP central extent');
    const central = read(io, centralOffset, centralSize); let at = 0, localOffset = 0; const entries = [];
    for (const name of names) {
      need(at + 46 <= central.length && central.readUInt32LE(at) === 0x02014b50, 'canonical ZIP directory');
      const n = Buffer.from(name), c = central.subarray(at, at + 46), e = expected[name];
      need(c.readUInt16LE(4) === 20 && c.readUInt16LE(6) === 20 && c.readUInt16LE(8) === 0 && c.readUInt16LE(10) === 0 && c.readUInt16LE(12) === 0 && c.readUInt16LE(14) === 33 && c.readUInt32LE(20) === e.size && c.readUInt32LE(24) === e.size && c.readUInt16LE(28) === n.length && c.subarray(30, 42).every(x => x === 0) && c.readUInt32LE(42) === localOffset, 'canonical STORE0 metadata');
      need(central.subarray(at + 46, at + 46 + n.length).equals(n), 'canonical ZIP name/order');
      const local = read(io, localOffset, 30 + n.length), bodyOffset = localOffset + local.length;
      need(bodyOffset + e.size <= centralOffset, 'canonical ZIP body range');
      need(local.readUInt32LE(0) === 0x04034b50 && local.subarray(4, 26).equals(c.subarray(6, 28)) && local.readUInt16LE(26) === n.length && local.readUInt16LE(28) === 0 && local.subarray(30).equals(n), 'canonical local/central disagreement');
      const hash = crypto.createHash('sha256'); let crc = 0;
      range(io, bodyOffset, e.size, b => { hash.update(b); crc = zlib.crc32(b, crc); });
      need(crc === c.readUInt32LE(16) && hash.digest('hex') === e.sha256, 'canonical entry CRC/identity');
      entries.push({ name, size: e.size, sha256: e.sha256, crc32: crc }); localOffset = bodyOffset + e.size; at += 46 + n.length;
    }
    need(at === central.length && localOffset === centralOffset, 'canonical ZIP hidden bytes');
    const sha256 = digestRange(io, 0, io.stat.size); stable(io); stablePath(packageInfo[FILE_PIN]); stablePath(releaseInfo[FILE_PIN]); selection.assertUnchanged();
    const result = { policy: 'MUXCODE_SETUP_STORE0_V1', epoch: '1980-01-01T00:00:00Z', file: io.file, size: io.stat.size, sha256, entries };
    Object.defineProperty(result, ZIP_PIN, { value: [packageInfo[FILE_PIN], releaseInfo[FILE_PIN], { file: io.file, stat: io.stat, ancestors: io.ancestors }] }); return result;
  } finally { fs.closeSync(io.fd); }
}

export function rewriteSetup({ source, sourceSha256, archive, nupkg, releases, output }) {
  need(/^[a-f0-9]{64}$/.test(sourceSha256), 'expected raw Setup hash required');
  need(path.isAbsolute(output), 'absolute output required'); physical(path.dirname(output), true);
  need(!fs.existsSync(output), 'fresh output required');
  const zip = verifyCanonicalSetupZip({ archive, nupkg, releases });
  let input, zipInput, out;
  try {
    input = open(source); zipInput = open(archive);
    const v = inspect(input), P=v.profile; need(digestRange(input, 0, input.stat.size) === sourceSha256, 'raw Setup hash mismatch');
    need(zipInput.stat.size === zip.size && digestRange(zipInput, 0, zip.size) === zip.sha256, 'archive changed after verification');
    const resourceVirtualSize = align(P.resourcePrefixSize + zip.size, 4) + P.tailSize, resourceRawSize = align(resourceVirtualSize, 512);
    const relocOffset = P.resourceOffset + resourceRawSize, relocRva = align(P.resourceRva + resourceVirtualSize, 4096);
    need(relocOffset + 6656 < 2 ** 31 && relocRva + 6656 < 2 ** 31, 'PE output bounds');
    const header = Buffer.from(v.header), prefix = Buffer.from(v.prefix), op = P.optionalAt, st = P.sectionAt;
    header.writeUInt32LE(44544 + 3584 + resourceRawSize + 6656, op + 8);
    header.writeUInt32LE(align(relocRva + 6412, 4096), op + 56);
    header.writeUInt32LE(resourceVirtualSize, op + 116); header.writeUInt32LE(relocRva, op + 136);
    header.writeUInt32LE(resourceVirtualSize, st + 3 * 40 + 8); header.writeUInt32LE(resourceRawSize, st + 3 * 40 + 16);
    header.writeUInt32LE(relocRva, st + 4 * 40 + 12); header.writeUInt32LE(relocOffset, st + 4 * 40 + 20);
    prefix.writeUInt32LE(zip.size, P.resources[0].descriptor + 4);
    const tailRelative = align(P.resourcePrefixSize + zip.size, 4);
    for (const r of P.resources.slice(1)) prefix.writeUInt32LE(P.resourceRva + tailRelative + r.tailOffset, r.descriptor);
    need(normalizedHeader(header).equals(normalizedHeader(v.header)), 'header mutation outside whitelist');
    out = fs.openSync(output, 'wx'); let position = 0;
    const write = bytes => { let at = 0; while (at < bytes.length) { const n = fs.writeSync(out, bytes, at, bytes.length - at, position); need(n > 0, 'short output write'); at += n; position += n; } };
    write(header); range(input, P.headerSize, P.resourceOffset - P.headerSize, write); write(prefix);
    range(zipInput, 0, zip.size, write); write(Buffer.alloc(tailRelative - P.resourcePrefixSize - zip.size)); write(v.canonicalTail);
    write(Buffer.alloc(resourceRawSize - resourceVirtualSize)); range(input, v.sections[4].offset, v.sections[4].size, write);
    need(position === relocOffset + 6656, 'output extent'); fs.fsyncSync(out); fs.closeSync(out); out = undefined;
    stable(input); stable(zipInput);
    const result = inspectSetup(output), outputIo = open(output); let digest;
    try {
      const fullHash = crypto.createHash('sha256'), payloadHash = crypto.createHash('sha256'); let at = 0;
      range(outputIo, 0, outputIo.stat.size, b => {
        fullHash.update(b);
        const from = Math.max(0, result.payloadOffset - at), to = Math.min(b.length, result.payloadOffset + result.payloadSize - at);
        if (to > from) payloadHash.update(b.subarray(from, to)); at += b.length;
      });
      need(payloadHash.digest('hex') === zip.sha256, 'written DATA bytes differ'); stable(outputIo);
      digest = { file: outputIo.file, size: outputIo.stat.size, sha256: fullHash.digest('hex') };
    } finally { fs.closeSync(outputIo.fd); }
    stable(input); stable(zipInput); for (const pin of zip[ZIP_PIN]) stablePath(pin);
    return { status: 'DETERMINISTIC_SETUP_REWRITE_PASS', policy: P.policy, source: { file: input.file, size: input.stat.size, sha256: sourceSha256 }, archive: zip, output: digest, inspected: result, installerExecuted: false, profileSha256: sha(profileBytes), limitations: ['Prototype: source raw payload gates and final full package gates remain separate required checks.'] };
  } finally { if (out !== undefined) fs.closeSync(out); if (input) fs.closeSync(input.fd); if (zipInput) fs.closeSync(zipInput.fd); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fail('Library prototype only; root resource gate and explicit arguments required.');
}
