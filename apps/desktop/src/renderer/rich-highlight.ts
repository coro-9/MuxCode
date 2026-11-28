import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import type { ThemedToken } from 'shiki/types';
const languages = {
  cpp: () => import('@shikijs/langs/cpp'),
  r: () => import('@shikijs/langs/r'),
  prolog: () => import('@shikijs/langs/prolog'),
  javascript: () => import('@shikijs/langs/javascript'),
  typescript: () => import('@shikijs/langs/typescript'),
  tsx: () => import('@shikijs/langs/tsx'),
  jsx: () => import('@shikijs/langs/jsx'),
  json: () => import('@shikijs/langs/json'),
  python: () => import('@shikijs/langs/python'),
  bash: () => import('@shikijs/langs/bash'),
  powershell: () => import('@shikijs/langs/powershell'),
  css: () => import('@shikijs/langs/css'),
  html: () => import('@shikijs/langs/html'),
  sql: () => import('@shikijs/langs/sql'),
  yaml: () => import('@shikijs/langs/yaml'),
  diff: () => import('@shikijs/langs/diff'),
};
const aliases: Record<string, string> = { c: 'cpp', h: 'cpp', pl: 'prolog', pro: 'prolog', js: 'javascript', ts: 'typescript', py: 'python', sh: 'bash', shell: 'bash', ps1: 'powershell', yml: 'yaml' };
const highlighter = createHighlighterCore({ engine: createJavaScriptRegexEngine({ forgiving: true }), themes: [import('@shikijs/themes/github-light'), import('@shikijs/themes/github-dark')], langs: [] });
const cache = new Map<string, Promise<ThemedToken[][]>>();
export function syntaxColor(color:string,theme:boolean|string):string{const dark=typeof theme==='boolean'?theme:theme==='dark'||theme==='hc-dark',background=dark?(theme==='dark'?'#111318':'#000000'):'#ffffff';if(!/^#[0-9a-f]{6}$/i.test(color))return dark?'#ffffff':'#000000';const rgb=(h:string)=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)),luminance=(v:number[])=>v.map(x=>{const c=x/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;}).reduce((n,c,i)=>n+c*[.2126,.7152,.0722][i],0),base=rgb(color),bg=luminance(rgb(background)),minimum=typeof theme==='string'&&theme.startsWith('hc-')?7:4.5;let adjusted=base;for(let step=0;step<=40;step++){const l=luminance(adjusted);if((Math.max(l,bg)+.05)/(Math.min(l,bg)+.05)>=minimum)break;adjusted=base.map(c=>Math.round(c+(dark?255-c:-c)*step/40));}return '#'+adjusted.map(c=>c.toString(16).padStart(2,'0')).join('');}
export function highlightCode(source: string, language: string, theme: boolean | string): Promise<ThemedToken[][]> {
  const dark=typeof theme==='boolean'?theme:theme==='dark'||theme==='hc-dark';
  const lang = aliases[language.toLowerCase()] ?? language.toLowerCase();
  const loader = languages[lang as keyof typeof languages];
  if (!loader) return Promise.resolve([]);
  const key = `${theme}:${lang}:${source}`;
  const existing = cache.get(key); if (existing) return existing;
  const result = highlighter.then(async h => {
    if (!h.getLoadedLanguages().includes(lang)) await h.loadLanguage(await loader());
    return h.codeToTokens(source, { lang, theme: dark ? 'github-dark' : 'github-light' }).tokens.map(line=>line.map(t=>({...t,color:syntaxColor(t.color??(dark?'#ffffff':'#000000'),theme)})));
  });
  cache.set(key, result); if (cache.size > 32) cache.delete(cache.keys().next().value!);
  return result;
}
