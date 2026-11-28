// Remediation-4 live migration driver — SUPPORTED CODE ONLY.
// store.load() = the production restart path (reconciles stale terminal-job
// package projections + writes work-package-recovered events);
// store.upgradeProjectWorkGraph = the durable future-graph migration law.
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from '../apps/desktop/src/main/muxbot/store.js';

const file = process.argv[2]!;
const projectId = process.argv[3]!;
const inner = new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK });
const store = new MuxBotStore(inner, {});
const before = await store.load();
const staleBefore = before.jobs
  .filter((j) => j.workGraph && ['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown'].includes(j.state))
  .map((j) => ({ jobId: j.id, state: j.state, nonterminal: Object.entries(j.workGraph!.packages).filter(([, p]) => !['completed', 'failed', 'cancelled', 'skipped'].includes(p.state)).map(([t, p]) => `${t}:${p.state}`) }))
  .filter((x) => x.nonterminal.length > 0);
const upgraded = await store.upgradeProjectWorkGraph(projectId);
const after = (await store.projectDetail(projectId)).project;
console.log(JSON.stringify({
  staleProjectionsAtLoad: staleBefore,
  upgrade: upgraded,
  graphVersion: after.workGraph?.version ?? null,
  packets: after.workGraph?.packets.map((p) => ({ taskId: p.taskId, activation: p.activation ?? null })) ?? [],
}, null, 1));
