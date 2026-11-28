import { app, BrowserWindow, protocol, session, type Session } from 'electron';
import { readFile } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { PDF_LIMITS, type PdfProjection, type PdfReader } from '../shared/pdf-contracts.js';
export function registerPdfScheme(): void { protocol.registerSchemesAsPrivileged([{ scheme: 'muxcode-pdf', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]); }
export function validatePdfInput(bytes: Uint8Array, page?: number): void {
    if (!bytes.length || bytes.length > PDF_LIMITS.bytes || Buffer.from(bytes.subarray(0, 8)).toString('ascii').search(/^%PDF-[12]\./) !== 0)
        throw Error('PDF_INPUT');
    if (page !== undefined && (!Number.isInteger(page) || page < 1 || page > PDF_LIMITS.pages))
        throw Error('PDF_PAGE');
}
export function validatePdfProjection(value: unknown, sha: string, page?: number): PdfProjection {
    const v = value as PdfProjection;
    if (!v || Array.isArray(v) || Object.keys(v).some(k => !['pages', 'page', 'text', 'pageText', 'unreadablePages', 'pageDataUrl', 'width', 'height', 'sourceSha256'].includes(k)) || v.sourceSha256 !== sha || !Number.isInteger(v.pages) || v.pages < 1 || v.pages > PDF_LIMITS.pages || !Number.isInteger(v.page) || v.page < 1 || v.page > v.pages || typeof v.text !== 'string' || v.text.length > PDF_LIMITS.characters || Buffer.byteLength(v.text) > PDF_LIMITS.textBytes || typeof v.pageText !== 'string' || v.pageText.length > PDF_LIMITS.characters || Buffer.byteLength(v.pageText) > PDF_LIMITS.textBytes || !Array.isArray(v.unreadablePages) || v.unreadablePages.length > v.pages || new Set(v.unreadablePages).size !== v.unreadablePages.length || v.unreadablePages.some(p => !Number.isInteger(p) || p < 1 || p > v.pages))
        throw Error('PDF_RESULT');
    if (page === undefined && (v.pageDataUrl !== undefined || v.width !== undefined || v.height !== undefined))
        throw Error('PDF_UNEXPECTED_RENDER');
    if (page !== undefined && (v.page !== page || !v.pageDataUrl?.startsWith('data:image/png;base64,') || v.pageDataUrl.length > 6 * 1024 * 1024 || !v.width || !v.height || v.width > PDF_LIMITS.edge || v.height > PDF_LIMITS.edge || v.width * v.height > PDF_LIMITS.pixels))
        throw Error('PDF_RENDER_RESULT');
    if (page !== undefined) {
        const raw = v.pageDataUrl!.slice(22);
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4)
            throw Error('PDF_PNG');
        const b = Buffer.from(raw, 'base64');
        if (b.length < 24 || b.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || b.toString('ascii', 12, 16) !== 'IHDR' || b.readUInt32BE(16) !== v.width || b.readUInt32BE(20) !== v.height || !Number.isInteger(v.width) || !Number.isInteger(v.height) || v.width! <= 0 || v.height! <= 0)
            throw Error('PDF_PNG');
    }
    return v;
}
/** One ephemeral sandbox renderer at a time. No Node/preload, viewer, scripting,
 * user paths, provider access or remote requests; only fixed compiled assets. */
const configuredSessions = new WeakSet<Session>();
export class SandboxedPdfService {
    private pending = 0;
    private tail: Promise<unknown> = Promise.resolve();
    private activeWindow: BrowserWindow | null = null;
    constructor(private readonly assets: () => string = () => resolve(dirname(fileURLToPath(import.meta.url)), '../pdf')) { }
    readonly read: PdfReader = async (bytes, page, signal) => {
        validatePdfInput(bytes, page);
        signal?.throwIfAborted();
        if (this.pending >= PDF_LIMITS.pending)
            throw Error('PDF_BUSY');
        this.pending++;
        const copy = new Uint8Array(bytes), cancel = new AbortController();
        let rejectAbort!: (e: Error) => void;
        const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
        const stop = () => { cancel.abort(); rejectAbort(Error('PDF_CANCELLED')); };
        signal?.addEventListener('abort', stop, { once: true });
        const deadline = setTimeout(() => { cancel.abort(); rejectAbort(Error('PDF_DEADLINE')); }, PDF_LIMITS.deadlineMs);
        const job = this.tail.catch(() => { }).then(() => this.perform(copy, page, cancel.signal)).finally(() => { this.pending--; });
        this.tail = job;
        try {
            return await Promise.race([job, aborted]);
        }
        finally {
            clearTimeout(deadline);
            signal?.removeEventListener('abort', stop);
        }
    };
    private async perform(bytes: Uint8Array, page?: number, signal?: AbortSignal): Promise<PdfProjection> {
        signal?.throwIfAborted();
        if (!app?.isReady())
            throw Error('PDF_RUNTIME_UNAVAILABLE');
        const nonce = randomUUID(), sha = createHash('sha256').update(bytes).digest('hex'), assets = this.assets(), partition = 'muxcode-pdf-private-sandbox', ses = session.fromPartition(partition);
        let win: BrowserWindow | null = null, timer: ReturnType<typeof setTimeout> | undefined;
        const allowed = (url: string) => {
            try {
                const u = new URL(url);
                return u.protocol === 'muxcode-pdf:' && u.hostname === 'local' && (!u.search && !u.hash) && (/^\/(index\.html|parser\.js|pdf\.worker\.mjs)$/.test(u.pathname) || /^\/(?:standard_fonts|cmaps)\/[A-Za-z0-9_.-]+$/.test(u.pathname));
            }
            catch {
                return false;
            }
        };
        ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
        ses.setPermissionCheckHandler(() => false);
        if (!configuredSessions.has(ses)) {
            ses.on('will-download', e => e.preventDefault());
            configuredSessions.add(ses);
        }
        ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !allowed(d.url) && !d.url.startsWith('blob:muxcode-pdf://local/') }));
        ses.protocol.handle('muxcode-pdf', async (request) => {
            if (!allowed(request.url))
                return new Response('Denied', { status: 403 });
            const rel = new URL(request.url).pathname.slice(1), target = resolve(assets, rel);
            if (!target.startsWith(resolve(assets) + requireSeparator()))
                return new Response('Denied', { status: 403 });
            try {
                return new Response(new Uint8Array(await readFile(target)), { headers: { 'Content-Type': rel.endsWith('.html') ? 'text/html; charset=utf-8' : rel.endsWith('.js') || rel.endsWith('.mjs') ? 'text/javascript' : 'application/octet-stream', 'Content-Security-Policy': "default-src 'none'; script-src 'self'; worker-src 'self' blob:; connect-src 'self'; img-src data: blob:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'" } });
            }
            catch {
                return new Response('Missing', { status: 404 });
            }
        });
        const stop = () => {
            if (win && !win.isDestroyed())
                win.destroy();
        };
        try {
            win = new BrowserWindow({ show: false, width: 64, height: 64, webPreferences: { session: ses, sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true, allowRunningInsecureContent: false, devTools: false, spellcheck: false, webgl: false, backgroundThrottling: false } });
            this.activeWindow = win;
            win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
            win.webContents.on('will-navigate', (e, url) => {
                if (url !== 'muxcode-pdf://local/index.html')
                    e.preventDefault();
            });
            let cleanupAbort = () => { };
            const aborted = new Promise<never>((_, reject) => { timer = setTimeout(() => { stop(); reject(Error('PDF_DEADLINE')); }, PDF_LIMITS.deadlineMs); signal?.addEventListener('abort', abort, { once: true }); function abort() { stop(); reject(Error('PDF_CANCELLED')); } cleanupAbort = () => signal?.removeEventListener('abort', abort); });
            try {
                const task = (async () => {
                    await win!.loadURL('muxcode-pdf://local/index.html');
                    signal?.throwIfAborted();
                    const value = await win!.webContents.executeJavaScript('globalThis.runPdfJob(' + JSON.stringify({ nonce, base64: Buffer.from(bytes).toString('base64'), page }) + ')');
                    if (value?.nonce !== nonce || value?.error)
                        throw Error(value?.error === 'PDF_ENCRYPTED' ? 'PDF_ENCRYPTED' : 'PDF_PARSE_FAILED');
                    return validatePdfProjection(value.result, sha, page);
                })();
                return await Promise.race([task, aborted]);
            }
            finally {
                cleanupAbort();
            }
        }
        finally {
            if (timer)
                clearTimeout(timer);
            stop();
            if (this.activeWindow === win)
                this.activeWindow = null;
            ses.protocol.unhandle('muxcode-pdf');
            await ses.clearCache().catch(() => { });
            await ses.clearStorageData().catch(() => { });
        }
    }
    get active(): number { return this.activeWindow ? 1 : 0; }
}
function requireSeparator() { return process.platform === 'win32' ? '\\' : '/'; }
export const pdfService = new SandboxedPdfService();
