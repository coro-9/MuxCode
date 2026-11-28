/** SDK 1.0.13 auth.getStatus.host is a URL, as is native 1.0.83
 * authGetHostUrl. Keep legacy bare github.com compatible without admitting
 * a custom enterprise host, credentials or a route override. */
export function officialCopilotHost(value:unknown):boolean{
  if(value===undefined||value===null||value==='github.com')return true;
  if(typeof value!=='string'||!/^https:\/\/[^/]/i.test(value)||/[\\\s\u0000-\u0020\u007f%?#]/.test(value)||/(?:^|\/)\.{1,2}(?:\/|$)/.test(value))return false;
  try{const url=new URL(value);return url.protocol==='https:'&&url.hostname==='github.com'&&!url.username&&!url.password&&!url.port&&!url.search&&!url.hash&&url.pathname==='/';}catch{return false;}
}

/** Only exact provider statements establish access/policy failure. A bare 403,
 * plan name, empty catalog or opaque error is not entitlement evidence. */
export function copilotCatalogFaultCode(error:unknown):string{
  if(!error||typeof error!=='object')return 'transport';
  const e=error as {message?:unknown;data?:{message?:unknown}};
  const messages=[e.message,e.data?.message];
  if(messages.includes('You are not licensed to use Copilot.'))return 'copilot-access-unavailable';
  if(messages.includes('You are not authorized to use this Copilot feature, it requires an enterprise or organization policy to be enabled.'))return 'copilot-policy-blocked';
  return 'transport';
}

/**
 * Preserve only explicit missing/expired-session meaning, never upstream
 * text. The installed GitHub resume failure showed the dead-session error
 * can also surface on the post-resume verification calls, so the same
 * explicit vocabulary is recognized there (the resume-path check in
 * copilot.ts uses the wider isUnresumableError; this stays anchored).
 */
export function copilotResumeFaultCode(error: unknown): 'session-unresumable' | 'transport' {
  if (!error || typeof error !== 'object') return 'transport';
  const value = error as {message?: unknown; data?: {message?: unknown}};
  const explicitSessionFailure = /^(?:session (?:not found|expired|does not exist|no longer valid|no longer exists|closed|unavailable|not active)|unknown session|no such session|no active session)(?::\s*[a-z0-9_-]{1,256})?\.?$/i;
  return [value.message, value.data?.message].some(message =>
    typeof message === 'string' && message.length <= 320 && explicitSessionFailure.test(message.trim()),
  ) ? 'session-unresumable' : 'transport';
}
