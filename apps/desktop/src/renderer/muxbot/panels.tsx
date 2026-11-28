// MuxBot bottom panels (contract §16/§24): task composer, task list with
// honest state + controls, approval banners, activity feed, and the bounded
// Files / Output / Tests tool surfaces.

import * as React from 'react';
import { ResultsPanel } from './results.js';
import {
  MUXBOT_LIMITS,
  type MuxBotActivityEvent,
  type MuxBotArtifact,
  type MuxBotDetail,
  type MuxBotInvocation,
  type MuxBotJob,
  type MuxBotRoutePreview,
  type MuxBotTaskRequest,
} from '../../muxbot/contracts.js';
import type { MuxBotState, PendingApprovalRow } from './state.js';
import type { Selection } from './scene.js';
import { BotAvatar } from './bot-avatar.js';
import { MuxActivityAvatar } from './activity-avatar.js';
import { receiptDisplayState } from '../wave1-presentation.js';
import { HistoryPanel, UsagePanel } from './history.js';
import { Icon } from '../primitives.js';
import { LiveStatus, extractToolReceiptFacts, type LiveSignals } from '../live-progress.js';
import { en } from '../locales/en.js';

let reqSeq = 0;
const nextClientRequestId = () => `ui-${Date.now().toString(36)}-${(++reqSeq).toString(36)}`;

/** Truthful run-state label for the composer's status chip. */
export function runStateLabel(job: MuxBotJob): { text: string; cls: string } {
  switch (job.state) {
    case 'queued':
      return { text: 'Queued', cls: 'queued' };
    case 'running':
    case 'pause-requested':
    case 'cancelling':
      return { text: 'Working', cls: 'running' };
    case 'waiting-approval':
      return { text: 'Waiting approval', cls: 'waiting' };
    case 'waiting-user':
      return { text: 'Needs input', cls: 'waiting' };
    case 'paused':
      return { text: 'Paused', cls: 'waiting' };
    case 'completed':
      return { text: 'Done', cls: 'done' };
    case 'failed':
      return { text: 'Error', cls: 'error' };
    case 'cancelled':
      return { text: 'Cancelled', cls: 'error' };
    case 'interrupted':
      return { text: 'Interrupted', cls: 'error' };
    default:
      return { text: 'Unknown', cls: 'error' };
  }
}

// ── Studio composer (Pass-04 §06) ────────────────────────────────────────────
// ONE multiline Studio instruction. Enter inserts a newline, Ctrl+Enter runs.
// Text beyond the inline objective limit must stage as a durable artifact —
// never silently truncated. While a job is active the button is a red Stop.

export function TaskBar({
  state,
  detail,
  onSelectJob,
  onOpenArtifact,
}: {
  readonly state: MuxBotState;
  readonly detail: MuxBotDetail;
  readonly onSelectJob: (jobId: string) => void;
  readonly onOpenArtifact: (artifact: MuxBotArtifact) => void;
}): JSX.Element {
  const [objective, setObjective] = React.useState('');
  const [targetMode, setTargetMode] = React.useState<'team' | 'office' | 'bot'>('team');
  const [targetOfficeId, setTargetOfficeId] = React.useState<string>('');
  const [targetBotId, setTargetBotId] = React.useState<string>('');
  const [workerIds, setWorkerIds] = React.useState<readonly string[]>([]);
  const [advisorIds, setAdvisorIds] = React.useState<readonly string[]>([]);
  const [partsOpen, setPartsOpen] = React.useState(false);
  const [deckCollapsed, setDeckCollapsed] = React.useState<boolean>(() => {
    try {
      return globalThis.localStorage?.getItem('muxbot.commandDeck') === 'collapsed';
    } catch {
      return false;
    }
  });
  const [preview, setPreview] = React.useState<MuxBotRoutePreview | null>(null);
  const [staged, setStaged] = React.useState<MuxBotArtifact | null>(null);
  const [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false);

  const workOffices = detail.offices.filter((o) => o.type === 'work');
  const targetOffice =
    targetMode === 'bot'
      ? null
      : workOffices.find((o) => o.id === targetOfficeId) ?? null;
  const management =
    detail.offices.find((o) => o.id === targetOffice?.parentManagementOfficeId && o.enabled) ??
    detail.offices.find((o) => o.type === 'management' && o.enabled) ??
    null;
  const workers = targetOffice ? detail.bots.filter((b) => b.officeId === targetOffice.id && b.roleId === 'worker' && b.enabled) : [];
  const advisors = management ? detail.bots.filter((b) => b.officeId === management.id && b.roleId === 'advisor' && b.enabled) : [];

  const activeJob = detail.jobs.find((j) => ACTIVE.includes(j.state)) ?? null;
  const overLimit = new TextEncoder().encode(objective).length > MUXBOT_LIMITS.objective;

  const request = (objectiveText: string, artifactId: string | null): MuxBotTaskRequest => ({
    projectId: detail.project.id,
    clientRequestId: nextClientRequestId(),
    objective: objectiveText,
    instructionArtifactId: artifactId,
    targetMode,
    targetOfficeId: targetMode === 'office' ? targetOfficeId || null : null,
    targetBotId: targetMode === 'bot' ? targetBotId || null : null,
    selectedWorkerIds: targetOffice ? workerIds.filter((id) => workers.some((w) => w.id === id)) : [],
    advisorIds: advisorIds.filter((id) => advisors.some((a) => a.id === id)),
  });

  const stageArtifact = async (): Promise<MuxBotArtifact | null> => {
    const res = await state.call((api) =>
      api.artifactPut({ projectId: detail.project.id, name: 'Studio instructions.md', content: objective }),
    );
    // state.call swallows errors to undefined — res is the artifact or undefined.
    return (res as MuxBotArtifact | undefined) ?? null;
  };

  const submit = () => {
    if (busyRef.current || activeJob !== null) return;
    if (objective.trim() === '' && staged === null) return;
    busyRef.current = true;
    setBusy(true);
    void (async () => {
      let artifact = staged;
      let objectiveText = objective.trim();
      if (overLimit && artifact === null) {
        artifact = await stageArtifact();
        if (artifact === null) return;
        // Honest concise handle for lists/titles — the artifact is the brief.
        objectiveText =
          objective.split('\n').map((l) => l.trim()).find((l) => l !== '')?.slice(0, 80) ??
          'Studio instructions';
      }
      const job = await state.call((api) => api.taskStart(request(objectiveText, artifact?.id ?? null)));
      if (job) {
        setObjective('');
        setStaged(null);
        setPreview(null);
        onSelectJob(job.id);
      }
    })().finally(() => {
      busyRef.current = false;
      setBusy(false);
    });
  };

  const stop = () => {
    if (busyRef.current || activeJob === null) return;
    busyRef.current = true;
    setBusy(true);
    void state
      .call((api) => api.taskControl({ projectId: detail.project.id, jobId: activeJob.id, action: 'cancel' }))
      .finally(() => {
        busyRef.current = false;
        setBusy(false);
      });
  };

  const runPreview = () => {
    if (busyRef.current || (objective.trim() === '' && staged === null)) return;
    busyRef.current = true;
    setBusy(true);
    void state.call((api) => api.taskPreview(request(objective.trim(), staged?.id ?? null))).then((p) => {
      busyRef.current = false;
      setBusy(false);
      if (p) setPreview(p);
    });
  };

  const latestJob = detail.jobs[0] ?? null;
  const runChip = activeJob !== null ? runStateLabel(activeJob) : latestJob ? runStateLabel(latestJob) : null;
  const partCount = workerIds.length + advisorIds.length;

  // Collapsible command deck (Pass-06 §06): pure presentation — draft text,
  // staged artifact and participant picks live in this component's state, so
  // collapsing hides the body without discarding anything (zero model calls,
  // zero task mutations). Preference persists via localStorage — cheap, no
  // store migration.
  const toggleDeck = () =>
    setDeckCollapsed((v) => {
      const next = !v;
      try {
        globalThis.localStorage?.setItem('muxbot.commandDeck', next ? 'collapsed' : 'expanded');
      } catch { /* storage unavailable — session-local only */ }
      return next;
    });

  /** The one primary action — explicit scope label, same in both deck modes. */
  const primaryAction =
    activeJob !== null ? (
      <button
        type="button"
        className="btn mb-stop-btn"
        disabled={busy || activeJob.state === 'cancelling'}
        onClick={stop}
      >
        {activeJob.state === 'cancelling' ? 'Stopping…' : activeJob.targetMode === 'team' ? 'Stop Studio' : 'Stop run'}
      </button>
    ) : (
      <button
        type="button"
        className="btn btn-primary mb-run-btn"
        disabled={busy || (objective.trim() === '' && staged === null)}
        onClick={submit}
      >
        Run task
      </button>
    );

  return (
    <div className={`mb-composer${deckCollapsed ? ' mb-deck-collapsed' : ''}`}>
      <div className="mb-composer-head">
        <span className="mb-composer-for" title={detail.project.name}>
          {detail.project.name}
        </span>
        {/* §11: the Studio command is addressed to Management/Manager, not a
            random seat — direct modes stay available as explicit options. */}
        <span className="muted small">To</span>
        <select className="mb-select" value={targetMode} onChange={(e) => { setTargetMode(e.target.value as 'team' | 'office' | 'bot'); setWorkerIds([]); setAdvisorIds([]); }} disabled={activeJob !== null}>
          <option value="team">Management</option>
          <option value="office">Direct office</option>
          <option value="bot">Direct bot</option>
        </select>
        {targetMode === 'office' ? (
          <select className="mb-select" value={targetOfficeId} onChange={(e) => { setTargetOfficeId(e.target.value); setWorkerIds([]); }} title="Target office" disabled={activeJob !== null}>
            <option value="">Choose office</option>
            {workOffices.map((o) => (
              <option key={o.id} value={o.id}>{o.name || 'Work Office'}</option>
            ))}
          </select>
        ) : null}
        {targetMode === 'bot' ? (
          <select className="mb-select" value={targetBotId} onChange={(e) => { setTargetBotId(e.target.value); }} title="Target bot" disabled={activeJob !== null}>
            <option value="">Choose bot</option>
            {detail.bots
              .filter((b) => b.roleId !== 'coordinator')
              .map((b) => (
                <option key={b.id} value={b.id}>{b.name} — {b.roleId}</option>
              ))}
          </select>
        ) : null}
        {runChip ? (
          <span className={`mb-runchip mb-runchip-${runChip.cls}`} role="status" title={activeJob ? 'A run is active' : 'Latest run'}>
            {deckCollapsed && activeJob === null ? `Last run: ${runChip.text}` : runChip.text}
          </span>
        ) : null}
        {deckCollapsed && staged !== null ? (
          <button type="button" className="mb-artchip-inline" title={`Open the staged instruction artifact · ${staged.bytes} bytes`} onClick={() => onOpenArtifact(staged)}>
            {staged.name}
          </button>
        ) : null}
        <span className="mb-composer-tail">
          {deckCollapsed ? primaryAction : null}
          <button
            type="button"
            className="mb-deck-toggle"
            aria-expanded={!deckCollapsed}
            aria-label={deckCollapsed ? 'Expand command deck' : 'Collapse command deck'}
            title={deckCollapsed ? 'Expand command deck' : 'Collapse command deck'}
            onClick={toggleDeck}
          >
            <Icon name={deckCollapsed ? 'chevron-up' : 'chevron-down'} size={13} />
          </button>
        </span>
      </div>
      {!deckCollapsed && staged !== null ? (
        <div className="mb-artchip">
          <button type="button" className="mb-artchip-name" title="Open the staged instruction artifact" onClick={() => onOpenArtifact(staged)}>
            {staged.name}
          </button>
          <span className="mb-artchip-size">{Math.max(1, Math.ceil(staged.bytes / 1024))} KB</span>
          <button
            type="button"
            className="mb-link"
            disabled={activeJob !== null}
            title="Remove the staged artifact"
            onClick={() =>
              void state.call((api) => api.artifactDelete({ projectId: detail.project.id, artifactId: staged.id })).then(() => setStaged(null))
            }
          >
            Remove
          </button>
        </div>
      ) : null}
      {deckCollapsed ? null : (
      <div className="mb-composer-body">
        <textarea
          className="mb-input mb-composer-input mb-composer-area"
          placeholder={activeJob !== null ? 'A run is active — Stop it to start another.' : 'One Studio instruction… (Ctrl+Enter to Run)'}
          value={objective}
          rows={4}
          disabled={activeJob !== null}
          onChange={(e) => setObjective(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.repeat && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="mb-composer-actions">
          {targetMode !== 'bot' && (workers.length > 0 || advisors.length > 0) ? (
            <button
              type="button"
              className={`btn mb-parts-toggle${partsOpen ? ' active' : ''}`}
              aria-expanded={partsOpen}
              title="Pick participants — empty means every enabled seat in the route"
              onClick={() => setPartsOpen((v) => !v)}
            >
              Participants{partCount ? ` (${partCount})` : ''}
            </button>
          ) : null}
          <button type="button" className="btn" disabled={busy || (objective.trim() === '' && staged === null)} onClick={runPreview}>
            Preview
          </button>
          {primaryAction}
          <span className="muted small mb-composer-hint">Ctrl+Enter runs · Enter adds a line</span>
        </div>
      </div>
      )}
      {!deckCollapsed && preview ? (
        <div className="mb-preview" role="status">
          {preview.ok ? (
            <>
              <strong>{preview.participantCount}</strong> participant{preview.participantCount === 1 ? '' : 's'} ·{' '}
              <strong>{preview.invocationCount}</strong> invocation{preview.invocationCount === 1 ? '' : 's'}
              {preview.jevCount ? ` · ${preview.jevCount} decision` : ''}
              <ol className="mb-preview-steps">
                {preview.steps.map((s, i) => (
                  <li key={i}>
                    <span className="mb-preview-kind">{s.kind}</span> {s.botName ?? s.officeName} <span className="muted">({s.stage})</span>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <span className="mb-error-text">{preview.error ?? 'This task cannot start.'}</span>
          )}
          <button type="button" className="mb-link" onClick={() => setPreview(null)}>close</button>
        </div>
      ) : null}
      {!deckCollapsed && partsOpen && (workers.length > 0 || advisors.length > 0) ? (
        <div className="mb-parts" role="group" aria-label="Participants">
          {workers.length > 0 ? <span className="mb-field-label">Workers</span> : null}
          {workers.map((w) => {
            const on = workerIds.includes(w.id);
            return (
              <button
                key={w.id}
                type="button"
                className={`mb-chip${on ? ' active' : ''}`}
                aria-pressed={on}
                title={`${w.roleId} · ${w.name}`}
                onClick={() => setWorkerIds((prev) => (on ? prev.filter((x) => x !== w.id) : [...prev, w.id]))}
              >
                {w.name}
              </button>
            );
          })}
          {advisors.length > 0 ? <span className="mb-field-label">Advisors</span> : null}
          {advisors.map((a) => {
            const on = advisorIds.includes(a.id);
            return (
              <button
                key={a.id}
                type="button"
                className={`mb-chip${on ? ' active' : ''}`}
                aria-pressed={on}
                title={`advisor · ${a.name}`}
                onClick={() => setAdvisorIds((prev) => (on ? prev.filter((x) => x !== a.id) : [...prev, a.id]))}
              >
                {a.name}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

// ── Approvals ─────────────────────────────────────────────────────────────

/** Approval cards + explicit user-choice tasks (waiting-user) — both are
 * actionable blocks; neither waits for the user to open the Tasks view. */
export function ApprovalStrip({ state, approvals, detail }: { state: MuxBotState; approvals: readonly PendingApprovalRow[]; detail: MuxBotDetail }): JSX.Element | null {
  const pendingUsers = detail.jobs.filter((j) => j.pendingUser !== null && (j.state === 'waiting-user' || j.state === 'pause-requested'));
  if (approvals.length === 0 && pendingUsers.length === 0) return null;
  return (
    <div className="mb-approvals" role="alert">
      {pendingUsers.map((j) => (
        <div key={j.id} className="mb-approval mb-approval-choice">
          <strong>{j.pendingUser!.kind === 'choose-office' ? 'Choose an office' : 'Choose a worker'}</strong>
          <span className="mb-approval-detail">{j.objective.slice(0, 160)}</span>
          <span className="mb-approval-choices">
            {j.pendingUser!.options.map((o) => (
              <button
                key={o.id}
                type="button"
                className="btn"
                onClick={() => void state.call((api) => api.taskResolve({ projectId: j.projectId, jobId: j.id, optionId: o.id }))}
              >
                {o.label}
              </button>
            ))}
          </span>
        </div>
      ))}
      {approvals.map((a) => (
        <div key={a.approval.approvalId} className="mb-approval">
          <strong>{a.approval.title}</strong>
          {a.approval.detail ? <span className="mb-approval-detail">{a.approval.detail.slice(0, 400)}</span> : null}
          <span className="mb-approval-choices">
            {a.approval.choices.map((c) => (
              <button
                key={c.id}
                type="button"
                className="btn"
                onClick={() =>
                  void state.call((api) =>
                    api.decide({
                      projectId: a.projectId,
                      jobId: a.jobId,
                      invocationId: a.invocationId,
                      approvalId: a.approval.approvalId,
                      choice: c.id,
                    }),
                  )
                }
              >
                {c.label}
              </button>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

// ── Tasks panel ───────────────────────────────────────────────────────────

const ACTIVE: readonly string[] = ['queued', 'running', 'waiting-approval', 'waiting-user', 'pause-requested', 'paused', 'cancelling'];

export function TasksPanel({
  state,
  detail,
  selectedJobId,
  onSelectJob,
  onOpenArtifact,
  onSelectBot,
  onReplay,
  readOnly = false,
}: {
  readonly state: MuxBotState;
  readonly detail: MuxBotDetail;
  readonly selectedJobId: string | null;
  readonly onSelectJob: (jobId: string | null) => void;
  readonly onOpenArtifact: (artifact: MuxBotArtifact) => void;
  readonly onSelectBot?: ((botId: string) => void) | undefined;
  readonly onReplay?: ((jobId: string) => void) | undefined;
  /** R3-F02: Replay is read-only across the whole workspace — every live
   * mutation affordance (Pin, pendingUser choices, task control) is inert. */
  readonly readOnly?: boolean;
}): JSX.Element {
  return (
    <div className="mb-panel-list" role="list" aria-label="Tasks">
      {detail.jobs.length === 0 ? <p className="muted small mb-panel-empty">No tasks yet. Use the bar above to start one.</p> : null}
      {detail.jobs.map((job) => (
        <JobRow key={job.id} state={state} job={job} detail={detail} open={selectedJobId === job.id} onToggle={() => onSelectJob(selectedJobId === job.id ? null : job.id)} onOpenArtifact={onOpenArtifact} onSelectBot={onSelectBot} onReplay={onReplay} readOnly={readOnly} />
      ))}
    </div>
  );
}

/** §14: human operation verbs per step kind/role. */
function opLabel(s: MuxBotJob['route'][number]): string {
  if (s.kind === 'relay') return 'Handoff';
  if (s.kind === 'jev-choice') return 'Choice';
  switch (s.role) {
    case 'advisor': return 'Advise';
    case 'manager': return s.stage === 'final' || s.stage === 'summarize' ? 'Summarize' : 'Plan';
    case 'supervisor': return 'Aggregate';
    case 'coordinator': return 'Coordinate';
    default: return 'Execute';
  }
}

/** §14: consecutive route steps sharing an office collapse into one named
 * workflow section — Management dispatch, Work offices, Management final. */
function workflowSections(job: MuxBotJob, detail: MuxBotDetail): { key: string; officeId: string; label: string; steps: MuxBotJob['route'] }[] {
  const officeName = (id: string) => detail.offices.find((o) => o.id === id)?.name ?? job.snapshot.offices[id]?.name ?? 'Office';
  const officeType = (id: string) => detail.offices.find((o) => o.id === id)?.type ?? job.snapshot.offices[id]?.type;
  const sections: { key: string; officeId: string; label: string; steps: MuxBotJob['route'] }[] = [];
  for (const s of job.route) {
    const last = sections[sections.length - 1];
    if (!last || last.officeId !== s.officeId) {
      const mgmt = officeType(s.officeId) === 'management';
      sections.push({
        key: `${s.officeId}-${sections.length}`,
        officeId: s.officeId,
        label: mgmt ? (sections.length === 0 ? 'Management' : 'Management — final') : `Work office — ${officeName(s.officeId)}`,
        steps: [],
      });
    }
    sections[sections.length - 1].steps.push(s);
  }
  return sections;
}

function JobRow({
  state,
  job,
  detail,
  open,
  onToggle,
  onOpenArtifact,
  onSelectBot,
  onReplay,
  readOnly = false,
}: {
  readonly state: MuxBotState;
  readonly job: MuxBotJob;
  readonly detail: MuxBotDetail;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onOpenArtifact: (artifact: MuxBotArtifact) => void;
  readonly onSelectBot?: ((botId: string) => void) | undefined;
  readonly onReplay?: ((jobId: string) => void) | undefined;
  readonly readOnly?: boolean;
}): JSX.Element {
  const active = ACTIVE.includes(job.state);
  const artifact = job.instructionArtifactId !== null
    ? detail.artifacts.find((a) => a.id === job.instructionArtifactId) ?? null
    : null;
  const botName = (id: string | null) => (id ? job.snapshot.bots[id]?.name ?? detail.bots.find((b) => b.id === id)?.name ?? id : null);
  return (
    <div className={`mb-job mb-job-${job.state}`}>
      <div className="mb-job-headwrap">
      <button type="button" className="mb-job-head" onClick={onToggle} aria-expanded={open}>
        <span className={`mb-state mb-state-${job.state}`}>{job.state.replaceAll('-', ' ')}</span>
        <span className="mb-job-objective">{job.objective}</span>
        <span className="muted small mb-job-target" title="Command target">
          {job.targetMode === 'team' ? `To: ${detail.offices.find((o) => o.id === job.ownerOfficeId)?.name ?? 'Management'}` : job.targetMode === 'office' ? `To: ${detail.offices.find((o) => o.id === job.targetOfficeId)?.name ?? 'office'}` : `To: ${botName(job.targetBotId) ?? 'bot'}`}
        </span>
        {artifact ? <span className="mb-artchip-inline" title={`Instruction artifact · ${artifact.bytes} bytes`}>{artifact.name}</span> : null}
        <span className="muted small">{new Date(job.createdAt).toLocaleTimeString()}</span>
        {job.finishedAt ? <span className="muted small">{Math.max(0, Math.round((new Date(job.finishedAt).getTime() - new Date(job.createdAt).getTime()) / 1000))}s</span> : null}
      </button>
      <button
        type="button"
        className={`mb-job-pin${job.pinned === true ? ' is-pinned' : ''}`}
        aria-pressed={job.pinned === true}
        disabled={readOnly}
        title={readOnly ? 'Replay is read-only — exit Replay to change pins.' : job.pinned === true ? 'Pinned — kept beyond history retention. Click to unpin.' : 'Pin — keep this run beyond history retention'}
        onClick={() => {
          if (readOnly) return;
          const api = typeof window !== 'undefined' ? window.muxBot : undefined;
          void api?.jobPin({ projectId: job.projectId, jobId: job.id, pinned: job.pinned !== true });
        }}
      >
        {job.pinned === true ? 'Pinned' : 'Pin'}
      </button>
      </div>
      {open ? (
        <div className="mb-job-body">
          {artifact ? (
            <div className="mb-artchip">
              <button type="button" className="mb-artchip-name" title="Open the instruction artifact" onClick={() => onOpenArtifact(artifact)}>
                {artifact.name}
              </button>
              <span className="mb-artchip-size">{Math.max(1, Math.ceil(artifact.bytes / 1024))} KB · sha256 {artifact.sha256.slice(0, 12)}…</span>
            </div>
          ) : null}
          {job.error ? <p className="mb-error-text">{job.error.message}</p> : null}
          {job.interruptionReason ? <p className="muted">{job.interruptionReason}</p> : null}
          {job.pendingUser ? (
            <div className="mb-choice">
              <span className="mb-field-label">{job.pendingUser.kind === 'choose-office' ? 'Choose an office' : 'Choose a worker'}</span>
              <span className="mb-approval-choices">
                {job.pendingUser.options.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    className="btn"
                    disabled={readOnly}
                    title={readOnly ? 'Replay is read-only — exit Replay to choose.' : undefined}
                    onClick={() => void state.call((api) => api.taskResolve({ projectId: job.projectId, jobId: job.id, optionId: o.id }))}
                  >
                    {o.label}
                  </button>
                ))}
              </span>
            </div>
          ) : null}
          {/* §14 workflow view: route grouped by office — Management dispatch,
              each Work office section, Management final. Rows are human:
              unit avatar, name, role, operation, status, concise result. */}
          {workflowSections(job, detail).map((sec) => (
            <section key={sec.key} className="mb-wf-section">
              <div className="mb-wf-label">{sec.label}</div>
              <ol className="mb-route">
                {sec.steps.map((s) => {
                  const res = job.results[s.stepId];
                  const inv = s.invocationId ? detail.invocations.find((i) => i.id === s.invocationId) : null;
                  const dur = inv?.finishedAt ? Math.max(0, new Date(inv.finishedAt).getTime() - new Date(inv.startedAt).getTime()) : null;
                  const bot = s.botId ? detail.bots.find((b) => b.id === s.botId) ?? null : null;
                  return (
                    <li key={s.stepId} className={`mb-step mb-step-${s.status}`}>
                      {bot ? (
                        <BotAvatar detail={detail} bot={bot} size={26} onSelect={onSelectBot} />
                      ) : (
                        <span className="mb-step-kind">{s.kind === 'relay' ? '→' : s.kind === 'jev-choice' ? '◇' : '·'}</span>
                      )}
                      <span className="mb-step-bot">{botName(s.botId) ?? (s.kind === 'relay' ? 'Handoff' : s.role)}</span>
                      <span className="muted small">{s.role}</span>
                      <span className="mb-step-op">{opLabel(s)}</span>
                      {dur !== null ? <span className="muted small">{dur < 1000 ? `${dur}ms` : `${(dur / 1000).toFixed(1)}s`}</span> : null}
                      <span className={`mb-state mb-state-${s.status}`}>{s.status}</span>
                      {res ? <span className="mb-step-result muted small" title={res.summary}>{res.summary.slice(0, 140)}{res.summary.length > 140 ? '…' : ''}</span> : null}
                      {s.note ? <span className="muted small">{s.note}</span> : null}
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
          <p className="muted small">
            {job.usage.invocations}/{job.budget.maxInvocations} invocations · {job.usage.jevDecisions}/{job.budget.maxJev} decisions
          </p>
          {onReplay !== undefined ? (
            <div className="mb-row">
              <button type="button" className="btn" onClick={() => onReplay(job.id)}>
                Replay
              </button>
            </div>
          ) : null}
          {active && !readOnly ? (
            <div className="mb-row">
              {job.state === 'paused' ? (
                <button type="button" className="btn" onClick={() => void state.call((api) => api.taskControl({ projectId: job.projectId, jobId: job.id, action: 'resume' }))}>Resume</button>
              ) : (
                <button type="button" className="btn" onClick={() => void state.call((api) => api.taskControl({ projectId: job.projectId, jobId: job.id, action: 'pause' }))}>Pause</button>
              )}
              <button type="button" className="btn btn-danger" onClick={() => void state.call((api) => api.taskControl({ projectId: job.projectId, jobId: job.id, action: 'cancel' }))}>Cancel</button>
            </div>
          ) : null}
          {/* Raw internals stay behind a disclosure (§14). */}
          <details className="mb-tech">
            <summary>Technical details</summary>
            <JobOutput state={state} job={job} detail={detail} readOnly={readOnly} />
          </details>
        </div>
      ) : null}
    </div>
  );
}

function JobOutput({ state, job, detail, readOnly = false }: { state: MuxBotState; job: MuxBotJob; detail: MuxBotDetail; readOnly?: boolean }): JSX.Element {
  const invocations = detail.invocations.filter((i) => i.jobId === job.id);
  if (invocations.length === 0) return <p className="muted small">No invocations yet.</p>;
  return (
    <div className="mb-invocations">
      {invocations.map((inv) => (
        // R3-F03: in Replay the live stream delta must not dress a projected
        // frame — only the invocation's own causal record may render.
        <InvocationCard key={inv.id} inv={inv} delta={readOnly ? '' : state.deltas[inv.id] ?? ''} botName={job.snapshot.bots[inv.botId]?.name ?? inv.botId} />
      ))}
    </div>
  );
}

function InvocationCard({ inv, delta, botName }: { inv: MuxBotInvocation; delta: string; botName: string }): JSX.Element {
  const [open, setOpen] = React.useState(false);
  const text = inv.resultText ?? delta;
  const runningReceipt = [...inv.toolReceipts].reverse().find((r) => r.state === 'running');
  const completedCount = inv.toolReceipts.filter((r) => r.state === 'completed').length;
  const runningFacts = runningReceipt ? extractToolReceiptFacts(runningReceipt, inv.id) : null;
  const totalSources = inv.toolReceipts.reduce(
    (acc, r, idx) => acc + (r.sources?.length ?? extractToolReceiptFacts(r, `${inv.id}:${idx}`).sources.length),
    0,
  );
  // Passive live status from the invocation's own receipts/approval/delta —
  // the same facts the card already renders; nothing is written back.
  const liveSignals: LiveSignals = {
    active: inv.status === 'running' || inv.status === 'queued' || inv.status === 'waiting-approval',
    streamingText: (inv.resultText === null || inv.resultText === undefined) && delta.length > 0,
    toolTitle: runningReceipt?.title ?? null,
    toolDetail: runningReceipt
      ? runningFacts?.query
        ? `"${runningFacts.query}"`
        : runningReceipt.command ?? null
      : completedCount > 0
        ? `${completedCount} ${completedCount === 1 ? 'step' : 'steps'} completed${totalSources > 0 ? ` · ${totalSources} ${totalSources === 1 ? 'source' : 'sources'}` : ''}`
        : `${inv.stage} · ${inv.engineKind}`,
    toolsSeen: inv.toolReceipts.length,
    toolsCompleted: completedCount,
    sourcesFound: totalSources,
    approvalPending: inv.pendingApproval !== null,
  };
  return (
    <div className={`mb-inv mb-inv-${inv.status}`}>
      <button type="button" className="mb-inv-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className={`mb-dot mb-dot-${inv.status}`} aria-hidden="true" />
        <span>{botName}</span>
        <span className="muted small">{inv.stage} · {inv.engineKind}{inv.providerId ? ` · ${inv.providerId}` : ''}</span>
        {inv.pendingApproval ? <span className="mb-state mb-state-waiting-approval">approval</span> : null}
      </button>
      <LiveStatus signals={liveSignals} t={en} />
      {open ? (
        <pre className="mb-inv-text">{text ? text.slice(-8000) : inv.failureCode ? `failed: ${inv.failureCode}` : '(no output)'}</pre>
      ) : null}
      {open && inv.toolReceipts.length > 0 ? (
        <ul className="mb-receipts">
          {inv.toolReceipts.map((r, i) => {
            const facts = extractToolReceiptFacts(r, `${inv.id}:${i}`);
            return (
              <li key={i}>
                <span className="mb-step-kind">⚙</span>{' '}
                {facts.query
                  ? `${r.title || r.kind} — "${facts.query}" (${facts.sources.length} ${facts.sources.length === 1 ? 'source' : 'sources'})`
                  : r.title || r.kind}{' '}
                <span className="muted small">{r.state}</span>
                {facts.sources.length > 0 ? (
                  <ul className="pm-source-list">
                    {facts.sources.slice(0, 6).map((s) => (
                      <li key={s.id} className="pm-source-item">
                        <a
                          href={s.url}
                          onClick={(e) => {
                            e.preventDefault();
                            void window.museCode.openExternal(s.url).catch(() => undefined);
                          }}
                        >
                          {s.title ?? s.url}
                        </a>
                        <span className="muted small">
                          <code dir="ltr">{s.domain}</code> · {s.operation} · {s.mode === 'read' ? 'Fetched & read' : 'Found in search'}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

// ── Activity panel ────────────────────────────────────────────────────────
// §15: a human event stream over the existing ActivityEvent data — filter
// chips, actor + readable sentence, raw payload only behind a disclosure.

type ActivityFilter = 'all' | 'tasks' | 'handoffs' | 'models' | 'tools' | 'approvals' | 'errors';

const ACTIVITY_FILTERS: { id: ActivityFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'handoffs', label: 'Handoffs' },
  { id: 'models', label: 'Models' },
  { id: 'tools', label: 'Tools' },
  { id: 'approvals', label: 'Approvals' },
  { id: 'errors', label: 'Errors' },
];

function activityCategory(e: MuxBotActivityEvent): Exclude<ActivityFilter, 'all'> {
  switch (e.kind) {
    case 'handoff': return 'handoffs';
    case 'invocation': case 'output': case 'jev': return 'models';
    case 'tool': return 'tools';
    case 'approval': return 'approvals';
    case 'error': return 'errors';
    default: return 'tasks';
  }
}

/** Normalized render model (§4B): classification + humanize run ONCE per
 * event id — filter clicks and coalesced refreshes reuse cached rows. */
interface ActivityRowModel {
  readonly id: string;
  readonly timestamp: string;
  readonly category: Exclude<ActivityFilter, 'all'>;
  readonly kind: string;
  readonly actorName: string | null;
  readonly botId: string | null;
  readonly summary: string;
  readonly event: MuxBotActivityEvent;
}

// F10: the live feed mounts a bounded newest-first window — earlier events
// remain reachable in History (full search/filters) instead of accreting DOM.
const ACTIVITY_VIEW = 120;

/** Best-effort human sentence from the bounded payload; falls back to a
 * compact JSON excerpt (still visible — raw detail sits behind Details). */
function humanizeEvent(e: MuxBotActivityEvent, detail: MuxBotDetail): string {
  const p = e.payload as Record<string, unknown>;
  const str = (k: string) => (typeof p[k] === 'string' && p[k] !== '' ? (p[k] as string) : null);
  const officeName = (id: unknown) => (typeof id === 'string' ? detail.offices.find((o) => o.id === id)?.name ?? 'office' : null);
  switch (e.kind) {
    case 'job': return str('text') ?? str('message') ?? `Task ${str('action') ?? 'updated'}`;
    case 'route': return str('message') ?? 'Route compiled for the task';
    case 'handoff': return `${officeName(p.fromOfficeId) ?? 'Office'} → ${officeName(p.toOfficeId) ?? 'office'}${str('summary') ? ` — ${str('summary')}` : ' — result handed off'}`;
    case 'invocation': return str('message') ?? `${str('stage') ?? 'Model'} turn ${str('status') ?? ''}`.trim();
    case 'output': return str('text') ?? 'Output recorded';
    case 'tool': return `${str('title') ?? str('kind') ?? 'Tool'} — ${str('state') ?? 'done'}`;
    case 'approval': return `Approval requested — ${str('title') ?? 'action needs your decision'}`;
    case 'jev': return str('message') ?? `Routing decision${str('choice') ? `: ${str('choice')}` : ''}`;
    case 'error': return str('message') ?? 'Something failed';
    case 'project': return str('message') ?? str('text') ?? 'Project updated';
    default: return str('text') ?? str('message') ?? e.kind;
  }
}

export type ActivityMode = 'live' | 'history' | 'usage';

/**
 * The Activity panel's event source (R4-F02).
 * Live mode merges the retained-history fetch on top of the newest-500
 * `detail.events` window. Replay mode (`frozen`) receives `detail.events`
 * as the immutable causal prefix — no merge, ever: a mounted replay surface
 * can never surface future retained events even if a stale fetch resolves.
 */
export function mergeActivityEvents(
  retained: readonly MuxBotActivityEvent[],
  projected: readonly MuxBotActivityEvent[],
  frozen: boolean,
): readonly MuxBotActivityEvent[] {
  if (frozen || retained.length === 0) return projected;
  const byId = new Map<string, MuxBotActivityEvent>();
  for (const e of retained) byId.set(e.eventId, e);
  for (const e of projected) byId.set(e.eventId, e);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

export function ActivityPanel({
  state,
  detail,
  onSelectBot,
  onReplay,
  focusEventId,
  onConsumeFocus,
  frozen = false,
}: {
  state: MuxBotState;
  detail: MuxBotDetail;
  onSelectBot?: ((botId: string) => void) | undefined;
  onReplay?: ((jobId: string, eventId?: string) => void) | undefined;
  /** Packet-inspector "Open Activity Event" → jump into History at the row. */
  focusEventId?: string | null;
  onConsumeFocus?: (() => void) | undefined;
  /** R4-F02: Replay freezes this surface at the causal prefix carried by
   * `detail.events` — the retained-history refetch is disabled. */
  frozen?: boolean | undefined;
}): JSX.Element {
  const [mode, setMode] = React.useState<ActivityMode>('live');
  const [filter, setFilter] = React.useState<ActivityFilter>('all');
  React.useEffect(() => {
    if (focusEventId != null) {
      setMode('history');
      onConsumeFocus?.();
    }
  }, [focusEventId, onConsumeFocus]);
  // detail.events is main-side capped to the newest 500 — fetch the retained
  // history once per project so every stored event stays reachable (§4E).
  const [history, setHistory] = React.useState<readonly MuxBotActivityEvent[]>([]);
  React.useEffect(() => {
    setHistory([]);
    if (frozen) return; // Replay: prefix-only — never refetch retained history
    const api = typeof window !== 'undefined' ? window.muxBot : undefined;
    if (!api?.activity) return;
    const projectId = detail.project.id;
    let off = false;
    void api.activity({ projectId }).then((r) => {
      if (!off && r.ok) setHistory(r.value);
    });
    return () => { off = true; };
  }, [detail.project.id, frozen]);
  const events = React.useMemo(
    () => mergeActivityEvents(history, detail.events, frozen),
    [history, detail.events, frozen],
  );
  // Row-model cache keyed by eventId (§4B/4D): survives detail refetches so
  // only genuinely new events pay classification+humanize. Actor names join
  // the key so a bot/office rename rebuilds exactly the affected rows.
  const cache = React.useRef<Map<string, ActivityRowModel>>(new Map());
  const namesKey = React.useMemo(
    () => detail.bots.map((b) => `${b.id}:${b.name}`).join('|') + '#' + detail.offices.map((o) => `${o.id}:${o.name}`).join('|'),
    [detail],
  );
  const buckets = React.useMemo(() => {
    const map = cache.current;
    const out: Record<ActivityFilter, ActivityRowModel[]> = {
      all: [], tasks: [], handoffs: [], models: [], tools: [], approvals: [], errors: [],
    };
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      const key = `${e.eventId}@${namesKey}`;
      let row = map.get(key);
      if (!row) {
        const bot = e.botId ? detail.bots.find((b) => b.id === e.botId) : null;
        row = {
          id: e.eventId,
          timestamp: new Date(e.at).toLocaleTimeString(),
          category: activityCategory(e),
          kind: e.kind,
          actorName: bot?.name ?? null,
          botId: bot?.id ?? null,
          summary: humanizeEvent(e, detail).slice(0, 280),
          event: e,
        };
        map.set(key, row);
      }
      out.all.push(row);
      out[row.category].push(row);
    }
    // Bound the cache: keep only ids still present (event retention is main-
    // side bounded; this just prevents unbounded growth across projects).
    if (map.size > events.length * 2 + 64) {
      const keep = new Set(out.all.map((r) => `${r.id}@${namesKey}`));
      for (const k of map.keys()) if (!keep.has(k)) map.delete(k);
    }
    return out;
  }, [detail, events, namesKey]);

  const shown = buckets[filter];
  const rows = shown.slice(0, ACTIVITY_VIEW);
  return (
    <div className="mb-activity-panel">
      <div className="mb-activity-modes" role="tablist" aria-label="Activity mode">
        {(['live', 'history', 'usage'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            className={`mb-chip${mode === m ? ' active' : ''}`}
            onClick={() => setMode(m)}
          >
            {m === 'live' ? 'Live' : m === 'history' ? 'History' : 'Usage'}
          </button>
        ))}
      </div>
      {mode === 'history' ? (
        <HistoryPanel detail={detail} events={events} onSelectBot={onSelectBot} onReplay={onReplay} focusEventId={focusEventId} />
      ) : mode === 'usage' ? (
        <UsagePanel state={state} detail={detail} />
      ) : (
        <>
      <div className="mb-activity-filters" role="group" aria-label="Filter activity">
        {ACTIVITY_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className={`mb-chip${filter === f.id ? ' active' : ''}`}
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
      </div>
      <div className="mb-panel-list" role="log" aria-label="Activity">
        {shown.length === 0 ? (
          <p className="muted small mb-panel-empty">{buckets.all.length === 0 ? 'No activity yet.' : 'No events in this filter.'}</p>
        ) : null}
        {rows.map((row) => (
          <ActivityRowMemo key={row.id} row={row} onSelectBot={onSelectBot} />
        ))}
        {shown.length > ACTIVITY_VIEW ? (
          <p className="muted small mb-panel-empty">Showing newest {rows.length} of {shown.length} — earlier events are searchable in History.</p>
        ) : null}
      </div>
        </>
      )}
    </div>
  );
}

const ActivityRowMemo = React.memo(function ActivityRow({
  row,
  onSelectBot,
}: {
  row: ActivityRowModel;
  onSelectBot?: ((botId: string) => void) | undefined;
}): JSX.Element {
  return (
    <div className={`mb-activity mb-activity-${row.kind}`}>
      <span className="muted small mb-activity-time">{row.timestamp}</span>
      {row.actorName !== null ? (
        <MuxActivityAvatar name={row.actorName} size={24} botId={row.botId ?? undefined} onSelect={onSelectBot} />
      ) : null}
      <span className="mb-activity-kind">{row.kind}</span>
      {row.actorName !== null ? <span className="mb-activity-bot">{row.actorName}</span> : null}
      <span className="mb-activity-text">{row.summary}</span>
      {/* §15 + §4C: raw payload preserved but formatted only on disclosure. */}
      <LazyRaw payload={row.event.payload} />
    </div>
  );
});

function LazyRaw({ payload }: { payload: unknown }): JSX.Element {
  const [open, setOpen] = React.useState(false);
  return (
    <details className="mb-activity-raw" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Raw</summary>
      {open ? <pre className="mb-inv-text">{JSON.stringify(payload, null, 2).slice(0, 4000)}</pre> : null}
    </details>
  );
}

// ── Files panel ───────────────────────────────────────────────────────────

export function FilesPanel({ state, detail, onBind }: { state: MuxBotState; detail: MuxBotDetail; onBind: () => void }): JSX.Element {
  const [dir, setDir] = React.useState('');
  const [entries, setEntries] = React.useState<{ name: string; kind: 'file' | 'directory'; size: number }[] | null>(null);
  const [file, setFile] = React.useState<{ path: string; text: string; truncated: boolean } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(
    (d: string) => {
      setBusy(true);
      void state.call((api) => api.filesList({ projectId: detail.project.id, dir: d })).then((r) => {
        setBusy(false);
        if (r) {
          setDir(d);
          setEntries([...r.entries]);
          setFile(null);
        }
      });
    },
    [state, detail.project.id],
  );

  React.useEffect(() => {
    if (detail.project.workspaceRef) load('');
  }, [detail.project.id, detail.project.workspaceRef?.projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!detail.project.workspaceRef) {
    // §16: real empty state — explains the boundary and offers the action.
    return (
      <div className="mb-empty-pane">
        <Icon name="folder" size={26} />
        <h3 className="mb-empty-title">Files</h3>
        <p className="muted">No workspace is bound to {detail.project.name}.</p>
        <button type="button" className="btn" onClick={onBind}>Bind workspace</button>
        <p className="muted small">Files open read-only inside the bound workspace boundary only.</p>
      </div>
    );
  }
  return (
    <div className="mb-files">
      <div className="mb-files-nav">
        {dir ? (
          <button type="button" className="btn mb-files-up" onClick={() => load(dir.split('/').slice(0, -1).join('/'))}>
            ↑ {dir.split('/').slice(0, -1).join('/') || '/'}
          </button>
        ) : null}
        <span className="muted small">/{dir}</span>
        {busy ? <span className="muted small">…</span> : null}
      </div>
      <div className="mb-files-split">
        <ul className="mb-file-list" role="tree" aria-label="Workspace files">
          {(entries ?? []).map((e) => (
            <li key={e.name}>
              <button
                type="button"
                className={`mb-file-row${file?.path === (dir ? `${dir}/${e.name}` : e.name) ? ' active' : ''}`}
                onClick={() => {
                  const next = dir ? `${dir}/${e.name}` : e.name;
                  if (e.kind === 'directory') load(next);
                  else {
                    void state.call((api) => api.filesRead({ projectId: detail.project.id, path: next })).then((r) => {
                      if (r) setFile({ path: next, text: r.text, truncated: r.truncated });
                    });
                  }
                }}
              >
                <Icon name={e.kind === 'directory' ? 'folder' : 'file-text'} size={12} />
                {e.name}
                {e.kind === 'file' ? <span className="muted small"> {e.size}b</span> : null}
              </button>
            </li>
          ))}
          {entries !== null && entries.length === 0 ? <li className="muted small mb-panel-empty">Empty directory.</li> : null}
        </ul>
        <div className="mb-file-view" aria-label="Preview">
          {file ? (
            <>
              <div className="mb-file-view-head">
                <strong>{file.path}</strong>
                {file.truncated ? <span className="muted small">Truncated</span> : null}
              </div>
              <pre className="mb-inv-text">{file.text}</pre>
            </>
          ) : (
            <p className="muted small mb-panel-empty">Select a file to preview.</p>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Output / Tests panels ─────────────────────────────────────────────────

export const OutputPanel = ResultsPanel;

const TEST_HINT = /test|spec|jest|vitest|pytest|assert/i;

export function TestsPanel({ detail }: { detail: MuxBotDetail }): JSX.Element {
  // §18: existing test-like receipts organized into runs with a summary.
  const runs = detail.invocations
    .map((inv) => ({
      inv,
      receipts: inv.toolReceipts.filter((r) => TEST_HINT.test(`${r.kind} ${r.title} ${r.command ?? ''}`)),
      botName: detail.bots.find((b) => b.id === inv.botId)?.name ?? inv.botId,
      officeName: detail.offices.find((o) => o.id === detail.bots.find((b) => b.id === inv.botId)?.officeId)?.name ?? '',
    }))
    .filter((r) => r.receipts.length > 0);
  const tally = { passed: 0, failed: 0, skipped: 0, unresolved: 0, timeout: 0, 'not-run': 0, unknown: 0 };
  for (const r of runs) {
    for (const rc of r.receipts) {
      tally[receiptDisplayState(rc)] += 1;
    }
  }
  return (
    <div className="mxw1 mb-panel-list" aria-label="Tests">
      {runs.length === 0 ? (
        <p className="muted small mb-panel-empty">No test runs yet.</p>
      ) : (
        <>
          <div className="mb-test-summary" role="status">
            <span>Test-like tool receipts (not individual test cases):</span>
            <span className="mb-test-pass">{tally.passed} passed</span>
            <span className="mb-test-fail">{tally.failed} failed</span>
            <span className="muted">{tally.skipped} skipped</span>
            <span className="muted">{tally.unresolved} unresolved</span>
            <span className="muted">{tally.timeout} timeout</span><span className="muted">{tally['not-run']} not run</span><span className="muted">{tally.unknown} unknown</span>
          </div>
          {runs.map(({ inv, receipts, botName, officeName }) => {
            const dur = inv.finishedAt ? Math.max(0, new Date(inv.finishedAt).getTime() - new Date(inv.startedAt).getTime()) : null;
            return (
              <div key={inv.id} className="mb-receipt">
                <div className="mb-test-head">
                  <strong>{botName}</strong>
                  <span className="muted small">{officeName} · {inv.stage}</span>
                  {dur !== null ? <span className="muted small">{dur < 1000 ? `${dur}ms` : `${(dur / 1000).toFixed(1)}s`}</span> : null}
                </div>
                {receipts.map((r, i) => (
                  <details key={i} className="mb-test-run" open={['failed','timeout','unresolved','unknown'].includes(receiptDisplayState(r)) ? true : undefined}>
                    <summary>
                      <strong>{r.title || r.kind}</strong>
                      <span className={`mb-state mb-state-${receiptDisplayState(r) === 'failed' ? 'failed' : receiptDisplayState(r) === 'passed' ? 'completed' : 'pending'}`}><bdi>{r.state}</bdi> · {receiptDisplayState(r)}</span>
                      {r.exitCode !== undefined && r.exitCode !== null ? <span className="muted small">exit {r.exitCode}</span> : null}
                    </summary>
                    {r.output || r.stdout || r.stderr ? (
                      <pre className="mb-inv-text">{(r.output ?? `${r.stdout ?? ''}${r.stderr ? `\n--- stderr ---\n${r.stderr}` : ''}`).slice(0, 8000)}</pre>
                    ) : null}
                  </details>
                ))}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
