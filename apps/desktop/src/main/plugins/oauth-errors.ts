// OAuth responses and local I/O exceptions may contain account or credential
// data. Only these fixed protocol categories cross the MAIN process boundary.
const publicCodes = new Set([
  'access_denied', 'authorization_declined', 'authorization_pending',
  'bad_verification_code', 'device_flow_disabled', 'expired_token',
  'incorrect_client_credentials', 'incorrect_device_code', 'interaction_required',
  'invalid_client', 'invalid_grant', 'invalid_request', 'invalid_scope',
  'redirect_uri_mismatch', 'server_error', 'slow_down', 'temporarily_unavailable',
  'unauthorized_client', 'unsupported_grant_type', 'unsupported_response_type',
]);

export function oauthErrorCode(value: unknown): string {
  return typeof value === 'string' && publicCodes.has(value) ? value : 'provider_error';
}

export function refreshFailureReason(code: unknown, detail?: unknown): string {
  if (code === 'invalid_grant' && detail === 'Token has been expired or revoked.')
    return 'invalid_grant: Token has been expired or revoked.';
  return oauthErrorCode(code);
}

export function storedRefreshReason(reason: string): string {
  const separator = reason.indexOf(': ');
  return separator < 0 ? oauthErrorCode(reason)
    : refreshFailureReason(reason.slice(0, separator), reason.slice(separator + 2));
}
