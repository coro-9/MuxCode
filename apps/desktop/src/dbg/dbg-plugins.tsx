import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PluginDetail } from '../renderer/plugins.js';
import { en } from '../renderer/locales/en.js';
const s = { id:'gitlab', name:'GitLab', category:'code', kind:'cloud', status:'deferred', clientIdConfigured:false, hasToken:false, registrationUrl:'x', setupSteps:['a'], writeTools:[], localTools:[], oauth:true, provider:'GitLab', authMethod:'device', connect:{state:'idle'} } as any;
const noop = () => undefined;
const html = renderToStaticMarkup(h(PluginDetail, { t: en, state: s, act: noop, onConfigure: noop, onStoreToken: noop, onForget: noop, onOpenExternal: noop, onConnectStart: async()=>({}), onConnectOpen: async()=>({}), onConnectCancel: async()=>({}) }));
console.log(html);
