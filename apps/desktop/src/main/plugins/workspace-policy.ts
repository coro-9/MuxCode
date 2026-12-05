import type { PersonalCapabilityIntent, PersonalCapabilityOutcome, PersonalMailReader } from '../personal/capabilities.js';

export function personalWorkspaceMail(reader: PersonalMailReader): PersonalMailReader {
  return {
    async status(provider) {
      const identity = await reader.status(provider);
      return provider === 'gmail' ? { connected: identity.connected, account: null } : identity;
    },
    async search(provider, ...args) {
      if (provider === 'gmail') throw Error('PLUGIN_READ_IN_LOCAL_WORKSPACE_VIEW');
      return reader.search(provider, ...args);
    },
  };
}

type DriveIntent = Extract<PersonalCapabilityIntent, { kind: 'drive' }>;
export function workspaceWriteOperation(op: DriveIntent['op']): boolean {
  return ['create', 'upload', 'append', 'copy-append', 'rename', 'move', 'copy', 'trash', 'restore', 'purge'].includes(op);
}

/** Keep account and file resolution inside the approved mutation. Ordinary
 * capability receipts, error messages and summaries may contain Workspace data. */
export async function workspaceWriteStatus(action: () => Promise<PersonalCapabilityOutcome>) {
  try {
    const result = await action();
    if (result.tool === 'drive_copy_unavailable') return 'copy-unavailable';
    if (result.tool === 'drive_copy_offered') return 'copy-offered';
    if (result.tool === 'drive_copy_created') return 'copy-created';
    return result.receipts.some(receipt => receipt.state === 'pending') ? 'pending' : 'complete';
  } catch {
    return 'failed';
  }
}

export function workspaceWriteMessage(status: 'pending' | 'complete' | 'failed' | 'copy-created' | 'copy-offered' | 'copy-unavailable', ar: boolean): string {
  if (status === 'copy-unavailable') return ar ? 'تعذر إنشاء النسخة. يلزم ملف UTF-8 كامل وثابت بحجم 40,000 بايت على الأكثر، مع صلاحية التنزيل والنسخ وإضافة لا تتجاوز 20,000 بايت.' :
    'No copy was created. Use a complete, unchanged UTF-8 file up to 40,000 bytes with download and copy permission, and an addition up to 20,000 bytes.';
  if (status === 'copy-offered') return ar
    ? 'الإضافة المباشرة متاحة في مستندات Google وجداول البيانات. لإنشاء ملف نصي جديد في ملفاتي يحتوي على النص الأصلي والإضافة، اطلب: انسخ من Google Drive "الأصلي.txt" باسم "الجديد.txt" وأضف: النص الجديد'
    : 'In-place append is available for Google Docs and Sheets. To create a new file in My Drive with the original text and your addition, ask: Copy Google Drive "original.txt" as "edited.txt" and append: new text';
  if (status === 'copy-created') return ar ? 'تم إنشاء نسخة جديدة تحتوي على النص الكامل والإضافة في ملفاتي على Google Drive.' : 'Created a new file in My Drive with the complete source text and your addition.';
  if (status === 'pending') return ar ? 'راجع طلب التأكيد النهائي في الإضافات.' : 'Review the final confirmation in Plugins.';
  if (status === 'failed') return ar ? 'تعذر تأكيد اكتمال العملية. راجع Google Drive وسجل الموافقات قبل المحاولة مجدداً.' :
    'MuxCode could not confirm completion. Check Google Drive and the approval history before retrying.';
  return ar ? 'اكتملت عملية Google Drive المعتمدة.' : 'The approved Google Drive operation completed.';
}
