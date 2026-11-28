import type { MemoryItem, ScoutResult } from "../../muxboost/contracts.js";
import type { FileSummary } from "./memory.js";
import { redactSecrets } from "./safety.js";

/** Only explicit local evidence is accepted. No provider object/history/credential fields. */
export function buildContextPack(input: {
  task: string;
  memory: MemoryItem[];
  scout?: ScoutResult;
  files?: FileSummary[];
  maxBytes?: number;
}): string {
  const max = Math.max(1000, Math.min(16000, input.maxBytes ?? 12000));
  let text =
    "MUXBOOST LOCAL CONTEXT PREVIEW\nNo automatic cloud send. Source excerpts and model summaries may be incomplete.\n";
  let omitted = 0;
  function append(value: string): boolean {
    const safe = redactSecrets(value);
    if (Buffer.byteLength(text + safe) <= max - 300) {
      text += safe;
      return true;
    }
    omitted++;
    return false;
  }
  const sourceLabel = (source: MemoryItem["sources"][number]): string =>
    "path" in source
      ? `${source.path}:${source.lineStart}-${source.lineEnd} sha256:${source.hash}`
      : `visible-message:${source.messageId} sha256:${source.hash}`;
  let task = input.task.slice(0, 1500);
  while (Buffer.byteLength(task) > Math.min(1500, Math.floor(max / 3)))
    task = task.slice(0, -1);
  text += "\nTASK\n";
  append(task + (task.length < input.task.length ? " [truncated]" : "") + "\n");
  for (const [title, cats] of [
    ["CURRENT_STATE", ["CURRENT_STATE", "FACT"]],
    ["USER_REQUIREMENTS", ["USER_REQUIREMENT"]],
    ["DECISIONS", ["DECISION"]],
  ] as const) {
    text += "\n" + title + "\n";
    for (const m of input.memory)
      if (
        (cats as readonly string[]).includes(m.category) &&
        m.origin === "visible-evidence"
      )
        append(`- ${m.text}\n  ${m.sources.map(sourceLabel).join("; ")}\n`);
  }
  text += "\nRELEVANT_SOURCES\n";
  for (const source of input.scout?.selectedSources ?? []) {
    const reference = `- ${sourceLabel(source)}\n`;
    const summary = input.files?.find(
      (f) => f.source.path === source.path && f.source.hash === source.hash,
    );
    if (
      !summary ||
      !append(
        reference +
          "  Local model summary: " +
          summary.summary.slice(0, 800) +
          "\n",
      )
    )
      append(reference);
  }
  text += "\nOPEN_QUESTIONS\n";
  for (const m of input.memory)
    if (m.category === "OPEN_QUESTION" && m.origin === "visible-evidence")
      append(`- ${m.text}\n  ${m.sources.map(sourceLabel).join("; ")}\n`);
  for (const question of input.scout?.openQuestions ?? [])
    append("- " + question.slice(0, 300) + "\n");
  if (omitted)
    text += `\n[${omitted} entries omitted to respect the context budget.]\n`;
  return text;
}
