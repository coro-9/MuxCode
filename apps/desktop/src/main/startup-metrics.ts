import { writeFile } from "node:fs/promises";
import { join } from "node:path";
/** Local timing only: no prompts, identifiers, paths, account data or telemetry. */
const marks: Array<{ phase: string; elapsedMs: number }> = [];
let directory: string | undefined;
let tail: Promise<unknown> = Promise.resolve();
export function startupMark(phase: string): void {
  if (marks.some((m) => m.phase === phase)) return;
  marks.push({ phase, elapsedMs: Math.round(process.uptime() * 1000) });
  if (directory) {
    const file = join(directory, "startup-timing.json"),
      text = JSON.stringify({ version: 1, marks }, null, 2);
    tail = tail
      .then(
        () => writeFile(file, text),
        () => writeFile(file, text),
      )
      .catch(() => undefined);
  }
}
export function startupMetricsDirectory(path: string): void {
  directory = path;
}
startupMark("main-module");
