export interface QuitSnapshot { known: boolean; work: { running: boolean; approvalPending: boolean; pendingSend: boolean } }
/** Unknown or failed state reads must never be interpreted as proof of idle. */
export function quitNeedsConfirmation(read: (() => QuitSnapshot) | null): boolean {
  try { const snapshot = read?.(); return !snapshot?.known || snapshot.work.running || snapshot.work.approvalPending || snapshot.work.pendingSend; }
  catch { return true; }
}
