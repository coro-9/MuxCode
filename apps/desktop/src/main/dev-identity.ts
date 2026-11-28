declare const __MUXCODE_INTERNAL_DEV_BUILD__: boolean;
declare const __MUXCODE_APP_VERSION__: string;
/** Only the offline DEV compiler sets this. No environment/account setting unlocks it. */
export const INTERNAL_DEV_BUILD = typeof __MUXCODE_INTERNAL_DEV_BUILD__ !== 'undefined' && __MUXCODE_INTERNAL_DEV_BUILD__;
const compiledVersion=typeof __MUXCODE_APP_VERSION__==='string'?__MUXCODE_APP_VERSION__:undefined;
/** Unpackaged Electron's app.getVersion() names Electron, not MuxCode. */
export function desktopAppVersion(runtimeVersion:string,isPackaged:boolean,internalDev=INTERNAL_DEV_BUILD,packageVersion=compiledVersion):string {
  return internalDev&&!isPackaged&&packageVersion?packageVersion:runtimeVersion;
}

export function devWindowTitle(appPath: string, isPackaged: boolean, internalDev = INTERNAL_DEV_BUILD): string {
  return internalDev && !isPackaged ? `MuxCode DEV — ${appPath}` : 'MuxCode';
}
