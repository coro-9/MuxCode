// Mounted React DOM lifecycle test. Run with NODE_PATH pointed at the
// campaign's isolated test-tools/node_modules (jsdom), never owner deps.
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import type { StudioReportContext } from '../../personal/notices.js';
import { afterReportContextAdmission, EMPTY_REPORT_CONTEXT_SELECTION, persistReportContextSelection, ReportContextControls, restoreReportContextSelection, type ReportContextSelection } from './report-context-selection.js';

const context: StudioReportContext = {
  ref: { messageId: 'notice-dom', projectId: 'project-dom', officeId: 'office-dom', jobId: 'job-dom', reportVersion: 'v1', routeId: 'route-dom', sourceHash: 'hash-dom' },
  title: 'DOM fixture report', text: 'Untrusted bounded source', truncated: true, sourceAt: '2026-10-10T00:00:00.000Z',
};

describe('Personal report context mounted DOM lifecycle', () => {
  it('captures one-shot sends, retains retries, supports explicit multi-turn mode, Clear, and bot-scoped restore', async () => {
    const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (url: string, options: object) => { window: Window & typeof globalThis; close(): void } };
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' });
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: dom.window },
      document: { configurable: true, value: dom.window.document },
      navigator: { configurable: true, value: dom.window.navigator },
      HTMLElement: { configurable: true, value: dom.window.HTMLElement },
      HTMLInputElement: { configurable: true, value: dom.window.HTMLInputElement },
      Event: { configurable: true, value: dom.window.Event },
      MouseEvent: { configurable: true, value: dom.window.MouseEvent },
      Node: { configurable: true, value: dom.window.Node },
    });
    const [{ createRoot }, { flushSync }] = await Promise.all([import('react-dom/client'), import('react-dom')]);
    const receipts: string[] = [];
    const host = document.createElement('main');
    document.body.append(host);
    const root = createRoot(host);
    let selection: ReportContextSelection = { context, keepDiscussing: false };
    const captured: Array<typeof context.ref | undefined> = [];
    let rejectNext = false;
    function Fixture(): JSX.Element {
      const [current, update] = React.useState(selection);
      selection = current;
      return <>
        {current.context && <ReportContextControls context={current.context} keepDiscussing={current.keepDiscussing} onKeepDiscussingChange={enabled => update(value => ({ ...value, keepDiscussing: enabled }))} onClear={() => update(EMPTY_REPORT_CONTEXT_SELECTION)} />}
        <button type="button" onClick={() => {
          const selected = current.context;
          const admitted = !rejectNext;
          rejectNext = false;
          captured.push(admitted ? selected?.ref : undefined);
          update(value => afterReportContextAdmission(value, selected, admitted));
        }}>Send fixture</button>
        <button type="button" onClick={() => { rejectNext = true; }}>Reject next admission</button>
      </>;
    }
    const button = (label: string): HTMLButtonElement => Array.from(host.querySelectorAll('button')).find(item => item.textContent?.trim() === label)!;
    const tick = async (fn: () => void): Promise<void> => { flushSync(fn); await new Promise(resolve => setTimeout(resolve, 0)); };
    const check = (ok: boolean, label: string): void => { assert.ok(ok, label); receipts.push(label); };
    try {
      flushSync(() => root.render(<Fixture />));
      check(host.textContent?.includes('This report is attached to your next message only.') === true, 'default one-shot copy is visible');
      check(host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked === false, 'Keep discussing starts off');
      await tick(() => button('Reject next admission').click());
      await tick(() => button('Send fixture').click());
      check(host.textContent?.includes('This report is attached to your next message only.') === true, 'rejected admission keeps the selected report visible');
      await tick(() => button('Send fixture').click());
      check(captured.at(-1) === context.ref && !host.textContent?.includes('This report is attached to your next message only.'), 'accepted one-shot captures source and clears composer selection');
      check(captured.at(0) === undefined && captured.at(1) === context.ref, 'retry captures the same source ref after the rejected attempt');

      await tick(() => { selection = { context, keepDiscussing: false }; root.render(<Fixture key="persistent" />); });
      const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      await tick(() => checkbox.click());
      check(host.textContent?.includes('Included with each message until cleared.') === true, 'persistent mode shows its exact label');
      await tick(() => button('Send fixture').click());
      check(host.textContent?.includes('Included with each message until cleared.') === true && captured.at(-1) === context.ref, 'first persistent send retains and captures source');
      await tick(() => button('Send fixture').click());
      check(host.textContent?.includes('Included with each message until cleared.') === true && captured.at(-1) === context.ref, 'follow-up persistent send keeps the same source');
      persistReportContextSelection('dom-fixture-bot', selection);
      const restored = restoreReportContextSelection('dom-fixture-bot');
      check(restored.keepDiscussing && restored.context?.ref.jobId === context.ref.jobId && restored.context.text === '', 'refresh restoration retains bot-bound ref and mode without report text');
      check(restoreReportContextSelection('other-bot').context === null, 'another bot cannot restore the first bot selection');
      await tick(() => button('Clear').click());
      persistReportContextSelection('dom-fixture-bot', EMPTY_REPORT_CONTEXT_SELECTION);
      check(!host.textContent?.includes('Included with each message until cleared.'), 'Clear removes persistent context immediately');
      await tick(() => button('Send fixture').click());
      check(captured.at(-1) === undefined, 'send after Clear has no report ref');
    } finally {
      flushSync(() => root.unmount());
      host.remove();
      dom.window.close();
    }
  });
});
