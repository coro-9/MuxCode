import {ProviderFault} from './core.js';

export const CODEX_SUBSCRIPTION_ROUTING_ERROR='MuxCode requires the official OpenAI subscription endpoint. Custom provider routing is not supported.';
const absent=(value:unknown):boolean=>value===null||value===undefined;
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);

/** rust-v0.153.4 core config default, not the model transport's /codex route.
 * Backend clients trim trailing slashes before appending their request routes. */
export function officialCodexChatgptBase(value:unknown):boolean{
  if(typeof value!=='string'||!/^https:\/\/[^/]/i.test(value)||/[\\\s\u0000-\u0020\u007f%?#]/.test(value)||/(?:^|\/)\.{1,2}(?:\/|$)/.test(value))return false;
  try{
    const url=new URL(value);
    return url.protocol==='https:'&&url.hostname==='chatgpt.com'&&!url.username&&!url.password&&!url.search&&!url.hash&&(!url.port||url.port==='443')&&(url.pathname==='/backend-api'||url.pathname==='/backend-api/');
  }catch{return false;}
}

/** The production caller may permit omitted defaults only after its bundled
 * factory verified provenance and initialize verified 0.153.4/private home. */
export function assertOfficialCodexRouting(config:unknown,verifiedBundledDefaults=false):void{
  if(!object(config))throw new ProviderFault('auth-mode-rejected',CODEX_SUBSCRIPTION_ROUTING_ERROR);
  const providers=config.model_providers,openai=object(providers)?providers.openai:undefined;
  if(
    !(config.model_provider==='openai'||absent(config.model_provider)&&verifiedBundledDefaults)||
    // This override replaces the model transport even with ChatGPT auth. Keep
    // the official auth-mode-selected transport; api.openai.com is not a BYOK escape.
    !absent(config.openai_base_url)||
    !(absent(config.chatgpt_base_url)?verifiedBundledDefaults:officialCodexChatgptBase(config.chatgpt_base_url))||
    (!absent(providers)&&!object(providers))||
    (!absent(openai)&&(!object(openai)||Object.keys(openai).length!==0))
  )throw new ProviderFault('auth-mode-rejected',CODEX_SUBSCRIPTION_ROUTING_ERROR);
}
