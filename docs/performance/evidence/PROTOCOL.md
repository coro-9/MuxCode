# Sol 6.1, Eco and Adaptive Savings on multi-file tasks

This plan was written before the first model turn. The unit is one independent, single-turn implementation of a synthetic project task, with multiple tool calls allowed. Each arm sees identical project bytes, file names, instructions, model and requested reasoning effort. Source contents must be retrieved. The runner gives every arm the same read-only workspace tool backed by MuxCode's Files reader. Models choose which files, ranges and offered tools to use. The submitted complete source module is the answer. Held-out tests run after submission.

| Arm | Workspace reader | Production Eco | Production Adaptive Savings |
|---|---|---|---|
| Sol | Yes | Off | Off |
| Sol + Eco | Yes | On, default tool declarations | Off |
| Sol + Eco + Jev | Yes | On | On, one independent real routing decision at session opening |

The exercise runs in a restricted provider session so the assistant can inspect only the disposable project. The file set and ability to submit working code are identical. External programs, machine metadata, edits outside the answer, other account integrations and model-run tests are excluded in every arm. The ordinary desktop shell is outside this experiment. All shipping Eco declarations selected by the product are measured. Calls that exceed the common read-only task stay visible as refusals.

Two tasks and two repetitions give four opportunities per arm. Order by task block is S/E/J, J/S/E, J/E/S and E/S/J. Repetitions use fresh threads and fresh workspaces. Direct mode and Eco do not call Jev. There is no deterministic capability override. One Sol answer per slot, no feedback and no retry of an unsuccessful answer. Grades report cases and complete solutions. The small, selected sample does not support population-wide claims.

The primary performance measure is provider-reported cumulative Sol input, including cache hits. Uncached input is input minus cached input. Also retain Sol output/reasoning, tool-result UTF-8 bytes, schema bytes, logical turn starts, provider usage-event counts, elapsed time, tagged Jev tokens, POST count, decision latency, effective bundles and fallback. Elapsed times distinguish local configuration, session readiness, and the Sol turn. Jev tokens remain separate. Account-wide rounded quota readings are unsuitable for per-task attribution. Billable Sol HTTP counts, provider CPU and dollar cost are unavailable.

Run sequentially. Count a pre-submission infrastructure stop separately. Stop individual turns after five minutes. Stop further live work for repeated infrastructure failures, lost authorization or a 20 GiB disk floor. Complete the first six slots before authorizing the second six against a one-million observed Sol-input budget projected from the first six. Receive-only output recovery is allowed for the same completed model turn. Preserve every attempted slot and reason for early stopping.
