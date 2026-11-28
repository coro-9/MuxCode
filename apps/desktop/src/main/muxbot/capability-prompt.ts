import { CAPABILITY_LIST_DESCRIPTION, CAPABILITY_REQUEST_DESCRIPTION } from './native-input.js';
import { promptJson } from './prompt-data.js';

interface CapabilityPromptEntry {
  readonly capabilityId: string;
  readonly lane: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  readonly constraints?: Record<string, unknown>;
}

/** The resolver has already intersected the registry with this invocation's
 * scope. Carry its exact schemas into the marker-only fallback; never build
 * a second registry or expand a helper's capabilities here. */
export function capabilityDiscoveryPrompt(capabilities: readonly CapabilityPromptEntry[]): string {
  return [
    CAPABILITY_LIST_DESCRIPTION,
    CAPABILITY_REQUEST_DESCRIPTION,
    'Use callable tools for discovery and requests when they are available. Only if mux_request_capability is unavailable, emit {"mux_capability_request":{"capabilityId":"<exact authorized capabilityId>","purpose":"<needed work>","args":{}}} using the snapshot below; replace args with operands matching that entry\'s schema. This marker requests work; it is not a completed domain result. Discovery has no text request marker. If an exact ID or necessary operand is unavailable, report the missing input instead of inventing it.',
    'Read completed host packets through the packet-read tool actually advertised on this invocation\'s surface and its declared input schema. A callable tool and its arguments must not be wrapped as a capability request.',
    ...(capabilities.length === 0 ? ['This snapshot contains no requestable capability IDs. Use the discovery tool if available to refresh it; an empty snapshot never permits guessing a capability.'] : []),
    `Authorized capability snapshot: ${promptJson(capabilities.map(({ capabilityId, lane, description, inputSchema, constraints }) => ({ capabilityId, lane, ...(description ? { description } : {}), ...(inputSchema === undefined ? {} : { inputSchema }), ...(constraints === undefined ? {} : { constraints }) })))}`,
  ].join('\n');
}
