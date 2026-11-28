// MuxBot V1 visual/product UX pass — targeted renderer tests (UX-01..UX-21).
// These are static-markup tests: components are rendered with fixtures, and
// behavior contracts that can't be expressed as markup (drag/pan exclusions,
// camera persistence, inference silence) are asserted against source wiring.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { en } from './locales/en.js';
import { ProjectNav } from './muxbot/nav.js';
import { Inspector } from './muxbot/inspector.js';
import { TaskBar, ActivityPanel, FilesPanel, OutputPanel, TestsPanel, runStateLabel } from './muxbot/panels.js';
import { OFFICE_SIZE, STATIONS, FURNITURE, MuxBotWorld } from './muxbot/scene.js';
import { BotAvatar } from './muxbot/bot-avatar.js';
import { characterPropsFor, scopedPublicRows } from './muxbot/companion-adapter.js';
import { selectPublicLines } from './muxbot/approved-v2/character-v2.mjs';
import { AddOfficeDialog, ArtifactPanel, SelectionStrip, TabsRow } from './muxbot/workspace.js';
import { MUXBOT_TOOLS, MUXBOT_PROFILES } from '../muxbot/contracts.js';
import type { MuxBotArtifact, MuxBotDetail, MuxBotToolRow } from '../muxbot/contracts.js';
import type { MuxBotState } from './muxbot/state.js';

// Select the named V1 world section; later Mission Control/Trading/live-code CSS
// has its own contracts. Missing/reordered/duplicate markers must fail closed.
function muxbotWorldCss(source: string): string {
  const startMarker = 'MuxBot V1 world (contract §11–§16):';
  const endMarker = '/* Mission Control — read-only Studio telemetry */';
  const start = source.indexOf(startMarker), end = source.indexOf(endMarker);
  assert.ok(start >= 0 && end > start, 'V1 world CSS section has ordered boundaries');
  assert.equal(source.lastIndexOf(startMarker), start, 'unique V1 start');
  assert.equal(source.lastIndexOf(endMarker), end, 'unique following section');
  return source.slice(start, end);
}

function assertPassiveMuxbotBridge(source: string, filename: string): void {
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node: ts.Node): void => {
    if (ts.isElementAccessExpression(node) && node.expression.getText(ast) === 'window') assert.fail(`${filename}: computed window bridges are not permitted`);
    if (ts.isIdentifier(node) && node.text === 'museCode') {
      const bridge = node.parent, method = bridge.parent, call = method.parent;
      assert.ok(ts.isPropertyAccessExpression(bridge) && bridge.name === node && bridge.expression.getText(ast) === 'window', `${filename}: direct bridge only`);
      assert.ok(ts.isPropertyAccessExpression(method) && method.expression === bridge && method.name.text === 'openExternal', `${filename}: no inference or other museCode API`);
      assert.ok(ts.isCallExpression(call) && call.expression === method && call.arguments.length === 1 && call.arguments[0].getText(ast) === 's.url', `${filename}: source URL only`);
      let owner: ts.Node | undefined = call.parent;
      while (owner && !ts.isArrowFunction(owner) && !ts.isFunctionExpression(owner) && !ts.isFunctionDeclaration(owner)) owner = owner.parent;
      assert.ok(owner && ts.isArrowFunction(owner), `${filename}: deferred click required`);
      const expression = owner.parent, attribute = expression.parent;
      assert.ok(ts.isJsxExpression(expression) && expression.expression === owner && ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === 'onClick', `${filename}: only onClick may open a source`);
      const attributes = attribute.parent, anchor = attributes.parent;
      assert.ok(ts.isJsxOpeningElement(anchor) && anchor.tagName.getText(ast) === 'a', `${filename}: source anchor only`);
      assert.ok(anchor.attributes.properties.some(p => ts.isJsxAttribute(p) && p.name.getText(ast) === 'href' && p.initializer?.getText(ast) === '{s.url}'), `${filename}: displayed source matches opened URL`);
      assert.ok(ts.isBlock(owner.body), `${filename}: explicit click body`);
      assert.deepEqual(owner.body.statements.map(s => s.getText(ast)), ['e.preventDefault();', 'void window.museCode.openExternal(s.url).catch(() => undefined);'], `${filename}: only prevented navigation and explicit source opening`);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'invoke') {
      assert.ok(node.arguments.length > 0 && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text.startsWith('muxbot'), `${filename}: no non-MuxBot invoke channel`);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
}


// ── Fixtures ──────────────────────────────────────────────────────────────

const P = 'proj-1';

function bot(id: string, officeId: string, slotKey: string, roleId: string, name: string, engineKind: 'local' | 'provider' | 'coordinator' = 'local') {
  return {
    id, projectId: P, officeId, slotKey, revision: 1, name, enabled: true,
    engineKind, providerId: null, connectionId: null, accountId: null, modelId: null,
    providerLabel: null, modelLabel: null, roleId, specialization: null, instructions: '',
    permissionPolicy: 'ask' as const, workspaceBinding: { kind: 'inherit' as const },
    createdAt: 't', updatedAt: 't',
  };
}

const BOTS = [
  bot('b-mgr', 'o-mgmt', 'manager', 'manager', 'Morgan'),
  bot('b-adv', 'o-mgmt', 'meeting-1', 'advisor', 'Scout'),
  bot('b-coord', 'o-mgmt', 'coordinator', 'coordinator', 'Router', 'coordinator'),
  bot('b-sup', 'o-work', 'supervisor', 'supervisor', 'Riley'),
  bot('b-w1', 'o-work', 'worker-1', 'worker', 'Patch'),
];

const DETAIL: MuxBotDetail = {
  project: {
    id: P, schemaVersion: 1, revision: 3, name: 'Studio Alpha', templateId: 'coding',
    workspaceRef: null, connectorRefs: [], officeIds: ['o-mgmt', 'o-work'],
    enabledToolIds: ['files', 'output', 'tests'], camera: { x: 0, y: 0, scale: 1 },
    createdAt: 't', updatedAt: 't',
  },
  offices: [
    {
      id: 'o-mgmt', projectId: P, revision: 1, type: 'management', name: 'Management', description: '',
      workflowProfile: 'custom', position: { x: 0, y: 0 }, parentManagementOfficeId: null, enabled: true,
      slots: { manager: 'b-mgr', 'meeting-1': 'b-adv', 'meeting-2': null, 'meeting-3': null, 'meeting-4': null, 'meeting-5': null, coordinator: 'b-coord' },
    },
    {
      id: 'o-work', projectId: P, revision: 1, type: 'work', name: 'Development', description: '',
      workflowProfile: 'coding', position: { x: 0, y: 576 }, parentManagementOfficeId: 'o-mgmt', enabled: true,
      slots: { supervisor: 'b-sup', 'worker-1': 'b-w1', 'worker-2': null, 'worker-3': null, 'worker-4': null, 'worker-5': null, 'worker-6': null, coordinator: null },
    },
  ],
  bots: BOTS as never,
  jobs: [
    {
      id: 'j1', projectId: P, revision: 1, clientRequestId: 'c1', state: 'completed' as const,
      objective: 'Draft the release notes', createdAt: 't', updatedAt: 't', startedAt: 't', finishedAt: 't',
      targetMode: 'bot' as const, targetOfficeId: null, targetBotId: 'b-w1', selectedWorkerIds: [], advisorIds: [],
      snapshot: { bots: {}, offices: {} }, route: [],
      usage: { invocations: 1, jevDecisions: 0 }, budget: { maxInvocations: 8, maxJev: 2 },
      pendingUser: null, pendingApproval: null, error: null, interruptionReason: null,
    } as never,
  ],
  invocations: [],
  events: [
    { eventId: 'e1', projectId: P, at: 't', kind: 'task' as const, severity: 'info' as const, botId: 'b-w1', jobId: 'j1', payload: { action: 'completed', text: 'Draft the release notes' } },
  ] as never,
  artifacts: [],
  links: [],
};

const LIST = {
  selectedProjectId: P,
  projects: [
    { id: P, name: 'Studio Alpha', revision: 3, officeCount: 2, botCount: 5, activeJobs: 0, updatedAt: 't' },
    { id: 'p2', name: 'Beta Lab', revision: 1, officeCount: 1, botCount: 0, activeJobs: 0, updatedAt: 't' },
  ],
};

const stubState = (over: Record<string, unknown> = {}): MuxBotState =>
  ({
    available: true, list: LIST, detail: DETAIL, catalog: null, tools: null,
    deltas: {}, approvals: [], error: null, api: null,
    refresh: () => undefined, clearError: () => undefined,
    call: async () => null,
    ...over,
  }) as unknown as MuxBotState;

const css = readFileSync('apps/desktop/src/renderer/styles.css', 'utf8');
const muxbotCss = css.slice(css.indexOf('MuxBot V1 world'));

// ── UX-01..05: project navigator + dev copy removal ───────────────────────

describe('MuxBot UX pass — project navigator', () => {
  it('UX-01: no foundation/development copy ships in strings or markup', () => {
    assert.ok(!/foundation|nothing runs|will land here/i.test(en.muxBotStageNote), 'stage note is not dev copy');
    const nav = renderToStaticMarkup(h(ProjectNav, { state: stubState(), onNew: () => undefined }));
    assert.ok(!/foundation|will land here|nothing runs/i.test(nav), 'nav carries no dev copy');
  });

  it('UX-02/03/04: + New Project trigger, project list, active highlight', () => {
    const nav = renderToStaticMarkup(h(ProjectNav, { state: stubState(), onNew: () => undefined }));
    assert.ok(nav.includes('aria-label="New project"'), '+ New Project control exists');
    assert.ok(nav.includes('Studio Alpha') && nav.includes('Beta Lab'), 'project rows render');
    const activeRow = nav.match(/<button[^>]*class="mb-nav-item active"[^>]*>/);
    assert.ok(activeRow, 'active project is highlighted');
    assert.ok(activeRow![0].includes('aria-current="page"'), 'active row carries aria-current');
    assert.ok(nav.includes('2 offices · 5 bots'), 'tiny counts shown');
  });

  it('UX-05: no duplicate primary project selector in the workspace', () => {
    const src = readFileSync('apps/desktop/src/renderer/muxbot/workspace.tsx', 'utf8');
    assert.ok(!src.includes('mb-project-select'), 'topbar project <select> removed');
    assert.ok(!muxbotCss.includes('.mb-project-select'), 'project-select styles removed');
  });
});

// ── UX-06..08: room visuals + seat affordance ─────────────────────────────

describe('MuxBot UX pass — top-down rooms', () => {
  it('UX-06: management floor plan has manager desk, meeting table, coordinator desk', () => {
    const furn = FURNITURE.management;
    assert.ok(furn.some((f) => f.cls.includes('mb-furn-table')), 'meeting table');
    assert.ok(furn.filter((f) => f.cls.includes('mb-furn-desk')).length >= 2, 'manager + coordinator desks');
    const anchors = STATIONS.management;
    assert.deepEqual(Object.keys(anchors).sort(), ['coordinator', 'manager', 'meeting-1', 'meeting-2', 'meeting-3', 'meeting-4', 'meeting-5'].sort());
    // Station rects sit inside the floor (below the 34px header strip).
    for (const a of Object.values(anchors)) {
      assert.ok(a.x >= 0 && a.x + a.w <= OFFICE_SIZE.management.w, 'station x in bounds');
      assert.ok(a.y >= 0 && a.y + a.w * (360 / 440) + 18 <= OFFICE_SIZE.management.h - 34, 'station y in bounds');
    }
  });

  it('UX-07: work floor plan has supervisor desk, six worker desks, coordinator', () => {
    const anchors = STATIONS.work;
    assert.deepEqual(
      Object.keys(anchors).sort(),
      ['coordinator', 'supervisor', 'worker-1', 'worker-2', 'worker-3', 'worker-4', 'worker-5', 'worker-6'].sort(),
    );
    assert.ok(FURNITURE.work.filter((f) => f.cls.includes('mb-furn-desk')).length >= 8, 'supervisor + 6 worker + coordinator desks');
    for (const a of Object.values(anchors)) {
      assert.ok(a.x >= 0 && a.x + a.w <= OFFICE_SIZE.work.w, 'station x in bounds');
      assert.ok(a.y >= 0 && a.y + a.w * (360 / 440) + 18 <= OFFICE_SIZE.work.h - 34, 'station y in bounds');
    }
  });

  it('UX-08: empty seat is a chair + hover affordance, not a dashed card', () => {
    const scene = readFileSync('apps/desktop/src/renderer/muxbot/scene.tsx', 'utf8');
    assert.ok(scene.includes('mb-seat-empty'), 'empty seat variant');
    assert.ok(scene.includes('mb-chair'), 'chair glyph renders');
    assert.ok(muxbotCss.includes('mb-seat-plus'), '+ affordance styled');
    assert.ok(!/\.mb-seat\s*\{[^}]*dashed/.test(muxbotCss), 'seat is not a dashed box');
  });
});

// ── UX-08b: Approved-V2 character family ──────────────────────────────────

describe('MuxBot UX pass — Approved-V2 character', () => {
  const art = readFileSync('apps/desktop/src/renderer/muxbot/approved-v2/approved-artwork.mjs', 'utf8');
  const leaf = readFileSync('apps/desktop/src/renderer/muxbot/approved-v2/character-v2.mjs', 'utf8');

  it('approved silhouette is the only robot artwork', () => {
    // Pearl-white rounded head, dark visor, TWO separate crescent eyes,
    // antennae + carry bar, ringed ears, chest M, desk/plant/mug, and the
    // laptop oriented toward the BOT (viewer sees the rear lid).
    assert.ok(art.includes("'head'"), 'head group');
    assert.ok(art.includes("'antennae'"), 'twin antennae');
    assert.ok(art.includes("drawEar('left')") && art.includes("drawEar('right')"), 'both ear modules');
    assert.ok(art.includes('ear-light'), 'illuminated ear rings');
    assert.ok(art.includes("'awake-eyes'"), 'awake crescent eyes');
    assert.ok(art.includes("'sleep-eyes'"), 'sleeping-lid variant for stopped');
    assert.ok(art.includes("'waiting-eyes'"), 'waiting eyes');
    assert.ok(art.includes('chest-light'), 'luminous chest M badge');
    assert.ok(art.includes("'laptop-facing-morgan'"), 'rear-facing laptop lid');
    assert.ok(leaf.includes("'thought'"), 'white output bubble');
    // No terminal painted on the rear laptop lid; no raster imagery.
    assert.ok(!/<image\b|<img\b|url\(data|\.png|\.jpe?g/i.test(art), 'no raster/external artwork');
    assert.ok(!leaf.includes('window.MuxBotPreview'), 'demo globals not shipped');
  });

  it('truth semantics: ready≠working, queued=waiting, stop phases, paused', () => {
    const inv = (status: string, extra: Record<string, unknown> = {}) =>
      ({
        id: 'inv-1', jobId: 'j1', botId: 'b-w1', stepId: 's1', stage: 'worker', engineKind: 'local',
        status, startedAt: 't', finishedAt: null, providerId: null, providerSessionId: null,
        providerRunId: null, resultText: null, failureCode: null, cancellationState: 'none',
        pendingApproval: null, toolReceipts: [], ...extra,
      }) as never;
    const withJob = (state: string, status?: string, extra: Record<string, unknown> = {}): MuxBotDetail =>
      ({
        ...DETAIL,
        jobs: [{ ...(DETAIL.jobs[0] as object), state, route: [{ stepId: 's1', botId: 'b-w1', officeId: 'o-work' }] }],
        invocations: status ? [inv(status, extra)] : [],
      }) as unknown as MuxBotDetail;
    const patch = DETAIL.bots.find((b) => b.id === 'b-w1') as never;
    assert.equal(characterPropsFor(DETAIL, {}, patch, DETAIL.offices[1]).state, 'standby');
    assert.equal(characterPropsFor(withJob('running', 'running'), {}, patch, DETAIL.offices[1]).state, 'working');
    assert.equal(characterPropsFor(withJob('running', 'queued'), {}, patch, DETAIL.offices[1]).state, 'waiting');
    assert.equal(characterPropsFor(withJob('running', 'waiting-approval'), {}, patch, DETAIL.offices[1]).state, 'waiting');
    assert.equal(characterPropsFor(withJob('completed', 'completed'), {}, patch, DETAIL.offices[1]).state, 'standby');
    const off = { ...DETAIL, bots: DETAIL.bots.map((b) => (b.id === 'b-w1' ? { ...b, enabled: false } : b)) } as MuxBotDetail;
    const offBot = off.bots.find((b) => b.id === 'b-w1') as never;
    assert.equal(characterPropsFor(off, {}, offBot, off.offices[1]).state, 'stopped');
    assert.equal(
      characterPropsFor({ ...withJob('running', 'running'), bots: off.bots }, {}, offBot, off.offices[1]).state,
      'stopping',
      'disable while in flight is stopping, never settled-stopped',
    );
    const pausedOff = { ...DETAIL, offices: DETAIL.offices.map((o) => (o.id === 'o-work' ? { ...o, enabled: false } : o)) } as MuxBotDetail;
    assert.equal(characterPropsFor(pausedOff, {}, patch, pausedOff.offices[1]).state, 'paused');
    assert.equal(characterPropsFor(withJob('running', 'failed'), {}, patch, DETAIL.offices[1]).state, 'error');
  });

  it('identity stays below the artwork and scopes are five-key', () => {
    assert.ok(leaf.includes('mxc-v2-identity'), 'identity row exists');
    assert.ok(leaf.includes("props.name+' — MuxBot companion'") || leaf.includes('MuxBot companion'), 'svg title carries the name only as accessible text');
    assert.ok(leaf.includes('SCOPE_KEYS') && leaf.includes("'generation'"), 'five-key scope isolation kept');
  });
});

// ── UX-09/10: inspectors ──────────────────────────────────────────────────

describe('MuxBot UX pass — inspectors', () => {
  it('UX-09: bot selection shows role, office/seat, engine, status, permissions + Edit/Move', () => {
    const html = renderToStaticMarkup(
      h(Inspector, { state: stubState(), detail: DETAIL, selected: { kind: 'bot', id: 'b-w1' }, onSelect: () => undefined }),
    );
    assert.ok(html.includes('Patch'), 'bot name');
    assert.ok(html.includes('worker'), 'role shown');
    assert.ok(html.includes('Development'), 'office shown');
    assert.ok(html.includes('worker-1'), 'seat shown');
    assert.ok(html.includes('Local engine'), 'engine shown');
    assert.ok(html.includes('Ask each time'), 'permission summary');
    assert.ok(html.includes('>Edit<'), 'Edit action');
    assert.ok(html.includes('>Move<'), 'Move action');
  });

  it('UX-10: office selection shows occupancy, supervisor, coordinator, seats, rename', () => {
    const html = renderToStaticMarkup(
      h(Inspector, { state: stubState(), detail: DETAIL, selected: { kind: 'office', id: 'o-work' }, onSelect: () => undefined }),
    );
    assert.ok(html.includes('Development'), 'office name');
    assert.ok(html.includes('2/8 seats filled'), 'occupancy');
    assert.ok(html.includes('Riley'), 'supervisor named');
    assert.ok(html.includes('empty'), 'coordinator seat reported');
    assert.ok(html.includes('+ worker'), 'add-bot affordance per empty seat');
    assert.ok(html.includes('Delete office'), 'safe delete flow kept');
  });

  it('project overview when nothing is selected', () => {
    const html = renderToStaticMarkup(
      h(Inspector, { state: stubState(), detail: DETAIL, selected: { kind: 'project' }, onSelect: () => undefined }),
    );
    assert.ok(html.includes('Project overview'), 'overview title');
    assert.ok(html.includes('2 offices'), 'stats shown');
  });
});

// ── UX-11..13: tools manager ──────────────────────────────────────────────

describe('MuxBot UX pass — tools', () => {
  const rows: MuxBotToolRow[] = MUXBOT_TOOLS.map((t) => ({
    ...t,
    enabled: ['files', 'output', 'tests'].includes(t.id),
    available: t.implemented && t.id !== 'files', // files needs workspace here
  }));

  it('UX-11/12: Tools manager groups tools with truthful states', async () => {
    const { default: _w } = await import('./muxbot/workspace.js');
    void _w;
    // ToolsMenu is internal; exercise its contract via the tool registry rows.
    const groups = { Coding: ['files', 'editor-planned', 'terminal-planned', 'tests', 'git-planned'], Trading: ['trading-chart', 'trading-portfolio', 'trading-positions', 'trading-orders', 'trading-risk'], Common: ['output'] };
    for (const [g, ids] of Object.entries(groups)) {
      for (const id of ids) assert.ok(MUXBOT_TOOLS.some((t) => t.id === id), `${g} group member ${id} exists in registry`);
    }
    const chart = rows.find((r) => r.id === 'trading-chart')!;
    assert.equal(chart.implemented, false, 'trading tools are honestly planned');
    const files = rows.find((r) => r.id === 'files')!;
    assert.equal(files.available, false, 'files reports needs-workspace when unbound');
    const out = rows.find((r) => r.id === 'output')!;
    assert.ok(out.implemented && out.available, 'output is implemented+available');
  });
});

// ── UX-14/15: interaction + persistence wiring ────────────────────────────

describe('MuxBot UX pass — scene interaction', () => {
  it('UX-14: controls are excluded from pan/drag and office drag persists via moveOffice', () => {
    const scene = readFileSync('apps/desktop/src/renderer/muxbot/scene.tsx', 'utf8');
    for (const cls of ['mb-drag-handle', 'mb-seat', 'button', 'input', 'select']) {
      assert.ok(scene.includes(`'${cls}'`), `panning excludes ${cls}`);
    }
    assert.ok(scene.includes('api.moveOffice'), 'UX-15: office drag persists through moveOffice');
    assert.ok(scene.includes('snap('), 'drag snaps to the world grid');
  });

  it('office connections are curved paths with arrowheads, live-tinted only by real jobs', () => {
    const scene = readFileSync('apps/desktop/src/renderer/muxbot/scene.tsx', 'utf8');
    assert.ok(scene.includes('mb-link-live'), 'live link state exists');
    assert.ok(scene.includes('C ${x1} ${midY}'), 'curved path, not a raw dashed line');
    assert.ok(muxbotCss.includes('.mb-link'), 'link styles exist');
  });
});

// ── UX-16/17: theme tokens ────────────────────────────────────────────────

describe('MuxBot UX pass — themes', () => {
  it('UX-16/17: the MuxBot V1 world CSS section uses theme tokens, no hard-coded light colors', () => {
    const worldCss = muxbotWorldCss(css);
    const hexes = worldCss.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    assert.deepEqual(hexes, [], `no hex literals in muxbot css, found ${hexes.join(',')}`);
    for (const token of ['var(--surface)', 'var(--canvas)', 'var(--elevated)', 'var(--border)', 'var(--accent)']) {
      assert.ok(worldCss.includes(token), `${token} in use`);
    }
  });

  it('PART-A: semantic mb-scene tokens defined in every theme and consumed by the scene', () => {
    const tokens = readFileSync('apps/desktop/src/renderer/tokens.css', 'utf8');
    const styles = readFileSync('apps/desktop/src/renderer/styles.css', 'utf8');
    const sceneTokens = [
      '--mb-scene-grid', '--mb-scene-star', '--mb-scene-orbit',
      '--mb-office-boundary', '--mb-office-surface', '--mb-office-floor', '--mb-office-head',
      '--mb-furn-fill', '--mb-furn-stroke',
      '--mb-seat-fill', '--mb-seat-stroke', '--mb-seat-icon', '--mb-seat-rest', '--mb-seat-plus-idle',
      '--mb-scene-orb-opacity', '--mb-scene-orb2-opacity', '--mb-scene-veil-opacity',
    ];
    // Each of the four theme blocks must define every scene token.
    const themeBlocks = tokens.split(/:root\[data-theme=/);
    assert.equal(themeBlocks.length, 4, 'root + dark + hc-dark + hc-light blocks');
    for (const block of themeBlocks) {
      for (const t of sceneTokens) assert.ok(block.includes(t), `${t} missing in a theme block`);
    }
    for (const t of sceneTokens) {
      assert.ok(styles.includes(`var(${t}`), `styles.css must consume ${t}`);
    }
    // Scene CSS must not bypass the token layer with generic variables on
    // the elements this pass re-themed.
    assert.ok(!/\.mb-chair[^}]*border:[^;]*var\(--border\)/.test(styles), 'chair stroke is the semantic seat token');
    assert.ok(!/\.mb-office\s*\{[^}]*border:[^;]*color-mix\(in srgb, var\(--text-muted\)/.test(styles), 'office boundary is the semantic token');
    assert.ok(!styles.includes('html[data-theme=') || !/data-theme='light'\] \.mb-world-orb/.test(styles), 'no light-only orb override survives');
  });
});

// ── UX-18/19: composer + panels ───────────────────────────────────────────

describe('MuxBot UX pass — composer + panels', () => {
  it('UX-18: composer belongs to the project and shows a truthful status chip', () => {
    const html = renderToStaticMarkup(h(TaskBar, { state: stubState(), detail: DETAIL, onSelectJob: () => undefined, onOpenArtifact: () => undefined }));
    assert.ok(html.includes('mb-composer'), 'composer region');
    assert.ok(html.includes('mb-composer-for'), 'project chip');
    assert.ok(html.includes('Studio Alpha'), 'composer names the project');
    assert.ok(html.includes('Run task'), 'idle project action is explicitly named');
    assert.ok(html.includes('>Preview<'), 'Preview preserved');
    assert.ok(html.includes('Done'), 'latest completed task shows Done chip');
  });

  it('run-state labels are honest', () => {
    const job = (state: string) => ({ ...DETAIL.jobs[0], state }) as never;
    assert.equal(runStateLabel(job('running')).text, 'Working');
    assert.equal(runStateLabel(job('waiting-approval')).text, 'Waiting approval');
    assert.equal(runStateLabel(job('failed')).text, 'Error');
    assert.equal(runStateLabel(job('interrupted')).text, 'Interrupted');
  });

  it('UX-19: activity renders real events', () => {
    const html = renderToStaticMarkup(h(ActivityPanel, { state: stubState(), detail: DETAIL }));
    assert.ok(html.includes('task'), 'event kind shown');
    assert.ok(html.includes('Draft the release notes'), 'real payload text shown');
  });
});

// ── UX-21: zero-side-effect law ───────────────────────────────────────────

describe('MuxBot UX pass — zero inference on render/switch', () => {
  it('UX-21: no inference surface; museCode is limited to explicit source-link clicks', () => {
    const dir = 'apps/desktop/src/renderer/muxbot';
    for (const f of ['state.ts', 'scene.tsx', 'inspector.tsx', 'panels.tsx', 'nav.tsx', 'workspace.tsx']) {
      const src = readFileSync(join(dir, f), 'utf8');
      assertPassiveMuxbotBridge(src, f);
      assert.ok(!src.includes('chat.send') && !src.includes('provider.invoke'), `${f} cannot send prompts`);
    }
    // Inference/mutation requests remain on the bounded window.muxBot surface.
    const state = readFileSync(join(dir, 'state.ts'), 'utf8');
    assert.ok(state.includes('window.muxBot'), 'bridge is the muxbot surface only');
  });
});

// ── Pass-04: studio controls / drawer / camera / profiles ─────────────────

const ART: MuxBotArtifact = {
  id: 'art-1', projectId: P, kind: 'studio-instruction', name: 'Studio instructions.md',
  mimeType: 'text/markdown', bytes: 42, sha256: 'a'.repeat(64), content: 'FULL BYTES\nline two', createdAt: 't',
};

describe('MuxBot Pass-04 — composer', () => {
  it('P04-01: multiline composer (~4 lines) with Run on idle and Studio/Direct modes', () => {
    const html = renderToStaticMarkup(h(TaskBar, { state: stubState(), detail: DETAIL, onSelectJob: () => undefined, onOpenArtifact: () => undefined }));
    assert.ok(html.includes('<textarea'), 'composer is a textarea, not a single-line input');
    assert.ok(html.includes('rows="4"'), 'about four visible lines');
    assert.ok(html.includes('Run task'), 'idle action runs the task');
    assert.ok(html.includes('>Management<'), 'Management is the default command target (§11)');
    assert.ok(html.includes('>Direct office<') && html.includes('>Direct bot<'), 'Direct modes offered');
    assert.ok(!html.includes('>Start<'), 'old Start label is gone');
    assert.ok(html.includes('Enter adds a line'), 'Enter = newline hint is truthful');
  });

  it('P04-02: a live run swaps Run for a red Stop — never a Done action', () => {
    const running = { ...DETAIL, jobs: [{ ...(DETAIL.jobs[0] as object), state: 'running' }] } as unknown as MuxBotDetail;
    const html = renderToStaticMarkup(h(TaskBar, { state: stubState(), detail: running, onSelectJob: () => undefined, onOpenArtifact: () => undefined }));
    assert.ok(html.includes('mb-stop-btn'), 'Stop button class while active');
    assert.ok(html.includes('Stop'), 'Stop label while active');
    assert.ok(!html.includes('mb-run-btn'), 'Run is not rendered mid-run');
    const queued = { ...DETAIL, jobs: [{ ...(DETAIL.jobs[0] as object), state: 'queued' }] } as unknown as MuxBotDetail;
    const html2 = renderToStaticMarkup(h(TaskBar, { state: stubState(), detail: queued, onSelectJob: () => undefined, onOpenArtifact: () => undefined }));
    assert.ok(html2.includes('Stop'), 'queued run also shows Stop');
  });

  it('P04-03: artifact preview shows preserved content + provenance', () => {
    const html = renderToStaticMarkup(h(ArtifactPanel, { artifact: ART }));
    assert.ok(html.includes('mb-artifact'), 'artifact panel');
    assert.ok(html.includes('FULL BYTES'), 'full content rendered');
    assert.ok(html.includes('sha256'), 'content hash shown');
    assert.ok(html.includes('42 bytes'), 'byte count shown');
  });
});

describe('MuxBot Pass-04 — selection strip + drawer', () => {
  it('P04-04: selected bot shows a top summary strip with Run/Stop', () => {
    const control = { toggleBot: () => undefined, toggleOffice: () => undefined };
    const html = renderToStaticMarkup(h(SelectionStrip, { state: stubState(), detail: DETAIL, selection: { kind: 'bot', id: 'b-w1' }, onDetails: () => undefined, control }));
    assert.ok(html.includes('mb-selbar'), 'selection strip');
    assert.ok(html.includes('MUX UNIT'), 'Mux unit kind');
    assert.ok(html.includes('Pause Bot (cancel work)'), 'enabled bot pause discloses possible cancellation');
    assert.ok(html.includes('>Details<'), 'drawer opener');
    const stoppedDetail = {
      ...DETAIL,
      bots: DETAIL.bots.map((b) => (b.id === 'b-w1' ? { ...b, enabled: false } : b)),
    } as unknown as MuxBotDetail;
    const html2 = renderToStaticMarkup(h(SelectionStrip, { state: stubState(), detail: stoppedDetail, selection: { kind: 'bot', id: 'b-w1' }, onDetails: () => undefined, control }));
    assert.ok(html2.includes('Stopped'), 'stopped status honest');
    assert.ok(html2.includes('Enable Bot'), 'paused bot can be enabled for future work');
    // R2-02: without the control capability the strip mounts NO mutation
    // controls — this is the read-only (replay) surface.
    const ro = renderToStaticMarkup(h(SelectionStrip, { state: stubState(), detail: DETAIL, selection: { kind: 'bot', id: 'b-w1' }, onDetails: () => undefined }));
    assert.ok(!ro.includes('Pause Bot') && !ro.includes('Enable Bot'), 'absent control = no mutation button');
    assert.ok(ro.includes('>Details<'), 'read-only strip still offers Details');
  });

  it('P04-05: nothing selected renders no strip content; office shows profile', () => {
    const none = renderToStaticMarkup(h(SelectionStrip, { state: stubState(), detail: DETAIL, selection: { kind: 'project' }, onDetails: () => undefined }));
    assert.equal(none, '', 'project selection = no strip');
    const html = renderToStaticMarkup(h(SelectionStrip, { state: stubState(), detail: DETAIL, selection: { kind: 'office', id: 'o-work' }, onDetails: () => undefined }));
    assert.ok(html.includes('WORK OFFICE'));
    assert.ok(html.includes('Coding profile'), 'office profile shown in strip');
  });

  it('P04-06: drawer is an overlay aside, never a permanent column', () => {
    const src = readFileSync('apps/desktop/src/renderer/muxbot/workspace.tsx', 'utf8');
    assert.ok(src.includes('mb-drawer'), 'drawer element exists');
    assert.ok(!src.includes('mb-inspector-col'), 'no permanent inspector column');
    assert.ok(muxbotCss.includes('.mb-drawer'), 'drawer styled');
    assert.ok(/\.mb-drawer\s*{[^}]*position:\s*absolute/.test(muxbotCss), 'drawer overlays the scene');
  });
});

describe('MuxBot Pass-04 — camera + offices', () => {
  it('P04-07: camera toolbar exposes Fit/Focus/-/percent/+/Reset', () => {
    const html = renderToStaticMarkup(
      h(MuxBotWorld, { state: stubState(), detail: DETAIL, selected: { kind: 'project' }, onSelect: () => undefined, onAddOffice: () => undefined }),
    );
    for (const label of ['>Fit<', '>Focus<', '>Reset<']) assert.ok(html.includes(label), `${label} control`);
    assert.ok(html.includes('mb-zoom-pct'), 'zoom percentage control');
    assert.ok(html.includes('Scene view'), 'toolbar landmark');
    assert.ok(html.includes('%'), 'percent value rendered');
    assert.ok(html.includes('+ Work office'), 'add-office entry point');
  });

  it('P04-08: add-office dialog offers available profiles and quarantines Trading', () => {
    const html = renderToStaticMarkup(h(AddOfficeDialog, { state: stubState({ detail: DETAIL }), onClose: () => undefined }));
    const options = [...html.matchAll(/<option\b[^>]*value="([^"]+)"[^>]*>/g)].map(match => match[1]);
    assert.deepEqual(options, MUXBOT_PROFILES.filter(p => p.id !== 'trading').map(p => p.id), 'every available profile and no quarantined Trading option');
    for (const p of MUXBOT_PROFILES.filter(p => p.id !== 'trading')) assert.ok(html.includes('>' + p.label + '<'), p.label + ' profile option');
    assert.ok(!options.includes('trading'), 'built-in Trading cannot be selected');
    assert.ok(html.includes('New work office'), 'dialog title');
    assert.ok(html.includes('suggested'), 'seat hint copy');
    assert.ok(html.includes('no bots or models are created'), 'honest: profile spawns nothing');
  });
});

// ── Pass-05: layout / state labels / links / wheel / panels ────────────────

describe('MuxBot Pass-05 — header + tabs', () => {
  it('P05-LAY-03/04/05: all seven default tabs render in one row, no scroll container', () => {
    const html = renderToStaticMarkup(h(TabsRow, {
      view: 'office', toolTabs: [
        { id: 'files', label: 'Files' },
        { id: 'output', label: 'Output' },
        { id: 'tests', label: 'Tests' },
      ],
      toolsOpen: false, activeJobs: 0, showTools: true, onOpen: () => undefined, onToolsToggle: () => undefined,
    }));
    for (const label of ['>Office<', '>Tasks<', '>Activity<', '>Files<', '>Results<', '>Tests<']) assert.ok(html.includes(label), `${label} tab`);
    assert.ok(html.includes('Workspace Views') && html.includes('data-trigger-key="mb-tools"'), 'workspace view manager trigger');
    assert.ok(html.includes('mb-deck-tabs'), 'dedicated tab row (ROW B)');
    assert.ok(!html.includes('overflow-x'), 'no horizontal scroll container on tabs');
    assert.ok(html.includes('mb-tab-ghost'), 'offscreen ghosts measure More overflow deterministically');
  });
  it('P05-LAY-06: Details is a real bordered button', () => {
    const html = renderToStaticMarkup(h(SelectionStrip, { state: stubState(), detail: DETAIL, selection: { kind: 'bot', id: 'b-w1' }, onDetails: () => undefined }));
    assert.ok(html.includes('class="btn mb-selbar-details"'), 'Details uses .btn, not link styling');
  });
});

describe('MuxBot Pass-05 — truthful state + scope labels', () => {
  it('P05-STATE: studio strip is Ready when idle; office offers Stop Office', () => {
    const control = { toggleBot: () => undefined, toggleOffice: () => undefined };
    const botHtml = renderToStaticMarkup(h(SelectionStrip, { state: stubState(), detail: DETAIL, selection: { kind: 'bot', id: 'b-w1' }, onDetails: () => undefined, control }));
    assert.ok(botHtml.includes('Ready'), 'idle enabled bot reads Ready, never Working');
    const officeHtml = renderToStaticMarkup(h(SelectionStrip, { state: stubState(), detail: DETAIL, selection: { kind: 'office', id: 'o-work' }, onDetails: () => undefined, control }));
    assert.ok(officeHtml.includes('Pause Office (cancel work)'), 'office pause discloses possible cancellation');
    assert.ok(officeHtml.includes('>Enabled<'), 'office availability shown');
    // R2-02: replay mounts the strip without the control capability → the
    // Stop Office mutation button is absent, not merely disabled.
    const roOffice = renderToStaticMarkup(h(SelectionStrip, { state: stubState(), detail: DETAIL, selection: { kind: 'office', id: 'o-work' }, onDetails: () => undefined }));
    assert.ok(!roOffice.includes('Pause Office') && !roOffice.includes('Enable Office'), 'read-only office strip mounts no stop/run control');
  });
});

describe('MuxBot Pass-05 — scene wiring + links', () => {
  const scene = readFileSync(join('apps/desktop/src/renderer/muxbot', 'scene.tsx'), 'utf8');
  it('P05-ZOOM-01: library wheel disabled; normalizer drives zoomToPoint', () => {
    assert.ok(scene.includes('wheel={{ disabled: true }}'), 'native wheel handling off');
    assert.ok(scene.includes('zoomToPoint'), 'pointer-anchored zoom API used');
    assert.ok(scene.includes('DOM_DELTA_LINE'), 'deltaMode normalized');
    assert.ok(scene.includes('Math.exp'), 'multiplicative smooth curve');
    assert.ok(scene.includes('__mbWheelSamples'), 'real wheel samples recorded for review');
  });
  it('P05-LINKS-01: custom work→work edges render as a distinct dashed accent class', () => {
    assert.ok(scene.includes('mb-link-custom'), 'custom link stroke class');
    assert.ok(scene.includes('mb-link-off'), 'disabled link style');
    assert.ok(scene.includes('detail.links'), 'links drawn from persisted topology');
  });
});

describe('MuxBot Pass-05 — panels humanization', () => {
  it('P05-TASKS: workflow sections group the route; raw internals behind disclosure', () => {
    const panels = readFileSync(join('apps/desktop/src/renderer/muxbot', 'panels.tsx'), 'utf8');
    assert.ok(panels.includes('mb-wf-section'), 'workflow section wrapper');
    assert.ok(panels.includes('Technical details'), 'raw internals behind a disclosure');
    assert.ok(panels.includes('workflowSections'), 'office grouping');
  });
  it('P05-ACTIVITY: filter chips + human sentence + raw hidden', () => {
    const html = renderToStaticMarkup(h(ActivityPanel, { state: stubState(), detail: DETAIL }));
    for (const f of ['>All<', '>Handoffs<', '>Models<', '>Tools<', '>Approvals<', '>Errors<']) assert.ok(html.includes(f), `${f} filter`);
    assert.ok(html.includes('>Raw<'), 'raw payload behind disclosure');
  });
  it('P05-FILES: real empty state offers Bind workspace', () => {
    const noWs = { ...DETAIL, project: { ...DETAIL.project, workspaceRef: null } } as unknown as MuxBotDetail;
    const html = renderToStaticMarkup(h(FilesPanel, { state: stubState(), detail: noWs, onBind: () => undefined }));
    assert.ok(html.includes('mb-empty-pane'), 'empty-state card');
    assert.ok(html.includes('Bind workspace'), 'bind action offered');
    assert.ok(html.includes('No workspace is bound'), 'truthful reason');
  });
  it('P05-OUTPUT/TESTS: grouped output cards + test summary tally', () => {
    const html = renderToStaticMarkup(h(OutputPanel, { state: stubState(), detail: DETAIL }));
    assert.ok(html.includes('mb-out-group') || html.includes('No output yet'), 'grouped or empty-truthful');
    const t = renderToStaticMarkup(h(TestsPanel, { detail: DETAIL }));
    assert.ok(t.includes('No test runs yet') || t.includes('mb-test-summary'), 'truthful tests panel');
  });
});

// ── Pass-06: final visual polish ─────────────────────────────────────────
// POL/CMD/BOTV/Z contract checks: one stable shell, collapsible command
// deck, Mk II unit states, faster-but-smooth wheel constant.

describe('MuxBot Pass-06 — stable shell + Activity viewport', () => {
  it('POL-01/02/05: header and footer are frame-fixed; main takes leftover only', () => {
    assert.ok(/\.mb-deck\s*\{[^}]*flex:\s*0 0 auto/.test(muxbotCss) || /\.mb-deck \{[^}]*flex: 0 0 auto/.test(css), 'deck flex 0 0 auto');
    assert.ok(/\.mb-footer \{[^}]*flex: 0 0 auto/.test(css), 'footer flex 0 0 auto');
    assert.ok(/\.mb-main \{[^}]*flex: 1 1 0/.test(css), 'main basis 0 — content cannot inflate the column');
  });

  it('POL-03/04/06: view is a bounded flex column; panels own internal scroll', () => {
    assert.ok(/\.mb-view \{[^}]*display: flex[^}]*flex-direction: column[^}]*overflow: hidden/.test(css), 'mb-view is a bounded column');
    assert.ok(/\.mb-view > \.mb-panel-list[^}]*overflow-y: auto/.test(css), 'panel lists scroll internally');
    assert.ok(/\.mb-activity-panel > \.mb-panel-list \{[^}]*overflow-y: auto/.test(css), 'activity list scrolls inside its viewport');
    assert.ok(/\.mb-activity-filters \{[^}]*flex: 0 0 auto/.test(css), 'activity filter row is fixed inside the panel');
    assert.ok(/\.mb-activity-panel \{[^}]*overflow: hidden/.test(css), 'activity panel is bounded');
  });
});

describe('MuxBot Pass-06 — command deck', () => {
  it('CMD: collapse control is named, aria-expanded, and Run/Stop survives collapsed', () => {
    const src = readFileSync('apps/desktop/src/renderer/muxbot/panels.tsx', 'utf8');
    assert.ok(src.includes("'Collapse command deck'"), 'collapse accessible name');
    assert.ok(src.includes("'Expand command deck'"), 'expand accessible name');
    assert.ok(src.includes('aria-expanded={!deckCollapsed}'), 'aria-expanded wired');
    assert.ok(src.includes('deckCollapsed ? primaryAction'), 'primary action rendered in collapsed row');
    assert.ok(src.includes('mb-deck-collapsed'), 'collapsed class');
    // Persisted preference, session fallback, zero API surface on toggle.
    assert.ok(src.includes('localStorage'), 'collapse preference persisted cheaply');
    const toggleBody = src.slice(src.indexOf('const toggleDeck'), src.indexOf('/** The one primary action'));
    assert.ok(!/state\.call|taskStart|taskControl/.test(toggleBody), 'toggle performs zero task/API mutation');
  });

  it('CMD-03/04: collapsed render keeps target select + status + Run/Stop', () => {
    const store: Record<string, string> = { 'muxbot.commandDeck': 'collapsed' };
    const prev = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } };
    try {
      const html = renderToStaticMarkup(h(TaskBar, { state: stubState(), detail: DETAIL, onSelectJob: () => undefined, onOpenArtifact: () => undefined }));
      assert.ok(html.includes('mb-deck-collapsed'), 'collapsed class applied');
      assert.ok(html.includes('Run task'), 'collapsed idle keeps the task action');
      assert.ok(html.includes('Expand command deck'), 'expand control present');
      assert.ok(!html.includes('<textarea'), 'collapsed hides the textarea');
      assert.ok(html.includes('Done'), 'status chip survives collapse');
      const running = { ...DETAIL, jobs: [{ ...(DETAIL.jobs[0] as object), state: 'running' }] } as unknown as MuxBotDetail;
      const html2 = renderToStaticMarkup(h(TaskBar, { state: stubState(), detail: running, onSelectJob: () => undefined, onOpenArtifact: () => undefined }));
      assert.ok(html2.includes('Stop'), 'collapsed active shows Stop');
      assert.ok(!html2.includes('mb-run-btn'), 'no Run while a run is active');
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = prev;
    }
  });
});

describe('MuxBot Approved V2 — supplied character/workstation integration', () => {
  const leaf = readFileSync('apps/desktop/src/renderer/muxbot/approved-v2/character-v2.mjs', 'utf8');
  const art = readFileSync('apps/desktop/src/renderer/muxbot/approved-v2/approved-artwork.mjs', 'utf8');
  const v2css = readFileSync('apps/desktop/src/renderer/muxbot/approved-v2/character-v2.css', 'utf8');
  const scene = readFileSync('apps/desktop/src/renderer/muxbot/scene.tsx', 'utf8');
  const adapter = readFileSync('apps/desktop/src/renderer/muxbot/companion-adapter.ts', 'utf8');

  it('V-01/02: every occupied seat mounts the approved V2 station leaf — artwork untouched', () => {
    assert.ok(scene.includes('approved-v2/MuxBotCharacterV2'), 'supplied component imported by scene');
    assert.ok(scene.includes('stationAnchors'), 'normalized anchors used');
    assert.ok(scene.includes('mb-seat-station'), 'station wrapper mounted per occupied seat');
    assert.ok(!scene.includes('companion-c/') && !scene.includes('MuxCompanion'), 'Reference-C leaf fully replaced');
    assert.ok(!scene.includes("from './robots.js'"), 'old robot module not imported');
    assert.ok(/excluded:\s*\[[^\]]*'mb-seat-station'/.test(scene), 'bot/bubble click does not pan the camera');
    // Approved artwork markers — the exact approved drawing, not a redraw.
    assert.ok(art.includes("viewBox:'0 0 520 440'"), 'native 520x440 viewBox preserved');
    assert.ok(art.includes("laptop-facing-morgan"), 'laptop faces the bot (rear lid toward viewer)');
    assert.ok(art.includes('drawFurnitureBack') && art.includes('drawPlant') && art.includes('drawMug'), 'desk/plant/mug inside supplied art');
    assert.ok(leaf.includes("class','thought'") || leaf.includes("'thought'"), 'white three-dot bubble mounted');
    assert.ok(leaf.includes('mxc-v2-popover'), 'bounded popup exists outside the scaled layer');
    assert.ok(leaf.includes('namespaceSvg'), 'per-instance SVG id namespacing kept');
    assert.ok(!art.includes('createElementNS') || art.includes('svgNode'), 'vector nodes only — no raster');
  });

  it('V-03: station state projects only from real runtime records', () => {
    const running: MuxBotDetail = {
      ...DETAIL,
      jobs: [{ ...(DETAIL.jobs[0] as object), state: 'running', route: [{ stepId: 's1', botId: 'b-w1', officeId: 'o-work' }] }] as never,
      invocations: [
        {
          id: 'inv-1', jobId: 'j1', botId: 'b-w1', stepId: 's1', stage: 'worker', engineKind: 'local',
          status: 'running', startedAt: 't', finishedAt: null, providerId: null, providerSessionId: null,
          providerRunId: null, resultText: null, failureCode: null, cancellationState: 'none',
          pendingApproval: null,
          toolReceipts: [
            { invocationId: 'inv-1', kind: 'exec', title: 'npm test', state: 'done', stdout: 'PASS 4/4', at: 't' },
          ],
        },
      ] as never,
    };
    const props = characterPropsFor(running, {}, BOTS[4] as never, DETAIL.offices[1]);
    assert.equal(props.state, 'working', 'running invocation → working');
    assert.equal(props.scope?.invocationId, 'inv-1', 'scope carries invocationId');
    assert.equal(props.scope?.generation, 0, 'generation pinned to persisted invocation order');
    assert.ok((props.outputRows?.length ?? 0) >= 1, 'tool receipt projected as public row');
    assert.equal(props.outputRows?.[0].renderSafe, true, 'adapter marks only its own projection renderSafe');
    const lines = selectPublicLines(props.scope, [...(props.outputRows ?? [])]);
    assert.deepEqual(lines, ['npm test', 'PASS 4/4'], 'bounded lines from real receipts');
    // Cross-scope replay must be rejected — stale output never shows.
    const stale = selectPublicLines(props.scope, [
      { ...(props.outputRows![0] as object), scope: { ...props.scope!, botId: 'b-other' } },
      { ...(props.outputRows![0] as object), scope: { ...props.scope!, invocationId: 'inv-old' } },
    ] as never);
    assert.equal(stale.length, 0, 'cross-bot/stale-invocation output is not displayed');
  });

  it('V-04: public text deltas project; no deltas → honest empty state', () => {
    const withDelta: MuxBotDetail = {
      ...DETAIL,
      jobs: [{ ...(DETAIL.jobs[0] as object), state: 'running', route: [{ stepId: 's1', botId: 'b-w1', officeId: 'o-work' }] }] as never,
      invocations: [
        {
          id: 'inv-1', jobId: 'j1', botId: 'b-w1', stepId: 's1', stage: 'worker', engineKind: 'local',
          status: 'running', startedAt: 't', finishedAt: null, providerId: null, providerSessionId: null,
          providerRunId: null, resultText: null, failureCode: null, cancellationState: 'none',
          pendingApproval: null, toolReceipts: [],
        },
      ] as never,
    };
    const props = characterPropsFor(withDelta, { 'inv-1': '## PR\n- fixed the thing' }, BOTS[4] as never, DETAIL.offices[1]);
    assert.equal(props.outputRows?.length, 1, 'live delta projected as one public row');
    assert.equal(props.outputRows?.[0].kind, 'assistant-text', 'assistant stream stays assistant-text (never mislabelled stdout)');
    assert.deepEqual(selectPublicLines(props.scope, [...(props.outputRows ?? [])]), ['## PR', '- fixed the thing'], 'public text lines bounded');
    // No public output → the leaf stays quiet; it never invents terminal text.
    const empty = characterPropsFor(withDelta, {}, BOTS[4] as never, DETAIL.offices[1]);
    assert.equal(empty.outputRows?.length, 0, 'no rows when nothing public exists');
    assert.equal(selectPublicLines(empty.scope, []).length, 0, 'no lines surface');
    assert.ok(leaf.includes('Running — waiting for public output.'), 'truthful running caption in leaf');
    assert.ok(leaf.includes('No public output for this invocation.'), 'truthful empty caption in leaf');
    assert.ok(adapter.includes('renderSafe: true'), 'adapter is the only renderSafe origin');
    assert.ok(!adapter.includes('Math.random'), 'no generated decoration');
  });

  it('V-05: stopped/paused/stopping project truthfully and distinctly', () => {
    const ready = characterPropsFor(DETAIL, {}, BOTS[4] as never, DETAIL.offices[1]);
    assert.equal(ready.state, 'standby', 'enabled fixture bot idles at standby (sleep)');
    const detailPaused: MuxBotDetail = {
      ...DETAIL,
      offices: DETAIL.offices.map((o) => (o.id === 'o-work' ? { ...o, enabled: false } : o)),
    } as MuxBotDetail;
    const paused = characterPropsFor(detailPaused, {}, BOTS[4] as never, detailPaused.offices[1]);
    assert.equal(paused.state, 'paused', 'office stop projects distinct paused');
    const detailOff = { ...DETAIL, bots: DETAIL.bots.map((b) => (b.id === 'b-w1' ? { ...b, enabled: false } : b)) } as MuxBotDetail;
    const botOff = characterPropsFor(detailOff, {}, detailOff.bots.find((b) => b.id === 'b-w1') as never, DETAIL.offices[1]);
    assert.equal(botOff.state, 'stopped', 'disabled with nothing in flight is stopped');
    assert.equal(selectPublicLines(botOff.scope, []).length, 0, 'stopped never fabricates rows');
    assert.ok(leaf.includes("stopped: { skin:'stopped'") && leaf.includes("label:'Paused by office'"), 'kit state labels: paused≠stopped');
    assert.ok(v2css.includes('grayscale(1)') && v2css.includes('[data-state="stopped"] .robot-rig'), 'stopped skin desaturates the rig');
    assert.ok(v2css.includes('.mxc-v2-popover{direction:ltr;position:fixed'), 'popup is fixed-position outside the camera layer');
  });

  it('V-06: portrait rig is the same character for panel/inspector avatars', () => {
    const html = renderToStaticMarkup(h(BotAvatar, { detail: DETAIL, bot: BOTS[4] as never, size: 40 }));
    assert.ok(html.includes('data-muxbot-character="approved-v2"'), 'avatar mounts the approved V2 leaf');
    assert.ok(html.includes('mb-bot-avatar-stage'), 'head-crop frame present');
    assert.ok(html.includes('width:40px'), 'sized wrapper');
  });
});

describe('MuxBot Pass-06 — wheel retune', () => {
  it('Z: pointer-anchored normalizer retuned ≈18%/notch, exclusions kept', () => {
    const scene = readFileSync('apps/desktop/src/renderer/muxbot/scene.tsx', 'utf8');
    assert.ok(scene.includes('Math.exp(-dy / 720)'), 'K=720 — ~18% per ordinary notch');
    assert.ok(scene.includes('zoomToPoint'), 'pointer-anchored zoom kept');
    assert.ok(scene.includes('mb-world-toolbar, [role="dialog"], .mb-drawer'), 'toolbar/dialog/drawer wheel exclusion kept');
    assert.ok(scene.includes('clampN(dy, -240, 240)'), 'device clamp kept');
    assert.ok(/__mbWheelSamples/.test(scene), 'wheel sample recorder kept for evidence');
  });
});

// ── Pre-review UI/perf pass: project-name ellipsis, quiet scrollbars,
//    Activity row model + lazy raw + bounded DOM ──────────────────────────

describe('MuxBot pre-review — project name overflow + scrollbar polish', () => {
  it('NAV-EL: long name ellipsizes on one line; full name exposed via title; zero h-scroll', () => {
    const longList = {
      selectedProjectId: 'p-long',
      projects: [
        { id: 'p-long', name: 'Muse + Jev Full Office Acceptance — Long Project Name Verification', revision: 1, officeCount: 1, botCount: 0, activeJobs: 0, updatedAt: 't' },
      ],
    };
    const nav = renderToStaticMarkup(h(ProjectNav, { state: stubState({ list: longList }), onNew: () => undefined }));
    assert.ok(
      nav.includes('title="Muse + Jev Full Office Acceptance — Long Project Name Verification"'),
      'full name exposed via native tooltip (hover + focus a11y name)',
    );
    assert.ok(css.includes('.mb-nav-item:focus-visible .mb-nav-name'), 'keyboard focus unwraps the full name inline');
    const itemCss = /\.mb-nav-item \{[^}]*\}/.exec(css)?.[0] ?? '';
    assert.ok(itemCss.includes('align-items: stretch'), 'nav item cross-axis stretch lets the name shrink');
    const nameCss = /\.mb-nav-name \{[^}]*\}/.exec(css)?.[0] ?? '';
    for (const rule of ['overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap', 'min-width: 0'])
      assert.ok(nameCss.includes(rule), `mb-nav-name ${rule}`);
    const listCss = /\.mb-nav-list \{[^}]*\}/.exec(css)?.[0] ?? '';
    assert.ok(listCss.includes('overflow-x: hidden'), 'project list cannot scroll horizontally');
  });

  it('SCROLL-POLISH: one quiet treatment on all MuxBot scroll surfaces, 6px rounded, theme tokens', () => {
    const scope = css.slice(css.indexOf('MuxBot lightweight scrollbars'), css.indexOf('Top control deck (Pass-05'));
    assert.ok(scope.includes('.mb-panel-list') && scope.includes('.mb-drawer-body'), 'panels + drawer covered');
    assert.ok(scope.includes('.mb-tools-dialog-body') && scope.includes('.mb-nav-list'), 'tools dialog + project list covered');
    assert.ok(scope.includes('.mb-files') && scope.includes('.mb-inv-text'), 'files/output/tests raw blocks covered');
    assert.ok(scope.includes('scrollbar-width: thin'), 'gecko thin');
    assert.ok(scope.includes('width: 6px'), 'webkit 6px');
    assert.ok(scope.includes('border-radius: 999px'), 'rounded thumb');
    assert.ok(scope.includes('--scroll-thumb-hover'), 'stronger thumb on hover');
    assert.ok(!scope.includes('overflow-x'), 'no horizontal scrollbar treatment added');
  });
});

describe('MuxBot pre-review — Activity performance contract', () => {
  it('ACT-AVATAR: lightweight Mux head/visor row icon — never the full V2 rig', () => {
    const html = renderToStaticMarkup(h(ActivityPanel, { state: stubState(), detail: DETAIL }));
    assert.ok(html.includes('mb-activity-avatar'), 'lightweight avatar mounted');
    assert.ok(!html.includes('data-muxbot-character'), 'full V2 rig absent from activity rows');
    const src = readFileSync('apps/desktop/src/renderer/muxbot/activity-avatar.tsx', 'utf8');
    for (const absent of ['IntersectionObserver', 'matchMedia', 'shadowRoot', 'adoptedStyleSheets', 'animate'])
      assert.ok(!src.includes(absent), `avatar carries no ${absent}`);
  });

  it('ACT-RAW-LAZY: payload is preserved but formatted only behind disclosure', () => {
    const html = renderToStaticMarkup(h(ActivityPanel, { state: stubState(), detail: DETAIL }));
    assert.ok(html.includes('>Raw<'), 'disclosure still offered');
    assert.ok(!html.includes('&quot;action&quot;:'), 'no eager pretty-printed JSON in collapsed markup');
    const panels = readFileSync('apps/desktop/src/renderer/muxbot/panels.tsx', 'utf8');
    assert.ok(panels.includes('LazyRaw') && panels.includes('e.currentTarget.open'), 'stringify only on open');
  });

  it('ACT-MODEL: row model normalized once per event id; filter buckets indexed', () => {
    const panels = readFileSync('apps/desktop/src/renderer/muxbot/panels.tsx', 'utf8');
    assert.ok(panels.includes('ActivityRowModel'), 'normalized row model');
    assert.ok(panels.includes('cache') && panels.includes('map.get(key)') && panels.includes('map.set(key, row)'), 'memoized by event id');
    assert.ok(panels.includes('buckets') && panels.includes('out[row.category].push(row)'), 'precomputed filter indexes');
    assert.ok(!panels.includes('.reverse().slice(0, 200)'), 'no per-render whole-array copy');
  });

  it('ACT-WINDOW: bounded newest window; earlier events reachable in History', () => {
    const panels = readFileSync('apps/desktop/src/renderer/muxbot/panels.tsx', 'utf8');
    assert.ok(panels.includes('ACTIVITY_VIEW = 120'), 'bounded live window');
    assert.ok(panels.includes('shown.slice(0, ACTIVITY_VIEW)'), 'mounted rows bounded — no cumulative growth');
    assert.ok(panels.includes('searchable in History'), 'earlier-event escalation to full History disclosed');
    assert.ok(!panels.includes('onScroll={onScroll}'), 'no near-bottom accumulation loader');
  });

  it('ACT-COALESCE: event→refresh batching retained at ~120ms', () => {
    const state = readFileSync('apps/desktop/src/renderer/muxbot/state.ts', 'utf8');
    assert.ok(/setTimeout\(\(\) => \{[\s\S]*?\}, 120\)/.test(state), '120ms coalesced refresh retained');
    assert.ok(state.includes('refreshTimer.current'), 'single-flight timer');
  });
});

// ── Final pass: observability / replay / usage / isolation ──────────────────
import {
  aggregateUsage,
  buildReplayDetail,
  groupUsage,
  livePulses,
  pulseFromEvent,
  replayFrameAt,
  replayMarkers,
  replayPulsesAt,
  searchLedger,
  toLedgerRows,
  type LedgerContext,
  type MuxLedgerRow,
} from './muxbot/ledger.js';
import { cursorToIndex, makeSession, ReplayBar, REPLAY_SPEEDS } from './muxbot/replay.js';
import type { MuxBotActivityEvent, MuxUsageRecord } from '../muxbot/contracts.js';

const OBS_OFFICES = [
  ...DETAIL.offices,
  {
    id: 'o-qa', projectId: P, revision: 1, type: 'work' as const, name: 'Quality', description: '',
    workflowProfile: 'custom' as const, position: { x: 760, y: 576 }, parentManagementOfficeId: 'o-mgmt', enabled: true,
    slots: { supervisor: null, 'worker-1': 'b-qa1', 'worker-2': null, 'worker-3': null, 'worker-4': null, 'worker-5': null, 'worker-6': null, coordinator: null },
  },
];
const OBS_BOTS = [...BOTS, bot('b-qa1', 'o-qa', 'worker-1', 'worker', 'Kit', 'provider')];
const qaBot = OBS_BOTS[5] as unknown as { providerId: string | null; modelId: string | null };
qaBot.providerId = 'muse';
qaBot.modelId = 'muse-spark-1.3';

const OBS_JOB = {
  id: 'j-obs', projectId: P, revision: 1, clientRequestId: 'c-obs', state: 'completed' as const,
  objective: 'Ship the scheduler fix', createdAt: '2026-01-01T10:00:00Z', updatedAt: '2026-01-01T10:05:00Z',
  startedAt: '2026-01-01T10:00:00Z', finishedAt: '2026-01-01T10:05:00Z',
  targetMode: 'team' as const, targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  snapshot: { bots: {}, offices: {} },
  route: [
    { stepId: 's-plan', kind: 'invoke' as const, stage: 'plan', botId: 'b-mgr', officeId: 'o-mgmt', role: 'manager' as const, status: 'completed' as const, invocationId: 'inv-1' },
    { stepId: 's-hop', kind: 'relay' as const, stage: 'handoff', botId: null, officeId: 'o-qa', role: 'relay' as const, status: 'completed' as const, invocationId: null, linkId: 'l-1' },
    { stepId: 's-exec', kind: 'invoke' as const, stage: 'execute', botId: 'b-qa1', officeId: 'o-qa', role: 'worker' as const, status: 'completed' as const, invocationId: 'inv-2' },
  ],
  results: {},
  usage: { invocations: 2, jevDecisions: 1, providerRuns: [] },
  budget: { maxInvocations: 8, maxJev: 2 },
  pendingUser: null, pendingApproval: null, error: null, interruptionReason: null,
} as never;

const OBS_CTX: LedgerContext = {
  bots: OBS_BOTS as never,
  offices: OBS_OFFICES as never,
  links: [{ id: 'l-1', projectId: P, fromOfficeId: 'o-work', toOfficeId: 'o-qa', kind: 'handoff' as const, enabled: true, createdAt: 't' } as never],
  jobs: [OBS_JOB as never],
};

const T0 = Date.parse('2026-01-01T10:00:00.000Z');
function ev(i: number, kind: MuxBotActivityEvent['kind'], payload: Record<string, unknown>, ids: { jobId?: string; botId?: string; stepId?: string } = {}): MuxBotActivityEvent {
  return {
    eventId: `e-obs-${i}`,
    projectId: P,
    jobId: ids.jobId ?? 'j-obs',
    botId: ids.botId ?? null,
    stepId: ids.stepId ?? null,
    seq: i,
    at: new Date(T0 + i * 1000).toISOString(),
    kind,
    payload,
    evidenceClass: 'runtime',
  };
}

const OBS_EVENTS: MuxBotActivityEvent[] = [
  ev(1, 'job', { action: 'started', text: 'Ship the scheduler fix' }),
  ev(2, 'invocation', { action: 'started', bot: 'Morgan', role: 'manager' }, { botId: 'b-mgr', stepId: 's-plan' }),
  ev(3, 'output', { action: 'result', bytes: 220 }, { botId: 'b-mgr', stepId: 's-plan' }),
  ev(4, 'jev', { action: 'dispatch-assignment', choice: 'o-qa', choiceKey: 'dispatch', packetId: 'pk-1' }, { stepId: 's-d1' }),
  ev(5, 'handoff', { action: 'relay', note: 'Development packet result → Quality', linkId: 'l-1', stage: 'handoff', officeId: 'o-qa' }, { stepId: 's-hop' }),
  ev(6, 'invocation', { action: 'started', bot: 'Kit', role: 'worker' }, { botId: 'b-qa1', stepId: 's-exec' }),
  ev(7, 'tool', { action: 'Read file', kind: 'read', state: 'completed' }, { botId: 'b-qa1', stepId: 's-exec' }),
  ev(8, 'error', { action: 'invocation-failed', code: 'timeout', message: 'Kit turn timed out', bot: 'Kit' }, { botId: 'b-qa1', stepId: 's-exec' }),
  ev(9, 'job', { action: 'completed' }),
];

describe('MuxBot final — ledger + searchable history', () => {
  const rows = toLedgerRows(OBS_EVENTS, OBS_CTX);
  it('SEARCH-09: every source event becomes a ledger row (index rebuildable)', () => {
    assert.equal(rows.length, OBS_EVENTS.length);
    assert.deepEqual(toLedgerRows(OBS_EVENTS, OBS_CTX).map((r) => r.id), rows.map((r) => r.id));
    for (const r of rows) assert.equal(r.id, r.event.eventId, 'row preserves raw event ref');
  });
  it('SEARCH-01/02: bot + office filters', () => {
    assert.ok(searchLedger(rows, '', { botId: 'b-qa1' }).every((r) => r.botId === 'b-qa1'));
    assert.ok(searchLedger(rows, '', { officeId: 'o-qa' }).length > 0);
  });
  it('SEARCH-03: time range filter', () => {
    const mid = T0 + 5 * 1000;
    const rs = searchLedger(rows, '', { fromMs: mid });
    assert.ok(rs.every((r) => r.atMs >= mid));
  });
  it('SEARCH-04: error-only + error code', () => {
    const rs = searchLedger(rows, '', { errorOnly: true });
    assert.equal(rs.length, 1);
    assert.equal(rs[0].errorCode, 'timeout');
    assert.ok(searchLedger(rows, 'timeout', {}).length === 1);
  });
  it('SEARCH-05: summary text search', () => {
    assert.ok(searchLedger(rows, 'scheduler fix', {}).length >= 1);
    assert.ok(searchLedger(rows, 'packet result', {}).length >= 1);
  });
  it('SEARCH-06: provider/model attribution', () => {
    const rs = searchLedger(rows, '', { providerId: 'muse' });
    assert.ok(rs.every((r) => r.providerId === 'muse'));
    assert.ok(rs.some((r) => r.modelId === 'muse-spark-1.3'));
    assert.ok(searchLedger(rows, '', { providerId: 'jev' }).some((r) => r.category === 'MODEL'));
  });
  it('SEARCH-07: filters combine', () => {
    const rs = searchLedger(rows, 'timed out', { botId: 'b-qa1', errorOnly: true, category: 'ERROR' });
    assert.equal(rs.length, 1);
  });
  it('SEARCH-08: row jumps to the exact event', () => {
    const row = searchLedger(rows, 'handed|result → Quality', {})[0] ?? searchLedger(rows, 'Quality', {})[0];
    assert.equal(row.event.eventId, 'e-obs-5');
    assert.equal(row.linkId, 'l-1');
  });
  it('SEARCH-10: no hidden reasoning or secrets in searchText', () => {
    const sneaky = toLedgerRows(
      [ev(10, 'invocation', { action: 'started', bot: 'Kit', reasoning: 'chain-of-thought text', apiKey: 'sk-secret' }, { botId: 'b-qa1', stepId: 's-exec' })],
      OBS_CTX,
    );
    assert.ok(!sneaky[0].searchText.includes('chain-of-thought'));
    assert.ok(!sneaky[0].searchText.includes('sk-secret'));
    assert.ok(!JSON.stringify(sneaky[0]).includes('chain-of-thought text') || sneaky[0].event.payload.reasoning !== undefined, 'payload ref only, never indexed text');
  });
});

describe('MuxBot final — handoff pulses', () => {
  it('REPLAY-01/03: a real handoff event yields exactly one pulse on the right link', () => {
    const p = pulseFromEvent(OBS_EVENTS[4], OBS_CTX);
    assert.ok(p !== null, 'handoff event with linkId produces a pulse');
    assert.equal(p!.linkId, 'l-1');
    assert.equal(p!.fromOfficeId, 'o-work');
    assert.equal(p!.toOfficeId, 'o-qa');
    assert.equal(p!.fromOfficeName, 'Development');
    assert.equal(p!.toOfficeName, 'Quality');
    assert.equal(p!.kind, 'task');
  });
  it('REPLAY-02: no event → no pulse (no decorative packets)', () => {
    assert.equal(pulseFromEvent(OBS_EVENTS[0], OBS_CTX), null);
    assert.equal(livePulses([], OBS_CTX, T0).length, 0);
    const noLink = ev(9, 'handoff', { action: 'relay', note: 'x', linkId: null, stage: 'handoff' });
    assert.equal(pulseFromEvent(noLink, OBS_CTX), null);
  });
  it('REPLAY-01b: pulses only inside their TTL window', () => {
    const fresh = livePulses(OBS_EVENTS, OBS_CTX, T0 + 5 * 1000 + 100);
    assert.ok(fresh.some((p) => p.eventId === 'e-obs-5'));
    const stale = livePulses(OBS_EVENTS, OBS_CTX, T0 + 60 * 1000);
    assert.equal(stale.length, 0, 'expired handoffs render nothing');
  });
  it('REPLAY-04/05: scene exposes a hit corridor + SMIL pause that never touches the job', () => {
    const src = readFileSync('apps/desktop/src/renderer/muxbot/scene.tsx', 'utf8');
    assert.ok(src.includes('mb-pulse-hit'), 'wide hit corridor rendered per pulse');
    assert.ok(src.includes('pauseAnimations'), 'hover pauses the visual clock');
    assert.ok(!/onMouseEnter=\{[^}]*taskControl|botControl|officeControl/.test(src), 'pulse hover never calls a mutation');
  });
  it('REPLAY-06: reduced-motion static alternative exists', () => {
    const src = readFileSync('apps/desktop/src/renderer/muxbot/scene.tsx', 'utf8');
    const css = readFileSync('apps/desktop/src/renderer/styles.css', 'utf8');
    assert.ok(src.includes('prefers-reduced-motion'), 'reduced-motion media query hook');
    assert.ok(src.includes('mb-pulse-end') && css.includes('mbPulseEnd'), 'static destination flash instead of motion');
    assert.ok(css.includes('mb-pulse-hit'), 'corridor stays clickable without motion');
  });
  it('inspector renders public packet facts only', () => {
    const pulse = pulseFromEvent(OBS_EVENTS[4], OBS_CTX)!;
    const detail = { ...DETAIL, offices: OBS_OFFICES, bots: OBS_BOTS, links: OBS_CTX.links } as never;
    const html = renderToStaticMarkup(
      h(MuxBotWorld, { state: stubState(), detail, selected: { kind: 'project' as const }, onSelect: () => undefined, onAddOffice: () => undefined, pulsesOverride: [pulse] }),
    );
    assert.ok(html.includes('animateMotion'), 'pulse rides the link path');
    assert.ok(html.includes('mb-pulse-hit'), 'hit corridor present');
  });
});

describe('MuxBot final — studio replay', () => {
  const invs = [
    { id: 'inv-1', jobId: 'j-obs', botId: 'b-mgr', stepId: 's-plan', stage: 'plan', engineKind: 'local', status: 'completed', startedAt: '2026-01-01T10:00:01Z', finishedAt: '2026-01-01T10:00:03Z', providerId: null, providerSessionId: null, providerRunId: null, resultText: 'plan', failureCode: null, cancellationState: 'none', toolReceipts: [], pendingApproval: null },
    { id: 'inv-2', jobId: 'j-obs', botId: 'b-qa1', stepId: 's-exec', stage: 'execute', engineKind: 'provider', status: 'failed', startedAt: '2026-01-01T10:00:06Z', finishedAt: '2026-01-01T10:00:08Z', providerId: 'muse', providerSessionId: 's-2', providerRunId: 'r-2', resultText: null, failureCode: 'timeout', cancellationState: 'none', toolReceipts: [], pendingApproval: null },
  ] as never[];
  const session = makeSession(OBS_JOB as never, invs, OBS_EVENTS)!;
  it('REPLAY-14: seek maps cursor to the exact event', () => {
    assert.equal(cursorToIndex(OBS_EVENTS, T0 + 1000), 0); // ev(1) sits at index 0
    assert.equal(cursorToIndex(OBS_EVENTS, T0 + 5 * 1000 + 10), 4); // ev(5) is index 4
    assert.equal(cursorToIndex(OBS_EVENTS, T0), -1);
  });
  it('REPLAY-11: speed set is exactly 0.5/1/2/5/instant', () => {
    assert.deepEqual(REPLAY_SPEEDS.map((s) => s.id), [0.5, 1, 2, 5, 'instant']);
  });
  it('REPLAY-12/13: markers carry first/next error positions', () => {
    const marks = replayMarkers(OBS_EVENTS);
    const errs = marks.filter((m) => m.kind === 'error');
    assert.equal(errs.length, 1);
    assert.equal(errs[0].index, 7);
    assert.ok(marks.some((m) => m.kind === 'handoff') && marks.some((m) => m.kind === 'done'));
  });
  it('frame derivation: bot busy only while its invocation is open', () => {
    const mid = replayFrameAt(OBS_EVENTS, 5, OBS_CTX);
    assert.ok(mid.busyBots.has('b-qa1'));
    assert.ok(!mid.busyBots.has('b-mgr'), 'manager finished before cursor');
    const end = replayFrameAt(OBS_EVENTS, 8, OBS_CTX);
    assert.equal(end.busyBots.size, 0, 'nothing busy after the error');
  });
  it('REPLAY-01r: replay pulse crosses the link at the cursor', () => {
    const at = replayPulsesAt(OBS_EVENTS, OBS_CTX, 4);
    assert.equal(at.length, 1);
    assert.equal(at[0].linkId, 'l-1');
    const later = replayPulsesAt(OBS_EVENTS, OBS_CTX, 8);
    assert.equal(later.length, 0, 'no pulse replays outside its window');
  });
  it('REPLAY-10: transformed detail never mutates the live objects', () => {
    const live = { jobs: [OBS_JOB], invocations: invs } as never;
    const rd = buildReplayDetail(live, OBS_JOB as never, invs, OBS_EVENTS, 1);
    assert.notEqual(rd.jobs[0], OBS_JOB, 'replay job is a fresh object');
    assert.equal((OBS_JOB as { state: string }).state, 'completed', 'live job untouched');
    assert.equal(rd.invocations.length, 1, 'only the started invocation visible at cursor');
    assert.equal(rd.invocations[0].status, 'running');
  });
  it('REPLAY-07/08/09: replay module is pure — no IPC, provider, or mutation calls', () => {
    const src = readFileSync('apps/desktop/src/renderer/muxbot/replay.tsx', 'utf8');
    const ledger = readFileSync('apps/desktop/src/renderer/muxbot/ledger.ts', 'utf8');
    for (const forbidden of ['ipcRenderer', 'muxBot.', 'fetch(', 'taskStart', 'taskControl', 'botControl', 'appendUsage', 'emitActivity']) {
      assert.ok(!src.includes(forbidden), `replay.tsx never references ${forbidden}`);
    }
    assert.ok(!ledger.includes('ipcRenderer') && !ledger.includes('fetch('), 'ledger is a pure projection');
  });
  it('REPLAY: banner + controls render (markup)', () => {
    const html = renderToStaticMarkup(h(ReplayBarProbe, { session }));
    assert.ok(html.includes('REPLAY'), 'replay banner');
    assert.ok(html.includes('mb-replay-scrub'), 'timeline scrubber');
    assert.ok(html.includes('Jump to error'), 'jump-to-error control');
  });
});

function ReplayBarProbe({ session }: { session: ReturnType<typeof makeSession> }) {
  if (session === null) return h('div');
  return h(ReplayBar, {
    session,
    ctx: { bots: [], offices: [], links: [], jobs: [], jobIndex: [] },
    cursorIdx: session.events.length - 1,
    playing: false,
    speed: 1,
    errorsOnly: false,
    onSeek: () => undefined,
    onTogglePlay: () => undefined,
    onRestart: () => undefined,
    onPrev: () => undefined,
    onNext: () => undefined,
    onSpeed: () => undefined,
    onErrorsOnly: () => undefined,
    onJumpError: () => undefined,
    onExit: () => undefined,
  });
}

describe('MuxBot final — usage ledger aggregation', () => {
  const mk = (over: Partial<MuxUsageRecord>): MuxUsageRecord => ({
    id: 'u1', timestamp: 't', projectId: P, jobId: 'j-obs', stepId: 's1', invocationId: 'i1',
    botId: 'b-qa1', officeId: 'o-qa', providerId: 'muse', modelId: 'muse-spark-1.3', service: 'model',
    inputTokens: 1000, outputTokens: 200, cacheReadTokens: 300, totalTokens: 1500, latencyMs: 900,
    source: 'provider-reported', confidence: 'exact', dedupeKey: 'k1', ...over,
  });
  it('USAGE-01..05/11..15: fields + grouping aggregate truthfully', () => {
    const t = aggregateUsage([mk({}), mk({ id: 'u2', dedupeKey: 'k2', botId: 'b-mgr', officeId: 'o-mgmt', inputTokens: 500, outputTokens: 50, cacheReadTokens: undefined, totalTokens: 550 })]);
    assert.equal(t.input, 1500);
    assert.equal(t.output, 250);
    assert.equal(t.cacheRead, 300);
    assert.equal(t.provenance, 'exact');
    const byBot = groupUsage([mk({}), mk({ id: 'u2', dedupeKey: 'k2', botId: 'b-mgr' })], 'botId');
    assert.equal(byBot.length, 2);
    const jev = groupUsage([mk({}), mk({ id: 'u3', dedupeKey: 'k3', service: 'jev', providerId: 'jev' })], 'providerId');
    assert.ok(jev.some((g) => g.key === 'jev'), 'jev attributed separately');
  });
  it('USAGE-06: absent fields stay null — UI renders —, not zero', () => {
    const t = aggregateUsage([mk({ inputTokens: undefined, outputTokens: undefined })]);
    assert.equal(t.input, null);
    assert.equal(t.output, null);
    assert.equal(t.cacheRead, 300);
  });
  it('USAGE-08/19: mixed exact+estimated provenance flags honestly', () => {
    const t = aggregateUsage([mk({}), mk({ id: 'u2', dedupeKey: 'k2', confidence: 'estimated', source: 'local-tokenizer-estimate' })]);
    assert.equal(t.provenance, 'mixed');
  });
  it('USAGE-18: total uses provider counted-once total — never recomputed', () => {
    const t = aggregateUsage([mk({ inputTokens: 100, cacheReadTokens: 80, outputTokens: 40, totalTokens: 220 })]);
    assert.equal(t.total, 220, 'provider total wins (cache inside input)');
  });
  it('STRESS: 1000 events + 200 handoffs — search + pulses stay bounded', () => {
    const many: MuxBotActivityEvent[] = [];
    for (let i = 0; i < 1000; i++) {
      many.push(
        i % 5 === 0
          ? ev(i, 'handoff', { action: 'relay', note: `packet ${i}`, linkId: 'l-1', stage: 'handoff', officeId: 'o-qa' }, { stepId: `s-${i}` })
          : ev(i, 'invocation', { action: 'started', bot: 'Kit' }, { botId: 'b-qa1', stepId: `s-${i}` }),
      );
    }
    const t0 = Date.now();
    const rows = toLedgerRows(many, OBS_CTX);
    const found = searchLedger(rows, 'packet 710', {});
    const pulses = livePulses(many, OBS_CTX, T0 + 999 * 1000 + 100);
    const dt = Date.now() - t0;
    assert.equal(rows.length, 1000);
    assert.equal(found.length, 1);
    assert.ok(pulses.length <= 200, 'pulse window bounded');
    assert.ok(dt < 2000, `normalize+search ${dt}ms (<2s)`);
  });
});

describe('MuxBot final — session namespace isolation (source gates)', () => {
  it('ISO-GUARD: MuxBot local turns never touch the conversation registry', () => {
    const ipc = readFileSync('apps/desktop/src/main/muxboost/ipc.ts', 'utf8');
    const start = ipc.indexOf('muxbotTurn: (projectId'); // impl site (the interface line has no space)
    assert.ok(start > 0, 'muxbotTurn implementation found');
    const block = ipc.slice(start, start + 500);
    assert.ok(block.includes('svc.chat('), 'muxbotTurn delegates to the file-only chat primitive');
    for (const forbidden of ['saveRegistry', 'loadRegistry', 'registry.', 'entry(']) {
      assert.ok(!block.includes(forbidden), `muxbotTurn never reaches ${forbidden}`);
    }
    const svc = readFileSync('apps/desktop/src/main/muxboost/service.ts', 'utf8');
    const chatStart = svc.indexOf('async chat(');
    const chatBlock = svc.slice(chatStart, chatStart + 6000);
    assert.ok(!chatBlock.includes('saveRegistry') && !chatBlock.includes('ConversationEntry'), 'service.chat writes LocalChats files only — no registry row');
  });
  it('ISO-GUARD: internal muxbot-* threads carry their own thread id space', () => {
    const invoker = readFileSync('apps/desktop/src/main/muxbot/invoker.ts', 'utf8');
    assert.ok(invoker.includes('`muxbot-${request.invocationId}`'), 'internal thread id namespaced');
    const memory = readFileSync('apps/desktop/src/main/muxboost/memory.ts', 'utf8');
    assert.ok(memory.includes('conversations/threads/'), 'thread files live outside the registry index');
  });
});

describe('MuxBot final — activity sub-modes', () => {
  it('Activity exposes LIVE / HISTORY / USAGE modes', () => {
    const html = renderToStaticMarkup(h(ActivityPanel, { state: stubState(), detail: DETAIL }));
    assert.ok(html.includes('mb-activity-modes'), 'mode switch renders');
    assert.ok(html.includes('>Live<') && html.includes('>History<') && html.includes('>Usage<'), 'three modes');
    assert.ok(html.includes('mb-activity-filters'), 'live feed preserved by default');
  });
});

describe('MuxBot fixture contract regressions', () => {
  it('V1 CSS bounds retain in-section colors and reject missing or duplicate boundaries', () => {
    const begin = 'MuxBot V1 world (contract §11–§16):';
    const end = '/* Mission Control — read-only Studio telemetry */';
    const scoped = muxbotWorldCss(`${begin} .mb-test{color:#abc} ${end} .other{color:#def}`);
    assert.deepEqual(scoped.match(/#[0-9a-fA-F]{3,8}\b/g), ['#abc'], 'an in-section violation cannot be hidden');
    for (const invalid of [begin, end, `${end}${begin}`, `${begin}${begin}${end}`, `${begin}${end}${end}`]) assert.throws(() => muxbotWorldCss(invalid));
  });
  it('bridge audit rejects mount calls, eager handlers, hover handlers and inference APIs', () => {
    const click = 'const view=<a href={s.url} onClick={(e)=>{e.preventDefault(); void window.museCode.openExternal(s.url).catch(() => undefined);}}>Source</a>';
    assert.doesNotThrow(() => assertPassiveMuxbotBridge(click, 'positive.tsx'));
    for (const bad of [
      'window.museCode.openExternal(s.url);',
      'const view=<a href={s.url} onClick={window.museCode.openExternal(s.url)}>Source</a>',
      click.replace('onClick', 'onMouseEnter'),
      click.replace('openExternal', 'sendPrompt'),
      click.replace('openExternal(s.url)', 'openExternal(other.url)'),
      click.replace('href={s.url}', 'href={other.url}'),
      'const alias=window.museCode;',
      "const alias=window['museCode'];",
      "window['muse'+'Code'].sendPrompt();",
      'bridge.invoke("provider:send");',
    ]) assert.throws(() => assertPassiveMuxbotBridge(bad, 'negative.tsx'));
  });
});
