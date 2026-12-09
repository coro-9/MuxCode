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
  },
  {
    "version": "1.0.4",
    "sourceCommit": "94f57c75282974a7fca041adc85338da8d4e62b2",
    "asarSha256": "970cf7cb4feeff58f4005a4d0beef19f4bac65935378fe8f53fd13bb5d621276",
    "executableSha256": "e9f2785e42b3551e2332f1457ce877d9aeab27d1ab28dc1780fdc3f3487276b1",
    "mainBundleSha256": "8bb39049d68929c080c3336c0ba248f902ae7c22d459e122b53d82fe50e89d19",
    "accessMode": "existing-grants-and-web",
    "googleDesktopClientId": "895495946972-epmebsqi1jp60eh418d3gdvsi0rlot3n.apps.googleusercontent.com",
    "modeEvidenceSha256": "5966fa36a673ddb4297d3aafdbbed5df33cc5df83ea69edf9420b2614a80d924",
    "flows": {
      "connection-identity-and-human-ui": {
        "disposition": "on-device",
        "evidenceSha256": "63e24d219ec43c4668450ac4fc9a82c9767cca07e14e8511dec7a30e117bb1c5"
      },
      "codex-copilot-and-mcp-connector-tools": {
        "disposition": "enforced-denial",
        "evidenceSha256": "5883e7609dd4e0b07bd883c2297cfb8ea60228c6b8417b2d1f14411753c5f80a"
      },
      "local-native-connector-and-optional-review": {
        "disposition": "enforced-denial",
        "evidenceSha256": "c23471b4682a6dfe532a1ee18f3125bf20b70fe28d0916ca18845600ac439c13"
      },
      "personal-gmail-and-drive-host-tools": {
        "disposition": "host-only",
        "evidenceSha256": "fdc1f4c9f0a865c7790feb1ce052225c842ab29520259e4bb2d56516abe465d4"
      },
      "personal-provider-interpretation-and-summary": {
        "disposition": "on-device",
        "evidenceSha256": "ec2834f225071bf001c50464b8992b88672cf59e10c47f1dedab6102de91b310"
      },
      "history-resume-memory-and-provider-switch": {
        "disposition": "enforced-denial",
        "evidenceSha256": "392e072433ed6b6be91b8b414d2c13da8a629e5ad2e11cef15a6e7cce1a78f9d"
      },
      "bot-channel-delivery-and-background-tasks": {
        "disposition": "enforced-denial",
        "evidenceSha256": "8c861b3f82ed9691ba4bfad16e39ab32adc3763c611f53482c982db59c7f846f"
      }
    }
  },
  {
    "version": "1.0.5",
    "sourceCommit": "f2820d7c3215673e97e2fb25907ac484a8aaa087",
    "asarSha256": "20f7351bf77424a011627cf2a621612afaaa32cf2b1ee72d0c2d89abfa63a5e1",
    "executableSha256": "cbab4cb5f5121e47668aca7f351a2e3cc0681b2ee60a0206228b3e15340740fd",
    "mainBundleSha256": "683b3f0f6681aedc7a54792de662ee30aba966cf8b64ba4a23884c79b4de68b1",
    "accessMode": "existing-grants-and-web",
    "googleDesktopClientId": "895495946972-epmebsqi1jp60eh418d3gdvsi0rlot3n.apps.googleusercontent.com",
    "modeEvidenceSha256": "4d98957b1de39458fdc33395afb6661023afb12fec3e9d10f16ef85ff07e7cdf",
    "flows": {
      "connection-identity-and-human-ui": {
        "disposition": "on-device",
        "evidenceSha256": "d90c1a0c4f18ef5a99d0e11e7baed34efb8ad3a35d583c19efdbb9d41380e758"
      },
      "codex-copilot-and-mcp-connector-tools": {
        "disposition": "enforced-denial",
        "evidenceSha256": "a605721674b679f29dbeab7bb8dd22cb2023c545af6f809b53b38e81f331ed7d"
      },
      "local-native-connector-and-optional-review": {
        "disposition": "enforced-denial",
        "evidenceSha256": "3929ffc2756dc11c0755b2ab8887802189050bdae4074eebe5e566e6fdff52cc"
      },
      "personal-gmail-and-drive-host-tools": {
        "disposition": "host-only",
        "evidenceSha256": "da25434b5022f4695e1a32956496ee9d032b9ca49c7755f110090a7ed9c4b926"
      },
      "personal-provider-interpretation-and-summary": {
        "disposition": "on-device",
        "evidenceSha256": "b72df6519c0302afa262d8e1c47e49e4ab97535b9a4f074e345ae7b9a8927e8b"
      },
      "history-resume-memory-and-provider-switch": {
        "disposition": "enforced-denial",
        "evidenceSha256": "c03a0f19f2673618ff2f86cb688391f3f742810d1487ff2d95a85ef5fb7c0b02"
      },
      "bot-channel-delivery-and-background-tasks": {
        "disposition": "enforced-denial",
        "evidenceSha256": "6b02fdea5c3edf30ab448cb8110cf47fe10c98de5d973288d5392d1b149fa9f3"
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
    ['1.0.3','1.0.4','1.0.5'].includes(review.version) && manifest.version === review.version &&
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
