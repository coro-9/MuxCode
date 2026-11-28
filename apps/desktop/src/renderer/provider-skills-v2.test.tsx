import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {SkillState,nativeSkillsState} from './skill-catalog-state.js';
import {ProviderSkillsMenu} from './provider-skills-menu.js';
import {en} from './locales/en.js';
import type {PreloadApi} from '@muse-code-desktop/shared-contracts';

describe('MUX-05 V2 canonical Skills UI state',()=>{
  it('composer and Settings observe the same canonical toggles in both directions',async()=>{
    let enabled=false;const bridge={providerSkills:async()=>({enabled})}as unknown as PreloadApi;
    const composer=nativeSkillsState(bridge,'codex'),settings=nativeSkillsState(bridge,'codex');assert.equal(composer,settings);
    let composerChanges=0,settingsChanges=0;const a=composer.subscribe(()=>composerChanges++),b=settings.subscribe(()=>settingsChanges++);
    await composer.mutate('skill',async()=>{enabled=true;});assert.deepEqual(settings.snapshot().report,{enabled:true});
    await settings.mutate('skill',async()=>{enabled=false;});assert.deepEqual(composer.snapshot().report,{enabled:false});assert.ok(composerChanges>0&&settingsChanges>0);a();b();
    assert.notEqual(nativeSkillsState(bridge,'copilot'),composer);
  });
  it('a stale list cannot overwrite a later mutation or disconnected generation',async()=>{
    const resolves:((r:{enabled:boolean})=>void)[]=[];const state=new SkillState(()=>new Promise<{enabled:boolean}>(r=>resolves.push(r)));
    const old=state.refresh(),fresh=state.refresh();resolves[1]({enabled:false});await fresh;resolves[0]({enabled:true});await old;assert.equal(state.snapshot().report?.enabled,false);
    const pending=state.refresh();state.clear();resolves[2]({enabled:true});await pending;assert.equal(state.snapshot().report,null);
  });
  it('top-level provider hierarchy has only supplied usable providers and no flat Skills rows',()=>{
    const html=renderToStaticMarkup(<ProviderSkillsMenu t={en} providers={[{providerId:'copilot',name:'GitHub Copilot',modelLabel:null,canUse:false,skills:[],runtimeNote:null,busy:null,error:null}]} onToggle={()=>{}} onUse={()=>{}} onManage={()=>{}}/>);
    assert.ok(html.includes('data-skills-level="providers"'));assert.ok(html.includes('GitHub Copilot'));assert.ok(!html.includes('OpenAI Codex'));assert.ok(!html.includes('role="switch"'));
  });
  it('failed toggles remain visibly failed and disconnect releases pending mutation ownership',async()=>{
    const state=new SkillState(async()=>({enabled:false}));
    assert.equal(await state.mutate('skill',async()=>{throw Error('Official write failed');}),false);assert.equal(state.snapshot().error,'Official write failed');assert.equal(state.snapshot().report?.enabled,false);
    let finish!:()=>void;const pending=state.mutate('old',()=>new Promise<void>(r=>{finish=r;}));assert.equal(state.snapshot().busy,'old');state.bindScope('new-generation');assert.equal(state.snapshot().busy,null);
    assert.equal(await state.mutate('new',async()=>{}),true);finish();assert.equal(await pending,false);assert.equal(state.snapshot().busy,null);
  });
});
