import { readFileSync } from 'node:fs';
import { requirePublisherOAuth } from '../../apps/desktop/src/main/plugins/registration.ts';

if (process.argv.length !== 3) throw Error('Expected a desktop package.json.');
const manifest = JSON.parse(readFileSync(process.argv[2], 'utf8'));
requirePublisherOAuth(manifest.config?.publisherOAuth);
console.log('Publisher OAuth public client ID format verified. Confirm provider approval and live consent separately.');
