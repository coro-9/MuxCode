// Await the CJS setup's main import before Electron emits ready.
import {createRequire} from 'node:module';
await createRequire(import.meta.url)('./launch.cjs');
