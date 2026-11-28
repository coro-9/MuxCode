// Personal MuxBot create sheet (UI-correction): ONE compact dialog — Name,
// Appearance (canonical rig + accent swatches), Brain, Connection/model only
// when needed, Permissions, and a collapsible Tools/workspace section. The
// brain picker lists MU-1 (Local · Free) plus the three subscription
// providers only — no API-key path, no Kimi, no Jev, ever.

import * as React from 'react';
import {
  PERSONAL_BOT_COLORS,
  PERSONAL_BOT_COLOR_HEX,
  type PersonalBotColor,
  type PersonalCatalog,
  type PersonalConnectorAccess,
  type PersonalEngineOption,
  type PersonalPermission,
} from '../../personal/contracts.js';
import { Button, Dialog, Field, Icon } from '../primitives.js';
import { PersonalBotHero } from './character.js';

export interface PersonalCreateInput {
  readonly requestId: string;
  readonly name: string;
  readonly color: PersonalBotColor;
  readonly engine:
    | { readonly kind: 'local' }
    | { readonly kind: 'provider'; readonly providerId: string; readonly modelId: string };
  readonly permissionPolicy: PersonalPermission;
  readonly workspace: { readonly kind: 'registry'; readonly projectId: string; readonly label: string } | null;
  readonly connectorIds: readonly string[];
  readonly connectorPermissions?: Record<string, PersonalConnectorAccess>;
  readonly instructions: string;
}

export function PersonalCreateSheet({
  catalog,
  busy,
  error,
  onCancel,
  onCreate,
}: {
  readonly catalog: PersonalCatalog | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onCreate: (input: PersonalCreateInput) => void;
}): JSX.Element {
  const [name, setName] = React.useState('');
  const [color, setColor] = React.useState<PersonalBotColor>('azure');
  const [engineKind, setEngineKind] = React.useState<'local' | 'provider'>('local');
  const [providerId, setProviderId] = React.useState<string | null>(null);
  const [modelId, setModelId] = React.useState<string | null>(null);
  const [permission, setPermission] = React.useState<PersonalPermission>('ask');
  const [workspaceId, setWorkspaceId] = React.useState<string | null>(null);
  const [connectorIds, setConnectorIds] = React.useState<readonly string[]>([]);
  const [connectorPerms, setConnectorPerms] = React.useState<Record<string, PersonalConnectorAccess>>({});
  const [instructions, setInstructions] = React.useState('');

  const provider: PersonalEngineOption | null =
    engineKind === 'provider' ? catalog?.providers.find((p) => p.providerId === providerId) ?? null : null;

  const providerReady =
    engineKind === 'local' ||
    (provider !== null && provider.auth.provenance === 'subscription' && modelId !== null);
  const canCreate = name.trim().length > 0 && providerReady;

  const finish = (): void => {
    const engine =
      engineKind === 'local'
        ? ({ kind: 'local' } as const)
        : ({ kind: 'provider', providerId: providerId!, modelId: modelId! } as const);
    const workspace =
      workspaceId === null
        ? null
        : {
            kind: 'registry' as const,
            projectId: workspaceId,
            label: catalog?.workspaces.find((w) => w.projectId === workspaceId)?.label ?? workspaceId,
          };
    onCreate({
      requestId: `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      name: name.trim(),
      color,
      engine,
      permissionPolicy: permission,
      workspace,
      connectorIds,
      ...(Object.keys(connectorPerms).length > 0 ? { connectorPermissions: connectorPerms } : {}),
      instructions,
    });
  };

  const permOptions: readonly { id: PersonalPermission; label: string }[] =
    engineKind === 'provider'
      ? [
          { id: 'ask', label: 'Ask each time' },
          { id: 'scoped-auto', label: 'Auto in workspace' },
        ]
      : [
          { id: 'ask', label: 'Ask each time' },
          { id: 'scoped-auto', label: 'Auto in workspace' },
          { id: 'readonly', label: 'Read only' },
          { id: 'full', label: 'Full access' },
        ];

  return (
    <Dialog
      title="New MuxBot"
      triggerKey="pm-create-trigger"
      onCancel={onCancel}
      wide
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>Cancel</Button>
          <span style={{ flex: 1 }} />
          <Button variant="primary" disabled={!canCreate || busy} onClick={finish}>
            {busy ? 'Creating…' : `Create ${name.trim() || 'MuxBot'}`}
          </Button>
        </>
      }
    >
      <div className="pm-sheet">
        <div className="pm-sheet-id">
          <Field label="Name" controlId="pm-create-name">
            <input
              id="pm-create-name"
              className="input"
              autoFocus
              value={name}
              maxLength={60}
              placeholder="Milo"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <div className="pm-sheet-look">
            <PersonalBotHero name={name.trim() || 'MuxBot'} color={color} />
            <div className="pm-swatches" role="radiogroup" aria-label="Appearance">
              {PERSONAL_BOT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={color === c}
                  title={c}
                  className={color === c ? 'pm-swatch active' : 'pm-swatch'}
                  style={{ ['--swatch' as never]: PERSONAL_BOT_COLOR_HEX[c] }}
                  onClick={() => setColor(c)}
                >
                  <span className="pm-swatch-dot" />
                </button>
              ))}
            </div>
          </div>
        </div>

        <Field label="Brain" controlId="pm-create-brain">
          <div className="pm-engines" role="radiogroup" aria-label="Brain">
            <button
              type="button"
              role="radio"
              aria-checked={engineKind === 'local'}
              className={engineKind === 'local' ? 'pm-engine active' : 'pm-engine'}
              onClick={() => {
                setEngineKind('local');
                setProviderId(null);
                setModelId(null);
              }}
            >
              <span className="pm-engine-title">
                MU-1 <span className="pm-tag">Local · Free</span>
              </span>
              <span className="muted small">
                {catalog?.local.connected
                  ? `${catalog.local.runtimeLabel ?? 'MuxBoost local runtime'} · Installed on this device`
                  : (catalog?.local.auth.reason ?? 'Checking…')}
              </span>
            </button>
            {(catalog?.providers ?? []).map((p) => (
              <button
                key={p.providerId}
                type="button"
                role="radio"
                aria-checked={engineKind === 'provider' && providerId === p.providerId}
                className={engineKind === 'provider' && providerId === p.providerId ? 'pm-engine active' : 'pm-engine'}
                onClick={() => {
                  setEngineKind('provider');
                  setProviderId(p.providerId);
                  setModelId(null);
                  if (permission === 'readonly' || permission === 'full') setPermission('ask');
                }}
              >
                <span className="pm-engine-title">
                  {p.label} <span className="pm-tag">{p.tagline}</span>
                </span>
                <span className="muted small">
                  {p.connected && p.auth.provenance === 'subscription'
                    ? (p.accountLabel ?? 'Connected subscription')
                    : (p.auth.reason ?? 'Not connected')}
                </span>
              </button>
            ))}
          </div>
        </Field>

        {engineKind === 'provider' && provider !== null && (
          <Field label="Connection & model" controlId="pm-create-model">
            {provider.auth.provenance !== 'subscription' ? (
              <div className="pm-note warn" role="status">
                <Icon name="alert" size={14} />
                <span>
                  {provider.label} isn't connected with a signed-in subscription. Connect it on the Providers
                  page, then come back — your MuxBot never switches providers on its own.
                </span>
              </div>
            ) : (
              <>
                <p className="muted small">Seat: {provider.accountLabel ?? provider.label}</p>
                <div className="pm-engines" role="radiogroup" aria-label="Model">
                  {provider.models.map((m) => (
                    <button
                      key={m.modelId}
                      type="button"
                      role="radio"
                      aria-checked={modelId === m.modelId}
                      className={modelId === m.modelId ? 'pm-engine active' : 'pm-engine'}
                      onClick={() => setModelId(m.modelId)}
                    >
                      <span className="pm-engine-title">{m.displayName}</span>
                    </button>
                  ))}
                  {provider.models.length === 0 && (
                    <p className="muted small">No models reported by this connection.</p>
                  )}
                </div>
              </>
            )}
          </Field>
        )}

        <Field label="Permissions" controlId="pm-create-perms">
          <div className="pm-perm-row" role="radiogroup" aria-label="Permissions">
            {permOptions.map((o) => (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={permission === o.id}
                className={permission === o.id ? 'pm-perm active' : 'pm-perm'}
                onClick={() => setPermission(o.id)}
              >
                {o.label}
              </button>
            ))}
          </div>
        </Field>

        <details className="pm-more">
          <summary>Tools, workspace &amp; instructions</summary>
          <div className="pm-more-body">
            <Field label="Workspace" controlId="pm-create-workspace">
              <select
                id="pm-create-workspace"
                className="input"
                value={workspaceId ?? ''}
                onChange={(e) => setWorkspaceId(e.target.value === '' ? null : e.target.value)}
              >
                <option value="">Personal sandbox (its own folder)</option>
                {(catalog?.workspaces ?? []).map((w) => (
                  <option key={w.projectId} value={w.projectId}>
                    {w.label}
                  </option>
                ))}
              </select>
            </Field>
            <span className="pm-field-hint muted small">Connected apps (managed on the Plugins page)</span>
            <div className="pm-connectors">
              {(catalog?.connectors ?? []).map((c) => {
                const on = connectorIds.includes(c.id);
                return (
                  <label key={c.id} className={on ? 'pm-connector on' : 'pm-connector'}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!c.connected}
                      onChange={(e) =>
                        setConnectorIds(
                          e.target.checked ? [...connectorIds, c.id] : connectorIds.filter((x) => x !== c.id),
                        )
                      }
                    />
                    <span>{c.name}</span>
                    <span className="muted small">{c.connected ? 'Connected' : 'Not connected'}</span>
                    {on && c.writable === true && (
                      <select
                        className="input pm-conn-tier"
                        aria-label={`${c.name} access level`}
                        value={connectorPerms[c.id] ?? 'read'}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          setConnectorPerms((p) => ({ ...p, [c.id]: e.target.value as PersonalConnectorAccess }))
                        }
                      >
                        <option value="read">Read only</option>
                        <option value="create">Create &amp; upload</option>
                        <option value="edit">Edit &amp; organize</option>
                        <option value="trash">Trash &amp; restore</option>
                        <option value="delete">Full — incl. permanent delete</option>
                      </select>
                    )}
                  </label>
                );
              })}
              {(catalog?.connectors ?? []).length === 0 && (
                <p className="muted small">No connectors yet — manage them on the Plugins page.</p>
              )}
            </div>
            <Field label="Custom instructions (optional)" controlId="pm-create-instructions" helper="Per-bot reply guidance only; does not change tool grants or permissions.">
              <textarea
                id="pm-create-instructions"
                className="input"
                rows={5}
                value={instructions}
                maxLength={8192}
                placeholder="e.g. Keep answers short. Prefer bullet lists."
                onChange={(e) => setInstructions(e.target.value)}
              />
            </Field>
          </div>
        </details>

        {error !== null && (
          <p className="pm-note warn" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
