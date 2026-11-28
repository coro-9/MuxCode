/** A MAIN-owned terminal fact. It never authorizes recovery or a replay. */
export class MuseTurnInterrupted extends Error {
  readonly code = 'transport';
  constructor() {
    super('Muse stopped unexpectedly. This turn may be incomplete. Reconnect, check its outcome, then decide whether to send again.');
  }
}
