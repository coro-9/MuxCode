import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Artifacts,
  artifactUrl,
  installExeBytes,
  installZipBytes,
} from './artifacts.js';
import { ARTIFACT_PINS } from './pins.js';
import { FD_LICENSE, JQ_LICENSE } from './tool-licenses.js';

/** Minimal stored (uncompressed) ZIP builder for hermetic install tests. */
function storedZip(entries: { path: string; data: Buffer; symlink?: boolean }[]): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.path, 'utf8');
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0, 8);
    head.writeUInt16LE(0, 10);
    head.writeUInt32LE(0, 14);
    head.writeUInt32LE(e.data.length, 18);
    head.writeUInt32LE(e.data.length, 22);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(0, 28);
    chunks.push(head, name, e.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt32LE(0, 14);
    c.writeUInt32LE(e.data.length, 20);
    c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(0, 30);
    c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34);
    c.writeUInt16LE(0, 36);
    c.writeUInt32LE(e.symlink ? (0xa000 << 16) >>> 0 : 0, 38);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + e.data.length;
  }
  const dirStart = offset;
  const dir = Buffer.concat(central);
  offset += dir.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(dirStart, 16);
  return Buffer.concat([...chunks, dir, end]);
}

describe('beta.11 artifact pins', () => {
  it('pins eight artifacts with exact digests and permissive licenses', () => {
    assert.deepEqual(Object.keys(ARTIFACT_PINS).sort(), ['ast-grep', 'cpu', 'fd', 'jq', 'ripgrep', 'sqlite', 'vulkan', 'yq']);
    for (const [id, pin] of Object.entries(ARTIFACT_PINS)) {
      assert.match(pin.sha256, /^[a-f0-9]{64}$/, id);
      assert.ok(pin.bytes > 0, id);
      assert.ok(pin.executable.endsWith('.exe'), id);
      assert.ok(!/gpl|copyleft/i.test(pin.license), `${id} license`);
    }
  });
  it('routes downloads to pinned origins', () => {
    assert.equal(artifactUrl(ARTIFACT_PINS.sqlite), 'https://www.sqlite.org/2026/sqlite-tools-win-x64-3530400.zip');
    assert.equal(
      artifactUrl(ARTIFACT_PINS.fd),
      'https://github.com/sharkdp/fd/releases/download/v10.5.0/fd-v10.5.0-x86_64-pc-windows-msvc.zip',
    );
    assert.equal(artifactUrl(ARTIFACT_PINS.yq), 'https://github.com/mikefarah/yq/releases/download/v4.53.6/yq_windows_amd64.zip');
    assert.equal(
      artifactUrl(ARTIFACT_PINS.jq),
      'https://github.com/jqlang/jq/releases/download/jq-1.8.2/jq-windows-amd64.exe',
    );
  });
  it('records verified author-time digests', () => {
    assert.equal(ARTIFACT_PINS.fd.sha256, 'a227701b8551c35a9931d9f6da75503cf86d88e182d71fb849a70864c5d57cd7');
    assert.equal(ARTIFACT_PINS.jq.sha256, 'a6fc67fedaf9128a3309a1e2ebb8b986aeccf70122ee46d2cb4849e423f0c627');
    assert.equal(ARTIFACT_PINS.yq.sha256, '44806582e2f8c1c586d092fcdb9e78ed48c05e28edaee7371bd3140bafff5989');
    assert.equal(ARTIFACT_PINS.sqlite.sha256, 'f46ee2475de4cbe287e6e5f7d43c838796b14e7379cd216bdbb28d391429f9fc');
  });
});

describe('beta.11 artifact install and verify', () => {
  async function root(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
    const dir = await mkdtemp(join(tmpdir(), 'mux-art-'));
    return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
  }
  const signal = AbortSignal.timeout(30000);

  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  it('installs yq from archive bytes and reconciles', async () => {
    const { dir, cleanup } = await root();
    try {
      const exe = Buffer.from('fake-yq-bytes');
      await installZipBytes(dir, 'yq', storedZip([{ path: 'yq_windows_amd64.exe', data: exe }]), signal);
      const a = new Artifacts(dir);
      assert.equal(await a.verifyZipEntries('yq', [{ path: 'yq_windows_amd64.exe', sha256: sha(exe) }]), true);
      assert.equal(await readFile(join(dir, 'tools', 'yq-4.53.6', 'yq_windows_amd64.exe'), 'utf8'), 'fake-yq-bytes');
      // Full verify() still fails without the pinned archive: the
      // archive-to-pin check is a separate control, not staging.
      assert.equal(await a.verify('yq'), false);
    } finally {
      await cleanup();
    }
  });
  it('keeps only sqlite3.exe from the sqlite tools archive', async () => {
    const { dir, cleanup } = await root();
    try {
      const s3 = Buffer.from('s3');
      await installZipBytes(
        dir,
        'sqlite',
        storedZip([
          { path: 'sqlite3.exe', data: s3 },
          { path: 'sqldiff.exe', data: Buffer.from('diff') },
        ]),
        signal,
      );
      const a = new Artifacts(dir);
      assert.equal(await a.verifyZipEntries('sqlite', [{ path: 'sqlite3.exe', sha256: sha(s3) }]), true);
      await assert.rejects(readFile(join(dir, 'tools', 'sqlite-3.53.4', 'sqldiff.exe')), /ENOENT/);
    } finally {
      await cleanup();
    }
  });
  it('installs nested fd entries with the upstream MIT text', async () => {
    const { dir, cleanup } = await root();
    try {
      const exe = Buffer.from('fd'), readme = Buffer.from('docs');
      await installZipBytes(
        dir,
        'fd',
        storedZip([
          { path: 'fd-v10.5.0-x86_64-pc-windows-msvc/fd.exe', data: exe },
          { path: 'fd-v10.5.0-x86_64-pc-windows-msvc/README.md', data: readme },
        ]),
        signal,
      );
      const a = new Artifacts(dir);
      assert.equal(
        await a.verifyZipEntries('fd', [
          { path: 'fd-v10.5.0-x86_64-pc-windows-msvc/fd.exe', sha256: sha(exe) },
          { path: 'fd-v10.5.0-x86_64-pc-windows-msvc/README.md', sha256: sha(readme) },
        ]),
        true,
      );
      assert.equal(await readFile(join(dir, 'tools', 'fd-10.5.0', 'LICENSE.txt'), 'utf8'), FD_LICENSE);
      // A foreign file in the tool directory fails reconciliation.
      await writeFile(join(dir, 'tools', 'fd-10.5.0', 'extra.exe'), 'x');
      assert.equal(
        await new Artifacts(dir).verifyZipEntries('fd', [
          { path: 'fd-v10.5.0-x86_64-pc-windows-msvc/fd.exe', sha256: sha(exe) },
          { path: 'fd-v10.5.0-x86_64-pc-windows-msvc/README.md', sha256: sha(readme) },
        ]),
        false,
      );
    } finally {
      await cleanup();
    }
  });
  it('rejects archives with symlink entries', async () => {
    const { dir, cleanup } = await root();
    try {
      await assert.rejects(
        installZipBytes(dir, 'yq', storedZip([{ path: 'evil', data: Buffer.from('x'), symlink: true }]), signal),
        /ARTIFACT_ZIP_PATH/,
      );
    } finally {
      await cleanup();
    }
  });
  it('stages single-exe downloads and enforces their digest', async () => {
    const { dir, cleanup } = await root();
    try {
      await installExeBytes(dir, 'jq', Buffer.from('not-the-real-jq'), signal);
      assert.equal(await readFile(join(dir, 'tools', 'jq-1.8.2', 'LICENSE.txt'), 'utf8'), JQ_LICENSE);
      // Bytes differ from the pin, so verification must fail closed.
      assert.equal(await new Artifacts(dir).verify('jq'), false);
      await assert.rejects(installExeBytes(dir, 'cpu', Buffer.from('x'), signal), /ARTIFACT_NOT_EXE/);
    } finally {
      await cleanup();
    }
  });
  it('fails closed on tampering and missing tools', async () => {
    const { dir, cleanup } = await root();
    try {
      const a = new Artifacts(dir);
      assert.equal(await a.verify('yq'), false);
      await assert.rejects(a.executable('yq'));
      const v1 = Buffer.from('v1');
      await installZipBytes(dir, 'yq', storedZip([{ path: 'yq_windows_amd64.exe', data: v1 }]), signal);
      const entries = [{ path: 'yq_windows_amd64.exe', sha256: sha(v1) }];
      assert.equal(await a.verifyZipEntries('yq', entries), true);
      await writeFile(join(dir, 'tools', 'yq-4.53.6', 'yq_windows_amd64.exe'), 'tampered');
      assert.equal(await new Artifacts(dir).verifyZipEntries('yq', entries), false);
    } finally {
      await cleanup();
    }
  });
  it('sha256 helper sanity', () => {
    assert.equal(createHash('sha256').update('abc').digest('hex'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
