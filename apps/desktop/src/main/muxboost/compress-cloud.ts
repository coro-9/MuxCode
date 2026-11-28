import type { LocalAssist } from "./assist.js";
import { criticalLogFacts } from "./quality.js";
import { atomicJson, shaText } from "./owned-paths.js";
import { redactSecrets } from "./safety.js";
export interface CloudCompressionInput {
  task: string;
  sourceType: "tool" | "log";
  rawText: string;
  requiredFacts: string[];
}
/** Provider-neutral preparation only. Never intercepts provider-native tool delivery. */
export async function compressForCloud(
  root: string,
  input: CloudCompressionInput,
  assist?: LocalAssist,
  gpu = false,
  signal?: AbortSignal,
): Promise<{
  summary: string;
  requiredFactsPreserved: boolean;
  sourceHash: string;
  rawBytes: number;
  summaryBytes: number;
  truncated: boolean;
}> {
  if (
    Buffer.byteLength(input.rawText) > 1024 * 1024 ||
    input.task.length > 1500 ||
    input.requiredFacts.length > 100
  )
    throw Error("COMPRESSION_LIMIT");
  if (
    redactSecrets(input.rawText) !== input.rawText ||
    redactSecrets(input.task) !== input.task
  )
    throw Error("SECRET_OUTPUT_DENIED");
  if (input.requiredFacts.some((f) => !input.rawText.includes(f)))
    throw Error("UNSUPPORTED_REQUIRED_FACT");
  const sourceHash = shaText(input.rawText),
    facts = criticalLogFacts(input.rawText, input.requiredFacts),
    critical = facts.join("\n");
  let summary =
    Buffer.byteLength(input.rawText) <= 402 ? input.rawText : critical;
  // Exact facts already meet the task in structured logs. Use the Pass 1 helper only for otherwise unstructured output.
  if (!summary && assist) {
    const result = await assist.compressToolOutput(
      { task: input.task, text: input.rawText.slice(0, 64000) },
      gpu,
      signal,
    );
    summary = result.summary;
  }
  if (!summary) summary = input.rawText;
  if (!input.requiredFacts.every((f) => summary.includes(f)))
    summary += "\nVerified critical facts:\n" + critical;
  signal?.throwIfAborted();
  const result = {
    summary,
    requiredFactsPreserved: input.requiredFacts.every((f) =>
      summary.includes(f),
    ),
    sourceHash,
    rawBytes: Buffer.byteLength(input.rawText),
    summaryBytes: Buffer.byteLength(summary),
    truncated: summary !== input.rawText,
  };
  await atomicJson(root, `cache/outputs/${sourceHash}.json`, {
    raw: input.rawText,
    sourceType: input.sourceType,
    result,
  });
  return result;
}
