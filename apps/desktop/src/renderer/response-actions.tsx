import {en} from './locales/en.js';
import {ar} from './locales/ar.js';
import type {
  ResponseOrigin,
  ResponseRating,
  ProviderId,
} from "@muse-code-desktop/shared-contracts";
import { Icon } from "./primitives.js";
import {useState} from 'react';
type Response = {
  localOnlyHistory?: 'legacy';
  id: string;
  role: string;
  state: string;
  text: string;
  responseOrigin?: ResponseOrigin;
  work?: readonly unknown[];
};
export function retryEligibility(
  message: Response,
  turns: readonly Response[],
  providerId: ProviderId,
  modelId: string | null,
  busy: boolean,
): { allowed: boolean; reason: string; prompt?: string } {
  const blocked = (reason: string) => ({ allowed: false, reason });
  if (message.localOnlyHistory) return blocked('Pre-update messages stay on this device. You can write a new request in this chat.');
  if (busy) return blocked("Wait for the current work to finish.");
  if (message.role !== "assistant" || message.state !== "completed")
    return blocked(
      "Only a completed response with a verified safe origin can be retried.",
    );
  const origin = message.responseOrigin;
  if (!origin)
    return blocked("This saved response has no verified retry provenance.");
  if (origin.replaySafety === "tools-or-approval" || message.work?.length)
    return blocked(
      "Tools or approvals may have changed files. Repeating this turn is disabled.",
    );
  if (origin.hadAttachments)
    return blocked(
      "Original attachments must be selected again before sending.",
    );
  if (origin.providerId !== providerId || origin.modelId !== modelId)
    return blocked("Select the original provider and model before retrying.");
  if (turns.at(-1)?.id !== message.id)
    return blocked(
      "Only the latest response can be retried without rewriting later history.",
    );
  const index = turns.findIndex((t) => t.id === message.id),
    user = turns[index - 1];
  if (
    !user || user.localOnlyHistory ||
    user.role !== "user" ||
    user.id !== origin.userMessageId ||
    !user.text.trim()
  )
    return blocked("The original user request is unavailable.");
  if (/(?:^|\s)[/$][a-z0-9_][a-z0-9:_-]*/i.test(user.text))
    return blocked(
      "Select the current provider Skill again before repeating this task.",
    );
  return {
    allowed: true,
    reason:
      "Review and confirm a new submission of the original request. Tools may run again under current permissions.",
    prompt: user.text,
  };
}
export function ResponseActions({
  rating,
  busy,
  onRate,
  onRegenerate,
  retryReason,
  rtl=false,
  onExportResponse,
}: {
  rating?: ResponseRating;
  busy: boolean;
  onRate: (rating: ResponseRating | null) => void;
  onRegenerate?: () => void;
  retryReason: string;
  rtl?: boolean;
  onExportResponse?:()=>Promise<{saved?:boolean;cancelled?:boolean}>;
}): React.ReactElement {
  const t=rtl?ar:en;
  const [exporting,setExporting]=useState(false),[exportNotice,setExportNotice]=useState('');
  return (
    <span className="response-actions" aria-label={t.responseActions}>
      {onExportResponse&&<button type="button" className="msg-copy response-export" disabled={busy||exporting} aria-label="Export response as TXT" title="Save this response text. This is not a verified workspace file." onClick={()=>{setExporting(true);setExportNotice('');void onExportResponse().then(r=>setExportNotice(r.cancelled?'Export cancelled':r.saved?'Response text exported · not a workspace file':''),()=>setExportNotice('Could not export this saved response. Try again.')).finally(()=>setExporting(false));}}>{exporting?'Saving…':'Export response as TXT'}</button>}
      {exportNotice&&<span className="response-export-status" role="status">{exportNotice}</span>}
      <button
        type="button"
        className="msg-copy"
        aria-label={t.retryResponse}
        title={retryReason}
        disabled={!onRegenerate || busy}
        onClick={onRegenerate}
      >
        <Icon name="refresh" size={14} />
      </button>
      <button
        type="button"
        className="msg-copy"
        aria-label={t.responseHelpful}
        title={t.responseHelpful}
        aria-pressed={rating === "positive"}
        disabled={busy}
        onClick={() => onRate(rating === "positive" ? null : "positive")}
      >
        <Icon name="thumbs-up" size={14} />
      </button>
      <button
        type="button"
        className="msg-copy"
        aria-label={t.responseNotHelpful}
        title={t.responseNotHelpful}
        aria-pressed={rating === "negative"}
        disabled={busy}
        onClick={() => onRate(rating === "negative" ? null : "negative")}
      >
        <Icon name="thumbs-down" size={14} />
      </button>
    </span>
  );
}
