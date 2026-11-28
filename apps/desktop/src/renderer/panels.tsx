// Settings + profile + usage + model + permission + skill panels.
// Pure presentational components over the typed preload bridge: every fact
// shown here names its host source, and unavailable legs render as honest
// unavailable states — never fixtures, never derived percentages.

import * as React from 'react';
import {TypographyGallery} from './typography.js';
import { Connections, UsageSummary } from './connections.js';
import {useProviderConnection,useProviderQuota} from './provider-telemetry.js';
import { PluginsPanel } from './plugins.js';
import { MuxBoostDiagnostics } from './muxboost/diagnostics.js';
import { MuxBoostPage, useMuxBoost } from './muxboost/page.js';
import { muxBoostCopy } from './muxboost/strings.js';
import { recoveryDiagnostics } from './recovery-diagnostics.js';
import { copyDiagnosticsText } from './diagnostics-clipboard.js';
import {
  UsageDashboard,
  type ProviderStatusRow,
  type ProviderUsageRow,
} from './provider-usage-view.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AppPreferences,
  AttachmentRetention,
  AuthStatusReport,
  BundledSkillTarget,
  ModelCatalogReport,
  NativeStateReport,
  PermissionReport,
  PreloadApi,
  ProductPermission,
  ProjectEntry,
  ProviderId,
  ProviderSkillsReport,
  RuntimeStatusReport,
  SessionUsageReport,
  SkillListReport,
} from '@muse-code-desktop/shared-contracts';
import { bundledSkillsFor } from '@muse-code-desktop/shared-contracts';
import {useNativeSkills,useMuseSkills,nativeSkillsState,museSkillsState,skillsConnectionKey} from './skill-catalog-state.js';
import type { en } from './locales/en.js';
import {
  classifySkills,
  groupSkillsForSettings,
} from './skill-ownership.js';
import {
  Button,
  Dialog,
  Field,
  Icon,
  Meter,
  OverlayLayer,
  SearchInput,
  SkillsIcon,
  type IconName,
} from './primitives.js';

/**
 * Muse-styled close confirmation (UX4-02): replaces the native
 * MessageBox presentation with identical safe semantics. Initial focus
 * lands on the safe Return action, so Enter cannot accidentally quit;
 * the destructive action needs deliberate focus. Escape/backdrop always
 * cancel via the shared Dialog (never confirm).
 */
export function CloseConfirm({
  t,
  active,
  onReturn,
  onQuit,
}: {
  t: T;
  active: boolean;
  onReturn: () => void;
  onQuit: () => void;
}): React.ReactElement {
  return (
    <Dialog
      title={active ? t.activeQuitTitle : t.quitTitle}
      triggerKey="close-confirm"
      onCancel={onReturn}
    >
      <p className="muted">{active ? t.activeQuitDetail : t.quitDetail}</p>
      <div className="dialog-actions">
        <Button onClick={onReturn}>
          {active ? t.activeReturn : t.quitReturn}
        </Button>
        <Button variant="danger" onClick={onQuit}>
          {active ? t.activeQuitConfirm : t.quitConfirm}
        </Button>
      </div>
    </Dialog>
  );
}

/** Per-field reset: restores one row to its default through the same
 * validated field-level save path (UX3 §23: modified-only, per-field). */
export function ResetField({
  label,
  onReset,
}: {
  label: string;
  onReset: () => void;
}): JSX.Element {
  return (
    <Button small variant="ghost" onClick={onReset} aria-label={label}>
      {label}
    </Button>
  );
}
import {
  type ProjectColorToken,
  type ProjectIconId,
  type TimeFormatChoice,
} from '@muse-code-desktop/shared-contracts';
import {
  PROJECT_PICKER_ICONS,
  PROJECT_SWATCHES,
  REVEAL_DELAY_MS,
  glyphForProjectIcon,
  moveGridActive,
  projectColorValue,
  revealDurationMs,
  swatchCheckColor,
} from './project-identity.js';
import {
  SETTINGS_ORDER,
  SETTINGS_SECTIONS,
  generalRowById,
  matchGeneralRow,
  modifiedGeneralRows,
  searchSettingsSections,
  type SettingsSection,
} from './settings-registry.js';
import { playTestTone } from './sound.js';
import { ProviderMark } from './provider-brand.js';

export type { SettingsSection };

type T = typeof en;

export interface PanelsApi {
  readonly api: () => PreloadApi;
  readonly t: T;
}

// ── Usage: three visibly distinct concepts ──────────────────────────────────

/**
 * Allowance meter view-model (UX3 §§07/20, U05/U06). With no proven
 * subscription-allowance source both windows render as honest unknown
 * with short labels — never session counters, never context occupancy,
 * never fabricated bars. When a safe source is proven, its windows flow
 * through domain normalizeUsageWindow here before display.
 */
export function allowanceMeters(t: T): Array<{
  label: string;
  trailing: string;
  value: number | null;
}> {
  return [
    { label: t.usageCurrent, trailing: t.quotaUnknown, value: null },
    { label: t.usageWeekly, trailing: t.quotaUnknown, value: null },
  ];
}

/**
 * Clock formatting honoring the time-format preference (UX3 §22): System
 * defers to the OS locale; 12/24 pin the hour cycle. UTC stays internal —
 * only display formatting changes, never the stored timestamps.
 */
export function formatClock(ms: number, format: TimeFormatChoice): string {
  if (format === '12' || format === '24') {
    return new Date(ms).toLocaleString(undefined, { hour12: format === '12' });
  }
  return new Date(ms).toLocaleString();
}

export function UsagePanel({
  api,
  t,
  sessionId,
  title,
  timeFormat,
}: PanelsApi & {
  sessionId: string | null;
  /** Section heading override (settings renders its own registry title). */
  title?: string;
  timeFormat?: TimeFormatChoice;
}): React.ReactElement {
  const heading = title ?? t.accountUsage;
  const [report, setReport] = useState<SessionUsageReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const museConnection=useProviderConnection(api,'muse');
  const allowance=useProviderQuota(api,museConnection);

  async function refresh(): Promise<void> {
    void allowance.refresh();
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    try {
      setReport(await api().sessionUsage(sessionId));
    } catch (err) {
      setError(err instanceof Error ? err.message : t.turnFailed);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setReport(null);
    setError(null);
    if (sessionId) void refresh();
    // session-scoped load only; explicit refresh otherwise (no model-turn polling).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  /** One measured field: value or em-dash, never a zero fallback. */
  function field(label: string, value: number | null): React.ReactElement {
    return (
      <div className="usage-field">
        <span className="muted">{label}</span>
        <span className="mono">
          {value === null ? '—' : value.toLocaleString()}
        </span>
      </div>
    );
  }

  function tokenBlock(
    v: { prompt: number; output: number; total: number } | null,
  ): React.ReactElement {
    if (!v) return <p className="muted">{t.neverReported}</p>;
    return (
      <>
        {field(t.promptTokens, v.prompt)}
        {field(t.outputTokens, v.output)}
        {field(t.totalTokens, v.total)}
      </>
    );
  }

  function freshness(): string {
    if (!report) return '';
    const ms = Date.parse(report.fetchedAt);
    if (Number.isNaN(ms)) return report.fetchedAt;
    return formatClock(ms, timeFormat ?? 'system');
  }

  return (
    <section className="panel" aria-label={heading}>
      {title === undefined && <h3>{heading}</h3>}
      {sessionId && (
        <div className="row">
          <button
            disabled={loading}
            onClick={() => {
              void refresh();
            }}
          >
            {t.refresh}
          </button>
          {report && (
            <span className="muted" title={report.fetchedAt}>
              {t.lastRefresh}: {freshness()}
            </span>
          )}
        </div>
      )}
      {loading && <p role="status">{t.checking}</p>}
      {error && (
        <div role="alert" className="error">
          <p>{error}</p>
        </div>
      )}
      <div className="usage-section">
        <h4>{t.usageAllowance}</h4>
        {allowance.usage?<UsageSummary usage={allowance.usage}/>:<>{allowanceMeters(t).map(m=><Meter key={m.label} label={m.label} trailing={m.trailing} value={m.value}/>)}<p className="muted">Waiting for a verified Muse usage observation.</p></>}
      </div>
      <div className="usage-section">
        <h4>{t.usageSession}</h4>
        {!sessionId && <p className="muted">{t.usageNeedSession}</p>}
        {sessionId && tokenBlock(report?.cumulative ?? null)}
        {sessionId && (
          <>
            <h5>{t.usageLastTurn}</h5>
            {tokenBlock(report?.lastTurn ?? null)}
          </>
        )}
      </div>
      <div className="usage-section">
        <h4>{t.usageContext}</h4>
        {!sessionId && <p className="muted">{t.usageNeedSession}</p>}
        {sessionId && !report?.context && (
          <p className="muted">{t.neverReported}</p>
        )}
        {sessionId && report?.context && (
          <p>
            {report.context.usedTokens.toLocaleString()}
            {report.context.windowTokens !== null
              ? ` / ${report.context.windowTokens.toLocaleString()}`
              : ''}{' '}
            {t.tokensUnit} ({report.context.pressure})
          </p>
        )}
        <p className="muted">{t.staleNote}</p>
      </div>
    </section>
  );
}

// ── Models: host catalog, host-confirmed selection ──────────────────────────

export function ModelPanel({
  api,
  t,
  sessionId,
  onEffective,
}: PanelsApi & {
  sessionId: string | null;
  onEffective: (modelId: string | null) => void;
}): React.ReactElement {
  const [catalog, setCatalog] = useState<ModelCatalogReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setCatalog(null);
    setError(null);
    if (!sessionId) return;
    let cancelled = false;
    api()
      .modelCatalog(sessionId)
      .then(
        (c) => {
          if (!cancelled) {
            setCatalog(c);
            onEffective(c.effectiveModelId);
          }
        },
        (err: unknown) => {
          if (!cancelled)
            setError(err instanceof Error ? err.message : t.turnFailed);
        },
      );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  async function choose(modelId: string): Promise<void> {
    if (!sessionId || pending) return;
    setPending(true);
    setError(null);
    const previous = catalog?.effectiveModelId ?? null;
    try {
      const r = await api().selectModel(sessionId, modelId);
      onEffective(r.effectiveModelId);
      if (!r.applied) {
        onEffective(previous);
        setError(`${t.modelRejected} ${r.note}`);
      }
      const fresh = await api()
        .modelCatalog(sessionId)
        .catch(() => null);
      if (fresh) {
        setCatalog(fresh);
        onEffective(fresh.effectiveModelId);
      }
    } catch (err) {
      onEffective(previous);
      setError(err instanceof Error ? err.message : t.modelRejected);
    } finally {
      setPending(false);
    }
  }

  if (!sessionId) return <p className="muted">{t.chooseProjectToSend}</p>;
  if (error && !catalog)
    return (
      <div role="alert" className="error">
        <p>{error}</p>
      </div>
    );
  if (!catalog) return <p role="status">{t.checking}</p>;
  if (catalog.unavailable) {
    return (
      <div role="alert" className="error">
        <p>{catalog.unavailable}</p>
      </div>
    );
  }
  if (catalog.models.length === 0)
    return <p className="muted">{t.modelCatalogEmpty}</p>;
  return (
    <section className="panel" aria-label={t.models}>
      <h3>{t.modelLabel}</h3>
      <ul className="model-list">
        {catalog.models.map((m) => (
          <li
            key={m.id}
            className={m.id === catalog.effectiveModelId ? 'active' : ''}
          >
            <button
              disabled={pending}
              onClick={() => {
                void choose(m.id);
              }}
              aria-pressed={m.id === catalog.effectiveModelId}
            >
              {m.label}
              {m.isDefault ? ' •' : ''}
            </button>
            <span className="muted mono">{m.id}</span>
          </li>
        ))}
      </ul>
      <p className="muted">{t.modelChangeNote}</p>
      <p className="muted">{t.contributorUndeclared}</p>
      <p className="muted">{t.reasoningUnavailable}</p>
      {error && (
        <div role="alert" className="error">
          <p>{error}</p>
        </div>
      )}
    </section>
  );
}

// ── Permissions: three product labels onto verified wire modes ──────────────

const PERM_ORDER: ProductPermission[] = ['ask', 'scoped-auto', 'full'];

/** Host wire mode → product label (beta.12.9: internal enum names like
 * onRequest/promptUnmatched/allowAll never render in normal UI). */
const WIRE_TO_PERM: Record<string, ProductPermission | 'readonly'> = {
  onRequest: 'ask',
  promptUnmatched: 'scoped-auto',
  allowAll: 'full',
  readonly: 'readonly',
};

export function PermissionPanel({
  api,
  t,
  sessionId,
}: PanelsApi & {
  sessionId: string | null;
}): React.ReactElement {
  const [report, setReport] = useState<PermissionReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmFull, setConfirmFull] = useState(false);
  const [busy, setBusy] = useState(false);

  async function load(): Promise<void> {
    setError(null);
    try {
      setReport(await api().permissionState(sessionId));
    } catch (err) {
      setError(err instanceof Error ? err.message : t.turnFailed);
    }
  }

  useEffect(() => {
    setReport(null);
    setConfirmFull(false);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  async function apply(p: ProductPermission): Promise<void> {
    if (!sessionId || busy) return;
    if (p === 'full' && !confirmFull) {
      setConfirmFull(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setReport(await api().setPermission(sessionId, p));
      setConfirmFull(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.turnFailed);
    } finally {
      setBusy(false);
    }
  }

  const titles: Record<ProductPermission | 'readonly', string> = {
    ask: t.permAsk,
    'scoped-auto': t.permAuto,
    full: t.permFull,
    readonly: t.permReadOnly,
  };
  const hints: Record<ProductPermission, string> = {
    ask: t.permAskHint,
    'scoped-auto': t.permAutoHint,
    full: t.permFullHint,
  };
  const effectiveLabel = report?.effectiveMode
    ? titles[WIRE_TO_PERM[report.effectiveMode] ?? 'ask']
    : '—';

  return (
    <section className="panel" aria-label={t.permissions}>
      <h3>{t.permissions}</h3>
      {error && (
        <div role="alert" className="error">
          <p>{error}</p>
        </div>
      )}
      <div className="perm-list" role="radiogroup" aria-label={t.permissions}>
        {PERM_ORDER.map((p) => (
          <label
            key={p}
            data-perm={p}
            className={report?.requested === p ? 'selected' : ''}
          >
            <input
              type="radio"
              name="permission"
              checked={report?.requested === p}
              disabled={busy || !sessionId}
              onChange={() => {
                void apply(p);
              }}
            />
            <span>
              <strong>{titles[p]}</strong>
            </span>
            <small className="muted">{hints[p]}</small>
          </label>
        ))}
      </div>
      {confirmFull && (
        <Dialog
          title={t.permFullChatTitle}
          triggerKey="perm-session-full"
          onCancel={() => setConfirmFull(false)}
        >
          <div className="perm-full-warn">
            <p>{t.permFullChatBody1}</p>
            <p>{t.permFullChatBody2}</p>
            <p>{t.permFullChatBody3}</p>
          </div>
          <div className="dialog-actions">
            <Button variant="ghost" onClick={() => setConfirmFull(false)}>
              {t.cancel}
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                void apply('full');
              }}
            >
              {t.permFullChatConfirm}
            </Button>
          </div>
        </Dialog>
      )}
      {report && report.requested === 'full' && (
        <div className="row">
          <button
            disabled={busy}
            onClick={() => {
              void apply('ask');
            }}
          >
            {t.backToSafe}
          </button>
        </div>
      )}
      <p>
        {t.requestedLabel}: {report ? titles[report.requested] : '…'}
        {' · '}
        {t.effectiveLabel}: {effectiveLabel}
      </p>
      <p className="muted">{t.sandboxNote}</p>
      {report?.unavailable && <p className="muted">{report.unavailable}</p>}
    </section>
  );
}

// ── Global default permission (beta.12.9): Settings > Permissions sets the
// mode NEW conversations start with. Same three-card perm-list layout as the
// per-chat panel; Ask/Approve apply immediately, Full Access requires the
// strong scroll + acknowledgment dialog before anything persists. ───────────

const GLOBAL_PERM_TITLES = (t: T): Record<ProductPermission, string> => ({
  ask: t.permAsk,
  'scoped-auto': t.permAuto,
  full: t.permFull,
});
const GLOBAL_PERM_HINTS = (t: T): Record<ProductPermission, string> => ({
  ask: t.permAskHint,
  'scoped-auto': t.permAutoHint,
  full: t.permFullHint,
});

/** Scroll-gated Full Access warning for the GLOBAL default: Apply stays
 * disabled until the warning body is scrolled to the bottom AND the
 * acknowledgment box is checked. Esc/backdrop/Cancel never persists. */
function GlobalFullAccessDialog({
  t,
  onApply,
  onCancel,
}: {
  t: T;
  onApply: () => void;
  onCancel: () => void;
}): React.ReactElement {
  const [scrolled, setScrolled] = useState(false);
  const [ack, setAck] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = bodyRef.current;
    if (el !== null && el.scrollHeight <= el.clientHeight + 2) setScrolled(true);
  }, []);

  function onScroll(): void {
    const el = bodyRef.current;
    if (el !== null && el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
      setScrolled(true);
    }
  }

  return (
    <Dialog
      title={t.permFullGlobalTitle}
      triggerKey="perm-global-full"
      onCancel={onCancel}
    >
      <div
        ref={bodyRef}
        className="perm-full-scroll"
        role="document"
        tabIndex={0}
        onScroll={onScroll}
      >
        <p>{t.permFullGlobalBody}</p>
        <p>{t.permFullGlobalBody2}</p>
        <p>{t.permFullGlobalBody3}</p>
      </div>
      {!scrolled && (
        <p className="muted small" role="note">{t.permFullGlobalScrollHint}</p>
      )}
      <label className="perm-full-ack">
        <input
          type="checkbox"
          checked={ack}
          onChange={(e) => setAck(e.currentTarget.checked)}
        />
        <span>{t.permFullGlobalAck}</span>
      </label>
      <div className="dialog-actions">
        <Button variant="ghost" onClick={onCancel}>{t.cancel}</Button>
        <Button
          variant="danger"
          disabled={!scrolled || !ack}
          onClick={onApply}
        >
          {t.permFullGlobalApply}
        </Button>
      </div>
    </Dialog>
  );
}

export function GlobalPermissionPanel({
  t,
  value,
  onChange,
}: {
  t: T;
  value: ProductPermission;
  onChange: (p: ProductPermission) => Promise<void>;
}): React.ReactElement {
  const [confirmFull, setConfirmFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const titles = GLOBAL_PERM_TITLES(t);
  const hints = GLOBAL_PERM_HINTS(t);

  async function choose(p: ProductPermission): Promise<void> {
    if (busy) return;
    if (p === 'full') {
      setConfirmFull(true);
      return;
    }
    setBusy(true);
    try {
      await onChange(p);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-label={t.permissions}>
      <h3>{t.permGlobalTitle}</h3>
      <p className="muted">{t.permGlobalNote}</p>
      <div className="perm-list" role="radiogroup" aria-label={t.permGlobalTitle}>
        {PERM_ORDER.map((p) => (
          <label
            key={p}
            data-perm={p}
            className={value === p ? 'selected' : ''}
          >
            <input
              type="radio"
              name="permission-global"
              checked={value === p}
              disabled={busy}
              onChange={() => {
                void choose(p);
              }}
            />
            <span>
              <strong>{titles[p]}</strong>
            </span>
            <small className="muted">{hints[p]}</small>
          </label>
        ))}
      </div>
      <p>
        {t.requestedLabel}: {titles[value]}
        {' · '}
        {t.effectiveLabel}: {titles[value]}
      </p>
      {confirmFull && (
        <GlobalFullAccessDialog
          t={t}
          onApply={() => {
            setConfirmFull(false);
            setBusy(true);
            void onChange('full').finally(() => setBusy(false));
          }}
          onCancel={() => setConfirmFull(false)}
        />
      )}
    </section>
  );
}

// ── Skills: CLI-sourced inventory, host-executed semantics ──────────────────

/**
 * Short list summary (MUX-04 human repair): the Skills list stays
 * scannable — one short line per skill, with the full text behind View.
 */
export function shortSkillSummary(
  description: string | null,
  max = 160,
): string | null {
  if (description === null) return null;
  const flat = description.replace(/\s+/g, ' ').trim();
  if (flat === '') return null;
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

const SKILLS_PROVIDERS: readonly ProviderId[] = ['muse', 'codex', 'copilot', 'kimi', 'grok'];

/**
 * Skill description affordance (beta.12.7): the pinned Lucide
 * CircleQuestionMark icon gives every Skill row a compact, non-mutating
 * "About" action. Hover/focus shows a short tooltip; click/Enter/Space opens
 * a small popover with the FULL stored description verbatim — no model
 * summary, no generated text. Esc closes; the info action never toggles the
 * Skill's enable state.
 */
function SkillInfoControl({
  t,
  name,
  description,
}: {
  t: T;
  name: string;
  description: string | null;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [hint, setHint] = useState(false);
  const tip = shortSkillSummary(description, 96);
  const full =
    description === null || description.trim() === ''
      ? t.skillNoDescription
      : description;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <span
      className="skill-info"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        className="skill-info-btn"
        aria-label={`${t.skillAbout} ${name}`}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onMouseEnter={() => setHint(true)}
        onMouseLeave={() => setHint(false)}
        onFocus={() => setHint(true)}
        onBlur={() => {
          setHint(false);
          setOpen(false);
        }}
      >
        <Icon name="circle-question-mark" />
      </button>
      {hint && !open && tip !== null && (
        <span role="tooltip" className="skill-info-tip">
          {tip}
        </span>
      )}
      {open && (
        <span role="note" className="skill-info-pop">
          {full}
        </span>
      )}
    </span>
  );
}

/** MU-1 built-in skills (beta.12.6, unified beta.12.7): flat scannable rows —
 * name, quiet Built-in badge, info affordance for the stored description, and
 * the same enable switch used by the composer skill menu
 * (localSkills/setLocalSkill authority). Visual reorganization only; skill
 * content and semantics are unchanged. */
function Mu1SkillsSection({ t, query = '' }: { t: typeof en; query?: string }): React.ReactElement | null {
  const { api } = useMuxBoost();
  const [rows, setRows] = useState<
    readonly { slug: string; name: string; description: string; builtin: true; enabled: boolean }[] | null
  >(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (api === undefined) return;
    let live = true;
    void api.localSkills().then(
      (r) => { if (live) setRows(r); },
      (e) => { if (live) setErr(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [api]);
  if (api === undefined) return null;
  const q = query.trim().toLowerCase();
  const visible =
    rows === null
      ? null
      : rows.filter(
          (s) =>
            q === '' ||
            s.name.toLowerCase().includes(q) ||
            s.description.toLowerCase().includes(q),
        );
  return (
    <section className="mu1-skills" aria-label={t.skillsMu1Title}>
      <h4>
        <ProviderMark id="muxboost-local" size={24} /> {t.skillsMu1Title}
        {rows !== null && (
          <span className="muted small skill-count">{rows.length}</span>
        )}
      </h4>
      <p className="muted small">{t.skillsMu1Note}</p>
      {err !== null && <p role="alert" className="muted small">{err}</p>}
      {visible === null ? (
        <p className="muted" role="status">…</p>
      ) : visible.length === 0 && q !== '' ? null : (
        <ul className="skill-flat">
          {visible.map((s) => (
            <li key={s.slug} className="skill-flat-row">
              <div className="skill-flat-main">
                <span className="skill-flat-head">
                  <strong>{s.name}</strong>
                  <span className="status-chip">{t.skillsBuiltin}</span>
                  <SkillInfoControl t={t} name={s.name} description={s.description} />
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={s.enabled}
                aria-label={s.name}
                disabled={busy === s.slug}
                onClick={() => {
                  setBusy(s.slug);
                  void api
                    .setLocalSkill(s.slug, !s.enabled)
                    .then(() => api.localSkills())
                    .then(
                      (r) => { setRows(r); setErr(null); },
                      (e) => setErr(e instanceof Error ? e.message : String(e)),
                    )
                    .finally(() => setBusy(null));
                }}
              >
                {s.enabled ? t.skillDisable : t.skillEnable}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function SkillsPanel({
  api,
  t,
  connections = [],
  onConnections,
}: PanelsApi & {
  /**
   * Authoritative provider connections (shared snapshot). ONLY connected
   * providers get sections — a disconnected provider exposes no inventory
   * and no Enable control. Fail-closed: absent means none connected.
   */
  connections?: readonly ProviderStatusRow[];
  /** Opens the Connections surface (Settings > Account). */
  onConnections?: () => void;
}): React.ReactElement {
  const connected = SKILLS_PROVIDERS.filter((id) =>
    connections.some(
      (r) => r.descriptor.id === id && r.connection.state === 'connected',
    ),
  );
  const museConnected = connected.includes('muse');
  // Accordion openness: a newly connected provider opens automatically;
  // the user's explicit expand/collapse sticks and is never reopened by
  // later updates. Collapse hides the list ONLY — enablement is separate
  // server-side state and is never toggled by visibility.
  const [open, setOpen] = useState<Partial<Record<ProviderId, boolean>>>({});
  const [touched, setTouched] = useState<readonly ProviderId[]>([]);
  function isOpen(id: ProviderId): boolean {
    // A live search reveals matching rows inside collapsed sections rather
    // than hiding them behind the user's earlier collapse state.
    if (query.trim() !== '') return true;
    if (touched.includes(id)) return open[id] === true;
    return connected.includes(id);
  }
  function toggleSection(id: ProviderId): void {
    if (!touched.includes(id)) setTouched((prev) => [...prev, id]);
    const next = !isOpen(id);
    setOpen((prev) => ({ ...prev, [id]: next }));
  }
  const museSnapshot=useMuseSkills(api(),museConnected,skillsConnectionKey(connections.find(r=>r.descriptor.id==='muse')?.connection));
  const report=museSnapshot.report;
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState<{ id: string; text: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function refresh(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      await museSkillsState(api()).refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.turnFailed);
    } finally {
      setLoading(false);
    }
  }

  async function inspect(id: string): Promise<void> {
    setError(null);
    try {
      setDetail(await api().skillInspect(id));
    } catch (err) {
      setError(err instanceof Error ? err.message : t.turnFailed);
    }
  }

  async function toggle(
    id: string,
    scope: string,
    enabled: boolean,
  ): Promise<void> {
    setError(null);
    setNotice(null);
    try {
      if(!await museSkillsState(api()).mutate(id,()=>api().setSkillEnabled(id, scope || 'user', !enabled)))return;
      setNotice(t.skillNotLoaded);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.turnFailed);
    }
  }

  async function importFolder(): Promise<void> {
    setError(null);
    setNotice(null);
    try {
      const picked = await api().pickFolder();
      if (!picked) return;
      const r = await api().importSkill(picked);
      setNotice(`${t.skillImported} ${r.id}`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.turnFailed);
    }
  }

  const q = query.trim().toLowerCase();
  const owned = classifySkills(report?.skills ?? []);
  const groups = groupSkillsForSettings(
    owned.filter(
      (s) =>
        q === '' ||
        s.id.toLowerCase().includes(q) ||
        (s.description ?? '').toLowerCase().includes(q),
    ),
  );

  function sectionHead(id: ProviderId, name: string, count: number): React.ReactElement {
    const expanded = isOpen(id);
    return (
      <button
        type="button"
        className="acc-head"
        aria-expanded={expanded}
        aria-controls={`skills-section-${id}`}
        onClick={() => toggleSection(id)}
      >
        <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        <ProviderMark id={id} size={24} />
        <strong>{name}</strong>
        <span className="muted small skill-count">{count}</span>
        <span className="muted small">{t.connected}</span>
      </button>
    );
  }

  return (
    <section className="panel" aria-label={t.skills}>
      <h3>{t.skills}</h3>
      <div className="row">
        <input
          aria-label={t.skillsSearch}
          placeholder={t.skillsSearch}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <Mu1SkillsSection t={t} query={query} />
      {connected.length === 0 && (
        <>
          <p className="muted">{t.noProviderSkills}</p>
          <p className="muted">{t.noProviderSkillsHint}</p>
          <div className="row">
            {onConnections !== undefined && (
              <button onClick={onConnections}>{t.openConnections}</button>
            )}
          </div>
        </>
      )}
      {museConnected && (
        <section aria-label={t.skillsOwnerMuse}>
          {sectionHead('muse', t.skillsOwnerMuse, groups.reduce((n, g) => n + g.skills.length, 0))}
          {isOpen('muse') && (
            <div
              id="skills-section-muse"
              role="region"
              aria-label={t.skillsOwnerMuse}
            >
              <p className="muted">{t.skillsScopeNote}</p>
              <h4>{t.skillsRuntime}</h4>
              {museSnapshot.error&&<p role="alert">{museSnapshot.error}</p>}
      <div className="row">
        <button
          onClick={() => {
            void refresh();
          }}
        >
          {t.refresh}
        </button>
        <button
          onClick={() => {
            void importFolder();
          }}
        >
          {t.skillImport}
        </button>
      </div>
      <p className="muted">{t.skillImportHint}</p>
      {loading && <p role="status">{t.checking}</p>}
      {error && (
        <div role="alert" className="error">
          <p>{error}</p>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {report?.unavailable && (
        <div className="unavailable" role="note">
          <p>
            <strong>{t.skillsEmpty}</strong>
          </p>
          <p className="muted">{report.unavailable}</p>
        </div>
      )}
      {report && !report.unavailable && groups.length === 0 && (
        <p className="muted">{t.skillsEmpty}</p>
      )}
      {groups.map((g) => (
        <section key={g.owner} aria-label={g.ownerLabel}>
          <h4>{g.ownerLabel}</h4>
          <ul className="skill-flat">
            {g.skills.map((s) => (
              <li key={`${s.source}:${s.id}`} className="skill-flat-row">
                <div className="skill-flat-main">
                  <span className="skill-flat-head">
                    <strong>{s.id}</strong>
                    <span className="status-chip">
                      {s.scope ?? t.skillScopeAllModels}
                    </span>
                    <SkillInfoControl t={t} name={s.id} description={s.description} />
                  </span>
                  <span className="muted small">{s.source}</span>
                </div>
                <div className="row">
                  <button
                    onClick={() => {
                      void inspect(s.id);
                    }}
                  >
                    {t.skillView}
                  </button>
                  <button
                    onClick={() => {
                      void toggle(s.id, s.scope ?? 'user', s.enabled === true);
                    }}
                    disabled={museSnapshot.busy!==null||s.enabled===null}
                    role="switch" aria-checked={s.enabled===true} aria-label={s.id}
                  >
                    {s.enabled === true ? t.skillDisable : t.skillEnable}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {detail && (
        <div className="modal" role="dialog" aria-label={detail.id}>
          <h4 className="mono">{detail.id}</h4>
          <pre className="skill-text">{detail.text}</pre>
          <button onClick={() => setDetail(null)}>{t.skillClose}</button>
        </div>
      )}
              <BundledSection api={api} t={t} provider="muse" scopeKey={skillsConnectionKey(connections.find(r=>r.descriptor.id==='muse')?.connection)} query={query} />
            </div>
          )}
        </section>
      )}
      {connected.includes('codex') && (
        <section aria-label={t.skillsOwnerCodex}>
          {sectionHead('codex', t.skillsOwnerCodex, bundledSkillsFor('codex').length)}
          {isOpen('codex') && (
            <div
              id="skills-section-codex"
              role="region"
              aria-label={t.skillsOwnerCodex}
            >
              <BundledSection api={api} t={t} provider="codex" scopeKey={skillsConnectionKey(connections.find(r=>r.descriptor.id==='codex')?.connection)} query={query} />
            </div>
          )}
        </section>
      )}
      {connected.includes('copilot') && (
        <section aria-label={t.skillsOwnerCopilot}>
          {sectionHead('copilot', t.skillsOwnerCopilot, bundledSkillsFor('copilot').length)}
          {isOpen('copilot') && (
            <div
              id="skills-section-copilot"
              role="region"
              aria-label={t.skillsOwnerCopilot}
            >
              <BundledSection api={api} t={t} provider="copilot" scopeKey={skillsConnectionKey(connections.find(r=>r.descriptor.id==='copilot')?.connection)} query={query} />
            </div>
          )}
        </section>
      )}
      {connected.includes('kimi') && (
        <section aria-label={t.skillsOwnerKimi}>
          {sectionHead('kimi', t.skillsOwnerKimi, bundledSkillsFor('kimi').length)}
          {isOpen('kimi') && (
            <div
              id="skills-section-kimi"
              role="region"
              aria-label={t.skillsOwnerKimi}
            >
              <BundledSection api={api} t={t} provider="kimi" scopeKey={skillsConnectionKey(connections.find(r=>r.descriptor.id==='kimi')?.connection)} query={query} />
            </div>
          )}
        </section>
      )}
      {connected.includes('grok') && (
        <section aria-label={t.skillsOwnerGrok}>
          {sectionHead('grok', t.skillsOwnerGrok, bundledSkillsFor('grok').length)}
          {isOpen('grok') && (
            <div
              id="skills-section-grok"
              role="region"
              aria-label={t.skillsOwnerGrok}
            >
              <BundledSection api={api} t={t} provider="grok" scopeKey={skillsConnectionKey(connections.find(r=>r.descriptor.id==='grok')?.connection)} query={query} />
            </div>
          )}
        </section>
      )}
    </section>
  );
}

/**
 * Bundled-skill section for one connected non-Muse provider (MUX-04 §05):
 * manifest inventory with explicit Enable/Disable. Enablement stages the
 * exact skill file in the MuxCode-managed directory (never user globals);
 * runtime application follows the pinned-runtime dispatch state shown
 * here. Collapse hides the list only.
 */
function BundledSection({
  api,
  t,
  provider,
  scopeKey,
  query = '',
}: PanelsApi & { provider: BundledSkillTarget;scopeKey:string;query?:string }): React.ReactElement {
  const {report,error,busy}=useNativeSkills(api(),provider,true,scopeKey);
  const [detailId,setDetailId]=useState<string|null>(null);
  async function refresh():Promise<void>{await nativeSkillsState(api(),provider).refresh();}
  async function flip(id:string,enabled:boolean):Promise<void>{await nativeSkillsState(api(),provider).mutate(id,()=>api().setProviderSkillEnabled(provider,id,!enabled));}

  const detailDef =
    detailId !== null
      ? bundledSkillsFor(provider).find((d) => d.id === detailId) ?? null
      : null;
  const q = query.trim().toLowerCase();
  const matches = (name: string, description: string | null): boolean =>
    q === '' ||
    name.toLowerCase().includes(q) ||
    (description ?? '').toLowerCase().includes(q);
  const runtimeSkills =
    report?.runtime?.skills.filter(
      (s) =>
        s.providerId === provider &&
        s.source === 'provider-runtime' &&
        matches(s.displayName, s.description),
    ) ?? [];
  const bundledSkills = report?.skills.filter((s) => matches(s.id, s.description)) ?? [];

  return (
    <div>
      <div className="row">
        <button
          onClick={() => {
            void refresh();
          }}
        >
          {t.refresh}
        </button>
      </div>
      {report !== null && (
        <p className="muted small">
          {report.dispatch === 'supported'
            ? t.skillDispatchSupported
            : report.dispatch === 'unverified'
              ? t.skillDispatchUnverified
              : t.skillDispatchUnsupported}
        </p>
      )}
      {report !== null && <p className="muted small">{report.dispatchDetail}</p>}
      {error && (
        <div role="alert" className="error">
          <p>{error}</p>
        </div>
      )}
      {report === null && !error && <p role="status">{t.checking}</p>}
      {report !== null && (
        <div>{provider!=='muse'&&report.runtime&&<section aria-label={t.skillsRuntime}><h4>{t.skillsRuntime}</h4>
          {report.runtime?.unavailable&&<p className="muted">{report.runtime.unavailable}</p>}
          <ul className="skill-flat">{runtimeSkills.map(s=><li key={s.skillId} className="skill-flat-row"><div className="skill-flat-main"><span className="skill-flat-head"><strong>{s.displayName}</strong><SkillInfoControl t={t} name={s.displayName} description={s.description} /></span><span className="muted small">{s.sourceLabel}</span></div><button type="button" role="switch" aria-checked={s.enabled} aria-label={s.displayName} disabled={busy!==null||!s.toggleSupported} onClick={()=>void flip(s.skillId,s.enabled)}>{s.enabled?t.skillDisable:t.skillEnable}</button></li>)}</ul>
        </section>}{bundledSkills.length>0&&<section aria-label={t.skillsMuxCode}><h4>{t.skillsMuxCode}</h4><ul className="skill-flat">
          {bundledSkills.map((s) => (
            <li key={s.id} className="skill-flat-row">
              <div className="skill-flat-main">
                <span className="skill-flat-head">
                  <strong>{s.id}</strong>
                  <span className="status-chip">
                    {s.scope === 'All supported models' ? t.skillScopeAllModels : s.scope}
                  </span>
                  <SkillInfoControl t={t} name={s.id} description={s.description} />
                </span>
                <span className="muted small">
                  {s.source}
                  {` · v${s.version}`}
                </span>
              </div>
              <div className="row">
                <button
                  onClick={() => setDetailId(s.id)}
                >
                  {t.skillView}
                </button>
                <button
                  role="switch"
                  aria-label={s.id}
                  aria-checked={s.enabled}
                  disabled={busy !== null}
                  onClick={() => {
                    void flip(s.id, s.enabled);
                  }}
                >
                  {busy === s.id
                    ? t.checking
                    : s.enabled
                      ? t.skillDisable
                      : t.skillEnable}
                </button>
              </div>
            </li>
          ))}
        </ul></section>}</div>
      )}
      {detailDef !== null && (
        <div className="modal" role="dialog" aria-label={detailDef.id}>
          <h4 className="mono">{detailDef.id}</h4>
          <pre className="skill-text">{detailDef.skmd}</pre>
          <button onClick={() => setDetailId(null)}>{t.skillClose}</button>
        </div>
      )}
    </div>
  );
}

// ── Settings surface (one surface, sections, no disconnected dialogs) ───────

/** Aligned label/control row (V2 §27): label+description flex column,
 * control column 168–280px, stacked on narrow content. Wrapping the native
 * control in its <label> keeps association under custom styling. */
export function SettingsView({
  api,
  t,
  prefs,
  onPrefs,
  section,
  onSection,
  onClose,
  runtime,
  auth,
  sessionId,
  projects,
  onProjectAction,
  onSignOut,
  onSignIn,
  appVersion,
  hostMeta,
  onEnterFocus,
  onEditProfile,
  native,
  providerId = 'muse',
  connections = [],
}: PanelsApi & {
  prefs: AppPreferences;
  onPrefs: (patch: Partial<AppPreferences>) => Promise<void>;
  section: SettingsSection;
  onSection: (s: SettingsSection) => void;
  onClose: () => void;
  runtime: RuntimeStatusReport | null;
  auth: AuthStatusReport | null;
  sessionId: string | null;
  projects: readonly ProjectEntry[];
  onProjectAction: () => void;
  onSignOut: () => void;
  onSignIn: () => void;
  appVersion: string;
  hostMeta: { distro: string; runtimePath: string } | null;
  /** Focus-mode entry (§05 appearance). Absent in tests that omit it. */
  onEnterFocus?: () => void;
  /** Opens the SAME local-profile editor as Account (UX3 §08). */
  onEditProfile?: () => void;
  /**
   * Native effective states (UX3-09 readback): undefined hides every
   * readback line until the bridge reports; null fields hide their own
   * line. Stored prefs stay the source of truth.
   */
  native?: NativeStateReport;
  providerId?: string;
  /**
   * MUX-04 connected-provider repair: the shared authoritative provider
   * snapshot. Skills, Usage, and Diagnostics derive ONLY connected
   * providers from it — never cached models or the current chat.
   * Fail-closed: absent means none connected.
   */
  connections?: readonly ProviderUsageRow[];
}): React.ReactElement {
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [diag, setDiag] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [showModified, setShowModified] = useState(false);
  // OS-changing toggle state (§23): pending while the bridge applies the
  // choice; the stored pref only follows a confirmed OS readback, so a
  // failure already displays the rolled-back value plus this error.
  const [loginPending, setLoginPending] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [toneNote, setToneNote] = useState<string | null>(null);

  async function toggleLoginItem(want: boolean): Promise<void> {
    setLoginError(null);
    const bridge = api() as Partial<PreloadApi>;
    if (typeof bridge.setLoginItem !== 'function') {
      // No bridge (tests, minimal hosts): validated pref path only, with
      // no OS claim. The readback line stays hidden.
      await save({ launchAtLogin: want });
      return;
    }
    setLoginPending(true);
    try {
      const result = await bridge.setLoginItem(want);
      if (result.ok && result.effective === want) {
        await save({ launchAtLogin: want });
      } else {
        setLoginError(t.loginItemError);
      }
    } catch {
      setLoginError(t.loginItemError);
    } finally {
      setLoginPending(false);
    }
  }

  function runTestSound(): void {
    setToneNote(playTestTone() ? t.tonePlayed : t.toneUnavailable);
  }
  const headingRef = useRef<HTMLHeadingElement>(null);

  async function save(patch: Partial<AppPreferences>): Promise<void> {
    setSaveNote(null);
    try {
      await onPrefs(patch);
      setSaveNote(t.saved);
    } catch {
      setSaveNote(t.saveFailed);
    }
  }

  async function copyDiagnostics(): Promise<void> {
    // Redacted by construction: provider ownership is identified, but no
    // credentials and no local paths (runtimePath stays on screen only).
    const stateOf = (id: string): string =>
      connections.find((r) => r.descriptor.id === id)?.connection.state ??
      'unknown';
    const lines = [
      `app: ${appVersion}`,
      `theme: ${prefs.theme} lang: ${prefs.language}`,
      `meta-muse: host=${runtime?.hostState ?? 'unknown'} auth=${auth?.state ?? 'unknown'} distro=${hostMeta?.distro ?? 'none'}`,
      `openai-codex: ${stateOf('codex')}`,
      `github-copilot: ${stateOf('copilot')}`,
      `projects: ${projects.length}`,
    ];
    try {
      await copyDiagnosticsText(lines.join('\n'));
      setDiag(t.copiedMessage);
    } catch {
      setDiag(t.clipboardUnavailable);
    }
  }

  // Registry-driven navigation: order, icons, and search targets come from
  // settings-registry.ts; labels come from the locale table. Search filters
  // categories (never transcripts); an empty result explains itself.
  const labels = Object.fromEntries(
    SETTINGS_ORDER.map((id) => [id, id === 'muxboost' ? 'MuxBoost' : String(t[SETTINGS_SECTIONS[id].titleKey])]),
  ) as Record<SettingsSection, string>;
  const matches = searchSettingsSections(query, labels);
  const shown = matches.includes(section) ? section : (matches[0] ?? section);
  const shownMeta = SETTINGS_SECTIONS[shown];

  // Registry-driven General rows (§23): show-modified hides rows at their
  // canonical defaults; the section search query additionally narrows rows
  // by label/description. Actions (resets, links, readback lines) stay
  // visible — they are not stored rows.
  const modifiedGeneralIds = new Set(
    modifiedGeneralRows(prefs).map((row) => row.id),
  );
  function generalRowVisible(id: string): boolean {
    const row = generalRowById(id);
    if (row === null) {
      return true;
    }
    if (showModified && !modifiedGeneralIds.has(id)) {
      return false;
    }
    if (query.trim() !== '') {
      const label = String(t[row.labelKey]);
      const desc =
        row.descKey === undefined ? undefined : String(t[row.descKey]);
      if (!matchGeneralRow(row, query, label, desc)) {
        return false;
      }
    }
    return true;
  }

  // Page navigation focuses the section heading, never a disappearing menu.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [shown]);

  // Escape leaves settings (overlay content is portaled outside this wrapper
  // and handles its own dismissal); Alt+Left returns when appropriate.
  function onSettingsKey(e: React.KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('#overlay-layer')) {
      return;
    }
    if (e.key === 'Escape' || (e.altKey && e.key === 'ArrowLeft')) {
      e.stopPropagation();
      onClose();
    }
  }

  return (
    <div
      className="settings"
      role="dialog"
      aria-label={t.settings}
      onKeyDown={onSettingsKey}
    >
      <nav className="settings-nav scroll-quiet" aria-label={t.settings}>
        <button className="settings-back" onClick={onClose}>
          <Icon name="chevron-back" flipRtl />
          <span>{t.backToApp}</span>
        </button>
        <SearchInput
          value={query}
          onChange={setQuery}
          label={t.settingsSearchLabel}
          placeholder={t.searchSettings}
        />
        {matches.map((id) => {
          const meta = SETTINGS_SECTIONS[id];
          return (
            <button
              key={id}
              data-section={id}
              className={[shown === id ? 'active' : '', id === 'muxboost' ? 'muxboost-attn' : ''].filter(Boolean).join(' ')}
              aria-current={shown === id ? 'page' : undefined}
              onClick={() => onSection(id)}
            >
              {id === 'skills' ? <SkillsIcon /> : <Icon name={meta.icon} />}
              <span>{labels[id]}</span>
            </button>
          );
        })}
        {matches.length === 0 && (
          <p className="muted" role="status">
            {t.noMatchingSettings}
          </p>
        )}
      </nav>
      <div className="settings-body scroll-quiet">
        <h2 id="settings-heading" ref={headingRef} tabIndex={-1}>
          {labels[shown]}
        </h2>
        {shown!=='muxboost'&&<p className="muted">
          {shown === 'usage' && providerId !== 'muse'
            ? t.settings === 'الإعدادات'
              ? 'الاستخدام الذي يبلّغ عنه مزوّد هذه المحادثة لاشتراكك.'
              : 'Subscription usage reported by this conversation’s provider.'
            : String(t[shownMeta.scopeKey])}
        </p>}
        {saveNote && <p role="status">{saveNote}</p>}
        {shown === 'muxboost' && <MuxBoostPage projects={projects} t={muxBoostCopy(t)} />}
        {shown === 'general' && (
          <section className="panel" aria-label={labels.general}>
            {generalRowVisible('museAutoSleepMinutes') && <Field label={t.museAutoSleep} helper={t.museAutoSleepHint} controlId="set-muse-auto-sleep">
              <select id="set-muse-auto-sleep" value={prefs.museAutoSleepMinutes ?? 5} onChange={e=>void save({museAutoSleepMinutes:e.target.value==='never'?'never':Number(e.target.value) as 1|5|15})}>
                <option value="1">{t.museSleep1}</option><option value="5">{t.museSleep5}</option><option value="15">{t.museSleep15}</option><option value="never">{t.museSleepNever}</option>
              </select>
              <ResetField label={t.resetField} onReset={()=>void save({museAutoSleepMinutes:5})}/>
            </Field>}
            <h3>{t.language}</h3>
            {generalRowVisible('language') && (
              <Field
                label={t.language}
                helper={t.languageSystemHint}
                controlId="set-language"
              >
                <select
                  id="set-language"
                  value={prefs.language}
                  onChange={(e) => {
                    void save({
                      language: e.target.value as AppPreferences['language'],
                    });
                  }}
                >
                  <option value="system">{t.languageSystem}</option>
                  <option value="en">English</option>
                  <option value="ar">العربية</option>
                </select>
                <ResetField
                  label={t.resetField}
                  onReset={() => {
                    void save({ language: 'system' });
                  }}
                />
              </Field>
            )}
            {generalRowVisible('timeFormat') && (
              <Field label={t.timeFormat} controlId="set-time-format">
                <select
                  id="set-time-format"
                  value={prefs.timeFormat}
                  onChange={(e) => {
                    void save({
                      timeFormat: e.target
                        .value as AppPreferences['timeFormat'],
                    });
                  }}
                >
                  <option value="system">{t.timeSystem}</option>
                  <option value="12">{t.time12}</option>
                  <option value="24">{t.time24}</option>
                </select>
                <ResetField
                  label={t.resetField}
                  onReset={() => {
                    void save({ timeFormat: 'system' });
                  }}
                />
              </Field>
            )}
            <h3>{t.startupWindowGroup}</h3>
            {generalRowVisible('startupDestination') && (
              <Field
                label={t.startupDestination}
                helper={t.startupNoSend}
                controlId="set-startup-destination"
              >
                <select
                  id="set-startup-destination"
                  value={prefs.startupDestination}
                  onChange={(e) => {
                    void save({
                      startupDestination: e.target
                        .value as AppPreferences['startupDestination'],
                    });
                  }}
                >
                  <option value="last-conversation">
                    {t.startupLastConversation}
                  </option>
                  <option value="last-project">{t.startupLastProject}</option>
                  <option value="home">{t.startupHome}</option>
                </select>
                <ResetField
                  label={t.resetField}
                  onReset={() => {
                    void save({ startupDestination: 'last-conversation' });
                  }}
                />
              </Field>
            )}
            {generalRowVisible('launchAtLogin') && (
              <Field
                label={t.launchAtLogin}
                helper={t.launchAtLoginHint}
                controlId="set-launch-at-login"
              >
                <input
                  id="set-launch-at-login"
                  type="checkbox"
                  checked={prefs.launchAtLogin}
                  disabled={loginPending}
                  onChange={(e) => {
                    void toggleLoginItem(e.target.checked);
                  }}
                />
              </Field>
            )}
            {loginError !== null && <p role="alert">{loginError}</p>}
            {native !== undefined && native.loginItemEffective !== null && (
              <p className="muted small">
                {t.launchEffective}:{' '}
                {native.loginItemEffective ? t.effectiveOn : t.effectiveOff}
              </p>
            )}
            {generalRowVisible('restoreWindowLayout') && (
              <Field
                label={t.restoreWindowLayout}
                controlId="set-restore-layout"
              >
                <input
                  id="set-restore-layout"
                  type="checkbox"
                  checked={prefs.restoreWindowLayout}
                  onChange={(e) => {
                    void save({ restoreWindowLayout: e.target.checked });
                  }}
                />
              </Field>
            )}
            {generalRowVisible('windowCloseBehavior') && (
              <Field
                label={t.closeBehavior}
                helper={t.closeBehaviorHint}
                controlId="set-close-behavior"
              >
                <select
                  id="set-close-behavior"
                  value={prefs.windowCloseBehavior}
                  onChange={(e) => {
                    void save({
                      windowCloseBehavior: e.target
                        .value as AppPreferences['windowCloseBehavior'],
                    });
                  }}
                >
                  <option value="ask">{t.closeAsk}</option>
                  <option value="quit">{t.closeQuit}</option>
                </select>
                <ResetField
                  label={t.resetField}
                  onReset={() => {
                    void save({ windowCloseBehavior: 'ask' });
                  }}
                />
              </Field>
            )}
            {generalRowVisible('closeToTray') &&
              native !== undefined &&
              native.traySupported && (
                <Field
                  label={t.closeToTray}
                  helper={t.closeToTrayHint}
                  controlId="set-close-to-tray"
                >
                  <input
                    id="set-close-to-tray"
                    type="checkbox"
                    checked={prefs.closeToTray}
                    onChange={(e) => {
                      void save({ closeToTray: e.target.checked });
                    }}
                  />
                  <ResetField
                    label={t.resetField}
                    onReset={() => {
                      void save({ closeToTray: false });
                    }}
                  />
                </Field>
              )}
            <div className="row">
              <button
                className="link-btn"
                onClick={() => {
                  void save({ introCompleted: false });
                }}
              >
                {t.revisitIntro}
              </button>
            </div>
            <h3>{t.notificationsGroup}</h3>
            {generalRowVisible('notifications.approval') && (
              <Field label={t.notifyApproval} controlId="set-notify-approval">
                <input
                  id="set-notify-approval"
                  type="checkbox"
                  checked={prefs.notifications.approval}
                  onChange={(e) => {
                    void save({
                      notifications: {
                        ...prefs.notifications,
                        approval: e.target.checked,
                      },
                    });
                  }}
                />
              </Field>
            )}
            {generalRowVisible('notifications.completed') && (
              <Field label={t.notifyCompleted} controlId="set-notify-completed">
                <input
                  id="set-notify-completed"
                  type="checkbox"
                  checked={prefs.notifications.completed}
                  onChange={(e) => {
                    void save({
                      notifications: {
                        ...prefs.notifications,
                        completed: e.target.checked,
                      },
                    });
                  }}
                />
              </Field>
            )}
            {generalRowVisible('notifications.failure') && (
              <Field label={t.notifyFailure} controlId="set-notify-failure">
                <input
                  id="set-notify-failure"
                  type="checkbox"
                  checked={prefs.notifications.failure}
                  onChange={(e) => {
                    void save({
                      notifications: {
                        ...prefs.notifications,
                        failure: e.target.checked,
                      },
                    });
                  }}
                />
              </Field>
            )}
            {generalRowVisible('notifySuppressWhenFocused') && (
              <Field
                label={t.notifySuppress}
                helper={t.notifySuppressHint}
                controlId="set-notify-suppress"
              >
                <input
                  id="set-notify-suppress"
                  type="checkbox"
                  checked={prefs.notifySuppressWhenFocused}
                  onChange={(e) => {
                    void save({ notifySuppressWhenFocused: e.target.checked });
                  }}
                />
              </Field>
            )}
            {generalRowVisible('notifySound') && (
              <Field label={t.notifySound} controlId="set-notify-sound">
                <input
                  id="set-notify-sound"
                  type="checkbox"
                  checked={prefs.notifySound}
                  onChange={(e) => {
                    void save({ notifySound: e.target.checked });
                  }}
                />
                <Button small variant="ghost" onClick={runTestSound}>
                  {t.testSound}
                </Button>
              </Field>
            )}
            {toneNote !== null && <p role="status">{toneNote}</p>}
            {generalRowVisible('notifyPrivate') && (
              <Field
                label={t.notifyPrivate}
                helper={t.notifyPrivateHint}
                controlId="set-notify-private"
              >
                <input
                  id="set-notify-private"
                  type="checkbox"
                  checked={prefs.notifyPrivate}
                  onChange={(e) => {
                    void save({ notifyPrivate: e.target.checked });
                  }}
                />
              </Field>
            )}
            <div className="row">
              <Button
                small
                variant="ghost"
                onClick={() => {
                  void save({
                    notifications: {
                      approval: true,
                      completed: true,
                      failure: true,
                    },
                  });
                }}
              >
                {t.resetNotifications}
              </Button>
            </div>
            <h3>{t.longTasksGroup}</h3>
            {generalRowVisible('antiSuspend') && (
              <Field
                label={t.antiSuspend}
                helper={t.antiSuspendHint}
                controlId="set-anti-suspend"
              >
                <select
                  id="set-anti-suspend"
                  value={prefs.antiSuspend}
                  onChange={(e) => {
                    void save({
                      antiSuspend: e.target
                        .value as AppPreferences['antiSuspend'],
                    });
                  }}
                >
                  <option value="off">{t.antiSuspendOff}</option>
                  <option value="ac-only">{t.antiSuspendAcOnly}</option>
                </select>
                <ResetField
                  label={t.resetField}
                  onReset={() => {
                    void save({ antiSuspend: 'off' });
                  }}
                />
              </Field>
            )}
            {native !== undefined && native.powerSupported && (
              <p className="muted small">
                {t.antiSuspendEffective}:{' '}
                {native.antiSuspendEffective === 'active-ac'
                  ? t.effectiveOn
                  : native.antiSuspendEffective === 'paused-battery'
                    ? t.effectivePaused
                    : t.effectiveOff}
              </p>
            )}
            <h3>{t.managementGroup}</h3>
            <Field
              label={t.showModified}
              helper={t.showModifiedHint}
              controlId="set-show-modified"
            >
              <input
                id="set-show-modified"
                type="checkbox"
                checked={showModified}
                onChange={(e) => setShowModified(e.target.checked)}
              />
            </Field>
            <div className="row">
              <button
                className="link-btn"
                onClick={() => onSection('appearance')}
              >
                {t.layoutSettingsLink}
              </button>
            </div>
          </section>
        )}
        {shown === 'appearance' && (
          <section className="panel" aria-label={labels.appearance}>
            <h3>{t.theme}</h3>
            <div
              className="theme-swatches"
              role="radiogroup"
              aria-label={t.theme}
            >
              {(
                ['light', 'dark', 'system', 'hc-dark', 'hc-light'] as const
              ).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={prefs.theme === v}
                  className={
                    prefs.theme === v ? 'theme-swatch selected' : 'theme-swatch'
                  }
                  onClick={() => {
                    void save({ theme: v });
                  }}
                >
                  <span
                    className={`theme-dot theme-dot-${v}`}
                    aria-hidden="true"
                  />
                  <span>
                    {v === 'light'
                      ? t.themeLight
                      : v === 'dark'
                        ? t.themeDark
                        : v === 'system'
                          ? t.themeSystem
                          : v === 'hc-dark'
                            ? t.themeHcDark
                            : t.themeHcLight}
                  </span>
                </button>
              ))}
            </div>
            <h3>{t.displayGroup}</h3>
            <Field label={t.uiScale} controlId="set-ui-scale">
              <select
                id="set-ui-scale"
                value={String(prefs.uiScale)}
                onChange={(e) => {
                  void save({
                    uiScale: Number(e.target
                      .value) as AppPreferences['uiScale'],
                  });
                }}
              >
                <option value="0.9">90%</option>
                <option value="1">100%</option>
                <option value="1.1">110%</option>
                <option value="1.25">125%</option>
              </select>
              <ResetField
                label={t.resetField}
                onReset={() => {
                  void save({ uiScale: 1 });
                }}
              />
            </Field>
            <Field label={t.liveCodingSetting} helper={t.liveCodingSettingHelp} controlId="set-live-coding"><input id="set-live-coding" type="checkbox" role="switch" checked={prefs.liveCodingEnabled??prefs.chatStyle==='terminal'} onChange={e=>void save({liveCodingEnabled:e.target.checked})}/></Field>
            <TypographyGallery value={prefs.chatStyle} rtl={t.settings === 'الإعدادات'} onApply={style=>save({chatStyle:style})}/>
            <Field label={t.textSize} controlId="set-text-size">
              <select
                id="set-text-size"
                value={prefs.textSize}
                onChange={(e) => {
                  void save({
                    textSize: e.target.value as AppPreferences['textSize'],
                  });
                }}
              >
                <option value="s">S</option>
                <option value="m">M</option>
                <option value="l">L</option>
              </select>
              <ResetField
                label={t.resetField}
                onReset={() => {
                  void save({ textSize: 'm' });
                }}
              />
            </Field>
            <Field label={t.density} controlId="set-density">
              <select
                id="set-density"
                value={prefs.density}
                onChange={(e) => {
                  void save({
                    density: e.target.value as AppPreferences['density'],
                  });
                }}
              >
                <option value="compact">{t.densityCompact}</option>
                <option value="comfortable">{t.densityComfortable}</option>
                <option value="spacious">{t.densitySpacious}</option>
              </select>
              <ResetField
                label={t.resetField}
                onReset={() => {
                  void save({ density: 'comfortable' });
                }}
              />
            </Field>
            <Field label={t.chatWidth} controlId="set-chat-width">
              <select
                id="set-chat-width"
                value={prefs.chatWidth}
                onChange={(e) => {
                  void save({
                    chatWidth: e.target
                      .value as AppPreferences['chatWidth'],
                  });
                }}
              >
                <option value="comfortable">{t.chatWidthComfortable}</option>
                <option value="wide">{t.chatWidthWide}</option>
                <option value="full">{t.chatWidthFull}</option>
              </select>
              <ResetField
                label={t.resetField}
                onReset={() => {
                  void save({ chatWidth: 'comfortable' });
                }}
              />
            </Field>
            <Field
              label={t.contrastScrollbars}
              controlId="set-contrast-scrollbars"
            >
              <input
                id="set-contrast-scrollbars"
                type="checkbox"
                checked={prefs.contrastScrollbars}
                onChange={(e) => {
                  void save({ contrastScrollbars: e.target.checked });
                }}
              />
              <ResetField
                label={t.resetField}
                onReset={() => {
                  void save({ contrastScrollbars: false });
                }}
              />
            </Field>
            <Field label={t.reducedMotion} controlId="set-reduced-motion">
              <input
                id="set-reduced-motion"
                type="checkbox"
                checked={prefs.reducedMotion}
                onChange={(e) => {
                  void save({ reducedMotion: e.target.checked });
                }}
              />
            </Field>
            <div className="row">
              <Button
                small
                variant="ghost"
                onClick={() => {
                  void save({ textSize: 'm', density: 'comfortable' });
                }}
              >
                {t.resetLayout}
              </Button>
            </div>
            {onEnterFocus !== undefined && (
              <div className="row">
                <button onClick={onEnterFocus} title={t.focusHint}>
                  {t.focusMode}
                </button>
              </div>
            )}
          </section>
        )}
        {shown === 'chat' && (
          <section className="panel" aria-label={labels.chat}>
            <Field label={t.sendKey} controlId="set-send-key">
              <select
                id="set-send-key"
                value={prefs.sendKey}
                aria-label={t.sendKey}
                onChange={(e) => {
                  void save({
                    sendKey: e.target.value as AppPreferences['sendKey'],
                    sendKeyExplicit: true,
                    sendKeyLegacyReview: false,
                  });
                }}
              >
                <option value="ctrl-enter">{t.sendHintCtrlEnter}</option>
                <option value="enter">{t.sendHintEnter}</option>
              </select>
            </Field>
            <Field label={t.thresholdLabel} controlId="set-paste-threshold">
              <select
                id="set-paste-threshold"
                value={String(prefs.pasteThreshold)}
                aria-label={t.thresholdLabel}
                onChange={(e) => {
                  const v = e.target.value;
                  void save({
                    pasteThreshold: v === 'off' ? 'off' : Number(v),
                  });
                }}
              >
                <option value="off">{t.thresholdOff}</option>
                {[2000, 4000, 8000, 12000, 20000].map((n) => (
                  <option key={n} value={n}>
                    {n.toLocaleString()}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label={t.retentionLabel}
              controlId="set-attachment-retention"
            >
              <select
                id="set-attachment-retention"
                value={String(prefs.attachmentRetentionDays)}
                aria-label={t.retentionLabel}
                onChange={(e) => {
                  const v = e.target.value;
                  void save({
                    attachmentRetentionDays: v === 'keep' ? 'keep' : Number(v),
                  });
                }}
              >
                <option value="keep">{t.retentionKeep}</option>
                {[7, 30, 90, 365].map((n) => (
                  <option key={n} value={n}>
                    {n} {t.retentionDays}
                  </option>
                ))}
              </select>
            </Field>
          </section>
        )}
        {shown === 'usage' && (
          <UsageDashboard
            api={api}
            t={t}
            connections={connections}
            onConnections={() => onSection('account')}
          />
        )}
        {shown === 'account' && (
          <section className="panel" aria-label={labels.account}>
            <Connections api={api} rtl={t.settings === 'الإعدادات'} />
            {onEditProfile !== undefined && (
              <div className="row">
                <button onClick={onEditProfile}>{t.editLocalProfile}</button>
              </div>
            )}
          </section>
        )}
        {providerId !== 'muse' &&
          providerId !== 'muxboost-local' &&
          ['permissions', 'skills'].includes(shown) && (
            <section className="panel">
              <p>
                {t.settings === 'الإعدادات'
                  ? 'اختر المزود والنموذج من مربع الكتابة. تبقى الأذونات والمهارات لدى المشغل الرسمي لهذا المزود؛ تُعرض طلبات الموافقة في المحادثة.'
                  : 'Choose the provider and model in the composer. Permissions and skills belong to that provider’s official runtime; approval requests appear in the conversation.'}
              </p>
            </section>
          )}
        {shown === 'permissions' && (
          <GlobalPermissionPanel
            t={t}
            value={prefs.defaultPermission}
            onChange={async (p) => {
              await save({ defaultPermission: p });
            }}
          />
        )}
        {shown === 'permissions' && providerId === 'muxboost-local' && (
          <section className="panel" aria-label={t.permissions}>
            <p className="muted">
              {t.settings === 'الإعدادات'
                ? 'تستخدم MU-1 سلطة الموافقة نفسها: تظهر طلبات التغيير كبطاقات موافقة في المحادثة.'
                : 'MU-1 uses the same Host approval authority: change requests appear as approval cards in the conversation.'}
            </p>
          </section>
        )}
        {shown === 'skills' && (
          <SkillsPanel
            api={api}
            t={t}
            connections={connections}
            onConnections={() => onSection('account')}
          />
        )}
        {shown === 'plugins' && <PluginsPanel api={api} t={t} />}
        {shown === 'projects' && (
          <section className="panel" aria-label={labels.projects}>
            {projects.length === 0 && <p className="muted">{t.noProject}</p>}
            <ul className="project-list">
              {projects.map((p) => (
                <li key={p.id}>
                  <ProjectGlyph iconId={p.iconId} colorToken={p.colorToken} />
                  <strong>{p.label}</strong>
                  <span className="muted mono">{p.windowsPath}</span>
                  <span className="muted">
                    {t.lastOpened}: {p.lastOpenedAt}
                  </span>
                </li>
              ))}
            </ul>
            <div className="row">
              <button onClick={onProjectAction}>{t.addProject}</button>
            </div>
          </section>
        )}
        {shown === 'projects' && (
          <StoragePanel
            api={api}
            t={t}
            retentionDays={prefs.attachmentRetentionDays}
          />
        )}
        {shown === 'runtime' && (
          <section className="panel" aria-label={labels.runtime}>
            <h3>{t.runtimeDiagnostics}</h3>
            <MuxBoostDiagnostics projects={projects}/>
            <h4>{t.diagAppHealth}</h4>
            <p>
              {t.versionLabel}: {appVersion}
            </p>
            <p>
              {t.buildLabel}: {appVersion}
            </p>
            {(['muse', 'codex', 'copilot', 'kimi', 'grok'] as const).map((id) => {
              const row = connections.find((r) => r.descriptor.id === id);
              const c = row?.connection;
              const name =
                id === 'muse'
                  ? t.skillsOwnerMuse
                  : id === 'codex'
                    ? t.skillsOwnerCodex
                    : id === 'copilot'
                      ? t.skillsOwnerCopilot
                      : id === 'kimi'
                        ? t.skillsOwnerKimi
                        : t.skillsOwnerGrok;
              const stateLabel =
                c?.state === 'connected'
                  ? t.connected
                  : c?.state === 'not-installed'
                    ? t.diagNotInstalled
                    : c?.state === 'disconnected'
                      ? t.diagNotConnected
                      : (c?.state ?? t.diagNotConnected);
              return (
                <details key={id} className="provider-diag">
                  <summary>
                    {name} · {stateLabel}
                  </summary>
                  {id === 'muse' ? (
                    <div>
                      <p>
                        {t.hostLabel}: {runtime?.hostState ?? '…'}
                      </p>
                      {runtime && (
                        <ul className="checks">
                          {runtime.checks.map((check) => (
                            <li key={check.id}>
                              {check.ok ? '✓' : '✗'} {check.label} —{' '}
                              {check.detail}
                            </li>
                          ))}
                        </ul>
                      )}
                      {auth && (
                        <p className="muted small">
                          {t.accountUsage}: {auth.state}
                          {auth.lastProven === true ? ' · ✓' : ''}
                        </p>
                      )}
                      {auth?.target && (
                        <p className="muted small">
                          target: {auth.target.mode} distro{' '}
                          {auth.target.distro}
                        </p>
                      )}
                      <p className="muted">{t.repairNote}</p>
                    </div>
                  ) : (
                    <div>
                      {c?.version && (
                        <p className="muted small">
                          {t.versionLabel}: {c.version}
                        </p>
                      )}
                      {(c?.accountLabel || c?.plan) && (
                        <p>
                          {c.accountLabel}
                          {c.plan ? ` · ${c.plan}` : ''}
                        </p>
                      )}
                      {c?.detail && (
                        <p className="muted small">{c.detail}</p>
                      )}
                      {(!c || c.state !== 'connected') && (
                        <p className="muted small">{t.diagNotConnected}</p>
                      )}
                    </div>
                  )}
                </details>
              );
            })}
            <p className="muted small">{t.diagCopyRedacted}</p>
            <div className="row">
              <button
                onClick={() => {
                  void copyDiagnostics();
                }}
              >
                {t.diagnosticsExport}
              </button>
            </div>
            {diag && <p role="status">{diag}</p>}
          </section>
        )}
        {shown === 'about' && (
          <section className="panel" aria-label={labels.about}>
            <p>{t.aboutUnofficial}</p>
            <p>
              {t.versionLabel}: {appVersion}
            </p>
            <p>
              {t.buildLabel}: {appVersion}
            </p>
          </section>
        )}
      </div>
    </div>
  );
}

// ── Attachment storage (§08): measured locally, preview before deletion ─────

/**
 * Storage use measured from the app-owned store (never the project
 * folders). Cleanup candidates preview age/size/references first; purge
 * refuses sent snapshots; sweep removes only orphaned files. There is
 * deliberately no "delete everything" control.
 */
export function StoragePanel({
  api,
  t,
  retentionDays,
}: PanelsApi & {
  retentionDays: AppPreferences['attachmentRetentionDays'];
}): React.ReactElement {
  const [rows, setRows] = useState<readonly AttachmentRetention[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const thresholdMs =
    retentionDays === 'keep'
      ? Number.POSITIVE_INFINITY
      : retentionDays * 24 * 60 * 60 * 1000;
  const reload = useCallback(() => {
    api()
      .attachmentCandidates(thresholdMs)
      .then(
        (r) => {
          setRows(r);
          setFailed(false);
        },
        () => setFailed(true),
      );
  }, [api, thresholdMs]);
  useEffect(() => {
    reload();
  }, [reload]);
  const total = (rows ?? []).reduce((n, r) => n + r.byteCount, 0);

  async function purge(id: string): Promise<void> {
    const r = await api()
      .purgeAttachments([id])
      .catch(() => null);
    if (r === null || r.refused.length > 0) {
      setNote(t.storageLoadFailed);
      return;
    }
    setNote(null);
    reload();
  }

  async function sweep(): Promise<void> {
    const r = await api()
      .sweepAttachmentOrphans()
      .catch(() => null);
    if (r === null) {
      setNote(t.storageLoadFailed);
      return;
    }
    setNote(null);
    reload();
  }

  return (
    <section className="panel" aria-label={t.storageUse}>
      <h3>{t.storageUse}</h3>
      {rows === null && !failed && <p className="muted">…</p>}
      {failed && <p role="status">{t.storageLoadFailed}</p>}
      {rows !== null && rows.length === 0 && (
        <p className="muted">{t.storageEmpty}</p>
      )}
      {rows !== null && rows.length > 0 && (
        <>
          <p className="muted">{total.toLocaleString()} B</p>
          <ul className="storage-list">
            {rows.map((r) => (
              <li key={r.id}>
                <strong>{r.displayName}</strong>
                <span className="muted">
                  {r.byteCount.toLocaleString()} B · {r.reason}
                </span>
                {r.purgeable && (
                  <button
                    onClick={() => {
                      void purge(r.id);
                    }}
                  >
                    {t.storageDelete}
                  </button>
                )}
              </li>
            ))}
          </ul>
          <div className="row">
            <button
              onClick={() => {
                void sweep();
              }}
            >
              {t.sweepOrphans}
            </button>
          </div>
        </>
      )}
      {note !== null && <p role="status">{note}</p>}
    </section>
  );
}

// ── Recovery center (§04): one structured panel for engine, sign-in, ─────
// and session failures — targeted actions, redacted diagnostics, no loops.

/**
 * Structured failure panel. Every section names its source report; actions
 * are the same handlers the settings surface uses (repair, sign in,
 * runtime settings, copy). Sections with nothing wrong render one quiet
 * line, never an error wall.
 */
export function RecoveryPanel({
  api,
  t,
  runtime,
  auth,
  sessionFailures,
  onOpenSettings,
}: PanelsApi & {
  runtime: RuntimeStatusReport | null;
  auth: AuthStatusReport | null;
  /** Active conversation-session failures: code per conversation. */
  sessionFailures: Readonly<Record<string, { code: string; message: string }>>;
  onOpenSettings: (section: SettingsSection) => void;
}): React.ReactElement {
  const [note, setNote] = useState<string | null>(null);
  const failedSessions = Object.entries(sessionFailures);
  const engineOk = runtime !== null && runtime.hostState === 'ready';
  const authOk = auth !== null && auth.state === 'authenticated';
  const reconnect=auth?.lastProven===true&&!engineOk;
  const [repairing,setRepairing]=useState(false);

  async function repair(): Promise<void> {
    if(repairing)return;
    setRepairing(true);
    setNote(null);
    try {
      const r = await api().repairRuntime();
      setNote(`${r.state}: ${r.detail}`);
    } catch {
      setNote(t.storageLoadFailed);
    } finally {setRepairing(false);}
  }

  async function copyAll(): Promise<void> {
    const diagnostics = recoveryDiagnostics({
      hostState: runtime?.hostState,
      authState: auth?.state,
      lastProven: auth?.lastProven,
      failures: sessionFailures,
    });
    try {
      await copyDiagnosticsText(diagnostics);
      setNote(t.copiedMessage);
    } catch {
      setNote(t.clipboardUnavailable);
    }
  }

  return (
    <div className="recovery">
      <h3>{t.recoveryRuntime}</h3>
      {engineOk ? (
        <p className="muted">{runtime?.hostState}</p>
      ) : (
        <>
          <p role="alert">{runtime?.hostState ?? t.signInRequired}</p>
          <div className="row">
            <button
              disabled={repairing}
              onClick={() => {
                void repair();
              }}
            >
              {reconnect?'Reconnect':t.repair}
            </button>
            <button onClick={() => onOpenSettings('runtime')}>
              {t.details}
            </button>
          </div>
        </>
      )}
      <h3>{t.recoveryAuth}</h3>
      {authOk ? (
        <p className="muted">{auth?.state}</p>
      ) : reconnect ? (
        <p role="status">Muse is unavailable. Reconnect above to check the saved sign-in. Interrupted work will not be retried.</p>
      ) : (
        <>
          <p role="alert">
            {auth?.detail !== '' ? auth?.detail : t.signInRequired}
          </p>
          <div className="row">
            <button onClick={() => onOpenSettings('account')}>
              {t.signIn}
            </button>
          </div>
        </>
      )}
      <h3>{t.recoverySessions}</h3>
      {failedSessions.length === 0 ? (
        <p className="muted">{t.activityEmpty}</p>
      ) : (
        <ul className="recovery-list">
          {failedSessions.map(([id, f]) => (
            <li key={id}>
              <strong className="mono">{f.code}</strong>
              <span className="muted">{f.message}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        <button
          onClick={() => {
            void copyAll();
          }}
        >
          {t.diagnosticsExport}
        </button>
      </div>
      {note !== null && <p role="status">{note}</p>}
    </div>
  );
}

// ── Missing-folder flow (§09): locate / retry / keep-offline ───────────────

/**
 * Folder-scoped recovery for path-coded session failures. Auto-probes the
 * registered Windows folder once: a missing folder offers Locate (re-pick
 * → repoint → retry) and Keep offline (history + drafts, no session); a
 * present folder points at the distro/engine instead. `initialVerdict`
 * exists for tests; live use always probes.
 */
export function PathFailureActions({
  api,
  t,
  projectId,
  initialVerdict,
  onRetry,
  onLocated,
  onKeepOffline,
}: PanelsApi & {
  projectId: string;
  initialVerdict?: 'missing' | 'present';
  onRetry: () => void;
  onLocated: () => void;
  onKeepOffline: () => void;
}): React.ReactElement {
  const [verdict, setVerdict] = useState<
    'checking' | 'missing' | 'present' | 'failed'
  >(initialVerdict ?? 'checking');
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (initialVerdict !== undefined) return;
    let live = true;
    api()
      .probeProject(projectId)
      .then(
        (r) => {
          if (live) setVerdict(r.exists ? 'present' : 'missing');
        },
        () => {
          if (live) setVerdict('failed');
        },
      );
    return () => {
      live = false;
    };
  }, [api, projectId, initialVerdict]);

  async function locate(): Promise<void> {
    setNote(null);
    const picked = await api()
      .pickFolder()
      .catch(() => null);
    if (!picked) return; // picker cancel: no record, no navigation
    try {
      await api().updateProject(projectId, { windowsPath: picked });
    } catch {
      setNote(t.folderCheckFailed);
      return;
    }
    onLocated();
  }

  return (
    <div className="path-failure">
      {verdict === 'checking' && (
        <p className="muted" role="status">
          {t.checkingFolder}
        </p>
      )}
      {verdict === 'failed' && <p role="status">{t.folderCheckFailed}</p>}
      {verdict === 'missing' && <p role="alert">{t.folderMissing}</p>}
      {verdict === 'present' && <p role="alert">{t.folderPresent}</p>}
      <div className="row">
        {(verdict === 'missing' || verdict === 'failed') && (
          <button
            onClick={() => {
              void locate();
            }}
          >
            {t.locateFolder}
          </button>
        )}
        <button onClick={onRetry}>{t.retry}</button>
        {(verdict === 'missing' || verdict === 'failed') && (
          <button onClick={onKeepOffline}>{t.keepOffline}</button>
        )}
      </div>
      {note !== null && <p role="status">{note}</p>}
    </div>
  );
}

// ── Project organization surfaces (§09) ─────────────────────────────────────

/** Curated identity glyph in its accent cue. Small cue only, never a flood. */
export function ProjectGlyph({
  iconId,
  colorToken,
}: {
  iconId: ProjectIconId;
  colorToken: ProjectColorToken;
}): JSX.Element {
  const { glyph } = glyphForProjectIcon(iconId);
  return (
    <span
      className="project-glyph"
      style={{ color: projectColorValue(colorToken) }}
      aria-hidden="true"
    >
      <Icon name={glyph} />
    </span>
  );
}

/**
 * Long-name reveal (7A): one-line ellipsis at rest; on hover/focus the
 * name text alone travels inside its fixed clip after a 600ms dwell,
 * once, then rests. Buttons and row icons never move. Reduced motion,
 * touch, and no-overflow render static text with a full-name tooltip.
 */
export function RevealLabel({
  text,
  className = 'proj-label',
}: {
  text: string;
  className?: string;
}): JSX.Element {
  const outerRef = useRef<HTMLSpanElement>(null);
  const innerRef = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const inner = innerRef.current;
    if (inner !== null) {
      inner.style.transition = 'none';
      inner.style.transform = 'translateX(0)';
    }
  }, []);

  const arm = useCallback(() => {
    cancel();
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (outer === null || inner === null || typeof window === 'undefined') {
      return;
    }
    if (
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    ) {
      return;
    }
    const overflow = inner.scrollWidth - outer.clientWidth;
    const duration = revealDurationMs(overflow, false);
    if (duration <= 0) {
      return;
    }
    timer.current = setTimeout(() => {
      const live = innerRef.current;
      if (live === null) {
        return;
      }
      const travel = live.scrollWidth - (outerRef.current?.clientWidth ?? 0);
      if (travel <= 1) {
        return;
      }
      live.style.transition = `transform ${duration}ms linear`;
      live.style.transform = `translateX(${-travel}px)`;
    }, REVEAL_DELAY_MS);
  }, [cancel]);

  useEffect(() => cancel, [cancel]);

  return (
    <span
      ref={outerRef}
      className="reveal-clip"
      onMouseEnter={arm}
      onMouseLeave={cancel}
      onFocus={arm}
      onBlur={cancel}
    >
      <span ref={innerRef} className={className} title={text}>
        {text}
      </span>
    </span>
  );
}

/** Destructive/metadata confirmation with an explicit scope statement. */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  danger,
  confirmDisabled,
  triggerKey,
  onConfirm,
  onCancel,
  children,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  /** Active work blocks destructive metadata cleanup until stopped. */
  confirmDisabled?: boolean;
  triggerKey: string;
  onConfirm: () => void;
  onCancel: () => void;
  children?: React.ReactNode;
}): JSX.Element {
  return (
    <Dialog title={title} triggerKey={triggerKey} onCancel={onCancel} footer={
      <div className="dialog-actions">
        <Button variant="ghost" onClick={onCancel}>
          {cancelLabel}
        </Button>
        <Button
          variant={danger === true ? 'danger' : 'primary'}
          disabled={confirmDisabled === true}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
    }>
      <p>{body}</p>
      {children}
    </Dialog>
  );
}

/** Display-label rename (metadata only — the folder is never touched). */
export function RenameDialog({
  title,
  label,
  initial,
  saveLabel,
  cancelLabel,
  triggerKey,
  onSave,
  onCancel,
  error,
  busy=false,
}: {
  title: string;
  label: string;
  initial: string;
  saveLabel: string;
  cancelLabel: string;
  triggerKey: string;
  onSave: (name: string) => void;
  onCancel: () => void;
  error?:string;
  busy?:boolean;
}): JSX.Element {
  const [text, setText] = useState(initial);
  return (
    <Dialog title={title} triggerKey={triggerKey} onCancel={onCancel}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy&&text.trim() !== '') {
            onSave(text.trim());
          }
        }}
      >
        <label className="field-label">
          {label}
          <input
            value={text}
            disabled={busy}
            maxLength={256}
            onChange={(e) => setText(e.currentTarget.value)}
          />
        </label>
        {error&&<p role="alert">{error}</p>}
        <div className="dialog-actions">
          <Button variant="ghost" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button type="submit" variant="primary" disabled={busy||text.trim() === ''}>
            {saveLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Curated icon grid + color swatches (5A: one anchored popup, preview of
 * the current project, two 5x4 radio grids). Selection stays
 * a local draft: cells call onIcon/onColor into the dialog's draft state
 * and commit only through the dialog's Save (N09). Radio semantics with
 * arrow/Home/End support; selection pairs check/ring plus accessible
 * state, never color alone. Fixed cells keep each glyph and swatch isolated.
 */
export function IdentityPicker({
  iconId,
  colorToken,
  previewLabel,
  t,
  onIcon,
  onColor,
}: {
  iconId: ProjectIconId;
  colorToken: ProjectColorToken;
  /** Current-project preview label (draft label in add flow). */
  previewLabel?: string;
  t: T;
  onIcon: (id: ProjectIconId) => void;
  onColor: (c: ProjectColorToken) => void;
}): JSX.Element {
  const iconIndex = Math.max(
    0,
    PROJECT_PICKER_ICONS.findIndex(([id]) => id === iconId),
  );
  const colorIndex = Math.max(
    0,
    PROJECT_SWATCHES.findIndex(([hex]) => hex.toLowerCase() === colorToken.toLowerCase()),
  );

  const onGridKey = (e: React.KeyboardEvent, kind: 'icon' | 'color'): void => {
    const count =
      kind === 'icon' ? PROJECT_PICKER_ICONS.length : PROJECT_SWATCHES.length;
    const columns = 5;
    const current = kind === 'icon' ? iconIndex : colorIndex;
    const next = moveGridActive(current, count, columns, e.key);
    if (next === null) {
      return;
    }
    e.preventDefault();
    if (kind === 'icon') {
      const id = PROJECT_PICKER_ICONS[next]?.[0];
      if (id !== undefined) {
        onIcon(id);
      }
    } else {
      const c = PROJECT_SWATCHES[next]?.[0];
      if (c !== undefined) {
        onColor(c);
      }
    }
    e.currentTarget.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };

  return (
    <>
      {previewLabel !== undefined ? (
        <div className="identity-preview">
          <ProjectGlyph iconId={iconId} colorToken={colorToken} />
          <span className="identity-preview-label">{previewLabel}</span>
        </div>
      ) : null}
      <fieldset className="choice-grid choice-grid-icons">
        <legend>{t.iconChoice}</legend>
        <div
          role="radiogroup"
          aria-label={t.iconChoice}
          className="choice-cells"
          onKeyDown={(e) => onGridKey(e, 'icon')}
        >
          {PROJECT_PICKER_ICONS.map(([id, label], i) => {
            const selected = id === iconId;
            const { glyph } = glyphForProjectIcon(id);
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={label}
                title={label}
                tabIndex={i === iconIndex ? 0 : -1}
                className={selected ? 'choice-cell selected' : 'choice-cell'}
                onClick={() => onIcon(id)}
              >
                <Icon name={glyph} size={20} />
              </button>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="choice-grid choice-grid-colors">
        <legend>{t.colorChoice}</legend>
        <div
          role="radiogroup"
          aria-label={t.colorChoice}
          className="choice-cells"
          onKeyDown={(e) => onGridKey(e, 'color')}
        >
          {PROJECT_SWATCHES.map(([c, label], i) => {
            const selected = c.toLowerCase() === colorToken.toLowerCase();
            return (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={label}
                title={`${label} (${c})`}
                tabIndex={i === colorIndex ? 0 : -1}
                className={selected ? 'choice-cell selected' : 'choice-cell'}
                onClick={() => onColor(c)}
              >
                <span
                  className="swatch"
                  style={{ backgroundColor: c, color: swatchCheckColor(c) }}
                  aria-hidden="true"
                >
                  {selected ? <Icon name="check" size={16} /> : null}
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>
    </>
  );
}

/** Add-project preview: editable label, folder path, icon grid, swatches.
 * Cancel creates no registry record (the caller only saves on onSave). */
export function AddProjectDialog({
  folderPath,
  defaultLabel,
  t,
  triggerKey,
  onSave,
  onCancel,
}: {
  folderPath: string;
  defaultLabel: string;
  t: T;
  triggerKey: string;
  onSave: (spec: {
    label: string;
    iconId: ProjectIconId;
    colorToken: ProjectColorToken;
  }) => void;
  onCancel: () => void;
}): JSX.Element {
  const [label, setLabel] = useState(defaultLabel);
  const [iconId, setIconId] = useState<ProjectIconId>('folder');
  const [colorToken, setColorToken] = useState<ProjectColorToken>('#64748B');
  return (
    <Dialog
      title={t.addProjectTitle}
      triggerKey={triggerKey}
      onCancel={onCancel}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (label.trim() !== '') {
            onSave({ label: label.trim(), iconId, colorToken });
          }
        }}
      >
        <label className="field-label">
          {t.displayName}
          <input
            value={label}
            maxLength={256}
            onChange={(e) => setLabel(e.currentTarget.value)}
          />
        </label>
        <p className="muted project-folder-path">
          {t.folderLabel}: <span className="mono">{folderPath}</span>
        </p>
        <IdentityPicker
          iconId={iconId}
          colorToken={colorToken}
          previewLabel={label.trim() === '' ? defaultLabel : label.trim()}
          t={t}
          onIcon={setIconId}
          onColor={setColorToken}
        />
        <div className="dialog-actions">
          <Button variant="ghost" onClick={onCancel}>
            {t.cancel}
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={label.trim() === ''}
          >
            {t.save}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Reversible-action notice with a 10-second Undo (the caller owns the timer). */
export function UndoToast({
  message,
  undoLabel,
  onUndo,
}: {
  message: string;
  undoLabel: string;
  onUndo: () => void;
}): JSX.Element {
  return (
    <div className="undo-toast" role="status">
      <span>{message}</span>
      <Button small onClick={onUndo}>
        {undoLabel}
      </Button>
    </div>
  );
}
