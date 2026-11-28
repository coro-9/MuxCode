// F11 wiring contract — replay controls stack ABOVE the Office scene, never
// beside it. Astra's live measurement: at 1280×800 the row-flex wrapper gave
// .mb-replay 1020px of 1032px and the world ~11.7px. The fix makes the wrap
// a COLUMN in replay mode, with the world + drawer in a row .mb-scene-body
// that keeps its own width. Live geometry at 1280×800 is verified in the
// acceptance pass — these assertions pin the source wiring that produced it.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ws = readFileSync('apps/desktop/src/renderer/muxbot/workspace.tsx', 'utf8');
const css = readFileSync('apps/desktop/src/renderer/styles.css', 'utf8');

describe('F11 — replay layout wiring', () => {
  it('replay mode renders the wrap as a column, ReplayBar above the scene body', () => {
    assert.ok(ws.includes("'mb-scene-wrap mb-scene-replay'"), 'replay wrap carries the column class');
    // ReplayBar precedes the scene body in markup — it consumes vertical
    // space, never horizontal scene width.
    const barAt = ws.indexOf('<ReplayBar');
    const bodyAt = ws.indexOf('mb-scene-body');
    assert.ok(barAt > 0 && bodyAt > barAt, 'ReplayBar renders before .mb-scene-body');
    // Wave 1 gives every view the same drawer at the workspace level.
    assert.equal((ws.match(/<ContextDrawer\b/g)??[]).length,1,'no competing scene drawer');
    assert.ok(ws.indexOf('<div className="mb-main">')<ws.indexOf('<ContextDrawer'),'drawer is hosted by the shared viewport');
  });

  it('CSS: replay wrap is column; scene body is the row host the drawer anchors to', () => {
    assert.ok(/\.mb-scene-wrap\.mb-scene-replay\s*\{[^}]*flex-direction:\s*column/.test(css), 'column wrap in replay');
    assert.ok(/\.mb-scene-body\s*\{[^}]*display:\s*flex/.test(css), 'scene body is the row flex host');
    assert.ok(/\.mb-scene-body\s*\{[^}]*min-width:\s*0/.test(css), 'scene body can shrink, not the world');
    assert.ok(/\.mb-scene-body\s*\{[^}]*flex:\s*1 1 auto/.test(css), 'scene body owns the remaining height');
  });
});

// LOW-02 — a nowrap recorded-reason button (2618px at 1002×795) widened the whole
// Mission Control surface, and the telemetry column shrank to ~230-265px.
// Native geometry is verified separately; these pin the presentation wiring.
describe('LOW-02 — Trading telemetry stays inside Mission Control', () => {
  const trading = readFileSync('apps/desktop/src/renderer/muxbot/trading.tsx', 'utf8');
  it('telemetry section carries its presentation hook without changing its accessible name', () => {
    assert.ok(trading.includes('<section className="trading-telemetry" aria-label="Trading Mission Control">'));
  });
  it('recorded event labels wrap within the column', () => {
    const rule = css.match(/\.trading-telemetry ul \.btn\s*\{([^}]*)\}/)?.[1] ?? '';
    assert.match(rule, /white-space:\s*normal/); assert.match(rule, /overflow-wrap:\s*anywhere/); assert.match(rule, /max-width:\s*100%/);
  });
  it('telemetry gets a readable column, then stacks under Activity in narrow Mission Control containers', () => {
    const wide = css.indexOf('.mc-bottom:has(.trading-telemetry) { grid-template-columns: minmax(0, 1.25fr) minmax(360px, 1fr); }');
    assert.ok(wide > 0 && wide < css.indexOf('@container (max-width: 960px)'), 'two-column allocation precedes the stacking query so the query wins');
    assert.match(css, /@container \(max-width: 960px\)\s*\{\s*\.mc-bottom:has\(\.trading-telemetry\)\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);?\s*\}\s*\}/);
    assert.match(css, /\.mc-root\s*\{[^}]*container-type:\s*inline-size/, 'Mission Control remains the query container');
  });
  it('overflow is contained by wrapping, never by hiding evidence or zooming', () => {
    assert.doesNotMatch(css, /\.(mc-root|mc-bottom|trading-telemetry)[^{]*\{[^}]*overflow(-x)?:\s*hidden/);
    assert.doesNotMatch(css, /\.trading-telemetry[^{]*\{[^}]*(zoom|text-overflow|display:\s*none)/);
  });
});
