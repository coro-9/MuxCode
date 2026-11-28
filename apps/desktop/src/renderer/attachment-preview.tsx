import * as React from 'react';
import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import { Dialog } from './primitives.js';
import {PdfPreview} from './pdf-preview.js';
export function AttachmentPreview(props:{file:AttachmentDescriptor;triggerKey:string;onClose:()=>void;rtl?:boolean}):React.ReactElement {return props.file.mediaType==='application/pdf'?<PdfPreview {...props}/>:<ContentPreview {...props}/>;}
function ContentPreview({ file, triggerKey, onClose, rtl = false }: {
    file: AttachmentDescriptor;
    triggerKey: string;
    onClose: () => void;
    rtl?: boolean;
}): React.ReactElement {
    const mediaRef=React.useRef<HTMLVideoElement>(null);
    const [duration, setDuration] = React.useState<number | null>(null), [video, setVideo] = React.useState<string | null>(null);
    React.useEffect(()=>{const media=mediaRef.current;return()=>media?.pause();},[video]);
    const [text, setText] = React.useState(''), [image, setImage] = React.useState<string | null>(null), [error, setError] = React.useState(''), [offset, setOffset] = React.useState(0), [total, setTotal] = React.useState(0), [busy, setBusy] = React.useState(true);
    React.useEffect(() => {
        let live = true;
        setBusy(true);
        setError('');
        setText('');
        setImage(null);
        setVideo(null);
        setDuration(null);
        const api = window.museCode;
        const read = async () => {
            try {
                if(file.delivery==='blocked'||file.status&&file.status!=='ready'){if(live)setError(file.reason??'Text preview and model input are unavailable for this format. Remove it to send the other files.');return;}
                if (file.kind === 'image') {
                    const p = await api.previewAttachmentImage(file.id, file.ownerId);
                    if (live) {
                        if (!p.dataUrl)
                            throw Error('Image exceeds the bounded preview limit.');
                        setImage(p.dataUrl);
                    }
                }
                else if (file.kind === 'video') {
                    const p = await api.previewAttachmentMedia(file.id, file.ownerId);
                    if (live)
                        setVideo(p.dataUrl);
                }
                else if (!file.kind || file.kind === 'text' || file.kind === 'code' || file.kind === 'document') {
                    const p = await api.previewAttachmentText(file.id, file.ownerId, offset, 32000);
                    if (live) {
                        setText(p.text);
                        setTotal(p.totalBytes);
                    }
                }
                else if (live)
                    setError(file.reason ?? 'Local preview is not supported for this format.');
            }
            catch {
                if (live)
                    setError(rtl ? 'المعاينة غير متاحة أو تغير الملف' : 'Preview unavailable or staged content changed.');
            }
            finally {
                if (live)
                    setBusy(false);
            }
        };
        void read();
        return () => { live = false; };
    }, [file.id, offset]);
    return <Dialog title={file.displayName} triggerKey={triggerKey} onCancel={onClose} nativeMediaEscape={file.kind==='video'} wide className="file-preview-dialog" footer={<div className="file-preview-actions"><span className="file-preview-caption">{rtl?'معاينة محلية فقط — لم يتم الإرسال':'Local preview · nothing sent to a model'}</span><button type="button" onClick={onClose}>{rtl?'إغلاق':'Close'}</button></div>}><div className="file-preview-content">
      <p className="file-preview-caption">{file.kind==='document'?(file.delivery==='blocked'||file.status&&file.status!=='ready'?(rtl?'مستند · المعاينة غير مدعومة':'Document · preview unsupported'):(rtl?'معاينة نص مستخرج؛ التنسيق الأصلي غير معروض':'Extracted text · original document layout is not rendered')):file.mediaType??'File'} · {file.byteCount.toLocaleString()} bytes</p>
      <div className="file-content-viewport" tabIndex={0}>
        {busy&&<p role="status">{rtl?'جارٍ التحميل…':'Loading…'}</p>}
        {image&&<img src={image} alt={file.displayName} className="file-preview-image"/>}
        {video&&<video ref={mediaRef} tabIndex={0} src={video} controls preload="metadata" className="file-preview-image" onLoadedMetadata={e=>setDuration(Number.isFinite(e.currentTarget.duration)?e.currentTarget.duration:null)} onError={()=>setError(rtl?'الترميز غير مدعوم أو الملف تالف':'Codec unsupported or media is corrupt. Local playback only; model video input unsupported.')}/>}
        {text&&(file.kind==='document'?<div className="file-prose" dir="auto">{text}</div>:<pre className="file-code" dir="auto">{text}</pre>)}
        {error&&<div className="file-preview-fallback" role="status"><strong>{rtl?'المعاينة غير متاحة':'Preview unavailable'}</strong><p>{error}</p><p>{rtl?'لم يُرسل محتوى هذا الملف. أغلق المعاينة وأزل الملف لإرسال البقية.':'This file has not been sent. Close the preview and remove it to send the supported files.'}</p></div>}
      </div>
      {file.warning&&<p role="note">{file.warning}</p>}
      {total>32000&&<nav className="file-preview-toolbar" aria-label="Preview pages"><button type="button" disabled={!offset||busy} onClick={()=>setOffset(Math.max(0,offset-32000))}>{rtl?'السابق':'Previous'}</button><span>{offset.toLocaleString()} / {total.toLocaleString()} bytes</span><button type="button" disabled={offset+32000>=total||busy} onClick={()=>setOffset(offset+32000)}>{rtl?'التالي':'Next'}</button></nav>}
      {duration!==null&&<p className="file-preview-caption">{duration.toFixed(2)} s · Local playback only</p>}
    </div></Dialog>;
}
