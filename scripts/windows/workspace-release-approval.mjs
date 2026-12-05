import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const historical = new Set(['1.0.0', '1.0.1', '1.0.2']);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Each receipt covers actual destinations, user consent and data retention for
// the named path, including derived content. The publisher keeps the evidence
// privately. Future approvals enter only through a reviewed source change.
export const workspaceFlows = Object.freeze([
  'connection-identity-and-human-ui',
  'codex-copilot-and-mcp-connector-tools',
  'local-native-connector-and-optional-review',
  'personal-gmail-and-drive-host-tools',
  'personal-provider-interpretation-and-summary',
  'history-resume-memory-and-provider-switch',
  'bot-channel-delivery-and-background-tasks',
]);
const reviewedWorkspaceReleases = Object.freeze([
  {
    "version": "1.0.3",
    "accessMode": "existing-grants-and-web",
    "googleDesktopClientId": "895495946972-epmebsqi1jp60eh418d3gdvsi0rlot3n.apps.googleusercontent.com",
    "sourceCommit": "653b5efceffd02a8e81e276bb248f59640322439",
    "asarSha256": "b8b276aaf78dff35b18db0482893bbf4d3b6c9a4d0ced63b454601c569fb46c8",
    "executableSha256": "1e662391208c14a7f08e34f236e16947cd69df64c7d38ef07cd1a63ca762d762",
    "mainBundleSha256": "ff89401d7ce09fdb6daa20c68fbf2f10c77c32d2d66816ccd8f3f4eebdfcb415",
    "modeEvidenceSha256": "2173369b3bde67cf68ded243d041271b2bc5b1088475123186911397a45ed14f",
    "flows": {
      "connection-identity-and-human-ui": {
        "disposition": "on-device",
        "evidenceSha256": "7e387b934d2cdd199ccd611742407f6f878f41ed55297ededf8052edc315b97f"
      },
      "codex-copilot-and-mcp-connector-tools": {
        "disposition": "enforced-denial",
        "evidenceSha256": "fb9ece315c5c7ad319b17c0904f5d1d413ad9a79304a6e731b379495b5d70fa3"
      },
      "local-native-connector-and-optional-review": {
        "disposition": "enforced-denial",
        "evidenceSha256": "b15c5b7540654c4112962dcee8ddb42c799e67569e6cf2519014c6aea7ad711b"
      },
      "personal-gmail-and-drive-host-tools": {
        "disposition": "host-only",
        "evidenceSha256": "7828812de6fa989f9fb6c9538354082eadcb526c08d4a12e98f9f7efe88bf08a"
      },
      "personal-provider-interpretation-and-summary": {
        "disposition": "on-device",
        "evidenceSha256": "e15b24b5844fb9e36ea4de4d97b485abc20330bbe6dd873db1f8f5175b71a274"
      },
      "history-resume-memory-and-provider-switch": {
        "disposition": "enforced-denial",
        "evidenceSha256": "5e24d8f030f87ff881ba335dda589dad5c7a9280b4edd1046b02384421e4a492"
      },
      "bot-channel-delivery-and-background-tasks": {
        "disposition": "enforced-denial",
        "evidenceSha256": "129f3353881acbc2f7844f7509e52123a81d5130ddb5abafaf2e6fdf17ba0e7e"
      }
    }
  }
]);

function exactFields(obj, names) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === names.length && names.every(name => Object.hasOwn(obj, name));
}

function verifiedFlows(flows) {
  return exactFields(flows, workspaceFlows) && workspaceFlows.every(name => {
    const flow = flows[name];
    return exactFields(flow, ['disposition', 'evidenceSha256']) && digest(flow.evidenceSha256) &&
      ['host-only','on-device','verified-user-or-organization-destination','enforced-denial'].includes(flow.disposition);
  });
}

const limitedAccess = 'existing-grants-and-web';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function matchesWorkspaceRelease(review, manifest, asarSha256, now) {
  if (manifest.config?.googleWorkspaceAccess !== undefined &&
      manifest.config.googleWorkspaceAccess !== 'reviewer-consent') return false;
  if (!exactFields(review, ['version','googleDesktopClientId','asarSha256','reviewUntil','verificationSha256','flows']) ||
      review.version !== manifest.version || !digest(asarSha256) || review.asarSha256 !== asarSha256 ||
      typeof review.googleDesktopClientId !== 'string' || review.googleDesktopClientId.length > 256 ||
      !/^[0-9]+(?:-[a-z0-9-]+)?\.apps\.googleusercontent\.com$/i.test(review.googleDesktopClientId) ||
      review.googleDesktopClientId !== manifest.config?.publisherOAuth?.googleDesktopClientId ||
      !Number.isSafeInteger(review.reviewUntil) || !Number.isSafeInteger(now) || now >= review.reviewUntil ||
      !digest(review.verificationSha256)) return false;
  return verifiedFlows(review.flows);
}

export function matchesRestrictedWorkspaceRelease(review, manifest, app) {
  return exactFields(review, ['version','accessMode','sourceCommit','googleDesktopClientId','asarSha256',
    'executableSha256','mainBundleSha256','modeEvidenceSha256','flows']) &&
    review.version === '1.0.3' && manifest.version === review.version &&
    review.accessMode === limitedAccess && manifest.config?.googleWorkspaceAccess === limitedAccess &&
    typeof review.sourceCommit === 'string' && /^[0-9a-f]{40}$/.test(review.sourceCommit) && digest(review.modeEvidenceSha256) &&
    typeof review.googleDesktopClientId === 'string' && review.googleDesktopClientId === manifest.config?.publisherOAuth?.googleDesktopClientId &&
    hash(review.googleDesktopClientId) === '520fee6c7ef33a94efb5bfa0f010b7f2ae82fde72c9795fc5c01397310e83ad2' &&
    ['asarSha256','executableSha256','mainBundleSha256'].every(key => digest(app[key]) && review[key] === app[key]) &&
    verifiedFlows(review.flows);
}

// Bind the executable that Electron actually runs, its ASAR integrity resource, and the
// main-process code that enforces the limited enrollment policy. Supplier PE data is bounded.
export async function inspectRestrictedPackage(archive) {
  const fail = () => { throw Error('WORKSPACE_RELEASE: restricted application integrity differs'); };
  const absolute = path.resolve(archive);
  const file = (name, limit) => {
    const st = lstatSync(name);
    if (!st.isFile() || st.size <= 0 || st.size > limit || realpathSync(name) !== name) fail();
  };
  if (path.basename(absolute) !== 'app.asar' || path.basename(path.dirname(absolute)) !== 'resources') fail();
  file(absolute, 512 * 1024 ** 2);
  const exe = path.resolve(path.dirname(absolute), '..', 'muxcode.exe');
  file(exe, 512 * 1024 ** 2);
  const executable = readFileSync(exe);
  const asar = require('@electron/asar');
  asar.uncache(absolute);
  const header = asar.getRawHeader(absolute);
  const ed = await require('resedit/cjs').load();
  const resources = ed.NtExecutableResource.from(ed.NtExecutable.from(executable)).entries;
  const markers = resources.filter(e => e.type === 'INTEGRITY' && e.id === 'ELECTRONASAR');
  if (markers.length !== 1 || markers[0].bin.byteLength > 4096) fail();
  const integrity = JSON.parse(Buffer.from(markers[0].bin));
  if (!Array.isArray(integrity) || integrity.length !== 1 || integrity[0].alg !== 'SHA256' ||
      integrity[0].file?.replaceAll('\\', '/') !== 'resources/app.asar' || integrity[0].value !== hash(header.headerString)) fail();
  const entry = path.normalize('dist/main/index.js'), main = asar.statFile(absolute, entry, false);
  if (main.link || main.unpacked || main.files || !Number.isSafeInteger(main.size) || main.size <= 0 || main.size > 64 * 1024 ** 2) fail();
  const archiveHash = createHash('sha256');
  for await (const chunk of createReadStream(absolute)) archiveHash.update(chunk);
  return { asarSha256: archiveHash.digest('hex'), executableSha256: hash(executable), mainBundleSha256: hash(asar.extractFile(absolute, entry)) };
}

export async function requireWorkspaceReleaseApproval(archive, expectedVersion) {
  const asar = require('@electron/asar');
  asar.uncache(archive);
  const entry = asar.statFile(archive, 'package.json', false);
  if (entry.files || entry.unpacked || entry.link || !Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > 131072)
    throw Error('WORKSPACE_RELEASE: invalid packaged manifest');
  const manifest = JSON.parse(asar.extractFile(archive, 'package.json'));
  if (typeof manifest.version !== 'string' || (expectedVersion !== undefined && expectedVersion !== manifest.version))
    throw Error('WORKSPACE_RELEASE: packaged version differs');
  if (historical.has(manifest.version)) return;
  const pending = () => Error('WORKSPACE_RELEASE: publisher approval for the exact production Google client, packaged ASAR and Workspace data destinations is required.');
  if (manifest.config?.googleWorkspaceAccess === limitedAccess) {
    const rows = reviewedWorkspaceReleases.filter(row => row.version === manifest.version && row.accessMode === limitedAccess);
    if (rows.length) {
      const app = await inspectRestrictedPackage(archive);
      if (rows.some(row => matchesRestrictedWorkspaceRelease(row, manifest, app))) return;
    }
    throw Error('WORKSPACE_RELEASE: the restricted Google mode requires the exact reviewed application and privacy evidence.');
  }
  if (!reviewedWorkspaceReleases.some(row => row.version === manifest.version && !row.accessMode)) throw pending();
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(archive)) hash.update(bytes);
  const actual = hash.digest('hex');
  if (!reviewedWorkspaceReleases.some(row => matchesWorkspaceRelease(row, manifest, actual, Date.now()))) throw pending();
}
