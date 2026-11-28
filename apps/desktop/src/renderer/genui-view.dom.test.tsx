import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import type { GenUIViewChoiceContinue } from '../shared/genui-view.js';
import { GenUIView } from './genui-view.js';

const view = { version: 1 as const, id: 'choice-card', title: 'Next step', blocks: [{
  id: 'next', type: 'choice' as const, mode: 'single' as const, prompt: 'What should happen next?',
  options: [{ id: 'inspect', label: 'Inspect result', actionText: 'Review the output' }, { id: 'summarize', label: 'Summarize result' }],
}] };

describe('GenUI choice mounted DOM behavior', () => {
  it('keeps equal-content selection, rejects a detached stale card, and sends one acknowledged preview', async () => {
    const { JSDOM } = createRequire(`${process.cwd()}/package.json`)('jsdom') as { JSDOM: new (url: string, options: object) => { window: Window & typeof globalThis; close(): void } };
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' });
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Event', 'MouseEvent', 'Node'] as const;
    const previous = new Map<string, PropertyDescriptor | undefined>(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: dom.window }, document: { configurable: true, value: dom.window.document },
      navigator: { configurable: true, value: dom.window.navigator }, HTMLElement: { configurable: true, value: dom.window.HTMLElement },
      HTMLInputElement: { configurable: true, value: dom.window.HTMLInputElement }, Event: { configurable: true, value: dom.window.Event },
      MouseEvent: { configurable: true, value: dom.window.MouseEvent }, Node: { configurable: true, value: dom.window.Node },
    });
    const [{ createRoot }, { flushSync }] = await Promise.all([import('react-dom/client'), import('react-dom')]);
    const host = document.createElement('main'); document.body.append(host);
    const root = createRoot(host);
    let resolveAdmission: ((accepted: boolean) => void) | undefined;
    let calls = 0;
    let captured: GenUIViewChoiceContinue | undefined;
    const onContinue = (payload: GenUIViewChoiceContinue): Promise<boolean> => {
      calls++; captured = payload;
      return new Promise(resolve => { resolveAdmission = resolve; });
    };
    const tick = async (fn: () => void): Promise<void> => { flushSync(fn); await new Promise(resolve => setTimeout(resolve, 0)); };
    const radio = (index: number): HTMLInputElement => host.querySelectorAll<HTMLInputElement>('input[type="radio"]')[index]!;
    const continueButton = (): HTMLButtonElement => Array.from(host.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Continue')!;
    try {
      flushSync(() => root.render(<GenUIView spec={view} messageId="message-1" onChoiceContinue={onContinue}/>));
      await tick(() => radio(0).click());
      assert.equal(radio(0).checked, true);
      assert.match(host.textContent ?? '', /Will continue withInspect result — Review the output/);

      const detachedButton = continueButton();
      await tick(() => root.render(<GenUIView spec={structuredClone(view)} messageId="message-1" onChoiceContinue={onContinue}/>));
      assert.equal(radio(0).checked, true, 'equal content preserves the local selection');
      await tick(() => root.render(<GenUIView spec={view} messageId="message-2" onChoiceContinue={onContinue}/>));
      detachedButton.click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(calls, 0, 'a detached stale card cannot continue');

      await tick(() => radio(0).click());
      const activeContinue = continueButton();
      activeContinue.click(); activeContinue.click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(calls, 1, 'duplicate clicks during admission submit once');
      assert.equal(activeContinue.disabled, true, 'Continue is disabled during host admission');
      assert.equal(captured?.messageId, 'message-2');
      assert.equal(captured?.viewId, 'message-2:choice-card');
      assert.equal(captured?.viewVersion, 1);
      assert.deepEqual(captured?.selected, [{ optionId: 'inspect', label: 'Inspect result', actionText: 'Review the output' }]);
      resolveAdmission?.(true);
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.match(host.textContent ?? '', /Added for review in the composer/);
      assert.match(host.textContent ?? '', /normal Send control/);
      assert.doesNotMatch(host.textContent ?? '', /sent successfully/i);
    } finally {
      flushSync(() => root.unmount()); host.remove(); dom.window.close();
      for (const key of keys) {
        const descriptor = previous.get(key);
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
      }
    }
  });
});
