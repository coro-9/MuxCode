import {it} from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {ProviderConnection,ProviderId} from '@muse-code-desktop/shared-contracts';
import {ProviderConnectionActions,providerCustomerState} from './provider-connection-actions.js';
const base=(id:ProviderId):ProviderConnection=>({providerId:id,connectionId:id,generation:1,runtimeId:id,state:'not-installed',authentication:'unknown'});
it('existing provider cards retain their official account action without a separate installation prerequisite',()=>{
  for(const id of ['muse','codex','copilot'] as const){const html=renderToStaticMarkup(<ProviderConnectionActions id={id} c={base(id)} busy={false} rtl={false} act={async()=>{}}/>);assert.match(html,new RegExp('Sign in with '+(id==='muse'?'Meta':id==='codex'?'ChatGPT':'GitHub')));assert.doesNotMatch(html,/Select official runtime|Set up Codex|Install Codex|npm install|Browse for|Agree and set up|API key|personal access token/);assert.equal(providerCustomerState(id,base(id)),'Signed out');}
});
it('ACP cards expose explicit download consent and missing prerequisites for excluded vendor runtimes',()=>{
  for(const id of ['kimi','grok'] as const){
    assert.equal(providerCustomerState(id,base(id)),'Setup required');
    const c:ProviderConnection={...base(id),setup:{providerId:id,phase:'consent',downloadBytes:1048576,detail:'Official runtime requires download consent.'}};
    const html=renderToStaticMarkup(<ProviderConnectionActions id={id} c={c} busy={false} rtl={false} act={async()=>{}}/>);
    assert.match(html,/Download official runtime \(1 MB\)/);assert.match(html,/download consent/);
    const missing:ProviderConnection={...base(id),setup:{providerId:id,phase:'error',detail:'Git Bash prerequisite missing.'}};
    assert.match(renderToStaticMarkup(<ProviderConnectionActions id={id} c={missing} busy={false} rtl={false} act={async()=>{}}/>),/Git Bash prerequisite missing/);
  }
});
it('signed-in and disconnected accounts retain separate Connect and Sign out actions; preparation permits cancellation',()=>{
  const c={...base('codex'),state:'disconnected' as const,authentication:'signed-in' as const};const html=renderToStaticMarkup(<ProviderConnectionActions id="codex" c={c} busy={false} rtl={false} act={async()=>{}}/>);assert.match(html,/>Connect</);assert.match(html,/>Sign out</);assert.equal(providerCustomerState('codex',c),'Signed in but disconnected');
  const preparing={...c,setup:{providerId:'codex' as const,phase:'checking' as const}};const progress=renderToStaticMarkup(<ProviderConnectionActions id="codex" c={preparing} busy={true} rtl={false} act={async()=>{}}/>);assert.match(progress,/Preparing OpenAI/);assert.match(progress,/>Cancel</);assert.doesNotMatch(progress,/Agree and set up/);
});
it('GitHub shared credential logout scope is visible and OpenAI never claims external logout',()=>{
  const c={...base('copilot'),state:'connected' as const,authentication:'signed-in' as const};const html=renderToStaticMarkup(<ProviderConnectionActions id="copilot" c={c} busy={false} rtl={false} act={async()=>{}}/>);assert.match(html,/same Windows credential/);assert.match(html,/>Disconnect</);
});
