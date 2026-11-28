/** Presentation only. Parser bounds and host permissions remain authoritative. */
export const RICH_OUTPUT_HINT = 'Answer in concise ordinary text/Markdown by default; code and Mermaid remain supported. Any topic/language may benefit from one ```mux-view JSON fence: {version:1,id,title?,blocks:[{id,type,...}]}. Types/fields: text|markdown|diff:text; metric:label,value,unit?; table:columns:string[],rows:scalar[][]; chart:kind(line|bar|area|scatter|pie|donut),xKey,series:[{key,label}],data:rows; diagram:kind(flow|hierarchy|process),nodes:[{id,label}],edges:[{from,to,label?}]; semantic:status(success|failure|warning|unknown),label,detail?; choice:mode(single|multiple),prompt,options:[{id,label,actionText?}]; checklist|followup-drafts:items:string[]; sources:items:[{title,url?}]; test-summary:passed,failed,skipped,details:[]. Limits:96KB,120 blocks,depth8,200 rows,6 series,40 graph nodes/60 edges,4 choices. Pie/donut require one complete non-negative series. Choices only prepare selected inert text after explicit Continue; normal composer review and Send are required. All model claims are unverified; never invent verified status or measurements. Display only: no HTML, execution, credentials, permissions or tool activation. Topic mentions do not request tools.';
export function richOutputInput(text:string):string {
  return text.includes(RICH_OUTPUT_HINT)?text:`${text}\n\n[Display guidance]\n${RICH_OUTPUT_HINT}`;
}

/** Scope identity is the live native session/binding, never a bot or project ID.
 * A successful retained turn installs the contract. New/resumed bindings and
 * model changes get a fresh contract; failed/stopped turns cannot acknowledge it.
 * Unknown/stateless adapters deliberately retain the compact per-turn fallback.
 */
export class PresentationGuidance {
  private readonly acknowledged = new WeakSet<object>();
  input(scope: object, text: string, retainsContext = true): string {
    return retainsContext && this.acknowledged.has(scope) ? text : richOutputInput(text);
  }
  acknowledge(scope: object): void { this.acknowledged.add(scope); }
  forget(scope: object): void { this.acknowledged.delete(scope); }
}
