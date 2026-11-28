import * as React from 'react';
import type { AttachmentDescriptor, PdfAttachmentPreview } from '@muse-code-desktop/shared-contracts';
import { Dialog } from './primitives.js';
import {PdfDocumentView} from './pdf-document-view.js';
export function PdfPreview({ file, triggerKey, onClose, rtl = false }: {
    file: AttachmentDescriptor;
    triggerKey: string;
    onClose: () => void;
    rtl?: boolean;
}): React.ReactElement {
    const [page, setPage] = React.useState(1), [value, setValue] = React.useState<PdfAttachmentPreview | null>(null), [error, setError] = React.useState(''), [busy, setBusy] = React.useState(false);
    const request = React.useRef<string | null>(null);
    React.useEffect(() => {
        let live = true;
        const id = crypto.randomUUID();
        request.current = id;
        setBusy(true);
        setError('');
        setValue(null);
        void window.museCode.previewAttachmentPdf(file.id, file.ownerId, page, id).then(v => {
            if (live)
                setValue(v);
        }).catch(() => {
            if (live)
                setError(rtl ? 'تعذر تحليل PDF ضمن الحدود الآمنة؛ قد يكون تالفاً أو مشفراً أو كبيراً.' : 'PDF could not be parsed within safe limits. It may be corrupt, encrypted or too large.');
        }).finally(() => {
            if (live)
                setBusy(false);
        });
        return () => {
            live = false;
            if (request.current === id)
                request.current = null;
            void window.museCode.cancelAttachmentPdf(id).catch(() => { });
        };
    }, [file.id, file.ownerId, page, rtl]);
    const close = () => {
        if (request.current)
            void window.museCode.cancelAttachmentPdf(request.current).catch(() => { });
        onClose();
    };
    return <Dialog title={file.displayName} triggerKey={triggerKey} onCancel={close} wide className="file-preview-dialog" footer={<div className="file-preview-actions"><span className="file-preview-caption">{rtl?'لم يُرسل شيء إلى النموذج':'Local preview · nothing sent to a model'}</span><button type="button" onClick={close}>{rtl?'إغلاق':'Close'}</button></div>}><div className="file-preview-content"><PdfDocumentView value={value} page={page} busy={busy} onPage={setPage} rtl={rtl}/>{error&&<p role="alert">{error}</p>}{file.warning&&<p role="note">{file.warning}</p>}</div></Dialog>;
}
