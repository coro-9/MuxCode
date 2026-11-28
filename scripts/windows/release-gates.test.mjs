// release-gates.test.mjs -- focused regressions for the F1/F2/R4c author
// repair campaign (independent OpenCode rereview, REPAIR_REQUIRED).
// Runs anywhere with Node: `node --test scripts/windows/release-gates.test.mjs`
// Mixes static guards on the Windows-only packaging scripts (which cannot
// execute on Linux) with functional checks that really execute here:
// the real `muse --version` output shape and the real esbuild candidate
// resolution against this workspace layout.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

describe('F1A: selected manifest provenance without a live provider probe', () => {
  const pkg = read('scripts/windows/package.ps1');

  it('derives SDK and Electron versions from checked selected manifests', () => {
    assert.ok(pkg.includes("'release-provenance.mjs'"));
    assert.ok(pkg.includes("$provenance.components.packages.'@muse-code/sdk'.installedVersion"));
    assert.ok(pkg.includes('$provenance.components.packages.electron.installedVersion'));
    assert.ok(!pkg.includes('where.exe muse'));
  });

  it('records scoped dirty source identity and detects input changes during packaging', () => {
    assert.ok(pkg.includes('sourceIdentity      = $provenance.identity'));
    assert.ok(pkg.includes('$after.identity.sourceInputSha256 -ne $provenance.identity.sourceInputSha256'));
    assert.ok(pkg.includes('Build inputs changed during packaging'));
  });

  it('separates historical evidence from unexecuted current qualification', () => {
    assert.ok(pkg.includes('NOT_RUN - user-managed native host'));
    assert.ok(pkg.includes('appliesToCurrentBytes = $false'));
    assert.ok(pkg.includes('releaseReadyClaim   = $false'));
  });
});

describe('F1B: deterministic checksum order', () => {
  const pkg = read('scripts/windows/package.ps1');

  it('finalizes the manifest before enumerating checksums, exactly once', () => {
    const manifestWrite = pkg.indexOf("Invoke-Checked { node (Join-Path $PSScriptRoot 'write-release-manifest.mjs')");
    const enumerate = pkg.indexOf('$checksumTargets = Get-ChildItem');
    const shaWrite = pkg.indexOf("Set-Content (Join-Path \"$out\" 'SHA256SUMS.txt')");
    assert.ok(manifestWrite !== -1 && enumerate !== -1 && shaWrite !== -1, 'all stages present');
    assert.ok(manifestWrite < enumerate, 'manifest finalized before enumeration');
    assert.ok(enumerate < shaWrite, 'enumeration before the single SHA256SUMS write');
    const shaWrites = pkg.match(/Set-Content \(Join-Path "\$out" 'SHA256SUMS\.txt'\)/g) ?? [];
    assert.equal(shaWrites.length, 1, 'SHA256SUMS generated exactly once');
  });

  it('asserts every hashed row fresh, manifest row included, before package OK', () => {
    assert.ok(pkg.includes('stale hash: '), 'stale-hash failure path present');
    assert.ok(pkg.includes('missing row: release-manifest.json'), 'manifest row required');
    const assertion = pkg.indexOf('F1B: checksum integrity failed');
    const packageOk = pkg.lastIndexOf("Write-Host 'package OK'");
    assert.ok(assertion !== -1 && packageOk !== -1, 'assertion and completion present');
    assert.ok(assertion < packageOk, 'package OK never prints after a hash failure');
  });
});

describe('F2: truthful complete SBOM scope', () => {
  const gen = read('scripts/windows/generate-sbom.ps1');

  it('does not omit dev: Electron ships as a devDependency', () => {
    // Comment lines may discuss the flag; only invocations count.
    const code = gen.split('\n').filter((l) => !l.trimStart().startsWith('#'));
    assert.ok(!code.some((l) => l.includes('--omit dev')), 'no dev omission in any invocation');
    assert.ok(gen.includes('--output-reproducible'), 'deterministic output kept');
  });

  it('validates via Node, never PS 5.1 ConvertFrom-Json on the lockfile', () => {
    // R4e: ConvertFrom-Json throws on lockfile-v3's empty-string root key.
    const code = gen.split('\n').filter((l) => !l.trimStart().startsWith('#'));
    assert.ok(!code.some((l) => l.includes('ConvertFrom-Json')), 'no ConvertFrom-Json in code');
    assert.ok(gen.includes('validate-sbom.mjs'), 'delegates to the Node validator');
    assert.ok(
      gen.includes('if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }'),
      'validator failure fails packaging',
    );
    assert.ok(
      gen.includes("$ErrorActionPreference = 'Continue'") &&
      gen.includes('$ErrorActionPreference = $savedEAP'),
      'native call EAP-scoped (D2 pattern), preference restored',
    );
  });

  it('validator requires electron, react, react-dom at lockfile versions', () => {
    // The required names live in the validator now; its behavior is proven
    // by validate-sbom.test.mjs, not by substrings here.
    const validator = read('scripts/windows/validate-sbom.mjs');
    for (const name of ['electron', 'react', 'react-dom']) {
      assert.ok(validator.includes(`'${name}'`), `validator names ${name}`);
    }
    const lock = JSON.parse(read('package-lock.json'));
    for (const name of ['electron', 'react', 'react-dom']) {
      const entry = lock.packages?.[`node_modules/${name}`];
      assert.ok(entry?.version, `lockfile resolves node_modules/${name}`);
    }
  });
});

describe('R4c: canonical esbuild resolution', () => {
  const gate = read('scripts/windows/desktop-tests.ps1');

  it('tries workspace-local then root-hoisted, with an actionable error', () => {
    assert.ok(
      gate.includes("node_modules\\esbuild\\bin\\esbuild"),
      'esbuild binary path referenced',
    );
    assert.ok(
      gate.includes('Join-Path "$desktop"') && gate.includes('Join-Path "$root"'),
      'both workspace-local and root-hoisted candidates checked',
    );
    assert.ok(gate.includes('esbuild not found. Checked:'), 'failure lists checked locations');
    assert.ok(
      gate.includes('do not install esbuild globally') || gate.includes('not install esbuild globally'),
      'no global install',
    );
  });

  it('preserves bundling and bounded real test execution semantics', () => {
    for (const flag of [
      '--bundle', '--platform=node', '--format=cjs', '--external:electron',
      '--loader:.ts=ts', '--loader:.tsx=tsx', '--test-concurrency=1', '--test-reporter=tap',
    ]) {
      assert.ok(gate.includes(flag), `semantics kept: ${flag}`);
    }
  });

  it('D1: candidate filter parenthesizes the -or operands (PS 5.1)', () => {
    // The shipped defect: `Where-Object { Test-Path "$_.cmd" -or ... }`
    // parses `-or` as a Test-Path parameter under PS 5.1 argument mode.
    assert.ok(
      gate.includes('Where-Object { (Test-Path "$_.cmd") -or (Test-Path "$_") }'),
      'filter uses the parenthesized binary-expression form',
    );
    const lines = gate.split('\n').filter((l) => !l.trimStart().startsWith('#'));
    assert.ok(
      !lines.some((l) => /\{\s*Test-Path\s+".*?"\s+-or\s+Test-Path/.test(l)),
      'no unparenthesized -or command-argument filter remains',
    );
  });

  it('D2: esbuild stderr cannot terminate the gate, exit code stays authoritative', () => {
    assert.ok(
      gate.includes("$ErrorActionPreference = 'Continue'"),
      'native call scoped off Stop',
    );
    assert.ok(
      gate.includes('$ErrorActionPreference = $savedEAP'),
      'prior preference restored: no global weakening',
    );
    const invocation = gate.split('\n').filter((l) => l.includes('--outfile=$out'));
    assert.ok(invocation.length > 0, 'bundle invocation present');
    assert.ok(
      !invocation.some((l) => l.includes('2>$null')),
      'bare 2>$null (terminating under Stop) gone from the invocation',
    );
    assert.ok(
      gate.includes('if ($LASTEXITCODE -ne 0)'),
      '$LASTEXITCODE remains the authoritative failure signal',
    );
  });

  it('resolves a working esbuild on the canonical hoisted layout', (t) => {
    // Same candidate order as the ps1: workspace-local first, root second.
    const candidates = [
      join(root, 'apps/desktop/node_modules/esbuild/bin/esbuild'),
      join(root, 'node_modules/esbuild/bin/esbuild'),
    ];
    const hit = candidates.find((c) => existsSync(c));
    assert.ok(hit, `esbuild found via candidates: ${candidates.join('; ')}`);
    assert.ok(!existsSync(candidates[0]), 'no workspace-local copy: canonical hoisted layout');
    assert.equal(hit, candidates[1], 'resolution lands on the root-hoisted install');
    // Execution proves the binary runs — but only where the installed
    // platform package matches the host. On a cross-platform checkout
    // (e.g. win32 node_modules under Linux) esbuild itself reports the
    // mismatch; that is an environment fact, not a resolution defect, so
    // skip the execution half explicitly while the resolution guards above
    // still apply. Any other exec failure still fails.
    let out;
    try {
      out = execFileSync(process.execPath, [hit, '--version'], { encoding: 'utf8' }).trim();
    } catch (err) {
      const detail = String((err && err.stderr) || (err && err.message) || err);
      if (/installed esbuild for another platform/.test(detail)) {
        t.skip('esbuild platform package does not match this host; resolution guards above still apply');
        return;
      }
      throw err;
    }
    assert.match(out, /^\d+\.\d+\.\d+$/, `resolved binary executes: ${out}`);
  });

  // Execution-level: on Windows PowerShell this runs the REAL gate script
  // end to end (all current source bundles and real Node test counts) and asserts the
  // acceptance target. Elsewhere it skips explicitly -- the static guards
  // above still run, so a skip is never silent confidence.
  it('executes desktop-tests.ps1 on Windows PowerShell and completes every current source bundle', async (t) => {
    const ps = process.platform === 'win32' ? await findPowerShell() : null;
    if (ps === null) {
      t.skip('requires Windows PowerShell; static D1/D2 guards above still apply');
      return;
    }
    const script = join(root, 'scripts/windows/desktop-tests.ps1');
    const selectedTestTools = process.env.MUXCODE_DESKTOP_TEST_TOOLS_MANIFEST;
    assert.ok(typeof selectedTestTools === 'string' && selectedTestTools.length > 0, 'explicit MUXCODE_DESKTOP_TEST_TOOLS_MANIFEST required; no machine tool fallback');
    const childEnvironment = { ...process.env };
    for (const key of Object.keys(childEnvironment)) if (key.toUpperCase() === 'NODE_TEST_CONTEXT') delete childEnvironment[key];
    let out;
    try {
      out = execFileSync(
        ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-TestToolsManifest', selectedTestTools],
        { encoding: 'utf8', timeout: 1800000, maxBuffer: 64 * 1024 * 1024, env: childEnvironment },
      );
    } catch (err) {
      assert.fail(`desktop-tests.ps1 exited non-zero: ${(err.stdout ?? '') + (err.message ?? '')}`);
    }
    const walk=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):[join(dir,e.name)]);
    const expected=walk(join(root,'apps/desktop/src')).filter(p=>/\.test\.tsx?$/.test(p)).length;
    assert.ok(out.includes(`desktop-tests OK (${expected} bundles)`), 'gate completes every current source test bundle');
    assert.doesNotMatch(out, /recursive\s+node:test\s+run\(\)\s+is\s+being\s+called|Skipping running files/i);
    const evidenceLines = out.split(/\r?\n/).filter(line => line.startsWith('DESKTOP_TEST_EVIDENCE '));
    assert.equal(evidenceLines.length, 1, 'one genuine execution receipt required');
    const executed = JSON.parse(evidenceLines[0].slice('DESKTOP_TEST_EVIDENCE '.length));
    assert.equal(executed.bundles, expected);
    assert.ok(Number.isSafeInteger(executed.tests) && executed.tests >= expected);
    assert.ok(Number.isSafeInteger(executed.passed) && executed.passed > 0);
    assert.equal(executed.failed, 0);
    assert.equal(executed.cancelled, 0);
    assert.equal(executed.concurrency, 1);
    assert.equal(executed.environment, 'PRIVATE_TEST_PROFILE');
    assert.equal(executed.networkScope, 'NODE_IPV4_LOOPBACK_ONLY');
    assert.equal(executed.acquisitionScope, 'CURATED_NODE_TEST_GUARD_NOT_OS_SANDBOX');
    assert.equal(executed.nativeFontAutoLoad, 'DISABLED_FOR_TESTS_ONLY');
    assert.match(executed.acquisitionPolicySha256, /^[a-f0-9]{64}$/);
    assert.equal(executed.discovery, 'EXACT_NONRECURSIVE_GLOB');
    assert.equal(executed.discoveredBundles, expected);
    assert.match(executed.networkGuardSha256, /^[0-9a-f]{64}$/);
    assert.equal(typeof executed.runDirectory, 'string');
  });
});

/** First working Windows PowerShell host, else null. Never throws. */
async function findPowerShell() {
  for (const bin of ['powershell.exe', 'pwsh.exe']) {
    try {
      const v = execFileSync(bin, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'],
        { encoding: 'utf8', timeout: 30000 }).trim();
      if (/^\d+$/.test(v)) return bin;
    } catch {
      /* not present: try the next host */
    }
  }
  return null;
}
