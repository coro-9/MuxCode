// Personal MuxBot page smoke tests (acceptance §21/§24): empty state,
// internal bot rail rows with state chips, conversation chrome (header,
// composer, messages), inline progress + approval card, and the create
// wizard's provider gating — all via static markup, no DOM.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { PersonalPage } from './page.js';
import { ar } from '../locales/ar.js';
import { AttachmentLabels } from './attachments.js';
import { personalLastOutcome } from './character.js';
import { setLiveProgressEnabled } from '../live-progress.js';
import type { PersonalApi, PersonalCatalog, PersonalDetail, PersonalList, PersonalTurn } from '../../personal/contracts.js';
import type { PersonalState } from './state.js';

const STUB_API = {} as PersonalApi;

function state(over: Partial<PersonalState>): PersonalState {
  return {
    api: STUB_API,
    list: null,
    detail: null,
    catalog: null,
    deltas: {},
    error: null,
    refreshList: async () => {},
    refreshDetail: async () => {},
    refreshCatalog: async () => {},
    call: async () => null,
    ...over,
  };
}

const BOT_ROW = {
  id: 'b1',
  name: 'Nova',
  color: 'azure' as const,
  engineKind: 'provider' as const,
  providerId: 'codex' as const,
  providerLabel: 'OpenAI',
  modelLabel: 'GPT X',
  enabled: true,
  archivedAt: null,
  state: 'standby' as const,
  stateReason: null,
  activeTaskCount: 0,
  lastActivityAt: null,
  unread: false,
};

const BOT = {
  id: 'b1', revision: 1, name: 'Nova', color: 'azure' as const,
  engine: { kind: 'provider' as const, providerId: 'codex' as const, connectionId: 'c1', accountId: 'a1', modelId: 'gpt-x', providerLabel: 'OpenAI', modelLabel: 'GPT X' },
  permissionPolicy: 'ask' as const, workspace: null, connectorIds: [], useEco: false, instructions: '', memoryNotes: [],
  enabled: true, archivedAt: null, session: null, createdAt: 'x', updatedAt: 'x',
};

const DETAIL: PersonalDetail = {
  bot: BOT,
  state: 'standby',
  stateReason: null,
  messages: [
    { id: 'm1', botId: 'b1', role: 'user', text: 'Review my project', at: 'x' },
    { id: 'm2', botId: 'b1', role: 'assistant', text: 'Everything looks fine.', at: 'y', provenance: { providerId: 'codex', modelId: 'gpt-x', connectionId: 'c1', accountId: 'a1', source: 'provider' } },
  ],
  turns: [],
  tasks: [],
};

const CATALOG: PersonalCatalog = {
  fetchedAt: 'x',
  local: {
    engineKind: 'local', providerId: null, connectionId: null, accountId: null,
    label: 'MU-1', runtimeLabel: 'MuxBoost local runtime', accountLabel: null,
    tagline: 'Local · Free', connected: true,
    auth: { provenance: 'local', reason: null },
    models: [{ modelId: 'high', displayName: 'MU-1 High', isDefault: true, connectionId: '', accountId: null }],
    capabilities: { canChat: 'declared-not-live-tested', canCancel: 'declared-not-live-tested', canUseLocalFiles: 'declared-not-live-tested', canEnforcePermissions: 'declared-not-live-tested', supportsResume: 'declared-not-live-tested' },
  },
  providers: [
    {
      engineKind: 'provider', providerId: 'codex', connectionId: 'c1', accountId: 'a1',
      label: 'OpenAI', runtimeLabel: 'Connected subscription', accountLabel: 'User',
      tagline: 'Subscription', connected: true,
      auth: { provenance: 'subscription', reason: null },
      models: [{ modelId: 'gpt-x', displayName: 'GPT X', isDefault: true, connectionId: 'c1', accountId: 'a1' }],
      capabilities: { canChat: 'declared-not-live-tested', canCancel: 'declared-not-live-tested', canUseLocalFiles: 'declared-not-live-tested', canEnforcePermissions: 'declared-not-live-tested', supportsResume: 'declared-not-live-tested' },
    },
  ],
  workspaces: [{ projectId: 'p1', label: 'Project One' }],
  connectors: [{ id: 'github', name: 'GitHub', kind: 'cloud', status: 'connected', connected: true }],
};

describe('personal page', () => {
  it('explains the new context once in the selected language and keeps unaffected chats unchanged', () => {
    const list = { selectedBotId: 'b1', bots: [BOT_ROW] };
    const detail = { ...DETAIL, bot: { ...DETAIL.bot, legacyModelContextReset: true as const } };
    const migrated = renderToStaticMarkup(<PersonalPage t={ar} state={state({list, detail})}/>);
    assert.equal(migrated.split(ar.legacyChatContext).length - 1, 1);
    const clean = renderToStaticMarkup(<PersonalPage t={ar} state={state({list, detail:DETAIL})}/>);
    assert.equal(clean.includes(ar.legacyChatContext), false);
  });
  it('keeps the original three-dot message bubble in both progress modes and clears it for tools, approval, stop and text', () => {
    const waiting: PersonalTurn = { id: 't1', botId: 'b1', userMessageId: 'm1', source: 'chat', taskId: null, status: 'running', startedAt: 'x', finishedAt: null, progress: [{ label: 'MuxBot is typing…', state: 'running', at: 'x' }], toolReceipts: [], pendingApproval: null, providerId: 'codex', providerSessionId: 's1', providerRunId: 't1', error: null };
    const render = (turn: PersonalTurn, text = '', stopping = false) => renderToStaticMarkup(<PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail: { ...DETAIL, state: stopping ? 'stopping' : 'working', turns: [turn] }, deltas: { t1: text }, ...(stopping ? { pending: [{ botId: 'b1', clientRequestId: 'stop', text: '', at: 'x', status: 'stopping' as const }] } : {}) })}/>);
    try {
      for (const enabled of [true, false]) {
        setLiveProgressEnabled(enabled);
        assert.match(render(waiting), /class="pm-typing-dots"[^>]*><span><\/span><span><\/span><span><\/span>/);
        assert.ok(!render(waiting, 'arrived').includes('class="pm-typing"'));
        assert.ok(!render(waiting, '', true).includes('class="pm-typing"'));
        assert.ok(!render({ ...waiting, toolReceipts: [{ turnId: 't1', kind: 'generic', title: 'web_search', state: 'running', at: 'x' }] }).includes('class="pm-typing"'));
        assert.ok(!render({ ...waiting, pendingApproval: { approvalId: 'approval', title: 'Approval', detail: '', choices: [], at: 'x' } }).includes('class="pm-typing"'));
      }
    } finally { setLiveProgressEnabled(true); }
  });
  it('shows a polished first-use hero with the canonical character', () => {
    const html = renderToStaticMarkup(<PersonalPage state={state({ list: { selectedBotId: null, bots: [] } })} />);
    assert.ok(html.includes('Create your first MuxBot'), 'hero headline');
    assert.ok(html.includes('muxbot-approved-v2-host'), 'canonical MuxBot rig mounted, not a generic icon');
    assert.ok(html.includes('pm-hero'), 'hero canvas, not an empty rail page');
    assert.ok(!html.includes('Offices'), 'no Studio vocabulary leaks');
  });

  it('bot list uses the shared MuxBot navigator — rows with provider labels and state chips', () => {
    const list: PersonalList = {
      selectedBotId: 'b1',
      bots: [
        BOT_ROW,
        { ...BOT_ROW, id: 'b2', name: 'Milo', engineKind: 'local', providerId: null, providerLabel: 'MU-1', modelLabel: 'Local · Free', state: 'scheduled' },
      ],
    };
    const html = renderToStaticMarkup(<PersonalPage state={state({ list, detail: DETAIL })} />);
    assert.ok(html.includes('Nova'));
    assert.ok(html.includes('Milo'));
    assert.ok(html.includes('pm-state-scheduled'), 'scheduled chip');
    assert.ok(html.includes('OpenAI · GPT X'), 'provider/model label');
    assert.ok(html.includes('MU-1 · Local'), 'local short label');
    assert.ok(html.includes('pm-avatar'), 'rows use the canonical character thumbnail');
    assert.ok(html.includes('mb-nav') && html.includes('Personal bots'), 'same navigator vocabulary as Studio projects');
    assert.ok(html.includes('New MuxBot'), 'creation affordance in the sidebar');
    assert.ok(!html.includes('pm-rail'), 'no second internal rail');
  });

  it('inside the scene the nav goes ONLY to the sidebar host — none rendered in the page', () => {
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail: DETAIL })} navSlot={null} />,
    );
    assert.ok(!html.includes('mb-nav'), 'no in-page navigator when hosted by the MuxBot sidebar');
    assert.ok(!html.includes('pm-avatar'), 'the cropped head is never the conversation presence');
    assert.ok(html.includes('pm-presence') && html.includes('muxbot-approved-v2-host'), 'full canonical robot at its desk');
    assert.ok(html.includes('Message Nova'), 'conversation still renders');
  });

  it('renders the conversation: header identity, presence, messages, composer', () => {
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail: DETAIL })} />,
    );
    assert.ok(html.includes('OpenAI · GPT X'), 'header provenance');
    assert.ok(html.indexOf('pm-conv-head') < html.indexOf('pm-presence'), 'header above the presence');
    assert.ok(html.indexOf('pm-presence') < html.indexOf('pm-scroll'), 'presence above the messages');
    assert.ok(html.includes('Review my project'), 'user message');
    assert.ok(html.includes('Everything looks fine'), 'assistant message');
    assert.ok(html.includes('Message Nova'), 'composer placeholder');
  });

  it('exposes the saved permission and keeps attachment help and image preview opt-in', () => {
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail: DETAIL })} />,
    );
    assert.ok(html.includes('Saved permission: Ask each time'), 'header reports the stored policy and is actionable');
    assert.ok(html.includes('<details class="pm-help-disclosure"><summary>About attachments</summary>'), 'limits live behind a native keyboard-operable disclosure');
    const chip = renderToStaticMarkup(<AttachmentLabels botId="b1" files={[{
      id: 'att-1', ownerId: 'bot:b1', displayName: 'diagram.png', byteCount: 512, charCount: 0,
      sha256: 'a'.repeat(64), createdAt: 'x', kind: 'image', mediaType: 'image/png',
    }]} />);
    assert.ok(chip.includes('aria-expanded="false" aria-label="Preview diagram.png"'), 'image preview starts closed and has an explicit action');
    assert.ok(!chip.includes('<img'), 'no attachment bytes are loaded/rendered until the user asks for a preview');
  });

  it('a turn that ended without a reply shows a compact inline line — never silence', () => {
    const base = { botId: 'b1', source: 'chat' as const, taskId: null, startedAt: 'x', progress: [], toolReceipts: [], pendingApproval: null, providerSessionId: null, providerRunId: null };
    const detail: PersonalDetail = {
      ...DETAIL,
      messages: [
        { id: 'u1', botId: 'b1', role: 'user', text: 'hi', at: 'x' },
        { id: 'u2', botId: 'b1', role: 'user', text: 'hi again', at: 'y' },
        { id: 'u3', botId: 'b1', role: 'user', text: 'fine', at: 'z' },
        { id: 'a3', botId: 'b1', role: 'assistant', text: 'Hello!', at: 'z2' },
      ],
      turns: [
        { ...base, id: 't1', userMessageId: 'u1', status: 'failed', finishedAt: 'x1', providerId: 'codex', error: { code: 'auth-required', message: 'OpenAI is not connected — connect it on the Providers page.' } },
        { ...base, id: 't2', userMessageId: 'u2', status: 'cancelled', finishedAt: 'y1', providerId: 'codex', error: { code: 'cancelled', message: 'Stopped.' } },
        { ...base, id: 't3', userMessageId: 'u3', status: 'completed', finishedAt: 'z1', providerId: 'codex', error: null },
      ],
    };
    const html = renderToStaticMarkup(<PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail })} />);
    assert.ok(html.includes('No reply · OpenAI — OpenAI is not connected'), 'failure line with provider + exact error');
    assert.ok(html.includes('Stopped — no reply.'), 'cancelled turn says so');
    assert.equal(html.match(/pm-turn-error/g)?.length, 2, 'completed turn adds no error line');
    assert.ok(html.indexOf('hi again') > html.indexOf('No reply · OpenAI'), 'line sits under its own user message');
    assert.ok(/<textarea[^>]*pm-input/.test(html) && !/<textarea[^>]*disabled/.test(html), 'composer stays usable after a failed turn');
  });

  it('outcome feedback derives only from real finished turns', () => {
    const turn = (id: string, status: PersonalTurn['status'], finishedAt: string | null): PersonalTurn => ({
      id, botId: 'b1', userMessageId: 'm', source: 'chat', taskId: null, status, startedAt: 'a', finishedAt,
      progress: [], toolReceipts: [], pendingApproval: null, providerId: null, providerSessionId: null, providerRunId: null, error: null,
    });
    assert.equal(personalLastOutcome([]), null);
    assert.deepEqual(personalLastOutcome([turn('t1', 'completed', '2026-01-01T00:00:01Z')]), { key: 't1', ok: true });
    assert.deepEqual(personalLastOutcome([turn('t1', 'completed', '2026-01-01T00:00:01Z'), turn('t2', 'failed', '2026-01-01T00:00:02Z')]), { key: 't2', ok: false });
    assert.deepEqual(personalLastOutcome([turn('t3', 'interrupted', '2026-01-01T00:00:03Z')]), { key: 't3', ok: false });
    assert.equal(personalLastOutcome([turn('t4', 'cancelled', '2026-01-01T00:00:04Z')]), null, 'user stop: no ✓ / ×');
    assert.equal(personalLastOutcome([turn('t5', 'running', null)]), null, 'in-flight turn is not an outcome');
  });

  it('renders an inline approval card inside the conversation', () => {
    const detail: PersonalDetail = {
      ...DETAIL,
      state: 'waiting-approval',
      turns: [
        {
          id: 't1', botId: 'b1', userMessageId: 'm1', source: 'chat', taskId: null,
          status: 'waiting-approval', startedAt: 'x', finishedAt: null,
          progress: [{ label: 'Working…', state: 'running', at: 'x' }],
          toolReceipts: [],
          pendingApproval: {
            approvalId: 'ap1', title: 'MuxBot wants to edit 3 files', detail: '',
            choices: [{ id: 'approve', label: 'Allow once' }, { id: 'deny', label: 'Reject' }],
            at: 'x',
          },
          providerId: 'codex', providerSessionId: 's1', providerRunId: 't1', error: null,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail })} />,
    );
    assert.ok(html.includes('MuxBot wants to edit 3 files'));
    assert.ok(html.includes('Allow once'));
    assert.ok(html.includes('Reject'));
    assert.ok(html.includes('pm-activity'), 'one unified activity line renders');
  });

  it('one live activity component replaces per-tool cards; raw tool ids stay behind the expand', () => {
    const detail: PersonalDetail = {
      ...DETAIL,
      state: 'working',
      turns: [
        {
          id: 't1', botId: 'b1', userMessageId: 'm1', source: 'chat', taskId: null,
          status: 'running', startedAt: 'x', finishedAt: null,
          progress: [{ label: 'MuxBot is typing…', state: 'done', at: 'x' }],
          toolReceipts: [
            { turnId: 't1', kind: 'generic', title: 'web_search', state: 'completed', output: 'results', at: 'x' },
            { turnId: 't1', kind: 'generic', title: 'web_search', state: 'running', at: 'x' },
          ],
          pendingApproval: null, providerId: 'codex', providerSessionId: 's1', providerRunId: 't1', error: null,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail })} />,
    );
    // Exactly one activity component, humanized label, animated dots while live.
    assert.equal(html.match(/class="pm-activity pm-activity-live"/g)?.length, 1, 'one live activity component');
    assert.ok(html.includes('Searching the web'), 'humanized label');
    assert.ok(!html.includes('pm-progress'), 'no step list in the transcript');
    assert.ok(!html.includes('pm-receipt-detail'), 'no per-receipt cards');
    // Raw tool ids never reach the chat surface — even expanded steps are
    // humanized; technical depth stays in the Inspector.
    const summary = html.slice(html.indexOf('<summary'), html.indexOf('</summary>'));
    assert.ok(!summary.includes('web_search'), 'raw tool id hidden from the status line');
    assert.ok(!html.includes('web_search'), 'expanded steps are humanized, not raw ids');
    // Stop button shares the Send styling family.
    assert.ok(html.includes('btn btn-primary pm-send pm-stop'), 'stop button is blue like send');
  });

  it('expanded steps render chronologically, humanized, numbered, and status-labeled', () => {
    const detail: PersonalDetail = {
      ...DETAIL,
      state: 'standby',
      turns: [
        {
          id: 't1', botId: 'b1', userMessageId: 'm1', source: 'chat', taskId: null,
          status: 'completed', startedAt: 'x', finishedAt: 'y',
          progress: [{ label: 'MuxBot is typing…', state: 'done', at: '2026-01-01T00:00:00Z' }],
          toolReceipts: [
            { turnId: 't1', kind: 'generic', title: 'web_search', state: 'running', at: '2026-01-01T00:00:01Z' },
            { turnId: 't1', kind: 'generic', title: 'web_search', state: 'completed', at: '2026-01-01T00:00:03Z' },
            { turnId: 't1', kind: 'generic', title: 'web_search', state: 'running', at: '2026-01-01T00:00:04Z' },
            { turnId: 't1', kind: 'generic', title: 'web_search', state: 'completed', at: '2026-01-01T00:00:06Z' },
            { turnId: 't1', kind: 'generic', title: 'read_page', state: 'completed', at: '2026-01-01T00:00:08Z' },
          ],
          pendingApproval: null, providerId: 'codex', providerSessionId: 's1', providerRunId: 't1', error: null,
        },
      ],
      messages: [
        { id: 'm1', botId: 'b1', role: 'user', text: 'research', at: 'x', turnId: null },
        { id: 'm2', botId: 'b1', role: 'assistant', text: 'answer', at: 'y', turnId: 't1' },
      ],
    };
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail })} />,
    );
    // running→completed pairs collapse into numbered steps, chronological order.
    const s1 = html.indexOf('Search 1');
    const s2 = html.indexOf('Search 2');
    const rd = html.indexOf('Read a source');
    assert.ok(s1 > 0 && s2 > s1 && rd > s2, 'steps render humanized, numbered, chronological');
    assert.ok(!html.includes('web_search') && !html.includes('read_page'), 'no raw ids in chat');
    assert.ok(html.includes('pm-state-done'), 'status labels present');
    assert.ok(html.includes('pm-activity-dot-done'), 'status dots present');
  });

  it('a receipt with host execution detail shows the real action and evidence lines', () => {
    const detail: PersonalDetail = {
      ...DETAIL,
      state: 'standby',
      turns: [
        {
          id: 't1', botId: 'b1', userMessageId: 'm1', source: 'chat', taskId: null,
          status: 'completed', startedAt: 'x', finishedAt: 'y',
          progress: [],
          toolReceipts: [
            {
              turnId: 't1', kind: 'capability', title: 'GitHub · coro-9/devcheckpoint-cli · README.md', state: 'completed',
              output: 'coro-9', at: 'x',
              detail: {
                connector: 'GitHub Workspace', tool: 'repo_readme_get', action: 'Read README.md',
                repo: 'coro-9/devcheckpoint-cli', file: 'README.md', account: 'coro-9',
                url: 'https://github.com/coro-9/devcheckpoint-cli/blob/main/README.md',
                authenticated: true, approval: 'Allowed once',
              },
            },
          ],
          pendingApproval: null, providerId: 'muse', providerSessionId: 's1', providerRunId: 't1', error: null,
        },
      ],
      messages: [
        { id: 'm1', botId: 'b1', role: 'user', text: 'read it', at: 'x', turnId: null },
        { id: 'm2', botId: 'b1', role: 'assistant', text: 'answer', at: 'y', turnId: 't1' },
      ],
    };
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail })} />,
    );
    assert.ok(html.includes('GitHub Workspace — Read README.md'), 'real action label, not generic placeholder');
    assert.ok(!html.includes('Read a source'), 'bucketed placeholder replaced by real evidence');
    assert.ok(html.includes('coro-9/devcheckpoint-cli'), 'repository shown');
    assert.ok(html.includes('repo_readme_get'), 'developer tool id in detail');
    assert.ok(html.includes('coro-9'), 'account shown');
    assert.ok(html.includes('authenticated connector'), 'authenticated provenance stated');
    assert.ok(html.includes('Allowed once'), 'approval result shown');
    assert.ok(html.includes('github.com/coro-9/devcheckpoint-cli'), 'validated source link rendered');
    assert.ok(html.includes('pm-activity-detail'), 'detail block rendered');
  });

  it('undetailed receipts still render bucketed humanized steps — no fabricated detail', () => {
    const detail: PersonalDetail = {
      ...DETAIL,
      state: 'standby',
      turns: [
        {
          id: 't1', botId: 'b1', userMessageId: 'm1', source: 'chat', taskId: null,
          status: 'completed', startedAt: 'x', finishedAt: 'y', progress: [],
          toolReceipts: [{ turnId: 't1', kind: 'generic', title: 'read_page', state: 'completed', at: 'x' }],
          pendingApproval: null, providerId: 'codex', providerSessionId: 's1', providerRunId: 't1', error: null,
        },
      ],
      messages: [
        { id: 'm1', botId: 'b1', role: 'user', text: 'read', at: 'x', turnId: null },
        { id: 'm2', botId: 'b1', role: 'assistant', text: 'answer', at: 'y', turnId: 't1' },
      ],
    };
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail })} />,
    );
    assert.ok(html.includes('Read a source'), 'humanized placeholder for undetailed receipts');
    assert.ok(!html.includes('pm-activity-detail'), 'no fabricated evidence block');
    assert.ok(!html.includes('read_page'), 'raw id stays hidden');
  });

  it('a github README receipt is classified under GitHub, not generic reads', () => {
    const detail: PersonalDetail = {
      ...DETAIL,
      state: 'standby',
      turns: [
        {
          id: 't1', botId: 'b1', userMessageId: 'm1', source: 'chat', taskId: null,
          status: 'completed', startedAt: 'x', finishedAt: 'y', progress: [],
          toolReceipts: [{ turnId: 't1', kind: 'capability', title: 'GitHub · coro-9/x · README.md', state: 'completed', at: 'x' }],
          pendingApproval: null, providerId: 'muse', providerSessionId: 's1', providerRunId: 't1', error: null,
        },
      ],
      messages: [
        { id: 'm1', botId: 'b1', role: 'user', text: 'r', at: 'x', turnId: null },
        { id: 'm2', botId: 'b1', role: 'assistant', text: 'a', at: 'y', turnId: 't1' },
      ],
    };
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail })} />,
    );
    assert.ok(html.includes('GitHub check'), 'github bucket label used');
    assert.ok(!html.includes('Read a source'), 'README.md no longer steals the github bucket');
    assert.ok(html.includes('Checked GitHub'), 'summary names the github activity');
  });

  it('a web-search receipt whose query says "report" is not labelled GitHub', () => {
    const detail: PersonalDetail = {
      ...DETAIL,
      state: 'standby',
      turns: [
        {
          id: 't1', botId: 'b1', userMessageId: 'm1', source: 'chat', taskId: null,
          status: 'completed', startedAt: 'x', finishedAt: 'y', progress: [],
          toolReceipts: [
            {
              turnId: 't1', kind: 'capability',
              title: 'Web search · "RTX 5080 laptop GPU release date and report top source" · 10 results',
              state: 'completed', at: 'x',
              detail: { connector: 'Web', tool: 'web_search', action: 'Search the public web', approval: 'Allowed once' },
            },
          ],
          pendingApproval: null, providerId: 'muse', providerSessionId: 's1', providerRunId: 't1', error: null,
        },
      ],
      messages: [
        { id: 'm1', botId: 'b1', role: 'user', text: 'search', at: 'x', turnId: null },
        { id: 'm2', botId: 'b1', role: 'assistant', text: 'answer', at: 'y', turnId: 't1' },
      ],
    };
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail })} />,
    );
    assert.ok(html.includes('Searched the web'), 'structured detail beats free-text "report"');
    assert.ok(!html.includes('Checked GitHub'), 'query text cannot steal the bucket label');
  });

  it('finished turns collapse receipts into one expandable summary line', () => {
    const detail: PersonalDetail = {
      ...DETAIL,
      state: 'standby',
      turns: [
        {
          id: 't1', botId: 'b1', userMessageId: 'm1', source: 'chat', taskId: null,
          status: 'completed', startedAt: 'x', finishedAt: 'y',
          progress: [],
          toolReceipts: [{ turnId: 't1', kind: 'generic', title: 'web_search', state: 'completed', at: 'x' }],
          pendingApproval: null, providerId: 'codex', providerSessionId: 's1', providerRunId: 't1', error: null,
        },
      ],
      messages: [
        { id: 'm1', botId: 'b1', role: 'user', text: 'research', at: 'x', turnId: null },
        { id: 'm2', botId: 'b1', role: 'assistant', text: 'answer with sources', at: 'y', turnId: 't1' },
      ],
    };
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail })} />,
    );
    assert.ok(html.includes('pm-activity-done'), 'collapsed summary for finished turn');
    assert.ok(html.includes('1 step'), 'truthful step count');
    assert.ok(!html.includes('pm-activity-live'), 'no live animation after settle');
  });

  it('live delta streams into the active assistant bubble', () => {
    const detail: PersonalDetail = {
      ...DETAIL,
      state: 'working',
      turns: [
        {
          id: 't1', botId: 'b1', userMessageId: 'm1', source: 'chat', taskId: null,
          status: 'running', startedAt: 'x', finishedAt: null, progress: [], toolReceipts: [],
          pendingApproval: null, providerId: 'codex', providerSessionId: 's1', providerRunId: 't1', error: null,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail, deltas: { t1: 'streaming text…' } })} />,
    );
    assert.ok(html.includes('streaming text'));
  });

  it('tasks drawer badge shows enabled count on the header button', () => {
    const detail: PersonalDetail = {
      ...DETAIL,
      tasks: [
        { id: 'k1', botId: 'b1', prompt: 'check', type: 'daily', schedule: { kind: 'daily', hhmm: '09:00' }, enabled: true, lastRun: null, nextRun: 'n', lastResult: null, status: 'idle', activeRunToken: null, runCount: 0, watchMtimeMs: null, watchMissing: false, createdAt: 'x', updatedAt: 'x' },
      ],
    };
    const html = renderToStaticMarkup(
      <PersonalPage state={state({ list: { selectedBotId: 'b1', bots: [BOT_ROW] }, detail })} />,
    );
    assert.ok(html.includes('Tasks'));
    assert.ok(html.includes('(1)'));
  });
});

describe('one contextual MuxBot sidebar + canonical face layer (source contracts)', () => {
  const scene = readFileSync('apps/desktop/src/renderer/muxbot.tsx', 'utf8');
  const kit = readFileSync('apps/desktop/src/renderer/muxbot/approved-v2/character-v2.mjs', 'utf8');
  const css = readFileSync('apps/desktop/src/renderer/muxbot/approved-v2/character-v2.css', 'utf8');
  const studioScene = readFileSync('apps/desktop/src/renderer/muxbot/scene.tsx', 'utf8');
  const adapter = readFileSync('apps/desktop/src/renderer/muxbot/companion-adapter.ts', 'utf8');

  it('the scene owns exactly one sidebar host and hands it to the active mode only', () => {
    assert.equal(scene.match(/className="muxbot-rail-projects"/g)?.length, 1, 'one sidebar host');
    assert.ok(/<PersonalPage state=\{personal\} navSlot=\{view === 'personal' \? navSlot : null\}/.test(scene), 'Personal gets the host only while active');
    assert.ok(/navSlot=\{view === 'studio' \? navSlot : null\}/.test(scene), 'Studio gets the host only while active');
  });

  it('face expressions are an overlay on the approved art — master drawing untouched', () => {
    assert.ok(kit.includes('decorateFace(doc,svg,id)'), 'expression layer mounted per instance');
    for (const g of ['glyph-success', 'glyph-failure', 'glyph-heart', 'glyph-question', 'eye-look']) {
      assert.ok(kit.includes(g.replace('glyph-', '')) || kit.includes(g), `${g} present`);
      assert.ok(css.includes(g), `${g} styled`);
    }
    assert.ok(kit.includes('FEEDBACK_MS') && kit.includes('clearTimeout(flashTimer)'), 'feedback is brief and cleaned up');
    assert.ok(/prefers-reduced-motion:reduce\)\{\.mxc-v2 \*/.test(css), 'reduced motion strips all character animation');
    assert.ok(css.includes('.face-glyph .glyph{animation-play-state:running!important}'), 'glyph shows even on motion-off seats');
  });

  it('Studio face glyphs are event/status-derived only — never synthesized for liveliness', () => {
    // The replay pass (§E3) legitimately surfaces glyphs on the canonical
    // Studio character, but ONLY from recorded truth: '?' while a real
    // waiting-approval invocation is in frame, ✓/× keyed to the cursor
    // event. Nothing may be invented for liveliness.
    assert.ok(
      adapter.includes("inv?.status === 'waiting-approval' ? { attention: true } : {}"),
      'attention is raised ONLY from a real waiting-approval status',
    );
    assert.ok(
      adapter.includes('opts.feedback !== undefined ? { feedback: opts.feedback } : {}'),
      'feedback forwards only an explicit caller signal',
    );
    assert.ok(studioScene.includes('signals?.get(bot.id)'), 'scene reads the replay signal map by bot id');
    assert.ok(!/attention=|feedback=/.test(studioScene), 'no direct glyph props in scene markup');
    const workspace = readFileSync('apps/desktop/src/renderer/muxbot/workspace.tsx', 'utf8');
    assert.ok(workspace.includes('replaySignalsAt(') && workspace.includes('signals={replaySignals}'), 'signals come from replaySignalsAt at the cursor');
  });
});

describe('telegram shared-mode card (source contracts)', () => {
  const page = readFileSync('apps/desktop/src/renderer/personal/page.tsx', 'utf8');
  const en = readFileSync('apps/desktop/src/renderer/locales/en.ts', 'utf8');
  const ar = readFileSync('apps/desktop/src/renderer/locales/ar.ts', 'utf8');

  it('Telegram gets a dedicated branded card; WhatsApp is dormant and hidden', () => {
    assert.ok(page.includes('telegramCard(view.channels.telegram)'), 'dedicated telegram card rendered');
    assert.ok(!page.includes('channelCard('), 'generic credential card removed entirely');
    assert.ok(!page.includes('view.channels.whatsapp)'), 'WhatsApp card not rendered in Mobile Access');
    assert.ok(!page.includes('waForm'), 'WhatsApp credential form state removed');
    assert.ok(page.includes('function TelegramMark'), 'official mark component exists');
  });

  it('customer path: BotFather token → pairing link → desktop confirm; dormant shared path never advertised', () => {
    // Oct-27 local-bot design: Connect submits the customer-owned BotFather token
    // through channelConnect; entry is masked and cleared on submit.
    assert.ok(page.includes('channelConnect({channel:\'telegram\',token})'), 'Connect submits the BotFather token through channelConnect');
    assert.ok(page.includes('type="password"'), 'token entry masked');
    assert.ok(page.includes("setTgToken('')"), 'token cleared on submit');
    // Pairing = minted deep link plus an explicit desktop account confirm.
    assert.ok(page.includes('channelDeepLink({channel:\'telegram\'})'), 'pairing link wired');
    assert.ok(page.includes('channelPairConfirm({channel:\'telegram\'})'), 'desktop owner confirmation required');
    assert.ok(page.includes('channelLinkCancel'), 'cancel wired');
    assert.ok(page.includes('channelOpenChat({channel:\'telegram\'})'), 'Open bot chat wired');
    // Honest data-path notes stay visible to the customer.
    assert.ok(page.includes('not end-to-end encrypted'), 'Telegram cloud note rendered');
    assert.ok(page.includes('one MuxCode installation'), 'single-install guidance rendered');
    // The dormant shared-relay surface is never wired to the product card.
    assert.ok(!page.includes('channelLinkBegin'), 'shared relay entry point not wired to the card');
    assert.ok(!page.includes('channelLinkConfirm'), 'no legacy manual confirm step in the card');
    // Mobile Access is the TOP nav/drawer label; no repeated section heading inside
    assert.ok(page.includes('>Mobile Access<'), 'top nav button labeled Mobile Access');
    assert.ok(page.includes('MuxBot · Mobile Access'), 'drawer titled Mobile Access');
    assert.ok(!page.includes('t.pmMobileAccess'), 'no repeated Mobile Access section heading inside');
  });

  it('clean chat: receipts collapse into details; Eco switch exists for every brain; stale grants stay uncheckable', () => {
    assert.ok(page.includes('<details'), 'receipts render as expandable details');
    assert.ok(page.includes('id="pm-manage-eco"'), 'Eco toggle rendered in Manage');
    assert.ok(page.includes('per-bot switch can only ever narrow'), 'Eco toggle documents the global-gate relationship');
    assert.ok(page.includes('patch.useEco = useEco'), 'Eco flag persisted verbatim — never force-false for provider engines');
    assert.ok(page.includes('!c.connected && !on'), 'stale grant stays uncheckable');
    assert.ok(page.includes('needs-attention'), 'truthful connector status label');
    // Connected Apps: sectioned groups, reconnect action for dead grants,
    // transient failures labeled recoverable, local tools never "Connected".
    assert.ok(page.includes('Apps & accounts') && page.includes('Local tools'), 'connector groups split cloud/local');
    assert.ok(page.includes('pm-conn-action') && page.includes('Reconnect'), 'reconnect action rendered for dead grants');
    assert.ok(page.includes('Connection issue — retrying'), 'transient probe failure labeled recoverable');
    assert.ok(page.includes('Not installed'), 'local tools labeled installed-state not account-state');
  });

  it('polish: truthful stopping state, streaming-aware scroll, jump-to-latest, capability-aware suggestions', () => {
    assert.ok(page.includes("stopping: 'Stopping'"), 'stopping bot state labeled');
    assert.ok(page.includes("state === 'stopping'"), 'stopping keeps controls busy');
    assert.ok(page.includes('nearBottomRef'), 'scroll follows only near the bottom');
    assert.ok(page.includes('pm-jump'), 'jump-to-latest control exists');
    assert.ok(page.includes('pm-suggest'), 'empty-state suggestions exist');
    assert.ok(page.includes('What can you do?'), 'capability-list suggestion prefills');
    const css = readFileSync('apps/desktop/src/renderer/personal/personal.css', 'utf8');
    assert.ok(css.includes('.pm-jump') && css.includes('.pm-suggest-chip'), 'jump + suggest styled');
  });

  it('EN + AR strings exist for every card state (desc/waiting/almost/failed/connected)', () => {
    for (const k of ['pmMobileAccess', 'pmTgDesc', 'pmTgConnect', 'pmTgConnecting', 'pmTgWaitingApproval', 'pmTgWaitingHint', 'pmTgAlmost', 'pmTgConnectedAs', 'pmTgConnectFailed', 'pmTgOpenTelegram', 'pmTgTryAgain', 'pmTgAdvanced']) {
      assert.ok(en.includes(`${k}:`), `en missing ${k}`);
      assert.ok(ar.includes(`${k}:`), `ar missing ${k}`);
    }
  });
});
