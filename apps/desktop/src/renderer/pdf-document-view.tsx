import * as React from 'react';
import type {PdfAttachmentPreview} from '@muse-code-desktop/shared-contracts';

/** Presentation only. Callers retain their existing MAIN-scoped PDF reader. */
export function PdfDocumentView({value,page,busy,onPage,rtl=false}:{value:PdfAttachmentPreview|null;page:number;busy:boolean;onPage:(page:number)=>void;rtl?:boolean}){
 const [mode,setMode]=React.useState<'page'|'text'>('page'),[zoom,setZoom]=React.useState(100),[fit,setFit]=React.useState<'width'|'page'>('width');
 return <section className="pdf-document-view" dir={rtl?'rtl':'ltr'}>
  <div className="file-preview-toolbar">
   <div role="tablist" aria-label={rtl?'عرض PDF':'PDF view'}><button type="button" role="tab" aria-selected={mode==='page'} onClick={()=>setMode('page')}>{rtl?'الصفحة':'Page'}</button><button type="button" role="tab" aria-selected={mode==='text'} onClick={()=>setMode('text')}>{rtl?'النص':'Text'}</button></div>
   <nav aria-label={rtl?'صفحات PDF':'PDF pages'}><button type="button" disabled={busy||page<=1} onClick={()=>onPage(page-1)}>{rtl?'السابق':'Previous'}</button><span aria-live="polite">{page} / {value?.pages??'…'}</span><button type="button" disabled={busy||!value||page>=value.pages} onClick={()=>onPage(page+1)}>{rtl?'التالي':'Next'}</button></nav>
   {mode==='page'&&<div className="pdf-zoom"><button type="button" aria-label="Zoom out" disabled={zoom<=50} onClick={()=>{setFit('width');setZoom(z=>Math.max(50,z-25));}}>−</button><span>{zoom}%</span><button type="button" aria-label="Zoom in" disabled={zoom>=200} onClick={()=>{setFit('width');setZoom(z=>Math.min(200,z+25));}}>+</button><button type="button" onClick={()=>{setFit('width');setZoom(100);}}>{rtl?'ملاءمة العرض':'Fit width'}</button><button type="button" onClick={()=>{setFit('page');setZoom(100);}}>{rtl?'ملاءمة الصفحة':'Fit page'}</button></div>}
  </div>
  <div className={'pdf-document-viewport '+(mode==='text'?'file-prose':'')} role="tabpanel" tabIndex={0} aria-label={mode==='page'?'PDF page view':'PDF text view'}>
   {busy&&<p role="status">{rtl?'جارٍ التحليل…':'Loading page…'}</p>}
   {value&&mode==='page'&&value.pageDataUrl&&<img className={fit==='page'?'pdf-fit-page':'pdf-fit-width'} style={fit==='width'?{width:zoom+'%'}:undefined} src={value.pageDataUrl} alt={(rtl?'صفحة PDF ':'PDF page ')+page}/>}
   {value&&mode==='text'&&(value.pageText||<p role="note">{rtl?'لا يوجد نص قابل للاستخراج. OCR غير متاح.':'No extractable text. OCR is unavailable.'}</p>)}
  </div>
  <p className="file-preview-caption">{rtl?'معاينة محلية محدودة؛ دون OCR':'Local preview · up to 20 pages · OCR unavailable'}{value&&value.unreadablePages.length>0?' · '+(rtl?'صفحات دون نص: ':'Pages without text: ')+value.unreadablePages.join(', '):''}</p>
 </section>;
}
