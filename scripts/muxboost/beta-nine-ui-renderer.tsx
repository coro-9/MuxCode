import * as React from 'react';
import {createRoot} from 'react-dom/client';
import {Shell} from '../../apps/desktop/src/renderer/shell.js';
import {en} from '../../apps/desktop/src/renderer/locales/en.js';
import {defaultPreferences} from '@muse-code-desktop/domain/preferences';
const bridge=(window as any).reviewFixture;
const api=new Proxy({onEvent:bridge.onEvent},{get:(target:any,key:string)=>key in target?target[key]:(...args:any[])=>bridge.call(key,...args)});
const getApi=()=>api;
async function mount(){const initial=await bridge.call('boot');createRoot(document.getElementById('root')!).render(<Shell api={getApi} t={en} dir="ltr" prefs={{...defaultPreferences(),...initial.prefs}} savePrefs={patch=>bridge.call('savePrefs',patch)} initialSnap={initial.snap} initialProjectId={initial.projectId} initialConversationId={initial.conversationId} runtime={null} auth={null} appVersion="0.1.0-beta.9-review" refreshStatus={async()=>{}} onSignOut={async()=>{throw Error('No auth actions in review fixture');}} onBounceToSignin={()=>{throw Error('No auth actions in review fixture');}}/>);}
void mount();
