// MuxBot project navigator (contract §12): the rail's project surface —
// compact heading, + New Project, project rows with the active one marked.
// Lives inside the shared rail via portal; renders inline when no host is
// provided (tests, embedded mounts).

import * as React from 'react';
import { Dialog, Icon } from '../primitives.js';
import type { MuxBotTemplateId } from '../../muxbot/contracts.js';
import type { MuxBotState } from './state.js';
import {
  BUILT_IN_TRADING_POLICY,
  BUILT_IN_TRADING_STATUS_LABEL,
} from '../../shared/built-in-trading-policy.js';

export function templatePresentation(templateId: MuxBotTemplateId): { readonly label: string; readonly description: string } {
  switch (templateId) {
    case 'blank':
      return { label: 'Custom Studio — Management only, no staffed bots', description: 'Starts with Management and no staffed bots. Add a work office and staff to build a custom team.' };
    case 'trading':
      return { label: 'Trading Studio', description: 'Trading assignments depend on connected provider readiness.' };
    case 'coding':
      return { label: 'Coding Team — Management + Work office', description: 'Starts unstaffed. Add bots to the work office before running tasks.' };
  }
}

export function ProjectNav({
  state,
  onNew,
  readOnly = false,
}: {
  readonly state: MuxBotState;
  readonly onNew: () => void;
  /** R2-02: during Replay the rail is a read-only surface — project
   * selection persists (a mutation) and project creation is a mutation, so
   * both controls leave the mounted tree. */
  readonly readOnly?: boolean;
}): JSX.Element {
  const list = state.list;
  return (
    <nav className="mb-nav" aria-label="MuxBot projects">
      <div className="mb-nav-head">
        <span className="mb-nav-title">Projects</span>
        {!readOnly ? (
          <button
            type="button"
            className="mb-nav-add"
            data-trigger-key="mb-new-project"
            aria-label="New project"
            title="New project"
            onClick={onNew}
          >
            <Icon name="plus" size={14} />
          </button>
        ) : null}
      </div>
      {!list || list.projects.length === 0 ? (
        <p className="mb-nav-empty muted small">No projects yet.</p>
      ) : null}
      <ul className="mb-nav-list">
        {(list?.projects ?? []).map((p) => {
          const active = p.id === list?.selectedProjectId;
          return (
            <li key={p.id}>
              <button
                type="button"
                className={`mb-nav-item${active ? ' active' : ''}`}
                aria-current={active ? 'page' : undefined}
                title={readOnly ? `${p.name} — exit Replay to switch projects` : p.name}
                disabled={readOnly && !active}
                onClick={() =>
                  !readOnly && !active && void state.call((api) => api.selectProject(p.id))
                }
              >
                <span className="mb-nav-name">{p.name}</span>
                <span className="mb-nav-meta muted">
                  {p.officeCount} office{p.officeCount === 1 ? '' : 's'} · {p.botCount} bot{p.botCount === 1 ? '' : 's'}
                  {p.activeJobs ? ` · ${p.activeJobs} active` : ''}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function NewProjectDialog({
  state,
  onCreated,
  onClose,
}: {
  readonly state: MuxBotState;
  readonly onCreated: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const [name, setName] = React.useState('');
  const [templateId, setTemplateId] = React.useState<'coding' | 'blank'>('coding');
  const [busy, setBusy] = React.useState(false);
  const template = templatePresentation(templateId);

  const create = () => {
    const trimmed = name.trim();
    if (!trimmed || busy || (templateId !== 'coding' && templateId !== 'blank')) return;
    setBusy(true);
    void state
      .call((api) =>
        api.createProject({ requestId: `ui-${Date.now().toString(36)}`, name: trimmed, templateId }),
      )
      .then((r) => {
        setBusy(false);
        if (r) {
          onCreated();
          onClose();
        }
      });
  };

  return (
    <Dialog title="New project" triggerKey="mb-new-project" onCancel={onClose}>
      <div className="mb-form mb-newproject">
        <label className="mb-field">
          <span className="mb-field-label">Name</span>
          <input
            className="mb-input"
            value={name}
            maxLength={80}
            placeholder="e.g. Launch Team"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                create();
              }
            }}
          />
        </label>
        <label className="mb-field">
          <span className="mb-field-label">Template</span>
          <select
            className="mb-select"
            value={templateId}
            aria-label="Project template"
            onChange={(e) => {
              const next = e.target.value;
              if (next === 'coding' || next === 'blank') setTemplateId(next);
            }}
          >
            <option value="coding">{templatePresentation('coding').label}</option>
            <option value="blank">{templatePresentation('blank').label}</option>
          </select>
          <span className="mb-field-note">{template.description}</span>
        </label>
        {!BUILT_IN_TRADING_POLICY.enabled ? (
          <div
            className="mb-template-card-disabled"
            role="group"
            aria-disabled="true"
            aria-label={`Trading — ${BUILT_IN_TRADING_STATUS_LABEL}`}
            data-template-id="trading"
            data-status={BUILT_IN_TRADING_STATUS_LABEL}
          >
            <div className="mb-template-card-disabled-head">
              <span className="mb-template-card-disabled-title">Trading</span>
              <span className="mb-template-card-disabled-badge">{BUILT_IN_TRADING_STATUS_LABEL}</span>
            </div>
            <span className="mb-template-card-disabled-note muted small">
              Built-in Trading Studio is temporarily unavailable while under development.
            </span>
          </div>
        ) : null}
        <div className="mb-row mb-newproject-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || !name.trim()} onClick={create}>
            Create
          </button>
        </div>
      </div>
    </Dialog>
  );
}
