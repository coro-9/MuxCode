import {
  NATIVE_TOOLS,
  object,
  keys,
  validateTool,
  type ToolIntent,
} from "./tools.js";
/** llama.cpp b10809 Jinja/autoparser returns structured tool_calls. Prose is never executable. */
export const TOOL_CALL_MODE =
  "muxboost-json-schema-v1 (llama.cpp grammar + JSON.parse + Host validation)";
export function parseNativeCall(
  message: unknown,
): { id: string; intent: ToolIntent } | null {
  const m = object(message);
  if (
    m.tool_calls === undefined ||
    (Array.isArray(m.tool_calls) && !m.tool_calls.length)
  )
    return null;
  if (!Array.isArray(m.tool_calls) || m.tool_calls.length !== 1)
    throw new Error("ONE_TOOL_CALL_REQUIRED");
  const call = object(m.tool_calls[0]);
  keys(call, ["type", "function", "id", "index"]);
  if (
    call.type !== "function" ||
    typeof call.id !== "string" ||
    !/^[\w-]{1,128}$/.test(call.id)
  )
    throw new Error("INVALID_TOOL_CALL");
  const fn = object(call.function);
  keys(fn, ["name", "arguments"]);
  if (typeof fn.arguments !== "string" || fn.arguments.length > 2000)
    throw new Error("INVALID_TOOL_ARGUMENTS");
  return {
    id: call.id,
    intent: validateTool({
      tool: fn.name,
      arguments: JSON.parse(fn.arguments),
    }),
  };
}
export { NATIVE_TOOLS };
