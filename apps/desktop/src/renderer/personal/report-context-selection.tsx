import * as React from 'react';
import type { StudioReportContext, StudioReportContextRef } from '../../personal/notices.js';

export interface ReportContextSelection {
  readonly context: StudioReportContext | null;
  readonly keepDiscussing: boolean;
}

export const EMPTY_REPORT_CONTEXT_SELECTION: ReportContextSelection = {
  context: null,
  keepDiscussing: false,
};

function storageKey(botId: string): string {
  return `mux-personal-report-selection-v1:${botId}`;
}

export function restoreReportContextSelection(botId: string): ReportContextSelection {
  if (typeof window === 'undefined') return EMPTY_REPORT_CONTEXT_SELECTION;
  try {
    const raw = window.sessionStorage.getItem(storageKey(botId));
    if (raw === null) return EMPTY_REPORT_CONTEXT_SELECTION;
    const value = JSON.parse(raw) as { context?: Partial<StudioReportContext>; keepDiscussing?: unknown };
    const context = value.context;
    const ref = context?.ref;
    if (!context || typeof context.title !== 'string' || typeof context.truncated !== 'boolean' || typeof context.sourceAt !== 'string' || !ref ||
        !['messageId', 'projectId', 'officeId', 'jobId', 'reportVersion', 'routeId', 'sourceHash'].every(key => typeof ref[key as keyof typeof ref] === 'string')) {
      return EMPTY_REPORT_CONTEXT_SELECTION;
    }
    // The source excerpt is intentionally omitted from session storage. The
    // host revalidates this reference and obtains current report data at Send.
    return {
      context: { ref: ref as StudioReportContext['ref'], title: context.title, text: '', truncated: context.truncated, sourceAt: context.sourceAt },
      keepDiscussing: value.keepDiscussing === true,
    };
  } catch {
    return EMPTY_REPORT_CONTEXT_SELECTION;
  }
}

export function persistReportContextSelection(botId: string, selection: ReportContextSelection): void {
  if (typeof window === 'undefined') return;
  try {
    if (selection.context === null) {
      window.sessionStorage.removeItem(storageKey(botId));
      return;
    }
    const { ref, title, truncated, sourceAt } = selection.context;
    window.sessionStorage.setItem(storageKey(botId), JSON.stringify({ context: { ref, title, truncated, sourceAt }, keepDiscussing: selection.keepDiscussing }));
  } catch { /* Session storage can be unavailable; in-memory selection still works. */ }
}

/** Consume a one-shot selection only when the send layer captured that source. */
export function afterReportContextAdmission(
  current: ReportContextSelection,
  captured: StudioReportContext | null,
  admitted: boolean,
): ReportContextSelection {
  if (!admitted || captured === null || current.keepDiscussing || current.context?.ref !== captured.ref) return current;
  return { ...current, context: null };
}

/** A retry is always bound to its original pending source, never composer state. */
export function reportContextForRetry(ref: StudioReportContextRef | undefined): StudioReportContextRef | undefined {
  return ref;
}

export function ReportContextControls({
  context,
  keepDiscussing,
  onKeepDiscussingChange,
  onClear,
}: {
  readonly context: StudioReportContext;
  readonly keepDiscussing: boolean;
  readonly onKeepDiscussingChange: (enabled: boolean) => void;
  readonly onClear: () => void;
}): JSX.Element {
  return (
    <div className={keepDiscussing ? 'pm-report-context pm-report-context-persistent' : 'pm-report-context'} role="status" aria-label="Studio report context">
      <strong>{keepDiscussing ? `Discussing: ${context.title}` : `Selected report: ${context.title}`}</strong>
      <span className="muted small">
        {keepDiscussing ? 'Included with each message until cleared.' : 'This report is attached to your next message only.'}
        {context.truncated ? ' Source excerpt is bounded.' : ''}
      </span>
      <label className="pm-report-context-toggle">
        <input type="checkbox" checked={keepDiscussing} onChange={event => onKeepDiscussingChange(event.currentTarget.checked)} />
        <span>Keep discussing this report</span>
      </label>
      <button className="btn" type="button" onClick={onClear}>Clear</button>
    </div>
  );
}
