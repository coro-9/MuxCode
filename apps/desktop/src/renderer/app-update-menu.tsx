import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import type { AppUpdateAction, AppUpdateState, ManualInstallerState, PreloadApi } from '@muse-code-desktop/shared-contracts';
import type { en } from './locales/en.js';
import { Dialog } from './primitives.js';

const unavailable: AppUpdateState = { state: 'unconfigured', reason: 'trusted-release-not-configured' };
export function ManualDownloadButton({state,t,download}:{state:ManualInstallerState;t:typeof en;download:()=>void}):React.ReactElement|null {
  if(state.state==='unavailable'||state.state==='current'||!('version' in state)||!/^\d+\.\d+\.\d+$/.test(state.version))return null;
  if(state.state==='available')return <button className="manual-update-download" type="button" title={t.downloadUpdate+' · '+state.version} onClick={download}><AppUpdateGlyph/>{t.downloadUpdate}</button>;
  return <span className="manual-update-status" role="status">{state.state==='saving'?t.savingUpdate:state.state==='saved'?t.savedUpdate:t.failedUpdate}</span>;
}
export function ManualUpdateControl({t}:{t:typeof en}) {
  const [state,setState]=useState<ManualInstallerState>({state:'unavailable'});
  useEffect(()=>window.museCode?.observeManualInstaller?.(setState),[]);
  return <ManualDownloadButton t={t} state={state} download={()=>{void window.museCode?.downloadVerifiedInstaller?.().catch(()=>{});}}/>;
}
export function actionableUpdate(state: AppUpdateState | undefined): state is Extract<AppUpdateState, { state: 'verified-available' }> {
  return state?.state === 'verified-available' && state.actionable === true &&
    /^[0-9a-f-]{36}$/.test(state.offerId) && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(state.version) && /^[a-z0-9][a-z0-9.-]{0,127}$/.test(state.issuer);
}
export interface AppUpdatePresentation { readonly state: AppUpdateState; readonly action: (action: AppUpdateAction) => void }
/** Navigation owns only a display subscription. MAIN owns the automatic pass;
 * mounting, unmounting and status rendering cannot start or cancel updates. */
export function useAppUpdate(scope: string): AppUpdatePresentation {
  const [snapshot, setSnapshot] = useState<{ scope: string; state: AppUpdateState }>({ scope, state: unavailable });
  const scopeRef = useRef(scope); scopeRef.current = scope;
  useEffect(() => {
    const api: PreloadApi | undefined = typeof window === 'undefined' ? undefined : window.museCode;
    if (!api?.observeAppUpdate) return;
    let live = true;
    const setState = (state: AppUpdateState) => { if (live && scopeRef.current === scope) setSnapshot({ scope, state }); };
    setState(unavailable);
    const stop = api.observeAppUpdate(setState);
    return () => { live = false; stop(); };
  }, [scope]);
  return { state: snapshot.scope === scope ? snapshot.state : unavailable, action: () => {} };
}
export function AppUpdateDialog({ update, close }: { update: AppUpdatePresentation; close: () => void }): React.ReactElement | null {
  const s = update.state;
  if (!actionableUpdate(s) && s.state !== 'downloading' && s.state !== 'restart-awaiting-approval') return null;
  return <Dialog key={s.state} title="MuxCode update" triggerKey={actionableUpdate(s) ? 'app-update' : 'menu-help'} onCancel={close}>
    {actionableUpdate(s) && <><p>Version {s.version} is authenticated by {s.issuer}.</p><p>Download and prepare this update only if you choose to continue. Restart requires a separate approval.</p></>}
    {s.state === 'downloading' && <p role="status">Downloading and verifying the approved update…</p>}
    {s.state === 'restart-awaiting-approval' && <p>Version {s.version} is prepared. Restart only when your work is saved.</p>}
    <div className="dialog-actions">
      <button className="btn" onClick={close}>{s.state === 'restart-awaiting-approval' ? 'Later' : 'Close'}</button>
      {actionableUpdate(s) && <button className="btn" onClick={() => update.action({ kind: 'download-install', token: s.offerId, approved: true })}>Download &amp; Install</button>}
      {s.state === 'restart-awaiting-approval' && <button className="btn" onClick={() => update.action({ kind: 'restart', token: s.restartId, approved: true })}>Restart now</button>}
    </div>
  </Dialog>;
}
export function AppUpdateGlyph(): React.ReactElement {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" /></svg>;
}
