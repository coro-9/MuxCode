// MuxBot inspector (contract §14): the right-side contextual surface —
// Project Overview when nothing is selected, Office Inspector for a room,
// Bot Inspector for a seated robot, seat picker for an empty chair. Every
// write goes through the IPC surface and the main-process store re-validates;
// this UI only offers honest choices.

import * as React from 'react';
import {useSettingsDraft,clearSettingsDraft,hasSettingsDraft} from './settings-drafts.js';
import {useOfficeSave} from './office-save.js';
import {
  MANAGEMENT_SEAT_ROLES,
  MANAGEMENT_SLOTS,
  MUXBOT_DEPARTMENTS,
  MUXBOT_PROFILES,
  MUXBOT_SEAT_ROLES,
  WORK_SLOTS,
  MUXBOT_LIMITS,
  defaultRoleFor,
  slotsFor,
  type MuxBotAssignment,
  type MuxBotCatalog,
  type MuxBotDepartment,
  type MuxBotDetail,
  type MuxBotEngineKind,
  type MuxBotEngineOption,
  type MuxBotOffice,
  type MuxBotPermission,
  type MuxBotSeatRole,
  type SlotKey,
} from '../../muxbot/contracts.js';
import { seatRoleOf } from '../../muxbot/office-layer.js';
import type { MuxBotState } from './state.js';
import type { Selection } from './scene.js';
import { BotAvatar } from './bot-avatar.js';
import { ReportRecipient } from './report-recipient.js';

export function seatRoleLabel(role: MuxBotSeatRole): string {
  if (role === 'manager') return 'Manager';
  if (role === 'coordinator') return 'Coordinator';
  return role.charAt(0).toUpperCase() + role.slice(1);
}

export function seatRoleDescription(role: MuxBotSeatRole): string | null {
  if (role === 'manager') return 'Plans work and reports the final outcome.';
  if (role === 'coordinator') return 'Dispatches work packets; it does not execute work directly.';
  return null;
}

const PERMISSIONS: readonly { id: MuxBotPermission; label: string }[] = [
  { id: 'ask', label: 'Ask each time' },
  { id: 'scoped-auto', label: 'Auto in workspace scope' },
  { id: 'full', label: 'Full auto' },
  { id: 'readonly', label: 'Read only' },
];

const PERMISSION_LABEL: Record<MuxBotPermission, string> = {
  ask: 'Ask each time',
  'scoped-auto': 'Auto in workspace scope',
  full: 'Full auto',
  readonly: 'Read only',
};

/**
 * Workspace containment (F01): provider engines cannot combine no-prompts
 * approval with a bounded filesystem scope, so 'full' is not offered for
 * provider seats. 'readonly' is likewise unenforceable for providers. A
 * seat persisted before this gate may still carry a disallowed value —
 * show it as a disabled option so the state stays truthful.
 */
function permissionOptionsFor(
  engineKind: MuxBotEngineKind,
  current: MuxBotPermission,
): readonly { id: MuxBotPermission; label: string; disabled?: boolean }[] {
  const allowed: readonly MuxBotPermission[] =
    engineKind === 'provider' ? ['ask', 'scoped-auto'] : PERMISSIONS.map((p) => p.id);
  const options = PERMISSIONS.filter((p) => allowed.includes(p.id));
  if (!allowed.includes(current))
    return [
      { id: current, label: `${PERMISSION_LABEL[current]} — not available for this engine`, disabled: true },
      ...options,
    ];
  return options;
}

function Field({ label, children }: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <label className="mb-field">
      <span className="mb-field-label">{label}</span>
      {children}
    </label>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <div className="mb-kv">
      <span className="mb-field-label">{label}</span>
      <span className="mb-kv-v">{children}</span>
    </div>
  );
}

/** The first assignable subscription (provider) option, if any — the
 * Add-Bot default is a subscription engine, never the on-device one. */
export function firstSubscriptionOption(catalog: MuxBotCatalog | null): {
  providerId: string;
  connectionId: string;
  accountId: string | null;
  modelId: string;
  providerLabel: string;
  modelLabel: string;
} | null {
  for (const p of catalog?.providers ?? []) {
    const m = p.models[0];
    if (p.connected && p.auth.provenance === 'subscription' && m)
      return { providerId: p.providerId!, connectionId: m.connectionId, accountId: m.accountId, modelId: m.modelId, providerLabel: p.label, modelLabel: m.displayName };
  }
  return null;
}

/** Engine picker, grouped by usage source (contract §15/§17):
 *   SUBSCRIPTION        — provider subscription models
 *   COORDINATION SERVICE— Jev bounded routing decisions (coordinator seats only)
 * Internal-only engines are HIDDEN from normal worker seats: Jev renders
 * solely for coordinator seats, and MU-1 (Personal's local/free brain) is
 * never a Studio worker choice. A bot already on a hidden engine keeps a
 * disabled current-value echo so the picker never lies about its state;
 * empty groups render no heading. */
export function EnginePicker({
  catalog,
  engineKind,
  modelRef,
  coordinatorSeat,
  onChange,
}: {
  readonly catalog: MuxBotCatalog | null;
  readonly engineKind: MuxBotEngineKind;
  readonly modelRef: { providerId: string | null; connectionId: string | null; accountId: string | null; modelId: string | null };
  readonly coordinatorSeat: boolean;
  readonly onChange: (v: {
    engineKind: MuxBotEngineKind;
    providerId: string | null;
    connectionId: string | null;
    accountId: string | null;
    modelId: string | null;
    providerLabel: string | null;
    modelLabel: string | null;
  }) => void;
}): JSX.Element {
  const providerOpts = React.useMemo(() => {
    const out: { key: string; label: string; option: MuxBotEngineOption; connectionId: string; accountId: string | null; modelId: string; modelLabel: string }[] = [];
    for (const p of catalog?.providers ?? []) {
      for (const m of p.models) {
        out.push({
          key: `${p.providerId}|${m.connectionId}|${m.accountId ?? ''}|${m.modelId}`,
          label: `${p.label} · ${m.displayName}${p.connected ? '' : ' (not connected)'}`,
          option: p,
          connectionId: m.connectionId,
          accountId: m.accountId,
          modelId: m.modelId,
          modelLabel: m.displayName,
        });
      }
    }
    return out;
  }, [catalog]);

  const current =
    engineKind === 'local'
      ? 'local'
      : engineKind === 'coordinator'
        ? 'coordinator'
        : `${modelRef.providerId}|${modelRef.connectionId}|${modelRef.accountId ?? ''}|${modelRef.modelId}`;

  return (
    <select
      className="mb-select"
      value={current}
      onChange={(e) => {
        const v = e.target.value;
        if (v === 'local') {
          onChange({ engineKind: 'local', providerId: null, connectionId: null, accountId: null, modelId: null, providerLabel: null, modelLabel: null });
        } else if (v === 'coordinator') {
          if (catalog?.jev.configured !== true) return;
          onChange({ engineKind: 'coordinator', providerId: null, connectionId: null, accountId: null, modelId: null, providerLabel: null, modelLabel: null });
        } else {
          const hit = providerOpts.find((o) => o.key === v);
          if (hit) {
            onChange({
              engineKind: 'provider',
              providerId: hit.option.providerId,
              connectionId: hit.connectionId,
              accountId: hit.accountId,
              modelId: hit.modelId,
              providerLabel: hit.option.label,
              modelLabel: hit.modelLabel,
            });
          }
        }
      }}
    >
      <optgroup label="SUBSCRIPTION">
        {providerOpts.length === 0 && (catalog?.providers.length ?? 0) === 0 ? <option value="" disabled>No providers connected</option> : null}
        {(catalog?.providers ?? []).flatMap((p) => {
          // Every provider FAMILY stays visible honestly — a family with no
          // usable models shows one disabled row with its real reason instead
          // of silently disappearing (Pass-04 §10).
          if (p.models.length === 0)
            return [
              <option key={`fam-${p.providerId}`} disabled>
                {p.label} — {p.unavailableReason ?? 'not connected'}
              </option>,
            ];
          return providerOpts
            .filter((o) => o.option.providerId === p.providerId)
            .map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ));
        })}
        {engineKind === 'provider' && !providerOpts.some((o) => o.key === current) ? (
          <option value={current}>{modelRef.providerId ? `${modelRef.providerId} · ${modelRef.modelId ?? 'model'} (unsupported — not in current catalog)` : 'Previous provider'}</option>
        ) : null}
      </optgroup>
      {coordinatorSeat ? (
        <optgroup label="COORDINATION SERVICE">
          <option value="coordinator" disabled={catalog?.jev.configured !== true}>
            Jev — bounded routing decisions{catalog === null ? ' (availability not yet known)' : catalog.jev.configured === false ? ' (service not configured)' : ''}
          </option>
        </optgroup>
      ) : engineKind === 'coordinator' ? (
        <option value="coordinator" disabled>
          Jev — coordinator seats only (current)
        </option>
      ) : null}
      {engineKind === 'local' ? (
        <option value="local" disabled>
          MU-1 — On-device · Personal MuxBot only (current)
        </option>
      ) : null}
    </select>
  );
}

/** Engine summary string for read views — never exposes connection ids. */
function engineSummary(bot: MuxBotAssignment): string {
  if (bot.engineKind === 'local') return 'Local engine';
  if (bot.engineKind === 'coordinator') return 'Decision service';
  const p = bot.providerLabel ?? bot.providerId ?? 'Provider';
  const m = bot.modelLabel ?? bot.modelId;
  return m ? `${p} · ${m}` : p;
}

function BotForm(props: React.ComponentProps<typeof BotFormBody>): JSX.Element {
  return <BotFormBody key={JSON.stringify([props.detail.project.id,props.office.id,props.bot?.id??props.slotKey])} {...props}/>;
}
function BotFormBody({
  state,
  detail,
  office,
  slotKey,
  bot,
  done,
}: {
  readonly state: MuxBotState;
  readonly detail: MuxBotDetail;
  readonly office: MuxBotOffice;
  readonly slotKey: SlotKey;
  readonly bot: MuxBotAssignment | null;
  readonly done: () => void;
}): JSX.Element {
  const initialRevision=React.useRef(bot?.revision);
  const draftKey=JSON.stringify([detail.project.id,office.id,bot?.id??slotKey,initialRevision.current]);
  const stale=bot?.revision!==initialRevision.current;
  const mounted=React.useRef(true), saving=React.useRef(false);
  React.useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const role = defaultRoleFor(slotKey);
  // Seat ROLE (responsibility) is a separate axis from the model/provider —
  // Office Operating Layer. Manager/Coordinator slots hold fixed roles; a
  // Management office can only seat control-plane roles.
  const seatRoleOptions: readonly MuxBotSeatRole[] =
    slotKey === 'manager' ? ['manager']
      : slotKey === 'coordinator' ? ['coordinator']
        : office.type === 'management' ? MANAGEMENT_SEAT_ROLES
          : MUXBOT_SEAT_ROLES.filter((r) => r !== 'manager' && r !== 'coordinator' && r !== 'advisor');
  const [seatRole, setSeatRole] = useSettingsDraft<MuxBotSeatRole>(draftKey,'seatRole',bot ? seatRoleOf(bot) : seatRoleOptions[0]);
  const [name, setName] = useSettingsDraft(draftKey,'name',bot?.name ?? '');
  const [engine, setEngine] = useSettingsDraft<{
    engineKind: MuxBotEngineKind;
    providerId: string | null;
    connectionId: string | null;
    accountId: string | null;
    modelId: string | null;
    providerLabel: string | null;
    modelLabel: string | null;
  }>(draftKey,'engine',{
    engineKind: bot?.engineKind ?? 'local',
    providerId: bot?.providerId ?? null,
    connectionId: bot?.connectionId ?? null,
    accountId: bot?.accountId ?? null,
    modelId: bot?.modelId ?? null,
    providerLabel: bot?.providerLabel ?? null,
    modelLabel: bot?.modelLabel ?? null,
  });
  // New-bot default is a SUBSCRIPTION engine: once the live catalog proves a
  // provider option, an untouched picker adopts it — MU-1 must not silently
  // become the default Add-Bot engine (coordinator seats keep their own rule:
  // Jev only when the service is configured).
  const engineTouched = React.useRef(bot !== null || hasSettingsDraft(draftKey,'engine'));
  React.useEffect(() => {
    if (engineTouched.current || bot !== null) return;
    const sub = firstSubscriptionOption(state.catalog);
    if (sub !== null)
      setEngine({ engineKind: 'provider', providerId: sub.providerId, connectionId: sub.connectionId, accountId: sub.accountId, modelId: sub.modelId, providerLabel: sub.providerLabel, modelLabel: sub.modelLabel });
  }, [bot, state.catalog]);
  const [specialization, setSpecialization] = useSettingsDraft(draftKey,'specialization',bot?.specialization ?? '');
  const [reasoning, setReasoning] = useSettingsDraft(draftKey,'reasoning',bot?.reasoning ?? { mode: 'providerDefault' as const });
  const effortCapability = state.catalog?.providers.find(p => p.providerId === engine.providerId)?.models.find(m => m.modelId === engine.modelId && m.connectionId === engine.connectionId)?.reasoning;
  const effortOptions = effortCapability?.status === 'supported' ? effortCapability.options : [];
  const effortValue = reasoning.mode === 'native' ? reasoning.nativeValue : '';
  const effortUnavailable = reasoning.mode === 'native' && !effortOptions.some(o => o.nativeValue === effortValue);
  const [instructions, setInstructions] = useSettingsDraft(draftKey,'instructions',bot?.instructions ?? '');
  const [permission, setPermission] = useSettingsDraft<MuxBotPermission>(draftKey,'permission',bot?.permissionPolicy ?? 'ask');
  const [bindingKind, setBindingKind] = useSettingsDraft<'inherit' | 'subdir'>(draftKey,'bindingKind',bot?.workspaceBinding.kind ?? 'inherit');
  const [bindingPath, setBindingPath] = useSettingsDraft(draftKey,'bindingPath',bot?.workspaceBinding.kind === 'subdir' ? bot.workspaceBinding.path : '');
  const [busy, setBusy] = React.useState(false);
  const coordinatorSeat = role === 'coordinator';
  const coordinatorUnavailable = engine.engineKind === 'coordinator' && state.catalog?.jev.configured !== true;

  const save = async () => {
    if(saving.current||stale||coordinatorUnavailable)return;saving.current=true;setBusy(true);
    const payload = {
      projectId: detail.project.id,
      officeId: office.id,
      slotKey,
      name: name.trim() || undefined,
      seatRole,
      ...engine,
      ...(engine.engineKind === 'provider' ? { reasoning } : {}),
      specialization: specialization.trim() || null,
      instructions,
      permissionPolicy: permission,
      workspaceBinding: bindingKind === 'subdir' ? { kind: 'subdir' as const, path: bindingPath } : { kind: 'inherit' as const },
      ...(bot ? { botId: bot.id, revision: initialRevision.current! } : {}),
    };
    const res = await state.call((api) => (bot ? api.updateBot(payload) : api.assignBot(payload)));
    saving.current=false;
    if(res)clearSettingsDraft(draftKey);
    if(!mounted.current)return;
    setBusy(false);
    if (res) done();
  };

  return (
    <div className="mb-form">
      <p className="mb-field-note">Unsaved edits stay in this session for this bot or seat. Switching settings does not save them.</p>
      {stale&&<p role="alert">These settings changed while editing. Your draft is retained; close and reopen settings to load the current revision.</p>}
      <Field label={`Seat — ${slotKey}`}>
        <span className="mb-field-static">Role: {role}</span>
      </Field>
      <Field label="Responsibility">
        <select
          className="mb-select"
          value={seatRole}
          disabled={seatRoleOptions.length === 1}
          onChange={(e) => setSeatRole(e.target.value as MuxBotSeatRole)}
        >
          {seatRoleOptions.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
          {bot !== null && !seatRoleOptions.includes(seatRole) ? (
            <option value={seatRole} disabled>{seatRole} — not valid for this office</option>
          ) : null}
        </select>
          <span className="mb-field-note">Responsibility comes from this seat, independently of its engine or model.</span>
          {seatRoleDescription(seatRole) ? <span className="mb-field-note">{seatRoleLabel(seatRole)} {seatRoleDescription(seatRole)}</span> : null}
      </Field>
      <Field label="Name">
        <input className="mb-input" value={name} maxLength={MUXBOT_LIMITS.name} placeholder={`e.g. ${role === 'worker' ? 'Patch' : 'Morgan'}`} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Engine">
        <EnginePicker catalog={state.catalog} engineKind={engine.engineKind} modelRef={engine} coordinatorSeat={coordinatorSeat} onChange={(v) => { engineTouched.current = true; setEngine(v); }} />
        {/* MU-1/Jev are hidden from the normal seat picker — a NEW seat can
         * never silently land on an internal engine. Existing bots keep a
         * disabled current-value echo and can still be saved as-is. */}
        {bot === null && engine.engineKind !== 'provider' && !(coordinatorSeat && engine.engineKind === 'coordinator') ? (
          <span className="mb-field-note">This seat needs a subscription engine — connect a provider on the Providers page, or pick one above.</span>
        ) : null}
      </Field>
      {engine.engineKind === 'provider' && <Field label="Reasoning / Effort">
          {effortOptions.length || effortUnavailable ? <select className="mb-select" value={effortValue} onChange={e => setReasoning(e.target.value ? { mode: 'native', nativeValue: e.target.value } : { mode: 'providerDefault' })}>
            <option value="">Default / Provider managed</option>
            {effortUnavailable && <option value={effortValue} disabled>{effortValue} — unavailable; choose explicitly</option>}
            {effortOptions.map(o => <option value={o.nativeValue} key={o.nativeValue}>{o.label}</option>)}
          </select> : <span className="mb-field-static">Default / Provider managed</span>}
        {effortCapability && <span className="mb-field-note">Capability: {effortCapability.source} · {effortCapability.runtimeVersion}</span>}
      </Field>}
      <Field label="Specialty (optional)">
        <input className="mb-input" value={specialization} maxLength={MUXBOT_LIMITS.specialization} placeholder="e.g. frontend, tests, review" onChange={(e) => setSpecialization(e.target.value)} />
      </Field>
      <Field label="Instructions">
        <textarea dir="auto" aria-label="Custom instructions" className="mb-input" rows={6} value={instructions} maxLength={MUXBOT_LIMITS.instructions} onChange={(e) => setInstructions(e.target.value)} />
      </Field>
      <Field label="Permissions">
        <select className="mb-select" value={permission} onChange={(e) => setPermission(e.target.value as MuxBotPermission)}>
          {permissionOptionsFor(engine.engineKind, permission).map((p) => (
            <option key={p.id} value={p.id} disabled={p.disabled}>{p.label}</option>
          ))}
        </select>
        {engine.engineKind === 'provider' ? (
          <span className="mb-field-note">Provider seats are workspace-contained — Full auto is not offered because it would remove the workspace filesystem boundary.</span>
        ) : null}
      </Field>
      <Field label="Workspace">
        <select className="mb-select" value={bindingKind} onChange={(e) => setBindingKind(e.target.value as 'inherit' | 'subdir')}>
          <option value="inherit">Workspace root</option>
          <option value="subdir">Subfolder only</option>
        </select>
        {bindingKind === 'subdir' ? (
          <input className="mb-input" value={bindingPath} placeholder="relative/path" onChange={(e) => setBindingPath(e.target.value)} />
        ) : null}
      </Field>
      <div className="mb-row">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || stale || effortUnavailable || coordinatorUnavailable || (bot === null && engine.engineKind !== 'provider' && !(coordinatorSeat && engine.engineKind === 'coordinator'))}
          onClick={() => void save()}
        >
          {bot ? 'Save' : 'Assign bot'}
        </button>
        {bot ? (
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void state
                .call((api) => api.removeBot({ projectId: detail.project.id, botId: bot.id, revision: bot.revision }))
                .then((r) => {
                  setBusy(false);
                  if (r) done();
                });
            }}
          >
            Remove
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Move a bot to a free seat of the same role family — keeps seat semantics
 * and engine constraints intact (coordinator seats stay coordinators). */
function MoveForm({
  state,
  detail,
  bot,
  done,
}: {
  readonly state: MuxBotState;
  readonly detail: MuxBotDetail;
  readonly bot: MuxBotAssignment;
  readonly done: () => void;
}): JSX.Element {
  const targets = React.useMemo(() => {
    const out: { officeId: string; slotKey: SlotKey; label: string }[] = [];
    for (const o of detail.offices) {
      for (const slot of slotsFor(o.type)) {
        if (defaultRoleFor(slot) !== bot.roleId) continue;
        if (o.slots[slot]) continue;
        out.push({ officeId: o.id, slotKey: slot, label: `${o.name || o.type} · ${slot}` });
      }
    }
    return out;
  }, [detail.offices, bot.roleId]);
  const [target, setTarget] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  if (targets.length === 0) return <p className="muted small">No free {bot.roleId} seats.</p>;
  return (
    <div className="mb-form">
      <Field label="Move to">
        <select className="mb-select" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Choose a seat…</option>
          {targets.map((t) => (
            <option key={`${t.officeId}|${t.slotKey}`} value={`${t.officeId}|${t.slotKey}`}>
              {t.label}
            </option>
          ))}
        </select>
      </Field>
      <div className="mb-row">
        <button
          type="button"
          className="btn"
          disabled={!target || busy}
          onClick={() => {
            const [officeId, slotKey] = target.split('|');
            setBusy(true);
            void state
              .call((api) => api.moveBot({ projectId: detail.project.id, botId: bot.id, officeId, slotKey }))
              .then((r) => {
                setBusy(false);
                if (r) done();
              });
          }}
        >
          Move
        </button>
      </div>
    </div>
  );
}

function BotInspector({
  state,
  detail,
  bot,
  office,
  onSelect,
}: {
  readonly state: MuxBotState;
  readonly detail: MuxBotDetail;
  readonly bot: MuxBotAssignment;
  readonly office: MuxBotOffice;
  readonly onSelect: (sel: Selection) => void;
}): JSX.Element {
  const [mode, setMode] = React.useState<'view' | 'edit' | 'move'>('view');
  const [pendingToggle, setPendingToggle] = React.useState(false);
  React.useEffect(() => setMode('view'), [bot.id]);
  const latestInv = React.useMemo(
    () => detail.invocations.filter((i) => i.botId === bot.id).at(-1) ?? null,
    [detail.invocations, bot.id],
  );
  return (
    <>
      <h3 className="mb-inspector-title">
        <BotAvatar detail={detail} bot={bot} size={26} /> {bot.name}
      </h3>
      <p className="muted small mb-inspector-sub">
        {seatRoleLabel(seatRoleOf(bot))} · {office.name || office.type} · seat {bot.slotKey}
      </p>
      {mode === 'view' ? (
        <>
          <div className="mb-kv-list">
            <Row label="Responsibility">{seatRoleLabel(seatRoleOf(bot))}</Row>
            <Row label="Engine">{engineSummary(bot)}</Row>
            <Row label="Availability">{bot.enabled ? 'Available' : 'Paused'}</Row>
            {bot.enabled && latestInv && ['queued','running','waiting-approval'].includes(latestInv.status) ? <Row label="Current task">{latestInv.status.replaceAll('-', ' ')}</Row> : null}
            <Row label="Permissions">{PERMISSION_LABEL[bot.permissionPolicy]}</Row>
            {bot.specialization ? <Row label="Specialty">{bot.specialization}</Row> : null}
            {bot.workspaceBinding.kind === 'subdir' ? <Row label="Workspace">{bot.workspaceBinding.path}</Row> : null}
          </div>
          {seatRoleDescription(seatRoleOf(bot)) ? <p className="mb-field-note">{seatRoleLabel(seatRoleOf(bot))} {seatRoleDescription(seatRoleOf(bot))}</p> : null}
          <div className="mb-row">
            <button
              type="button"
              className={`btn ${bot.enabled ? 'btn-danger' : 'btn-primary'}`}
              disabled={pendingToggle}
              aria-label={bot.enabled ? `Pause availability for ${bot.name}` : `Enable ${bot.name}`}
              aria-describedby="mb-bot-availability-note"
              title={bot.enabled ? 'Pause availability. An active invocation may be cancelled and later steps will skip this bot.' : 'Enable this bot for future work. This does not start a task.'}
              onClick={() => {
                setPendingToggle(true);
                void state
                  .call((api) => api.botControl({ projectId: detail.project.id, botId: bot.id, action: bot.enabled ? 'stop' : 'run' }))
                  .finally(() => setPendingToggle(false));
              }}
            >
              {bot.enabled ? 'Pause Bot' : 'Enable Bot'}
            </button>
            <button type="button" className="btn" onClick={() => setMode('edit')}>
              Edit
            </button>
            <button type="button" className="btn" onClick={() => setMode('move')}>
              Move
            </button>
          </div>
          <p id="mb-bot-availability-note" className="mb-field-note">
            Pausing makes this bot unavailable and may cancel its active invocation; later steps skip it. Enabling it does not start a task.
          </p>
        </>
      ) : mode === 'edit' ? (
        <BotForm state={state} detail={detail} office={office} slotKey={bot.slotKey} bot={bot} done={() => setMode('view')} />
      ) : (
        <MoveForm state={state} detail={detail} bot={bot} done={() => onSelect({ kind: 'office', id: bot.officeId })} />
      )}
    </>
  );
}

function OfficeInspector({
  state,
  detail,
  office,
  assignSeat,
  setAssignSeat,
  onSelect,
}: {
  readonly state: MuxBotState;
  readonly detail: MuxBotDetail;
  readonly office: MuxBotOffice;
  readonly assignSeat: SlotKey | null;
  readonly setAssignSeat: (s: SlotKey | null) => void;
  readonly onSelect: (sel: Selection) => void;
}): JSX.Element {
  const officeSave = useOfficeSave(detail.project.id, office, (revision, values) =>
    state.call(api => api.updateOffice({projectId: detail.project.id, officeId: office.id, revision, ...values})),
  );
  const {name, description, setName, setDescription, save: saveOffice} = officeSave;
  const busy = officeSave.saving;
  const [pendingToggle, setPendingToggle] = React.useState(false);
  const [linkOpen, setLinkOpen] = React.useState(false);
  const [linkTarget, setLinkTarget] = React.useState('');
  React.useEffect(() => {
    setLinkOpen(false);
  }, [office.id]);

  const toggleOffice = () => {
    if (pendingToggle) return;
    setPendingToggle(true);
    void state
      .call((api) => api.officeControl({ projectId: detail.project.id, officeId: office.id, action: office.enabled ? 'stop' : 'run' }))
      .finally(() => setPendingToggle(false));
  };

  const slots = slotsFor(office.type);
  const botAt = (slot: SlotKey) => {
    const id = office.slots[slot];
    return id ? detail.bots.find((b) => b.id === id) ?? null : null;
  };
  const occupied = slots.filter((s) => office.slots[s]).length;
  const lead = botAt(office.type === 'management' ? 'manager' : 'supervisor');
  const coord = botAt('coordinator');
  const queue = detail.jobs.filter(
    (j) => ['queued', 'running', 'waiting-approval', 'waiting-user', 'paused', 'pause-requested', 'cancelling'].includes(j.state)
      && j.route.some((s) => s.officeId === office.id),
  );

  return (
    <>
      <h3 className="mb-inspector-title">
        {office.name || (office.type === 'management' ? 'Management' : 'Work Office')}{' '}
        <span className={`mb-office-tag mb-tag-${office.type}`}>{office.type}</span>
      </h3>
      <p className="muted small mb-inspector-sub">
        {occupied}/{slots.length} seats filled
        {queue.length ? ` · ${queue.length} task${queue.length === 1 ? '' : 's'} in flight` : ''}
      </p>
      {officeSave.stale && !officeSave.saving && <div role="alert">
        <p>Office settings changed. Your unsaved text is retained. Review the latest saved values before keeping your edits.</p>
        <p>Saved name: {officeSave.latest.name}. Saved purpose: {officeSave.latest.description || '—'}</p>
        <button type="button" className="btn" onClick={officeSave.rebase}>Keep edits on latest revision</button>
      </div>}
      {officeSave.error && <p role="alert">{officeSave.error}</p>}
      <div className="mb-kv-list">
        {/* §09: availability is explicit and controlled from here — Run/Stop
            Office flips routing eligibility, never starts inference. */}
        <Row label="Availability">
          <span className={`mb-selbar-status${office.enabled ? '' : ' off'}`}>{office.enabled ? 'Available for routing' : 'Paused'}</span>
        </Row>
        <Row label={office.type === 'management' ? 'Manager' : 'Supervisor'}>{lead ? lead.name : '— empty'}</Row>
        <Row label="Coordinator">{coord ? coord.name : '— empty'}</Row>
      </div>
      <div className="mb-row">
        <button
          type="button"
          className={`btn ${office.enabled ? 'btn-danger' : 'btn-primary'}`}
          disabled={pendingToggle}
          aria-label={office.enabled ? `Pause availability for ${office.name || 'office'}` : `Enable ${office.name || 'office'} for routing`}
          aria-describedby="mb-office-availability-note"
          title={office.enabled ? 'Pause availability. Active steps in this office may be cancelled and later steps will skip it.' : 'Enable this office for future routing. This does not start a run.'}
          onClick={toggleOffice}
        >
          {office.enabled ? 'Pause Office' : 'Enable Office'}
        </button>
        {office.type === 'work' ? (
          <button type="button" className="btn" aria-expanded={linkOpen} onClick={() => setLinkOpen((v) => !v)}>
            Link office
          </button>
        ) : null}
      </div>
      <p id="mb-office-availability-note" className="mb-field-note">
        Pausing makes this office unavailable and may cancel its active steps; later steps skip it. Enabling it only allows future routing.
      </p>
      {office.type === 'work' ? (
        <LinkedOffices
          state={state}
          detail={detail}
          office={office}
          linkOpen={linkOpen}
          linkTarget={linkTarget}
          setLinkTarget={setLinkTarget}
          closeLink={() => { setLinkOpen(false); setLinkTarget(''); }}
        />
      ) : null}
      <Field label="Name">
        <input className="mb-input" value={name} maxLength={MUXBOT_LIMITS.name} aria-label="Office name" onChange={(e) => setName(e.target.value)} onBlur={saveOffice} />
      </Field>
      <Field label="Purpose">
        <textarea className="mb-input" rows={2} value={description} maxLength={MUXBOT_LIMITS.officeDescription} aria-label="Office purpose" onChange={(e) => setDescription(e.target.value)} onBlur={saveOffice} />
      </Field>
      {office.type === 'work' ? (
        <Field label="Profile">
          <select
            className="mb-select"
            aria-label="Office workflow profile"
            value={office.workflowProfile}
            onChange={(e) =>
              void state.call((api) =>
                api.updateOffice({
                  projectId: detail.project.id,
                  officeId: office.id,
                  revision: office.revision,
                  workflowProfile: e.target.value,
                }),
              )
            }
          >
            {MUXBOT_PROFILES.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </Field>
      ) : null}
      {office.type === 'work' ? (
        <Field label="Department">
          <select
            className="mb-select"
            aria-label="Office department"
            value={office.department ?? 'custom'}
            onChange={(e) =>
              void state.call((api) =>
                api.updateOffice({
                  projectId: detail.project.id,
                  officeId: office.id,
                  revision: office.revision,
                  department: e.target.value as MuxBotDepartment,
                }),
              )
            }
          >
            {MUXBOT_DEPARTMENTS.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          {(office.capabilities ?? []).length > 0 ? (
            <span className="mb-field-note">Capabilities: {(office.capabilities ?? []).join(', ')}</span>
          ) : (
            <span className="mb-field-note">Capabilities: general (any package)</span>
          )}
        </Field>
      ) : (
        <Row label="Function">Control plane — plans, routes, adjudicates; never executes domain work.</Row>
      )}
      {office.type === 'work' ? (
        <Field label="Reports to">
          <select
            className="mb-select"
            aria-label="Office reports to"
            value={office.parentManagementOfficeId ?? ''}
            onChange={(e) =>
              void state.call((api) =>
                api.updateOffice({
                  projectId: detail.project.id,
                  officeId: office.id,
                  revision: office.revision,
                  parentManagementOfficeId: e.target.value || null,
                }),
              )
            }
          >
            <option value="">—</option>
            {detail.offices
              .filter((o) => o.type === 'management')
              .map((o) => (
                <option key={o.id} value={o.id}>{o.name || 'Management'}</option>
              ))}
          </select>
        </Field>
      ) : null}
      <ReportRecipient projectId={detail.project.id} officeId={office.id} />
      <div className="mb-seats">
        <span className="mb-field-label">Seats</span>
        <ul className="mb-seat-list">
          {slots.map((slot) => {
            const b = botAt(slot);
            return (
              <li key={slot} className="mb-seat-row">
                {b ? (
                  <BotAvatar detail={detail} bot={b} size={22} onSelect={(botId) => onSelect({ kind: 'bot', id: botId })} />
                ) : (
                  <span className="mb-seat-dot" aria-hidden="true" />
                )}
                <button
                  type="button"
                  className="mb-seat-open"
                  onClick={() => {
                    if (b) onSelect({ kind: 'bot', id: b.id });
                    else setAssignSeat(assignSeat === slot ? null : slot);
                  }}
                >
                  {b ? b.name : `+ ${defaultRoleFor(slot)}`}
                </button>
                <span className="muted">{slot}</span>
              </li>
            );
          })}
        </ul>
      </div>
      {assignSeat ? (
        <BotForm
          state={state}
          detail={detail}
          office={office}
          slotKey={assignSeat}
          bot={botAt(assignSeat)}
          done={() => setAssignSeat(null)}
        />
      ) : null}
      <div className="mb-row mb-danger-zone">
        <button
          type="button"
          className="btn btn-danger"
          disabled={busy || occupied > 0}
          title={occupied > 0 ? 'Remove the bots first' : undefined}
          onClick={() =>
            void state.call((api) => api.deleteOffice({ projectId: detail.project.id, officeId: office.id, revision: office.revision }))
          }
        >
          Delete office
        </button>
      </div>
    </>
  );
}

/** §12 office links: list this office's handoff edges (out and in), toggle
 * or delete them, and create a new A→B link. Self/duplicate/cycle rejection
 * is enforced by the store — failures surface as state.call's error path. */
function LinkedOffices({
  state,
  detail,
  office,
  linkOpen,
  linkTarget,
  setLinkTarget,
  closeLink,
}: {
  readonly state: MuxBotState;
  readonly detail: MuxBotDetail;
  readonly office: MuxBotOffice;
  readonly linkOpen: boolean;
  readonly linkTarget: string;
  readonly setLinkTarget: (id: string) => void;
  readonly closeLink: () => void;
}): JSX.Element | null {
  const officeName = (id: string) => detail.offices.find((o) => o.id === id)?.name || 'Work office';
  const related = detail.links.filter((l) => l.fromOfficeId === office.id || l.toOfficeId === office.id);
  const candidates = detail.offices.filter((o) => o.type === 'work' && o.id !== office.id);
  if (related.length === 0 && !linkOpen && candidates.length === 0) return null;
  return (
    <div className="mb-links-box">
      <span className="mb-field-label">Linked offices</span>
      {related.length === 0 && !linkOpen ? <p className="muted small">No handoff links yet.</p> : null}
      <ul className="mb-link-list">
        {related.map((l) => {
          const out = l.fromOfficeId === office.id;
          return (
            <li key={l.id} className={`mb-link-row${l.enabled ? '' : ' off'}`}>
              <span className="mb-link-row-label">
                {out ? `${officeName(l.fromOfficeId)} → ${officeName(l.toOfficeId)}` : `${officeName(l.fromOfficeId)} → ${officeName(l.toOfficeId)}`}
              </span>
              <button
                type="button"
                className="mb-link"
                title={l.enabled ? 'Disable this link — future routes ignore it' : 'Enable this link'}
                onClick={() => void state.call((api) => api.linkUpdate({ projectId: detail.project.id, linkId: l.id, enabled: !l.enabled }))}
              >
                {l.enabled ? 'Disable' : 'Enable'}
              </button>
              <button
                type="button"
                className="mb-link mb-link-del"
                onClick={() => void state.call((api) => api.linkDelete({ projectId: detail.project.id, linkId: l.id }))}
              >
                Delete
              </button>
            </li>
          );
        })}
      </ul>
      {linkOpen ? (
        <div className="mb-link-form">
          <span className="muted small">From</span>
          <strong className="mb-link-from">{office.name || 'Work office'}</strong>
          <span className="muted small">→</span>
          <select className="mb-select" value={linkTarget} onChange={(e) => setLinkTarget(e.target.value)} aria-label="Link target office">
            <option value="">Choose office</option>
            {candidates.map((o) => (
              <option key={o.id} value={o.id}>{o.name || 'Work office'}</option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-primary"
            disabled={linkTarget === ''}
            onClick={() =>
              void state
                .call((api) => api.linkCreate({ projectId: detail.project.id, fromOfficeId: office.id, toOfficeId: linkTarget, enabled: true }))
                .then(() => closeLink())
            }
          >
            Create link
          </button>
          <button type="button" className="btn" onClick={closeLink}>Cancel</button>
        </div>
      ) : null}
    </div>
  );
}

function ProjectOverview({ state, detail }: { state: MuxBotState; detail: MuxBotDetail }): JSX.Element {
  const [name, setName] = React.useState(detail.project.name);
  React.useEffect(() => setName(detail.project.name), [detail.project.id, detail.project.name]);
  const workspaces = state.catalog?.workspaces ?? [];
  const active = detail.jobs.filter((j) =>
    ['queued', 'running', 'waiting-approval', 'waiting-user', 'paused', 'pause-requested', 'cancelling'].includes(j.state),
  ).length;

  return (
    <>
      <h3 className="mb-inspector-title">Project overview</h3>
      <p className="muted small mb-inspector-sub">
        {detail.offices.length} office{detail.offices.length === 1 ? '' : 's'} · {detail.bots.length} bot
        {detail.bots.length === 1 ? '' : 's'} · {active} active task{active === 1 ? '' : 's'}
      </p>
      <Field label="Name">
        <input
          className="mb-input"
          value={name}
          maxLength={MUXBOT_LIMITS.name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() =>
            name.trim() &&
            name !== detail.project.name &&
            void state.call((api) => api.updateProject({ projectId: detail.project.id, revision: detail.project.revision, name: name.trim() }))
          }
        />
      </Field>
      <Field label="Workspace">
        <select
          className="mb-select"
          value={detail.project.workspaceRef?.projectId ?? ''}
          onChange={(e) => {
            const hit = workspaces.find((w) => w.projectId === e.target.value);
            void state.call((api) =>
              api.updateProject({
                projectId: detail.project.id,
                revision: detail.project.revision,
                workspaceRef: hit ? { kind: 'registry', projectId: hit.projectId, label: hit.label } : null,
              }),
            );
          }}
        >
          <option value="">No workspace (scene only)</option>
          {workspaces.map((w) => (
            <option key={w.projectId} value={w.projectId}>{w.label}</option>
          ))}
        </select>
      </Field>
      <p className="muted small">Select an office or a bot in the scene to inspect it.</p>
    </>
  );
}

export function Inspector({
  state,
  detail,
  selected,
  onSelect,
  bare = false,
  readOnly = false,
}: {
  readonly state: MuxBotState;
  readonly detail: MuxBotDetail;
  readonly selected: Selection;
  readonly onSelect: (sel: Selection) => void;
  /** Render the body only — the host (drawer) provides the panel chrome. */
  readonly bare?: boolean;
  readonly readOnly?: boolean;
}): JSX.Element {
  const [assignSeat, setAssignSeat] = React.useState<SlotKey | null>(null);
  React.useEffect(() => setAssignSeat(null), [selected]);

  const office = selected.kind === 'office' ? detail.offices.find((o) => o.id === selected.id) ?? null : null;
  const seatOffice = selected.kind === 'seat' ? detail.offices.find((o) => o.id === selected.officeId) ?? null : null;
  const bot = selected.kind === 'bot' ? detail.bots.find((b) => b.id === selected.id) ?? null : null;
  const botOffice = bot ? detail.offices.find((o) => o.id === bot.officeId) ?? null : null;

  // Replay mounts durable facts only; no live recipient/provider queries or
  // mutation callbacks are created by child forms.
  if (readOnly) return <div className="mb-inspector-body"><h3>{bot?.name ?? office?.name ?? seatOffice?.name ?? detail.project.name}</h3><p className="muted small">Historical settings. Changes and live recipient lookups are unavailable in replay.</p>
    {bot ? <><p>Seat: {bot.slotKey} - {defaultRoleFor(bot.slotKey)}</p><p>Availability: {bot.enabled ? 'Enabled' : 'Paused'}</p><p>Engine: {bot.engineKind} - {bot.modelLabel ?? bot.modelId ?? 'No model'}</p><pre className="mb-inv-text" dir="auto">{bot.instructions}</pre></> : office || seatOffice ? <><p>{(office??seatOffice)!.type} office - {(office??seatOffice)!.enabled ? 'Enabled' : 'Paused'}</p><p dir="auto">{(office??seatOffice)!.description}</p></> : <p>Workspace: {detail.project.workspaceRef?.label ?? 'No workspace (scene only)'}</p>}
  </div>;

  const body = (
    <div className="mb-inspector-body">
        {bot && botOffice ? (
          <BotInspector key={JSON.stringify([detail.project.id,bot.id])} state={state} detail={detail} bot={bot} office={botOffice} onSelect={onSelect} />
        ) : office ? (
          <OfficeInspector key={JSON.stringify([detail.project.id,office.id])} state={state} detail={detail} office={office} assignSeat={assignSeat} setAssignSeat={setAssignSeat} onSelect={onSelect} />
        ) : seatOffice ? (
          <div className="mb-seat-panel">
            <h3 className="mb-inspector-title">
              {detail.bots.find((b) => b.officeId === seatOffice.id && b.slotKey === (selected.kind === 'seat' ? selected.slotKey : ''))
                ? 'Seat'
                : `Add bot — ${defaultRoleFor(selected.kind === 'seat' ? selected.slotKey : 'worker-1')}`}
            </h3>
            <p className="muted small mb-inspector-sub">
              {seatOffice.name} · seat {selected.kind === 'seat' ? selected.slotKey : ''}
            </p>
            <BotForm
              state={state}
              detail={detail}
              office={seatOffice}
              slotKey={selected.kind === 'seat' ? selected.slotKey : 'worker-1'}
              bot={detail.bots.find((b) => b.officeId === seatOffice.id && b.slotKey === (selected.kind === 'seat' ? selected.slotKey : '')) ?? null}
              done={() => onSelect({ kind: 'office', id: seatOffice.id })}
            />
            <button type="button" className="mb-link" onClick={() => onSelect({ kind: 'office', id: seatOffice.id })}>
              Office details
            </button>
          </div>
        ) : (
          <ProjectOverview state={state} detail={detail} />
        )}
        {state.error ? (
          <p className="mb-error" role="alert">
            {state.error}{' '}
            <button type="button" className="mb-link" onClick={state.clearError}>dismiss</button>
          </p>
        ) : null}
    </div>
  );
  if (bare) return body;
  return (
    <aside className="mb-inspector" aria-label="Inspector">
      {body}
    </aside>
  );
}
