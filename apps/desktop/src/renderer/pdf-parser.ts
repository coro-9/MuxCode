import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDF_LIMITS } from '../shared/pdf-contracts.js';
GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.mjs', location.href).href;
/** This fixed app page never loads the PDF viewer/scripting/annotation UI. */
(globalThis as any).runPdfJob = async (job: {
    nonce: string;
    base64: string;
    page?: number;
}) => {
    let loading: ReturnType<typeof getDocument> | undefined;
    try {
        if (typeof job.nonce !== 'string' || job.nonce.length > 64 || job.base64.length > Math.ceil(PDF_LIMITS.bytes / 3) * 4)
            throw Error('PDF_INPUT');
        const data = Uint8Array.from(atob(job.base64), c => c.charCodeAt(0)), hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(v => v.toString(16).padStart(2, '0')).join('');
        loading = getDocument({ data, isEvalSupported: false, enableXfa: false, useWorkerFetch: false, disableFontFace: true, useSystemFonts: false, disableAutoFetch: true, disableStream: true, disableRange: true, stopAtErrors: true, maxImageSize: PDF_LIMITS.pixels, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, verbosity: 0, cMapUrl: new URL('./cmaps/', location.href).href, cMapPacked: true, standardFontDataUrl: new URL('./standard_fonts/', location.href).href });
        loading.onPassword = () => { void loading?.destroy(); };
        const doc = await loading.promise;
        if (doc.numPages > PDF_LIMITS.pages)
            throw Error('PDF_PAGES');
        const pages: string[] = [], unreadablePages: number[] = [];
        let characters = 0, totalBytes = 0;
        for (let n = 1; n <= doc.numPages; n++) {
            const p = await doc.getPage(n), content = await p.getTextContent({ disableNormalization: false });
            let text = '';
            for (const item of content.items) {
                if ('str' in item)
                    text += item.str + (item.hasEOL ? '\n' : ' ');
                if (text.length > PDF_LIMITS.characters)
                    throw Error('PDF_TEXT_LIMIT');
            }
            text = text.trim();
            characters += text.length;
            totalBytes += new TextEncoder().encode(text).length;
            if (characters > PDF_LIMITS.characters - 2048 || totalBytes > PDF_LIMITS.textBytes - 4096)
                throw Error('PDF_TEXT_LIMIT');
            pages.push(text);
            if (!text)
                unreadablePages.push(n);
            p.cleanup();
        }
        const page = job.page ?? 1;
        if (!Number.isInteger(page) || page < 1 || page > doc.numPages)
            throw Error('PDF_PAGE');
        let image: Record<string, unknown> = {};
        if (job.page !== undefined) {
            const p = await doc.getPage(page), v = p.getViewport({ scale: 1 });
            if (!Number.isFinite(v.width) || !Number.isFinite(v.height) || v.width <= 0 || v.height <= 0 || v.width > 20000 || v.height > 20000)
                throw Error('PDF_GEOMETRY');
            const scale = Math.min(1.4, PDF_LIMITS.edge / v.width, PDF_LIMITS.edge / v.height, Math.sqrt(PDF_LIMITS.pixels / (v.width * v.height))), viewport = p.getViewport({ scale }), canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.floor(viewport.width));
            canvas.height = Math.max(1, Math.floor(viewport.height));
            const ctx = canvas.getContext('2d');
            if (!ctx)
                throw Error('PDF_CANVAS');
            await p.render({ canvasContext: ctx, viewport, background: 'white', annotationMode: 0 }).promise;
            image = { pageDataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
            canvas.width = canvas.height = 0;
            p.cleanup();
        }
        const text = pages.map((v, i) => '[PDF page ' + (i + 1) + ']\n' + (v || '[No selectable text. OCR unavailable.]')).join('\n\n');
        if (text.length > PDF_LIMITS.characters || new TextEncoder().encode(text).length > PDF_LIMITS.textBytes)
            throw Error('PDF_TEXT_LIMIT');
        return { nonce: job.nonce, result: { pages: doc.numPages, page, text, pageText: pages[page - 1], unreadablePages, sourceSha256: hash, ...image } };
    }
    catch (e) {
        return { nonce: job.nonce, error: (e as any)?.name === 'PasswordException' ? 'PDF_ENCRYPTED' : 'PDF_PARSE_FAILED' };
    }
    finally {
        await loading?.destroy().catch(() => { });
    }
};
