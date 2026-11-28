import * as React from 'react';
import type {MessageAttachmentReceipt,MessageFileResult} from '@muse-code-desktop/shared-contracts';
import {Dialog,Icon} from './primitives.js';
import {PdfDocumentView} from './pdf-document-view.js';

/** Labels are inert metadata. Every action resolves the exact MAIN message binding. */
export function MessageFileCard({file,owner,messageId,rtl=false}:{file:MessageAttachmentReceipt;owner:string;messageId:string;rtl?:boolean}){
 return <BoundMessageFileCard key={JSON.stringify([owner,messageId,file.id,file.sha256])} file={file} owner={owner} messageId={messageId} rtl={rtl}/>;
}
function BoundMessageFileCard({file,owner,messageId,rtl=false}:{file:MessageAttachmentReceipt;owner:string;messageId:string;rtl?:boolean}){
 const localOriginal='extraction' in file&&file.extraction==='text-extracted'&&'submissionId' in file;
 const [opened,setOpened]=React.useState(false),[value,setValue]=React.useState<MessageFileResult|null>(null),[error,setError]=React.useState(''),[notice,setNotice]=React.useState(''),[busy,setBusy]=React.useState(false),[page,setPage]=React.useState(1),[zoom,setZoom]=React.useState(false);
 const key='message-file-'+messageId.replace(/[^a-zA-Z0-9_-]/g,'_')+'-'+(file.id??file.sha256),generation=React.useRef(0),acting=React.useRef(false);
 React.useEffect(()=>()=>{generation.current++;},[]);
 const close=()=>{generation.current++;acting.current=false;setOpened(false);};
 React.useEffect(()=>{let live=true;if(!opened||!file.id)return;setBusy(true);setError('');setValue(null);const current=++generation.current;
  void window.museCode.messageFile(owner,messageId,file.id,'preview',page).then(v=>{if(live&&generation.current===current)setValue(v);}).catch(()=>{if(live)setError(rtl?'الملف غير متاح أو تغير؛ لم يتم فتح بديل.':'File unavailable, changed, or access revoked. No substitute was opened.');}).finally(()=>{if(live)setBusy(false);});return()=>{live=false;generation.current++;};
 },[opened,owner,messageId,file.id,page]);
 const act=async(action:'save'|'reveal'|'open'|'copy')=>{if(!file.id||!opened||busy||acting.current||value?.state!=='available')return;const current=generation.current;acting.current=true;setBusy(true);setNotice('');try{const r=await window.museCode.messageFile(owner,messageId,file.id,action);if(generation.current!==current)return;setNotice(r.copied?(rtl?'تم نسخ النص المعروض':'Displayed text copied'):r.cancelled?(rtl?'تم إلغاء الحفظ':'Save cancelled'):r.opened?(rtl?'تم فتح النسخة المحفوظة':'Saved copy opened'):r.saved?(rtl?'تم حفظ نسخة مطابقة':'Exact copy saved'):r.retained?(rtl?'تم إظهار النسخة المحفوظة':'Retained copy revealed'):(rtl?'تم إظهار الملف الأصلي':'Original file revealed'));}catch{if(generation.current!==current)return;if(action==='copy')setNotice(rtl?'تعذر النسخ؛ حدد النص وانسخه يدوياً':'Copy unavailable. Select the displayed text and copy it manually.');else setError(rtl?'تعذر تنفيذ الإجراء بأمان':'The file is unavailable, changed, or the action was refused.');}finally{if(generation.current===current){acting.current=false;setBusy(false);}}};
 return <li className="message-file-card"><button type="button" data-trigger-key={key} onClick={()=>{setPage(1);setNotice('');setOpened(true);}} aria-label={`${rtl?'معاينة ':'Preview '}${file.name} ${file.bytes.toLocaleString()} bytes`}><Icon name="paperclip"/><span dir="auto">{file.name}</span>{' '}<small>{file.bytes.toLocaleString()} bytes</small></button>
  {file.direction==='generated'&&<small>{file.creationState==='partial'?(rtl?'خرج جزئي من الأداة':'Partial tool output'):(rtl?'ملف محلي موثق':'Verified local file')}</small>}
  {localOriginal&&<small>{rtl?'الأصل محفوظ · تم استخراج نص للإدخال':'Original preserved · text extracted for input'}</small>}
  {opened&&<Dialog title={file.name} triggerKey={key} onCancel={close} wide className="file-preview-dialog" footer={<div className="message-file-actions file-preview-actions"><button type="button" disabled={busy||!file.id||!value||!!value.state&&value.state!=='available'||!!error} onClick={()=>void act('save')}>{rtl?'حفظ نسخة…':'Save a copy…'}</button><button type="button" disabled={busy||!file.id||!value||!!value.state&&value.state!=='available'||!!error} onClick={()=>void act('reveal')}>{file.direction==='generated'?(rtl?'إظهار الأصل في المستكشف':'Reveal original in Explorer'):(rtl?'إظهار النسخة المحفوظة':'Reveal retained copy')}</button><button type="button" disabled={busy||!file.id||!value||!!value.state&&value.state!=='available'||!!error||!['txt','md','pdf','docx','png','jpg','jpeg','gif','webp'].includes(file.name.split('.').at(-1)?.toLowerCase()??'')} onClick={()=>void act('open')}>{rtl?'حفظ نسخة وفتحها خارجياً…':'Save a copy and open externally…'}</button><button type="button" onClick={close}>{rtl?'إغلاق':'Close'}</button></div>}>
   <div className="file-preview-content">
    <p className="file-preview-caption">{file.direction==='generated'?(rtl?'ملف خرج مرتبط بأداة ومهمة محددتين':'Verified tool output · exact message and run'):(rtl?'نسخة الملف المرتبطة بهذه الرسالة':'Retained file · exact message')} · {file.bytes.toLocaleString()} bytes</p>
    {localOriginal&&<p role="note">{rtl?'هذا الإيصال يؤكد حفظ الأصل واستخراج النص المدعوم. لا يؤكد اكتمال الاستدلال أو فهم المستند وتنسيقه بالكامل.':'This receipt confirms original storage and supported text extraction. It does not confirm inference completion or understanding of the complete document and its layout.'}</p>}
    {!file.id&&<p role="status">{rtl?'إيصال قديم دون رابط ملف موثوق؛ المعاينة غير متاحة.':'Legacy receipt has no verified file binding. Preview is unavailable.'}</p>}
    {file.mediaType==='application/pdf'?<PdfDocumentView value={value?.pdf??null} page={page} busy={busy} onPage={setPage} rtl={rtl}/>:<div className="file-content-viewport" tabIndex={0}>
     {busy&&<p role="status">{rtl?'جارٍ التحميل…':'Loading…'}</p>}
     {value?.dataUrl&&<><button type="button" onClick={()=>setZoom(v=>!v)}>{zoom?(rtl?'ملاءمة':'Fit'):(rtl?'تكبير':'Zoom')}</button><img src={value.dataUrl} alt={file.name} className="file-preview-image" style={zoom?{maxWidth:'none',width:'150%'}:undefined}/></>}
     {value?.text!==undefined&&<>{value.descriptor?.kind==='document'?<div className="file-prose" dir="auto">{value.text}</div>:<pre className="file-code" dir="auto">{value.text}</pre>}{value.truncated&&<p role="note">{rtl?'عرض جزئي؛ حفظ نسخة يتضمن الملف الكامل':'Preview is limited; Save a copy preserves the complete file.'}</p>}<button type="button" disabled={busy} onClick={()=>void act('copy')}>{rtl?'نسخ النص المعروض':'Copy displayed text'}</button></>}
     {value?.zip&&<><p>{rtl?'قائمة محتويات فقط؛ دون استخراج أو تشغيل':'Contents only. Nothing is extracted or executed.'}</p><ul className="file-zip-list" aria-label="ZIP entries">{value.zip.map((entry,i)=><li key={i}><span dir="auto">{entry.name}</span><small>{entry.bytes.toLocaleString()} bytes</small></li>)}</ul></>}
     {value?.unsupported&&<p role="note">{rtl?'المعاينة غير مدعومة لهذا التنسيق؛ يمكنك حفظ نسخة':'Preview is unsupported or safely limited for this format. You can save a copy.'}</p>}
     {value?.descriptor?.kind==='document'&&value.text!==undefined&&<p role="note">{rtl?'معاينة نص مستخرج؛ تنسيق Word غير معروض':'Extracted text preview; Word formatting is not rendered.'}</p>}
     {value?.previewReason&&<p role="note">{value.previewReason}</p>}
    </div>}
    {value?.state&&value.state!=='available'&&<p role="alert">{value.state==='changed'?(rtl?'تغير الملف منذ التقاطه':'Changed since capture'):(rtl?'الملف غير متاح':'File unavailable')}</p>}
    {error&&<p role="alert">{error}</p>}{notice&&<p className="file-preview-caption" role="status">{notice}</p>}
   </div>
  </Dialog>}
 </li>;
}
