import type { MuxBoostApi } from "../../muxboost/contracts.js";
import type {
  TurnAssistRequest,
  TurnAssistResult,
} from "../../muxboost/pass2-contracts.js";
/** Shared pre-dispatch boundary. A preview never changes prompt, attachments, Skills or provider binding. */
export async function prepareProviderSend(
  api: Pick<MuxBoostApi, "prepareTurn" | "cancelAssist"> | undefined,
  request: TurnAssistRequest,
  signal: AbortSignal,
  current: () => boolean,
  timeoutMs = 11000,
): Promise<TurnAssistResult> {
  if (!api) return { generation: request.generation, status: "off" };
  if (signal.aborted || !current())
    return { generation: request.generation, status: "cancelled" };
  let timer: ReturnType<typeof setTimeout> | undefined,
    cancelListener: () => void = () => {};
  const cancel = () => {
    void api.cancelAssist(request.generation).catch(() => undefined);
  };
  try {
    const interruption = new Promise<TurnAssistResult>((resolve) => {
      cancelListener = () => {
        cancel();
        resolve({ generation: request.generation, status: "cancelled" });
      };
      signal.addEventListener("abort", cancelListener, { once: true });
      timer = setTimeout(() => {
        cancel();
        resolve({ generation: request.generation, status: "unavailable" });
      }, timeoutMs);
    });
    const result = await Promise.race([api.prepareTurn(request), interruption]);
    if (
      signal.aborted ||
      !current() ||
      result.generation !== request.generation
    )
      return { generation: request.generation, status: "cancelled" };
    return result;
  } catch {
    return {
      generation: request.generation,
      status: signal.aborted || !current() ? "cancelled" : "unavailable",
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancelListener);
  }
}
