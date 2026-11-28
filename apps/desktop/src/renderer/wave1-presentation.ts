/** Presentation only. Original receipt states and canonical authority remain intact. */
export type ReceiptDisplayState = 'passed' | 'failed' | 'skipped' | 'unresolved' | 'timeout' | 'not-run' | 'unknown';
export function receiptDisplayState(receipt: { state: string; exitCode?: number | null }): ReceiptDisplayState {
  switch (receipt.state) {
    case 'timeout': case 'timed-out': case 'timed_out': case 'TIMEOUT': return 'timeout';
    case 'not-run': case 'not_run': case 'NOT_RUN': return 'not-run';
    case 'unknown': case 'UNKNOWN': case 'outcome-unknown': return 'unknown';
    case 'skipped': return 'skipped';
    case 'failed': return 'failed';
    case 'completed': case 'done': case 'succeeded': return receipt.exitCode != null && receipt.exitCode !== 0 ? 'failed' : 'passed';
    case 'unresolved': case 'pending': case 'queued': case 'running': case 'waiting-approval': case 'cancelled': case 'interrupted': return 'unresolved';
    default: return 'unknown';
  }
}

/** Numbers keep their supplied precision; this layer invents no units or totals. */
export function scalarText(value: string | number | boolean | null | undefined): string {
  return value == null ? 'Unavailable' : String(value);
}

/** Numeric ordering must compare signed numbers, not their rendered strings. */
export function compareCells(a: string | number | boolean | null | undefined, b: string | number | boolean | null | undefined): number {
  if (a == null) return b == null ? 0 : 1;
  if (b == null) return -1;
  return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true });
}
