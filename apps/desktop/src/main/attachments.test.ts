// AttachmentStore under test (§11): exact bytes, opaque traversal-proof
// names, read-back verification, bounded reads, crash-durability across
// instances, and explicit failure codes (too large, disk, unknown).

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, chmodSync, readFileSync, symlinkSync, mkdirSync, writeFileSync } from 'node:fs';
import nativeFs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AttachmentStore, ATTACH_MAX_BYTES, IMAGE_PREVIEW_MAX_BYTES,
  credentialWarning, detectMediaType, probeImage, sourcePathRejection,
} from './attachments.js';

describe('AttachmentStore', () => {
  let dir = '';
  let store = new AttachmentStore();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'attach-test-'));
    store = new AttachmentStore();
    store.init(dir);
  });

  afterEach(() => {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });

  it('stages exact bytes with counts and digest', () => {
    const text = 'hello\nworld 🌍\nمرحبا\r\nline';
    const d = store.stageText('conv-1', text, 'Pasted text 01.txt');
    assert.equal(d.ownerId, 'conv-1');
    assert.equal(d.displayName, 'Pasted text 01.txt');
    assert.equal(d.charCount, Array.from(text).length);
    assert.equal(d.byteCount, Buffer.byteLength(text, 'utf8'));
    assert.match(d.sha256, /^[0-9a-f]{64}$/);
    assert.equal(store.readText(d.id), text);
  });

  it('uses opaque traversal-proof filenames, labels stay labels', () => {
    const d = store.stageText('c', 'x'.repeat(10), '../../evil.txt');
    assert.ok(!d.id.includes('/') && !d.id.includes('.'));
    assert.equal(d.displayName, '../../evil.txt'.replace(/\s+/g, ' ').trim());
    assert.throws(() => store.stat('../evil'), /ATTACH_ID|ATTACH_UNKNOWN/);
    assert.throws(() => store.readText('../../etc/passwd'), /ATTACH_ID|ATTACH_UNKNOWN/);
  });

  it('rejects oversized pastes before writing anything', () => {
    const big = 'y'.repeat(ATTACH_MAX_BYTES + 1);
    assert.throws(() => store.stageText('c', big, 'big.txt'), /ATTACH_TOO_LARGE/);
    assert.throws(() => store.stageText('c', '', 'empty.txt'), /ATTACH_EMPTY/);
  });

  it('surfaces disk failures with a code and stages nothing', () => {
    // Portable unwritable-root fixture: replacing the store root path with a
    // regular file fails every child write on Windows AND POSIX without admin
    // rights. chmod 0o555 does not make an NTFS directory read-only, which is
    // why this test previously failed with "Missing expected exception".
    rmSync(dir, { recursive: true, force: true });
    writeFileSync(dir, 'now-a-file', 'utf8');
    assert.throws(() => store.stageText('c', 'payload-kept-by-caller', 'p.txt'), /ATTACH_DISK/);
  });

  it('survives a restart: a new instance re-reads staged bytes', () => {
    const text = 'durable across restarts — no /tmp paths';
    const d = store.stageText('conv-9', text, 'notes.txt');
    const revived = new AttachmentStore();
    revived.init(dir);
    assert.deepEqual(revived.stat(d.id), d);
    assert.equal(revived.readText(d.id), text);
  });

  it('reports missing files instead of implying them, removes idempotently', () => {
    assert.throws(() => store.stat('00000000-0000-0000-0000-000000000000'), /ATTACH_UNKNOWN/);
    assert.throws(() => store.readText('00000000-0000-0000-0000-000000000000'), /ATTACH_UNKNOWN/);
    const d = store.stageText('c', 'bye', 'b.txt');
    store.remove(d.id);
    assert.throws(() => store.stat(d.id), /ATTACH_UNKNOWN/);
    store.remove(d.id);
  });

  it('bounds read-back and validates owners', () => {
    const d = store.stageText('c', 'z'.repeat(100), 'z.txt');
    assert.throws(() => store.readText(d.id, 10), /ATTACH_TOO_LARGE/);
    assert.throws(() => store.stageText('', 'x', 'x.txt'), /ATTACH_OWNER/);
  });

  it('tags text chips as ready text-inline (legacy sidecars stay readable)', () => {
    const d = store.stageText('c', 'hello', 'h.txt');
    assert.equal(d.kind, 'text');
    assert.equal(d.status, 'ready');
    assert.equal(d.delivery, 'text-inline');
    assert.deepEqual(store.stat(d.id), d);
    assert.ok(!('file' in store.stat(d.id)));
  });
});

function pngBytes(width: number, height: number): Buffer {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4);
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  return Buffer.concat([header, ihdr, Buffer.from([0, 0, 0, 0])]);
}

function jpegBytes(width: number, height: number): Buffer {
  const head = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  ]);
  // Minimal spec-valid SOF0: segment length counts its own 2 bytes, so a
  // 1-component frame needs 2 marker + 11 length bytes = 13 total.
  const sof = Buffer.alloc(13);
  sof[0] = 0xff; sof[1] = 0xc0;
  sof.writeUInt16BE(11, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 1; sof[10] = 1; sof[11] = 0x11; sof[12] = 0x00;
  return Buffer.concat([head, sof]);
}

function gifBytes(width: number, height: number): Buffer {
  const head = Buffer.from('GIF89a', 'ascii');
  const dims = Buffer.alloc(4);
  dims.writeUInt16LE(width, 0);
  dims.writeUInt16LE(height, 2);
  return Buffer.concat([head, dims]);
}

describe('intake validators (pure)', () => {
  it('rejects UNC shares, ADS paths, reserved names, and trailing dots', () => {
    assert.match(sourcePathRejection('\\\\server\\share\\f.txt') ?? '', /network shares/);
    assert.match(sourcePathRejection('//server/share/f.txt') ?? '', /network shares/);
    assert.match(sourcePathRejection('C:\\temp\\file.txt:hidden') ?? '', /alternate data streams/);
    assert.match(sourcePathRejection('C:\\temp\\CON.txt') ?? '', /reserved device name/);
    assert.match(sourcePathRejection('C:\\temp\\lpt1') ?? '', /reserved device name/);
    assert.match(sourcePathRejection('C:\\temp\\name.') ?? '', /dot or space/);
    assert.match(sourcePathRejection('C:\\temp\\name ') ?? '', /dot or space/);
    assert.equal(sourcePathRejection('C:\\temp\\notes.txt'), null);
    assert.equal(sourcePathRejection('/home/u/photo.png'), null);
  });

  it('warns on credential-like names without blocking', () => {
    assert.ok(credentialWarning('id_rsa')?.toLowerCase().includes('credential'));
    assert.ok(credentialWarning('.env')?.toLowerCase().includes('credential'));
    assert.ok(credentialWarning('tokens.txt')?.toLowerCase().includes('credential'));
    assert.equal(credentialWarning('notes.txt'), null);
    assert.equal(credentialWarning('src/tokenizer.ts'), null); // ordinary source is not a token file
  });

  it('probes PNG, JPEG, GIF, and WebP headers; rejects garbage and truncations', () => {
    assert.deepEqual(probeImage(new Uint8Array(pngBytes(800, 600))), {
      mediaType: 'image/png', width: 800, height: 600,
    });
    assert.deepEqual(probeImage(new Uint8Array(jpegBytes(128, 100))), {
      mediaType: 'image/jpeg', width: 128, height: 100,
    });
    assert.deepEqual(probeImage(new Uint8Array(gifBytes(320, 200))), {
      mediaType: 'image/gif', width: 320, height: 200,
    });
    const vp8x = Buffer.concat([
      Buffer.from('RIFF', 'ascii'), Buffer.alloc(4), Buffer.from('WEBP', 'ascii'),
      Buffer.from('VP8X', 'ascii'), Buffer.alloc(4), Buffer.from([0, 0, 0, 0, 9, 0, 0, 5, 0, 0]),
    ]);
    assert.deepEqual(probeImage(new Uint8Array(vp8x)), {
      mediaType: 'image/webp', width: 10, height: 6,
    });
    assert.equal(probeImage(new Uint8Array(Buffer.from('hello world'))), null);
    assert.equal(probeImage(new Uint8Array(pngBytes(8, 8).subarray(0, 8))), null);
  });

  it('sniffs media before trusting the extension', () => {
    assert.equal(detectMediaType(new Uint8Array(pngBytes(8, 8)), 'photo.jpg'), 'image/png');
    assert.equal(detectMediaType(new Uint8Array(Buffer.from('hi')), 'a.txt'), 'text/plain');
    assert.equal(detectMediaType(new Uint8Array(Buffer.from('hi')), 'blob.unknownext'), 'application/octet-stream');
  });
});

describe('AttachmentStore file intake', () => {
  let dir = '';
  let srcDir = '';
  let store = new AttachmentStore();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'attach-intake-'));
    srcDir = mkdtempSync(join(tmpdir(), 'attach-src-'));
    store = new AttachmentStore();
    store.init(dir);
  });

  afterEach(() => {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
    rmSync(srcDir, { recursive: true, force: true });
  });

  function srcFile(name: string, bytes: Uint8Array | string): string {
    const p = join(srcDir, name);
    writeFileSync(p, bytes);
    return p;
  }

  it('stages a real text file with exact bytes and a ready descriptor', () => {
    const p = srcFile('notes.txt', 'line one\nline two');
    const d = store.stageFile(p, 'conv-1');
    assert.equal(d.displayName, 'notes.txt');
    assert.equal(d.kind, 'text');
    assert.equal(d.status, 'ready');
    assert.equal(d.delivery, 'text-inline');
    assert.equal(store.readText(d.id), 'line one\nline two');
    assert.deepEqual(store.stat(d.id), d);
    assert.equal(d.warning, undefined);
    store.remove(d.id);
    assert.throws(() => store.stat(d.id), /ATTACH_UNKNOWN/);
  });

  it('stages a PNG with probed dimensions and native delivery', () => {
    const p = srcFile('photo.png', pngBytes(800, 600));
    const d = store.stageFile(p, 'conv-1');
    assert.equal(d.kind, 'image');
    assert.equal(d.mediaType, 'image/png');
    assert.equal(d.width, 800);
    assert.equal(d.height, 600);
    assert.equal(d.status, 'ready');
    assert.equal(d.delivery, 'image-native');
    const preview = store.previewImage(d.id);
    assert.ok(preview.dataUrl?.startsWith('data:image/png;base64,'));
    assert.equal(preview.truncated, false);
    assert.throws(() => store.readText(d.id), /ATTACH_PREVIEW/);
  });

  it('rejects forbidden selected paths before filesystem metadata access', (t) => {
    let metadataCalls = 0;
    const blocked = t.mock.method(nativeFs, 'lstatSync', () => {
      metadataCalls++;
      throw new Error('UNEXPECTED_ATTACHMENT_METADATA_ACCESS');
    });
    syncBuiltinESMExports();
    try {
      for (const sourcePath of ["\\\\server\\share\\f.txt","//server/share/f.txt","C:\\synthetic\\file.txt:hidden","C:\\synthetic\\CON.txt","C:\\synthetic\\name.","C:\\synthetic\\name ","C:\\synthetic\\..\\file.txt","C:\\synthetic\\.\\file.txt"]) {
        assert.throws(() => store.stageFile(sourcePath, 'c'), /ATTACH_PATH/);
      }
      assert.equal(metadataCalls, 0, 'lexical rejection must precede every filesystem probe');
    } finally {
      blocked.mock.restore();
      syncBuiltinESMExports();
    }
  });

  it('refuses symlinks, directories, and missing files explicitly', () => {
    const real = srcFile('real.txt', 'content');
    const link = join(srcDir, 'link.txt');
    const linkCreated = (() => {
      try { symlinkSync(real, link); return true; }
      catch (err) {
        // Windows without Developer Mode / admin cannot create symlinks
        // (EPERM); that environment-specific limitation must not fail a
        // portable suite. The lstatSync-based ATTACH_LINK branch stays covered
        // on POSIX CI and on Developer-Mode Windows.
        if (process.platform === 'win32') return false;
        throw err;
      }
    })();
    if (linkCreated) assert.throws(() => store.stageFile(link, 'c'), /ATTACH_LINK/);
    mkdirSync(join(srcDir, 'sub'));
    assert.throws(() => store.stageFile(join(srcDir, 'sub'), 'c'), /ATTACH_DIR/);
    assert.throws(() => store.stageFile(join(srcDir, 'gone.txt'), 'c'), /ATTACH_MISSING/);
    assert.throws(() => store.stageFile('\\\\server\\share\\f.txt', 'c'), /ATTACH_PATH/);
  });

  it('rejects oversized files before staging and enforces turn caps', () => {
    const p = srcFile('big.txt', 'x'.repeat(100));
    assert.throws(() => store.stageFile(p, 'c', undefined, 10), /ATTACH_TOO_LARGE/);
    assert.throws(
      () => store.stageBytes('big.txt', new Uint8Array(100), 'c', 10),
      /ATTACH_TOO_LARGE/,
    );
  });

  it('marks unreadable images and invalid text as failed with reasons', () => {
    const fake = store.stageBytes('fake.png', Buffer.from('not an image'), 'c');
    assert.equal(fake.status, 'failed');
    assert.match(fake.reason ?? '', /not a readable image/);
    assert.equal(fake.delivery, 'blocked');
    assert.throws(() => store.previewImage(fake.id), /ATTACH_PREVIEW/);
    const badText = store.stageBytes('bad.txt', Buffer.from([0xff, 0xfe, 0xfd]), 'c');
    assert.equal(badText.status, 'failed');
    assert.match(badText.reason ?? '', /UTF-8/);
  });

  it('rejects images above the decoded pixel cap', () => {
    const d = store.stageBytes('huge.png', pngBytes(10_000, 10_000), 'c');
    assert.equal(d.status, 'failed');
    assert.match(d.reason ?? '', /pixels are rejected/);
  });

  it('keeps unsupported references and unqualified PDF admission blocked', async () => {
    const doc = await store.validateForAdmission(store.stageBytes('report.pdf', Buffer.from('%PDF-1.4 reference'), 'c'));
    assert.equal(doc.kind, 'document');
    assert.equal(doc.status, 'failed');
    assert.equal(doc.delivery, 'blocked');
    assert.ok((doc.reason ?? '').length > 0);
  });

  it('attaches credential warnings without blocking, previews text, tracks sends', () => {
    const d = store.stageBytes('tokens.txt', Buffer.from('export T=1'), 'c');
    assert.ok(d.warning?.toLowerCase().includes('credential'));
    assert.equal(d.status, 'ready');
    const preview = store.previewText(d.id, 0, 4);
    assert.equal(preview.text, 'expo');
    assert.equal(preview.truncated, true);
    assert.equal(preview.totalBytes, 10);
    const sent = store.recordSent(d.id, 'turn-1');
    assert.deepEqual(sent.sentTurnIds, ['turn-1']);
    assert.deepEqual(store.stat(d.id).sentTurnIds, ['turn-1']);
    assert.throws(() => store.recordSent(d.id, ''), /ATTACH_TURN/);
  });

  it('shows metadata only for image previews above the data-URL ceiling', () => {
    const big = Buffer.concat([pngBytes(64, 64), Buffer.alloc(IMAGE_PREVIEW_MAX_BYTES + 1)]);
    const d = store.stageBytes('big.png', big, 'c');
    assert.equal(d.status, 'ready');
    const preview = store.previewImage(d.id);
    assert.equal(preview.dataUrl, null);
    assert.equal(preview.truncated, true);
    assert.equal(preview.width, 64);
  });
});

describe('AttachmentStore retention lifecycle', () => {
  let dir = '';
  let store: AttachmentStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'attach-retain-'));
    store = new AttachmentStore();
    store.init(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps sent snapshots, offers old unsent ones, keeps fresh ones', () => {
    const now = Date.now();
    const old = now - 40 * 24 * 60 * 60 * 1000;
    const sent = store.stageText('c', 'sent history', 'sent.txt');
    store.recordSent(sent.id, 'turn-1');
    const fresh = store.stageText('c', 'fresh work', 'fresh.txt');
    const rows = store.candidates(now, 30 * 24 * 60 * 60 * 1000);
    const byId = new Map(rows.map((r) => [r.id, r]));
    assert.equal(byId.get(sent.id)?.purgeable, false);
    assert.match(byId.get(sent.id)?.reason ?? '', /kept for history/);
    assert.equal(byId.get(fresh.id)?.purgeable, false);
    // Backdate the fresh sidecar clock to simulate a 40-day-old staging.
    const sidecar = join(dir, `${fresh.id}.json`);
    const raw = JSON.parse(readFileSync(sidecar, 'utf8')) as Record<string, unknown>;
    raw.createdAt = new Date(old).toISOString();
    writeFileSync(sidecar, JSON.stringify(raw), 'utf8');
    const aged = store.candidates(now, 30 * 24 * 60 * 60 * 1000);
    const agedRow = aged.find((r) => r.id === fresh.id);
    assert.equal(agedRow?.purgeable, true);
    assert.match(agedRow?.reason ?? '', /unreferenced snapshot/);
    assert.equal(store.list().length, 2);
  });

  it('purge deletes only unreferenced snapshots and refuses the rest', () => {
    const sent = store.stageText('c', 'history', 's.txt');
    store.recordSent(sent.id, 'turn-9');
    const unsent = store.stageText('c', 'scratch', 'u.txt');
    const r = store.purge([unsent.id, sent.id, '00000000-0000-0000-0000-000000000000', 'not-an-id!!']);
    assert.equal(r.purged, 1);
    assert.deepEqual([...r.refused].sort(), [
      '00000000-0000-0000-0000-000000000000', 'not-an-id!!', sent.id,
    ].sort());
    assert.throws(() => store.stat(unsent.id), /ATTACH_UNKNOWN/);
    assert.ok(store.stat(sent.id).id === sent.id);
  });

  it('retains unknown-owner bytes, malformed sidecars and tmp files without blanket cleanup', () => {
    const live = store.stageText('c', 'live', 'live.txt');
    writeFileSync(join(dir, 'dead-beef.bin'), Buffer.from('orphan bytes'));
    writeFileSync(join(dir, 'dead-beef.json'), JSON.stringify({ id: 'other' }));
    writeFileSync(join(dir, 'crash.tmp'), Buffer.from('interrupted'));
    const rows = store.candidates(Date.now(), 0);
    assert.ok(rows.some((r) => !r.purgeable && /unknown ownership/.test(r.reason)));
    const swept = store.sweepOrphans();
    assert.equal(swept.swept,0);
    assert.equal(readFileSync(join(dir,'dead-beef.bin'),'utf8'),'orphan bytes');
    assert.equal(readFileSync(join(dir,'crash.tmp'),'utf8'),'interrupted');
    assert.deepEqual(JSON.parse(readFileSync(join(dir,'dead-beef.json'),'utf8')),{id:'other'});
    assert.equal(store.list().length, 1);
    assert.equal(store.list()[0]?.id, live.id);
    assert.equal(store.sweepOrphans().swept, 0);
  });

  it('rejects bad clocks and thresholds instead of guessing', () => {
    assert.throws(() => store.candidates(Number.NaN), /ATTACH_ARG/);
    assert.throws(() => store.candidates(Date.now(), -1), /ATTACH_ARG/);
    const d = store.stageText('c', 'x', 'x.txt');
    const rows = store.candidates(Date.now(), Number.POSITIVE_INFINITY);
    assert.equal(rows.find((r) => r.id === d.id)?.purgeable, false);
  });
});

describe('sensitive filename transmission warning',()=>{it('recognizes client secrets and vault exports without treating ordinary docs as credentials',()=>{for(const name of ['client_secret.docx','client-secret.xlsx','clientSecret.json','vault-export.docx','.env','auth_token.txt','passwords.csv'])assert.ok(credentialWarning(name),name);for(const name of ['project.docx','notes.xlsx','sample.txt'])assert.equal(credentialWarning(name),null,name);});});
