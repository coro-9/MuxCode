import { before,after,describe,it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { spawn } from 'node:child_process';
import { PluginStore } from './store.js';
import { createMemoryVault } from './vault.js';

// Registration-state fixtures must be independent of the owner's launcher environment.
const inheritedGithubRegistration=process.env.MUXCODE_GITHUB_CLIENT_ID;
before(()=>{delete process.env.MUXCODE_GITHUB_CLIENT_ID;});
after(()=>{if(inheritedGithubRegistration===undefined)delete process.env.MUXCODE_GITHUB_CLIENT_ID;else process.env.MUXCODE_GITHUB_CLIENT_ID=inheritedGithubRegistration;});
// Cloud/mail fixtures model absent local tools; no machine installation discovery.
const absentLocalTool = () => ({ installed: false });

function stubFetch(handler: (url: string, init: RequestInit) => Response): typeof fetch {
  return (async (url: unknown, init?: RequestInit) => handler(String(url), init ?? {})) as typeof fetch;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

async function setup(fetchImpl: typeof fetch = stubFetch(() => jsonResponse([]))): Promise<{ store: PluginStore; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
  const store = new PluginStore(dir, createMemoryVault(), () => {}, fetchImpl, 'session', absentLocalTool,
    undefined, undefined, {}, { isPackaged: false });
  return { store, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

// beta.13.1 (F10): token presence never means Connected — the identity probe
// is lazy/async. Tests that count upstream calls or assert a settled status
// wait for the probe to finish first (throttled to one per minute per id).
// The wait is on an OBSERVABLE settled status, never a wall-clock guess;
// beta.13.14 (ER-04) widened the poll budget so transient fs/commit latency
// under parallel-suite load cannot be mistaken for a probe that never ran.
async function waitForProbe(store: PluginStore, id: string): Promise<void> {
  for (let i = 0; i < 1500; i++) {
    const s = (await store.list()).find((x) => x.id === id);
    if (s && s.status !== 'verifying' && s.status !== 'verification-pending') return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`probe for ${id} did not settle`);
}

describe('plugin store statuses', () => {
  it('lists fourteen connectors with honest initial states', async () => {
    const { store, cleanup } = await setup();
    try {
      const states = await store.list();
      assert.equal(states.length, 14);
      const cloud = states.filter((s) => s.kind === 'cloud');
      const local = states.filter((s) => s.kind === 'local');
      assert.equal(cloud.length, 10);
      assert.equal(local.length, 4);
      for (const s of cloud) {
        // Product freeze: GitHub/Drive/Gmail stay live; every other cloud
        // connector reports 'deferred' regardless of registration state.
        const DEFERRED = new Set(['gitlab', 'onedrive', 'dropbox', 'linear', 'sentry', 'excel', 'outlook']);
        assert.equal(s.status, DEFERRED.has(s.id) ? 'deferred' : 'needs-app-registration', s.id);
        assert.ok(s.registrationUrl.startsWith('https://'), s.id);
        assert.ok(s.setupSteps.length > 0, s.id);
        // DEV-surface affordances mirror configureApp: github's client id
        // is product-env only; a client secret exists only for google flows.
        assert.equal(s.clientIdConfigurable, s.id !== 'github', s.id);
        assert.equal(s.clientSecretConfigurable, s.id === 'gmail' || s.id === 'drive', s.id);
      }
      for (const s of local) {
        // The injected synthetic detector reports no local installation.
        assert.ok(s.status === 'ready' || s.status === 'not-installed', s.id);
        assert.ok(s.setupSteps.length > 0, s.id);
        assert.ok(s.localTools.length > 0, s.id);
      }
    } finally {
      await cleanup();
    }
  });
  it('refuses credential operations on local connectors', async () => {
    const { store, cleanup } = await setup();
    try {
      await assert.rejects(store.configureApp('vscode', 'x'), /PLUGIN_LOCAL_CONNECTOR/);
      await assert.rejects(store.storeToken('godot', 't'), /PLUGIN_LOCAL_CONNECTOR/);
      await assert.rejects(store.forget('conda'), /PLUGIN_LOCAL_CONNECTOR/);
      await assert.rejects(store.readTool('vscode', 'list_extensions', {}), /PLUGIN_LOCAL_CONNECTOR/);
      await assert.rejects(store.requestWrite('swipl', 'query', 's', {}), /PLUGIN_LOCAL_CONNECTOR/);
    } finally {
      await cleanup();
    }
  });
  it('reports local tools installed only when the real probe succeeds', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const detect = (() => ({ installed: true, exe: 'C:\\Tools\\code.cmd', version: '1.95.0' })) as never;
    const store = new PluginStore(dir, createMemoryVault(), () => {}, stubFetch(() => jsonResponse([])), 'session', detect);
    try {
      const states = await store.list();
      const v = states.find((s) => s.id === 'vscode')!;
      assert.equal(v.status, 'ready');
      assert.equal(v.accountLabel, '1.95.0');
      // Re-probe returns the injected detection result.
      const det = await store.localDetection('vscode', true);
      assert.equal(det.installed, true);
      await assert.rejects(store.localDetection('github'), /PLUGIN_NOT_LOCAL/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('runs bounded local reads and gates local writes behind approval', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const detect = (() => ({ installed: true, exe: 'C:\\Tools\\godot.exe', version: '4.3' })) as never;
    const spawned: { exe: string; argv: string[] }[] = [];
    const fakeSpawn = ((_exe: string, argv: string[]) => {
      spawned.push({ exe: _exe, argv });
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill(): void };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => undefined;
      process.nextTick(() => {
        child.stdout.emit('data', Buffer.from('fixture-ok\n'));
        child.emit('close', 0);
      });
      return child;
    }) as unknown as typeof spawn;
    const store = new PluginStore(dir, createMemoryVault(), () => {}, stubFetch(() => jsonResponse([])), 'session', detect, fakeSpawn);
    try {
      const read = await store.localAction('godot', 'project_info', { projectPath: 'D:\\proj' });
      assert.equal(read.stdout, 'fixture-ok\n');
      assert.equal(read.exitCode, 0);
      // beta.13.14 (ER-03/VSD): fillArgv puts {exe} at argv[0]; the spawn
      // contract is executable = argv[0], args = argv.slice(1). The exe must
      // appear exactly once — never duplicated into the argument vector.
      assert.equal(spawned[0].exe, 'C:\\Tools\\godot.exe');
      assert.deepEqual(spawned[0].argv, ['--path', 'D:\\proj', '--check-only', '--quit']);
      // Write-class local tools never run directly; they stage a card.
      await assert.rejects(store.localAction('godot', 'run_project', { projectPath: 'D:\\proj' }), /PLUGIN_WRITE_REQUIRES_APPROVAL/);
      const card = await store.requestLocalWrite('godot', 'run_project', 'Run fixture project', { projectPath: 'D:\\proj' });
      assert.equal(card.method, 'EXEC');
      const receipt = await store.decide(card.approvalId, 'approve');
      assert.equal(receipt.status, 'executed');
      assert.ok(String(receipt.result).includes('fixture-ok'));
      // The approval-decide path uses the same executable/argv contract.
      assert.equal(spawned[1].exe, 'C:\\Tools\\godot.exe');
      assert.deepEqual(spawned[1].argv, ['--path', 'D:\\proj']);
      // Not-installed local connectors refuse actions.
      const det2 = await store.localDetection('conda', true);
      void det2;
      const dir2 = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
      const missing = new PluginStore(dir2, createMemoryVault(), () => {}, stubFetch(() => jsonResponse([])), 'session',
        (() => ({ installed: false })) as never);
      try {
        await assert.rejects(missing.localAction('conda', 'list_envs', {}), /PLUGIN_NOT_INSTALLED/);
        await assert.rejects(missing.requestLocalWrite('swipl', 'query', 's', { goal: 'true' }), /PLUGIN_NOT_INSTALLED/);
      } finally {
        await rm(dir2, { recursive: true, force: true });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('beta.13.14 (ER-03/VSD): direct vscode open_project/open_file pass the exe exactly once', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const detect = (() => ({ installed: true, exe: 'C:\\VS\\Code.exe', version: '1.95.0' })) as never;
    const spawned: { exe: string; argv: string[]; opts: Record<string, unknown> }[] = [];
    const fakeSpawn = ((_exe: string, argv: string[], opts: Record<string, unknown>) => {
      spawned.push({ exe: _exe, argv, opts });
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill(): void; unref(): void; exitCode: number | null };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => undefined;
      child.unref = () => undefined;
      child.exitCode = null; // still alive past the GUI grace window
      return child;
    }) as unknown as typeof spawn;
    const store = new PluginStore(dir, createMemoryVault(), () => {}, stubFetch(() => jsonResponse([])), 'session', detect, fakeSpawn);
    try {
      // VSD-01/03/04/05/06/07: open_project → Code.exe once, folder at args[0],
      // gui_fire_and_forget (detached), shell:false, no raw shell fallback.
      await store.localAction('vscode', 'open_project', { path: 'D:\\proj' });
      assert.equal(spawned[0].exe, 'C:\\VS\\Code.exe');
      assert.deepEqual(spawned[0].argv, ['D:\\proj']);
      assert.equal(spawned[0].opts.shell, false);
      assert.equal(spawned[0].opts.detached, true);
      // VSD-02: open_file → Code.exe once, -g + location at args[0..1].
      await store.localAction('vscode', 'open_file', { location: 'D:\\proj\\main.ts:12' });
      assert.equal(spawned[1].exe, 'C:\\VS\\Code.exe');
      assert.deepEqual(spawned[1].argv, ['-g', 'D:\\proj\\main.ts:12']);
      assert.equal(spawned[1].opts.shell, false);
      // The exe string never appears inside the argument vector.
      for (const s of spawned) assert.ok(!s.argv.includes(s.exe));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('GitHub Workspace reports Connected only from its own saved token', async () => {
    // A provider (Copilot) sign-in must never mark the plugin connected;
    // the plugin credential is a vault-stored personal access token. And the
    // token alone is still not enough — Connected requires the authenticated
    // identity probe (F10).
    const { store, cleanup } = await setup(
      stubFetch((url) => url.endsWith('/user') ? jsonResponse({ login: 'octo-fixture' }) : jsonResponse([])),
    );
    try {
      const github = (await store.list()).find((s) => s.id === 'github')!;
      assert.equal(github.status, 'needs-app-registration');
      assert.equal(github.accountLabel, undefined);
      await store.storeToken('github', 'ghp-plugin-token');
      await waitForProbe(store, 'github');
      const after = (await store.list()).find((s) => s.id === 'github')!;
      assert.equal(after.status, 'connected');
      assert.equal(after.accountLabel, 'octo-fixture');
      assert.equal(after.hasToken, true);
      await store.forget('github');
      assert.equal((await store.list()).find((s) => s.id === 'github')!.status, 'needs-app-registration');
    } finally {
      await cleanup();
    }
  });
  it('keeps a saved-but-unverified token out of Connected', async () => {
    // Token present, probe fails: the card must surface Needs attention,
    // never Connected (F10).
    const { store, cleanup } = await setup(stubFetch(() => jsonResponse({}, 401)));
    try {
      await store.storeToken('github', 'ghp-plugin-token');
      await waitForProbe(store, 'github');
      const after = (await store.list()).find((s) => s.id === 'github')!;
      assert.equal(after.status, 'needs-attention');
      assert.equal(after.hasToken, true);
    } finally {
      await cleanup();
    }
  });
  it('connects a token-backed connector after app setup', async () => {
    const { store, cleanup } = await setup(
      stubFetch(() => jsonResponse({ emailAddress: 'ada@fixture.dev' })),
    );
    try {
      await store.configureApp('gmail', 'my-client-id');
      await store.storeToken('gmail', 'gmail-test-token');
      await waitForProbe(store, 'gmail');
      const gmail = (await store.list()).find((s) => s.id === 'gmail')!;
      assert.equal(gmail.status, 'connected');
      assert.equal(gmail.accountLabel, 'ada@fixture.dev');
      assert.equal(gmail.clientIdConfigured, true);
      assert.equal(gmail.hasToken, true);
      await store.forget('gmail');
      // Disconnect clears the credential + verification but preserves the
      // app registration — the card returns to ready-to-connect, never
      // needs-app-registration (2026-10-16 regression fix).
      const after = (await store.list()).find((s) => s.id === 'gmail')!;
      assert.equal(after.status, 'setup-required');
      assert.equal(after.clientIdConfigured, true);
      assert.equal(after.hasToken, false);
    } finally {
      await cleanup();
    }
  });
  it('rejects bad connector ids, secrets, and bridged configuration', async () => {
    const { store, cleanup } = await setup();
    try {
      await assert.rejects(store.configureApp('nope', 'x'), /PLUGIN_UNKNOWN_CONNECTOR/);
      await assert.rejects(store.configureApp('github', 'x'), /PLUGIN_BRIDGED_CONNECTOR/);
      await assert.rejects(store.storeToken('linear', ''), /PLUGIN_SECRET_DENIED/);
      await assert.rejects(store.storeToken('linear', 'x'.repeat(9000)), /PLUGIN_SECRET_DENIED/);
    } finally {
      await cleanup();
    }
  });
});

describe('plugin read tools', () => {
  it('calls the allowlisted origin with the vault token', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const { store, cleanup } = await setup(
      stubFetch((url, init) => {
        seen.push({ url, init });
        return jsonResponse({ messages: [] });
      }),
    );
    try {
      await store.storeToken('gmail', 'gmail-token');
      await waitForProbe(store, 'gmail');
      seen.length = 0;
      const out = await store.readTool('gmail', 'messages_list', { maxResults: 5 });
      assert.equal(seen.length, 1);
      assert.ok(seen[0].url.startsWith('https://www.googleapis.com/gmail/v1/users/me/messages?'));
      assert.equal((seen[0].init.headers as Record<string, string>).Authorization, 'Bearer gmail-token');
      assert.deepEqual(out, { data: { messages: [] }, truncated: false });
    } finally {
      await cleanup();
    }
  });
  it('refuses deferred connectors before any credential or network work', async () => {
    const { store, cleanup } = await setup();
    try {
      // The deferred cloud set is refused at the store boundary — no probe,
      // no token lookup, no tool resolution.
      for (const id of ['gitlab', 'onedrive', 'dropbox', 'linear', 'sentry', 'outlook'] as const) {
        await assert.rejects(store.readTool(id, 'project_issues_list', { id: '1' }), /PLUGIN_DEFERRED/, id);
      }
      await assert.rejects(store.readTool('excel', 'workbooks_list', {}), /PLUGIN_DEFERRED/);
      await assert.rejects(store.requestWrite('gitlab', 'issue_note_create', 's', { id: '1', iid: 2, body: 'b' }), /PLUGIN_DEFERRED/);
      await assert.rejects(store.connectStart('outlook'), /PLUGIN_DEFERRED/);
      // A stored grant cannot thaw the surface either.
      await store.storeToken('linear', 'lin-test-token');
      await assert.rejects(store.readTool('linear', 'issues_list', {}), /PLUGIN_DEFERRED/);
    } finally {
      await cleanup();
    }
  });
  it('uses PRIVATE-TOKEN for GitLab and Bearer elsewhere', async () => {
    const headers: Record<string, string>[] = [];
    const { store, cleanup } = await setup(
      stubFetch((_url, init) => {
        headers.push(init.headers as Record<string, string>);
        return jsonResponse({ messages: [] });
      }),
    );
    try {
      // GitLab is deferred: the connector can no longer execute at all —
      // the freeze fires before any header handling.
      await store.storeToken('gitlab', 'gl-token');
      await assert.rejects(store.readTool('gitlab', 'project_issues_list', { id: '123' }), /PLUGIN_DEFERRED/);
      // Bearer coverage on the active Gmail connector.
      await store.storeToken('gmail', 'gm-token');
      headers.length = 0;
      await store.readTool('gmail', 'messages_list', {});
      assert.equal(headers[0].Authorization, 'Bearer gm-token');
    } finally {
      await cleanup();
    }
  });
  it('rejects unconfigured connectors, unknown tools, and bad args', async () => {
    const { store, cleanup } = await setup();
    try {
      await assert.rejects(store.readTool('gmail', 'messages_list', {}), /PLUGIN_NOT_CONFIGURED/);
      await assert.rejects(store.readTool('github', 'nope', {}), /PLUGIN_UNKNOWN_TOOL/);
      await assert.rejects(store.readTool('github', 'issue_comment_create', {}), /PLUGIN_WRITE_REQUIRES_APPROVAL/);
      await assert.rejects(store.readTool('github', 'repo_issues_list', { owner: 'o!', repo: 'r' }), /PLUGIN_ARG_PATTERN/);
      await assert.rejects(store.readTool('github', 'repo_issues_list', { owner: 'o' }), /PLUGIN_ARG_REQUIRED/);
      await assert.rejects(store.readTool('github', 'repo_issues_list', { owner: 'o', repo: 'r', per_page: 500 }), /PLUGIN_ARG_RANGE/);
    } finally {
      await cleanup();
    }
  });
  it('repo_content_get rejects traversal and URL-encodes same-origin paths', async () => {
    const seen: string[] = [];
    const { store, cleanup } = await setup(stubFetch((url) => { seen.push(String(url)); return jsonResponse({ name: 'f.md', path: 'docs/guide.md', content: '', encoding: 'base64' }); }));
    try {
      // Percent-encoded ".." resolves as a path traversal during URL parsing
      // — every segment must contain a non-dot character.
      for (const bad of ['..', '../x', 'a/../b', 'a/./b', '/abs', 'a//b', 'a/', 'a b', 'a?b', 'a#b'])
        await assert.rejects(store.readTool('github', 'repo_content_get', { owner: 'o', repo: 'r', path: bad }), /PLUGIN_ARG_PATTERN/, bad);
      assert.equal(seen.length, 0, 'no request leaves for a rejected path');
      await store.readTool('github', 'repo_content_get', { owner: 'o', repo: 'r', path: 'docs/guide.md' });
      assert.equal(seen[0], 'https://api.github.com/repos/o/r/contents/docs%2Fguide.md');
      await store.readTool('github', 'repo_content_get', { owner: 'o', repo: 'r', path: '.gitignore' });
      assert.equal(seen[1], 'https://api.github.com/repos/o/r/contents/.gitignore');
    } finally {
      await cleanup();
    }
  });
  it('allows anonymous GitHub reads and fails closed on redirects', async () => {
    const { store, cleanup } = await setup(stubFetch(() => new Response('', { status: 302 })));
    try {
      await assert.rejects(store.readTool('github', 'repo_issues_list', { owner: 'o', repo: 'r' }), /PLUGIN_REDIRECT_DENIED/);
    } finally {
      await cleanup();
    }
  });
});

describe('plugin write approvals', () => {
  it('stages, approves, and executes a bounded write once', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const { store, cleanup } = await setup(
      stubFetch((url, init) => {
        calls.push({ url, init });
        return jsonResponse({ id: 1 });
      }),
    );
    try {
      await store.storeToken('github', 'ghp-test');
      await waitForProbe(store, 'github');
      calls.length = 0;
      const card = await store.requestWrite('github', 'issue_comment_create', 'Post release note', {
        owner: 'o',
        repo: 'r',
        number: 7,
        body: 'hello',
      });
      assert.equal(card.method, 'POST');
      assert.equal(card.url, 'https://api.github.com/repos/o/r/issues/7/comments');
      assert.equal(store.pendingApprovals().length, 1);
      const receipt = await store.decide(card.approvalId, 'approve');
      assert.equal(receipt.status, 'executed');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].init.method, 'POST');
      assert.ok((calls[0].init.headers as Record<string, string>).Authorization.startsWith('Bearer '));
      // Single use: deciding twice is refused.
      await assert.rejects(store.decide(card.approvalId, 'approve'), /PLUGIN_UNKNOWN_APPROVAL/);
    } finally {
      await cleanup();
    }
  });
  it('denies without executing and drops state on forget', async () => {
    let calls = 0;
    const { store, cleanup } = await setup(
      stubFetch(() => {
        calls++;
        return jsonResponse({});
      }),
    );
    try {
      await store.storeToken('github', 'gh-token');
      await waitForProbe(store, 'github');
      calls = 0;
      const card = await store.requestWrite('github', 'issue_comment_create', 'note it', { owner: 'o', repo: 'r', number: 2, body: 'b' });
      assert.equal((await store.decide(card.approvalId, 'deny')).status, 'denied');
      assert.equal(calls, 0);
      const card2 = await store.requestWrite('github', 'issue_comment_create', 'note it', { owner: 'o', repo: 'r', number: 2, body: 'b' });
      await store.forget('github');
      assert.equal(store.pendingApprovals().length, 0);
      await assert.rejects(store.decide(card2.approvalId, 'approve'), /PLUGIN_UNKNOWN_APPROVAL/);
    } finally {
      await cleanup();
    }
  });
  it('requires configuration and bounded summaries for writes', async () => {
    const { store, cleanup } = await setup();
    try {
      await assert.rejects(store.requestWrite('drive', 'folder_create', 's', { name: 'f' }), /PLUGIN_NOT_CONFIGURED/);
      await assert.rejects(store.requestWrite('github', 'repo_issues_list', 's', {}), /PLUGIN_READ_TOOL/);
      await store.storeToken('drive', 't');
      await assert.rejects(store.requestWrite('drive', 'folder_create', '', { name: 'f' }), /PLUGIN_SUMMARY_DENIED/);
      await assert.rejects(store.decide('missing', 'approve'), /PLUGIN_UNKNOWN_APPROVAL/);
    } finally {
      await cleanup();
    }
  });
});

describe('F10 credential replacement truth (beta.13.2)', () => {
  it('a replaced credential can never inherit the old Connected state', async () => {
    // Probe for credential A stalls in-flight; credential B replaces it
    // mid-flight. The stale probe's success must be discarded and the card
    // must never report Connected for B until B's own probe verifies it.
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const vault = createMemoryVault();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    let calls = 0;
    const store = new PluginStore(dir, vault, () => {}, (async () => {
      calls++;
      if (calls === 1) { entered(); await gate; }
      return jsonResponse({ login: calls === 1 ? 'acct-a' : 'acct-b' });
    }) as typeof fetch, 'session', absentLocalTool);
    try {
      await store.storeToken('github', 'synthetic-old-credential');
      await started;
      await store.storeToken('github', 'synthetic-new-credential');
      const mid = (await store.list()).find((s) => s.id === 'github')!;
      assert.notEqual(mid.status, 'connected');
      release();
      await waitForProbe(store, 'github');
      const after = (await store.list()).find((s) => s.id === 'github')!;
      assert.equal(after.status, 'connected');
      // The new credential's own verified identity — never the stale probe's.
      assert.equal(after.accountLabel, 'acct-b');
    } finally {
      release();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a stale in-flight probe failure cannot fail a newer credential', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const vault = createMemoryVault();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    let calls = 0;
    const store = new PluginStore(dir, vault, () => {}, (async () => {
      calls++;
      if (calls === 1) {
        entered();
        await gate;
        return jsonResponse({}, 401); // credential A's probe fails, late
      }
      return jsonResponse({ login: 'acct-b' });
    }) as typeof fetch, 'session', absentLocalTool);
    try {
      await store.storeToken('github', 'synthetic-old-credential');
      await started;
      await store.storeToken('github', 'synthetic-new-credential');
      release();
      await waitForProbe(store, 'github');
      const after = (await store.list()).find((s) => s.id === 'github')!;
      assert.equal(after.status, 'connected');
      assert.equal(after.accountLabel, 'acct-b');
    } finally {
      release();
      await rm(dir, { recursive: true, force: true });
    }
  });

  // beta.13.14 (ER-04): a transient commit-layer failure must never be
  // misreported as a probe outcome. Before the fix, a failed verified-write
  // fell into the probe-failure catch and stamped a false probeFailedAt
  // (verified credential shown as Needs attention); a failed failure-write
  // stranded the card in verification-pending with the retry throttle set.
  it('a transient commit failure cannot falsify or park the probe outcome', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const vault = createMemoryVault();
    const store = new PluginStore(dir, vault, () => {}, (async () =>
      jsonResponse({ login: 'acct-b' })) as typeof fetch, 'session', absentLocalTool);
    try {
      await vault.store('github', 'synthetic-good-credential');
      // One transient persistence failure on the verified-commit write.
      type WithConfig = (u: (c: Record<string, unknown>) => void | Promise<void>) => Promise<void>;
      const internals = store as unknown as { withConfig: WithConfig };
      const orig = internals.withConfig.bind(store);
      let calls = 0;
      internals.withConfig = (u) =>
        ++calls === 1 ? Promise.reject(new Error('EPERM transient')) : orig(u);
      void store.list(); // triggers the lazy probe
      // The connector must NOT land on needs-attention: nothing was recorded,
      // the throttle was cleared, and the next lazy probe retries.
      await waitForProbe(store, 'github');
      const after = (await store.list()).find((s) => s.id === 'github')!;
      assert.equal(after.status, 'connected');
      assert.equal(after.accountLabel, 'acct-b');
      assert.ok(calls >= 2, 'the outcome was retried, not parked');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a replaced-but-broken credential reports Needs attention, not stale Connected', async () => {
    let fail = false;
    const { store, cleanup } = await setup(
      stubFetch(() => (fail ? jsonResponse({}, 401) : jsonResponse({ login: 'acct-b' }))),
    );
    try {
      await store.storeToken('github', 'synthetic-good-credential');
      await waitForProbe(store, 'github');
      assert.equal(
        (await store.list()).find((s) => s.id === 'github')!.status,
        'connected',
      );
      // Swap to a credential that fails verification.
      fail = true;
      await store.storeToken('github', 'synthetic-broken-credential');
      const mid = (await store.list()).find((s) => s.id === 'github')!;
      assert.notEqual(mid.status, 'connected');
      await waitForProbe(store, 'github');
      const after = (await store.list()).find((s) => s.id === 'github')!;
      assert.equal(after.status, 'needs-attention');
      // The old verified account must not linger as the label either.
      assert.equal(after.accountLabel, undefined);
      fail = false;
      await store.storeToken('github', 'synthetic-good-credential-2');
      await waitForProbe(store, 'github');
      assert.equal(
        (await store.list()).find((s) => s.id === 'github')!.accountLabel,
        'acct-b',
      );
    } finally {
      await cleanup();
    }
  });

  it('distinguishes setup-required (registered app, no credential) from needs-app-registration', async () => {
    const { store, cleanup } = await setup();
    try {
      await store.configureApp('gmail', 'my-client-id');
      const gmail = (await store.list()).find((s) => s.id === 'gmail')!;
      assert.equal(gmail.status, 'setup-required');
      assert.equal(gmail.clientIdConfigured, true);
      const drive = (await store.list()).find((s) => s.id === 'drive')!;
      assert.equal(drive.status, 'needs-app-registration');
      // Configuring a deferred connector's client id cannot thaw the card —
      // the freeze reports 'deferred' regardless of registration state.
      await store.configureApp('linear', 'my-client-id');
      const linear = (await store.list()).find((s) => s.id === 'linear')!;
      assert.equal(linear.status, 'deferred');
      assert.equal(linear.clientIdConfigured, true);
    } finally {
      await cleanup();
    }
  });
});

describe('independent beta.11 review regressions', () => {
  it('stops oversized streamed responses and counts UTF-8 bytes', async () => {
    let chunks = 0;
    let multibyte = false;
    const { store, cleanup } = await setup(stubFetch(() => multibyte
      ? new Response(JSON.stringify({ text: '界'.repeat(40000) }))
      : new Response(new ReadableStream({ pull(controller) {
        if (chunks === 10) { controller.close(); return; }
        chunks++;
        controller.enqueue(new Uint8Array(64000).fill(65));
      } }))));
    try {
      await store.storeToken('github', 'synthetic-review-credential');
      await waitForProbe(store, 'github');
      chunks = 0;
      await assert.rejects(store.readTool('github', 'repo_issues_list', { owner: 'o', repo: 'r' }), /PLUGIN_OUTPUT_LIMIT/);
      assert.ok(chunks <= 3, 'must not buffer all ten chunks');
      multibyte = true;
      await assert.rejects(store.readTool('github', 'repo_issues_list', { owner: 'o', repo: 'r' }), /PLUGIN_OUTPUT_LIMIT/);
    } finally { await cleanup(); }
  });

  it('invalidates a pending approval when its connector credential changes', async () => {
    let posts = 0;
    const { store, cleanup } = await setup(stubFetch((_url, init) => { if (init?.method === 'POST') posts++; return jsonResponse({ id: 1 }); }));
    try {
      await store.storeToken('github', 'synthetic-old-credential');
      await waitForProbe(store, 'github');
      const card = await store.requestWrite('github', 'issue_comment_create', 'Fixture comment', { owner: 'o', repo: 'r', number: 1, body: 'hello' });
      await store.storeToken('github', 'synthetic-new-credential');
      assert.equal(store.pendingApprovals().length, 0);
      await assert.rejects(store.decide(card.approvalId, 'approve'), /PLUGIN_UNKNOWN_APPROVAL/);
      // The invalidated write never executes — the only traffic after
      // replacement is the GET identity re-probe of the new credential.
      assert.equal(posts, 0);
    } finally { await cleanup(); }
  });

  it('rejects staging that races a credential replacement', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux-plugins-'));
    const vault = createMemoryVault();
    await vault.store('github', 'synthetic-old-credential');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const store = new PluginStore(dir, {
      ...vault,
      async retrieve(key) { const value = await vault.retrieve(key); await gate; return value; },
    }, undefined, undefined, 'session', absentLocalTool);
    try {
      const staging = store.requestWrite('github', 'issue_comment_create', 'Fixture comment', { owner: 'o', repo: 'r', number: 1, body: 'hello' });
      await store.storeToken('github', 'synthetic-new-credential');
      release();
      await assert.rejects(staging, /PLUGIN_CREDENTIAL_CHANGED/);
      assert.equal(store.pendingApprovals().length, 0);
    } finally { release(); await rm(dir, { recursive: true, force: true }); }
  });

  for (const id of ['drive', 'onedrive', 'dropbox', 'linear'] as const) {
    it(`caps ${id} list envelopes while preserving service metadata`, async () => {
      const items = Array.from({ length: 75 }, (_, i) => ({ id: String(i) }));
      const payload = id === 'drive' ? { files: items, kind: 'drive#fileList' }
        : id === 'onedrive' ? { value: items, '@odata.context': 'fixture' }
        : id === 'dropbox' ? { entries: items, has_more: true }
        : { data: { issues: { nodes: items } } };
      const { store, cleanup } = await setup(stubFetch(() => jsonResponse(payload)));
      try {
        await store.storeToken(id, 'synthetic-review-credential');
        if (id !== 'drive') {
          // Frozen connectors refuse before any network work — envelope
          // caps for deferred connectors are unreachable by design.
          await assert.rejects(store.readTool(id, id === 'linear' ? 'issues_list' : 'files_list', {}), /PLUGIN_DEFERRED/);
          return;
        }
        const result = await store.readTool(id, 'files_list', {});
        const data = result.data as any;
        const list = data.files;
        assert.equal(list.length, 50);
        assert.equal(result.truncated, true);
        assert.deepEqual(list[49], { id: '49' });
      } finally { await cleanup(); }
    });
  }

  it('redacts sensitive JSON keys and exact active credentials in JSON or text responses', async () => {
    const credential = 'synthetic-review-credential';
    let plain = false;
    const { store, cleanup } = await setup(stubFetch(() => plain
      ? new Response('upstream diagnostic ' + credential)
      : jsonResponse({ title: 'public issue', access_token: 'fixture-value', nested: { refreshToken: 'fixture-value', password: 'fixture-value' }, echo: credential })));
    try {
      await store.storeToken('github', credential);
      const first = await store.readTool('github', 'repo_get', { owner: 'o', repo: 'r' });
      assert.ok(JSON.stringify(first).includes('public issue'));
      assert.ok(!JSON.stringify(first).includes('fixture-value'));
      assert.ok(!JSON.stringify(first).includes(credential));
      plain = true;
      assert.ok(!JSON.stringify(await store.readTool('github', 'repo_get', { owner: 'o', repo: 'r' })).includes(credential));
    } finally { await cleanup(); }
  });

  it('deferred write tools never stage an approval card', async () => {
    const { store, cleanup } = await setup(stubFetch(() => jsonResponse({ id: 1 })));
    try {
      await store.storeToken('linear', 'synthetic-linear-key');
      // The freeze fires before tool resolution — no card, no network.
      await assert.rejects(store.requestWrite('linear', 'issue_comment_create', 'Fixture comment', { issueId: 'fixture', body: 'hello' }), /PLUGIN_DEFERRED/);
      assert.equal(store.pendingApprovals().length, 0);
    } finally { await cleanup(); }
  });

  it('accepts explicit root defaults on active connectors; empty required strings still refuse', async () => {
    const { store, cleanup } = await setup(stubFetch(() => jsonResponse({ files: [] })));
    try {
      await store.storeToken('drive', 'synthetic-review-credential');
      await waitForProbe(store, 'drive');
      await store.readTool('drive', 'files_list', {});
      await assert.rejects(store.readTool('dropbox', 'files_list', { path: '' }), /PLUGIN_DEFERRED/);
      await assert.rejects(store.readTool('github', 'repo_issues_list', { owner: '', repo: 'r' }), /PLUGIN_ARG_TEXT/);
    } finally { await cleanup(); }
  });
});

