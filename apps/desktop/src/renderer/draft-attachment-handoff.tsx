import { useRef, useState } from 'react';
import { Icon } from './primitives.js';

export interface DraftHandoff<F> {
  readonly token: string;
  readonly files: readonly F[];
  readonly busy: boolean;
  readonly error: string | null;
}

/** Keep exact selected inputs with their committed owner until every ID is registered. */
export function useDraftAttachmentHandoff<F>(owner: string | null) {
  const [rows, setRows] = useState<Record<string, DraftHandoff<F>>>({});
  const current = useRef(rows);
  function write(id: string, value: DraftHandoff<F> | null): void {
    const next = { ...current.current };
    if (value) next[id] = value; else delete next[id];
    current.current = next;
    setRows(next);
  }
  return {
    visible: owner ? rows[owner] ?? null : null,
    get: (id: string) => current.current[id],
    begin(id: string, token: string, files: readonly F[]) {
      if (files.length) write(id, { token, files, busy: true, error: null });
    },
    replace(id: string, token: string, original: F, replacement: F) {
      const row = current.current[id];
      if (row?.token === token) write(id, { ...row, files: row.files.map(file => file === original ? replacement : file) });
    },
    fail(id: string, token: string, error: string) {
      const row = current.current[id];
      if (row?.token === token) write(id, { ...row, busy: false, error });
    },
    retry(id: string) {
      const row = current.current[id];
      if (!row || row.busy) return null;
      write(id, { ...row, busy: true, error: null });
      return row;
    },
    remove(id: string, token: string, file: F) {
      const row = current.current[id];
      if (!row || row.token !== token || !row.files.includes(file)) return;
      const files = row.files.filter(item => item !== file);
      write(id, files.length ? { ...row, files, busy: false, error: null } : null);
    },
    finish(id: string, token: string) {
      if (current.current[id]?.token === token) write(id, null);
    },
  };
}

export function DraftAttachmentHandoffTray<F extends { readonly name: string }>({ handoff, label, removeLabel, rtl, onRetry, onRemove }: {
  handoff: DraftHandoff<F> | null;
  onRemove: (token: string, file: F) => void;
  label: string;
  removeLabel: string;
  rtl: boolean;
  onRetry: () => void;
}) {
  if (!handoff) return null;
  return <>
    <ul className="draft-files" aria-label={label} aria-busy={handoff.busy}>
      {handoff.files.map((file, index) => <li key={index}>
        <Icon name="paperclip" />
        <div className="draft-file-info">
          <span title={file.name}>{file.name}</span>
          <small>{handoff.busy ? (rtl ? 'جارٍ تجهيز المرفق…' : 'Preparing attachment…') : (rtl ? 'مرفق معلق — أعد محاولة التجهيز' : 'Pending · retry preparation')}</small>
        </div>
        <button type="button" className="draft-file-remove" aria-label={`${removeLabel} ${file.name}`} disabled={handoff.busy} onClick={() => onRemove(handoff.token, file)}>×</button>
      </li>)}
    </ul>
    {!handoff.busy && <p role={handoff.error ? "alert" : "status"} className="draft-save-error">{handoff.error} <button type="button" onClick={onRetry}>{rtl ? 'إعادة تجهيز الملفات' : 'Retry preparing files'}</button></p>}
  </>;
}
