/** Trusted host-authored notices attached to system messages. */
export interface FileWatchNotice {
  readonly kind: 'file-watch';
  readonly taskId: string;
  readonly eventId: string;
  readonly displayName: string;
  readonly sentAt: string;
  readonly before: {size: number; modifiedAt: string};
  readonly after: {size: number; modifiedAt: string};
}

export interface StudioReportNotice {
  /** Newly delivered notices inherit the originating job's MAIN-assigned version. */
  readonly workspaceReadPolicyVersion?: 1;
  readonly kind: 'studio-report';
  readonly eventId: string;
  readonly reportVersion: string;
  readonly deliveryKey: string;
  /** Host-generated recipient grant generation. */
  readonly routeId: string;
  readonly projectId: string;
  readonly officeId: string;
  readonly jobId: string;
  readonly projectName: string;
  readonly officeName: string;
  readonly title: string;
  readonly status: 'completed';
  readonly sourceAt: string;
  readonly sentAt: string;
  readonly summary: string;
  readonly provenance: { readonly stepIds: readonly string[] };
}

export interface StudioReportRecipient {
  readonly botId: string;
  readonly name: string;
  readonly eligible: true;
}
export interface StudioReportRouteView {
  readonly projectId: string;
  readonly officeId: string;
  readonly officeName: string;
  /** Persisted choice is echoed even while the recipient is unavailable. */
  readonly route: { readonly botId: string; readonly botName: string | null; readonly eligible: boolean; readonly lastDeliveredAt: string | null } | null;
  readonly recipients: readonly StudioReportRecipient[];
}
export interface StudioReportOpenResult { readonly projectId: string; readonly officeId: string; readonly jobId: string }
export interface StudioReportFetchResult {
  readonly projectId: string; readonly officeId: string; readonly jobId: string;
  readonly projectName: string; readonly officeName: string; readonly title: string;
  readonly status: 'completed'; readonly sourceAt: string; readonly summary: string;
  readonly provenance: { readonly stepIds: readonly string[] };
}

/** Explicit, host-minted report selection. IDs are references, never authority. */
export interface StudioReportContextRef {
  readonly messageId:string; readonly projectId:string; readonly officeId:string; readonly jobId:string;
  readonly reportVersion:string; readonly routeId:string; readonly sourceHash:string;
}
export interface StudioReportContext {
  readonly ref:StudioReportContextRef;
  readonly title:string; readonly text:string; readonly truncated:boolean;
  readonly sourceAt:string;
}

/** Coding conversation forwarding remains inside the independent Personal
 * inbox. No provider session identifier is ever persisted in this notice. */
interface CodingNoticeBase {
  readonly eventId: string;
  readonly routeId: string;
  readonly conversationId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly title: string;
  readonly runId: string;
  readonly sourceAt: string;
  readonly sentAt: string;
  readonly summary: string;
}
export interface CodingCompletionNotice extends CodingNoticeBase {
  readonly kind: 'coding-completed';
  readonly status: 'completed';
}
export interface CodingApprovalNotice extends CodingNoticeBase {
  readonly kind: 'coding-approval';
  readonly approvalId: string;
  readonly status: 'pending' | 'resolved' | 'expired';
}
export type CodingNotice = CodingCompletionNotice | CodingApprovalNotice;
export type CodingNoticeDraft = CodingNotice extends infer Notice
  ? Notice extends CodingNotice ? Omit<Notice, 'sentAt'> : never
  : never;
export interface CodingRouteLease {
  readonly conversationId: string;
  readonly projectId: string;
  readonly botId: string;
  readonly routeId: string;
}
export interface CodingRouteView {
  readonly conversationId: string;
  readonly projectId: string;
  readonly title: string;
  readonly route: { readonly botId: string; readonly botName: string | null; readonly eligible: boolean } | null;
  readonly recipients: readonly { readonly botId: string; readonly name: string; readonly eligible: true }[];
}
export interface CodingNoticeTarget {
  readonly conversationId: string;
  readonly projectId: string;
  readonly status: 'completed' | 'pending' | 'resolved' | 'expired';
}
