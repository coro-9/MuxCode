import { execFile, type ExecFileOptions } from 'node:child_process';

/** Bounded native subprocess work must yield Electron MAIN while Windows runs.
 * This changes scheduling only: the caller still pins the executable, supplies
 * an explicit environment/argv, and authenticates the returned result. */
export function runUpdateNativeProcess(executable: string, args: readonly string[], options: {
  readonly input?: string;
  /** Diagnostic only: whitelisted fixed markers, never stderr text or authority. */
  readonly refusalCodes?: readonly string[];
  readonly reportRefusal?: (value: { exitCode: number | null; code?: string }) => void;
  readonly timeout: number;
  readonly maxBuffer: number;
  readonly cwd?: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<Buffer> {
  if (!Number.isSafeInteger(options.timeout) || options.timeout <= 0 || options.timeout > 180000 ||
      !Number.isSafeInteger(options.maxBuffer) || options.maxBuffer <= 0 || options.maxBuffer > 1024 * 1024)
    return Promise.reject(Error('update-native-process-bounds'));
  return new Promise((resolve, reject) => {
    const child = execFile(executable, [...args], {
      timeout: options.timeout, maxBuffer: options.maxBuffer, cwd: options.cwd,
      env: { ...options.env }, encoding: 'buffer', windowsHide: true, shell: false,
    } as ExecFileOptions & { encoding: 'buffer' }, (error, stdout, stderr) => {
      if (error) {
        const exitCode = typeof error.code === 'number' && Number.isSafeInteger(error.code) ? error.code : null;
        let code: string | undefined;
        if (Buffer.isBuffer(stderr) && stderr.length <= options.maxBuffer) {
          const markers = [...stderr.toString('utf8').matchAll(/^MUXCODE-STAGING:([a-z0-9-]{1,64})\r?$/gm)];
          if (markers.length === 1 && options.refusalCodes?.includes(markers[0][1])) code = markers[0][1];
        }
        try { options.reportRefusal?.({ exitCode, ...(code ? { code } : {}) }); } catch { /* Diagnostic failure cannot change rejection. */ }
        reject(Error('update-native-process-refused')); return;
      }
      if (!Buffer.isBuffer(stdout)) { reject(Error('update-native-process-output')); return; }
      resolve(stdout);
    });
    child.stdin?.on('error', () => { /* execFile completion owns the outcome */ });
    child.stdin?.end(options.input ?? '');
  });
}
