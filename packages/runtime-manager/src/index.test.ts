import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkWindowsSandbox,
  classifyHostExit,
  isMuseVersionOutput,
  nativeMuseSkillsArgs,
  nativeServeArgs,
  nativeServeSandboxArgs,
  nativeVersionProbeArgs,
  parseNativeMuseCandidates,
  parseSandboxCheckOutput,
  parseSkillsInspect,
  parseSkillsList,
  SANDBOX_PROBE_TIMEOUT_MS,
  validateManifest,
} from './index.js';

describe('native spawn args', () => {
  it('builds explicit native argv (no shell, no WSL)', () => {
    const serve = nativeServeArgs('C:\\Tools\\muse.exe');
    assert.equal(serve.exe, 'C:\\Tools\\muse.exe');
    assert.deepEqual([...serve.args], ['serve']);
    assert.throws(() => nativeServeArgs('muse & evil'), /RUNTIME_BAD_MUSE_PATH/);
  });
  it('builds the native version-probe argv', () => {
    const probe = nativeVersionProbeArgs('C:\\Tools\\muse.exe');
    assert.equal(probe.exe, 'C:\\Tools\\muse.exe');
    assert.deepEqual([...probe.args], ['--version']);
    assert.throws(() => nativeVersionProbeArgs(''), /RUNTIME_BAD_MUSE_PATH/);
    assert.throws(() => nativeVersionProbeArgs('muse & evil'), /RUNTIME_BAD_MUSE_PATH/);
  });
  it('parses where.exe candidates (absolute .exe lines only, never WSL)', () => {
    assert.deepEqual(parseNativeMuseCandidates('C:\\Tools\\muse.exe\r\n'), ['C:\\Tools\\muse.exe']);
    assert.deepEqual(
      parseNativeMuseCandidates('C:\\Tools\\muse.exe\r\nmuse\r\n\r\nD:\\bin\\muse.exe\r\n'),
      ['C:\\Tools\\muse.exe', 'D:\\bin\\muse.exe'],
    );
    assert.deepEqual(parseNativeMuseCandidates('INFO: Could not find files.\r\n'), []);
    assert.deepEqual(parseNativeMuseCandidates('\\\\wsl$\\Ubuntu\\home\\u\\muse\r\n'), []);
    assert.deepEqual(parseNativeMuseCandidates('/home/u/.local/bin/muse\r\n'), []);
  });
  it('builds native skills argv (direct exe, same subcommand gate)', () => {
    const { exe, args } = nativeMuseSkillsArgs('C:\\Tools\\muse.exe', 'list');
    assert.equal(exe, 'C:\\Tools\\muse.exe');
    assert.deepEqual([...args], ['skills', 'list', '--json']);
    assert.deepEqual([...nativeMuseSkillsArgs('C:\\Tools\\muse.exe', 'install', ['C:\\s', '--scope', 'user']).args],
      ['skills', 'install', '--json', 'C:\\s', '--scope', 'user']);
    assert.throws(() => nativeMuseSkillsArgs('C:\\Tools\\muse.exe', 'frobnicate' as never), /SKILLS_BAD_SUBCOMMAND/);
    assert.throws(() => nativeMuseSkillsArgs('', 'list'), /RUNTIME_BAD_MUSE_PATH/);
    assert.throws(
      () => nativeMuseSkillsArgs('C:\\Tools\\muse.exe', 'list', ['a\0b']),
      /SKILLS_BAD_ARG/,
    );
  });
  it('recognizes official version output only', () => {
    assert.equal(isMuseVersionOutput('Muse Code 1.3.0 (1.3.0-R3233.1)'), true);
    assert.equal(isMuseVersionOutput('muse: command not found'), false);
    assert.equal(isMuseVersionOutput(''), false);
  });
});

describe('manifest + exit', () => {
  it('validates required fields', () => {
    assert.throws(() => validateManifest({}), /MANIFEST/);
    const m = validateManifest({
      version: 1, mode: 'native', distroOrPlatform: 'win32',
      arch: 'x64', museVersion: '1.3.0', installSource: 'official-download',
      installedAt: '2026-09-17T00:00:00Z',
    });
    assert.equal(m.mode, 'native');
    assert.throws(() => validateManifest({
      version: 1, mode: 'wsl', distroOrPlatform: 'x',
      arch: 'x64', museVersion: '1', installSource: 'x',
      installedAt: '2026-09-17T00:00:00Z',
    }), /MANIFEST_MODE/);
  });
  it('classifies exits', () => {
    assert.equal(classifyHostExit(0, null), 'clean');
    assert.equal(classifyHostExit(null, 'SIGKILL'), 'killed');
    assert.equal(classifyHostExit(1, null), 'config-error');
  });
});

describe('skills parsing', () => {
  it('parses skills list defensively (exit codes untrusted)', () => {
    const rows = parseSkillsList(JSON.stringify({
      skills: [
        { id: 'plan', description: 'Planning', source: 'built-in', enabled: true },
        { name: 'mine', source: 'user', path: '$CONFIG_DIR/skills/mine/SKILL.md' },
        { description: 'no id row' },
        'junk',
      ],
    }));
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.id, 'plan');
    assert.equal(rows[0]?.enabled, true);
    assert.equal(rows[1]?.origin, '$CONFIG_DIR/skills/mine/SKILL.md');
    assert.deepEqual(parseSkillsList('failed to read skill file at ...: Permission denied'), []);
    assert.deepEqual(parseSkillsList(''), []);
    assert.deepEqual(parseSkillsList('{}'), []);
  });
  it('parses skills inspect (id + instructions required)', () => {
    assert.deepEqual(
      parseSkillsInspect(JSON.stringify({ id: 'plan', instructions: '# Plan\nDo X.' })),
      { id: 'plan', text: '# Plan\nDo X.' },
    );
    assert.equal(parseSkillsInspect('not json'), null);
    assert.equal(parseSkillsInspect(JSON.stringify({ id: 'x' })), null);
  });
});

const SETUP_REQUIRED_SAMPLE = [
  'backend=windows_elevated',
  'status=setup_required',
  'reason=sandbox users are not ready',
  'runner_path=C:\\Users\\op\\.local\\bin\\muse.exe',
  'runner_trusted=true',
  'runner_version_matches=true',
  'sandbox_users_ready=false',
  'capabilities_ready=false',
  'restricted_network_required=true',
  'wfp_ready=false',
  'diagnostic=sandbox_users_missing:required Windows sandbox users are missing or stale',
].join('\n');

describe('windows sandbox posture (MWX-01..MWX-08, beta.13.17)', () => {
  it('MWX-01: setup_required check selects the documented fallback and nothing else', () => {
    const check = parseSandboxCheckOutput(SETUP_REQUIRED_SAMPLE);
    assert.equal(check.ready, false);
    assert.equal(check.backend, 'windows_elevated');
    assert.equal(check.status, 'setup_required');
    const serve = nativeServeSandboxArgs('C:\\Tools\\muse.exe', check);
    assert.equal(serve.exe, 'C:\\Tools\\muse.exe');
    assert.deepEqual([...serve.args], ['serve', '--disable-sandbox']);
  });
  it('MWX-01: a ready sandbox keeps the default posture', () => {
    const check = parseSandboxCheckOutput('backend=windows\nstatus=ready\nreason=\n');
    assert.equal(check.ready, true);
    assert.deepEqual([...nativeServeSandboxArgs('C:\\Tools\\muse.exe', check).args], ['serve']);
  });
  it('MWX-02/MWX-03/MWX-08: serve argv carries no cwd, approval, session, or mode flags', () => {
    for (const check of [
      parseSandboxCheckOutput('status=ready'),
      parseSandboxCheckOutput(SETUP_REQUIRED_SAMPLE),
    ]) {
      const args = [...nativeServeSandboxArgs('C:\\Tools\\muse.exe', check).args];
      assert.equal(args[0], 'serve');
      assert.ok(args.length <= 2, 'at most one posture flag');
      for (const a of args) {
        assert.match(a, /^(serve|--disable-sandbox)$/);
        assert.ok(
          !/workspace|cwd|approv|mode|session|trust|network|shell|write/i.test(a) || a === '--disable-sandbox',
          `no scope/approval/session flag: ${a}`,
        );
      }
    }
  });
  it('MWX-04: no elevation, admin, runas, or setup token is ever requested', () => {
    const check = parseSandboxCheckOutput(SETUP_REQUIRED_SAMPLE);
    const args = [...nativeServeSandboxArgs('C:\\Tools\\muse.exe', check).args];
    for (const a of args) {
      assert.ok(!/elevat|admin|runas|setup|install/i.test(a), `no elevation/setup token: ${a}`);
    }
  });
  it('MWX-05: the probe is read-only check-only with a bounded timeout', () => {
    assert.ok(SANDBOX_PROBE_TIMEOUT_MS >= 1000 && SANDBOX_PROBE_TIMEOUT_MS <= 60000);
    const seen: { exe: string; args: readonly string[] }[] = [];
    const check = checkWindowsSandbox('C:\\Tools\\muse.exe', (exe, args) => {
      seen.push({ exe, args });
      return { status: 0, stdout: 'status=ready' };
    });
    assert.equal(check.ready, true);
    assert.equal(check.probe, 'ok');
    assert.deepEqual(seen, [{ exe: 'C:\\Tools\\muse.exe', args: ['sandbox', 'windows', 'check'] }]);
  });
  it('MWX-05b: readiness comes from the status line, not the exit code', () => {
    // The official check exits nonzero when setup is required while still
    // printing the machine-readable answer: that answer must be parsed,
    // not discarded as a probe failure.
    const check = checkWindowsSandbox('C:\\Tools\\muse.exe', () => ({
      status: 1,
      stdout: SETUP_REQUIRED_SAMPLE,
    }));
    assert.equal(check.ready, false);
    assert.equal(check.probe, 'ok');
    assert.equal(check.status, 'setup_required');
    assert.equal(check.reason, 'sandbox users are not ready');
    assert.deepEqual(
      [...nativeServeSandboxArgs('C:\\Tools\\muse.exe', check).args],
      ['serve', '--disable-sandbox'],
    );
  });
  it('MWX-06/MWX-07: probe failure or garbage falls back bounded instead of bricking shell', () => {
    const throwing = checkWindowsSandbox('C:\\Tools\\muse.exe', () => {
      throw new Error('probe exploded');
    });
    assert.equal(throwing.ready, false);
    assert.equal(throwing.probe, 'failed');
    assert.deepEqual(
      [...nativeServeSandboxArgs('C:\\Tools\\muse.exe', throwing).args],
      ['serve', '--disable-sandbox'],
    );
    const garbage = parseSandboxCheckOutput('not key value at all\n');
    assert.equal(garbage.ready, false);
    assert.throws(() => nativeServeSandboxArgs('muse & evil', garbage), /RUNTIME_BAD_MUSE_PATH/);
    assert.throws(
      () => checkWindowsSandbox('', () => ({ status: 0, stdout: '' })),
      /RUNTIME_BAD_MUSE_PATH/,
    );
  });
});
