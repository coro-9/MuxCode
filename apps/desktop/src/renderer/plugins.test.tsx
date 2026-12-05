// Plugins page structure (beta.11): seven adapters, honest statuses,
// approval cards, and a data model that carries token presence — never tokens.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { PluginDetail, PluginDetailsDialog, PluginsView, statusLabel, pluginError, verifyInstallResult, type PluginViewState } from './plugins.js';
import { isAllowedExternalUrl } from '@muse-code-desktop/shared-contracts/safety';
import { PLUGIN_CONNECTORS } from '@muse-code-desktop/shared-contracts';
import { en } from './locales/en.js';
import { ar } from './locales/ar.js';

const idleConnect = { state: 'idle' } as const;
const cloud = (
  s: Omit<PluginViewState, 'kind' | 'localTools' | 'oauth' | 'connect'> &
    Partial<Pick<PluginViewState, 'oauth' | 'connect' | 'localTools'>>,
): PluginViewState => ({ oauth: false, connect: idleConnect, localTools: [], ...s, kind: 'cloud' });
const local = (
  s: Omit<PluginViewState, 'kind' | 'hasToken' | 'clientIdConfigured' | 'writeTools' | 'oauth' | 'connect'>,
): PluginViewState => ({ oauth: false, connect: idleConnect, ...s, kind: 'local', clientIdConfigured: false, hasToken: false, writeTools: [] });

const states: PluginViewState[] = [
  cloud({ id: 'github', name: 'GitHub Workspace', category: 'code', status: 'connected', clientIdConfigured: true, clientIdConfigurable: false, clientSecretConfigurable: false, hasToken: true, registrationUrl: 'https://github.com/settings/tokens', setupSteps: ['OAuth app.'], writeTools: ['issue_comment_create'], oauth: true, provider: 'GitHub', authMethod: 'device', accountLabel: 'octocat' }),
  cloud({ id: 'gitlab', name: 'GitLab', category: 'code', status: 'deferred', clientIdConfigured: false, hasToken: false, registrationUrl: 'https://gitlab.com/-/user_settings/applications', setupSteps: ['Register.'], writeTools: ['issue_note_create'], oauth: true, provider: 'GitLab', authMethod: 'device' }),
  cloud({ id: 'drive', name: 'Google Drive', category: 'storage', status: 'needs-app-registration', clientIdConfigured: false, hasToken: false, registrationUrl: 'https://console.cloud.google.com/apis/credentials', setupSteps: ['Register.'], writeTools: [], oauth: true, provider: 'Google', authMethod: 'browser' }),
  cloud({ id: 'onedrive', name: 'OneDrive & SharePoint', category: 'storage', status: 'deferred', clientIdConfigured: true, hasToken: false, registrationUrl: 'https://portal.azure.com/', setupSteps: ['Register.'], writeTools: [], oauth: true, provider: 'Microsoft', authMethod: 'device' }),
  cloud({ id: 'dropbox', name: 'Dropbox', category: 'storage', status: 'deferred', clientIdConfigured: false, hasToken: false, registrationUrl: 'https://www.dropbox.com/developers/apps', setupSteps: ['Register.'], writeTools: [], oauth: true, provider: 'Dropbox', authMethod: 'browser' }),
  cloud({ id: 'linear', name: 'Linear', category: 'tracking', status: 'deferred', clientIdConfigured: true, hasToken: true, registrationUrl: 'https://linear.app/settings/api', setupSteps: ['OAuth app.'], writeTools: ['issue_comment_create'], oauth: true, provider: 'Linear', authMethod: 'browser', accountLabel: 'dev@example.com' }),
  cloud({ id: 'sentry', name: 'Sentry', category: 'monitoring', status: 'deferred', clientIdConfigured: false, hasToken: false, registrationUrl: 'https://sentry.io/settings/account/api/auth-tokens/', setupSteps: ['Token.'], writeTools: [], oauth: true, provider: 'Sentry', authMethod: 'device' }),
  cloud({ id: 'excel', name: 'Microsoft Excel', category: 'productivity', status: 'deferred', clientIdConfigured: false, hasToken: false, registrationUrl: 'https://portal.azure.com/', setupSteps: ['Register.'], writeTools: [], oauth: true, provider: 'Microsoft', authMethod: 'device', localDesktop: { installed: true, exe: 'C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE' }, localTools: ['open_workbook'] }),
  cloud({ id: 'outlook', name: 'Microsoft Outlook', category: 'productivity', status: 'deferred', clientIdConfigured: true, hasToken: true, registrationUrl: 'https://portal.azure.com/', setupSteps: ['Register.'], writeTools: ['message_send'], oauth: true, provider: 'Microsoft', authMethod: 'device' }),
  cloud({ id: 'gmail', name: 'Gmail', category: 'productivity', status: 'setup-required', clientIdConfigured: true, clientSecretConfigurable: true, hasToken: false, registrationUrl: 'https://console.cloud.google.com/apis/credentials', setupSteps: ['Register.'], writeTools: [], oauth: true, provider: 'Google', authMethod: 'browser' }),
  local({ id: 'vscode', name: 'Visual Studio Code', category: 'dev-tools', status: 'ready', accountLabel: '1.95.0', registrationUrl: 'https://code.visualstudio.com/', setupSteps: ['Install VS Code.'], localTools: ['list_extensions', 'open_folder'] }),
  local({ id: 'godot', name: 'Godot', category: 'dev-tools', status: 'not-installed', registrationUrl: 'https://godotengine.org/', setupSteps: ['Install Godot.'], localTools: ['version', 'run_project'] }),
  local({ id: 'conda', name: 'Conda', category: 'dev-tools', status: 'not-installed', registrationUrl: 'https://docs.conda.io/', setupSteps: ['Install Conda.'], localTools: ['env_list'] }),
  local({ id: 'swipl', name: 'SWI-Prolog', category: 'dev-tools', status: 'not-installed', registrationUrl: 'https://www.swi-prolog.org/', setupSteps: ['Install SWI-Prolog.'], localTools: ['run_query'] }),
];

const pending = [
  {
    approvalId: 'ap-1',
    connectorId: 'github',
    tool: 'issue_comment_create',
    method: 'POST',
    url: 'https://api.github.com/repos/o/r/issues/7/comments',
    summary: 'Post release note',
    args: { owner: 'o', repo: 'r', number: 7, body: 'hello' },
    createdAt: 0,
  },
];

const noop = (): void => undefined;

function html(dev = false, details = true): string {
  const props: Parameters<typeof PluginsView>[0] = {
      t: en,
      states,
      pending,
      vaultPersistent: false,
      dev,
      onConfigure: noop,
      onStoreToken: noop,
      onForget: noop,
      onDecide: noop,
      onOpenExternal: noop,
      onRedetect: () => Promise.resolve(),
      onConnectStart: () => Promise.resolve(),
      onConnectOpen: () => Promise.resolve(),
      onConnectCancel: () => Promise.resolve(),
      onSetupInfo: () => Promise.resolve({ mode: 'OFFICIAL_DOWNLOAD_PAGE', displayName: 'Tool', officialDownloadUrl: 'https://example.invalid/', installed: false }),
      onInstall: () => Promise.resolve(),
      onInstallCancel: () => Promise.resolve(),
      onOpenDownload: () => Promise.resolve(),
    };
  const gallery = renderToStaticMarkup(h(PluginsView, props));
  // Render details independently; the interactive gallery mounts one at a time.
  return gallery + (details ? states.map(state => renderToStaticMarkup(h(PluginDetailsDialog, {...props, state, onClose: noop}))).join('') : '');
}

describe('plugins page', () => {
  it('offers web and local-file actions in both languages and reserves the live viewer for a connected grant', () => {
    for (const t of [en, ar]) {
      for (const id of ['gmail','drive']) {
        const render = (status: string) => renderToStaticMarkup(h(PluginDetail, {
          t, state: {...states.find(s => s.id === id)!, workspaceWeb:true, status, hasToken:status !== 'web-access'},
          act:noop, onConfigure:noop, onStoreToken:noop, onForget:noop, onOpenExternal:noop,
          onConnectStart:async()=>{}, onConnectOpen:async()=>{}, onConnectCancel:async()=>{},
          onWorkspaceWeb:async()=>{}, onWorkspaceView:async()=>{},
        }));
        const web=render('web-access'), expired=render('needs-attention'), connected=render('connected');
        assert.ok(web.includes(id === 'gmail' ? t.pluginWorkspaceOpenGmail : t.pluginWorkspaceOpenDrive));
        assert.ok(web.includes(id === 'gmail' ? t.pluginWorkspaceMailExport : t.pluginWorkspaceDriveExport));
        assert.ok(web.includes(t.pluginWorkspaceAttachDisclosure));
        assert.ok(!web.includes(t.pluginConnectWith.replace('{provider}','Google')));
        assert.ok(!web.includes(t.pluginWorkspaceView));
        assert.ok(!expired.includes('>'+t.pluginReconnect+'<'));
        assert.ok(expired.includes(t.pluginWorkspaceGrantExpired));
        assert.ok(connected.includes(t.pluginWorkspaceView) && connected.includes(t.pluginDisconnect));
      }
    }
  });
  it('offers a localized on-device viewer for connected Google accounts and keeps other connectors unchanged', () => {
    for (const t of [en, ar]) {
      const detail = (id: string, status = 'connected') => renderToStaticMarkup(h(PluginDetail, {
        t, state: { ...states.find(s => s.id === id)!, status }, act: noop, onConfigure: noop,
        onStoreToken: noop, onForget: noop, onOpenExternal: noop, onConnectStart: async () => {},
        onConnectOpen: async () => {}, onConnectCancel: async () => {}, onWorkspaceView: async () => {},
      }));
      assert.ok(detail('gmail').includes(t.pluginWorkspaceView));
      assert.ok(detail('drive').includes(t.pluginViewDriveQuery));
      assert.ok(!detail('drive', 'setup-required').includes(t.pluginWorkspaceView));
      assert.ok(!detail('github').includes(t.pluginWorkspaceView));
      assert.ok(detail('gmail').includes(t.pluginWorkspacePrivacy));
    }
  });
  it('reports success only after the package manager and fresh local detection succeed', () => {
    assert.doesNotThrow(() => verifyInstallResult(en, {state:'installed', installed:true}));
    for (const outcome of [{state:'failed',error:'PUBLISHER_MISMATCH'}, {state:'installed',installed:false}, {state:'cancelled'}, {state:'busy'}, null])
      assert.throws(() => verifyInstallResult(en,outcome));
    assert.equal(pluginError(en, Error("Error invoking remote method: PLUGIN_BROWSER_ACCESS_DENIED")), en.pluginConsentDenied);
    assert.equal(pluginError(en, Error("PLUGIN_BROWSER_INVALID_CLIENT: fixture")), en.pluginPublisherRejected);
  });
  it('renders all fourteen connectors with honest statuses', () => {
    const out = html();
    for (const s of states) assert.ok(out.includes(s.name.replaceAll('&', '&amp;')), s.id);
    assert.ok(out.includes('Connected'), 'connected label');
    assert.ok(out.includes(en.pluginUnavailableShort), 'needs-app-registration → Unavailable for customers');
    assert.ok(out.includes(en.pluginNotConnected), 'setup-required → Not connected');
    assert.ok(out.includes(en.pluginReady), 'installed local label');
    assert.ok(out.includes(en.pluginNotInstalled), 'not-installed local label');
    assert.ok(out.includes(en.pluginVaultSession), 'session vault notice');
    assert.ok(out.includes('issue_comment_create'), 'write tools named');
    assert.ok(out.includes('list_extensions'), 'local tools named');
    assert.ok(out.includes('1.95.0'), 'detected version rendered');
  });
  it('customer cloud cards expose no Client ID, token, or provider-console fields', () => {
    const out = html(false);
    // Normal customer UX: no developer inputs anywhere, even on cards
    // missing product registration or in error states.
    assert.ok(!out.includes(en.pluginClientId), 'no Client ID field');
    assert.ok(!out.includes(en.pluginToken), 'no Token field');
    assert.ok(!out.includes('type="password"'), 'no masked secret input');
    assert.ok(!out.includes(en.pluginOpenSetup), 'no provider-console link');
    assert.ok(!out.includes(en.pluginNeedsApp), 'no app-registration wording');
    assert.ok(out.includes(en.pluginUnavailable), 'missing registration → unavailable');
    assert.ok(
      out.includes(en.pluginConnectWith.replace('{provider}', 'Google')),
      'Connect with Google button',
    );
    assert.ok(
      !out.includes(en.pluginConnectWith.replace('{provider}', 'Microsoft')),
      'deferred Microsoft connectors expose no Connect button',
    );
    assert.ok(
      out.includes(en.pluginConnectedAs.replace('{account}', 'octocat')),
      'connected identity shown',
    );
    assert.ok(out.includes(en.pluginDisconnect), 'Disconnect available');
    assert.ok(out.includes(en.pluginExcelDesktop), 'excel local sub-state');
  });
  it('the product freeze shows Coming Soon on deferred connectors and keeps the three actives usable', () => {
    const out = html(false);
    // Deferred: seven cards carry the deferred status + Coming Soon detail.
    const comingSoonDetails = out.split(en.pluginComingSoonDetail).length - 1;
    assert.equal(comingSoonDetails, 7, 'gitlab/onedrive/dropbox/linear/sentry/excel/outlook deferred');
    for (const provider of ['GitLab', 'Microsoft', 'Dropbox', 'Linear', 'Sentry'])
      assert.ok(
        !out.includes(en.pluginConnectWith.replace('{provider}', provider)),
        `no Connect with ${provider}`,
      );
    // A deferred connector with a preserved grant still offers Disconnect —
    // owner data stays under owner control.
    assert.ok(out.includes(en.pluginDisconnect), 'preserved grants stay disconnectable');
    // Active: GitHub (connected), Gmail (setup-required) keep their affordances.
    assert.ok(out.includes(en.pluginConnectWith.replace('{provider}', 'Google')), 'Connect with Google still offered');
    assert.ok(statusLabel(en, 'deferred') === en.pluginComingSoon);
    assert.ok(statusLabel(ar, 'deferred') === ar.pluginComingSoon);
  });
  it('DEV mode renders the developer surface only when flagged', () => {
    const customer = html(false);
    assert.ok(!customer.includes(en.pluginDevTitle), 'no developer surface for customers');
    const dev = html(true);
    assert.ok(dev.includes(en.pluginDevTitle), 'developer surface in dev mode');
    assert.ok(dev.includes(en.pluginClientId), 'Client ID field exists in dev');
    assert.ok(dev.includes('type="password"'), 'token entry is masked in dev');
    assert.ok(dev.includes(en.pluginDevMissing), 'dev registration diagnostic');
  });
  it('renders pending write approvals with approve and deny', () => {
    const out = html();
    assert.ok(out.includes('ap-1') || out.includes('Post release note'));
    assert.ok(out.includes('https://api.github.com/repos/o/r/issues/7/comments'));
    assert.ok(out.includes(en.pluginApprove));
    assert.ok(out.includes(en.deny));
  });
  it('keeps tokens out of the view data model', () => {
    // Presence flags (hasToken) are fine; secret-carrying keys are not.
    assert.ok(!/"(token|secret|client_secret|access_token|refresh_token)"\s*:/i.test(JSON.stringify({ states, pending })), 'presence only, never secrets');
  });
  it('DEV surface hides Client ID save for github (product env var only) and hides the secret field where no secret is accepted', () => {
    const detail = (s: PluginViewState, dev: boolean) =>
      renderToStaticMarkup(
        h(PluginDetail, {
          t: en,
          state: s,
          dev,
          act: noop,
          onConfigure: noop,
          onStoreToken: noop,
          onForget: noop,
          onOpenExternal: noop,
          onConnectStart: () => Promise.resolve(),
          onConnectOpen: () => Promise.resolve(),
          onConnectCancel: () => Promise.resolve(),
        }),
      );
    const github = states.find((s) => s.id === 'github')!;
    const ghDev = detail(github, true);
    // Github's client id is product-level (MUXCODE_GITHUB_CLIENT_ID):
    // plugin:configure rejects it (PLUGIN_BRIDGED_CONNECTOR), so the card
    // must not offer the doomed Save — the token field (PAT path) stays.
    assert.ok(!ghDev.includes(en.pluginClientId), 'no Client ID field for github');
    assert.ok(!ghDev.includes(en.pluginClientSecret), 'no Client Secret field for github');
    assert.ok(ghDev.includes(en.pluginToken), 'manual token field remains for github');
    assert.ok(ghDev.includes(en.pluginDevTitle), 'dev surface still present');
    // Connectors without clientSecretEnv get no secret input (a secret would
    // be rejected with PLUGIN_SECRET_DENIED) but keep the Client ID field.
    const gitlab = states.find((s) => s.id === 'gitlab')!;
    const glDev = detail(gitlab, true);
    assert.ok(glDev.includes(en.pluginClientId), 'Client ID field for gitlab');
    assert.ok(!glDev.includes(en.pluginClientSecret), 'no Client Secret field for gitlab');
    // Google connectors declare clientSecretEnv — both fields render.
    const gmail = states.find((s) => s.id === 'gmail')!;
    const gmDev = detail(gmail, true);
    assert.ok(gmDev.includes(en.pluginClientId), 'Client ID field for gmail');
    assert.ok(gmDev.includes(en.pluginClientSecret), 'Client Secret field for gmail');
    // Customers never see any of it regardless of connector.
    assert.ok(!detail(gitlab, false).includes(en.pluginClientId), 'no dev fields for customers');
  });
  it('"Open provider setup" is wired end-to-end for needs-app-registration connectors (Gmail)', () => {
    const gmail = PLUGIN_CONNECTORS.find((c) => c.id === 'gmail')!;
    const dest = 'https://console.cloud.google.com/apis/credentials';
    assert.equal(gmail.registrationUrl, dest, 'Gmail setup destination is the official Google Cloud credentials page');
    // Renderer: the button hands the connector's registrationUrl to onOpenExternal.
    const view = readFileSync('apps/desktop/src/renderer/plugins.tsx', 'utf8');
    assert.ok(view.includes('props.onOpenExternal(s.registrationUrl)'), 'button passes registrationUrl');
    assert.ok(view.includes('onOpenExternal={(url) => api().openExternal(url)}'), 'gallery binds to api().openExternal');
    // Preload: openExternal invokes an allowlisted channel (regression: it was
    // missing from CHANNELS → assertChannel threw IPC_DENIED → silent dead click).
    const preload = readFileSync('apps/desktop/src/preload/preload.ts', 'utf8');
    assert.ok(/'shell:openExternal'/.test(preload.match(/const CHANNELS = \[([\s\S]*?)\]/)![1]!), 'CHANNELS must include shell:openExternal');
    assert.ok(preload.includes("ipcRenderer.invoke('shell:openExternal', url)"), 'openExternal invokes the channel');
    // Main: the URL passes the external-link allowlist → shell.openExternal runs.
    assert.equal(isAllowedExternalUrl(gmail.registrationUrl), true, 'destination survives the main-side URL gate');
  });
  it('labels every status in both locales', () => {
    assert.equal(statusLabel(en, 'connected'), en.connected);
    assert.equal(statusLabel(en, 'needs-app-registration'), en.pluginUnavailableShort);
    assert.equal(statusLabel(en, 'needs-app-registration', true), en.pluginDevMissing);
    assert.equal(statusLabel(en, 'setup-required'), en.pluginNotConnected);
    assert.equal(statusLabel(en, 'not-configured'), en.pluginNotConnected);
    assert.equal(statusLabel(ar, 'needs-app-registration'), ar.pluginUnavailableShort);
    for (const k of ['pluginNeedsApp', 'pluginClientId', 'pluginToken', 'pluginSaveToken', 'pluginForget', 'pluginVaultSession', 'pluginPendingWrites', 'pluginApprove', 'pluginNoPending', 'pluginWriteTools', 'pluginOpenSetup', 'pluginConnectWith', 'pluginConnectOpening', 'pluginConnectedAs', 'pluginDisconnect', 'pluginReconnect', 'pluginConnectionAttention', 'pluginUnavailable', 'pluginUnavailableShort', 'pluginDevTitle', 'pluginDevMissing', 'pluginNotConnected', 'pluginExcelDesktop'] as const) {
      assert.ok(typeof en[k] === 'string' && en[k].length > 0, k);
      assert.ok(typeof ar[k] === 'string' && ar[k].length > 0, `ar ${k}`);
    }
  });
});

it('gallery cards contain no inline detail, credentials or expanded layout', () => {
  const out=html(true,false);
  assert.equal((out.match(/class="plugin-tile"/g)??[]).length,14);
  assert.equal((out.match(/aria-haspopup="dialog"/g)??[]).length,14);
  assert.doesNotMatch(out,/class="plugin-detail"|plugin-tile expanded|type="password"/);
  assert.match(out,/GitHub Workspace Manage/); assert.match(out,/GitLab Manage/);
});
