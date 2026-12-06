/** A read-only invocation of the pinned bridge failed before it supplied evidence. */
export class UpdateAuthorityReadUnavailable extends Error {
  constructor() { super('authority-observation'); }
}
