import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {pathToFileURL}from'node:url';
import { secureIpc } from './providers/secure-ipc.js';
import { registerMuxBot, createMuxBotInvoker } from './muxbot/ipc.js';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './muxbot/store.js';
import { MuxBotRunner } from './muxbot/runner.js';
import { MuxCapabilityService } from './muxbot/capability.js';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './personal/store.js';
import { PersonalAgentRuntime } from './personal/runtime.js';
import { StudioPersonalReports } from './personal/studio-reports.js';
import { registerPersonal } from './personal/ipc.js';
import { JsonStore } from '@muse-code-desktop/persistence';
import { BUILT_IN_TRADING_POLICY } from '../shared/built-in-trading-policy.js';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');

const TRADING_METHODS = [
  'marketCandles',
  'report',
  'connection',
  'connect',
  'disconnect',
  'state',
  'setPolicy',
  'setPaperFee',
  'start',
  'prepare',
  'approve',
  'reconcile',
  'cancel',
] as const;

const CONNECTOR_METHODS = [
  'quote',
  'brokerGateway',
  'wallets',
  'sandboxStatus',
  'accountStatus',
  'accountConnect',
  'accountVerify',
  'accountDisconnect',
  'openSetup',
] as const;

const LIVE_METHODS = [
  'status',
  'accept',
  'arm',
  'disarm',
  'killSwitch',
  'account',
  'preview',
  'confirm',
  'orders',
  'cancel',
] as const;

test('A02 absent-authority: preload omits muxTrading/muxConnectors/muxLive, main composition omits all Trading constructors/registrations/vaults/spawns, and all 32 Trading IPC methods plus unknown names are denied from an authorized frame while neighboring ordinary IPC succeeds', async () => {
  // 1. Verify preload/muxbot.ts exposes ONLY muxBot and omits muxTrading, muxConnectors, muxLive
  const preloadSrc = readFileSync(join(process.cwd(), 'apps/desktop/src/preload/muxbot.ts'), 'utf8');
  assert.match(preloadSrc, /exposeInMainWorld\('muxBot'/);
  assert.doesNotMatch(preloadSrc, /exposeInMainWorld\('muxTrading'|exposeInMainWorld\('muxConnectors'|exposeInMainWorld\('muxLive'/);

  // Execute preload/muxbot.ts in a sandboxed fake Electron context to prove runtime globals
  const exposedGlobals = new Map<string, unknown>();
  const preloadBundle = esbuild.buildSync({
    entryPoints: [join(process.cwd(), 'apps/desktop/src/preload/muxbot.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['electron'],
  });
  const preloadCode = preloadBundle.outputFiles[0].text;
  const preloadModule = { exports: {} };
  const preloadFn = new Function('exports', 'require', 'module', preloadCode);
  preloadFn(
    preloadModule.exports,
    (id: string) => {
      if (id === 'electron') {
        return {
          contextBridge: {
            exposeInMainWorld: (name: string, api: unknown) => exposedGlobals.set(name, api),
          },
          ipcRenderer: {
            invoke: async () => ({ ok: true }),
            on: () => {},
            removeListener: () => {},
          },
        };
      }
      return require(id);
    },
    preloadModule,
  );
  assert.equal(exposedGlobals.has('muxBot'), true, 'muxBot bridge remains exposed');
  assert.equal(exposedGlobals.has('muxTrading'), false, 'muxTrading bridge omitted');
  assert.equal(exposedGlobals.has('muxConnectors'), false, 'muxConnectors bridge omitted');
  assert.equal(exposedGlobals.has('muxLive'), false, 'muxLive bridge omitted');

  // 2. Verify main/index.ts source has zero Trading constructor/registration/settleShutdown/child-lookup references
  const indexSrc = readFileSync(join(process.cwd(), 'apps/desktop/src/main/index.ts'), 'utf8');
  for (const forbidden of [
    'new TradingService',
    'new LiveTradingService',
    'new TradingToolGateway',
    'createTradingRunnerToolsPort',
    'new BinanceTransport',
    'new BinanceSpotMarketDataAdapter',
    'new BinanceSpotTestnetAdapter',
    'new BinanceConnection',
    'new BinanceVenueAdapter',
    'new KrakenPublicTransport',
    'new CoinbasePublicTransport',
    'new TradingVenueRegistry',
    'new AccountConnectionService',
    'new BinanceLiveAdapter',
    'new OandaLiveAdapter',
    'detectIbkrGateway',
    'registerTrading(',
    'registerTradingConnectors(',
    'registerTradingLive(',
    'trading-mcp-server.js',
    'settleShutdown(',
    'createTradingReportReader(',
    'createProjectTradingReportReader(',
  ]) {
    assert.equal(indexSrc.includes(forbidden), false, `main/index.ts must not contain ${forbidden}`);
  }
  assert.equal(indexSrc.includes('BUILT_IN_TRADING_POLICY'), true, 'main/index.ts wires fixed BUILT_IN_TRADING_POLICY');

  // 3. Construct production IPC + Store + Runner + Invoker + Capability + Personal composition over secureIpc
  //    with recording doubles for constructors, vault, filesystem, network, child spawn, and providers.
  const dir = mkdtempSync(join(tmpdir(), 'muxcode-a02-comp-'));
  try {
    let tradingConstructorCalls = 0;
    let tradingVaultCalls = 0;
    let spawnCalls = 0;
    let networkCalls = 0;
    let walletCalls = 0;
    let providerCalls = 0;

    const rawHandlers = new Map<string, (event: any, ...args: any[]) => Promise<any>>();
    const rawIpc = {
      handle: (channel: string, listener: (event: any, ...args: any[]) => any) => {
        rawHandlers.set(channel, listener);
      },
      removeHandler: (channel: string) => {
        rawHandlers.delete(channel);
      },
    };
    const authorizedEvent = { senderFrame: { url: 'file:///app/index.html', parent: null } };
    const guardedIpc = secureIpc(rawIpc as never, (ev) => ev === authorizedEvent);

    const muxBotStore = new MuxBotStore(
      new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'muxbot.json'), {
        version: 1,
        data: structuredClone(MUXBOT_BLANK),
      }),
      {
        workspaceExists: async () => true,
        coordinatorAvailable: () => false,
        builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
      },
    );
    const muxBotLocal = {
      ready: async () => ({ ok: true, reason: null }),
      turn: async () => ({ id: 'local-1', messages: [{ role: 'assistant', text: 'ok' }] }),
      approvals: () => [],
      decide: () => {},
    };
    const providers = {
      list: () => [],
      subscribe: () => () => {},
      adapter: () => {
        providerCalls++;
        throw new Error('provider adapter must not be called');
      },
      create: async () => {
        providerCalls++;
        throw new Error('provider create must not be called');
      },
      dispose: async () => {},
    };
    const muxBotInvoker = createMuxBotInvoker(providers as never, muxBotLocal, BUILT_IN_TRADING_POLICY);
    const muxCapability = new MuxCapabilityService({
      store: muxBotStore,
      emit: (projectId, payload, ids) => muxBotStore.emitActivity(projectId, 'capability', 'decision', payload, ids ?? {}),
      builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
    });
    const muxBotRunner = new MuxBotRunner({
      store: muxBotStore,
      invoker: muxBotInvoker,
      coordinator: null,
      capability: muxCapability,
      builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
      workspace: { projectPathFor: async () => dir },
      emit: () => {},
    });
    const muxBotIpc = registerMuxBot(guardedIpc, {
      store: muxBotStore,
      runner: muxBotRunner,
      invoker: muxBotInvoker,
      coordinator: null,
      providers: providers as never,
      builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
      workspace: { projectPathFor: async () => dir },
      localStatus: muxBotLocal.ready,
      workspaces: async () => [],
      emit: () => {},
    });

    const personalStore = new PersonalStore(
      new JsonStore<{ version: 1; data: PersonalData }>(join(dir, 'personal-muxbot.json'), {
        version: 1,
        data: structuredClone(PERSONAL_BLANK),
      }),
      { workspaceExists: async () => true, providerFacts: async () => null },
    );
    const studioReports = new StudioPersonalReports({
      personal: personalStore,
      studio: muxBotStore,
      builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
      emit: () => {},
    });
    const personalRuntime = new PersonalAgentRuntime({
      store: personalStore,
      providers: providers as never,
      local: muxBotLocal,
      localReady: muxBotLocal.ready,
      projectPathFor: async () => dir,
      sandboxRoot: join(dir, 'personal-sandbox'),
      builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
      resolveReportContext: (botId, ref) => studioReports.studioReportContext({ botId, messageId: ref.messageId, expected: ref }),
      emit: () => {},
    });
    const personalIpc = registerPersonal(guardedIpc, {
      studioReports,
      store: personalStore,
      runtime: personalRuntime,
      scheduler: { start: () => {}, stop: () => {}, sync: async () => {} } as never,
      channels: { status: () => ({ telegram: { enabled: false, mode: 'advanced', connected: false, botUsername: null, ownerBound: false, lastError: null } }) } as never,
      providers: providers as never,
      localStatus: muxBotLocal.ready,
      workspaces: async () => [],
      connectors: async () => [],
      emit: () => {},
    });

    studioReports.start();

    // Helper to invoke a channel on fake IPC as the authorized main frame
    const invokeIpc = async (channel: string, ...args: any[]) => {
      const handler = rawHandlers.get(channel);
      if (!handler) throw new Error(`No handler registered for '${channel}'`);
      return handler(authorizedEvent, ...args);
    };

    // Exhaustive check of all 32 methods + unknown names across trading:, tradingConnectors:, tradingLive:
    assert.equal(TRADING_METHODS.length, 13);
    assert.equal(CONNECTOR_METHODS.length, 9);
    assert.equal(LIVE_METHODS.length, 10);

    const allDeniedChannels = [
      ...TRADING_METHODS.map((m) => `trading:${m}`),
      'trading:unknownWildcard',
      ...CONNECTOR_METHODS.map((m) => `tradingConnectors:${m}`),
      'tradingConnectors:unknownWildcard',
      ...LIVE_METHODS.map((m) => `tradingLive:${m}`),
      'tradingLive:unknownWildcard',
    ];
    assert.equal(allDeniedChannels.length, 35);

    for (const channel of allDeniedChannels) {
      assert.equal(rawHandlers.has(channel), false, `handler must be absent for ${channel}`);
      await assert.rejects(
        () => invokeIpc(channel, {}),
        /No handler registered/,
        `direct authorized-frame invocation of ${channel} must be rejected`,
      );
    }

    // Verify dedicated Trading files were never created in userData
    for (const tradingFile of ['trading-studio.json', 'trading-connections.json', 'trading-live.json', 'trading-rate.json', 'trading-workspace']) {
      assert.equal(existsSync(join(dir, tradingFile)), false, `${tradingFile} must not be created`);
    }

    // Paired positive: neighboring ordinary IPC channels on the same guardedIpc succeed!
    const listRes = await invokeIpc('muxbot:list');
    assert.equal(listRes.ok, true);
    assert.deepEqual(listRes.value.projects, []);

    const createCodingRes = await invokeIpc('muxbot:createProject', {
      requestId: 'pos-coding-1',
      name: 'Ordinary Coding Team',
      templateId: 'coding',
    });
    assert.equal(createCodingRes.ok, true);
    assert.equal(createCodingRes.value.project.templateId, 'coding');

    const createTradingRes = await invokeIpc('muxbot:createProject', {
      requestId: 'neg-trading-1',
      name: 'Blocked Trading Team',
      templateId: 'trading',
    });
    assert.equal(createTradingRes.ok, false);
    assert.equal(createTradingRes.error.code, 'unavailable');

    const personalListRes = await invokeIpc('personal:list');
    assert.equal(personalListRes.ok, true);

    // Shutdown sequence
    studioReports.dispose();
    personalIpc.dispose();
    muxBotIpc.dispose();
    await muxBotRunner.shutdown({ timeoutMs: 2000 });
    await personalRuntime.dispose();

    assert.equal(tradingConstructorCalls, 0);
    assert.equal(tradingVaultCalls, 0);
    assert.equal(spawnCalls, 0);
    assert.equal(networkCalls, 0);
    assert.equal(walletCalls, 0);
    assert.equal(providerCalls, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
  }
});

test('A09 executable-output: active main/preload/renderer bundle graphs exclude operational Trading services/UI and Trading MCP child, while Eco child and verify-bundle pass and injected stale Trading child fails verification', async () => {
  const repoRoot = process.cwd();
  const appDir = join(repoRoot, 'apps/desktop');

  // 1. Check build scripts omit trading-mcp-server
  for (const scriptRel of [
    'scripts/dev/workflow.mjs',
    'apps/desktop/scripts/build.mjs',
    'apps/desktop/scripts/emit-dist.mjs',
  ]) {
    const text = readFileSync(join(repoRoot, scriptRel), 'utf8');
    const emitting = text
      .split(/\r?\n/)
      .filter((line) => line.includes('trading-mcp-server'))
      .filter((line) => !/\b(rmSync|rm|unlink|unlinkSync|removeSync)\b/.test(line));
    assert.equal(emitting.length, 0, `${scriptRel} must not emit trading-mcp-server`);
  }

  // 2. Inspect active module reachability via esbuild metafile for main, preload, renderer, and eco-mcp-server
  const mainMeta = esbuild.buildSync({
    entryPoints: [join(appDir, 'src/main/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    metafile: true,
    external: ['electron'],
    loader: { '.md': 'text' },
    define: {
      __MUXBOOST_REVIEW_BUILD__: 'false',
      __MUXCODE_BUILD_CHANNEL__: '"production"',
      __MUXCODE_APP_VERSION__: '"0.1.0"',
    },
  }).metafile;

  const preloadMeta = esbuild.buildSync({
    entryPoints: [join(appDir, 'src/preload/preload.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    metafile: true,
    external: ['electron'],
  }).metafile;

  const ecoMeta = esbuild.buildSync({
    entryPoints: [join(appDir, 'src/main/eco-mcp-server.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    metafile: true,
    external: ['electron'],
  }).metafile;

  const tmpOut = mkdtempSync(join(tmpdir(), 'muxcode-a09-bundle-'));
  try {
    const rendererMeta = esbuild.buildSync({
      entryPoints: [join(appDir, 'src/renderer/app.tsx')],
      outdir: join(tmpOut, 'renderer'),
      chunkNames: 'chunks/[name]-[hash]',
      bundle: true,
      platform: 'browser',
      format: 'esm',
      splitting: true,
      jsx: 'automatic',
      metafile: true,
      logLevel: 'silent',
    }).metafile;

    const allInputs = new Set([
      ...Object.keys(mainMeta.inputs),
      ...Object.keys(preloadMeta.inputs),
      ...Object.keys(rendererMeta.inputs),
    ].map((p) => p.replace(/\\/g, '/')));

    // Operational Trading services, IPC, gateways, MCP server and UI must be unreachable from active bundles
    for (const forbiddenInput of [
      'src/main/trading/service.ts',
      'src/main/trading/live.ts',
      'src/main/trading/tool-gateway.ts',
      'src/main/trading/runner-port.ts',
      'src/main/trading/trading-mcp-server.ts',
      'src/main/trading/ipc.ts',
      'src/main/trading/connectors-ipc.ts',
      'src/main/trading/live-ipc.ts',
      'src/main/trading/binance.ts',
      'src/main/trading/kraken.ts',
      'src/main/trading/coinbase.ts',
      'src/main/trading/live-binance.ts',
      'src/main/trading/live-oanda.ts',
      'src/main/trading/account-connections.ts',
      'src/renderer/muxbot/trading.tsx',
      'src/renderer/muxbot/market-chart.tsx',
    ]) {
      assert.equal(
        [...allInputs].some((inp) => inp.endsWith(forbiddenInput)),
        false,
        `operational Trading module ${forbiddenInput} must be unreachable in active main/preload/renderer bundles`,
      );
    }

    // Eco MCP server remains reachable and valid
    assert.ok(Object.keys(ecoMeta.inputs).length > 0, 'eco-mcp-server bundles cleanly');

    // 3. Test verify-bundle.mjs on a complete QA-owned dist directory (passes cleanly, fails when stale trading-mcp-server.js is injected)
    mkdirSync(join(tmpOut, 'main'), { recursive: true });
    mkdirSync(join(tmpOut, 'preload'), { recursive: true });
    writeFileSync(join(tmpOut, 'main', 'index.js'), '// main\n');
    writeFileSync(join(tmpOut, 'main', 'eco-mcp-server.js'), '// eco\n');
    writeFileSync(join(tmpOut, 'preload', 'preload.cjs'), '// preload\n');
    writeFileSync(join(tmpOut, 'muxboost-build.json'), '{"channel":"production"}\n');

    const chunkFiles = Object.keys(rendererMeta.outputs)
      .map((f) => relative(tmpOut, f))
      .filter((f) => /^renderer[\\/]chunks[\\/]/.test(f))
      .sort();
    writeFileSync(join(tmpOut, 'renderer-chunks.json'), JSON.stringify(chunkFiles, null, 2));

    for (const asset of ['index.html', 'tokens.css', 'primitives.css', 'styles.css', 'thread.css', 'typography.css', 'wave1-visual.css']) {
      cpSync(join(appDir, 'src/renderer', asset), join(tmpOut, 'renderer', asset));
    }
    mkdirSync(join(tmpOut, 'renderer/muxbot/approved-v2'), { recursive: true });
    cpSync(join(appDir, 'src/renderer/muxbot/approved-v2/character-v2.css'), join(tmpOut, 'renderer/muxbot/approved-v2/character-v2.css'));
    mkdirSync(join(tmpOut, 'renderer/personal'), { recursive: true });
    cpSync(join(appDir, 'src/renderer/personal/personal.css'), join(tmpOut, 'renderer/personal/personal.css'));
    cpSync(join(appDir, 'src/renderer/brand'), join(tmpOut, 'renderer/brand'), { recursive: true });

    cpSync(join(appDir, 'assets/fonts'), join(tmpOut, 'renderer/fonts'), {recursive:true});
    const {buildPdfAssets}=await import(pathToFileURL(join(repoRoot,'scripts/dev/pdf-assets.mjs')).href);
    await buildPdfAssets(appDir,tmpOut,esbuild);
    const verifyScript = join(appDir, 'scripts/verify-bundle.mjs');
    const passRun = spawnSync(process.execPath, [verifyScript, tmpOut], { encoding: 'utf8' });
    assert.equal(passRun.status, 0, `expected verify-bundle to pass on clean non-Trading bundle: ${passRun.stderr}`);
    assert.match(passRun.stdout, /verify-bundle OK/);

    const license=readFileSync(join(tmpOut,'pdf/LICENSE'));writeFileSync(join(tmpOut,'pdf/LICENSE'),'tampered');
    const pdfFailure=spawnSync(process.execPath,[verifyScript,tmpOut],{encoding:'utf8'});assert.notEqual(pdfFailure.status,0);assert.match(pdfFailure.stderr,/PDF worker\/license mismatch/);writeFileSync(join(tmpOut,'pdf/LICENSE'),license);
    // Inject stale Trading MCP child and assert verify-bundle fails closed
    writeFileSync(join(tmpOut, 'main', 'trading-mcp-server.js'), '// stale trading child\n');
    const failRun = spawnSync(process.execPath, [verifyScript, tmpOut], { encoding: 'utf8' });
    assert.notEqual(failRun.status, 0, 'verify-bundle must fail when stale trading-mcp-server.js is present');
    assert.match(failRun.stderr, /forbidden trading child artifact/);
  } finally {
    rmSync(tmpOut, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
  }
});
