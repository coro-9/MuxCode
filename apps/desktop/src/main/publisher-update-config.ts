import type { PublisherUpdateConfig } from './windows-update-workflow.js';
import type { GitHubUpdateSource } from './github-update-discovery.js';
import { validGitHubSource } from './github-update-discovery.js';
import { PROVISIONED_GITHUB_UPDATE_SOURCE } from './publisher-release.generated.js';

/** Publisher provisioning boundary. A later independently reviewed source change
 * must pin the real PUBLIC key, issuer, feed and artifact directory here. Never
 * load this from package metadata, env, a profile, renderer IPC or the feed itself.
 * Test fixtures import the workflow directly and never populate this constant. */
export const PUBLISHER_UPDATE_CONFIG: Readonly<PublisherUpdateConfig> | null = null;

/** Protected public source/trust pins only, produced solely by the
 * owner-controlled offline provisioning step and revalidated at load. An
 * unprovisioned or malformed generated file fails closed: no update check,
 * download or install can occur. Never renderer, env, profile or wire data. */
export const GITHUB_UPDATE_SOURCE: Readonly<GitHubUpdateSource> | null =
  validGitHubSource(PROVISIONED_GITHUB_UPDATE_SOURCE)
    ? Object.freeze(structuredClone(PROVISIONED_GITHUB_UPDATE_SOURCE))
    : null;
