// Bounded developer-tool discovery for the private Codex child PATH.
//
// The private child environment deliberately never inherits the operator's
// PATH wholesale ("No global gh/provider/npm fallback"), but stripping it to
// bare Windows system directories also made ordinary installed runtimes
// (Python, Node, Git) unreachable for normal coding turns. This module
// restores exactly the bounded set an ordinary coding turn needs: each tool
// is resolved to an absolute existing executable through the deterministic
// Eco existing-runtime resolver (ME-02 — operator override, PATH hits,
// declared install roots, WindowsApps-alias and bootstrapper rejection,
// --version probe) and only the containing directory is exposed. A tool
// that does not resolve stays unavailable; nothing is downloaded,
// installed, guessed, or resolved from an arbitrary name list.

import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {resolveTestRunnerExe} from '../muxboost/eco-executor.js';

/** Ordinary dev tools a coding runtime may need. npm/npx arrive with the
 * resolved Node directory; there is no arbitrary name list. */
export const TRUSTED_DEV_TOOLS=['python','node','git'] as const;

/** Directories containing verified existing dev-tool executables. */
export function trustedToolDirs(tools:readonly string[]=TRUSTED_DEV_TOOLS,resolve:(tool:string)=>string=resolveTestRunnerExe):string[]{
  const dirs:string[]=[];
  for(const tool of tools){
    try{const dir=dirname(resolve(tool));if(!dirs.includes(dir))dirs.push(dir);}catch{/* tool genuinely absent stays unavailable */}
  }
  return dirs;
}

/** The engine artifact's own helper dir (bundled rg), inside the
 * hash-verified engine root — never a PATH lookup. */
export function bundledToolDirs(enginePath:string):string[]{
  const dir=join(dirname(dirname(enginePath)),'codex-path');
  try{if(existsSync(dir))return[dir];}catch{}
  return[];
}

/** The complete bounded extra-PATH list for the private Codex child. */
export function codexTrustedPathDirs(enginePath:string,resolve:(tool:string)=>string=resolveTestRunnerExe):string[]{
  return[...bundledToolDirs(enginePath),...trustedToolDirs(TRUSTED_DEV_TOOLS,resolve)];
}
