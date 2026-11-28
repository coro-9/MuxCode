// MuxBot workspace (contract §11–§16): the full top-level mode surface.
// Regions: project navigator (rail portal) / control deck (stats + view
// tabs + Tools manager) / scene-or-tool viewport / task composer.
// All authority lives in the main process; this layer renders and asks.

import * as React from 'react';
import { createPortal } from 'react-dom';
import { useMuxBot } from './state.js';
import { MuxBotWorld, type Selection } from './scene.js';
import { Inspector } from './inspector.js';
import { NewProjectDialog, ProjectNav } from './nav.js';
import { ActivityPanel, ApprovalStrip, FilesPanel, OutputPanel, TaskBar, TasksPanel, TestsPanel } from './panels.js';
import { Dialog, Icon, Menu } from '../primitives.js';
import { buildReplayDetail, replayPulsesAt, replaySignalsAt, type LedgerContext } from './ledger.js';
import { ReplayBar, cursorToIndex, makeSession, type ReplaySession, type ReplaySpeed } from './replay.js';
import { MissionControl } from './mission-control.js';
import {
  BUILT_IN_TRADING_UNAVAILABLE_LABEL,
  BUILT_IN_TRADING_UNAVAILABLE_MESSAGE,
  isBuiltInTradingBot,
  isBuiltInTradingOffice,
  isBuiltInTradingProject,
  isReservedTradingWorkspaceToolId,
} from '../../shared/built-in-trading-policy.js';
import {
  MUXBOT_PROFILES,
  profileSpec,
  type MuxBotArtifact,
  type MuxBotAssignment,
  type MuxBotDetail,
  type MuxBotOffice,
  type MuxBotToolRow,
  type MuxBotWorkflowProfile,
} from '../../muxbot/contracts.js';
import type { en } from '../locales/en.js';

type View = 'office' | 'live' | 'tasks' | 'activity' | 'files' | 'output' | 'tests' | 'trading-lab' | 'trading-connections';

/** Presentation-only grouping of the closed tool registry (§14). */
const TOOL_GROUPS: readonly { id: string; title: string; ids: readonly string[] }[] = [
  { id: 'coding', title: 'Coding', ids: ['files', 'editor-planned', 'terminal-planned', 'tests', 'git-planned'] },
  { id: 'common', title: 'Common', ids: ['output'] },
];

function toolStatus(tool: MuxBotToolRow): string | null {
  if (!tool.implemented) return 'Planned';
  if (!tool.available) return 'Needs workspace';
  return null;
}

/**
 * Tools manager as a real modal dialog: a draft checkbox set committed once
 * by Apply (revision-checked). Unavailable/planned rows stay visible but
 * disabled — enabled-but-unavailable ids are preserved in the draft so a
 * lost prerequisite never silently strips configuration.
 */
function ToolsDialog({
  state,
  tools,
  onClose,
}: {
  readonly state: ReturnType<typeof useMuxBot>;
  readonly detail: NonNullable<ReturnType<typeof useMuxBot>['detail']>;
  readonly tools: readonly MuxBotToolRow[];
  readonly onClose: () => void;
}): JSX.Element {
  const project = state.detail!.project;
  const [draft, setDraft] = React.useState<Set<string>>(() => new Set(project.enabledToolIds));
  const [pending, setPending] = React.useState(false);
  const [showPlanned, setShowPlanned] = React.useState(false);
  const pendingRef = React.useRef(false);

  const toggle = (id: string, on: boolean) =>
    setDraft((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const apply = async (): Promise<void> => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    const res = await state.call((api) =>
      api.updateProject({ projectId: project.id, revision: project.revision, enabledToolIds: [...draft] }),
    );
    pendingRef.current = false;
    setPending(false);
    if (res) onClose();
  };

  const grouped = new Map<string, MuxBotToolRow[]>();
  for (const g of TOOL_GROUPS) grouped.set(g.id, []);
  const ungrouped: MuxBotToolRow[] = [];
  for (const t of tools) {
    if (t.id === 'scene' || isReservedTradingWorkspaceToolId(t.id)) continue; // Scene is the default viewport, not a toggle.
    const g = TOOL_GROUPS.find((g) => g.ids.includes(t.id));
    if (g) grouped.get(g.id)!.push(t);
    else ungrouped.push(t);
  }
  if (ungrouped.length) grouped.get('common')!.push(...ungrouped);

  return (
    <Dialog title="Workspace Views" triggerKey="mb-tools" onCancel={onClose}>
      <div className="mb-form">
        <p className="muted small">Views show information in this workspace. They do not grant bot capabilities or connect accounts. Results is always available.</p>
        <label><input type="checkbox" checked={showPlanned} onChange={e => setShowPlanned(e.target.checked)} /> Show planned views</label>
        <div className="mb-tools-dialog-body">
          {TOOL_GROUPS.map((g) => {
            const rows = (grouped.get(g.id) ?? []).filter(tool => showPlanned || tool.implemented);
            if (rows.length === 0) return null;
            return (
              <section key={g.id} className="mb-tools-group">
                <span className="mb-field-label">{g.title}</span>
                {rows.map((tool) => {
                  const status = toolStatus(tool);
                  const on = draft.has(tool.id);
                  return (
                    <label key={tool.id} className={`mb-tools-row${status ? ' mb-tools-off' : ''}`} title={tool.note}>
                      <input
                        type="checkbox"
                        checked={tool.id === "output" || on}
                        disabled={pending || status !== null || tool.id === "output"}
                        onChange={(e) => toggle(tool.id, e.target.checked)}
                      />
                      <span className="mb-tools-name">
                        {tool.id === 'output' ? 'Results' : tool.label}
                        <small className="muted">{tool.note}</small>
                      </span>
                      {status ? <span className="mb-tools-status">{status}</span> : null}
                    </label>
                  );
                })}
              </section>
            );
          })}
        </div>
        <div className="mb-row mb-newproject-actions">
          <button type="button" className="btn" onClick={onClose} disabled={pending}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={pending} onClick={() => void apply()}>
            {pending ? 'Saving…' : 'Apply'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** Add Work Office (Pass-04 §13): name + profile + purpose; seats seed with
 * suggested specialization labels — never a bot, model or connector. */
export function AddOfficeDialog({
  state,
  onClose,
}: {
  readonly state: ReturnType<typeof useMuxBot>;
  readonly onClose: () => void;
}): JSX.Element {
  const project = state.detail!.project;
  const [name, setName] = React.useState('');
  const [profile, setProfile] = React.useState<MuxBotWorkflowProfile>('custom');
  const [purpose, setPurpose] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const spec = profileSpec(profile);
  const create = async () => {
    if (pending) return;
    setPending(true);
    const res = await state.call((api) =>
      api.createOffice({
        projectId: project.id,
        type: 'work',
        name: name.trim() || spec.label + ' Office',
        description: purpose.trim() || spec.purpose,
        workflowProfile: profile,
      }),
    );
    setPending(false);
    if (res) onClose();
  };
  return (
    <Dialog title="New work office" triggerKey="mb-add-office" onCancel={onClose}>
      <div className="mb-form">
        <label className="mb-field">
          <span className="mb-field-label">Name</span>
          <input className="mb-input" value={name} maxLength={80} placeholder={`${spec.label} Office`} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <label className="mb-field">
          <span className="mb-field-label">Profile</span>
          <select
            className="mb-select"
            value={profile}
            onChange={(e) => {
              const next = e.target.value as MuxBotWorkflowProfile;
              if (next !== 'trading') setProfile(next);
            }}
          >
            {MUXBOT_PROFILES.filter((p) => p.id !== 'trading').map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        <p className="muted small">{spec.purpose}</p>
        <label className="mb-field">
          <span className="mb-field-label">Purpose / responsibility</span>
          <textarea className="mb-input" rows={2} value={purpose} maxLength={512} placeholder={spec.purpose} onChange={(e) => setPurpose(e.target.value)} />
        </label>
        <p className="muted small">Seats get suggested {spec.workerLabels[0]}-style labels — no bots or models are created until you add them.</p>
        <div className="mb-row mb-newproject-actions">
          <button type="button" className="btn" onClick={onClose} disabled={pending}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={pending} onClick={() => void create()}>
            {pending ? 'Creating…' : 'Create office'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** ROW B view tabs (Pass-05 §05/§19). All seven default labels fit at
 * 1280px without overflow. Only when the strip is genuinely too narrow do
 * lower-priority tool tabs collapse into one `More` menu — measured against
 * invisible ghost copies so hide/regrow is deterministic. No arrow scroll. */
export function TabsRow({
  view,
  toolTabs,
  toolsOpen,
  activeJobs,
  showTools,
  onOpen,
  onToolsToggle,
}: {
  readonly view: View;
  readonly toolTabs: { id: string; label: string }[];
  readonly toolsOpen: boolean;
  readonly activeJobs: number;
  readonly showTools: boolean;
  readonly onOpen: (v: View) => void;
  readonly onToolsToggle: () => void;
}): JSX.Element {
  const navRef = React.useRef<HTMLElement>(null);
  const moreBtnRef = React.useRef<HTMLButtonElement>(null);
  const [hiddenCount, setHiddenCount] = React.useState(0);
  const [moreOpen, setMoreOpen] = React.useState(false);

  React.useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => {
      const ghosts = Array.from(nav.querySelectorAll<HTMLElement>('.mb-tab-ghost-i'));
      const fixedW = Array.from(nav.querySelectorAll<HTMLElement>('[data-tab-fixed]')).reduce((a, el) => a + el.offsetWidth + 2, 0);
      const addW = (nav.querySelector<HTMLElement>('.mb-tools-add')?.offsetWidth ?? 0) + 2;
      const widths = ghosts.map((g) => g.offsetWidth + 2);
      const avail = nav.clientWidth - fixedW - addW - 10;
      let shown = widths.length;
      while (shown > 0) {
        const moreW = shown < widths.length ? 52 : 0;
        const used = widths.slice(0, shown).reduce((a, b) => a + b, 0) + moreW;
        if (used <= avail) break;
        shown -= 1;
      }
      setHiddenCount(widths.length - shown);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    measure();
    return () => ro.disconnect();
  }, [toolTabs]);

  const tradingTab = toolTabs.find(tool => tool.id === 'trading-lab');
  const secondaryTools = toolTabs.filter(tool => tool.id !== 'trading-lab');
  const shownTools = secondaryTools.slice(0, secondaryTools.length - hiddenCount);
  const hiddenTools = secondaryTools.slice(secondaryTools.length - hiddenCount);

  return (
    <nav className="mb-deck-row mb-deck-tabs" ref={navRef} aria-label="Workspace views" role="tablist">
      {tradingTab && <button type="button" data-tab-fixed className={`mb-tab${view === 'trading-lab' ? ' active' : ''}`} aria-current={view === 'trading-lab' ? 'page' : undefined} onClick={() => onOpen('trading-lab')}>Trading</button>}
      <button type="button" data-tab-fixed className={`mb-tab${view === 'office' ? ' active' : ''}`} aria-current={view === 'office' ? 'page' : undefined} onClick={() => onOpen('office')}>
        Office
      </button>
      <button type="button" data-tab-fixed className={`mb-tab${view === 'live' ? ' active' : ''}`} aria-current={view === 'live' ? 'page' : undefined} onClick={() => onOpen('live')}>
        Live
      </button>
      <button type="button" data-tab-fixed className={`mb-tab${view === 'tasks' ? ' active' : ''}`} aria-current={view === 'tasks' ? 'page' : undefined} onClick={() => onOpen('tasks')}>
        Tasks{activeJobs ? ' ●' : ''}
      </button>
      <button type="button" data-tab-fixed className={`mb-tab${view === 'activity' ? ' active' : ''}`} aria-current={view === 'activity' ? 'page' : undefined} onClick={() => onOpen('activity')}>
        Activity
      </button>
      {shownTools.map((tool) => (
        <button
          key={tool.id}
          type="button"
          className={`mb-tab${view === tool.id ? ' active' : ''}`}
          aria-current={view === tool.id ? 'page' : undefined}
          onClick={() => onOpen(tool.id as View)}
        >
          {tool.id === 'output' ? 'Results' : tool.label}
        </button>
      ))}
      {hiddenTools.length > 0 ? (
        <>
          <button
            type="button"
            ref={moreBtnRef}
            className="mb-tab mb-tab-more"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            data-trigger-key="mb-more-tabs"
            onClick={() => setMoreOpen((v) => !v)}
          >
            More <Icon name="chevron-down" size={11} />
          </button>
          {moreOpen ? (
            <Menu
              id="context-menu"
              triggerKey="mb-more-tabs"
              anchorEl={moreBtnRef.current}
              label="More views"
              onClose={() => setMoreOpen(false)}
              items={hiddenTools.map((tool) => ({
                key: tool.id,
                label: tool.id === 'output' ? 'Results' : tool.label,
                checked: view === (tool.id as View),
                onSelect: () => {
                  setMoreOpen(false);
                  onOpen(tool.id as View);
                },
              }))}
            />
          ) : null}
        </>
      ) : null}
      {showTools ? (
        <button
          type="button"
          className={`mb-tab mb-tools-add${toolsOpen ? ' active' : ''}`}
          data-trigger-key="mb-tools"
          aria-haspopup="dialog"
          aria-expanded={toolsOpen}
          onClick={onToolsToggle}
        >
          Workspace Views <Icon name="plus" size={11} />
        </button>
      ) : null}
      {/* invisible ghost copies used purely for width measurement */}
      <span className="mb-tab-ghost" aria-hidden="true">
        {secondaryTools.map((tool) => (
          <span key={tool.id} className="mb-tab mb-tab-ghost-i">{tool.id === 'output' ? 'Results' : tool.label}</span>
        ))}
      </span>
    </nav>
  );
}

/** R2-02: the strip's mutation surface is a capability object, not a flag —
 * during Replay the parent simply does not pass `control`, so no mounted
 * control can reach a live mutation API. */
export interface SelectionControl {
  readonly toggleBot: (bot: MuxBotAssignment) => void;
  readonly toggleOffice: (office: MuxBotOffice) => void;
}

/** Compact selected-entity summary in the deck (Pass-04 §08): keeps the
 * scene primary; 'Details' opens the contextual drawer. */
export function SelectionStrip({
  state,
  detail,
  selection,
  onDetails,
  control,
}: {
  readonly state: ReturnType<typeof useMuxBot>;
  readonly detail: NonNullable<ReturnType<typeof useMuxBot>['detail']>;
  readonly selection: Selection;
  readonly onDetails: () => void;
  readonly control?: SelectionControl;
}): JSX.Element | null {
  const bot = selection.kind === 'bot' ? detail.bots.find((b) => b.id === selection.id) ?? null : null;
  const office =
    selection.kind === 'office'
      ? detail.offices.find((o) => o.id === selection.id) ?? null
      : selection.kind === 'seat'
        ? detail.offices.find((o) => o.id === selection.officeId) ?? null
        : null;
  const [pending, setPending] = React.useState(false);
  if (bot === null && office === null) return null;
  const run = (fn: () => void) => {
    if (pending) return;
    setPending(true);
    void Promise.resolve()
      .then(fn)
      .finally(() => setPending(false));
  };
  return (
    <div className="mb-selbar" role="status" aria-live="polite">
      {bot ? (
        <>
          <span className="mb-selbar-kind">MUX UNIT · {bot.roleId.toUpperCase()}</span>
          <strong className="mb-selbar-name">{bot.name}</strong>
          <span className="mb-selbar-meta">{detail.offices.find((o) => o.id === bot.officeId)?.name ?? ''}</span>
          <span className={`mb-selbar-status${bot.enabled ? '' : ' off'}`}>{bot.enabled ? 'Ready' : 'Stopped'}</span>
          {control !== undefined && !isBuiltInTradingBot(bot) ? (
            <button type="button" className={`btn ${bot.enabled ? 'mb-stop-mini' : 'btn-primary'}`} disabled={pending} onClick={() => run(() => control.toggleBot(bot))}>
              {bot.enabled ? 'Pause Bot (cancel work)' : 'Enable Bot'}
            </button>
          ) : null}
        </>
      ) : office ? (
        <>
          <span className="mb-selbar-kind">{office.type.toUpperCase()} OFFICE</span>
          <strong className="mb-selbar-name">{office.name}</strong>
          {office.type === 'work' && office.workflowProfile !== 'custom' ? (
            <span className="mb-selbar-meta">{profileSpec(office.workflowProfile).label} profile</span>
          ) : null}
          <span className={`mb-selbar-status${office.enabled ? '' : ' off'}`}>{office.enabled ? 'Enabled' : 'Office stopped'}</span>
          {control !== undefined && !isBuiltInTradingOffice(office) ? (
            <button type="button" className={`btn ${office.enabled ? 'mb-stop-mini' : 'btn-primary'}`} disabled={pending} onClick={() => run(() => control.toggleOffice(office))}>
              {office.enabled ? 'Pause Office (cancel work)' : 'Enable Office'}
            </button>
          ) : null}
        </>
      ) : null}
      <button type="button" className="btn mb-selbar-details" onClick={onDetails}>Details</button>
    </div>
  );
}

/** Right contextual drawer (Pass-04 §08): overlays the scene, never shifts
 * layout; closed by default, opened explicitly from the strip/scene. */
export function ContextDrawer({
  state,
  detail,
  drawer,
  onSelect,
  onClose,
  readOnly = false,
}: {
  readonly state: ReturnType<typeof useMuxBot>;
  readonly detail: NonNullable<ReturnType<typeof useMuxBot>['detail']>;
  readonly drawer: Selection | { kind: 'artifact'; artifact: MuxBotArtifact } | null;
  readonly onSelect: (sel: Selection) => void;
  readonly onClose: () => void;
  /** Replay mode (F05): the inspector shows durable facts but every form
   * control is inert — no live project mutation can leave the drawer. */
  readonly readOnly?: boolean;
}): JSX.Element | null {
  const closeRef = React.useRef(onClose); closeRef.current = onClose;
  const drawerRef = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    if (!drawer) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    drawerRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); closeRef.current(); } };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); if (previous?.isConnected) previous.focus({preventScroll: true}); };
  }, [drawer !== null]);
  if (drawer === null) return null;
  return (
    <aside ref={drawerRef} className="mxw1 mb-drawer" aria-label="Details">
      <header className="mb-drawer-head">
        <span className="mb-drawer-title">{drawer.kind === 'project' ? 'Project settings' : drawer.kind === 'office' ? 'Office settings' : drawer.kind === 'bot' || drawer.kind === 'seat' ? 'Bot settings' : 'Details'}</span>
        {readOnly ? <span className="mb-drawer-tag muted small">Replay</span> : null}
        <button type="button" className="mb-drawer-close" aria-label="Close details" onClick={onClose}>×</button>
      </header>
      <div className="mb-drawer-body">
        {'artifact' in drawer ? (
          <ArtifactPanel artifact={drawer.artifact} />
        ) : readOnly ? (
          <fieldset className="mb-readonly-fields" disabled>
            <Inspector state={state} detail={detail} selected={drawer} onSelect={onSelect} bare readOnly />
          </fieldset>
        ) : (
          <Inspector state={state} detail={detail} selected={drawer} onSelect={onSelect} bare />
        )}
      </div>
    </aside>
  );
}

export function ArtifactPanel({ artifact }: { readonly artifact: MuxBotArtifact }): JSX.Element {
  return (
    <div className="mb-artifact">
      <h3 className="mb-inspector-title">{artifact.name}</h3>
      <p className="muted small mb-inspector-sub">
        {artifact.kind} · {artifact.mimeType} · {artifact.bytes} bytes · sha256 {artifact.sha256.slice(0, 12)}…
      </p>
      <pre className="mb-artifact-content">{artifact.content}</pre>
    </div>
  );
}

export default function MuxBotWorkspace({
  reportNavigation,
  onReportNavigated,
  t,
  codeRunning,
  approvalPending,
  navSlot,
  active = true,
}: {
  readonly reportNavigation?: import('./report-navigation.js').StudioReportTarget | null;
  readonly onReportNavigated?: () => void;
  readonly t: typeof en;
  readonly codeRunning: boolean;
  readonly approvalPending: boolean;
  /** Rail host element for the project navigator portal; null renders it inline. */
  readonly navSlot?: HTMLElement | null;
  readonly active?: boolean;
}): JSX.Element {
  const state = useMuxBot();
  const [selection, setSelection] = React.useState<Selection>({ kind: 'project' });
  const [drawer, setDrawer] = React.useState<Selection | { kind: 'artifact'; artifact: MuxBotArtifact } | null>(null);
  const [view, setView] = React.useState<View>('office');
  const [liveSeen, setLiveSeen] = React.useState(false);
  const [selectedJobId, setSelectedJobId] = React.useState<string | null>(null);
  const [reportNavigationError, setReportNavigationError] = React.useState<string | null>(null);
  const selectingReport = React.useRef<string | null>(null);
  const [focusInvId, setFocusInvId] = React.useState<string | null>(null);
  const [newOpen, setNewOpen] = React.useState(false);
  const [toolsOpen, setToolsOpen] = React.useState(false);
  const [addOfficeOpen, setAddOfficeOpen] = React.useState(false);
  const [deckCollapsed, setDeckCollapsed] = React.useState(false);
  // Studio Replay (§09): a separate transient view state over durable
  // records — replay NEVER mutates live detail and never calls a provider.
  // F07: the cursor is an EVENT INDEX (exact identity) — timestamps are only
  // seek/display metadata, so same-millisecond events stay addressable.
  const [replay, setReplay] = React.useState<{
    session: ReplaySession;
    cursor: number;
    playing: boolean;
    speed: ReplaySpeed;
    errorsOnly: boolean;
  } | null>(null);
  const [historyFocus, setHistoryFocus] = React.useState<string | null>(null);

  const list = state.list;
  const detail = state.detail;
  // R3-F03: during Replay every workspace surface consumes the causal
  // projection — the immutable frame derived from the event prefix — never
  // the live detail object whose final records would leak future state
  // (retained receipts, future approvals, final output, pending choices).
  const frameDetail: MuxBotDetail | null =
    detail !== null && replay !== null
      ? { ...detail, ...buildReplayDetail(detail, replay.session.job, replay.session.invocations, replay.session.events, replay.cursor) }
      : detail;
  // Replay name context (human captions) + per-bot outcome glyphs at the
  // cursor — both pure derivations from the same durable event prefix.
  const replayCtx: LedgerContext | null = React.useMemo(
    () =>
      detail !== null && replay !== null
        ? { bots: detail.bots, offices: detail.offices, links: detail.links, jobs: [replay.session.job], jobIndex: [] }
        : null,
    [detail, replay],
  );
  const replaySignals = React.useMemo(
    () => (replay === null ? undefined : replaySignalsAt(replay.session.events, replay.cursor)),
    [replay],
  );
  const isQuarantinedTradingProject = detail !== null && isBuiltInTradingProject(detail.project);
  const enabledTools = new Set(detail?.project.enabledToolIds ?? []);
  const toolRows = (state.tools ?? []).filter((tool) => tool.id !== 'scene' && !isReservedTradingWorkspaceToolId(tool.id));
  const toolTabs = isQuarantinedTradingProject
    ? []
    : [
        ...(!toolRows.some((t) => t.id === 'output') ? [{ id: 'output', label: 'Results' }] : []),
        ...toolRows.filter((tool) => tool.implemented && (tool.id === 'output' || enabledTools.has(tool.id))),
      ];
  const activeJobs = detail && !isQuarantinedTradingProject
    ? detail.jobs.filter((j) => ['queued', 'running', 'waiting-approval', 'waiting-user', 'paused', 'pause-requested', 'cancelling'].includes(j.state)).length
    : 0;

  // Quarantined Trading projects render a simple unavailable state; other projects keep the Office landing.
  const projectId = detail?.project.id ?? null;
  React.useEffect(() => {
    setSelection({ kind: 'project' });
    setDrawer(null);
    setSelectedJobId(null);
    setView('office');
    setLiveSeen(false);
    setToolsOpen(false);
    setAddOfficeOpen(false);
    setReplay(null);
  }, [projectId]);

  React.useEffect(() => {
    if (!reportNavigation || !state.api) return;
    if (projectId !== reportNavigation.projectId) {
      if (selectingReport.current === reportNavigation.projectId) return;
      selectingReport.current = reportNavigation.projectId;
      void state.call(api => api.selectProject(reportNavigation.projectId)).then(result => {
        selectingReport.current = null;
        if (!result) {
          setReportNavigationError('The report workspace is no longer available.');
          onReportNavigated?.();
        }
      });
      return;
    }
    if (detail && isBuiltInTradingProject(detail.project)) {
      setReportNavigationError(BUILT_IN_TRADING_UNAVAILABLE_MESSAGE);
      onReportNavigated?.();
      return;
    }
    if (!detail?.offices.some(o => o.id === reportNavigation.officeId && !isBuiltInTradingOffice(o))) {
      setReportNavigationError('The report office is no longer available.');
      onReportNavigated?.();
      return;
    }
    setReportNavigationError(null);
    setReplay(null);
    setSelection({kind: 'office', id: reportNavigation.officeId});
    setSelectedJobId(reportNavigation.jobId);
    setView('output');
    onReportNavigated?.();
  }, [reportNavigation, projectId, detail, state.api, state.call, onReportNavigated]);

  // Replay playback: the cursor advances event-by-event, time-paced for
  // sparse stretches and index-paced through same-ms clusters so every event
  // is visited. Read-only — no IPC, no provider, no mutation.
  React.useEffect(() => {
    if (replay === null || !replay.playing) return;
    if (replay.speed === 'instant') {
      setReplay((r) => (r === null ? r : { ...r, cursor: r.session.events.length - 1, playing: false }));
      return;
    }
    const t = setInterval(() => {
      setReplay((r) => {
        if (r === null) return r;
        const last = r.session.events.length - 1;
        const baseMs = Date.parse(r.session.events[r.cursor]?.at ?? r.session.events[0].at);
        const paced = cursorToIndex(r.session.events, baseMs + 50 * (typeof r.speed === 'number' ? r.speed : 5));
        const next = Math.min(last, Math.max(r.cursor + 1, paced));
        return { ...r, cursor: next, playing: next >= last ? false : r.playing };
      });
    }, 50);
    return () => clearInterval(t);
  }, [replay === null, replay?.playing, replay?.speed]);

  const openReplay = React.useCallback(
    async (jobId: string, eventId?: string) => {
      const api = state.api;
      if (api === null || projectId === null) return;
      const [jd, ev] = await Promise.all([
        api.jobDetail({ projectId, jobId }),
        api.activity({ projectId, jobId }),
      ]);
      if (!jd.ok || !ev.ok) return;
      const session = makeSession(jd.value.job, jd.value.invocations, ev.value);
      if (session === null) return;
      let cursor = session.events.length - 1;
      if (eventId !== undefined) {
        const i = session.events.findIndex((e) => e.eventId === eventId);
        if (i >= 0) cursor = i;
      }
      // R2-02: replay mounts a read-only surface — every live mutation dialog
      // is closed before the replay view appears.
      setDrawer(null);
      setToolsOpen(false);
      setAddOfficeOpen(false);
      setNewOpen(false);
      setView((current) => current === 'live' ? 'live' : 'office');
      setReplay({ session, cursor, playing: false, speed: 1, errorsOnly: false });
    },
    [state.api, projectId],
  );

  const openHistoryEvent = React.useCallback((eventId: string) => {
    setHistoryFocus(eventId);
    setView('activity');
  }, []);

  if (!state.available) {
    return (
      <div className="muxbot-stage">
        <h2>{t.muxBotStageTitle}</h2>
        <p className="muted">MuxBot is not available in this build.</p>
      </div>
    );
  }

  const nav = <ProjectNav state={state} readOnly={replay !== null || view === 'live'} onNew={() => setNewOpen(true)} />;
  const openJob = (jobId: string | null) => {
    setSelectedJobId(jobId);
    if (jobId) setView('tasks');
  };
  const openTool = (v: View) => setView((cur) => (cur === v ? 'office' : v));
  /** Reference-C laptop click → existing Output surface, exact invocation. */
  const openOutput = (scope: { readonly invocationId: string }) => {
    setFocusInvId(scope.invocationId);
    setView('output');
  };
  /** Portrait clicks in Tasks/Activity → office view with the bot selected. */
  const selectBot = (botId: string) => {
    setView('office');
    handleSelect({ kind: 'bot', id: botId });
  };
  /** Instruction artifacts preview in the contextual drawer — it lives on
   * the office scene, so opening one brings the scene forward first. */
  const openArtifact = (artifact: MuxBotArtifact) => {
    setView('office');
    setDrawer({ kind: 'artifact', artifact });
  };
  /** Selecting an already-selected entity opens its drawer; a different
   * entity just moves selection. Project clicks close the drawer. */
  const handleSelect = (sel: Selection) => {
    const same = JSON.stringify(sel) === JSON.stringify(selection);
    setSelection(sel);
    if (sel.kind === 'project') {
      setDrawer(null);
    } else if (same) {
      setDrawer(sel);
    }
  };

  return (
    <div className="mb-shell">
      {navSlot ? createPortal(nav, navSlot) : <aside className="mb-navside">{nav}</aside>}
      <div className="mb-col">
        {reportNavigationError && <p role="alert">{reportNavigationError} <button type="button" className="btn" onClick={() => setReportNavigationError(null)}>Dismiss</button></p>}
        <header className="mb-deck">
          {/* Pass-05 §05: two rows — ROW A carries the studio/selection
              summary; ROW B is a dedicated tab strip so all seven default
              labels fit at 1280px with zero horizontal scrolling. */}
          <div className="mb-deck-row mb-deck-summary">
            <div className="mb-deck-project">
              <strong className="mb-deck-name">{detail ? detail.project.name : 'MuxBot'}</strong>
              {detail ? (
                <span className="mb-deck-stats muted small">
                  {isQuarantinedTradingProject
                    ? BUILT_IN_TRADING_UNAVAILABLE_LABEL
                    : replay
                      ? 'Historical replay'
                      : `${detail.offices.length} offices · ${detail.bots.length} bots · ${activeJobs ? 'Studio running' : 'Studio idle'}`}
                </span>
              ) : (
                <span className="mb-deck-stats muted small">No project selected</span>
              )}
            </div>
            <span className="mb-deck-status muted small">
              {codeRunning ? t.muxBotCodeRunning : null}
              {codeRunning && approvalPending ? ' ' : null}
              {approvalPending ? t.muxBotApprovalWaiting : null}
            </span>
            {detail && view !== 'live' && !isQuarantinedTradingProject ? (
              <SelectionStrip
                state={state}
                detail={detail}
                selection={selection}
                onDetails={() => setDrawer(selection)}
                control={
                  replay === null
                    ? {
                        toggleBot: (bot) => void state.call((api) => api.botControl({ projectId: detail.project.id, botId: bot.id, action: bot.enabled ? 'stop' : 'run' })),
                        toggleOffice: (office) => void state.call((api) => api.officeControl({ projectId: detail.project.id, officeId: office.id, action: office.enabled ? 'stop' : 'run' })),
                      }
                    : undefined
                }
              />
            ) : null}
            {detail && !isQuarantinedTradingProject && <div className="mb-settings-actions">
              <button type="button" className="btn" onClick={() => setDrawer({kind:'project'})}>Project settings</button>
              <label className="mb-office-picker">Office settings<select aria-label="Office settings and report recipient" className="mb-select" value={selection.kind === 'office' ? selection.id : ''} onChange={e => { if (e.target.value) { const selected = {kind:'office' as const,id:e.target.value}; setSelection(selected); setDrawer(selected); } }}>
                <option value="">Choose office</option>{detail.offices.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select></label>
              {selection.kind === 'office' && <button type="button" className="btn" onClick={() => setDrawer(selection)}>Open office settings</button>}
            </div>}
            <button
              type="button"
              className="mb-deck-collapse"
              aria-label={deckCollapsed ? 'Expand tabs' : 'Collapse tabs'}
              title={deckCollapsed ? 'Expand tabs' : 'Collapse tabs'}
              onClick={() => setDeckCollapsed((v) => !v)}
            >
              <Icon name={deckCollapsed ? 'chevron-down' : 'chevron-back'} size={13} />
            </button>
          </div>
          {!deckCollapsed && !isQuarantinedTradingProject ? (
            <TabsRow
              view={view}
              toolTabs={toolTabs}
              toolsOpen={toolsOpen}
              activeJobs={activeJobs}
              showTools={detail !== null && view !== 'live' && replay === null}
              onOpen={(v) => { if (v === 'live') { setLiveSeen(true); setToolsOpen(false); setAddOfficeOpen(false); setNewOpen(false); setDrawer(null); setView('live'); } else if (v === 'office') setView(v); else openTool(v); }}
              onToolsToggle={() => setToolsOpen((v) => !v)}
            />
          ) : null}
        </header>

        {toolsOpen && detail && replay === null && !isQuarantinedTradingProject ? (
          <ToolsDialog state={state} detail={detail} tools={toolRows} onClose={() => setToolsOpen(false)} />
        ) : null}

        <div className="mb-main">
          {detail && !isQuarantinedTradingProject && <ContextDrawer state={state} detail={frameDetail ?? detail} drawer={drawer} onSelect={handleSelect} onClose={() => setDrawer(null)} readOnly={replay !== null} />}
          {detail ? (
            isQuarantinedTradingProject ? (
              <div className="muxbot-stage mb-trading-unavailable" role="status" aria-label={BUILT_IN_TRADING_UNAVAILABLE_LABEL}>
                <h2>{detail.project.name}</h2>
                <p className="muted">{BUILT_IN_TRADING_UNAVAILABLE_LABEL}</p>
                <p className="muted small">Built-in Trading Studio is temporarily disabled in this build. Select or create a Coding or Custom Studio project from the sidebar.</p>
              </div>
            ) : view === 'office' || view === 'live' ? (
              // F11: replay controls stack ABOVE the scene — the wrap is a
              // column during replay, with the world + drawer in a row body.
              <div className={replay === null ? 'mb-scene-wrap' : 'mb-scene-wrap mb-scene-replay'}>
                {replay !== null ? (
                  <ReplayBar
                    session={replay.session}
                    ctx={replayCtx ?? { bots: [], offices: [], links: [], jobs: [], jobIndex: [] }}
                    cursorIdx={replay.cursor}
                    playing={replay.playing}
                    speed={replay.speed}
                    errorsOnly={replay.errorsOnly}
                    onSeek={(i) => setReplay((r) => (r === null ? r : { ...r, cursor: Math.max(0, Math.min(r.session.events.length - 1, i)), playing: false }))}
                    onTogglePlay={() => setReplay((r) => (r === null ? r : { ...r, playing: !r.playing }))}
                    onRestart={() => setReplay((r) => (r === null ? r : { ...r, cursor: 0, playing: r.playing }))}
                    onPrev={() => setReplay((r) => (r === null ? r : { ...r, cursor: Math.max(0, r.cursor - 1), playing: false }))}
                    onNext={() => setReplay((r) => (r === null ? r : { ...r, cursor: Math.min(r.session.events.length - 1, r.cursor + 1), playing: false }))}
                    onSpeed={(s) =>
                      setReplay((r) =>
                        r === null
                          ? r
                          : s === 'instant'
                            ? { ...r, speed: s, cursor: r.session.events.length - 1, playing: false }
                            : { ...r, speed: s },
                      )
                    }
                    onErrorsOnly={() => setReplay((r) => (r === null ? r : { ...r, errorsOnly: !r.errorsOnly }))}
                    onJumpError={(i) => setReplay((r) => (r === null ? r : { ...r, cursor: i, playing: false }))}
                    onExit={() => setReplay(null)}
                  />
                ) : null}
                {liveSeen ? <MissionControl key={detail.project.id} detail={detail} api={state.api} active={view === 'live'} replay={replay} onReplay={(jobId, eventId) => void openReplay(jobId, eventId)} /> : null}
                <div className="mb-mission-office" hidden={view === 'live'}>
                {(() => {
                  if (replay === null) {
                    return (
                      <>
                        <MuxBotWorld
                          state={state}
                          detail={detail}
                          selected={selection}
                          onSelect={handleSelect}
                          onAddOffice={() => setAddOfficeOpen(true)}
                          onOpenOutput={openOutput}
                          onOpenEvent={openHistoryEvent}
                          onReplayFrom={(jobId, eventId) => void openReplay(jobId, eventId)}
                        />
                      </>
                    );
                  }
                  const ctx: LedgerContext = replayCtx ?? { bots: detail.bots, offices: detail.offices, links: detail.links, jobs: [replay.session.job], jobIndex: [] };
                  const cursor = replay.cursor;
                  const replayDetail = frameDetail ?? detail;
                  return (
                    <div className="mb-scene-body">
                      <MuxBotWorld
                        state={state}
                        detail={replayDetail}
                        selected={selection}
                        onSelect={handleSelect}
                        onAddOffice={() => undefined}
                        onOpenOutput={openOutput}
                        pulsesOverride={replayPulsesAt(replay.session.events, ctx, Math.max(0, cursor))}
                        signals={replaySignals}
                        readOnly
                      />
                    </div>
                  );
                })()}
                </div>
              </div>
            ) : (
              <section className="mb-view" aria-label={view}>
                {view === 'tasks' ? <TasksPanel state={state} detail={frameDetail ?? detail} selectedJobId={selectedJobId} onSelectJob={setSelectedJobId} onOpenArtifact={openArtifact} onSelectBot={selectBot} onReplay={(jobId) => void openReplay(jobId)} readOnly={replay !== null} /> : null}
                {view === 'activity' ? <ActivityPanel state={state} detail={frameDetail ?? detail} onSelectBot={selectBot} onReplay={(jobId, eventId) => void openReplay(jobId, eventId)} focusEventId={historyFocus} onConsumeFocus={() => setHistoryFocus(null)} frozen={replay !== null} /> : null}
                {view === 'files' ? <FilesPanel state={state} detail={frameDetail ?? detail} onBind={() => setDrawer({ kind: 'project' })} /> : null}
                {view === 'output' ? <OutputPanel state={state} detail={frameDetail ?? detail} focusInvocationId={focusInvId} initialJobId={selectedJobId} readOnly={replay !== null} /> : null}
                {view === 'tests' ? <TestsPanel detail={frameDetail ?? detail} /> : null}
              </section>
            )
          ) : (
            <div className="muxbot-stage">
              <h2>{t.muxBotStageTitle}</h2>
              <p className="muted">
                {list && list.projects.length === 0 ? 'Create a project from the sidebar to open your first office.' : 'Select a project from the sidebar.'}
              </p>
            </div>
          )}
        </div>

        {detail && !isQuarantinedTradingProject ? (
          <footer className="mb-footer">
            {replay === null && view !== 'live' ? (
              <>
                <ApprovalStrip state={state} approvals={state.approvals} detail={detail} />
                <TaskBar state={state} detail={detail} onSelectJob={openJob} onOpenArtifact={openArtifact} />
              </>
            ) : (
              <div className="mb-replay-foot muted small" role="note">
                {replay ? 'Replay mode — live controls resume when you exit replay.' : 'Live telemetry is read-only. Open Office to control Studio.'}
              </div>
            )}
          </footer>
        ) : null}
      </div>

      {addOfficeOpen && detail && replay === null && !isQuarantinedTradingProject ? <AddOfficeDialog state={state} onClose={() => setAddOfficeOpen(false)} /> : null}
      {newOpen && replay === null ? (
        <NewProjectDialog
          state={state}
          onCreated={() => {
            setSelection({ kind: 'project' });
            setView('office');
          }}
          onClose={() => setNewOpen(false)}
        />
      ) : null}
    </div>
  );
}
