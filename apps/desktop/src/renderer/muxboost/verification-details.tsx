import * as React from "react";
import type { LocalVerificationDetails } from "../../muxboost/verification-contracts.js";
export function VerificationDetails({
  value,
}: {
  value?: LocalVerificationDetails;
}): React.ReactElement | null {
  if (!value) return null;
  const r = value.final;
  return (
    <details className="mb-tool" aria-label="Local verification">
      <summary>
        {r.status === "PASS"
          ? r.checksPassed
            ? `Verified locally · ${r.checksPassed} checks passed`
            : "Local verification · no applicable evidence checks"
          : `Local verification · ${r.issues.length} unresolved ${r.issues.length === 1 ? "issue" : "issues"}`}
      </summary>
      {r.status !== "PASS" && (
        <p role="status">Local verification found unresolved issues</p>
      )}
      <p>
        Checks cover source and tool evidence and tracked requirements. Semantic
        correctness is not guaranteed. {r.durationMs.toFixed(1)} ms.
      </p>
      {r.issues.map((i, n) => (
        <p key={n}>
          {i.code}: {i.message}
          {i.evidence && <small> {i.evidence}</small>}
        </p>
      ))}
      <p>
        {value.revised ? "High revised once." : "High draft retained."}{" "}
        {value.diagnostic}
      </p>
      {value.critic.status !== "OFF" && (
        <details>
          <summary>
            Experimental Eco critic · {value.critic.status} ·{" "}
            {value.critic.issues.length} advisory issues ·{" "}
            {(value.critic.durationMs / 1000).toFixed(2)}s
          </summary>
          {value.critic.issues.map((i, n) => (
            <p key={n}>
              {i.type}: {i.message}
            </p>
          ))}
          <p>{value.critic.diagnostic}</p>
        </details>
      )}
    </details>
  );
}
