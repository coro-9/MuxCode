import { api } from '@electron-forge/core';
import { resolve, relative, isAbsolute } from 'node:path';
import { loadMakeTargets } from './forge-config.mjs';
import { validateSourceInputs } from './package-input-policy.mjs';
import { validatePackagedInputs } from './validate-package-inputs.mjs';
import { makeWindowsDistributables } from './forge-make-order.mjs';
const [action, requested] = process.argv.slice(2);
if (!['package', 'make'].includes(action) || !requested)
  throw Error('Expected package|make and an output directory.');
const dir = resolve('apps/desktop'),
  outDir = resolve(requested),
  rel = relative(resolve(dir, 'out'), outDir);
if (
  !rel ||
  rel.startsWith('..') ||
  isAbsolute(rel) ||
  !rel.startsWith('muxcode-')
)
  throw Error('Output must be a new MuxCode run under apps/desktop/out.');
if (action === 'package') validateSourceInputs(dir);
else await validatePackagedInputs(resolve(outDir, 'MuxCode-win32-x64'));
const options = {
  dir,
  outDir,
  platform: 'win32',
  arch: 'x64',
  interactive: false,
};
if (action === 'package') await api.package(options);
else {
  // Keep effective absolute icon/template paths and complete Squirrel's
  // app-directory mutation before ZIP reads the final audited payload.
  await makeWindowsDistributables(options => api.make(options), options, loadMakeTargets());
}
