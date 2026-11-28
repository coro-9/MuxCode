import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MuxBotDetail, MuxBotTemplateId } from '../../muxbot/contracts.js';
import { ResultsPanel } from './results.js';
import { TabsRow } from './workspace.js';
import type { MuxBotState } from './state.js';

const templates: readonly { readonly id: MuxBotTemplateId; readonly toolTabs: { id: string; label: string }[] }[] = [
  { id: 'coding', toolTabs: [{ id: 'output', label: 'Output' }, { id: 'files', label: 'Files' }, { id: 'tests', label: 'Tests' }] },
  { id: 'blank', toolTabs: [{ id: 'output', label: 'Output' }] },
  { id: 'trading', toolTabs: [{ id: 'output', label: 'Output' }, { id: 'trading-lab', label: 'Trading' }] },
];

function detail(templateId: MuxBotTemplateId): MuxBotDetail {
  return {
    project: { id: `project-${templateId}`, name: 'Studio', templateId },
    jobs: [],
    invocations: [],
    offices: [],
    bots: [],
  } as unknown as MuxBotDetail;
}

function resultsTabMarkup(toolTabs: { id: string; label: string }[]): string {
  return renderToStaticMarkup(h(TabsRow, {
    view: 'output',
    toolTabs,
    toolsOpen: false,
    activeJobs: 0,
    showTools: true,
    onOpen: () => undefined,
    onToolsToggle: () => undefined,
  }));
}

test('Results remains a named workspace tab for Coding, Custom Studio, and Trading', () => {
  for (const template of templates) {
    const html = resultsTabMarkup(template.toolTabs);
    assert.match(html, /aria-label="Workspace views"/);
    assert.match(html, /<button type="button" class="mb-tab active" aria-current="page"[^>]*>Results<\/button>/, `${template.id} tab`);
    if (template.id === 'trading') assert.match(html, />Trading<\/button>/);
  }
});

test('Results presents an empty Studio state without Personal recipient configuration', () => {
  for (const templateId of ['coding', 'blank', 'trading'] as const) {
    const html = renderToStaticMarkup(h(ResultsPanel, {
      state: { api: null, deltas: {} } as unknown as MuxBotState,
      detail: detail(templateId),
    }));
    assert.match(html, /Reports and original evidence for this Studio/);
    assert.match(html, /A Personal recipient is optional/);
    assert.match(html, /No retained runs match these filters/);
  }
});
