// chat-smoke: installed-app smoke harness on the PRODUCTION composition
// root (real HostService + resolveNativeMuseTarget —
// no reimplemented protocol, no mocks on the exercised path).
//
// Modes:
//   fake       Direct transport against the built fake host. Runs anywhere
//              (Linux CI included). Proves harness + openSession wiring.
//   real-linux Linux dev only: real `muse serve` (direct transport, isolated
//              HOME). Proves real session creation; the turn attempt is
//              EXPECTED to fail closed (no credentials in the isolated HOME)
//              and the harness says so honestly.
//   real-native Windows only (the ONLY Meta backend): resolveNativeMuseTarget
//              -> host.start (native `muse serve`) -> openSession on
//              the canonical Windows path -> plain turn -> resume +
//              follow-up -> Eco read via the official session-MCP path
//              (openSessionWithMcp + bundled Eco MCP server). This is the
//              live acceptance run for the native switch.
//
// Safety: default prompt is read-only. A prompt that asks for writes
// requires --scratch-ok AND a workspace under the OS temp dir, so a
// generated test prompt can never edit the application's real repository.
//
// Run (repo root): node apps/desktop/dist-smoke/chat-smoke.js
//   --mode=fake
// Run (Windows, authenticated): node apps/desktop/dist-smoke/chat-smoke.js
//   --mode=real-native --windows-path "D:\scratch\proj" [--trust] [--eco]

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HostService } from '../main/host-service.js';
import { resolveNativeMuseTarget } from '../main/muse-target.js';
import {
  checkWindowsSandbox,
  nativeServeSandboxArgs,
} from '@muse-code-desktop/runtime-manager';
import { canonicalizeWindowsPath, classifyWindowsPath } from '@muse-code-desktop/path-mapper';

interface Args {
  mode: 'fake' | 'real-linux' | 'real-native';
  repoRoot: string;
  museBin: string;
  windowsPath: string;
  prompt: string;
  scratchOk: boolean;
  workspace: string;
  trust: boolean;
  eco: boolean;
}

function parseArgs(argv: string[]): Args {
  const get = (name: string): string | undefined => {
    const p = `--${name}=`;
    const hit = argv.find((a) => a.startsWith(p));
    return hit?.slice(p.length);
  };
  const has = (name: string): boolean => argv.includes(`--${name}`);
  const mode = get('mode') ?? 'fake';
  if (mode !== 'fake' && mode !== 'real-linux' && mode !== 'real-native') {
    throw new Error(`SMOKE_BAD_MODE: ${mode}`);
  }
  const repoRoot = resolve(get('repo-root') ?? process.cwd());
  const prompt = get('prompt') ?? 'Reply with exactly: SMOKE_OK';
  const workspace = get('workspace') ?? mkdtempSync(join(tmpdir(), 'smoke-ws-'));
  const scratchOk = has('scratch-ok');
  if (/\b(write|create|delete|remove|rm\b|edit|modify|overwrite)\b/i.test(prompt)) {
    const underTemp = resolve(workspace).startsWith(resolve(tmpdir()));
    if (!scratchOk || !underTemp) {
      throw new Error(
        'SMOKE_WRITE_REFUSED: write-like prompts need --scratch-ok and a temp-dir workspace',
      );
    }
  }
  return {
    mode,
    repoRoot,
    museBin: get('muse-bin') ?? '',
    windowsPath: get('windows-path') ?? '',
    prompt,
    scratchOk,
    workspace,
    trust: has('trust'),
    eco: has('eco'),
  };
}

function report(ok: boolean, facts: Record<string, unknown>): void {
  console.log(JSON.stringify({ smoke: ok ? 'PASS' : 'FAIL', ...facts }));
  if (!ok) process.exitCode = 1;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const host = new HostService();
  try {
    if (args.mode === 'fake') {
      const cli = join(args.repoRoot, 'packages', 'fake-msp-host', 'dist', 'cli.js');
      const home = mkdtempSync(join(tmpdir(), 'smoke-home-'));
      const status = await host.start({
        exe: process.execPath, args: [cli], museHome: home, workspace: args.workspace,
      });
      if (status.state !== 'ready') {
        report(false, { stage: 'host-start', status });
        return;
      }
      const opened = await host.openSession(args.workspace);
      const looksReal = opened.hostSessionId.startsWith('fake-session-');
      if (!looksReal) {
        report(false, { stage: 'open-session', hostSessionId: opened.hostSessionId });
        return;
      }
      // Resume the same fake session under a new local id.
      const resumed = await host.resumeSession(opened.hostSessionId);
      const resumeOk = resumed.hostSessionId === opened.hostSessionId && resumed.id !== opened.id;
      // Fold reads (no host contact): usage legs null, permission defaults.
      const usage = host.sessionUsage(opened.id);
      const usageOk = usage.cumulative === null && usage.lastTurn === null &&
        usage.context === null && usage.allowance.available === false;
      const perms = host.permissionState(opened.id);
      const permsOk = perms.requested === 'ask' && perms.effectiveMode === null &&
        perms.sandbox.rendererSandbox === true;
      // Wire query against the fake catalog.
      const catalog = await host.modelCatalog(opened.id);
      const catalogOk = catalog.unavailable === null && catalog.models.length === 2 &&
        catalog.models[0]?.id === 'fake-model-a';
      // Host-confirmed model switch on the fake (accepted stub).
      let selectNote = 'skipped';
      let selectOk = false;
      try {
        const sel = await host.selectModel(opened.id, 'fake-model-b');
        selectOk = sel.applied === true;
        selectNote = `applied=${sel.applied} effective=${sel.effectiveModelId}`;
      } catch (err) {
        selectNote = `failed: ${err instanceof Error ? err.message : String(err)}`;
      }
      // Permission projection on the fake (effective mode echoed by stub).
      let permNote = 'skipped';
      let permOk = false;
      try {
        const pr = await host.setPermission(opened.id, 'ask');
        permOk = pr.effectiveMode === 'onRequest';
        permNote = `effective=${pr.effectiveMode} source=${pr.effectiveSource}`;
      } catch (err) {
        permNote = `failed: ${err instanceof Error ? err.message : String(err)}`;
      }
      const ok = resumeOk && usageOk && permsOk && catalogOk && selectOk && permOk;
      report(ok, {
        stage: 'seam-surface',
        sessionId: opened.id,
        hostSessionId: opened.hostSessionId,
        resumeOk,
        usageOk,
        permsOk,
        catalogOk,
        selectNote,
        permNote,
        note: 'fake host: proves harness + HostService wiring (open/resume/usage/perms/catalog/select), not a model turn',
      });
      return;
    }
    if (args.mode === 'real-linux') {
      if (!args.museBin) throw new Error('SMOKE_NEEDS_MUSE_BIN: pass --muse-bin=<real muse>');
      const home = mkdtempSync(join(tmpdir(), 'smoke-home-'));
      const status = await host.start({
        exe: args.museBin, args: ['serve'], museHome: home, workspace: args.workspace,
      });
      if (status.state !== 'ready') {
        report(false, { stage: 'host-start', status });
        return;
      }
      const opened = await host.openSession(args.workspace);
      let resumeNote = 'not attempted';
      try {
        const r = await host.resumeSession(opened.hostSessionId);
        resumeNote = r.hostSessionId === opened.hostSessionId ? 'RESUME_OK' : 'RESUME_MISMATCH';
      } catch (err) {
        resumeNote = `RESUME_FAIL: ${err instanceof Error ? err.message : String(err)}`.slice(0, 160);
      }
      let catalogNote = 'not attempted';
      try {
        const c = await host.modelCatalog(opened.id);
        catalogNote = c.unavailable ?? `models=${c.models.length} provider=${c.provider} source=${c.source}`;
      } catch (err) {
        catalogNote = `CATALOG_FAIL: ${err instanceof Error ? err.message : String(err)}`.slice(0, 160);
      }
      let turnNote = 'turn not attempted';
      let turnErrorStaged = false;
      try {
        await host.sendTurn(opened.id, args.prompt, () => undefined);
        turnNote = 'UNEXPECTED: turn settled without credentials';
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        turnErrorStaged = msg.startsWith('HOST_TURN_FAILED:');
        turnNote = `${turnErrorStaged ? 'STAGED' : 'UNSTAGED'} fail-closed (isolated HOME, no login): ${msg}`.slice(0, 220);
      }
      report(turnErrorStaged, {
        stage: 'open-session',
        sessionId: opened.id,
        hostSessionId: opened.hostSessionId,
        hostVersion: status.museVersion,
        resumeNote,
        catalogNote,
        turnNote,
      });
      return;
    }
  if (args.mode === 'real-native') {
    // Active/default backend: native Windows Muse, no WSL. Product-faithful
    // serve argv (['serve']); --trust only retries with --trust-workspace
    // for the disposable harness workspace and says so in the report.
    if (!args.windowsPath) throw new Error('SMOKE_NEEDS_WINDOWS_PATH: pass --windows-path=<project>');
    if (classifyWindowsPath(args.windowsPath) !== 'drive') throw new Error('SMOKE_BAD_WINDOWS_PATH');
    const canon = canonicalizeWindowsPath(args.windowsPath);
    const native = await resolveNativeMuseTarget();
    if (!native) {
      report(false, { stage: 'resolve-native', code: 'NATIVE_NOT_FOUND' });
      return;
    }
    const sandbox = checkWindowsSandbox(native.museExe);
    const serve = nativeServeSandboxArgs(native.museExe, sandbox);
    report(true, {
      stage: 'sandbox-posture',
      ready: sandbox.ready,
      reason: sandbox.reason,
      serveArgs: [...serve.args],
    });
    let status = await host.start({
      exe: serve.exe,
      args: [...serve.args],
      museHome: '',
      workspace: canon,
      distro: undefined,
    });
    let trusted = false;
    if (status.state !== 'ready' && args.trust) {
      status = await host.start({
        exe: serve.exe,
        args: [...serve.args, '--trust-workspace'],
        museHome: '',
        workspace: canon,
        distro: undefined,
      });
      trusted = status.state === 'ready';
    }
    if (status.state !== 'ready') {
      report(false, { stage: 'host-start', status });
      return;
    }
    // A. plain turn through the MuxCode backend.
    const opened = await host.openSession(canon);
    let streamedA = '';
    const resA = await host.sendTurn(opened.id, 'Reply with exactly the word PING and nothing else.', (d) => { streamedA += d; });
    // B. resume the same host session, one follow-up.
    const resumed = await host.resumeSession(opened.hostSessionId);
    const sameSession = resumed.hostSessionId === opened.hostSessionId;
    const resB = await host.sendTurn(resumed.id, 'Reply with exactly the word PONG and nothing else.', () => undefined);
    // C. Eco read through the official session-MCP path (optional --eco).
    // Approvals: the harness sink approves ONLY the Eco read tool; anything
    // else fails the run instead of hanging on the 10-minute host timeout.
    let ecoNote: Record<string, unknown> = { attempted: false };
    if (args.eco) {
      const ecoScript = join(args.repoRoot, 'apps', 'desktop', 'dist', 'main', 'eco-mcp-server.js');
      const tinyPath = join(canon, 'tiny.txt');
      if (args.scratchOk && resolve(canon).startsWith(resolve(tmpdir()))) {
        writeFileSync(tinyPath, 'FIRSTLINE_SMOKE_OK\nsecond line\n');
      }
      const ecoApprovals: Array<{ tool: string; choice: string }> = [];
      host.setApprovalSink({
        requested: (_sessionId, approval) => {
          const isEco = /eco_read_file|muxcode-eco/i.test(`${approval.toolName} ${approval.summary}`);
          const pick = approval.choices.find((c) => c.decision === (isEco ? 'approved' : 'denied'));
          if (pick) {
            void host.decideApproval(approval.approvalId, pick.choiceId)
              .then(() => ecoApprovals.push({ tool: approval.toolName, choice: pick.choiceId }))
              .catch(() => undefined); /* already settled */
          }
        },
        resolved: () => undefined,
      });
      try {
        const ecoOpened = await host.openSessionWithMcp(canon, {
          'muxcode-eco': {
            transport: 'stdio',
            command: process.execPath,
            args: [ecoScript],
            env: { ELECTRON_RUN_AS_NODE: '1', MUXCODE_ECO_PROJECT_ROOT: canon },
            mode: 'required',
          },
        });
        const resC = await host.sendTurn(
          ecoOpened.id,
          'Use the eco_read_file tool to read the file tiny.txt and then reply with ONLY the exact first line of the file.',
          () => undefined,
        );
        ecoNote = {
          attempted: true,
          hostSessionId: ecoOpened.hostSessionId,
          approvals: ecoApprovals,
          firstLine: resC.text.includes('FIRSTLINE_SMOKE_OK'),
          textPreview: resC.text.slice(0, 300),
        };
      } catch (err) {
        ecoNote = { attempted: true, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) };
      } finally {
        host.setApprovalSink(null);
      }
    }
    const catalog = await host.modelCatalog(opened.id).catch(() => null);
    const usage = host.sessionUsage(opened.id);
    const ok = resA.text.includes('PING') && sameSession && resB.text.includes('PONG') &&
      (!args.eco || (ecoNote.firstLine === true));
    report(ok, {
      stage: 'native-smoke',
      transport: 'native',
      museExe: native.museExe,
      hostVersion: status.museVersion,
      fingerprint: status.fingerprint,
      distro: host.getDistro(),
      trustedWorkaround: trusted,
      turnA: resA.text.slice(0, 100),
      streamedAChars: streamedA.length,
      sameSession,
      turnB: resB.text.slice(0, 100),
      eco: ecoNote,
      effectiveModel: catalog?.effectiveModelId ?? null,
      usageLastTurn: usage.lastTurn,
    });
    return;
  }
  } finally {
    await host.stop().catch(() => undefined);
  }
}

main().catch((err) => {
  console.log(JSON.stringify({
    smoke: 'FAIL',
    stage: 'harness',
    error: err instanceof Error ? err.message : String(err),
  }));
  process.exitCode = 1;
});
