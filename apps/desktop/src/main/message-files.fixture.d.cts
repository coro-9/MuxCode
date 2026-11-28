/// <reference types="node" />
export function zip(parts: Record<string, string | Uint8Array>): Buffer;
export function pdf(marker: string): Buffer;
export function docx(marker: string): Buffer;
export const png: Buffer;
export function privateTempRoot(): string;
export function assertFixtureRoot(root: string): string;
export function create(root: string, mode?: 'tool'|'inbound'|'tool-extra'): {muxcodeFiles:{version:number;paths:string[]};nonce:string;receipts:{name:string;bytes:number;sha256:string}[]};
