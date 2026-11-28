import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLUGIN_CONNECTORS,
  PLUGIN_CONNECTOR_IDS,
  isPluginConnectorId,
  pluginConnector,
  pluginModelTool,
} from './plugin-connectors.js';

describe('plugin connectors', () => {
  it('defines the beta.12.7 connector catalog (10 cloud + 4 local)', () => {
    assert.deepEqual(
      [...PLUGIN_CONNECTOR_IDS].sort(),
      [
        'conda', 'drive', 'dropbox', 'excel', 'github', 'gitlab', 'gmail',
        'godot', 'linear', 'onedrive', 'outlook', 'sentry', 'swipl', 'vscode',
      ],
    );
    assert.equal(PLUGIN_CONNECTORS.length, 14);
    assert.deepEqual(PLUGIN_CONNECTORS.map((c) => c.id).sort(), [...PLUGIN_CONNECTOR_IDS].sort());
    assert.deepEqual(
      PLUGIN_CONNECTORS.filter((c) => c.kind === 'local').map((c) => c.id).sort(),
      ['conda', 'godot', 'swipl', 'vscode'],
    );
  });
  it('embeds no secrets', () => {
    const json = JSON.stringify(PLUGIN_CONNECTORS);
    assert.ok(!/"(client_secret|access_token|refresh_token|private_key|api_key)"/.test(json));
    assert.ok(!/gh[pousr]_[A-Za-z0-9_]{16,}/.test(json));
  });
  it('points only at official https origins', () => {
    for (const c of PLUGIN_CONNECTORS) {
      for (const url of [c.registrationUrl, c.apiBaseUrl]) {
        // Local connectors perform no HTTP plugin calls — apiBaseUrl is ''.
        if (url === '') continue;
        const u = new URL(url);
        assert.equal(u.protocol, 'https:');
      }
    }
  });
  it('bounds every model-facing tool and gates writes', () => {
    for (const c of PLUGIN_CONNECTORS) {
      assert.equal(c.writesRequireApproval, true);
      if (c.kind === 'local') {
        // Local connectors expose fixed-argv actions instead of HTTP tools.
        assert.equal(c.modelTools.length, 0, c.id);
        assert.ok(c.local !== undefined && c.local.executables.length >= 1, c.id);
        assert.ok((c.localTools ?? []).length >= 1, c.id);
        for (const lt of c.localTools ?? []) {
          assert.ok(lt.timeoutMs >= 1000 && lt.timeoutMs <= 120000, `${c.id}/${lt.name}`);
          assert.ok(lt.argv.includes('{exe}'), `${c.id}/${lt.name}`);
          for (const a of lt.args) {
            if (a.kind === 'string') assert.ok(a.maxLength !== undefined && a.maxLength <= 2000, `${c.id}/${lt.name}/${a.name}`);
          }
        }
        continue;
      }
      assert.ok(c.modelTools.length >= 1 && c.modelTools.length <= 5, c.id);
      for (const t of c.modelTools) {
        assert.ok(t.maxResults >= 1 && t.maxResults <= 100, `${c.id}/${t.name}`);
        assert.ok(t.method === 'GET' || t.method === 'POST' || t.method === 'PATCH');
        assert.ok(t.path.startsWith('/'), `${c.id}/${t.name}`);
        if (!t.readOnly) assert.ok(t.body !== undefined || t.method === 'POST');
        for (const a of t.args) {
          if (a.kind === 'string') assert.ok(!a.required || (a.maxLength !== undefined && a.maxLength <= 12000), `${c.id}/${t.name}/${a.name}`);
        }
      }
    }
  });
  it('marks cloud connectors needs-app-registration; local connectors do not register apps', () => {
    // Plugin connection truth lives in the plugin vault credential, never
    // in a provider sign-in. GitHub Workspace uses its registered OAuth
    // app's device flow; it does not inherit a provider subscription token.
    // Local developer-tool connectors need no app registration — detection
    // runs the official CLI.
    for (const c of PLUGIN_CONNECTORS) {
      assert.equal(c.needsAppRegistration, c.kind === 'cloud', c.id);
    }
    assert.equal(pluginConnector('github').authKind, 'app-registration-oauth');
    assert.equal(pluginConnector('github').name, 'GitHub Workspace');
    assert.equal(pluginConnector('onedrive').name, 'OneDrive & SharePoint');
  });
  it('resolves tools and rejects unknowns', () => {
    assert.equal(pluginModelTool('github', 'repo_issues_list').readOnly, true);
    assert.equal(pluginModelTool('github', 'issue_comment_create').readOnly, false);
    assert.throws(() => pluginConnector('nope' as never), /PLUGIN_UNKNOWN_CONNECTOR/);
    assert.throws(() => pluginModelTool('github', 'nope'), /PLUGIN_UNKNOWN_TOOL/);
    assert.equal(isPluginConnectorId('linear'), true);
    assert.equal(isPluginConnectorId('nope'), false);
  });
});

describe('vscode detection mode (VDET-05)', () => {
  it('VDET-05: VS Code spec declares the Code.exe candidate with path_exists', () => {
    const local = pluginConnector('vscode').local;
    assert.ok(local !== undefined);
    assert.equal(local!.detectMode, 'path_exists');
  });
});

describe('vscode GUI launch mode (VSC-09)', () => {
  it('VSC-09: vscode open tools declare gui_fire_and_forget explicitly on the connector', () => {
    const vscode = pluginConnector('vscode');
    for (const name of ['open_project', 'open_file']) {
      const tool = (vscode.localTools ?? []).find((t) => t.name === name);
      assert.ok(tool, name);
      assert.equal(tool!.launchMode, 'gui_fire_and_forget');
    }
  });
  it('VSC-09b: every other local tool keeps CLI wait-for-exit semantics', () => {
    for (const c of PLUGIN_CONNECTORS) {
      if (c.kind !== 'local') continue;
      for (const lt of c.localTools ?? []) {
        if (c.id === 'vscode') continue;
        assert.ok(lt.launchMode === undefined || lt.launchMode === 'wait_for_exit', `${c.id}/${lt.name}`);
      }
    }
  });
});
