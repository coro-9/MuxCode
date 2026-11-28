// MuxBot renderer state (contract §08): one hook owns the window.muxBot
// bridge, event subscription, and live detail refresh. All mutations flow
// through the main-process store; the renderer never holds authoritative
// state.

import * as React from 'react';
import type {
  MuxBotApi,
  MuxBotCatalog,
  MuxBotDetail,
  MuxBotEvent,
  MuxBotPendingApproval,
  MuxBotProjectList,
  MuxBotResult,
  MuxBotToolRow,
} from '../../muxbot/contracts.js';
import {
  isBuiltInTradingBot,
  isBuiltInTradingProject,
  isReservedTradingWorkspaceToolId,
} from '../../shared/built-in-trading-policy.js';

export interface PendingApprovalRow {
  readonly projectId: string;
  readonly jobId: string;
  readonly invocationId: string;
  readonly botId: string;
  readonly approval: MuxBotPendingApproval;
}

export interface MuxBotState {
  readonly available: boolean;
  readonly list: MuxBotProjectList | null;
  readonly detail: MuxBotDetail | null;
  readonly catalog: MuxBotCatalog | null;
  readonly tools: readonly MuxBotToolRow[] | null;
  /** Live token deltas accumulated per invocationId (bounded). */
  readonly deltas: Readonly<Record<string, string>>;
  readonly approvals: readonly PendingApprovalRow[];
  readonly error: string | null;
  readonly api: MuxBotApi | null;
  readonly refresh: () => void;
  readonly clearError: () => void;
  /** Invoke a mutation; resolves null and sets `error` on failure. */
  readonly call: <T>(fn: (api: MuxBotApi) => Promise<MuxBotResult<T>>) => Promise<T | null>;
}

const DELTA_CAP = 48 * 1024;

export function useMuxBot(): MuxBotState {
  const api = React.useMemo<MuxBotApi | null>(() => (typeof window === 'undefined' ? null : window.muxBot ?? null), []);
  const [list, setList] = React.useState<MuxBotProjectList | null>(null);
  const [detail, setDetail] = React.useState<MuxBotDetail | null>(null);
  const [catalog, setCatalog] = React.useState<MuxBotCatalog | null>(null);
  const [tools, setTools] = React.useState<readonly MuxBotToolRow[] | null>(null);
  const [deltas, setDeltas] = React.useState<Record<string, string>>({});
  const [approvals, setApprovals] = React.useState<PendingApprovalRow[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [tick, setTick] = React.useState(0);

  const projectId = list?.selectedProjectId ?? null;

  // Coalesced refresh: event bursts (one activity append per mutation) become
  // at most one refetch per ~120ms. Catalog changes use their own channel.
  const refreshTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = React.useCallback(() => {
    if (refreshTimer.current !== null) return;
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      setTick((n) => n + 1);
    }, 120);
  }, []);
  React.useEffect(
    () => () => {
      if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
    },
    [],
  );
  const clearError = React.useCallback(() => setError(null), []);

  // Unwrap helpers — surface main-side error codes without throwing through
  // the render path.
  const unwrap = React.useCallback(<T,>(r: MuxBotResult<T>): T => {
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  }, []);
  const call = React.useCallback(
    async <T,>(fn: (api: MuxBotApi) => Promise<MuxBotResult<T>>): Promise<T | null> => {
      if (!api) return null;
      try {
        return unwrap(await fn(api));
      } catch (e) {
        setError(e instanceof Error ? e.message : 'MuxBot operation failed.');
        return null;
      }
    },
    [api, unwrap],
  );

  React.useEffect(() => {
    if (!api) return;
    let dead = false;
    void api
      .list()
      .then((r) => {
        if (dead) return;
        if (r.ok) setList(r.value);
        else setError(r.error.message);
      })
      .catch(() => undefined);
    void api
      .catalog()
      .then((r) => {
        if (!dead && r.ok) setCatalog(r.value);
      })
      .catch(() => undefined);
    return () => {
      dead = true;
    };
  }, [api, tick]);

  React.useEffect(() => {
    if (!api || !projectId) {
      setDetail(null);
      setTools(null);
      setApprovals([]);
      return;
    }
    let dead = false;
    setDetail((prev) => (prev && prev.project.id === projectId ? prev : null));
    setTools((prev) => (detail && detail.project.id === projectId ? prev : null));
    setApprovals((prev) => prev.filter((p) => p.projectId === projectId));
    void api
      .detail(projectId)
      .then((r) => {
        if (dead) return;
        if (r.ok) {
          setDetail(r.value);
          if (isBuiltInTradingProject(r.value.project)) {
            setTools([]);
            setApprovals([]);
            return;
          }
          // Rehydrate pending approvals from persisted invocations so a
          // renderer reload keeps approval banners actionable.
          const pending: PendingApprovalRow[] = [];
          for (const inv of r.value.invocations) {
            if (isBuiltInTradingBot(r.value.bots.find((b) => b.id === inv.botId))) continue;
            if (inv.pendingApproval && inv.status === 'waiting-approval') {
              pending.push({
                projectId,
                jobId: inv.jobId,
                invocationId: inv.id,
                botId: inv.botId,
                approval: inv.pendingApproval,
              });
            }
          }
          setApprovals(pending);
          void api
            .tools(projectId)
            .then((tr) => {
              if (!dead && tr.ok) setTools(tr.value.filter((t) => !isReservedTradingWorkspaceToolId(t.id)));
            })
            .catch(() => undefined);
        } else {
          setDetail(null);
          setTools(null);
          setApprovals([]);
          setError(r.error.message);
        }
      })
      .catch(() => undefined);
    return () => {
      dead = true;
    };
  }, [api, projectId, tick]);

  // Event subscription: list refresh on any mutation; detail refresh on
  // project-scoped events; deltas accumulate; approvals upsert/clear.
  React.useEffect(() => {
    if (!api) return;
    return api.onEvent((event: MuxBotEvent) => {
      if (event.type === 'list') {
        refresh();
        return;
      }
      if (event.type === 'delta') {
        setDeltas((prev) => {
          const cur = prev[event.invocationId] ?? '';
          const next = (cur + event.text).slice(-DELTA_CAP);
          return { ...prev, [event.invocationId]: next };
        });
        return;
      }
      if (event.type === 'approval') {
        setApprovals((prev) => {
          const rest = prev.filter((p) => p.invocationId !== event.invocationId);
          return [
            ...rest,
            {
              projectId: event.projectId,
              jobId: event.jobId,
              invocationId: event.invocationId,
              botId: event.botId,
              approval: event.approval,
            },
          ];
        });
        return;
      }
      if (event.type === 'catalog') {
        void api.catalog().then((r) => r.ok && setCatalog(r.value));
        return;
      }
      // project / job / invocation / activity → refresh selected detail;
      // stale approvals are pruned by the detail effect below.
      refresh();
    });
  }, [api, refresh]);

  // Rehydrate pending approvals is also driven by the detail effect above.

  // Derived approvals cleanup: drop entries whose invocation no longer waits.
  React.useEffect(() => {
    if (!detail) return;
    if (isBuiltInTradingProject(detail.project)) {
      setApprovals((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const waiting = new Set(
      detail.invocations
        .filter((i) => i.status === 'waiting-approval' && i.pendingApproval && !isBuiltInTradingBot(detail.bots.find((b) => b.id === i.botId)))
        .map((i) => i.id),
    );
    setApprovals((prev) => {
      const filtered = prev.filter((p) => p.projectId === detail.project.id && waiting.has(p.invocationId));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [detail]);

  return React.useMemo(
    () => ({
      available: api !== null,
      list,
      detail,
      catalog,
      tools,
      deltas,
      approvals,
      error,
      api,
      refresh,
      clearError,
      call,
    }),
    [api, list, detail, catalog, tools, deltas, approvals, error, refresh, clearError, call],
  );
}
