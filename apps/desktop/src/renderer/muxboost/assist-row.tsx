import * as React from "react";
import type { TurnAssistResult } from "../../muxboost/pass2-contracts.js";
export function AssistRow({
  result,
  onCopy,
}: {
  result?: TurnAssistResult;
  onCopy?: (text: string) => void;
}): React.ReactElement | null {
  if (!result || result.status === "off" || result.status === "cancelled")
    return null;
  if (result.status === "unavailable")
    return (
      <p className="muted" role="status">
        MuxBoost assist unavailable — sending original request
      </p>
    );
  const s = result.supplement;
  if (!s) return null;
  return (
    <aside
      aria-label="MuxBoost local preparation"
      style={{
        fontSize: 12,
        padding: "8px 12px",
        borderInlineStart: "2px solid var(--border)",
        marginBlock: 8,
        overflowWrap: "anywhere",
      }}
    >
      <details>
        <summary>
          MuxBoost prepared context ·{" "}
          {s.engineUsed === "eco"
            ? "Eco"
            : s.engineUsed === "high"
              ? "High"
              : "Deterministic"}{" "}
          · {s.sources.length} {s.sources.length === 1 ? "source" : "sources"} ·{" "}
          {(s.byteCount / 1024).toFixed(1)} KiB ·{" "}
          {((result.metrics?.prepDurationMs ?? 0) / 1000).toFixed(2)}s · Preview
          only
        </summary>
        <p className="muted">
          Prepared locally. This supplement was not sent to the provider. Your
          original message is preserved in the provider request.
        </p>
        <ul>
          {s.sources.map((source) => (
            <li key={`${source.path}:${source.lineStart}`}>
              {source.path}:{source.lineStart}–{source.lineEnd} ·{" "}
              {source.authority}
            </li>
          ))}
        </ul>
        {s.memory.length > 0 && (
          <details>
            <summary>Memory used ({s.memory.length})</summary>
            <ul>
              {s.memory.map((m) => (
                <li key={m.id}>
                  {m.category}: {m.text}
                </li>
              ))}
            </ul>
          </details>
        )}
        <pre
          style={{ whiteSpace: "pre-wrap", maxHeight: 320, overflow: "auto" }}
        >
          {s.textForProvider}
        </pre>
        {s.truncated && (
          <p>Some entries were omitted to fit the context budget.</p>
        )}
        {onCopy && (
          <button type="button" onClick={() => onCopy(s.textForProvider)}>
            Copy MuxBoost context
          </button>
        )}
      </details>
    </aside>
  );
}
