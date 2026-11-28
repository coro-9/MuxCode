export type CharacterState = 'ready' | 'standby' | 'working' | 'waiting' | 'stopping' | 'stopped' | 'paused' | 'error';
export interface OutputScope {
  projectId: string;
  jobId: string;
  botId: string;
  invocationId: string;
  generation: string | number;
}
/** Only use Host-redacted records. `renderSafe` is not a redaction implementation. */
export interface PublicOutputRow {
  id: string;
  scope: OutputScope;
  kind: 'assistant-text' | 'stdout' | 'stderr' | 'tool-result' | 'status';
  text: string;
  renderSafe: true;
}
/** Brief screen-face outcome glyph: ✓ success, × failure, ♥ greeting.
 * Shown once per distinct `key`, then the face returns to its state. */
export interface CharacterFeedback {
  readonly kind: 'success' | 'failure' | 'heart';
  readonly key: string;
}
export interface CharacterProps {
  name: string;
  roleLabel: string;
  officeLabel?: string;
  state: CharacterState;
  feedback?: CharacterFeedback;
  /** With state 'waiting': the user must answer (face shows '?'). */
  attention?: boolean;
  /** False when MuxBot, this project, or this panel is hidden. */
  active?: boolean;
  animate?: boolean;
  /** Portrait only hides the caption. It does not draw a different mascot. */
  layout?: 'station' | 'portrait';
  scope?: OutputScope;
  outputRows?: readonly PublicOutputRow[];
  /** Use the existing overlay root outside the transformed world when available. */
  overlayRoot?: HTMLElement;
  getViewport?: () => HTMLElement | null;
  onOpenFullOutput?: (scope: OutputScope) => void;
}
export interface CharacterController {
  readonly root: HTMLElement;
  update(props: CharacterProps): void;
  destroy(): void;
  openOutput(): void;
  closeOutput(restoreFocus?: boolean): void;
  repositionOutput(): void;
}
export function selectPublicLines(scope?: OutputScope, rows?: readonly PublicOutputRow[]): string[];
export function mountCharacterV2(host: HTMLElement, props: CharacterProps): CharacterController;
