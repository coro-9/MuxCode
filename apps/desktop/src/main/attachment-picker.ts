import type { Dialog } from 'electron';
/** Shared native picker. Paths stay in main for Personal. No provider upload. */
export async function pickAttachmentFiles(dialog: Pick<Dialog, 'showOpenDialog'>): Promise<string[]> {
  const picked = await dialog.showOpenDialog({properties:['openFile','multiSelections','dontAddToRecent'],filters:[
    {name:'Images, PDF, DOCX, XLSX and UTF-8 text/code',extensions:['pdf','png','jpg','jpeg','gif','webp','txt','md','json','log','csv','docx','xlsx','ts','tsx','js','py']},
    {name:'All files',extensions:['*']},
  ]});
  return picked.canceled ? [] : picked.filePaths;
}
