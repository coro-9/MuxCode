import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppMenuBar, APP_MENU_LAYOUT, type CommandRegistry } from './app-menus.js';
import { actionableUpdate, ManualDownloadButton } from './app-update-menu.js';
import { ar } from './locales/ar.js';
import { en } from './locales/en.js';
const registry = Object.fromEntries(APP_MENU_LAYOUT.flatMap(m => m.items).filter(id => id !== '-' && id !== 'recent-list').map(id => [id,{ id,label:id,enabled:true,run(){} }])) as CommandRegistry;
const render = (state: any) => renderToStaticMarkup(createElement(AppMenuBar,{ t:en,registry,recents:[],onOpenRecent(){}, update:{state,action(){}} }));
test('the manual control labels the verified download in both languages and is hidden when current or unavailable',()=>{
  for(const t of [en,ar]){
    const button=(state: React.ComponentProps<typeof ManualDownloadButton>['state'])=>
      renderToStaticMarkup(createElement(ManualDownloadButton,{state,t,download(){}}));
    assert.equal(button({state:'current'}),'');
    assert.equal(button({state:'unavailable'}),'');
    const markup=button({state:'available',version:'1.0.5'});
    assert.ok(markup.includes(t.downloadUpdate)&&markup.includes('1.0.5')&&markup.startsWith('<button'));
    assert.ok(!markup.includes('href='));
  }
});
for (const state of ['unconfigured','disabled','checking','current','blocked','error','downloading','restart-awaiting-approval','unknown']) test(state + ' has exactly baseline menu markup; no gap/control', () => {
  const html = render({state,reason:'test'}); assert.equal(html,render({state:'unconfigured',reason:'test'})); assert.equal(html.includes('app-update-button'),false); assert.equal(html.includes('<svg'),false);
});
test('verified actionable state adds exactly one tiny local SVG immediately beside Help', () => {
  const html = render({state:'verified-available',actionable:true,offerId:'11111111-1111-1111-1111-111111111111',version:'1.0.1',issuer:'test.publisher'});
  assert.equal((html.match(/<svg/g) ?? []).length,1); assert.match(html,/Help<\/button><button[^>]+data-menu="update"/); assert.match(html,/width="14" height="14"/); assert.ok(!html.includes('href='));
});
test('missing capability, unsafe labels and stale identity hide control', () => {
  const good = {state:'verified-available',actionable:true,offerId:'11111111-1111-1111-1111-111111111111',version:'1.0.1',issuer:'test.publisher'};
  for(const patch of [{actionable:false},{issuer:'<img src=x onerror=alert(1)>'},{version:'1.0.1-beta'},{offerId:''}]) { const s:any={...good,...patch}; assert.equal(actionableUpdate(s),false); assert.equal(render(s).includes('app-update-button'),false); }
});
