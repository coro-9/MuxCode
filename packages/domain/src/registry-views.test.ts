// Renderer-safety guard: registry-views must never pull node:crypto (the
// browser bundle has no Node builtins). Behavior is covered through the
// projects.js re-export; this file pins the isolation itself.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blankRegistry, addProject } from './projects.js';
import { orderedProjects } from './registry-views.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('registry-views renderer isolation', () => {
  it('ships no node:crypto (or any node:) import in source or dist', () => {
    // Comments may name the forbidden module; imports may not.
    const importRe = /(?:from|import\(|require\()\s*['"]node:[^'"]*['"]/;
    for (const f of ['../src/registry-views.ts', './registry-views.js']) {
      const text = readFileSync(join(here, f), 'utf8');
      assert.ok(!importRe.test(text), `${f} imports a node builtin`);
    }
  });

  it('orders through the direct renderer import path', () => {
    let reg = blankRegistry();
    // blankRegistry comes from projects.js here (test-only); the renderer
    // passes its bridge snapshot, which is structurally identical.
    const a = addProject(reg, 'D:\\a');
    reg = a.registry;
    assert.deepEqual(orderedProjects(reg).map((p) => p.id), [a.project.id]);
  });
});
