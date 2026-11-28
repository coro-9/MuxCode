/** Compiled update authority identity. The release tool may write a protected
 * production bridge pin after elevated install qualification. This source
 * remains unprovisioned until that exact package and bootstrap qualify. */
export type WindowsAuthorityPins = Readonly<{
  readonly bridgeSha256: string;
  readonly issuer: string;
  readonly policyRootPublicKeyPem: string;
} & ({
  readonly deployment: 'production';
} | {
  readonly deployment?: 'qualification';
  readonly installationId: string;
  readonly binding: string;
})>;
export const WINDOWS_UPDATE_AUTHORITY: WindowsAuthorityPins | null = {
  "deployment": "production",
  "bridgeSha256": "0f74e5d97c5f1e11b77a11f6e1fe516d2fd2175c754171e443c5cd5acacf8530",
  "issuer": "muxcode.release",
  "policyRootPublicKeyPem": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA8iUTTpncrUovfJ3aEirbd6ORs9XkGq/SY6uB+HajbQg=\n-----END PUBLIC KEY-----\n"
};
