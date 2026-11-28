import { useId, useState } from 'react';
import type { ToolActivity } from '@muse-code-desktop/shared-contracts';
import type { OwnedToolActivity } from './tool-timeline.js';

export type CodingPlanStep = NonNullable<ToolActivity['plan']>[number];
export interface CodingPlanTurn {
  readonly role: 'user' | 'assistant' | 'status';
  readonly state: string;
  readonly work?: readonly OwnedToolActivity[];
}

/** Select only the latest assistant turn's plan from the exact current scope. */
export function latestCodingTaskPlan(
  turns: readonly CodingPlanTurn[],
  conversationId: string,
  generation: number,
): { readonly steps: readonly CodingPlanStep[]; readonly turnState: string } | null {
  const latest = [...turns].reverse().find((turn) => turn.role !== 'user');
  if (!latest) return null;
  const activity = [...(latest.work ?? [])].reverse().find((item) =>
    item.providerId === 'codex' &&
    item.conversationId === conversationId &&
    item.generation === generation &&
    Array.isArray(item.plan) &&
    item.plan.length > 0,
  );
  return activity?.plan ? { steps: activity.plan, turnState: latest.state } : null;
}

function turnLabel(state: string, unfinished: number): string {
  if (state === 'failed') return 'Turn failed';
  if (state === 'stopped') return 'Turn stopped';
  if (state === 'completed') return unfinished > 0 ? 'Turn ended with steps not marked complete' : 'Turn completed';
  if (state === 'running' || state === 'streaming') return 'In progress';
  return 'Turn status unknown';
}

function stepLabel(state: CodingPlanStep['state'], turnState: string): string {
  if (state === 'running' && turnState === 'stopped') return 'Stopped';
  if (state === 'running' && (turnState === 'failed' || turnState === 'completed')) return 'Not marked complete';
  return state === 'completed' ? 'Completed' : state === 'running' ? 'In progress' : 'Pending';
}

export function CodingTaskProgress({
  steps,
  turnState,
}: {
  readonly steps: readonly CodingPlanStep[];
  readonly turnState: string;
}): React.ReactElement | null {
  const [expanded, setExpanded] = useState(true);
  const listId = useId();
  if (!steps.length) return null;
  const completed = steps.filter((step) => step.state === 'completed').length;
  const unfinished = steps.length - completed;
  return (
    <section className="coding-task-progress" aria-label="Coding task progress" data-turn-state={turnState}>
      <button
        type="button"
        className="coding-task-progress-toggle"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="coding-task-progress-title" title="Provider-reported plan; completed steps are not independent test verification.">Tasks · provider-reported</span>
        <span className="coding-task-progress-count">{completed} of {steps.length} completed</span>
        <span className="coding-task-progress-state">{turnLabel(turnState, unfinished)}</span>
      </button>
      <ol id={listId} className="coding-task-progress-steps" hidden={!expanded}>
        {steps.map((step) => (
          <li key={step.id ?? `legacy:${step.state}:${step.text}`} className={`coding-task-step${step.state === 'completed' ? ' is-completed' : ''}`} data-state={step.state === 'running' && turnState === 'stopped' ? 'stopped' : step.state}>
            <span className="coding-task-step-status">{stepLabel(step.state, turnState)}</span>
            <span className="coding-task-step-text">{step.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
