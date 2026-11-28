import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLoginExit,
  diagnoseLoginFailure,
  isAllowedAuthUrl,
  looksLikeAuthRevocation,
  parseLoginOutput,
  resolveLaunchAuthState,
  sanitizeLoginOutputText,
  shouldSkipSignIn,
  summarizeLoginOutput,
} from './auth.js';

// Exact bytes observed from the official `muse login` (CLI 1.0.2).
const OBSERVED_CHALLENGE =
  'Open this page to sign in:\n' +
  '  https://auth.meta.com/oauth/device/?code=GKRD-PWSZ\n' +
  'confirm this code matches:\n' +
  '  GKRD-PWSZ\n' +
  '\n' +
  'Waiting for approval…';

describe('official device-flow parser', () => {
  it('parses the observed official challenge bytes', () => {
    const p = parseLoginOutput(OBSERVED_CHALLENGE);
    assert.equal(p.url, 'https://auth.meta.com/oauth/device/?code=GKRD-PWSZ');
    assert.equal(p.userCode, 'GKRD-PWSZ');
    assert.equal(p.stage, 'waiting');
  });

  it('reports challenge before the waiting line appears', () => {
    const p = parseLoginOutput(
      'Open this page to sign in:\n  https://auth.meta.com/oauth/device/?code=AAAA-BBBB\n',
    );
    assert.equal(p.stage, 'challenge');
    assert.equal(p.userCode, 'AAAA-BBBB');
  });

  it('detects terminal official outcomes', () => {
    assert.equal(parseLoginOutput(OBSERVED_CHALLENGE + '\nSigned in.\n').stage, 'succeeded');
    assert.equal(
      parseLoginOutput('muse: the sign-in request was denied\n').stage,
      'denied',
    );
    assert.equal(
      parseLoginOutput('muse: the sign-in request expired before it was approved\n').stage,
      'expired',
    );
    assert.equal(parseLoginOutput('muse: sign-in failed (HTTP 500)\n').stage, 'failed');
    assert.equal(parseLoginOutput('').stage, 'idle');
  });

  it('drops hostile urls but keeps the harmless user code', () => {
    const evil = parseLoginOutput(
      'Open this page to sign in:\n  http://auth.meta.com/oauth/device/?code=AAAA-BBBB\n',
    );
    assert.equal(evil.url, null);
    assert.equal(evil.stage, 'idle');
  });
});

describe('auth url allowlist', () => {
  it('allows only the exact official https host', () => {
    assert.ok(isAllowedAuthUrl('https://auth.meta.com/oauth/device/?code=AAAA-BBBB'));
    assert.ok(!isAllowedAuthUrl('http://auth.meta.com/oauth/device/?code=AAAA-BBBB'));
    assert.ok(!isAllowedAuthUrl('https://auth.meta.com.evil.test/'));
    assert.ok(!isAllowedAuthUrl('https://evil-auth.meta.com/'));
    assert.ok(!isAllowedAuthUrl('https://user:pass@auth.meta.com/'));
    assert.ok(!isAllowedAuthUrl('not a url'));
    assert.ok(!isAllowedAuthUrl(''));
  });
});

describe('login exit classification', () => {
  it('treats official exit 0 as host proof, failure cues as veto', () => {
    assert.equal(classifyLoginExit(0, OBSERVED_CHALLENGE + '\nSigned in.\n'), 'authenticated');
    assert.equal(classifyLoginExit(0, 'muse: the sign-in request was denied\n'), 'login-denied');
    assert.equal(
      classifyLoginExit(0, 'muse: the sign-in request expired before it was approved\n'),
      'login-expired',
    );
    assert.equal(classifyLoginExit(1, OBSERVED_CHALLENGE), 'login-failed');
    assert.equal(classifyLoginExit(null, ''), 'login-failed');
  });
});

describe('launch auth state', () => {
  it('covers every required diagnostics state', () => {
    assert.equal(
      resolveLaunchAuthState({ hostState: 'failed', lastProven: false, flowActive: false }),
      'runtime-unavailable',
    );
    assert.equal(
      resolveLaunchAuthState({ hostState: 'starting', lastProven: false, flowActive: false }),
      'runtime-preparing',
    );
    assert.equal(
      resolveLaunchAuthState({ hostState: 'ready', lastProven: false, flowActive: false }),
      'unauthenticated',
    );
    assert.equal(
      resolveLaunchAuthState({ hostState: 'ready', lastProven: false, flowActive: true }),
      'login-pending',
    );
    assert.equal(
      resolveLaunchAuthState({ hostState: 'ready', lastProven: true, flowActive: false }),
      'authenticated',
    );
    assert.equal(
      resolveLaunchAuthState({
        hostState: 'ready',
        lastProven: true,
        flowActive: false,
        lastOutcome: 'login-expired',
      }),
      'login-expired',
    );
    assert.equal(
      resolveLaunchAuthState({
        hostState: 'ready',
        lastProven: true,
        flowActive: false,
        lastOutcome: 'login-denied',
      }),
      'login-failed',
    );
  });

  it('skips sign-in only when host-proven authenticated', () => {
    assert.ok(shouldSkipSignIn('authenticated'));
    for (const s of [
      'runtime-unavailable',
      'runtime-preparing',
      'unauthenticated',
      'login-pending',
      'login-expired',
      'login-failed',
    ] as const) {
      assert.ok(!shouldSkipSignIn(s), s);
    }
  });

  it('flags auth-revocation turn errors for the sign-in bounce', () => {
    assert.ok(looksLikeAuthRevocation('host error: 401 unauthorized'));
    assert.ok(looksLikeAuthRevocation('Please log in again, session expired'));
    assert.ok(!looksLikeAuthRevocation('host error: connection reset by peer'));
  });
});

// Exact bytes captured from the official CLI 1.0.2 with the piped-stdio
// spawn the app uses (stdout; stderr was empty; trailing LF included). The
// live device code is replaced with a synthetic placeholder — real codes
// expire minutes after printing and must never be baked into the repo.
const OBSERVED_PIPED_LOGIN =
  'Open this page to sign in:\n' +
  '  https://auth.meta.com/oauth/device/?code=QWER-TYUI\n' +
  'confirm this code matches:\n' +
  '  QWER-TYUI\n' +
  '\n' +
  'Waiting for approval…\n';

describe('real piped-login output (CLI 1.0.2)', () => {
  it('parses the exact captured bytes incl. trailing newline', () => {
    const p = parseLoginOutput(OBSERVED_PIPED_LOGIN);
    assert.equal(p.url, 'https://auth.meta.com/oauth/device/?code=QWER-TYUI');
    assert.equal(p.userCode, 'QWER-TYUI');
    assert.equal(p.stage, 'waiting');
  });

  it('tolerates ANSI decoration and CRLF without trusting more', () => {
    const decorated =
      '\x1b[32mOpen this page to sign in:\x1b[0m\r\n' +
      '  \x1b[1mhttps://auth.meta.com/oauth/device/?code=QWER-TYUI\x1b[0m\r\n' +
      'confirm this code matches:\r\n' +
      '  QWER-TYUI\r\n' +
      '\r\n' +
      'Waiting for approval…\r\n';
    const p = parseLoginOutput(decorated);
    assert.equal(p.url, 'https://auth.meta.com/oauth/device/?code=QWER-TYUI');
    assert.equal(p.userCode, 'QWER-TYUI');
    assert.equal(p.stage, 'waiting');
  });

  it('recovers a challenge URL folded across a line wrap', () => {
    const wrapped =
      'Open this page to sign in:\n' +
      '  https://auth.meta.com/oauth/device/?code=\n' +
      '  QWER-TYUI\n' +
      'confirm this code matches:\n' +
      '  QWER-TYUI\n' +
      '\n' +
      'Waiting for approval…\n';
    const p = parseLoginOutput(wrapped);
    assert.equal(p.url, 'https://auth.meta.com/oauth/device/?code=QWER-TYUI');
    assert.equal(p.userCode, 'QWER-TYUI');
  });

  it('recovers a URL split at a path boundary across two folds', () => {
    const wrapped =
      'Open this page to sign in:\n' +
      '  https://auth.meta.com/oauth/\n' +
      '  device/?code=\n' +
      '  QWER-TYUI\n' +
      'confirm this code matches:\n' +
      '  QWER-TYUI\n' +
      '\n' +
      'Waiting for approval…\n';
    const p = parseLoginOutput(wrapped);
    assert.equal(p.url, 'https://auth.meta.com/oauth/device/?code=QWER-TYUI');
    assert.equal(p.userCode, 'QWER-TYUI');
    assert.equal(p.stage, 'waiting');
  });

  it('recovers a wrap carrying ANSI escapes across the fold', () => {
    const wrapped =
      'Open this page to sign in:\n' +
      '  \x1b[1mhttps://auth.meta.com/oauth/device/?code=\x1b[0m\n' +
      '  \x1b[32mQWER-TYUI\x1b[0m\n' +
      'confirm this code matches:\n' +
      '  QWER-TYUI\n' +
      '\n' +
      'Waiting for approval…\n';
    const p = parseLoginOutput(wrapped);
    assert.equal(p.url, 'https://auth.meta.com/oauth/device/?code=QWER-TYUI');
    assert.equal(p.userCode, 'QWER-TYUI');
  });

  it('rejects a hostile lookalike host split across lines', () => {
    const evil =
      'Open this page to sign in:\n' +
      '  https://auth.meta.com.evil.test/oauth/device/?code=\n' +
      '  QWER-TYUI\n' +
      'confirm this code matches:\n' +
      '  QWER-TYUI\n';
    const p = parseLoginOutput(evil);
    assert.equal(p.url, null);
    assert.equal(p.userCode, 'QWER-TYUI');
    assert.equal(p.stage, 'idle');
  });

  it('never concatenates an unrelated note after a complete URL', () => {
    const noted =
      'Open this page to sign in:\n' +
      '  https://auth.meta.com/oauth/device/?code=QWER-TYUI\n' +
      '  (expires in 10 minutes)\n' +
      'confirm this code matches:\n' +
      '  QWER-TYUI\n';
    const p = parseLoginOutput(noted);
    assert.equal(p.url, 'https://auth.meta.com/oauth/device/?code=QWER-TYUI');
    assert.equal(p.userCode, 'QWER-TYUI');
  });

  it('does not fold a parenthetical note into a codeless URL', () => {
    const noted =
      'Open this page to sign in:\n' +
      '  https://auth.meta.com/oauth/device/?code=\n' +
      '  (waiting for the browser…)\n';
    const p = parseLoginOutput(noted);
    assert.equal(p.url, 'https://auth.meta.com/oauth/device/?code=');
    assert.equal(p.userCode, null);
  });

  it('strips trailing sentence punctuation from the URL', () => {
    const p = parseLoginOutput(
      'Open this page to sign in:\n  https://auth.meta.com/oauth/device/?code=QWER-TYUI.\n',
    );
    assert.equal(p.url, 'https://auth.meta.com/oauth/device/?code=QWER-TYUI');
    const paren = parseLoginOutput(
      'see (https://auth.meta.com/oauth/device/?code=QWER-TYUI) for details\n',
    );
    assert.equal(paren.url, 'https://auth.meta.com/oauth/device/?code=QWER-TYUI');
  });

  it('still rejects an untrusted URL hidden in ANSI noise', () => {
    const evil =
      '\x1b[32mOpen this page to sign in:\x1b[0m\n' +
      '  https://auth.meta.com.evil.test/oauth/device/?code=QWER-TYUI\n';
    const p = parseLoginOutput(evil);
    assert.equal(p.url, null);
    assert.equal(p.userCode, 'QWER-TYUI');
    assert.equal(p.stage, 'idle');
  });

  it('strips sanitizer input down to printable content', () => {
    assert.equal(sanitizeLoginOutputText('\x1b[1;32mok\x1b[0m\r\n'), 'ok\n');
    assert.equal(sanitizeLoginOutputText('plain'), 'plain');
  });
});

describe('staged login-failure diagnosis', () => {
  it('reports an exit with no challenge bytes as an early exit', () => {
    assert.equal(
      diagnoseLoginFailure({ exitCode: 1, output: '', challengeDetected: false, spawnError: false }),
      'LOGIN_EXITED_BEFORE_CHALLENGE',
    );
    // WSL distro-not-found text carries no challenge either: same stage.
    assert.equal(
      diagnoseLoginFailure({
        exitCode: 1,
        output: 'The system cannot find the file specified.\n',
        challengeDetected: false,
        spawnError: false,
      }),
      'LOGIN_EXITED_BEFORE_CHALLENGE',
    );
  });

  it('reports spawn errors distinctly from early exits', () => {
    assert.equal(
      diagnoseLoginFailure({ exitCode: null, output: '', challengeDetected: false, spawnError: true }),
      'LOGIN_SPAWN_FAILED',
    );
  });

  it('reports a code without an allowlisted URL as a parse failure', () => {
    assert.equal(
      diagnoseLoginFailure({
        exitCode: 1,
        output: 'confirm this code matches:\n  QWER-TYUI\n',
        challengeDetected: false,
        spawnError: false,
      }),
      'CHALLENGE_PARSE_FAILED',
    );
  });

  it('keeps official denied/expired cues authoritative', () => {
    assert.equal(
      diagnoseLoginFailure({
        exitCode: 1,
        output: 'muse: the sign-in request was denied\n',
        challengeDetected: true,
        spawnError: false,
      }),
      'AUTH_DENIED',
    );
    assert.equal(
      diagnoseLoginFailure({
        exitCode: 1,
        output: OBSERVED_PIPED_LOGIN + 'muse: the sign-in request expired before it was approved\n',
        challengeDetected: true,
        spawnError: false,
      }),
      'AUTH_EXPIRED',
    );
  });

  it('reports a challenged-but-nonzero exit as non-zero, not generic', () => {
    assert.equal(
      diagnoseLoginFailure({
        exitCode: 1,
        output: OBSERVED_PIPED_LOGIN,
        challengeDetected: true,
        spawnError: false,
      }),
      'LOGIN_NONZERO_EXIT',
    );
  });
});

describe('output summary redaction', () => {
  it('masks urls and codes, collapses, truncates', () => {
    const summary = summarizeLoginOutput(OBSERVED_PIPED_LOGIN);
    assert.ok(!summary.includes('https://auth.meta.com'), 'url leaked');
    assert.ok(!summary.includes('QWER-TYUI'), 'code leaked');
    assert.ok(summary.includes('[url]'), 'url marker missing');
    assert.ok(summary.includes('[code]'), 'code marker missing');
    assert.ok(!summary.includes('\n'), 'multiline leaked');
  });

  it('truncates long output with a marker', () => {
    const summary = summarizeLoginOutput('x'.repeat(500), 300);
    assert.ok(summary.length < 500, 'not truncated');
    assert.ok(summary.endsWith('…[truncated]'), 'marker missing');
  });

  it('passes WSL error text through readably', () => {
    const summary = summarizeLoginOutput('The system cannot find the file specified.\r\n');
    assert.equal(summary, 'The system cannot find the file specified.');
  });
});
