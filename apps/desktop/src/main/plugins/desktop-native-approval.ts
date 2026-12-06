export const googleProductionClient = '895495946972-epmebsqi1jp60eh418d3gdvsi0rlot3n.apps.googleusercontent.com';

export interface DesktopParameterApproval {
  readonly version: string;
  readonly clientId: string;
  readonly parameterSha256: string;
  readonly provenanceSha256: string;
}

// A release-specific change requires an independently reviewed owner provenance
// receipt for exactly this Google Desktop registration and extractable field.
export const desktopParameterApproval: DesktopParameterApproval | null = {
  version: '1.0.4',
  clientId: googleProductionClient,
  parameterSha256: '478793f7b9f3ec197e16b791704e85d135aeb8b094e1ef46352a1743da7ae83d',
  provenanceSha256: 'ac51bccb323f2c5a0e6627aef0f6ba7a2815f4e2443d1b5d64a70396d15dfdc3',
};
