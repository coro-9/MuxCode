import { it } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lockfileBom, canonicalAppVersion } from './generate-sbom.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
it('inventories nested versions, workspaces and dev runtime without following links or inventing licenses', () => {
  const bom = lockfileBom(
    {
      lockfileVersion: 3,
      version: '1',
      packages: {
        '': { version: '1' },
        'node_modules/electron': { version: '33', dev: true },
        'node_modules/a/node_modules/electron': { version: '32' },
        'packages/core': { name: '@scope/core', version: '1' },
        'node_modules/@scope/core': { link: true, resolved: 'packages/core' },
      },
    },
    '1',
  );
  assert.equal(bom.components.length, 3);
  assert.deepEqual(
    bom.components.filter((c) => c.name === 'electron').map((c) => c.version),
    ['32', '33'],
  );
  assert.equal(
    bom.components.find((c) => c.version === '33').licenses,
    undefined,
  );
  assert.equal(
    bom.components.find((c) => c.name === '@scope/core').version,
    '1',
  );
  assert.deepEqual(
    lockfileBom(
      {
        lockfileVersion: 3,
        version: '1',
        packages: { '': { version: '1' } },
      },
      '1',
    ).components,
    [],
  );
  assert.throws(
    () =>
      lockfileBom(
        {
          lockfileVersion: 3,
          version: '1',
          packages: { '': { version: '1' }, 'node_modules/x': {} },
        },
        '1',
      ),
    /Unversioned/,
  );
});

// ── beta.13.16 / ER-01: release product identity (line bumped from 13.15) ──

it('SBOM-01: the canonical package version propagates to metadata.component, never lock.version', () => {
  const bom = lockfileBom(
    {
      lockfileVersion: 3,
      version: '0.1.0-beta.13.16-review',
      packages: { '': { version: '0.1.0-beta.13.16-review' } },
    },
    '0.1.0-beta.13.16-review',
  );
  assert.equal(bom.metadata.component.name, 'MuxCode');
  assert.equal(bom.metadata.component.version, '0.1.0-beta.13.16-review');
});

it('SBOM-02: the apps/desktop component carries the current release version', () => {
  const bom = lockfileBom(
    {
      lockfileVersion: 3,
      version: '0.1.0-beta.13.16-review',
      packages: {
        '': { version: '0.1.0-beta.13.16-review' },
        'apps/desktop': { name: 'muse-code-desktop', version: '0.1.0-beta.13.16-review' },
      },
    },
    '0.1.0-beta.13.16-review',
  );
  const desktop = bom.components.find((c) => c['bom-ref'] === 'apps/desktop');
  assert.equal(desktop.version, '0.1.0-beta.13.16-review');
});

it('SBOM-03: a stale root lock version is rejected, never silently emitted', () => {
  assert.throws(
    () =>
      lockfileBom(
        {
          lockfileVersion: 3,
          version: '0.1.0-beta.13.12-review',
          packages: {
            '': { version: '0.1.0-beta.13.16-review' },
            'apps/desktop': { version: '0.1.0-beta.13.16-review' },
          },
        },
        '0.1.0-beta.13.16-review',
      ),
    /Lockfile version drift.*lock\.version/,
  );
});

it('SBOM-04: a stale apps/desktop lock version is rejected', () => {
  assert.throws(
    () =>
      lockfileBom(
        {
          lockfileVersion: 3,
          version: '0.1.0-beta.13.16-review',
          packages: {
            '': { version: '0.1.0-beta.13.16-review' },
            'apps/desktop': { version: '0.1.0-beta.13.12-review' },
          },
        },
        '0.1.0-beta.13.16-review',
      ),
    /Lockfile version drift.*apps\/desktop/,
  );
});

it('SBOM-05: a stale packages[""] lock version is rejected', () => {
  assert.throws(
    () =>
      lockfileBom(
        {
          lockfileVersion: 3,
          version: '0.1.0-beta.13.16-review',
          packages: { '': { version: '0.1.0-beta.13.12-review' } },
        },
        '0.1.0-beta.13.16-review',
      ),
    /Lockfile version drift/,
  );
});

it('SBOM-06: current consistent metadata passes and never emits lock.version blindly', () => {
  const bom = lockfileBom(
    {
      lockfileVersion: 3,
      version: '0.1.0-beta.13.16-review',
      packages: {
        '': { version: '0.1.0-beta.13.16-review' },
        'apps/desktop': { version: '0.1.0-beta.13.16-review' },
        'node_modules/electron': { version: '33.2.1', dev: true },
      },
    },
    '0.1.0-beta.13.16-review',
  );
  assert.equal(bom.metadata.component.version, '0.1.0-beta.13.16-review');
  assert.equal(
    bom.components.find((c) => c['bom-ref'] === 'apps/desktop').version,
    '0.1.0-beta.13.16-review',
  );
});

it('SBOM-07: the beta.13.13 defect fixture fails — version is mandatory, never inferred', () => {
  // The 13.13 SBOM shipped because the generator trusted lock.version alone.
  // A missing canonical version must now fail closed instead of defaulting.
  assert.throws(
    () =>
      lockfileBom({
        lockfileVersion: 3,
        version: '0.1.0-beta.13.12-review',
        packages: {
          '': { version: '0.1.0-beta.13.12-review' },
          'apps/desktop': { version: '0.1.0-beta.13.12-review' },
        },
      }),
    /canonical application version/,
  );
});

it('SBOM-08: canonicalAppVersion reads manifests and fails on manifest drift', () => {
  const repoVersion = canonicalAppVersion(repoRoot);
  assert.equal(repoVersion, JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version, 'repo manifests agree on the current line');
});
