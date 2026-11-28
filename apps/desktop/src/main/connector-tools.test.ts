// Canonical provider-neutral connector tool layer: bounded data, account
// identity, approval-staged mutations, session binding telemetry, and the
// read-only MU-1 access adapter. Secrets never enter any result.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConnectorTools,
  connectorToolJsonSchemas,
  createConnectorReadAccess,
  isConnectorToolName,
  type ConnectorToolEvent,
  type ConnectorToolHost,
} from './connector-tools.js';
import {
  isPluginConnectorDeferred,
  PLUGIN_ACTIVE_CLOUD_IDS,
} from '@muse-code-desktop/shared-contracts';
import type { LocalDetection, LocalRunResult } from './plugins/local.js';

const BINDING = {
  providerId: 'codex',
  conversationId: 'conv-1',
  runId: 'run-1',
  generation: '3',
  hostSessionId: 'sess-1',
} as const;

function host(over: Partial<ConnectorToolHost> = {}): {
  h: ConnectorToolHost;
  calls: { method: string; args: unknown[] }[];
} {
  const calls: { method: string; args: unknown[] }[] = [];
  const record =
    <T>(method: string, fn: (...a: unknown[]) => Promise<T>) =>
    (...a: unknown[]) => {
      calls.push({ method, args: a });
      return fn(...a);
    };
  const h: ConnectorToolHost = {
    list: record('list', async () => [
      {
        id: 'github' as const,
        name: 'GitHub Workspace',
        category: 'code',
        kind: 'cloud' as const,
        status: 'connected',
        accountLabel: 'octocat',
        hasToken: true,
        writeTools: ['issue_comment_create'],
        localTools: [],
      },
      {
        id: 'vscode' as const,
        name: 'Visual Studio Code',
        category: 'local-tools',
        kind: 'local' as const,
        status: 'ready',
        accountLabel: '1.95.0',
        hasToken: false,
        writeTools: [],
        localTools: ['open_project', 'open_file'],
      },
    ]),
    readTool: record('readTool', async () => ({
      data: [{ number: 7, title: 'Issue seven' }],
      truncated: false,
    })),
    requestWrite: record('requestWrite', async () => ({
      approvalId: 'ap-1',
      connectorId: 'github' as const,
      tool: 'issue_comment_create',
      method: 'POST',
      url: 'https://api.github.com/repos/o/r/issues/7/comments',
      summary: 'Post test comment',
    })),
    localDetection: record('localDetection', async (): Promise<LocalDetection> => ({
      installed: true,
      exe: 'C:\\tools\\code.cmd',
      version: '1.95.0',
    })),
    localAction: record('localAction', async (): Promise<LocalRunResult> => ({
      exitCode: 0,
      stdout: 'opened',
      stderr: '',
      truncated: false,
      timedOut: false,
    })),
    requestLocalWrite: record('requestLocalWrite', async () => ({
      approvalId: 'ap-2',
      connectorId: 'godot' as const,
      tool: 'run_project',
      method: 'EXEC',
      url: 'godot --path C:\\proj',
      summary: 'Run godot project',
    })),
  };
  return { h: { ...h, ...over }, calls };
}

function textOf(result: { content: unknown }): string {
  return (result.content as { text: string }[]).map((c) => c.text).join('\n');
}
function payload(result: { content: unknown }): Record<string, unknown> {
  return JSON.parse(textOf(result)) as Record<string, unknown>;
}

describe('provider-neutral connector tools', () => {
  it('names the canonical surface and nothing else', () => {
    for (const n of [
      'plugin_list',
      'plugin_read',
      'plugin_write',
      'local_tool_info',
      'local_tool_run',
    ])
      assert.ok(isConnectorToolName(n), n);
    assert.ok(!isConnectorToolName('plugin_delete'));
    assert.ok(!isConnectorToolName('shell'));
  });

  it('exposes JSON-schema declarations for runtimes on plain wire formats', () => {
    const specs = connectorToolJsonSchemas();
    assert.equal(specs.length, 5);
    for (const s of specs) {
      assert.equal(s.parameters.type, 'object', s.name);
      assert.ok(typeof s.description === 'string' && s.description.length > 0);
    }
  });

  it('plugin_list returns bounded connector state with tool names, never secrets', async () => {
    const { h } = host();
    const defs = buildConnectorTools({ host: h, binding: BINDING });
    const result = await defs[0].handle({});
    const p = payload(result);
    assert.equal(p.status, 'completed');
    const connectors = p.connectors as Record<string, unknown>[];
    assert.equal(connectors.length, 2);
    const gh = connectors.find((c) => c.id === 'github')!;
    assert.equal(gh.account, 'octocat');
    assert.deepEqual(
      (gh.tools as { read: string[] }).read,
      ['repo_issues_list', 'repo_pull_get', 'repo_readme_get', 'repo_content_get', 'repo_get', 'repo_issue_get', 'issue_comments_list', 'pull_comments_list'],
    );
    // The serialized view must never contain token-shaped material.
    assert.ok(!/gho_|ghp_|token|secret|password/i.test(JSON.stringify(p)));
  });

  it('plugin_read routes a bounded read and attaches account identity', async () => {
    const { h, calls } = host();
    const defs = buildConnectorTools({ host: h, binding: BINDING });
    const read = defs.find((d) => d.name === 'plugin_read')!;
    const result = await read.handle({
      connector: 'github',
      tool: 'repo_issues_list',
      args: { owner: 'o', repo: 'r', per_page: 5 },
    });
    const p = payload(result);
    assert.equal(p.status, 'completed');
    assert.equal(p.connector, 'github');
    assert.equal(p.account, 'octocat');
    assert.deepEqual(calls.find((c) => c.method === 'readTool')?.args, [
      'github',
      'repo_issues_list',
      { owner: 'o', repo: 'r', per_page: 5 },
    ]);
  });

  it('plugin_read rejects write tools and local connectors', async () => {
    const { h } = host();
    const defs = buildConnectorTools({ host: h, binding: BINDING });
    const read = defs.find((d) => d.name === 'plugin_read')!;
    const writeResult = await read.handle({
      connector: 'github',
      tool: 'issue_comment_create',
      args: {},
    });
    assert.equal((writeResult as { isError?: boolean }).isError, true);
    assert.match(textOf(writeResult), /PLUGIN_WRITE_REQUIRES_APPROVAL/);
    const localResult = await read.handle({ connector: 'vscode', tool: 'x' });
    assert.equal((localResult as { isError?: boolean }).isError, true);
  });

  it('plugin_write stages an approval card and never executes', async () => {
    const { h, calls } = host();
    const defs = buildConnectorTools({ host: h, binding: BINDING });
    const write = defs.find((d) => d.name === 'plugin_write')!;
    const result = await write.handle({
      connector: 'github',
      tool: 'issue_comment_create',
      summary: 'Post test comment',
      args: { owner: 'o', repo: 'r', number: 7, body: 'hi' },
    });
    const p = payload(result);
    assert.equal(p.status, 'approval_required');
    assert.equal(p.approvalId, 'ap-1');
    assert.equal(p.method, 'POST');
    assert.deepEqual(calls.find((c) => c.method === 'requestWrite')?.args, [
      'github',
      'issue_comment_create',
      'Post test comment',
      { owner: 'o', repo: 'r', number: 7, body: 'hi' },
    ]);
  });

  it('mutations=false refuses writes and mutating local runs (bounded)', async () => {
    const { h, calls } = host();
    const defs = buildConnectorTools({ host: h, binding: BINDING, mutations: false });
    const write = defs.find((d) => d.name === 'plugin_write')!;
    const w = await write.handle({
      connector: 'github',
      tool: 'issue_comment_create',
      summary: 'x',
      args: {},
    });
    assert.equal((w as { isError?: boolean }).isError, true);
    assert.match(textOf(w), /HOST_SURFACE/);
    const run = defs.find((d) => d.name === 'local_tool_run')!;
    const r = await run.handle({
      connector: 'godot',
      tool: 'run_project',
      args: { projectPath: 'C:\\p' },
    });
    assert.equal((r as { isError?: boolean }).isError, true);
    assert.equal(
      calls.filter((c) => c.method === 'requestWrite' || c.method === 'requestLocalWrite').length,
      0,
      'no card may be staged on a surface without an approval lane',
    );
  });

  it('local_tool_info reports detection + setup page, read-only', async () => {
    const { h } = host();
    const defs = buildConnectorTools({ host: h, binding: BINDING });
    const info = defs.find((d) => d.name === 'local_tool_info')!;
    const result = await info.handle({ connector: 'vscode' });
    const p = payload(result);
    const tool = (p.tools as Record<string, unknown>[])[0];
    assert.equal(tool.id, 'vscode');
    assert.equal(tool.installed, true);
    assert.equal(tool.version, '1.95.0');
    assert.match(String((tool.setup as { officialDownloadUrl: string }).officialDownloadUrl), /^https:\/\//);
  });

  it('local_tool_run executes readOnly tools and stages cards for the rest', async () => {
    const { h, calls } = host();
    const defs = buildConnectorTools({ host: h, binding: BINDING });
    const run = defs.find((d) => d.name === 'local_tool_run')!;
    const ok = await run.handle({
      connector: 'vscode',
      tool: 'open_project',
      args: { path: 'C:\\proj' },
    });
    assert.equal(payload(ok).status, 'completed');
    assert.deepEqual(calls.find((c) => c.method === 'localAction')?.args, [
      'vscode',
      'open_project',
      { path: 'C:\\proj' },
    ]);
    const staged = await run.handle({
      connector: 'godot',
      tool: 'run_project',
      args: { projectPath: 'C:\\g' },
      summary: 'Run it',
    });
    assert.equal(payload(staged).status, 'approval_required');
    assert.equal(payload(staged).approvalId, 'ap-2');
  });

  it('telemetry carries the Host-minted binding, never model input', async () => {
    const events: ConnectorToolEvent[] = [];
    const { h } = host();
    const defs = buildConnectorTools({
      host: h,
      binding: BINDING,
      onEvent: (e) => events.push(e),
    });
    await defs[0].handle({});
    const req = events.find((e) => e.event === 'connector.requested');
    const done = events.find((e) => e.event === 'connector.completed');
    assert.equal(req?.providerId, 'codex');
    assert.equal(req?.conversationId, 'conv-1');
    assert.equal(req?.runId, 'run-1');
    assert.equal(req?.generation, '3');
    assert.equal(req?.hostSessionId, 'sess-1');
    assert.equal(done?.status, 'completed');
  });

  it('createConnectorReadAccess dispatches cloud/local reads, rejects writes', async () => {
    const { h, calls } = host();
    const access = createConnectorReadAccess(h);
    const cloud = await access.read({
      connector: 'github',
      tool: 'repo_issues_list',
      args: { owner: 'o', repo: 'r' },
    });
    assert.deepEqual(cloud, {
      data: [{ number: 7, title: 'Issue seven' }],
      truncated: false,
    });
    const det = await access.read({ connector: 'vscode', tool: 'detect' });
    assert.deepEqual(det, {
      installed: true,
      exe: 'C:\\tools\\code.cmd',
      version: '1.95.0',
    });
    await access.read({ connector: 'vscode', tool: 'open_file', args: { location: 'f' } });
    assert.ok(calls.some((c) => c.method === 'localAction'));
    await assert.rejects(
      () => access.read({ connector: 'github', tool: 'issue_comment_create' }),
      /PLUGIN_WRITE_REQUIRES_APPROVAL/,
    );
    await assert.rejects(
      () => access.read({ connector: 'godot', tool: 'run_project' }),
      /PLUGIN_WRITE_REQUIRES_APPROVAL/,
    );
    await assert.rejects(
      () => access.read({ connector: 'nope', tool: 'x' }),
      /PLUGIN_UNKNOWN_CONNECTOR/,
    );
  });
});

describe('product freeze — three active cloud connectors', () => {
  it('the deferred set is exactly the non-active cloud connectors; local tools are untouched', () => {
    assert.deepEqual([...PLUGIN_ACTIVE_CLOUD_IDS].sort(), ['drive', 'github', 'gmail']);
    for (const id of ['gitlab', 'onedrive', 'dropbox', 'linear', 'sentry', 'excel', 'outlook'] as const)
      assert.ok(isPluginConnectorDeferred(id), `${id} deferred`);
    for (const id of ['github', 'drive', 'gmail', 'vscode', 'godot', 'conda', 'swipl'] as const)
      assert.ok(!isPluginConnectorDeferred(id), `${id} active/local`);
  });

  it('plugin_list keeps deferred connectors visible but offers no executable tools', async () => {
    const { h } = host();
    const defs = buildConnectorTools({ host: h, binding: BINDING });
    const p = payload(await defs[0].handle({}));
    const connectors = p.connectors as Record<string, unknown>[];
    const gh = connectors.find((c) => c.id === 'github')!;
    assert.ok(((gh.tools as { read: string[] }).read).length > 0, 'github tools still offered');
    // github is the only cloud connector in the host fixture — synthesize
    // deferred entries to prove the freeze applies to the surface.
    const { h: h2 } = host({
      list: async () => [
        { id: 'gitlab' as const, name: 'GitLab', category: 'code', kind: 'cloud' as const, status: 'connected', accountLabel: 'gl', hasToken: true, writeTools: ['issue_note_create'], localTools: [] },
        { id: 'onedrive' as const, name: 'OneDrive', category: 'storage', kind: 'cloud' as const, status: 'setup-required', hasToken: false, writeTools: [], localTools: [] },
      ],
    });
    const p2 = payload(await buildConnectorTools({ host: h2, binding: BINDING })[0].handle({}));
    for (const c of p2.connectors as Record<string, unknown>[]) {
      assert.equal(c.status, 'deferred', `${String(c.id)} reported deferred to the model`);
      assert.equal(c.deferred, true);
      assert.deepEqual(c.tools, { read: [], write: [], local: [] }, `${String(c.id)} offers no tools`);
      assert.equal(c.account, undefined, 'deferred cards never carry account identity');
    }
  });

  it('plugin_read and plugin_write refuse deferred connectors before touching the host', async () => {
    const { h, calls } = host();
    const defs = buildConnectorTools({ host: h, binding: BINDING });
    const read = defs.find((d) => d.name === 'plugin_read')!;
    const write = defs.find((d) => d.name === 'plugin_write')!;
    const r = await read.handle({ connector: 'gitlab', tool: 'project_issues_list', args: { id: 'g' } });
    assert.equal((r as { isError?: boolean }).isError, true);
    assert.match(textOf(r), /PLUGIN_DEFERRED/);
    const w = await write.handle({ connector: 'dropbox', tool: 'file_delete', summary: 'x', args: {} });
    assert.equal((w as { isError?: boolean }).isError, true);
    assert.match(textOf(w), /PLUGIN_DEFERRED/);
    assert.equal(calls.filter((c) => c.method === 'readTool' || c.method === 'requestWrite').length, 0, 'no host call leaves the boundary');
  });

  it('the read-access adapter refuses deferred cloud tools but keeps hybrid local sides', async () => {
    const { h, calls } = host();
    const access = createConnectorReadAccess(h);
    await assert.rejects(
      () => access.read({ connector: 'outlook', tool: 'messages_search', args: { query: 'x' } }),
      /PLUGIN_DEFERRED/,
    );
    await assert.rejects(
      () => access.read({ connector: 'sentry', tool: 'issues_list', args: {} }),
      /PLUGIN_DEFERRED/,
    );
    // Excel is deferred on the cloud side only — the local desktop tool
    // set (open_workbook) is a local integration and stays executable.
    await access.read({ connector: 'excel', tool: 'detect' });
    assert.ok(calls.some((c) => c.method === 'localDetection'), 'excel local detection unaffected');
    // The three active connectors still read normally.
    const ok = await access.read({ connector: 'github', tool: 'repo_issues_list', args: { owner: 'o', repo: 'r' } });
    assert.deepEqual(ok, { data: [{ number: 7, title: 'Issue seven' }], truncated: false });
  });
});
