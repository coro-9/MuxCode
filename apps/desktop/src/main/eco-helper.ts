import {createHash} from 'node:crypto';
import {existsSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {dirname, join} from 'node:path';

/** MAIN and its MCP child belong to one output. Never search another dist. */
export function resolveEcoMcpHelper(mainDirectory: string, requireDevManifest = false): string {
  try {
    const directory = realpathSync(mainDirectory);
    const main = join(directory, 'index.js');
    const helper = join(directory, 'eco-mcp-server.js');
    if (!statSync(main).isFile() || !statSync(helper).isFile()
      || dirname(realpathSync(helper)) !== directory) throw Error('output');
    const manifestFile = join(directory, '..', 'DEV_BUILD_MANIFEST.json');
    if (requireDevManifest || existsSync(manifestFile)) {
      const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
      if (manifest.channel !== 'internal-dev' || manifest.packaged !== false || !Array.isArray(manifest.build)) throw Error('manifest');
      for (const [name, file] of [['main/index.js', main], ['main/eco-mcp-server.js', helper]]) {
        const rows = manifest.build.filter((row: {path?: unknown}) => row.path === name);
        if (rows.length !== 1 || rows[0].bytes !== statSync(file).size
          || rows[0].sha256 !== createHash('sha256').update(readFileSync(file)).digest('hex')) throw Error('digest');
      }
    }
    return helper;
  } catch {
    throw Error('ECO_HELPER_IDENTITY_UNAVAILABLE: The Eco helper must match the running application build. Rebuild or repair this application.');
  }
}
