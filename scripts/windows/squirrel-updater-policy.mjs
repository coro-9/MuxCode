import { createHash } from 'node:crypto';

// Exact unsigned candidate inputs. These pins bind the selected tool's helper,
// the supported icon edit, and its output; an executable allowlist alone does
// not authenticate code. Tool, branding or publisher-signing changes require
// a newly reviewed identity rather than silently admitting different bytes.
export const SQUIRREL_UPDATER_PINS = Object.freeze({
  installerVersion: '5.4.4',
  vendor: '76359cd4b0349a83337b941332ad042c90351c2bb0a4628307740324c97984cc',
  editor: 'e2df7b664db830f159d0dc6b3da8a95442cca175b9577f2d19952646d37ac32f',
  icon: '2f00bea3b009bb113fce60f2dab997c107dc5d5defd151b7046d67d62ade1bbc',
  branded: '0ae2c4de192bf40cc623d59f52b6b2f57f2792a7f7aa7085487dcf31f1f41270',
});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export function validateSquirrelUpdater(bytes, {version, vendor, editor, icon}) {
  if (version !== SQUIRREL_UPDATER_PINS.installerVersion ||
      !Buffer.isBuffer(bytes) || bytes.length > 3 * 1024 * 1024 ||
      sha256(vendor) !== SQUIRREL_UPDATER_PINS.vendor ||
      sha256(editor) !== SQUIRREL_UPDATER_PINS.editor ||
      sha256(icon) !== SQUIRREL_UPDATER_PINS.icon ||
      sha256(bytes) !== SQUIRREL_UPDATER_PINS.branded)
    throw Error('PACKAGE_INPUT: Squirrel updater code or branding identity differs');
  return {status:'SQUIRREL_UPDATER_IDENTITY_PASS',sha256:SQUIRREL_UPDATER_PINS.branded};
}
