// Forge 7.4 runs different makers concurrently against one appDirectory.
// electron-winstaller 5.4 copies and brands Squirrel.exe there. Finish that
// mutation before ZIP reads the same directory, using supported Forge calls.
export const WINDOWS_MAKER_ORDER = Object.freeze([
  '@electron-forge/maker-squirrel',
  '@electron-forge/maker-zip',
]);
export async function makeWindowsDistributables(make, options, targets) {
  if (typeof make !== 'function' || options?.platform !== 'win32' || options?.arch !== 'x64' ||
      !Array.isArray(targets) || targets.length !== WINDOWS_MAKER_ORDER.length ||
      WINDOWS_MAKER_ORDER.some(name => targets.filter(target => target?.name === name).length !== 1)) {
    throw Error('Expected the exact Windows x64 Squirrel and ZIP maker pair');
  }
  const results = [];
  for (const name of WINDOWS_MAKER_ORDER) {
    const target = targets.find(target => target.name === name);
    results.push(...await make({ ...options, skipPackage: true, overrideTargets: [target] }));
  }
  return results;
}
