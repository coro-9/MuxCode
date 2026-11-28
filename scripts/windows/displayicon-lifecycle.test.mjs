// displayicon-lifecycle.test.mjs — regression for the installed-app
// DisplayIcon lifecycle validator defect (MUX-02 §8.7).
//
// Proven native behavior: Squirrel writes <appRoot>\app.ico at install
// (PRE-FIRST-LAUNCH) and reconciles the entry to <appRoot>\muxcode.exe,0
// on first Update.exe --processStart (POST-FIRST-LAUNCH). The validator
// must accept exactly these two app-owned forms — and validate each as a
// real icon source (ICO file vs exe-hosted resource, NOT the same check).
//
// The enforcement point is validate-installed-app.ps1 (native Windows).
// This file asserts the ps1 encodes the decision table structurally, and
// runs a faithful JS mirror of the documented rule against the 12-case
// matrix. Native ps1 execution remains OpenCode's closure proof.
//
// Runs anywhere with Node: `node --test scripts/windows/displayicon-lifecycle.test.mjs`

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ps1 = readFileSync(
  join(root, 'scripts/windows/validate-installed-app.ps1'),
  'utf8',
);
const APP = 'C:\\Users\\t\\AppData\\Local\\muse_code_desktop_windows';

/**
 * Faithful mirror of the validator's documented rule (kept in sync with
 * the ps1 block by the structural assertions below; both forms, strict
 * rejections, no artwork coupling). fs describes a fixture install:
 * { files: Map<normalizedPath, {bytes}|{exe,hasIcon}> }.
 */
function decide(value, fs) {
  const norm = (p) => win32.resolve(p).toLowerCase();
  const iconFile = norm(win32.join(APP, 'app.ico'));
  const exeIcon = norm(win32.join(APP, 'muxcode.exe'));
  const trimmed = String(value).trim();
  const normalized = (() => {
    try {
      return norm(trimmed);
    } catch {
      return null;
    }
  })();
  // Form A: extracted ICO file.
  if (normalized === iconFile) {
    const f = fs.files.get(iconFile);
    if (!f || f.exe) return { ok: false, why: 'missing' };
    const b = f.bytes;
    const frames = b[4] | (b[5] << 8);
    if (b.length < 1024 || b[0] !== 0 || b[1] !== 0 || b[2] !== 1 || b[3] !== 0 || frames < 1)
      return { ok: false, why: 'not-an-ico-resource' };
    return { ok: true, form: 'A' };
  }
  // Form B: exe-hosted icon resource "<path>,<index>".
  const m = trimmed.match(/^(?<path>.+?),\s*(?<index>-?\d+)\s*$/);
  if (!m || !m.groups) return { ok: false, why: 'mismatch' };
  let exePath = m.groups.path.trim();
  if (exePath.length >= 2 && exePath.startsWith('"') && exePath.endsWith('"'))
    exePath = exePath.slice(1, -1);
  if (exePath.includes('"')) return { ok: false, why: 'mismatch' };
  if (m.groups.index !== '0') return { ok: false, why: 'index' };
  if (norm(exePath) !== exeIcon) return { ok: false, why: 'mismatch' };
  const f = fs.files.get(exeIcon);
  if (!f || !f.exe) return { ok: false, why: 'missing' };
  if (!f.hasIcon) return { ok: false, why: 'no-icon-resource' };
  return { ok: true, form: 'B' };
}

const icoBytes = () => {
  const b = Buffer.alloc(2048);
  b[0] = 0; b[1] = 0; b[2] = 1; b[3] = 0; b[4] = 4; b[5] = 0;
  return b;
};
const healthyFs = () => ({
  files: new Map([
    [win32.resolve(APP, 'app.ico').toLowerCase(), { bytes: icoBytes() }],
    [win32.resolve(APP, 'muxcode.exe').toLowerCase(), { exe: true, hasIcon: true }],
  ]),
});

describe('DisplayIcon lifecycle: ps1 encodes both canonical forms', () => {
  it('keeps the pre-launch app.ico form with ICO-structure validation', () => {
    assert.ok(ps1.includes("'app.ico'"), 'form A path present');
    assert.ok(ps1.includes('00 00 01 00'), 'ICO magic check present');
    assert.ok(ps1.includes('Squirrel DisplayIcon target missing'), 'missing-file fail preserved');
    assert.ok(ps1.includes('not a valid installed icon resource'), 'resource-validity fail preserved');
  });

  it('adds the post-launch muxcode.exe,0 form with index-exact parsing', () => {
    assert.ok(ps1.includes('muxcode.exe'), 'form B executable present');
    assert.ok(ps1.includes("resource index"), 'index handling present');
    assert.ok(
      ps1.includes("$iconIndex -cne '0'"),
      'index must equal exactly 0 (rejects ,1 and malformed)',
    );
    assert.ok(
      ps1.indexOf('$iconIndex = $Matches.index') < ps1.indexOf("$exePath -match"),
      'groups captured before any later -match can clobber $Matches',
    );
    assert.ok(ps1.includes('DisplayIcon executable missing'), 'missing-exe fail present');
    assert.ok(
      ps1.includes('ExtractAssociatedIcon'),
      'exe icon-resource proof present (not artwork-coupled)',
    );
  });

  it('documents the lifecycle semantics (not accept-either leniency)', () => {
    assert.ok(ps1.includes('PRE-FIRST-LAUNCH'), 'pre-launch state documented');
    assert.ok(ps1.includes('POST-FIRST-LAUNCH'), 'post-launch state documented');
    assert.ok(ps1.includes('Exactly these two'), 'closed-world documented');
  });

  it('validates ownership by exact equality on both forms', () => {
    const block = ps1.slice(ps1.indexOf('DisplayIcon lifecycle'));
    assert.ok(block.includes('OwnedPath'), 'ownership check retained');
    assert.ok(
      !/StartsWith\(\$appRoot/i.test(block.replace(/OwnedPath/g, '')),
      'no StartsWith grant outside the OwnedPath helper',
    );
  });
});

describe('DisplayIcon lifecycle: 12-case decision matrix', () => {
  it('PASS 1: exact <appRoot>\\app.ico', () => {
    assert.deepEqual(decide(`${APP}\\app.ico`, healthyFs()), { ok: true, form: 'A' });
  });

  it('PASS 2: exact <appRoot>\\muxcode.exe,0', () => {
    assert.deepEqual(decide(`${APP}\\muxcode.exe,0`, healthyFs()), { ok: true, form: 'B' });
  });

  it('PASS 3: quoted exe path form', () => {
    assert.deepEqual(decide(`"${APP}\\muxcode.exe",0`, healthyFs()), { ok: true, form: 'B' });
  });

  it('PASS 4: normalized case and separator handling', () => {
    assert.deepEqual(
      decide(`${APP.toUpperCase()}/APP.ICO`, healthyFs()),
      { ok: true, form: 'A' },
    );
    assert.deepEqual(
      decide(`${APP}/muxcode.exe,0`, healthyFs()),
      { ok: true, form: 'B' },
    );
  });

  it('FAIL 5-6: external and sibling app.ico', () => {
    assert.equal(decide('C:\\Other\\app.ico', healthyFs()).ok, false);
    assert.equal(
      decide('C:\\Users\\t\\AppData\\Local\\Other\\app.ico', healthyFs()).ok,
      false,
    );
  });

  it('FAIL 7-8: another executable and wrong index', () => {
    assert.equal(decide(`${APP}\\Update.exe,0`, healthyFs()).ok, false);
    const r = decide(`${APP}\\muxcode.exe,1`, healthyFs());
    assert.equal(r.ok, false);
    assert.equal(r.why, 'index');
  });

  it('FAIL 9: malformed resource suffixes', () => {
    for (const v of [
      `${APP}\\muxcode.exe,`,
      `${APP}\\muxcode.exe,x`,
      `${APP}\\muxcode.exe,00`,
      `${APP}\\muxcode.exe,-1`,
      `${APP}\\muxcode.exe,0,0`,
      `${APP}\\muxcode.exe`,
    ])
      assert.equal(decide(v, healthyFs()).ok, false, v);
  });

  it('FAIL 10: missing file on both forms', () => {
    const fs = healthyFs();
    fs.files.delete(win32.resolve(APP, 'app.ico').toLowerCase());
    assert.equal(decide(`${APP}\\app.ico`, fs).ok, false);
    const fs2 = healthyFs();
    fs2.files.delete(win32.resolve(APP, 'muxcode.exe').toLowerCase());
    assert.equal(decide(`${APP}\\muxcode.exe,0`, fs2).ok, false);
  });

  it('FAIL 11: path traversal and quote escapes', () => {
    assert.equal(decide(`${APP}\\sub\\..\\evil\\app.ico`, healthyFs()).ok, false);
    assert.equal(
      decide(`${APP}\\mux"code.exe,0`, healthyFs()).ok,
      false,
    );
    assert.equal(decide(`"${APP}\\muxcode.exe",0"`, healthyFs()).ok, false);
  });

  it('FAIL 12: arbitrary non-empty values and exe without icon', () => {
    assert.equal(decide('MuxCode', healthyFs()).ok, false);
    assert.equal(decide('', healthyFs()).ok, false);
    assert.equal(decide(`${APP}\\app.ico,0`, healthyFs()).ok, false);
    const fs = healthyFs();
    fs.files.set(win32.resolve(APP, 'muxcode.exe').toLowerCase(), { exe: true, hasIcon: false });
    const r = decide(`${APP}\\muxcode.exe,0`, fs);
    assert.equal(r.ok, false);
    assert.equal(r.why, 'no-icon-resource');
  });
});
