// MUX-03 brand authority: the official MuxCode logo v1 owns the shipping
// application identity. Proves source hash, ICO/PNG derivation, consumer
// wiring, hidden-AppId stability, and retirement of the Astra kit.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const OFFICIAL_SOURCE_SHA256 =
  '17057ce0b79de38856c5c01c7cba16b91ba2033a42fd73d137187ed3122f5944';
const sha = (b: Buffer): string =>
  createHash('sha256').update(b).digest('hex');
const read = (rel: string): Buffer =>
  readFileSync(join('apps/desktop/assets', rel));
const manifest = JSON.parse(read('icon-manifest.json').toString('utf8'));

describe('MUX-03 official brand authority', () => {
  it('official source exists with the approved hash', () => {
    const source = readFileSync(
      'brand/official/MuxCode_Official_Logo_v1_SOURCE.png',
    );
    assert.equal(sha(source), OFFICIAL_SOURCE_SHA256);
  });

  it('shipping ICO is the corrected official ICO with all required Windows entries', () => {
    const ico = read('icon.ico');
    assert.equal(manifest.source_sha256, OFFICIAL_SOURCE_SHA256);
    assert.equal(sha(ico), manifest.files['icon.ico'].sha256, 'corrected official ICO');
    assert.equal(ico.readUInt16LE(0), 0);
    assert.equal(ico.readUInt16LE(2), 1);
    const have = new Set<number>();
    for (let i = 0; i < ico.readUInt16LE(4); i += 1) {
      const at = 6 + i * 16;
      have.add(ico[at] === 0 ? 256 : ico[at]);
    }
    for (const size of [16, 24, 32, 48, 64, 128, 256]) {
      assert.ok(have.has(size), `ICO entry ${size}px`);
    }
  });

  it('required PNGs match the corrected derivative manifest at real sizes', () => {
    const pairs: Array<[string, string, number]> = [
      ['icon.png', 'MuxCode_Official_Logo_v1_256x256.png', 256],
      ['icon-16.png', 'MuxCode_Official_Logo_v1_16x16.png', 16],
      ['icon-32.png', 'MuxCode_Official_Logo_v1_32x32.png', 32],
      ['icon-48.png', 'MuxCode_Official_Logo_v1_48x48.png', 48],
      ['muxcode-app.png', 'muxcode-app.png', 512],
      ['muxcode-tray-32.png', 'muxcode-tray-32.png', 32],
      ['muxcode-notification-48.png', 'muxcode-notification-48.png', 48],
    ];
    for (const [name, official, size] of pairs) {
      const png = read(name);
      assert.equal(png.readUInt32BE(16), size, `${name} width`);
      assert.equal(png.readUInt32BE(20), size, `${name} height`);
      assert.equal(sha(png), manifest.files[name].sha256, `${name} corrected derivative bytes`);
    }
  });

  it('every app-identity consumer points at the official assets', () => {
    const main = readFileSync(
      'apps/desktop/src/main/index.ts',
      'utf8',
    );
    assert.match(main, /'assets', 'icon\.png'/);
    assert.match(main, /'assets', 'muxcode-notification-48\.png'/);
    assert.match(main, /'assets', 'muxcode-tray-32\.png'/);
    const forge = JSON.parse(
      readFileSync('apps/desktop/package.json', 'utf8'),
    );
    // Effective packaging identity flows through the canonical forge config
    // file; package.json keeps the portable declarative table.
    assert.equal(forge.config.forge, './forge.config.js');
    assert.equal(
      forge.config.muxcodeForge.packagerConfig.icon,
      './assets/icon',
    );
    assert.equal(
      forge.config.muxcodeForge.makers[0].config.setupIcon,
      './assets/icon.ico',
    );
  });

  it('retired Astra brand-kit assets are not consumed by shipping code', () => {
    const main = readFileSync(
      'apps/desktop/src/main/index.ts',
      'utf8',
    );
    assert.doesNotMatch(main, /tray-negative|tray-positive|app-tile/);
    const forgeRaw = readFileSync('apps/desktop/package.json', 'utf8');
    assert.doesNotMatch(forgeRaw, /app-tile|tray-negative|tray-positive/);
  });

  it('hidden Squirrel compatibility AppId is unchanged', () => {
    const identity = readFileSync(
      'apps/desktop/src/main/identity.ts',
      'utf8',
    );
    assert.match(
      identity,
      /WINDOWS_APP_ID = 'com\.squirrel\.muse_code_desktop_windows\.muxcode'/,
    );
    const forge = JSON.parse(
      readFileSync('apps/desktop/package.json', 'utf8'),
    );
    assert.equal(
      forge.config.muxcodeForge.makers[0].config.name,
      'muse_code_desktop_windows',
    );
  });
});
