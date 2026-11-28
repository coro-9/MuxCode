/** Standalone High only. RUN_PROJECT_COMMAND is reserved and is not exposed. */
export type LocalActionType = "APPLY_PATCH" | "WRITE_FILE" | "RUN_PROJECT_COMMAND";
export type LocalActionRequest = {
  action: "APPLY_PATCH"; relativePath: string; patch: string; expectedOldHash: string; reason: string;
} | {
  action: "WRITE_FILE"; relativePath: string; content: string; expectedOldHash?: string; reason: string;
};
export interface LocalActionScope {
  projectId: string;
  localConversationId: string;
  runId: string;
  generation: string;
  /**
   * Optional canonical absolute dir strictly inside the project (MuxBot
   * workspaceBinding.subdir). When present, mutation authority narrows to it.
   * Never renderer-supplied: callers pass paths already realpath-verified.
   */
  scopeRoot?: string;
}
export interface LocalActionBinding extends LocalActionScope {
  toolInvocationId: string;
  approvalId: string;
  action: LocalActionType;
  relativePath: string;
  requestHash: string;
}
export interface LocalActionApproval {
  binding: LocalActionBinding;
  reason: string;
  diff: string;
  oldHash: string | null;
  newHash: string;
  added: number;
  removed: number;
  createsFile: boolean;
}
export interface LocalActionResult {
  binding: LocalActionBinding;
  status: "OK" | "DENIED" | "FAILED" | "CANCELLED";
  error?: string;
  filesChanged: Array<{path: string; oldHash: string | null; newHash: string; added: number; removed: number}>;
  diff?: string;
  /**
   * Who approved an OK mutation. 'user' = explicit Approval Card allow;
   * 'muxcode' = auto-approved by MuxCode under the conversation's
   * Approve-for-me / Full Access policy after full Host validation.
   * The Tool Timeline records 'Approved by MuxCode' for the latter.
   */
  approvedBy?: "user" | "muxcode";
}
