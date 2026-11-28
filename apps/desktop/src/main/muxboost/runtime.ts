import {conversationOperation,finalConversationDispatch,acknowledgeConversationDispatch} from '../conversation-operation.js';
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { availableParallelism, freemem } from "node:os";
import { createServer } from "node:net";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { Backend, Metrics, ModelId } from "../../muxboost/contracts.js";
import { Artifacts } from "./artifacts.js";
import { ModelDownloads } from "./downloads.js";
import { owned } from "./owned-paths.js";

const execFileAsync = promisify(execFile);
export type ChatInput = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: unknown[];
  tool_call_id?: string;
};
export function cpuProfile(id: ModelId): {
  context: number;
  threads: number;
  batchThreads: number;
  batch: number;
  ubatch: number;
  idleMs: number;
} {
  const threads =
    id === "eco"
      ? 1
      : Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2)));
  return {
    context: id === "eco" ? 2048 : 4096,
    threads,
    batchThreads: threads,
    batch: id === "eco" ? 128 : 256,
    ubatch: id === "eco" ? 64 : 128,
    idleMs: id === "eco" ? 300000 : 120000,
  };
}
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}
function safeEnv(
  root: string,
  executable: string,
  key?: string,
): NodeJS.ProcessEnv {
  const win = process.env.SystemRoot ?? "C:\\Windows";
  return {
    SystemRoot: win,
    WINDIR: win,
    PATH: `${dirname(executable)};${join(win, "System32")}`,
    TEMP: join(root, "cache", "runtime"),
    TMP: join(root, "cache", "runtime"),
    LLAMA_CACHE: join(root, "cache", "runtime"),
    ...(key ? { LLAMA_API_KEY: key } : {}),
  };
}
export async function processMetrics(pid: number): Promise<{
  ramBytes: number;
  peakRamBytes: number;
  cpuSeconds: number;
} | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || process.platform !== "win32")
    return null;
  try {
    const { stdout } = await execFileAsync(
      join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$p=Get-Process -Id ${pid} -ErrorAction Stop; @{ramBytes=$p.WorkingSet64;peakRamBytes=$p.PeakWorkingSet64;cpuSeconds=$p.TotalProcessorTime.TotalSeconds} | ConvertTo-Json -Compress`,
      ],
      { windowsHide: true, timeout: 5000, maxBuffer: 4096 },
    );
    const value = JSON.parse(stdout);
    return typeof value.ramBytes === "number" ? value : null;
  } catch {
    return null;
  }
}
export class LocalRuntime {
  private child: ChildProcess | null = null;
  private readonly ownedStops = new WeakMap<ChildProcess, number>();
  private activeId: ModelId | null = null;
  private key = "";
  private port = 0;
  private gpu = false;
  private idle?: ReturnType<typeof setTimeout>;
  private request?: AbortController;
  private lifecycle?: AbortController;
  private diagnostic = "";
  private busy = false;
  private admissionEnabled = true;
  private generation = 0;
  private loading?: { id: ModelId; gpu: boolean; generation: number; promise: Promise<void> };
  lastGpuFailure?: string;
  constructor(
    readonly root: string,
    readonly artifacts: Artifacts,
    readonly downloads: ModelDownloads,
  ) {}
  get pid(): number | undefined {
    return this.child?.pid;
  }
  get model(): ModelId | null {
    return this.activeId;
  }
  get diagnosticTail(): string {
    return this.diagnostic;
  }
  get admissionGeneration():number{return this.generation;}
  get endpointInfo(): { host: string; port: number; authenticated: boolean } {
    return { host: "127.0.0.1", port: this.port, authenticated: !!this.key };
  }
  /** Synchronous global admission fence. Closing it aborts startup and inference
   * before any asynchronous service shutdown work begins. */
  setAdmissionEnabled(enabled: boolean): void {
    if (this.admissionEnabled === enabled) return;
    this.admissionEnabled = enabled;
    this.generation++;
    if (!enabled) {
      this.lifecycle?.abort();
      this.request?.abort();
      if (this.activeId) this.downloads.states[this.activeId].runtime = "Stopping";
    }
  }
  private assertAdmission(generation?: number): void {
    if (!this.admissionEnabled || (generation !== undefined && generation !== this.generation))
      throw new Error("LOCAL_RUNTIME_OFF");
  }
  private armIdle(id: ModelId): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      // unload records a failed stop on the model state before rejecting. The
      // idle timer has no caller to receive that rejection, so consume it here.
      void this.unload().catch(() => undefined);
    }, cpuProfile(id).idleMs);
    this.idle.unref();
  }
  async load(
    id: ModelId,
    gpu: boolean,
    externalSignal?: AbortSignal,
  ): Promise<void> {
    this.assertAdmission();
    externalSignal?.throwIfAborted();
    if (
      this.activeId === id &&
      this.child &&
      this.gpu === gpu &&
      this.downloads.states[id].runtime === "Running"
    ) {
      this.armIdle(id);
      return;
    }
    if (this.loading) {
      if (this.loading.generation !== this.generation) {
        await this.loading.promise.catch(() => undefined);
        this.assertAdmission();
        return this.load(id, gpu, externalSignal);
      }
      if (this.loading.id !== id || this.loading.gpu !== gpu) throw new Error("LOCAL_RUNTIME_BUSY");
      return this.loading.promise;
    }
    const generation = this.generation;
    const promise = this.loadOwned(id, gpu, externalSignal, generation);
    this.loading = { id, gpu, generation, promise };
    try { await promise; }
    finally { if (this.loading?.promise === promise) this.loading = undefined; }
  }
  private async loadOwned(id: ModelId, gpu: boolean, externalSignal: AbortSignal | undefined, generation: number): Promise<void> {
    this.assertAdmission(generation);
    await this.stopOwned();
    this.assertAdmission(generation);
    if (!(await this.downloads.verify(id)))
      throw new Error("Model is not installed and verified.");
    this.assertAdmission(generation);
    externalSignal?.throwIfAborted();
    const minimumFreeBytes = (id === "high" ? 3 : 1.2) * 1024 * 1024 * 1024;
    if (freemem() < minimumFreeBytes) throw new Error("LOCAL_RUNTIME_LOW_MEMORY");
    const life = new AbortController();
    this.lifecycle = life;
    const externalAbort = (): void => life.abort();
    externalSignal?.addEventListener("abort", externalAbort, { once: true });
    let device: string | undefined;
    if (gpu && (await this.artifacts.verify("vulkan"))) {
      try {
        const exe = await this.artifacts.executable("vulkan");
        const { stdout, stderr } = await execFileAsync(
          exe,
          ["--list-devices", "--offline"],
          {
            windowsHide: true,
            timeout: 15000,
            maxBuffer: 16000,
            env: safeEnv(this.root, exe),
            signal: life.signal,
          },
        );
        const devices = (stdout + stderr)
          .split("\n")
          .map((line) => /^(Vulkan\d+):\s*(.+)$/.exec(line.trim()))
          .filter((x) => x !== null);
        device =
          devices.find((x) => /NVIDIA|Radeon RX|Intel Arc/i.test(x[2]))?.[1] ??
          devices[0]?.[1];
      } catch (e) {
        this.lastGpuFailure =
          e instanceof Error ? e.message : "GPU discovery failed";
      }
    }
    this.downloads.states[id].gpuUnavailable = gpu && !device;
    try {
      life.signal.throwIfAborted();
      if (device) {
        try {
          await this.start(id, "Vulkan", device, life.signal, generation);
        } catch (e) {
          this.lastGpuFailure =
            (e instanceof Error ? e.message : "GPU startup failed") +
            "\n" +
            this.diagnostic.slice(-5000);
          await this.killChild();
          life.signal.throwIfAborted();
          this.downloads.states[id].gpuUnavailable = true;
          await this.start(id, "CPU", undefined, life.signal, generation);
        }
      } else await this.start(id, "CPU", undefined, life.signal, generation);
      this.assertAdmission(generation);
      this.gpu = gpu;
      this.armIdle(id);
    } catch (e) {
      await this.killChild();
      if (generation === this.generation) this.downloads.states[id].runtime = life.signal.aborted
        ? "Stopped" : "Error";
      throw e;
    } finally {
      externalSignal?.removeEventListener("abort", externalAbort);
    }
  }
  private async start(
    id: ModelId,
    backend: Backend,
    device: string | undefined,
    signal: AbortSignal,
    generation: number,
  ): Promise<void> {
    const state = this.downloads.states[id],
      profile = cpuProfile(id);
    state.runtime = "Loading";
    delete state.error;
    delete state.backend;
    const exe = await this.artifacts.executable(
      backend === "CPU" ? "cpu" : "vulkan",
    );
    const cache = await owned(this.root, "cache", "runtime");
    await mkdir(cache, { recursive: true });
    this.port = await freePort();
    this.key = randomBytes(32).toString("hex");
    this.diagnostic = "";
    this.activeId = id;
    const args = [
      "--model",
      await this.downloads.path(id),
      "--host",
      "127.0.0.1",
      "--port",
      String(this.port),
      "--offline",
      "--no-webui",
      "--no-ui-mcp-proxy",
      "--jinja",
      "--chat-template-kwargs",
      '{"enable_thinking":false}',
      "--reasoning",
      "off",
      "--reasoning-budget",
      "0",
      "--parallel",
      "1",
      "--ctx-size",
      String(profile.context),
      "--threads",
      String(profile.threads),
      "--threads-batch",
      String(profile.batchThreads),
      "--batch-size",
      String(profile.batch),
      "--ubatch-size",
      String(profile.ubatch),
      "--cache-ram",
      "0",
      "--gpu-layers",
      backend === "CPU" ? "0" : "99",
      "--device",
      device ?? "none",
      "--log-colors",
      "off",
    ];
    if (backend === "CPU") args.push("--no-op-offload");
    if (backend === "Vulkan") args.push("--verbosity", "4");
    const started = performance.now();
    const child = spawn(exe, args, {
      cwd: dirname(exe),
      env: safeEnv(this.root, exe, this.key),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    this.child = child;
    let fault: Error | null = null,
      offloaded = false;
    const capture = (data: Buffer): void => {
      let value = data.toString("utf8").replaceAll(this.key, "[local key]");
      // No prompts are logged by the configured server. Retain only a bounded diagnostic tail.
      value = value.replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
      this.diagnostic = (this.diagnostic + value).slice(-12000);
      if (/offloaded\s+[1-9]\d*\/\d+\s+layers/i.test(this.diagnostic))
        offloaded = true;
    };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    child.once("error", (e) => {
      fault = e;
    });
    child.once("exit", (code) => {
      fault ??= new Error("LOCAL_RUNTIME_EXIT_" + code);
      if (this.child === child) {
        this.child = null;
        if (this.ownedStops.has(child)) {
          state.runtime = "Stopped";
        } else {
          state.runtime = "Error";
          state.error = "Local runtime stopped unexpectedly";
        }
        this.request?.abort();
      }
    });
    const timeout = AbortSignal.timeout(90000);
    const combined = AbortSignal.any([signal, timeout]);
    while (true) {
      combined.throwIfAborted();
      if (fault) throw fault;
      try {
        const r = await fetch(`http://127.0.0.1:${this.port}/health`, {
          headers: { Authorization: `Bearer ${this.key}` },
          signal: AbortSignal.any([combined, AbortSignal.timeout(1000)]),
          redirect: "error",
        });
        if (r.ok && ((await r.json()) as any).status === "ok") break;
        await r.body?.cancel();
      } catch (e) {
        if (combined.aborted) throw e;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (backend === "Vulkan" && !offloaded)
      throw new Error("GPU_OFFLOAD_NOT_CONFIRMED");
    this.assertAdmission(generation);
    signal.throwIfAborted();
    state.runtime = "Running";
    state.backend = backend;
    state.metrics = {
      context: profile.context,
      threads: profile.threads,
      batchThreads: profile.batchThreads,
      loadMs: performance.now() - started,
    };
    const m = child.pid ? await processMetrics(child.pid) : null;
    if (m) {
      state.metrics.ramBytes = m.ramBytes;
      state.metrics.peakRamBytes = m.peakRamBytes;
    }
    this.assertAdmission(generation);
  }
  async complete(
    id: ModelId,
    gpu: boolean,
    messages: ChatInput[],
    options: {
      maxTokens?: number;
      schema?: object;
      tools?: unknown[];
      toolChoice?: unknown;
      onToken?: (text: string) => void;
      signal?: AbortSignal;
    } = {},
  ): Promise<any> {
    this.assertAdmission();
    await this.load(id, gpu, options.signal);
    this.assertAdmission();
    options.signal?.throwIfAborted();
    const admission=this.generation;
    const destination={providerId:'muxboost-local',modelId:id,sessionId:'local:'+conversationOperation()?.owner,generation:admission};
    const payload={
            messages,
            temperature: 0,
            max_tokens: Math.min(
              options.maxTokens ?? (id === "eco" ? 256 : 512),
              768,
            ),
            stream: !!options.onToken,
            stream_options: options.onToken
              ? { include_usage: true }
              : undefined,
            chat_template_kwargs: { enable_thinking: false },
            ...(options.schema
              ? {
                  response_format: {
                    type: "json_schema",
                    json_schema: {
                      name: "muxboost",
                      strict: true,
                      schema: options.schema,
                    },
                  },
                }
              : {}),
            ...(options.tools
              ? {
                  tools: options.tools,
                  tool_choice: options.toolChoice ?? "auto",
                  parallel_tool_calls: false,
                }
              : {}),
          };
    await conversationOperation()?.certifyMemoryRequest?.(payload);
    const disclosureReceipt=await finalConversationDispatch(destination,{payload,stateless:true});
    options.signal?.throwIfAborted();this.assertAdmission(admission);
    if (this.busy) throw new Error("LOCAL_RUNTIME_BUSY");
    this.busy = true;
    clearTimeout(this.idle);
    const controller = new AbortController();
    this.request = controller;
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(180000),
      ...(options.signal ? [options.signal] : []),
    ]);
    const started = performance.now();
    let first: number | undefined;
    try {
      const r = await fetch(
        `http://127.0.0.1:${this.port}/v1/chat/completions`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.key}`,
            "Content-Type": "application/json",
          },
          redirect: "error",
          signal,
          body: JSON.stringify(payload),
        },
      );
      if (!r.ok) {
        await r.body?.cancel();
        throw new Error("LOCAL_INFERENCE_HTTP_" + r.status);
      }
      let result: any;
      if (options.onToken) {
        if (!r.body) throw new Error("LOCAL_STREAM_MISSING");
        const reader = r.body.getReader(),
          decoder = new TextDecoder();
        let pending = "",
          content = "",
          usage: any,
          timings: any;
        let finished = false,
          finishReason: string | null = null;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          pending += decoder.decode(chunk.value, { stream: true });
          if (pending.length > 100000) throw new Error("LOCAL_STREAM_LIMIT");
          let newline: number;
          while ((newline = pending.indexOf("\n")) >= 0) {
            const line = pending.slice(0, newline).trim();
            pending = pending.slice(newline + 1);
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6);
            if (data === "[DONE]") {
              finished = true;
              continue;
            }
            const event = JSON.parse(data),
              text = event.choices?.[0]?.delta?.content;
            if (typeof text === "string" && text) {
              first ??= performance.now() - started;
              content += text;
              if (content.length > 24000) throw new Error("LOCAL_OUTPUT_LIMIT");
              options.onToken(text);
            }
            usage = event.usage ?? usage;
            timings = event.timings ?? timings;
            finishReason = event.choices?.[0]?.finish_reason ?? finishReason;
          }
        }
        if (!finished) throw new Error("LOCAL_STREAM_INTERRUPTED");
        result = {
          choices: [
            {
              message: { role: "assistant", content },
              finish_reason: finishReason,
            },
          ],
          usage,
          timings,
        };
      } else {
        const text = await r.text();
        if (text.length > 100000) throw new Error("LOCAL_OUTPUT_LIMIT");
        result = JSON.parse(text);
      }
      await acknowledgeConversationDispatch(destination,result.choices?.[0]?.message?.content,disclosureReceipt);
      const tokens = result.usage?.completion_tokens;
      Object.assign(this.downloads.states[id].metrics, {
        ...(first !== undefined ? { firstTokenMs: first } : {}),
        ...(Number.isFinite(tokens) ? { outputTokens: tokens } : {}),
        ...(Number.isFinite(result.timings?.predicted_per_second)
          ? { tokensPerSecond: result.timings.predicted_per_second }
          : {}),
      });
      return result;
    } catch (e) {
      const state = this.downloads.states[id];
      if (controller.signal.aborted || options.signal?.aborted) {
        if (!this.admissionEnabled) state.runtime = "Stopping";
        else state.runtime = this.child && this.activeId === id ? "Running" : "Stopped";
      } else {
        state.runtime = "Error";
        state.error =
          "Local inference was interrupted or failed. Retry to reload the model.";
        await this.killChild();
      }
      throw e;
    } finally {
      this.busy = false;
      this.request = undefined;
      if (this.activeId === id && this.child) this.armIdle(id);
    }
  }
  async refreshMetrics(): Promise<Metrics> {
    const id = this.activeId,
      m = this.pid ? await processMetrics(this.pid) : null;
    if (id && m)
      Object.assign(this.downloads.states[id].metrics, {
        ramBytes: m.ramBytes,
        peakRamBytes: m.peakRamBytes,
      });
    return id ? this.downloads.states[id].metrics : {};
  }
  private async killChild(): Promise<void> {
    const child = this.child;
    if (!child) return;
    if (child.exitCode !== null || child.signalCode !== null) {
      if (this.child === child) this.child = null;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("LOCAL_RUNTIME_SHUTDOWN_TIMEOUT")),
        5000,
      );
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill();
    });
    if (this.child === child) this.child = null;
  }
  async unload(): Promise<void> {
    this.generation++;
    this.lifecycle?.abort();
    this.request?.abort();
    const id = this.activeId;
    if (id) this.downloads.states[id].runtime = "Stopping";
    try {
      await this.stopOwned();
      // The child exit listener reports an unexpected exit while a model is
      // running. A successful explicit unload owns that exit and leaves the
      // model stopped, so do not leak the transient exit diagnostic into the
      // OFF status card.
      if (id) delete this.downloads.states[id].error;
    } catch (error) {
      if (id) {
        const state = this.downloads.states[id];
        state.runtime = "Error";
        state.error = "The local model process did not stop within 5 seconds. It may still be running; retry Stop.";
      }
      throw error;
    }
  }
  private async stopOwned(): Promise<void> {
    clearTimeout(this.idle);
    this.lifecycle?.abort();
    this.request?.abort();
    const id = this.activeId, child = this.child;
    // Attribute only this child's exit to an active owned stop. Count concurrent
    // stop waiters so one failed attempt cannot erase another live stop intent.
    if (child) this.ownedStops.set(child, (this.ownedStops.get(child) ?? 0) + 1);
    try {
      await this.killChild();
    } finally {
      if (child) {
        const remaining = (this.ownedStops.get(child) ?? 1) - 1;
        if (remaining > 0) this.ownedStops.set(child, remaining);
        else this.ownedStops.delete(child);
      }
    }
    this.activeId = null;
    this.key = "";
    this.port = 0;
    if (id) {
      this.downloads.states[id].runtime = "Stopped";
      delete this.downloads.states[id].backend;
    }
  }
  killOnExit(): void {
    this.child?.kill();
  }
}
