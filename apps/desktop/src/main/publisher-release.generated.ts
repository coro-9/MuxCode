// GENERATED FILE — rewritten only by the owner-controlled offline provisioning
// step (scripts/windows/release-sign.mjs provision). Never edit by hand and
// never place private keys, secrets or test keys here: this file is bundled
// into the shipped artifact. Public pins alone do not activate updates:
// separately qualified installer, protected clock and witness are mandatory.
import type { GitHubUpdateSource } from './github-update-discovery.js';

export const PROVISIONED_GITHUB_UPDATE_SOURCE: Readonly<GitHubUpdateSource> = {
  "owner": "coro-9",
  "repository": "MuxCode",
  "publisher": {
    "publicKeyPem": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAiemP2neMlrXgLpbwhumbCPJ3U58mWaiG8uInFhLjZJw=\n-----END PUBLIC KEY-----\n",
    "issuer": "muxcode.release",
    "keyId": "k253c509a3598",
    "maxArtifactBytes": 1073741824
  },
  "publisherSignature": "ed25519-manifest",
  "publisherKeySpkiSha256": "253c509a359840dee56ed5e135a4ec1012d163a890721bf0e2f6c15cfe886880",
  "cdn": {
    "host": "release-assets.githubusercontent.com",
    "pathPrefix": "/github-production-release-asset/1462828461/"
  }
};
