import type { MessageBoxOptions } from 'electron';
import { driveExtract, driveFilesOf } from '../personal/capabilities.js';
import { createPersonalMailReader, readGmailMessage } from '../personal/mail.js';
import type { PluginStore } from './store.js';

type Prompt = (options: MessageBoxOptions) => Promise<number>;
const copy = {
  en: { cancel: 'Cancel', search: 'Search', select: 'Choose an item to read', none: 'No matches', close: 'Close', next: 'Next page', previous: 'Previous page', empty: 'No readable text.', clipped: 'Preview limited.', confirm: 'Search this account and view the results on this device?', more: 'Showing the first five matches.' },
  ar: { cancel: 'إلغاء', search: 'بحث', select: 'اختر عنصراً لقراءته', none: 'لا توجد نتائج', close: 'إغلاق', next: 'الصفحة التالية', previous: 'الصفحة السابقة', empty: 'لا يوجد نص متاح للقراءة.', clipped: 'المعاينة محدودة.', confirm: 'هل تريد البحث في هذا الحساب وعرض النتائج على هذا الجهاز؟', more: 'تظهر أول خمس نتائج.' },
};
const plain = (value: string) => value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '');
const label = (value: string) => plain(value).replace(/\s+/g, ' ').slice(0, 140);

const summaryLabels = {
  en: { show: 'Show key sentences', title: 'Key sentences from this preview', back: 'Back to text' },
  ar: { show: 'عرض الجمل الرئيسية', title: 'الجمل الرئيسية من هذه المعاينة', back: 'العودة إلى النص' },
};

function keySentences(text: string, language: 'en' | 'ar'): string {
  const segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
  const seen = new Set<string>();
  const sentences: { text: string; terms: Set<string>; position: number }[] = [];
  const counts = new Map<string, number>();
  for (const part of segmenter.segment(text.slice(0, 32000))) {
    const sentence = part.segment.trim().replace(/\s+/gu, ' ');
    if (!sentence || seen.has(sentence)) continue;
    seen.add(sentence);
    const terms = new Set(sentence.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
    for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
    sentences.push({ text: sentence, terms, position: sentences.length });
    if (sentences.length === 200) break;
  }
  // Shared terms favor sentences that touch on the rest of the text. Preserve
  // the source order for the excerpts the reader sees.
  const ranked = sentences.map(sentence => {
    let overlap = 0;
    for (const term of sentence.terms) overlap += (counts.get(term) ?? 1) - 1;
    return { ...sentence, score: overlap / Math.sqrt(Math.max(1, sentence.terms.size)) };
  });
  return ranked.sort((a,b) => b.score - a.score || a.position - b.position).slice(0,3)
    .sort((a,b) => a.position - b.position)
    .map(sentence => sentence.text.length > 280 ? sentence.text.slice(0,277) + '…' : sentence.text)
    .join('\n\n');
}

export function createWorkspaceViewer(store: PluginStore, prompt: Prompt, foreground: () => boolean) {
  let busy = false;
  return async (id: unknown, input: unknown, language: unknown): Promise<void> => {
    if ((id !== 'drive' && id !== 'gmail') || typeof input !== 'string' || (language !== 'ar' && language !== 'en'))
      throw Error('PLUGIN_VIEW_QUERY');
    const query = input.trim();
    if (!query || input.length > (id === 'drive' ? 120 : 2048) || /[\x00-\x1f\x7f]/.test(input) || (id === 'drive' && /['\\]/.test(query)))
      throw Error('PLUGIN_VIEW_QUERY');
    if (busy || !foreground()) throw Error('PLUGIN_VIEW_UNAVAILABLE');
    busy = true;
    const t = copy[language], title = id === 'gmail' ? 'Gmail' : 'Google Drive';
    try {
      const initial = await store.readIdentity(id);
      if (!initial.connected || !initial.connectionId) throw Error('PLUGIN_VIEW_CONNECTION');
      const check = async () => {
        const current = await store.readIdentity(id);
        if (!current.connected || current.connectionId !== initial.connectionId) throw Error('PLUGIN_VIEW_CONNECTION');
      };
      const ask = async (message: string, detail: string, buttons: string[], cancelId: number, defaultId = cancelId) => {
        await check();
        return prompt({ type: 'none', title, message, detail, buttons, cancelId, defaultId, noLink: true });
      };
      if (await ask(t.confirm, label(initial.account ?? '') + '\n' + plain(query), [t.cancel, t.search], 0) !== 1) return;
      await check();
      type Item = { title: string; read: () => Promise<{text: string; truncated: boolean}> };
      let items: Item[], more: boolean;
      if (id === 'gmail') {
        const result = await createPersonalMailReader(store).search('gmail', query, 5, { requestedAccount: initial.account! }, check);
        items = result.messages.map(m => ({
          title: [m.subject, m.from, m.date].filter(Boolean).map(label).join(' · '),
          read: async () => {
            const bound = await store.bindMailRead('gmail', initial.account!, check);
            const message = await readGmailMessage(bound, m.id, true);
            return { text: message.body?.text || message.snippet, truncated: message.body?.state !== 'complete' };
          },
        }));
        more = result.truncated;
      } else {
        const readTool = async (_: string, tool: string, args: Record<string, unknown>) => {
          await check();
          const result = await store.readTool('drive', tool, args);
          await check();
          return result;
        };
        const result = await readTool('drive', 'files_search', { query, pageSize: 5 });
        if (!Array.isArray((result.data as {files?: unknown} | null)?.files)) throw Error('PLUGIN_VIEW_FAILED');
        items = driveFilesOf(result.data).slice(0, 5).map(file => ({
          title: label(file.name), read: () => driveExtract({ readTool }, file),
        }));
        more = result.truncated || Boolean((result.data as {nextPageToken?: unknown}).nextPageToken);
      }
      if (!items.length) { await ask(t.none, '', [t.close], 0); return; }
      const chosen = await ask(t.select, items.map((item, i) => (i + 1) + '. ' + item.title).concat(more ? [t.more] : []).join('\n'),
        [t.close, ...items.map((_, i) => String(i + 1))], 0);
      const item = items[chosen - 1];
      if (!item) return;
      await check();
      const result = await item.read();
      const content = plain(result.text).trim() || t.empty;
      const pages = content.match(/[\s\S]{1,1000}/gu) ?? [t.empty];
      for (let index = 0; ; ) {
        const buttons = [t.close, ...(index > 0 ? [t.previous] : []), ...(index + 1 < pages.length ? [t.next] : [])];
        const summary = summaryLabels[language];
        if (result.text.trim()) buttons.push(summary.show);
        const text = pages[index] + (index + 1 === pages.length && result.truncated ? '\n' + t.clipped : '');
        const choice = await ask(item.title + ' (' + (index + 1) + '/' + pages.length + ')', text, buttons, 0);
        if (choice <= 0 || choice >= buttons.length) return;
        if (buttons[choice] === summary.show) {
          const excerpts = keySentences(content, language);
          const action = await ask(summary.title, excerpts + (result.truncated ? '\n' + t.clipped : ''), [t.close, summary.back], 0);
          if (action !== 1) return;
          continue;
        }
        index += buttons[choice] === t.previous ? -1 : 1;
      }
    } catch (error) {
      // Parser and provider errors can include file names, message content or URLs.
      const code = error instanceof Error ? error.message : '';
      if (code === 'PLUGIN_VIEW_CONNECTION' || code === 'MAIL_BINDING_CHANGED' || code === 'PLUGIN_STALE_AUTHORITY') throw Error('PLUGIN_VIEW_CONNECTION');
      if (code === 'PLUGIN_VIEW_UNAVAILABLE') throw Error(code);
      const category = (error as {code?: unknown} | null)?.code;
      if (category === 'DRIVE_UNREADABLE_FORMAT' || category === 'DRIVE_EXTRACT_FAILED' ||
          category === 'DRIVE_FILE_TOO_LARGE' || code === 'PLUGIN_OUTPUT_LIMIT') throw Error('PLUGIN_VIEW_FORMAT');
      if (code === 'PLUGIN_AUTH_REJECTED') throw Error('PLUGIN_VIEW_CONNECTION');
      throw Error('PLUGIN_VIEW_FAILED');
    } finally {
      busy = false;
    }
  };
}
