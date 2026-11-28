/** Main-owned bounded PDF parse/preview projection, never provider acknowledgement. */
export interface PdfProjection {
    pages: number;
    page: number;
    text: string;
    pageText: string;
    unreadablePages: number[];
    pageDataUrl?: string;
    width?: number;
    height?: number;
    sourceSha256: string;
}
export type PdfReader = (bytes: Uint8Array, page?: number, signal?: AbortSignal) => Promise<PdfProjection>;
export const PDF_LIMITS = { bytes: 5 * 1024 * 1024, pages: 20, characters: 120000, textBytes: 256 * 1024, pixels: 1000000, edge: 1600, deadlineMs: 10000, pending: 4 } as const;
