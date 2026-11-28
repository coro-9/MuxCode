// Preserve approved source; extract original tile via saved geometry.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const result = spawnSync(process.env.MUXCODE_ICON_PYTHON || 'python',
  [fileURLToPath(new URL('./tile-assets.py', import.meta.url))],
  { stdio: 'inherit', timeout: 120000 });
if (result.error) throw result.error;
if (result.status !== 0) throw new Error(`Icon generation failed: ${result.status}`);
