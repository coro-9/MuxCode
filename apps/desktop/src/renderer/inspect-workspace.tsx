// Cross-Review workspace (beta.12.6): provider-neutral read-only second
// opinion — renamed from Inspect; internal inspect ids are unchanged.
// Targets: last response, conversation, code files, project changes.
// Reviewers: MU-1 local + any connected cloud provider. Explicit consent
// precedes every run; results live in bounded local history, never chat rows.

import * as React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { en } from './locales/en.js';
import type {
  MuxBoostApi,
  MuxBoostInspectFocus,
  MuxBoostInspectMessageList,
  MuxBoostInspectMode,
  MuxBoostInspectPrepareResult,
  MuxBoostInspectProviderId,
  MuxBoostInspectResult,
  MuxBoostInspectScope,
  MuxBoostInspectTarget,
  MuxBoostInspectTargetKind,
} from '../muxboost/contracts.js';
import { Drawer, Icon } from './primitives.js';
import { ProviderMark } from './provider-brand.js';

export interface InspectProjectOption {
  readonly id: string;
  readonly label: string;
  /** Project root (native path) — used to relativize picked files. */
  readonly path?: string;
}
export interface InspectProviderOption {
  readonly id: MuxBoostInspectProviderId;
  readonly label: string;
  /** Short brand-level chip label (e.g. 'OpenAI' for Codex). */
  readonly shortLabel?: string;
  readonly connected: boolean;
  /** Truthful disable reason (not connected, local unavailable…). */
  readonly reason: string | null;
  readonly models: readonly { readonly modelId: string; readonly displayName?: string; readonly isDefault?: boolean }[];
}
export interface InspectConversationOption {
  readonly id: string;
  readonly title: string;
  readonly projectLabel: string;
  /** beta.12.8 §11: source card + picker metadata — provider/model, last
   * activity (ISO), and message count. Never full transcript bodies. */
  readonly providerLabel?: string;
  readonly modelLabel?: string;
  readonly at?: string;
  readonly messageCount?: number;
}

interface HistoryRecord {
  readonly at: string;
  readonly providerId: string;
  readonly providerLabel: string;
  readonly modelId: string;
  readonly targetSummary: string;
  readonly focus: MuxBoostInspectFocus;
  readonly mode: MuxBoostInspectMode;
  readonly status: 'OK' | 'FAILED' | 'CANCELLED';
  readonly durationMs: number;
  readonly unchanged: boolean | null;
  readonly permissionRequested: boolean;
  readonly error?: string;
  readonly preview: string;
  /** beta.12.8: scope + stable message refs of the captured snapshot. */
  readonly scope?: MuxBoostInspectScope;
  readonly messageIds?: readonly string[];
}

const HISTORY_KEY = 'muxcode.inspect.history.v1';
const HISTORY_MAX = 12;

const FOCUSES: readonly MuxBoostInspectFocus[] = [
  'general',
  'correctness',
  'bugs',
  'quality',
  'security',
  'performance',
  'requirements',
];
const TARGET_LABEL: Record<MuxBoostInspectTargetKind, keyof typeof en> = {
  'last-response': 'inspectTargetLastResponse',
  conversation: 'inspectTargetConversation',
  'code-file': 'inspectTargetCodeFile',
  'project-changes': 'inspectTargetProjectChanges',
};
const FOCUS_LABEL: Record<MuxBoostInspectFocus, keyof typeof en> = {
  general: 'inspectFocusGeneral',
  correctness: 'inspectFocusCorrectness',
  bugs: 'inspectFocusBugs',
  quality: 'inspectFocusQuality',
  security: 'inspectFocusSecurity',
  performance: 'inspectFocusPerformance',
  requirements: 'inspectFocusRequirements',
};

export function loadInspectHistory(
  storage: Pick<Storage, 'getItem'> | undefined,
): HistoryRecord[] {
  try {
    const raw = (storage ?? window.localStorage).getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, HISTORY_MAX) : [];
  } catch {
    return [];
  }
}

export function saveInspectHistory(
  storage: Pick<Storage, 'setItem'> | undefined,
  records: readonly HistoryRecord[],
): void {
  try {
    (storage ?? window.localStorage).setItem(
      HISTORY_KEY,
      JSON.stringify(records.slice(0, HISTORY_MAX)),
    );
  } catch {
    /* bounded best-effort */
  }
}

/** Project-absolute → project-relative path; null when outside the root. */
export function relativizePath(projectPath: string, absPath: string): string | null {
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const root = norm(projectPath);
  const abs = norm(absPath);
  if (!abs.startsWith(root + '/')) return null;
  return absPath.replace(/\\/g, '/').slice(projectPath.replace(/\\/g, '/').replace(/\/+$/, '').length + 1);
}

interface ParsedFinding {
  readonly severity: 'high' | 'medium' | 'low';
  readonly text: string;
}
export interface ParsedResult {
  readonly verdict: string | null;
  readonly summary: string | null;
  readonly findings: readonly ParsedFinding[];
  readonly evidence: string | null;
}

/** Parse the reviewer's contract output (Verdict/Summary/Findings/Evidence).
 * Every section is optional — unparseable output falls back to raw text. */
export function parseInspectResult(text: string): ParsedResult {
  const verdict = /^Verdict:\s*([A-Z_]+)/im.exec(text)?.[1] ?? null;
  const summaryMatch = /^Summary:\s*([\s\S]*?)(?=^Findings:|^Evidence:|$)/im.exec(text);
  const summary = summaryMatch?.[1]?.trim() || null;
  const evidenceMatch = /^Evidence:\s*([\s\S]*?)$/im.exec(text);
  const evidence = evidenceMatch?.[1]?.trim() || null;
  const findingsSection = /^Findings:\s*([\s\S]*?)(?=^Evidence:|$)/im.exec(text)?.[1] ?? '';
  const findings: ParsedFinding[] = [];
  for (const line of findingsSection.split('\n')) {
    const m = /\[severity:\s*(high|medium|low)\]\s*(.+)/i.exec(line.trim());
    if (m) findings.push({ severity: m[1]!.toLowerCase() as ParsedFinding['severity'], text: m[2]!.trim() });
  }
  return { verdict, summary, findings, evidence };
}

type Stage = 'idle' | 'preparing' | 'consent' | 'running';

/** Compact relative timestamp for source rows (bounded, locale-free). */
function relTime(iso: string | undefined): string | null {
  if (iso === undefined || iso === '') return null;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const s = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function InspectWorkspace(props: {
  t: typeof en;
  api: MuxBoostApi | null;
  projects: readonly InspectProjectOption[];
  providers: readonly InspectProviderOption[];
  conversations: readonly InspectConversationOption[];
  /** Currently open chat — auto-binds the conversation targets. */
  activeConversationId?: string | null;
  /** Currently open project — auto-binds file/changes targets. */
  activeProjectId?: string | null;
  /** Explicit normal navigation; source metadata alone grants no transcript access. */
  onOpenConversation?: (conversationId: string) => void;
  /** Native multi-file picker; returns absolute paths. */
  onPickFiles?: () => Promise<readonly string[]>;
  /** Stage the result in the target conversation's composer; user sends it. */
  onSendFeedback?: (conversationId: string, text: string) => void;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}): React.ReactElement {
  const { t, api } = props;
  const [availability,setAvailability]=useState<Awaited<ReturnType<MuxBoostApi['inspectAvailability']>>|null>(null);
  // beta.12.8: source type + explicit scope replace the target-kind picker.
  const [sourceType, setSourceType] = useState<'conversation' | 'code-file' | 'project-changes'>('conversation');
  const [scope, setScope] = useState<MuxBoostInspectScope>('last_response');
  const [conversationId, setConversationId] = useState('');
  const [convPickerOpen, setConvPickerOpen] = useState(false);
  const [msgList, setMsgList] = useState<MuxBoostInspectMessageList | null>(null);
  const [listState, setListState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [rangeStart, setRangeStart] = useState<string | null>(null);
  const [rangeEnd, setRangeEnd] = useState<string | null>(null);
  const [msgPicker, setMsgPicker] = useState<null | 'multi' | 'start' | 'end'>(null);
  const [projectId, setProjectId] = useState('');
  const [pickedFiles, setPickedFiles] = useState<{ abs: string; rel: string | null }[]>([]);
  const [pathsText, setPathsText] = useState('');
  const [providerId, setProviderId] = useState<MuxBoostInspectProviderId>('muxboost-local');
  const [modelId, setModelId] = useState('');
  const [focus, setFocus] = useState<MuxBoostInspectFocus>('general');
  const [mode, setMode] = useState<MuxBoostInspectMode>('review');
  const [stage, setStage] = useState<Stage>('idle');
  const [prepared, setPrepared] = useState<MuxBoostInspectPrepareResult | null>(null);
  const [preparedTarget, setPreparedTarget] = useState<MuxBoostInspectTarget | null>(null);
  const [result, setResult] = useState<MuxBoostInspectResult | null>(null);
  // beta.13.1 (F05): reviewer attribution is immutable — captured from the
  // reviewer row AT RUN COMPLETION. Switching the next reviewer can never
  // relabel a completed result or history item.
  const [resultReviewerLabel, setResultReviewerLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryRecord[]>(() => loadInspectHistory(props.storage));
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyDetail, setHistoryDetail] = useState<HistoryRecord | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const runGen = useRef(0);
  const runStartedAt = useRef(0);
  const activeConsent = useRef<string | null>(null);
  const cancelRequested = useRef(false);
  const phase = useRef<Stage>('idle');
  phase.current = stage;
  useEffect(() => () => { runGen.current++; }, []);

  const provider = useMemo(
    () => props.providers.find((p) => p.id === providerId) ?? null,
    [props.providers, providerId],
  );
  const models = provider?.models ?? [];
  const effectiveModel =
    providerId === 'muxboost-local' ? 'high' : modelId || models.find((m) => m.isDefault)?.modelId || models[0]?.modelId || '';
  const availabilityProvidersKey=JSON.stringify(props.providers.map(p=>[p.id,p.connected,p.models.map(m=>m.modelId)]));
  useEffect(()=>{let live=true,request=0;setAvailability(null);const refresh=()=>{const own=++request;void api?.inspectAvailability({providerId,modelId:effectiveModel||undefined}).then(value=>{if(live&&own===request)setAvailability(value);},()=>{if(live&&own===request)setAvailability(null);});};refresh();const off=api?.onEvent(event=>{if(event.type==='status')refresh();});return()=>{live=false;off?.();};},[api,providerId,effectiveModel,availabilityProvidersKey,stage]);
  const availableReviewers=props.providers.filter(p=>p.id==='muxboost-local'||p.connected&&availability?.eligibleProviderIds.includes(p.id));
  const availabilityReason=!availability?t.inspectAvailabilityChecking:availability.reason==='busy'?t.inspectAvailabilityBusy:availability.reason==='disconnected'?t.inspectOffline:availability.reason==='model-unavailable'?t.inspectModelUnavailable:availability.reason==='unsupported'||availability.reason==='runtime-unqualified'?t.inspectReadOnlyUnsupported:t.inspectLocalUnavailable;

  const activeProject = props.projects.find((p) => p.id === (props.activeProjectId ?? '')) ?? null;
  const activeConversation =
    props.conversations.find((c) => c.id === (props.activeConversationId ?? '')) ?? null;
  const selectedConversation =
    props.conversations.find((c) => c.id === conversationId) ?? null;
  const selectedProject = props.projects.find((p) => p.id === projectId) ?? null;

  // Smart defaults: opening Cross-Review while a chat/project is active binds
  // that context automatically — the picker stays behind an explicit Change.
  useEffect(() => {
    if (conversationId === '' && activeConversation !== null) setConversationId(activeConversation.id);
  }, [conversationId, activeConversation]);
  useEffect(() => {
    if (projectId === '' && activeProject !== null) setProjectId(activeProject.id);
  }, [projectId, activeProject]);

  const relPaths = useMemo(
    () => [
      ...pickedFiles.map((f) => f.rel).filter((p): p is string => p !== null),
      ...pathsText
        .split(/[\n,]+/)
        .map((p) => p.trim())
        .filter(Boolean),
    ].slice(0, 4),
    [pickedFiles, pathsText],
  );

  // Async preparation must still describe the source and reviewer currently
  // shown when consent arrives. Native authority remains enforced in MAIN.
  const requestIdentity = JSON.stringify([sourceType, scope, conversationId,
    props.activeConversationId, projectId, props.activeProjectId, relPaths,
    selectedIds, rangeStart, rangeEnd, providerId, effectiveModel, focus]);
  const currentRequest = useRef(requestIdentity);
  currentRequest.current = requestIdentity;
  const preparedIdentity = useRef<string | null>(null);
  useEffect(() => {
    if (phase.current !== 'preparing' && phase.current !== 'consent') return;
    runGen.current++;
    preparedIdentity.current = null;
    phase.current = 'idle';
    setPrepared(null);
    setPreparedTarget(null);
    setStage('idle');
  }, [requestIdentity, api]);

  // Bounded message listing for the active source — drives scope summaries,
  // pickers, and the deterministic size estimate. Selections reset on source
  // change so stale ids can never bind to a different conversation.
  useEffect(() => {
    setMsgList(null);
    setSelectedIds([]);
    setRangeStart(null);
    setRangeEnd(null);
    setMsgPicker(null);
    if (api === null || conversationId === '' ||
      (props.activeConversationId !== undefined && conversationId !== props.activeConversationId)) {
      setListState('idle');
      return;
    }
    let live = true;
    setListState('loading');
    void api.inspectMessages(conversationId).then(
      (list) => {
        if (!live) return;
        setMsgList(list);
        setListState('ready');
      },
      () => {
        if (live) setListState('error');
      },
    );
    return () => {
      live = false;
    };
  }, [api, conversationId, props.activeConversationId]);

  const msgs = useMemo(() => msgList?.messages ?? [], [msgList]);
  const lastAssistant = useMemo(
    () => [...msgs].reverse().find((m) => m.role === 'assistant'),
    [msgs],
  );
  const msgIndex = useMemo(() => {
    const m = new Map<string, number>();
    msgs.forEach((msg, i) => m.set(msg.id, i));
    return m;
  }, [msgs]);
  const rangeStartIdx = rangeStart !== null ? (msgIndex.get(rangeStart) ?? -1) : -1;
  const rangeEndIdx = rangeEnd !== null ? (msgIndex.get(rangeEnd) ?? -1) : -1;
  const rangeValid = rangeStartIdx >= 0 && rangeEndIdx >= 0 && rangeStartIdx <= rangeEndIdx;
  const rangeCount = rangeValid ? rangeEndIdx - rangeStartIdx + 1 : 0;

  /** Deterministic evidence-size budget (mirrors the main-process cap): the
   * reviewer prompt embeds at most this many evidence characters. */
  const EVIDENCE_CHAR_CAP = 48_000;
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const scopeChars = useMemo(() => {
    if (listState !== 'ready') return 0;
    if (scope === 'last_response') {
      const i = msgs.findIndex((m) => m === lastAssistant);
      const prev = i > 0 && msgs[i - 1]!.role === 'user' ? msgs[i - 1]!.chars : 0;
      return (lastAssistant?.chars ?? 0) + prev;
    }
    if (scope === 'selected_messages')
      return msgs.filter((m) => selectedSet.has(m.id)).reduce((n, m) => n + m.chars, 0);
    if (scope === 'message_range')
      return rangeValid
        ? msgs.slice(rangeStartIdx, rangeEndIdx + 1).reduce((n, m) => n + m.chars, 0)
        : 0;
    return msgList?.totalChars ?? 0;
  }, [listState, scope, msgs, lastAssistant, selectedSet, rangeValid, rangeStartIdx, rangeEndIdx, msgList]);
  /** ~4 chars/token conservative approximation — labelled approximate. */
  const estTokens = Math.ceil(scopeChars / 4);
  const oversized = listState === 'ready' && scopeChars > EVIDENCE_CHAR_CAP;

  const targetValid = useMemo(() => {
    if (sourceType === 'conversation') {
      if (conversationId === '') return false;
      if (props.activeConversationId !== undefined && conversationId !== props.activeConversationId) return false;
      if (api !== null && listState === 'ready') {
        if (scope === 'last_response') return lastAssistant !== undefined;
        if (scope === 'selected_messages') return selectedIds.length > 0 && !oversized;
        if (scope === 'message_range') return rangeValid && !oversized;
        return msgs.length > 0 && !oversized;
      }
      if (listState === 'error')
        return scope === 'last_response';
      return scope === 'last_response' || scope === 'entire_conversation'
        ? true
        : scope === 'selected_messages'
          ? selectedIds.length > 0
          : rangeStart !== null && rangeEnd !== null;
    }
    if (sourceType === 'code-file') return projectId !== '' && relPaths.length > 0;
    return projectId !== '';
  }, [sourceType, conversationId, props.activeConversationId, api, listState, scope, lastAssistant, selectedIds, oversized, rangeValid, msgs, rangeStart, rangeEnd, projectId, relPaths]);

  const reviewerReady = provider !== null && provider.connected && provider.reason === null;
  const canRun = api !== null && availability?.enabled===true && !availability.busy && targetValid && reviewerReady && stage === 'idle';
  const selectionLocked = stage !== 'idle';

  useEffect(() => {
    if (providerId !== 'muxboost-local' && provider && !models.some((m) => m.modelId === modelId)) {
      setModelId('');
    }
  }, [providerId, provider, models, modelId]);

  // Elapsed ticker while a run is in flight (truthful — wall clock only).
  useEffect(() => {
    if (stage !== 'running') return;
    const tick = setInterval(
      () => setElapsed(Math.round((Date.now() - runStartedAt.current) / 1000)),
      1000,
    );
    return () => clearInterval(tick);
  }, [stage]);

  function buildTarget(): MuxBoostInspectTarget {
    if (sourceType === 'conversation') {
      if (scope === 'last_response') return { kind: 'last-response', conversationId };
      if (scope === 'selected_messages')
        return { kind: 'conversation', conversationId, selection: { kind: 'selected', messageIds: selectedIds } };
      if (scope === 'message_range')
        return { kind: 'conversation', conversationId, selection: { kind: 'range', startId: rangeStart!, endId: rangeEnd! } };
      return { kind: 'conversation', conversationId };
    }
    if (sourceType === 'code-file') return { kind: 'code-file', projectId, paths: relPaths };
    return { kind: 'project-changes', projectId };
  }

  async function prepare(nextMode?: MuxBoostInspectMode): Promise<void> {
    if (api === null || !canRun || phase.current !== 'idle') return;
    const gen = ++runGen.current;
    const identity = currentRequest.current;
    const useMode = nextMode ?? mode;
    cancelRequested.current = false;
    setCancelling(false);
    phase.current = 'preparing';
    setStage('preparing');
    setError(null);
    setResult(null);
    setResultReviewerLabel(null);
    const target = buildTarget();
    try {
      const res = await api.inspectPrepare({
        target,
        providerId,
        modelId: providerId === 'muxboost-local' ? undefined : effectiveModel || undefined,
        focus,
        mode: useMode,
      });
      if (gen !== runGen.current || identity !== currentRequest.current) return;
      preparedIdentity.current = identity;
      setPrepared(res);
      setPreparedTarget(target);
      setMode(useMode);
      phase.current = 'consent';
      setStage('consent');
    } catch (e) {
      if (gen !== runGen.current || identity !== currentRequest.current) return;
      setPrepared(null);
      setError(e instanceof Error ? e.message : String(e));
      phase.current = 'idle';
      setStage('idle');
    }
  }

  async function run(): Promise<void> {
    if (api === null || prepared === null || phase.current !== 'consent' ||
      preparedIdentity.current !== currentRequest.current) return;
    const gen = ++runGen.current;
    const identity = currentRequest.current;
    activeConsent.current = prepared.consentId;
    runStartedAt.current = Date.now();
    setElapsed(0);
    phase.current = 'running';
    setStage('running');
    setError(null);
    try {
      const res = await api.inspectRun({
        consentId: prepared.consentId,
        consent: 'RUN_ONE_READ_ONLY_INSPECT_TURN',
      });
      if (gen !== runGen.current || identity !== currentRequest.current) return;
      setResult(res);
      setResultReviewerLabel(provider?.label ?? res.providerId);
      setPrepared(null);
      const record: HistoryRecord = {
        at: new Date().toISOString(),
        providerId: res.providerId,
        providerLabel: provider?.label ?? res.providerId,
        modelId: res.modelId,
        targetSummary: res.targetSummary,
        focus,
        mode,
        status: res.status,
        durationMs: res.durationMs,
        unchanged: res.diagnostics.targetUnchanged,
        permissionRequested: res.diagnostics.permissionRequested,
        error: res.error,
        preview: res.responseText.slice(0, 160),
        scope: res.scope,
        messageIds: res.messageIds,
      };
      setHistory((prev) => {
        const next = [record, ...prev].slice(0, HISTORY_MAX);
        saveInspectHistory(props.storage, next);
        return next;
      });
    } catch (e) {
      if (gen === runGen.current && identity === currentRequest.current)
        setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (gen === runGen.current) {
        activeConsent.current = null;
        cancelRequested.current = false;
        setCancelling(false);
        phase.current = 'idle';
        setStage('idle');
      }
    }
  }

  async function cancelReview(): Promise<void> {
    if (api === null || phase.current !== 'running' || activeConsent.current === null || cancelRequested.current) return;
    const gen = runGen.current;
    cancelRequested.current = true;
    setCancelling(true);
    try { await api.inspectCancel({consentId:activeConsent.current}); }
    catch (e) {
      if (gen !== runGen.current) return;
      cancelRequested.current = false;
      setCancelling(false);
      setError(e instanceof Error ? e.message : 'Review cancellation could not be confirmed.');
    }
  }

  const canFeedback =
    result?.status === 'OK' &&
    preparedTarget?.conversationId !== undefined &&
    props.onSendFeedback !== undefined;

  const parsed = result !== null && result.status === 'OK' ? parseInspectResult(result.responseText) : null;
  const structured =
    parsed !== null &&
    (parsed.verdict !== null || parsed.summary !== null || parsed.findings.length > 0);

  const [projPickerOpen, setProjPickerOpen] = useState(false);

  const severityOrder: readonly ParsedFinding['severity'][] = ['high', 'medium', 'low'];
  const severityLabel: Record<ParsedFinding['severity'], keyof typeof en> = {
    high: 'inspectSeverityHigh',
    medium: 'inspectSeverityMedium',
    low: 'inspectSeverityLow',
  };

  const reviewerShort = (p: InspectProviderOption): string =>
    p.shortLabel ?? p.label;

  const runStageLabel =
    stage === 'preparing'
      ? t.inspectStagePreparing
      : elapsed < 10
        ? `${t.inspectStageStarting} ${elapsed > 0 ? `${elapsed}s` : ''}`.trim()
        : `${t.inspectStageRunning} ${elapsed}s`;

  return (
    <div className="review-ws" data-view="inspect">
      <header className="cr-head">
        <div className="cr-head-text">
          <h1>{t.inspectTitle}</h1>
          <p className="muted">{t.inspectScopeNote}</p>
        </div>
        <button
          type="button"
          className="cr-history-btn"
          data-trigger-key="inspect-history"
          aria-expanded={historyOpen}
          onClick={() => {
            setHistoryOpen((v) => !v);
            // Opening History dismisses the anchored source picker (beta.13.0).
            setConvPickerOpen(false);
          }}
        >
          {t.inspectHistory}
          {history.length > 0 && <span className="cr-count">{history.length}</span>}
        </button>
      </header>

      {historyOpen && (
        <Drawer
          title={t.inspectHistoryTitle}
          triggerKey="inspect-history"
          onClose={() => {
            setHistoryOpen(false);
            setHistoryDetail(null);
          }}
        >
          {history.length === 0 ? (
            <p className="muted">{t.inspectNoHistory}</p>
          ) : historyDetail !== null ? (
            <div className="cr-history-detail">
              <button type="button" onClick={() => setHistoryDetail(null)}>
                {t.back}
              </button>
              <p className="muted small">{new Date(historyDetail.at).toLocaleString()}</p>
              <p>
                {historyDetail.providerLabel} / {historyDetail.modelId} ·{' '}
                {historyDetail.targetSummary}
              </p>
              <p className="muted small">
                {historyDetail.status} · {Math.round(historyDetail.durationMs / 100) / 10}s
                {historyDetail.unchanged !== null &&
                  ` · ${historyDetail.unchanged ? t.inspectCheckUnchanged : '!'}`}
              </p>
              {historyDetail.preview !== '' && (
                <pre className="inspect-response">{historyDetail.preview}</pre>
              )}
              {historyDetail.error !== undefined && (
                <p className="muted small">{historyDetail.error}</p>
              )}
            </div>
          ) : (
            <ul className="review-history">
              {history.map((h, i) => (
                <li key={h.at + i} data-status={h.status}>
                  <button
                    type="button"
                    className="cr-history-row"
                    onClick={() => setHistoryDetail(h)}
                  >
                    <span className="muted small">{new Date(h.at).toLocaleString()}</span>
                    <span>
                      {h.providerLabel} / {h.modelId} · {h.targetSummary} · {h.status}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Drawer>
      )}

      <fieldset disabled={selectionLocked} aria-label={t.inspectTitle} style={{display:'contents'}}>
      <section className="cr-section" aria-label={t.inspectTarget}>
        <h3>{t.inspectTarget}</h3>
        <div className="cr-choices" role="radiogroup" aria-label={t.inspectTarget}>
          {(['conversation', 'code-file', 'project-changes'] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={sourceType === kind}
              data-target={kind}
              className={sourceType === kind ? 'cr-choice active' : 'cr-choice'}
              onClick={() => {
                setSourceType(kind);
                setConvPickerOpen(false);
                setPrepared(null);
                setResult(null);
                setResultReviewerLabel(null);
                setStage('idle');
              }}
            >
              {t[TARGET_LABEL[kind]]}
            </button>
          ))}
        </div>
      </section>

      <section className="cr-section" aria-label={t.inspectSource}>
        <h3>{t.inspectSource}</h3>
        {sourceType === 'conversation' ? (
          <div className="cr-source-wrap">
            <div className="cr-source-card" data-source="conversation">
              {selectedConversation !== null ? (
                <>
                  <div className="cr-source-main">
                    <strong>{selectedConversation.title}</strong>
                    <span className="muted small">
                      {selectedConversation.id === (props.activeConversationId ?? '')
                        ? t.inspectCurrentChat
                        : selectedConversation.projectLabel !== ''
                          ? selectedConversation.projectLabel
                          : t.inspectProjectless}
                      {selectedConversation.providerLabel !== undefined &&
                        ` · ${selectedConversation.providerLabel}${selectedConversation.modelLabel ? ` / ${selectedConversation.modelLabel}` : ''}`}
                      {relTime(selectedConversation.at) !== null && ` · ${relTime(selectedConversation.at)}`}
                      {selectedConversation.messageCount !== undefined &&
                        ` · ${selectedConversation.messageCount} ${t.inspectMessagesN}`}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="link-btn"
                    data-trigger-key="inspect-source"
                    aria-haspopup="listbox"
                    aria-expanded={convPickerOpen}
                    onClick={() => setConvPickerOpen((v) => !v)}
                  >
                    {t.inspectChange}
                  </button>
                </>
              ) : (
                <>
                  <span className="muted">{t.inspectChooseConversation}</span>
                  <button
                    type="button"
                    data-trigger-key="inspect-source"
                    aria-haspopup="listbox"
                    aria-expanded={convPickerOpen}
                    onClick={() => setConvPickerOpen((v) => !v)}
                  >
                    {t.inspectSelectSource}
                  </button>
                </>
              )}
            </div>
            {selectedConversation !== null && props.activeConversationId !== undefined && conversationId !== props.activeConversationId && (
              <div className="row" role="status">
                <p>{t.inspectSourceMustOpen}</p>
                {props.onOpenConversation && <button type="button" onClick={() => props.onOpenConversation?.(conversationId)}>{t.inspectOpenSource}</button>}
              </div>
            )}
            {convPickerOpen && (
              <SourcePicker
                t={t}
                conversations={props.conversations}
                onPick={(id) => {
                  // Dedicated review-source selection: stays inside
                  // Cross-Review — never navigates or mutates the
                  // conversation.
                  setConversationId(id);
                  setConvPickerOpen(false);
                  setPrepared(null);
                  setResult(null);
                  setResultReviewerLabel(null);
                  setError(null);
                  setStage('idle');
                }}
                onClose={() => setConvPickerOpen(false)}
              />
            )}
          </div>
        ) : (
          selectedProject !== null && !projPickerOpen ? (
            <p className="muted cr-context">
              {t.inspectProject}: {selectedProject.label}{' '}
              <button
                type="button"
                className="link-btn"
                onClick={() => setProjPickerOpen(true)}
              >
                {t.inspectChange}
              </button>
            </p>
          ) : (
            <div className="review-row">
              <label>{t.inspectProject}</label>
              <select
                value={projectId}
                onChange={(e) => {
                  setProjectId(e.target.value);
                  if (e.target.value !== '') setProjPickerOpen(false);
                }}
              >
                <option value="">{t.inspectChoose}</option>
                {props.projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
              {sourceType === 'project-changes' && projectId === '' && (
                <p className="muted small">{t.inspectNoProject}</p>
              )}
            </div>
          )
        )}
        {sourceType === 'code-file' && (
          <div className="review-row">
            {props.onPickFiles !== undefined && (
              <div className="row">
                <button
                  type="button"
                  disabled={selectedProject?.path === undefined}
                  title={selectedProject?.path === undefined ? t.inspectNoProject : undefined}
                  onClick={() => {
                    const root = selectedProject?.path;
                    if (root === undefined || props.onPickFiles === undefined) return;
                    void props.onPickFiles().then((absPaths) => {
                      setPickedFiles(
                        absPaths.slice(0, 4).map((abs) => ({
                          abs,
                          rel: relativizePath(root, abs),
                        })),
                      );
                    });
                  }}
                >
                  {t.inspectChooseFiles}
                </button>
              </div>
            )}
            {pickedFiles.length > 0 && (
              <ul className="cr-file-chips">
                {pickedFiles.map((f) => (
                  <li key={f.abs} className={f.rel === null ? 'cr-file-chip outside' : 'cr-file-chip'}>
                    <span>{f.rel ?? `${f.abs} (${t.inspectFileOutside})`}</span>
                    <button
                      type="button"
                      aria-label={t.cancel}
                      onClick={() =>
                        setPickedFiles((prev) => prev.filter((x) => x.abs !== f.abs))
                      }
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <label>{t.inspectPaths}</label>
            <textarea
              className="inspect-paths"
              rows={2}
              value={pathsText}
              placeholder={t.inspectPathsHint}
              onChange={(e) => setPathsText(e.target.value)}
            />
          </div>
        )}

      </section>

      {sourceType === 'conversation' && (
        <section className="cr-section" aria-label={t.inspectScope}>
          <h3>{t.inspectScope}</h3>
          <div className="cr-choices" role="radiogroup" aria-label={t.inspectScope}>
            {(
              [
                ['last_response', t.inspectScopeLastResponse],
                ['selected_messages', t.inspectScopeSelected],
                ['message_range', t.inspectScopeRange],
                ['entire_conversation', t.inspectScopeEntire],
              ] as const
            ).map(([s, label]) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={scope === s}
                className={scope === s ? 'cr-choice active' : 'cr-choice'}
                onClick={() => {
                  setScope(s);
                  setPrepared(null);
                  setResult(null);
                  setResultReviewerLabel(null);
                  setStage('idle');
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="cr-scope-detail" data-scope={scope}>
            {scope === 'last_response' &&
              (conversationId === '' ? (
                <p className="muted small">{t.inspectChooseConversation}</p>
              ) : listState === 'ready' ? (
                lastAssistant !== undefined ? (
                  <p className="muted small">
                    {t.inspectScopeLastResponse} · {t.inspectAssistantMsg}
                    {lastAssistant.at !== '' && ` · ${new Date(lastAssistant.at).toLocaleString()}`}
                  </p>
                ) : (
                  <p className="muted small" role="note">{t.inspectNoAssistant}</p>
                )
              ) : listState === 'loading' ? (
                <p className="muted small">{t.inspectLoadingMessages}</p>
              ) : (
                <p className="muted small">{t.inspectEstimateUnavailable}</p>
              ))}
            {scope === 'selected_messages' && (
              <p className="muted small">
                {selectedIds.length} {t.inspectMessagesN}{' '}
                <button
                  type="button"
                  className="link-btn"
                  data-trigger-key="inspect-messages"
                  onClick={() => setMsgPicker('multi')}
                >
                  {selectedIds.length > 0 ? t.inspectChangeSelection : t.inspectChooseMessages}
                </button>
              </p>
            )}
            {scope === 'message_range' && (
              <div className="cr-range">
                <div className="row">
                  <button
                    type="button"
                    className="link-btn"
                    data-trigger-key="inspect-range-start"
                    onClick={() => setMsgPicker('start')}
                  >
                    {t.inspectStartMessage}
                  </button>
                  <span aria-hidden="true">→</span>
                  <button
                    type="button"
                    className="link-btn"
                    data-trigger-key="inspect-range-end"
                    onClick={() => setMsgPicker('end')}
                  >
                    {t.inspectEndMessage}
                  </button>
                </div>
                {rangeValid && (
                  <p className="muted small">
                    {msgs[rangeStartIdx]!.role}: “{msgs[rangeStartIdx]!.preview.slice(0, 40)}” →{' '}
                    {msgs[rangeEndIdx]!.role}: “{msgs[rangeEndIdx]!.preview.slice(0, 40)}” ·{' '}
                    {rangeCount} {t.inspectMessagesN}
                  </p>
                )}
                {!rangeValid && rangeStart !== null && rangeEnd !== null && (
                  <p className="muted small" role="note">{t.inspectNoAssistant}</p>
                )}
              </div>
            )}
            {scope === 'entire_conversation' && (
              <p className="muted small">
                {conversationId === ''
                  ? t.inspectChooseConversation
                  : listState === 'ready'
                    ? `${msgs.length} ${t.inspectMessagesN} · ~${estTokens} ${t.inspectApproxTokens}`
                    : listState === 'loading'
                      ? t.inspectLoadingMessages
                      : t.inspectEstimateUnavailable}
              </p>
            )}
            {oversized && (
              <p className="muted small" role="note" data-note="oversized">
                {t.inspectTooLarge}{' '}
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setScope('selected_messages');
                    setMsgPicker('multi');
                  }}
                >
                  {t.inspectChooseMessages}
                </button>
              </p>
            )}
          </div>
        </section>
      )}

      <section className="cr-section" aria-label={t.inspectReviewer}>
        <h3>{t.inspectReviewer}</h3>
        <div className="cr-choices" role="radiogroup" aria-label={t.inspectReviewer}>
          {availableReviewers.map((p) => {
            const acpUnsupported = p.id === 'kimi' || p.id === 'grok';
            const reason = acpUnsupported ? t.inspectReadOnlyUnsupported : p.reason;
            const usable = p.connected && reason === null;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={providerId === p.id}
                className={providerId === p.id ? 'cr-choice reviewer active' : 'cr-choice reviewer'}
                disabled={!usable}
                title={reason ?? (p.connected ? undefined : t.inspectOffline)}
                onClick={() => {
                  setProviderId(p.id);
                  setModelId('');
                  setPrepared(null);
                }}
              >
                <span className="cr-reviewer-name">
                  <ProviderMark id={p.id} size={24} /> {reviewerShort(p)}
                </span>
                <span className="muted small">
                  {reason ?? (p.connected ? t.connected : t.inspectSetupRequired)}
                </span>
              </button>
            );
          })}
        </div>
        <details className="cr-advanced" data-advanced>
          <summary>
            {t.inspectAdvanced}
            <span className="muted small cr-advanced-summary">
              {(providerId === 'muxboost-local'
                ? 'MU-1 High'
                : models.find((m) => m.modelId === effectiveModel)?.displayName ??
                  effectiveModel) || t.inspectProviderDefault}
              {' · '}
              {t[FOCUS_LABEL[focus]]}
            </span>
          </summary>
          <div className="review-row">
            <label>{t.inspectModel}</label>
            {providerId === 'muxboost-local' ? (
              <span className="muted">MU-1 High</span>
            ) : (
              <select
                value={effectiveModel}
                onChange={(e) => setModelId(e.target.value)}
                disabled={models.length === 0}
              >
                {models.length === 0 && <option value="">{t.inspectProviderDefault}</option>}
                {models.map((m) => (
                  <option key={m.modelId} value={m.modelId}>{m.displayName ?? m.modelId}</option>
                ))}
              </select>
            )}
          </div>
          <div className="review-row">
            <label>{t.inspectFocus}</label>
            <select value={focus} onChange={(e) => setFocus(e.target.value as MuxBoostInspectFocus)}>
              {FOCUSES.map((f) => (
                <option key={f} value={f}>{t[FOCUS_LABEL[f]]}</option>
              ))}
            </select>
          </div>
        </details>
      </section>

      </fieldset>
      <div className="cr-run">
        <button
          type="button"
          className="primary"
          disabled={!canRun}
          onClick={() => void prepare()}
        >
          {t.inspectRunOnce}
        </button>
        <p className="muted small">{t.inspectSafetyNote}</p>
        {(!availability?.enabled||availability.busy)&&<p className="muted" role="status">{availabilityReason}</p>}
        {error !== null && <p className="muted" role="alert">{error}</p>}
      </div>

      {stage === 'preparing' && (
        <p className="muted" role="status">
          {t.inspectStagePreparing}
        </p>
      )}

      {stage === 'consent' && prepared !== null && (
        /* F04 (beta.13.2): consent is a decision surface — it renders as a
         * viewport-fixed overlay so Run/Cancel are always reachable at
         * normal window sizes regardless of page scroll. */
        <div
          className="cr-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setPrepared(null);
              setStage('idle');
            }
          }}
        >
          <div
            className="review-card"
            data-card="consent"
            role="dialog"
            aria-label={t.inspectConsentTitle}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setPrepared(null);
                setStage('idle');
              }
            }}
          >
            <h2>{t.inspectConsentTitle}</h2>
            <p className="muted">{prepared.notice}</p>
            <p className="muted small">{prepared.targetSummary} · {prepared.evidenceBytes} B</p>
            <details>
              <summary className="muted small">{prepared.prompt.slice(0, 160)}…</summary>
              <pre className="inspect-prompt">{prepared.prompt.slice(0, 3000)}</pre>
            </details>
            <div className="dialog-actions">
              <button onClick={() => { setPrepared(null); setStage('idle'); }}>{t.cancel}</button>
              <button className="primary" onClick={() => void run()}>
                {t.inspectRunOnce}
              </button>
            </div>
          </div>
        </div>
      )}

      {stage === 'running' && (
        <div className="review-card cr-progress" data-card="running" role="status">
          <p>{runStageLabel}</p>
          <p className="muted small">{t.inspectSafetyNote}</p>
          <button type="button" disabled={cancelling} onClick={() => void cancelReview()}>{cancelling ? 'Stopping review…' : t.cancel}</button>
          {cancelling && <p>Cancellation requested. Waiting for the review and cancellation to settle.</p>}
        </div>
      )}

      {msgPicker !== null && msgList !== null && (
        <MessagePicker
          t={t}
          messages={msgs}
          multi={msgPicker === 'multi'}
          selected={msgPicker === 'multi' ? selectedSet : new Set([msgPicker === 'start' ? rangeStart : rangeEnd].filter((v): v is string => v !== null))}
          onToggle={(id) => {
            if (msgPicker === 'multi') {
              setSelectedIds((prev) =>
                prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
              );
            } else {
              if (msgPicker === 'start') setRangeStart(id);
              else setRangeEnd(id);
              setMsgPicker(null);
            }
          }}
          onClose={() => setMsgPicker(null)}
        />
      )}

      {result !== null && (
        <div className="review-card" data-card="result" data-status={result.status}>
          <h2>
            {result.status === 'OK' ? t.inspectResultOk : result.status === 'CANCELLED' ? t.inspectResultCancelled : t.inspectResultFailed}
            {parsed?.verdict !== null && parsed?.verdict !== undefined && (
              <span className="status-chip" data-verdict={parsed.verdict}>{parsed.verdict}</span>
            )}
          </h2>
          <p className="muted small">
            {result.targetSummary} · {resultReviewerLabel ?? result.providerId} / {result.modelId} · {Math.round(result.durationMs / 100) / 10}s
          </p>
          {result.error !== undefined && <p role="alert">{result.error}</p>}
          {structured && result.status === 'OK' ? (
            <>
              {parsed!.summary !== null && (
                <>
                  <h3 className="cr-sub">{t.inspectSummary}</h3>
                  <p>{parsed!.summary}</p>
                </>
              )}
              {parsed!.findings.length > 0 && (
                <>
                  <h3 className="cr-sub">{t.inspectFindings}</h3>
                  {severityOrder.map((sev) => {
                    const list = parsed!.findings.filter((f) => f.severity === sev);
                    if (list.length === 0) return null;
                    return (
                      <div key={sev} className="cr-sev" data-sev={sev}>
                        <h4>
                          {t[severityLabel[sev]]} <span className="muted small">{list.length}</span>
                        </h4>
                        <ul>
                          {list.map((f, i) => (
                            <li key={i}>{f.text}</li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </>
              )}
              {parsed!.evidence !== null && (
                <>
                  <h3 className="cr-sub">{t.inspectEvidence}</h3>
                  <pre className="inspect-response">{parsed!.evidence}</pre>
                </>
              )}
            </>
          ) : (
            result.responseText !== '' && <pre className="inspect-response">{result.responseText}</pre>
          )}
          <ul className="review-checks">
            {result.diagnostics.targetUnchanged !== null && (
              <li data-ok={result.diagnostics.targetUnchanged}>{t.inspectCheckUnchanged}</li>
            )}
            <li data-ok={!result.diagnostics.permissionRequested}>{t.inspectCheckNoPermits}</li>
          </ul>
          {result.diagnostics.notice !== undefined && <p className="muted small">{result.diagnostics.notice}</p>}
          {result.status === 'OK' && (
            <div className="dialog-actions">
              {canFeedback && (
                <button
                  onClick={() => props.onSendFeedback?.(preparedTarget!.conversationId!, result.responseText)}
                >
                  {t.inspectSendFeedback}
                </button>
              )}
              <button onClick={() => void prepare('suggest-fix')}>{t.inspectSuggestFix}</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** beta.12.8 §11: dedicated review-source picker — a compact searchable
 * overlay grouped Recent / Projects / Projectless. beta.13.0: rendered as an
 * anchored popover below the Source card (out of flow — never a permanent
 * panel). Selecting a source keeps the user inside Cross-Review (never
 * navigates like a sidebar row); Escape / click-outside / target-mode change
 * / History all close it. */
function SourcePicker(props: {
  t: typeof en;
  conversations: readonly InspectConversationOption[];
  onPick: (id: string) => void;
  onClose: () => void;
}): React.ReactElement {
  const { t } = props;
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const popRef = useRef<HTMLDivElement>(null);
  // Click outside the popover (and not on its anchor trigger) closes it;
  // Escape closes even if focus has left the search field.
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const el = e.target;
      if (!(el instanceof Element)) return;
      if (popRef.current?.contains(el)) return;
      if (el.closest('[data-trigger-key="inspect-source"]') !== null) return;
      props.onClose();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        props.onClose();
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const query = q.trim().toLowerCase();
  const filtered = props.conversations.filter(
    (c) => query === '' || c.title.toLowerCase().includes(query) || c.projectLabel.toLowerCase().includes(query),
  );
  const recent = filtered.slice(0, 6);
  const rest = filtered.slice(6);
  const projectGroups = useMemo(() => {
    const groups = new Map<string, InspectConversationOption[]>();
    for (const c of rest) {
      if (c.projectLabel === '') continue;
      const list = groups.get(c.projectLabel) ?? [];
      list.push(c);
      groups.set(c.projectLabel, list);
    }
    return [...groups.entries()];
  }, [rest]);
  const projectless = rest.filter((c) => c.projectLabel === '');
  // Flat rows in render order — keyboard navigation indexes into this.
  const rows = useMemo(
    () => [...recent, ...projectGroups.flatMap(([, list]) => list), ...projectless],
    [recent, projectGroups, projectless],
  );
  useEffect(() => setActive(0), [query]);
  function pick(i: number): void {
    const c = rows[i];
    if (c !== undefined) props.onPick(c.id);
  }
  function row(c: InspectConversationOption, i: number): React.ReactElement {
    return (
      <li key={c.id}>
        <button
          type="button"
          role="option"
          aria-selected={i === active}
          className={i === active ? 'cr-pick-row active' : 'cr-pick-row'}
          onMouseEnter={() => setActive(i)}
          onClick={() => props.onPick(c.id)}
        >
          <span className="cr-pick-title">{c.title}</span>
          <span className="muted small">
            {c.projectLabel || t.inspectProjectless}
            {c.providerLabel !== undefined && ` · ${c.providerLabel}`}
            {relTime(c.at) !== null && ` · ${relTime(c.at)}`}
            {c.messageCount !== undefined && ` · ${c.messageCount} ${t.inspectMessagesN}`}
          </span>
        </button>
      </li>
    );
  }
  let i = -1;
  return (
    <div
      ref={popRef}
      className="cr-picker-pop"
      role="dialog"
      aria-label={t.inspectSelectSource}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); props.onClose(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((v) => Math.min(v + 1, rows.length - 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((v) => Math.max(v - 1, 0)); }
        else if (e.key === 'Enter') { e.preventDefault(); pick(active); }
      }}
    >
      <input
        autoFocus
        type="search"
        className="gallery-search"
        placeholder={t.inspectSearchConversations}
        aria-label={t.inspectSearchConversations}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="cr-pick-list" role="listbox">
        {recent.length > 0 && <li className="cr-pick-head">{t.inspectRecent}</li>}
        {recent.map((c) => row(c, ++i))}
        {projectGroups.map(([label, list]) => (
          <React.Fragment key={label}>
            <li className="cr-pick-head">{t.inspectProjects} · {label}</li>
            {list.map((c) => row(c, ++i))}
          </React.Fragment>
        ))}
        {projectless.length > 0 && <li className="cr-pick-head">{t.inspectProjectless}</li>}
        {projectless.map((c) => row(c, ++i))}
        {rows.length === 0 && <li className="muted cr-pick-head">{t.pluginNoMatch}</li>}
      </ul>
    </div>
  );
}

/** beta.12.8 §14/§15: compact transcript picker. Multi mode = non-contiguous
 * checkboxes for Selected messages; single mode = one endpoint for Message
 * range. Rows show role + bounded snippet + timestamp; stable message ids. */
function MessagePicker(props: {
  t: typeof en;
  messages: readonly MuxBoostInspectMessageList['messages'][number][];
  multi: boolean;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onClose: () => void;
}): React.ReactElement {
  const { t } = props;
  return (
    /* F04 (beta.13.2): the message-selection surface is a viewport-fixed
     * overlay — the list scrolls internally and Save stays reachable at
     * normal window sizes, independent of page scroll position. */
    <div
      className="cr-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
    <div
      className="cr-picker"
      role="dialog"
      aria-label={t.inspectChooseMessages}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); props.onClose(); }
      }}
    >
      <ul className="cr-pick-list cr-msg-list">
        {props.messages.map((m) => (
          <li key={m.id}>
            <label className="cr-msg-row">
              {props.multi ? (
                <input
                  type="checkbox"
                  checked={props.selected.has(m.id)}
                  onChange={() => props.onToggle(m.id)}
                />
              ) : (
                <input
                  type="radio"
                  name="cr-msg-single"
                  checked={props.selected.has(m.id)}
                  onChange={() => props.onToggle(m.id)}
                />
              )}
              <span className="cr-msg-role muted small">{m.role}</span>
              <span className="cr-msg-text">{m.preview}</span>
              {m.at !== '' && (
                <span className="muted small">{new Date(m.at).toLocaleString()}</span>
              )}
            </label>
          </li>
        ))}
        {props.messages.length === 0 && (
          <li className="muted cr-pick-head">{t.inspectNoChat}</li>
        )}
      </ul>
      {props.multi && (
        <div className="dialog-actions">
          <span className="muted small">
            {props.selected.size} {t.inspectMessagesN}
          </span>
          <button type="button" className="primary" onClick={props.onClose}>
            {t.save}
          </button>
        </div>
      )}
    </div>
    </div>
  );
}
