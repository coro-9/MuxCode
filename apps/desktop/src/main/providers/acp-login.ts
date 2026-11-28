import { spawn } from 'node:child_process';
import {
  canonicalRuntime,
  stopOwnedChild,
  runtimeLaunch,
} from './rpc.js';
import { ProviderFault } from './core.js';
export interface LoginProcess {
  readonly completion: Promise<void>;
  cancel(): void | Promise<void>;
}
export type AcpLogin = (
  challenge: (url: string, code: string) => void,
) => LoginProcess;
/**
 * Explicit Connect only. The vendor CLI owns the device/OAuth flow and the
 * private-home credential persistence. MuxCode parses only the documented
 * public verification URL and user code from child output — nothing else is
 * forwarded or recorded (output may contain OAuth material).
 */
export function acpDeviceLogin(
  path: string,
  args: readonly string[],
  urlMatch: RegExp,
  challenge: (url: string, code: string) => void,
  options: {cwd?:string;env?:NodeJS.ProcessEnv;supervisor?:string} = {},
): LoginProcess {
  const launch=runtimeLaunch(path,args,options);
  const child = spawn(
    launch.path,
    launch.args,
    {
      shell: false,
      windowsHide: true,
      stdio: 'pipe',
      cwd: options.cwd,
      env: launch.env,
    },
  );
  let output = '',
    cancelled = false,
    emitted = false;
  const consume = (bytes: Buffer): void => {
    output = (output + bytes.toString('utf8'))
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
      .slice(-8192);
    // Extract only the documented public device URL/code; never forward CLI output.
    const url = output.match(urlMatch)?.[0];
    const code = output.match(/\b[A-Z0-9]{2,6}-[A-Z0-9]{2,6}\b/)?.[0];
    if (!cancelled && !emitted && url && code) {
      emitted = true;
      challenge(url, code);
      output = '';
    }
  };
  child.stdout.on('data', consume);
  child.stderr.on('data', consume);
  child.stdin.end();
  const completion = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      void stopOwnedChild(child)
        .finally(() => reject(new ProviderFault('timeout')))
        .catch(() => undefined);
    }, 10 * 60_000);
    child.once('error', () => {
      clearTimeout(timer);
      reject(new ProviderFault('transport'));
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      output = '';
      if (code === 0 && !cancelled) resolve();
      else reject(new ProviderFault('auth-required'));
    });
  });
  return {
    completion,
    cancel: async () => {
      cancelled = true;
      output = '';
      await stopOwnedChild(child);
    },
  };
}
