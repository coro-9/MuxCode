/** One MAIN-only admission domain for IPC and timer/native work. Taking the
 * hold and starting work are synchronous, so there is no idle-to-admit gap. */
export class UpdateWorkAdmission {
  private count = 0;
  private generation = 0;
  private locked = false;
  get active(): number { return this.count; }
  get epoch(): number { return this.generation; }
  get held(): boolean { return this.locked; }
  changed(): void {
    if (!Number.isSafeInteger(++this.generation)) throw Error('UPDATE_ACTIVITY_OVERFLOW');
  }
  enter(): () => void {
    if (this.locked) throw Error('UPDATE_RESTART_PENDING');
    this.count++; this.changed();
    let done = false;
    return () => { if (!done) { done = true; this.count--; this.changed(); } };
  }
  tryEnter(): (() => void) | null { return this.locked ? null : this.enter(); }
  hold(): () => void {
    if (this.locked || this.count !== 0) throw Error('UPDATE_WORK_BUSY');
    this.locked = true;
    let done = false;
    return () => { if (!done) { done = true; this.locked = false; } };
  }
}
export const updateWorkAdmission = new UpdateWorkAdmission();
