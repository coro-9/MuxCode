// Read-only offline nupkg inventory qualification. Never extracts, runs, signs,
// installs or writes an owner profile. A receipt is NOT installed acceptance.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { canonicalPath } from './package-input-policy.mjs';
const require = createRequire(import.meta.url);
const yauzl = require('yauzl');
const { DOMParser } = require('@xmldom/xmldom');
const semver = require('semver');
const PACKAGE_ID = 'muse_code_desktop_windows';
const MAX_EXPANDED = 4 * 1024 ** 3;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function checkedName(name) {
  if (name.includes('\\')) throw Error('PACKAGE_QA: noncanonical separator');
  const p = canonicalPath(name);
  if (/(?:^|\/)(?:user-?data|profiles?|conversations?|credentials?|auth\.json|tokens?\.json|\.env|\.ssh|\.codex|\.muse)(?:\/|$)/i.test(p) || /\.(?:db|sqlite|pfx|p12|key|pem)$/i.test(p))
    throw Error('PACKAGE_QA: protected user-data or signing material');
  return p;
}
function manifestIdentity(bytes, plan) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error('PACKAGE_QA: XML entities forbidden');
  let invalid = false;
  const doc = new DOMParser({ onError: () => { invalid = true; } }).parseFromString(text, 'text/xml');
  if (invalid || doc.documentElement.tagName !== 'package') throw Error('PACKAGE_QA: malformed nuspec');
  const single = name => { const nodes = doc.getElementsByTagName(name); if (nodes.length !== 1 || nodes[0].childNodes.length !== 1 || nodes[0].firstChild.nodeType !== 3) throw Error('PACKAGE_QA: ambiguous nuspec identity'); return nodes[0].textContent; };
  const metadata = doc.getElementsByTagName('metadata');
  if (metadata.length !== 1 || metadata[0].parentNode !== doc.documentElement) throw Error('PACKAGE_QA: invalid metadata scope');
  for (const name of ['id','version']) if (doc.getElementsByTagName(name)[0]?.parentNode !== metadata[0]) throw Error('PACKAGE_QA: invalid identity scope');
  if (single('id') !== PACKAGE_ID || single('version') !== plan.version) throw Error('PACKAGE_QA: package identity mismatch');
  // Existing full-package line has no approved package dependencies. Adding one
  // requires a separately reviewed inventory/notice/upgrade decision.
  if (doc.getElementsByTagName('dependency').length) throw Error('PACKAGE_QA: unexpected package dependency');
}

export async function qualifyUpdatePackage(file, inputPlan) {
  const plan = structuredClone(inputPlan); // snapshot before any async work
  if (plan?.schema !== 1 || plan.packageId !== PACKAGE_ID || plan.platform !== 'win32' || plan.arch !== 'x64' ||
      !semver.valid(plan.version) || !semver.valid(plan.installedVersion) || !semver.gt(plan.version, plan.installedVersion) ||
      !/^[a-f0-9]{64}$/.test(plan.sourceManifestSha256) || !Array.isArray(plan.files) || !plan.files.length || plan.files.length > 20000)
    throw Error('PACKAGE_QA: invalid identity or non-forward upgrade plan');
  if (path.basename(file) !== `${PACKAGE_ID}-${plan.version}-full.nupkg`) throw Error('PACKAGE_QA: unexpected package filename');
  const expected = new Map(); let totalExpected = 0;
  for (const row of plan.files) {
    const name = checkedName(row.path), key = name.toLowerCase();
    if (expected.has(key) || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || !/^[a-f0-9]{64}$/.test(row.sha256)) throw Error('PACKAGE_QA: invalid expected inventory');
    totalExpected += row.bytes; if (totalExpected > MAX_EXPANDED) throw Error('PACKAGE_QA: expanded inventory too large');
    expected.set(key, { ...row, path: name });
  }
  const nuspec = `${PACKAGE_ID}.nuspec`;
  if (!expected.has(nuspec) || expected.get(nuspec).bytes > 65536) throw Error('PACKAGE_QA: missing or oversized nuspec');
  // Do not follow links/reparse points for the archive or any ancestor.
  const absolute = path.resolve(file); let cursor = path.parse(absolute).root;
  for (const part of absolute.slice(cursor.length).split(path.sep)) { cursor = path.join(cursor, part); if (fs.lstatSync(cursor).isSymbolicLink()) throw Error('PACKAGE_QA: linked package input'); }
  const before = fs.statSync(absolute);
  if (!before.isFile() || before.size > MAX_EXPANDED) throw Error('PACKAGE_QA: invalid archive');
  const fd = fs.openSync(absolute, 'r');
  try {
    const archiveHash = createHash('sha256');
    for await (const bytes of fs.createReadStream(absolute, { fd, autoClose: false, start: 0 })) archiveHash.update(bytes);
    const zip = await new Promise((resolve, reject) => yauzl.fromFd(fd, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true }, (err, result) => err ? reject(err) : resolve(result)));
    const seen = new Set(), rows = []; let expanded = 0;
    await new Promise((resolve, reject) => {
      let stopped = false;
      const fail = err => { if (!stopped) { stopped = true; reject(err); } };
      zip.on('error', fail);
      zip.on('end', () => { if (!stopped) { stopped = true; resolve(); } });
      zip.on('entry', entry => {
        (async () => {
          const name = checkedName(entry.fileName), key = name.toLowerCase(), row = expected.get(key);
          if (!row || row.path !== name || seen.has(key)) throw Error('PACKAGE_QA: unexpected or duplicate entry');
          if ((entry.generalPurposeBitFlag & 1) || ![0,8].includes(entry.compressionMethod) ||
              ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) throw Error('PACKAGE_QA: encrypted or linked entry');
          if (entry.uncompressedSize !== row.bytes || (expanded += row.bytes) > MAX_EXPANDED) throw Error('PACKAGE_QA: entry size mismatch');
          seen.add(key);
          const stream = await new Promise((resolve, reject) => zip.openReadStream(entry, (err, result) => err ? reject(err) : resolve(result)));
          const hash = createHash('sha256'), pieces = []; let bytes = 0;
          // yauzl 2/fd-slicer predates modern stream close semantics. Consume
          // its documented data/end events, not an async iterator waiting for
          // a close event that the legacy stored-entry stream never emits.
          await new Promise((resolve, reject) => {
            stream.on('error', reject);
            stream.on('data', chunk => {
              bytes += chunk.length;
              if (bytes > row.bytes) { stream.destroy(); reject(Error('PACKAGE_QA: oversized entry')); return; }
              hash.update(chunk); if (name === nuspec) pieces.push(chunk);
            });
            stream.on('end', resolve);
          });
          if (bytes !== row.bytes || hash.digest('hex') !== row.sha256) throw Error('PACKAGE_QA: content mismatch');
          if (name === nuspec) manifestIdentity(Buffer.concat(pieces), plan);
          rows.push(row); if (!stopped) zip.readEntry();
        })().catch(fail);
      });
      zip.readEntry();
    });
    if (seen.size !== expected.size) throw Error('PACKAGE_QA: missing expected entry');
    const after = fs.fstatSync(fd);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino) throw Error('PACKAGE_QA: package changed during inspection');
    return { status: 'OFFLINE_INVENTORY_MATCH', installable: false, windowsSignature: 'NOT_VERIFIED',
      installedQualification: 'NOT_RUN', packageId: PACKAGE_ID, version: plan.version, sourceManifestSha256: plan.sourceManifestSha256,
      archiveSha256: archiveHash.digest('hex'), archiveBytes: after.size, expandedBytes: expanded,
      files: rows.sort((a,b) => a.path.localeCompare(b.path)), profileRead: false, extracted: false };
  } finally { fs.closeSync(fd); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 4) throw Error('Usage: node qualify-update-package.mjs <task-package.nupkg> <trusted-plan.json>');
    console.log(JSON.stringify(await qualifyUpdatePackage(process.argv[2], JSON.parse(fs.readFileSync(process.argv[3], 'utf8'))), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
