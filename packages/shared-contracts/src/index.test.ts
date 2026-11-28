import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isAllowedIpcMethod,
  IPC_METHODS,
  isCloseConfirmRequest,
  isNewSessionResult,
  isPathFailureCode,
  sessionErrorInfo,
} from './index.js';
import type {
  AuthEvent,
  AuthFailureDetail,
  AuthLoginTarget,
  AuthStatusReport,
  LoginResult,
  NewSessionResult,
} from './index.js';
import {
  redactSecrets,
  redactPath,
  isAllowedExternalUrl,
  isAllowedWebUrl,
  sanitizeMarkdownForDisplay,
} from './safety.js';

describe('ipc allowlist', () => {
  it('exposes a fixed method set with no generic executor', () => {
    const names = IPC_METHODS as readonly string[];
    for (const banned of [
      'execute',
      'spawn',
      'readFile',
      'writeFile',
      'request',
      'eval',
    ]) {
      assert.ok(
        !names.some((n) => n.toLowerCase().includes(banned.toLowerCase())),
        banned,
      );
    }
    assert.ok(!isAllowedIpcMethod('__proto__'));
    assert.ok(isAllowedIpcMethod('turn:send'));
    assert.ok(isAllowedIpcMethod('close:resolve'));
  });

  it('validates the purpose-specific close-confirm payload', () => {
    assert.ok(isCloseConfirmRequest({ active: true }));
    assert.ok(isCloseConfirmRequest({ active: false }));
    assert.ok(!isCloseConfirmRequest(null));
    assert.ok(!isCloseConfirmRequest({ active: 'yes' }));
    assert.ok(!isCloseConfirmRequest({ active: true, quit: true }));
  });
});

describe('redaction', () => {
  it('redacts bearer tokens and api keys', () => {
    assert.equal(
      redactSecrets('Authorization: Bearer abcdef123456'),
      'Authorization: [redacted]',
    );
    assert.equal(redactSecrets('nothing here'), 'nothing here');
  });
  it('redacts windows username', () => {
    assert.equal(
      redactPath('C:\\Users\\Layla\\proj'),
      'C:\\Users\\[user]\\proj',
    );
  });
});

describe('external urls', () => {
  it('allows https to known docs, blocks javascript: and unknown hosts', () => {
    assert.ok(isAllowedExternalUrl('https://learn.microsoft.com/windows/wsl/'));
    assert.ok(!isAllowedExternalUrl('javascript:alert(1)'));
    assert.ok(!isAllowedExternalUrl('https://evil.example/phish'));
    assert.ok(!isAllowedExternalUrl('http://learn.microsoft.com/'));
  });
  it('allows the verified official device-authorization host only', () => {
    assert.ok(
      isAllowedExternalUrl(
        'https://auth.meta.com/oauth/device/?code=AAAA-BBBB',
      ),
    );
    assert.ok(!isAllowedExternalUrl('http://auth.meta.com/oauth/device/'));
    assert.ok(!isAllowedExternalUrl('https://auth.meta.com.evil.test/'));
  });
});

describe('public web urls (user-initiated opens)', () => {
  it('allows ordinary public https links incl. query and fragment', () => {
    assert.ok(isAllowedWebUrl('https://reuters.com/world/article?id=42&ref=x'));
    assert.ok(isAllowedWebUrl('https://arstechnica.com/gadgets/2026/01/review/#comments'));
    assert.ok(isAllowedWebUrl('https://en.wikipedia.org/wiki/C%C3%A9dille'));
    assert.ok(isAllowedWebUrl('https://learn.microsoft.com/windows/wsl/'));
  });
  it('allows http for public hosts', () => {
    assert.ok(isAllowedWebUrl('http://example.com/page'));
  });
  it('rejects dangerous schemes and non-web protocols', () => {
    for (const u of [
      'javascript:alert(1)', 'data:text/html,<b>x</b>', 'file:///C:/x',
      'blob:https://x/y', 'about:blank', 'shell:cmd', 'cmd:/c whoami',
      'powershell:-enc AAA', 'ms-settings:privacy', 'ftp://x.com/f',
      'myapp://deep/link', 'C:\\Windows\\System32\\calc.exe', '\\\\share\\f',
    ]) assert.ok(!isAllowedWebUrl(u), u);
  });
  it('rejects credentials, IP literals in all encodings, and private hosts', () => {
    for (const u of [
      'https://user:pass@example.com/',
      'https://127.0.0.1/x', 'https://0x7f000001/x', 'https://2130706433/x',
      'https://0177.0.0.1/x', 'https://127.1/x', 'https://[::1]/x',
      'https://192.168.1.5/x', 'https://10.0.0.2/x', 'https://[fe80::1]/x',
      'http://localhost:3000/x', 'https://printer.local/', 'https://nas.lan/',
      'https://wiki.internal/', 'https://host.corp/', 'https://intranet/wiki',
    ]) assert.ok(!isAllowedWebUrl(u), u);
  });
  it('rejects malformed, over-length, empty, and single-label hosts', () => {
    assert.ok(!isAllowedWebUrl('not a url'));
    assert.ok(!isAllowedWebUrl(''));
    assert.ok(!isAllowedWebUrl('https://' + 'a'.repeat(5000)));
    assert.ok(!isAllowedWebUrl('https://intranetserver/page'));
  });
  it('keeps the auth allowlist unchanged for non-public hosts', () => {
    // auth policy stays narrow: an unknown public host is still denied THERE
    assert.ok(!isAllowedExternalUrl('https://reuters.com/world/'));
    // while the web policy accepts it for user-initiated opens
    assert.ok(isAllowedWebUrl('https://reuters.com/world/'));
  });
});

describe('auth ipc surface', () => {
  it('exposes the device-flow methods with no generic executor', () => {
    assert.ok(isAllowedIpcMethod('auth:beginLogin'));
    assert.ok(isAllowedIpcMethod('auth:cancel'));
    assert.ok(isAllowedIpcMethod('auth:status'));
    assert.ok(isAllowedIpcMethod('auth:signOut'));
  });
});

describe('markdown sanitize', () => {
  it('escapes html outside code fences, preserves fences', () => {
    const out = sanitizeMarkdownForDisplay(
      '<script>x</script>\n```\n<b>kept</b>\n```',
    );
    assert.ok(out.includes('&lt;script&gt;'));
    assert.ok(out.includes('<b>kept</b>'));
  });
});

describe('auth failure diagnostics surface', () => {
  it('types staged failure detail on reports, events, and results', () => {
    // Compile-time shape check: tsc rejects any field drift here.
    const failure: AuthFailureDetail = {
      code: 'NATIVE_NOT_INSTALLED',
      stage: 'idle',
      museBin: 'C:\\Users\\you\\.local\\bin\\muse.exe',
      exitCode: 1,
      challengeDetected: false,
      browserOpened: false,
      stderrSummary: 'The system cannot find the file specified.',
    };
    const target: AuthLoginTarget = {
      distro: 'native',
      museBin: 'C:\\Users\\you\\.local\\bin\\muse.exe',
      mode: 'native',
    };
    const report: AuthStatusReport = {
      state: 'login-failed',
      detail: 'Official sign-in did not complete.',
      lastProven: false,
      failure,
      target,
    };
    const event: AuthEvent = {
      type: 'failed',
      code: 'NATIVE_NOT_INSTALLED',
      message: 'none',
      failure,
    };
    const result: LoginResult = {
      started: false,
      code: 'NATIVE_NOT_INSTALLED',
      message: 'none',
      failure,
    };
    assert.equal(report.failure?.code, 'NATIVE_NOT_INSTALLED');
    assert.equal(report.target?.mode, 'native');
    assert.equal(
      event.type === 'failed' && event.failure?.challengeDetected,
      false,
    );
    assert.equal(
      result.failure?.stderrSummary,
      'The system cannot find the file specified.',
    );
  });
});

describe('session open result', () => {
  it('accepts well-formed success and failure payloads, rejects drift', () => {
    const ok: NewSessionResult = {
      ok: true,
      sessionId: 'local-1',
      hostSessionId: 'host-uuid-1',
      windowsPath: 'D:\\sample workspace',
      runtimePath: 'D:\\sample workspace',
      distro: 'native',
    };
    assert.ok(isNewSessionResult(ok));
    const fail: NewSessionResult = {
      ok: false,
      code: 'SESSION_PROJECT_NOT_FOUND',
      message: 'missing',
      action: 'retry',
      correlationId: 'corr-1',
      distro: 'native',
    };
    assert.ok(isNewSessionResult(fail));
    assert.ok(!isNewSessionResult(null));
    assert.ok(!isNewSessionResult({ ok: true, sessionId: 'x' }));
    assert.ok(!isNewSessionResult({ ok: false, code: 'X' }));
    assert.ok(!isNewSessionResult({ ok: 'yes' }));
  });
  it('catalogs every staged code with a concrete action and retry flag', () => {
    const cases: Array<[string, string, boolean]> = [
      ['HOST_NOT_READY', 'session', true],
      ['NATIVE_NOT_INSTALLED', 'session', true],
      ['SESSION_PROJECT_UNSUPPORTED', 'path-mapping', false],
      ['SESSION_PROJECT_UNREACHABLE', 'distro', true],
      ['SESSION_PROJECT_NOT_FOUND', 'path-mapping', true],
      ['SESSION_OPEN_FAILED', 'session', true],
      ['SESSION_RESUME_FAILED', 'session', true],
      ['SOMETHING_NEW', 'unknown', true],
    ];
    for (const [code, category, retryable] of cases) {
      const info = sessionErrorInfo(code, 'native');
      assert.equal(info.category, category, code);
      assert.equal(
        info.code === 'SESSION_UNKNOWN' ? 'SESSION_UNKNOWN' : code,
        info.code,
        code,
      );
      assert.ok(info.title.length > 0 && info.action.length > 0, code);
      assert.equal(info.retryable, retryable, code);
    }
    // Native Muse: the missing-folder copy names the Windows path, never a
    // WSL distro.
    const notFound = sessionErrorInfo('SESSION_PROJECT_NOT_FOUND', 'native');
    assert.ok(!/wsl|distro/i.test(notFound.title + ' ' + notFound.action));
    assert.ok(
      sessionErrorInfo('SESSION_PROJECT_UNREACHABLE', 'native').title.includes(
        'native',
      ),
    );
  });
  it('routes only folder-scoped codes to the locate flow', () => {
    assert.equal(isPathFailureCode('SESSION_PROJECT_NOT_FOUND'), true);
    assert.equal(isPathFailureCode('SESSION_PROJECT_UNREACHABLE'), true);
    assert.equal(isPathFailureCode('SESSION_PROJECT_UNSUPPORTED'), true);
    assert.equal(isPathFailureCode('SESSION_OPEN_FAILED'), false);
    assert.equal(isPathFailureCode('HOST_NOT_READY'), false);
    assert.equal(isPathFailureCode('SESSION_UNKNOWN'), false);
    assert.equal(isPathFailureCode(''), false);
  });
});
