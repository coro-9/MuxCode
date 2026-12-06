/** No feed URLs, repository, notes markup, paths or trust material cross IPC. */
export type ManualInstallerState = {readonly state:'unavailable'|'current'} |
  {readonly state:'available'|'saving'|'saved'|'failed';readonly version:string};
export type AppUpdateState =
  | { readonly state: 'unconfigured' | 'disabled' | 'checking' | 'current' | 'blocked' | 'error' | 'downloading'; readonly reason: string }
  | { readonly state: 'verified-available'; readonly actionable: true; readonly offerId: string; readonly version: string; readonly issuer: string }
  | { readonly state: 'restart-awaiting-approval'; readonly restartId: string; readonly version: string };
export type AppUpdateAction = { readonly kind: 'download-install' | 'restart'; readonly token: string; readonly approved: true };
export interface AppUpdateSession { readonly lease: string; readonly state: AppUpdateState }
