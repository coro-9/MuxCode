import { copyUserText } from './user-clipboard.js';
import { en } from './locales/en.js';
import { ar } from './locales/ar.js';
import * as React from 'react';
import type {ProviderConnection,ProviderId} from '@muse-code-desktop/shared-contracts';
export type ConnectionAction='connect'|'device'|'cancel'|'disconnect'|'runtime'|'setup'|'consent'|'cancel-setup'|'signout';
const SHORT:Record<ProviderId,string>={muse:'Meta',codex:'OpenAI',copilot:'GitHub',kimi:'Moonshot',grok:'xAI'};
const ACCOUNT:Record<ProviderId,string>={muse:'Meta',codex:'ChatGPT',copilot:'GitHub',kimi:'Kimi',grok:'xAI'};
export function providerCustomerState(id:ProviderId,c:ProviderConnection,rtl=false):string{
  if(id==='muse'&&c.runtimeHealth==='starting')return 'Connecting to Muse…';
  if(id==='muse'&&c.state==='disconnected'&&c.authentication==='unknown')return 'Muse disconnected';
  if(id==='muse'&&c.state==='attention'&&!c.requiresSignIn)return rtl?'يلزم إعادة اتصال Muse':'Muse needs reconnecting';
  if(id==='muse'&&c.state==='connected'){
    if(c.runtimeHealth==='suspended')return rtl?'متاح · في وضع السكون':'Available · sleeping';
    if(c.runtimeHealth==='suspending')return rtl?'متاح · جارٍ الدخول في السكون':'Available · going to sleep';
    if(c.runtimeHealth==='waking')return rtl?'متاح · جارٍ استعادة الجلسات':'Available · restoring sessions';
    if(c.runtimeHealth==='failed')return rtl?'تم تسجيل الدخول · تعذرت الاستعادة':'Signed in · wake failed';
  }
  if((id==='kimi'||id==='grok')&&(c.setup?.phase==='consent'||c.state==='not-installed'))return rtl?'الإعداد مطلوب':'Setup required';
  if(c.restoring)return rtl?'جارٍ استعادة الاتصال…':'Restoring connection…';
  if(c.setup&&['checking','downloading','verifying','extracting','probing'].includes(c.setup.phase))return rtl?'جارٍ التحضير…':`Preparing ${SHORT[id]}…`;
  if(c.state==='connecting'&&id==='copilot'&&c.authentication==='signed-in')return rtl?'جارٍ إكمال اتصال GitHub…':'Finishing GitHub connection';
  if(c.state==='connecting')return rtl?'جارٍ تسجيل الدخول…':`Opening ${ACCOUNT[id]} sign-in…`;
  if(c.state==='connected'&&c.connectionIssue==='catalog-unavailable')return rtl?'متصل — الكتالوج غير متاح مؤقتًا':'Connected — catalog temporarily unavailable';
  if(c.state==='connected'&&c.connectionIssue==='auth-unavailable')return rtl?'متصل — تعذر تحديث حالة الحساب':'Connected — account status temporarily unavailable';
  if(c.state==='connected'&&!c.connectionIssue)return rtl?'متصل':'Connected';
  if(c.authentication==='signed-in'){
    if(c.connectionIssue==='access-unavailable')return rtl?'تم تسجيل الدخول — لا يتوفر وصول Copilot لهذا الحساب':'Signed in — Copilot access unavailable for this account';
    if(c.connectionIssue==='policy-blocked')return rtl?'تم تسجيل الدخول — سياسة المؤسسة تمنع Copilot':'Signed in — organization policy prevents Copilot';
    if(c.connectionIssue==='catalog-unavailable')return rtl?'تم تسجيل الدخول — كتالوج GitHub غير متاح مؤقتًا':'Signed in — GitHub catalog temporarily unavailable';
    return rtl?'تم تسجيل الدخول — غير متصل':'Signed in but disconnected';
  }
  if(c.setup?.phase==='error'||c.state==='error'||c.state==='unsupported'||c.state==='attention')return rtl?'الاتصال غير متاح':`${SHORT[id]} ${c.setup?.phase==='error'?'runtime':'connection'} unavailable`;
  return rtl?'تم تسجيل الخروج':'Signed out';
}
export function ProviderConnectionActions({id,c,busy,rtl,act}:{id:ProviderId;c:ProviderConnection;busy:boolean;rtl:boolean;act:(id:ProviderId,action:ConnectionAction)=>Promise<void>}):React.ReactElement{
  const [catalogCopy,setCatalogCopy]=React.useState<'idle'|'copied'|'error'>('idle');
  if(id==='muse'&&c.runtimeHealth==='starting')return <div className="row connection-account-actions"><span role="status">Connecting to Muse…</span><button onClick={()=>void act(id,'cancel')}>Cancel connection</button></div>;
  if(id==='muse'&&c.state==='disconnected'&&c.authentication==='unknown')return <div className="row connection-account-actions"><button disabled={busy} onClick={()=>void act(id,'connect')}>Reconnect</button></div>;
  const preparing=!!c.setup&&['checking','downloading','verifying','extracting','probing'].includes(c.setup.phase);
  if(c.restoring)return <p role="status" className="muted">{providerCustomerState(id,c,rtl)}</p>;
  const signedIn=c.authentication==='signed-in',retryLogout=c.authentication==='error'&&c.requiresSignIn===true;
  const museRecovery=id==='muse'&&c.state==='attention'&&!c.requiresSignIn;
  const failed=c.setup?.phase==='error'||c.state==='error'||c.state==='unsupported';
  const signIn=rtl?`تسجيل الدخول باستخدام ${ACCOUNT[id]}`:`Sign in with ${ACCOUNT[id]}`;
  return <>
    {c.catalogDiagnostics && <details className="catalog-diagnostics"><summary>{rtl?'تشخيص كتالوج النماذج':'Model catalog diagnostics'}</summary><p className="muted small">Official catalog: {c.catalogDiagnostics.rows.length} entries · Picker catalog: {c.catalogDiagnostics.normalizedModelIds.length} models</p><ul>{c.catalogDiagnostics.rows.map(row=><li key={row.index}>{row.name??'Invalid entry'}{row.id?' ('+row.id+')':''} · {row.decision}</li>)}</ul><button onClick={() => void copyUserText(JSON.stringify(c.catalogDiagnostics,null,2)).then(()=>setCatalogCopy('copied'),()=>setCatalogCopy('error'))}>{rtl?'نسخ تشخيص الكتالوج':'Copy catalog diagnostics'}</button>{catalogCopy!=='idle'&&<p role="status">{catalogCopy==='copied'?(rtl?ar:en).copiedMessage:(rtl?ar:en).clipboardUnavailable}</p>}</details>}
    {(id==='kimi'||id==='grok')&&c.setup?.phase==='consent'&&<p>{c.setup.detail}<button disabled={busy} onClick={()=>void act(id,'consent')}>Download official runtime ({Math.ceil((c.setup.downloadBytes??0)/1024/1024)} MB)</button></p>}
    {(id==='kimi'||id==='grok')&&c.state==='not-installed'&&c.setup?.phase!=='consent'&&<p role="status">{c.setup?.detail??c.detail}</p>}
    <div className="row connection-account-actions">
      {museRecovery?<button disabled={busy} onClick={()=>void act(id,'connect')}>{rtl?'إعادة الاتصال':'Reconnect'}</button>:preparing?<><span role="status">{providerCustomerState(id,c,rtl)}</span><progress aria-label={rtl?'التقدم':'Preparation progress'}/><button onClick={()=>void act(id,'cancel')}>{rtl?'إلغاء':'Cancel'}</button></>:c.state==='connecting'?<button onClick={()=>void act(id,'cancel')}>{rtl?'إلغاء تسجيل الدخول':'Cancel sign-in'}</button>:signedIn?<><button disabled={busy} onClick={()=>void act(id,c.state==='connected'?'disconnect':'connect')}>{c.state==='connected'?(rtl?'قطع الاتصال':'Disconnect'):c.connectionIssue?(rtl?'إعادة المحاولة':'Retry'):(rtl?'اتصال':'Connect')}</button><button disabled={busy} onClick={()=>void act(id,'signout')}>{rtl?'تسجيل الخروج':'Sign out'}</button></>:retryLogout?<><button disabled={busy} onClick={()=>void act(id,'signout')}>{rtl?'إعادة تسجيل الخروج':'Retry sign out'}</button><button disabled={busy} onClick={()=>void act(id,'connect')}>{signIn}</button></>:<button disabled={busy} onClick={()=>void act(id,'connect')}>{failed?(rtl?'إعادة المحاولة':'Retry'):signIn}</button>}
    </div>
    {id==='copilot'&&signedIn&&<p className="muted small">{rtl?'تسجيل الخروج قد يؤثر على تطبيقات Copilot التي تستخدم بيانات اعتماد Windows نفسها. قطع الاتصال يحتفظ بها.':'Sign out may affect Copilot clients using the same Windows credential. Disconnect keeps it.'}</p>}
    {id!=='muse'&&<details className="provider-diagnostics"><summary>{rtl?'التشخيص المتقدم':'Advanced Diagnostics'}</summary><p>{SHORT[id]} engine · {c.version??c.setup?.version??'Pending verification'}</p><p>{c.runtimeHealth??'stopped'}</p>{c.setup?.destination&&<p className="muted small">{c.setup.destination}</p>}<p>{c.setup?.detail}</p><p>{c.detail}</p>{id==='codex'&&!signedIn&&!preparing&&c.state!=='connecting'&&<button disabled={busy} onClick={()=>void act(id,'device')}>{rtl?'استخدام رمز الجهاز':'Use device code'}</button>}</details>}
  </>;
}
