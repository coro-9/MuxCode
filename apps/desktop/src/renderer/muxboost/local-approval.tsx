import * as React from "react";
import { Button } from "../primitives.js";
import { ToolRenderer } from "../tool-timeline.js";
import type { LocalActionApproval, LocalActionBinding } from "../../muxboost/local-action-contracts.js";

/** Same explicit one-choice card semantics and Code Diff renderer as provider approvals. */
export function LocalApprovalCard({card, decide, projectLabel}: {projectLabel?:string;card: LocalActionApproval; decide: (binding: LocalActionBinding, choice: "approve" | "deny")=>Promise<void>}): React.ReactElement {
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState("");
  const submitting=React.useRef(false);
  async function choose(choice: "approve" | "deny") {
    if(submitting.current)return; submitting.current=true;
    setBusy(true); setError("");
    try { await decide(card.binding,choice); }
    catch(e) {setError(e instanceof Error?e.message:String(e));setBusy(false);submitting.current=false;}
  }
  return <section className="approval-card" role="alert" aria-label="Approve local project change">
    <strong>Approval required · {card.binding.action}</strong>
    <p>{card.createsFile?"Create":"Change"} <code>{card.binding.relativePath}</code> · +{card.added} / −{card.removed}</p>
    <p>{card.reason}</p>
    <ToolRenderer event={{invocationId:card.binding.toolInvocationId,kind:"diff",state:"running",title:card.binding.action,diff:card.diff,diffState:'proposed',provenance:'host-event'}}/>
    <small>This is one atomic change. Partial hunk application is unavailable; approval commits the whole proposal.</small>
    <small>Project {projectLabel??card.binding.projectId} · This approval applies once to this exact change.</small>
    <details><summary>Version binding</summary><p>Before: {card.oldHash??"New file"}<br/>After: {card.newHash}<br/>Run: {card.binding.runId}</p></details>
    <div className="row">
      <Button disabled={busy} onClick={()=>void choose("approve")}>{card.createsFile?"Approve create file":"Approve change"}</Button>
      <Button disabled={busy} onClick={()=>void choose("deny")}>Deny</Button>
    </div>
    {busy&&<p role="status">Waiting for Host result…</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
