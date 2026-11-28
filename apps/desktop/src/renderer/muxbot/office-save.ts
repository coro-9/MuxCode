import * as React from 'react';
import type {MuxBotDetail, MuxBotOffice} from '../../muxbot/contracts.js';

type Values = Pick<MuxBotOffice, 'name' | 'description'>;
type Save = (revision: number, values: Values) => Promise<MuxBotDetail | null>;
type Snapshot = Values & {saving: boolean; stale: boolean; error: string | null; latest: Values};
type Flight = {revision: number; values: Values};

// Office-only sessions survive inspector remounts. A returning A inspector must
// share A's in-flight ref; a new component-local ref would admit a second save.
class OfficeDraft {
  private base: MuxBotOffice;
  private latest: MuxBotOffice;
  private values: Values;
  private readonly saving: React.MutableRefObject<Flight | null> = {current: null};
  private queued = false;
  private error: string | null = null;
  private snapshot: Snapshot;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly projectId: string, office: MuxBotOffice) {
    this.base = this.latest = office;
    this.values = {name: office.name, description: office.description};
    this.snapshot = {...this.values, saving: false, stale: false, error: null, latest: office};
  }
  private dirty = () => this.values.name !== this.base.name || this.values.description !== this.base.description;
  private stale = () => this.latest.revision > this.base.revision;
  disposable = () => !this.listeners.size && !this.saving.current && !this.dirty();
  subscribe = (listener: () => void) => {this.listeners.add(listener); return () => {this.listeners.delete(listener);};};
  getSnapshot = () => this.snapshot;
  private publish() {
    this.snapshot = {...this.values, saving: !!this.saving.current, stale: this.stale(), error: this.error, latest: this.latest};
    for (const listener of this.listeners) listener();
  }
  private reconcile() {
    if (!this.saving.current && this.stale() && !this.dirty()) {
      this.base = this.latest;
      this.values = {name: this.base.name, description: this.base.description};
    }
  }
  observe(office: MuxBotOffice) {
    // Refreshes can lag an accepted response. Never roll its revision back.
    if (office.revision <= this.latest.revision) return;
    this.latest = office;
    this.reconcile();
    this.publish();
  }
  edit = (field: keyof Values, value: string) => {
    this.values = {...this.values, [field]: value};
    this.error = null;
    this.publish();
  };
  rebase = () => {
    if (this.saving.current || !this.stale()) return;
    // Explicit user reconciliation retains edited fields and adopts remote
    // values for untouched fields. It does not write anything to the host.
    this.values = {
      name: this.values.name === this.base.name ? this.latest.name : this.values.name,
      description: this.values.description === this.base.description ? this.latest.description : this.values.description,
    };
    this.base = this.latest;
    this.error = null;
    this.publish();
  };
  save = (send: Save) => {
    const pending = this.saving.current;
    if (pending) {
      if (this.values.name !== pending.values.name || this.values.description !== pending.values.description) this.queued = true;
      return;
    }
    if (this.stale() || !this.dirty()) return;
    const flight = {revision: this.base.revision, values: {...this.values}};
    // Synchronous admission precedes React notification, IPC and any await.
    this.saving.current = flight;
    this.queued = false;
    this.error = null;
    this.publish();
    const submitted = {name: flight.values.name.trim() || this.base.name, description: flight.values.description};
    void this.complete(flight, submitted, send);
  };
  private async complete(flight: Flight, submitted: Values, send: Save) {
    let accepted = false;
    try {
      const result = await send(flight.revision, submitted);
      const saved = result?.project.id === this.projectId ? result.offices.find(o => o.id === this.base.id) : undefined;
      if (!saved || !Number.isSafeInteger(saved.revision) || saved.revision <= flight.revision) {
        this.error = 'Office edits were not accepted. Your draft is retained; blur a field to retry.';
      } else {
        // Only acknowledge fields that still equal their submitted draft.
        // Newer, even unblurred, edits remain in this office's session.
        this.values = {
          name: this.values.name === flight.values.name ? saved.name : this.values.name,
          description: this.values.description === flight.values.description ? saved.description : this.values.description,
        };
        this.base = saved;
        if (saved.revision > this.latest.revision) this.latest = saved;
        accepted = true;
      }
    } catch {
      this.error = 'Office edits were not saved. Your draft is retained; blur a field to retry.';
    } finally {
      this.saving.current = null;
      const queued = this.queued;
      this.queued = false;
      this.reconcile();
      this.publish();
      // A blur during the request expresses save intent. Serialize it against
      // the acknowledged revision, but never retry a rejection automatically.
      if (accepted && queued) this.save(send);
    }
  }
}

const drafts = new Map<string, OfficeDraft>();
function draftFor(projectId: string, office: MuxBotOffice) {
  const key = JSON.stringify([projectId, office.id]);
  let draft = drafts.get(key);
  if (!draft) {
    // Bound idle history without evicting unsaved or pending drafts.
    for (const [oldKey, value] of drafts) {
      if (drafts.size < 64) break;
      if (value.disposable()) drafts.delete(oldKey);
    }
    draft = new OfficeDraft(projectId, office);
    drafts.set(key, draft);
  }
  return draft;
}

export function useOfficeSave(projectId: string, office: MuxBotOffice, send: Save) {
  const draft = React.useMemo(() => draftFor(projectId, office), [projectId, office.id]);
  const snapshot = React.useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  React.useLayoutEffect(() => {draft.observe(office);}, [draft, office]);
  return {
    ...snapshot,
    setName: (value: string) => draft.edit('name', value),
    setDescription: (value: string) => draft.edit('description', value),
    save: () => {draft.observe(office); draft.save(send);},
    rebase: () => {draft.observe(office); draft.rebase();},
  };
}
