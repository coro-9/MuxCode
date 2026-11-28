# MuxBoost performance

Across four matched runs on two multi-file coding tasks, **Sol + Eco + Jev used 148,829 Sol input tokens, 7.55% fewer than ordinary Eco’s 160,988**. Sol alone used 147,227, the lowest total of the three. All 12 submitted solutions passed their held-out tests.

![Three vertical bars show Sol alone at 147,227 input tokens, ordinary Eco at 160,988, and Eco with Jev at 148,829. Input includes cache hits. Jev's separate provider usage is excluded.](charts/readme/sol-input.svg)

| Sol 6.1 configuration | Passing solutions | Held-out test executions passed | Sol input | Uncached Sol input | Sol output | Median elapsed time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Sol alone | 4/4 | 340/340 | 147,227 | 73,115 | 6,117 | 40.54 s |
| Sol + ordinary Eco | 4/4 | 340/340 | 160,988 | 90,844 | 6,218 | 41.38 s |
| Sol + Eco + Jev | 4/4 | 340/340 | 148,829 | 84,445 | 6,231 | 41.96 s |

The headline uses the pooled counts, `(160,988 − 148,829) ÷ 160,988 = 7.55%`. With cached tokens excluded, the reduction against ordinary Eco was **7.04%**. Against Sol alone, the routed configuration used **1.09% more total input** and **15.50% more uncached input**. Provider billing, subscription quota and monetary savings could not be attributed to these runs. [Per-run data](evidence/current-trials.csv) · [Recorded usage and grades](evidence/run-receipts.json)

### Where the difference came from

The shipment task required pricing an order using packaging rules, routes, tariffs and a shipping calendar. The dependency task required finding which packages to rebuild after a change. Repeating each task exposed how much tool use can vary on identical inputs.

| Matched run | Sol alone | Ordinary Eco | Eco + Jev | Sol input saved versus ordinary Eco |
| --- | ---: | ---: | ---: | ---: |
| Shipment pricing · first | 36,042 | 58,218 | 37,431 | 20,787 fewer |
| Dependency rebuild · first | 35,573 | 37,915 | 36,945 | 970 fewer |
| Shipment pricing · repeat | 36,125 | 26,858 | 37,500 | 10,642 more |
| Dependency rebuild · repeat | 39,487 | 37,997 | 36,953 | 1,044 fewer |

![Paired bars for the four runs. The largest difference favors Jev on the first shipment run. The shipment repeat favors ordinary Eco.](charts/readme/matched-runs.svg)

**The first shipment run drove the pooled saving.** Ordinary Eco made three overlapping reads of the tariff table, repeating 41 lines. Across the other three runs combined, Jev + Eco used 111,398 Sol input tokens versus 102,770 with ordinary Eco. Tool traces identify the repeated reads, but cannot assign the entire difference to them. All runs used the shipping reader. The performance effect of a later pagination fix remains unmeasured. [Returned line ranges](evidence/reader-ranges.json) · [Individual receipts and fixture hashes](evidence/run-receipts.json)

### What Jev changed and what it cost

Eco makes tools available to Sol. Jev is the session-opening router that selects which Eco tools to offer. All three configurations also had the same general workspace reader. Ordinary Eco exposed six Eco tools. On every routed turn Jev selected the three-tool `EDIT` bundle. The declarations for the common reader and the offered Eco tools shrank from 4,735 to 2,807 UTF-8 bytes before provider framing. Sol still chose how to read the files. It used the common reader 40 times and the Eco reader zero times across the routed runs.

| Routing measurement | Recorded value |
| --- | ---: |
| Jev requests / parsed decisions / fallbacks | 4 / 4 / 0 |
| Jev input / output tokens across those requests | 2,776 / 328 |
| Median Jev request latency | 385 ms |

Each configuration started four Sol turns. The provider supplied usage notifications but did not expose an attributable count of billable Sol HTTP requests. The Sol token figures exclude Jev’s own usage. The elapsed-time medians include configuration, routing when enabled, session readiness and the Sol response. Grading, credential setup and shared host startup fall outside that clock. The routed configuration had the highest observed median elapsed time. [Routing receipts and accounting boundaries](evidence/README.md)

### Method and limits

We used MuxCode 1.0.1’s shipping tool declarations and router in a restricted, single-turn harness on one Windows machine. For each matched run we kept the Sol model, requested medium reasoning effort, task instructions, file bytes, permitted reads and grading rules fixed. Sol had to retrieve the source and submit one complete replacement module. Each turn used a fresh workspace and session. No model received grading feedback or another attempt in the main study. The harness excluded shell execution, in-place edits and model-run tests.

The shipment project contained 11 files and 83 hidden cases. The rebuild project contained nine files and 87. That makes **170 distinct cases** per setting, each exercised twice. The study covers two selected projects. Actual run order differed from the plan during router setup, and provider caching and model choices varied. These observations establish the counts for this sample. Broader speed, reliability and savings estimates would require more workloads and repetitions. [Prespecified protocol](evidence/PROTOCOL.md) · [Observed order and replay instructions](evidence/README.md)

### Earlier evidence on tool output

In a separate September 2026 experiment, Luna 5.6 completed the same three-turn Mini Log Analyzer task with Adaptive Savings off and on. After a PATH repair gave both settings access to the same trusted tool directories, **captured tool-result text fell from 44,419 to 28,762 bytes (35.25%)**. This measure includes completed command output and dynamic-tool text. Its value depends on which response framing is counted.

![Historical Luna experiment after the PATH correction. Adaptive off returned 44,419 bytes of captured tool-result text and adaptive on returned 28,762 bytes. One matched three-turn task.](charts/readme/historical-tool-text.svg)

In that pair, primary input fell from 297,753 to 283,893 tokens (4.65%), and uncached input from 38,169 to 32,757 (14.18%). Both settings passed the same ten final hidden checks. The tool-text result met the experiment’s acceptance threshold. The primary-token result fell short of its prespecified 10% threshold. An earlier pair showed a 15.46% primary-input reduction, but only the adaptive setting could run native Python tests. Each experiment had one matched pair. The effect of the PATH repair itself remains unidentified. [Historical counts and original receipt hashes](evidence/history-summary.json)

### Public exercises and external benchmarks

**MuxCode on two Aider exercises.** We separately ran transpose and variable-length-quantity through our own single-turn harness. Both Sol settings received the starter code in the prompt. When Eco was available, the prompt asked Sol to make one project read. Sol alone and Sol + Eco each solved 4/4 runs. Sol total input plus output was 88,560 alone and 88,958 with Eco. Astra alone solved its two separate runs. One Eco infrastructure attempt stopped before a model turn and was replaced. Jev was outside this experiment. Aider’s full suite covers 225 exercises in six languages. [Pinned transpose exercise](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice/transpose) · [Pinned variable-length-quantity exercise](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice/variable-length-quantity) · [Aider’s benchmark definition](https://aider.chat/2024/12/21/polyglot.html) · [Subset measurements and replay](evidence/README.md)

**OpenCode on Terminal-Bench 2.0.** The benchmark organizers’ archived submission for OpenCode with Claude Opus 4.5 earned full reward on **46 of 89 terminal tasks (51.7%)**, with one attempt per task. That measures task resolution. OpenCode’s own OpenCode Bench also publishes evaluations of individual repository changes using multiple model judges, a different grading method again. [Terminal-Bench result](https://huggingface.co/datasets/harborframework/terminal-bench-2-leaderboard/blob/572b2614be2c0cb2527e14f5b1e4026f1072e6c1/submissions/terminal-bench/2.0/OpenCode__Claude-Opus-4.5/2026-01-11__01-42-13/result.json) · [Run configuration](https://huggingface.co/datasets/harborframework/terminal-bench-2-leaderboard/blob/572b2614be2c0cb2527e14f5b1e4026f1072e6c1/submissions/terminal-bench/2.0/OpenCode__Claude-Opus-4.5/2026-01-11__01-42-13/config.json) · [OpenCode’s published evaluation](https://github.com/anomalyco/opencode-bench/blob/6dae7c87e1fdcd6f12c4462b4d79c2551e8d78eb/results.json)

**Devin Fusion on DeepSWE 1.1.** In Cognition’s published comparison, Astra scored **67.6 at $7.88 per task**. Fusion pairing Astra with SWE-2 scored **67.3 at $4.69 per task**. Those amounts compare measured costs inside Cognition’s study. MuxCode’s study used Sol, different tasks and input-token accounting. A cross-product efficiency or quality ranking would require a shared workload, model, grading method and cost boundary. [Cognition’s benchmark table](https://cognition.com/blog/local-fusion)

### Check the results

From the directory containing this section, run `python -B evidence/verify.py` with Python 3.9 or newer. It recomputes the headline, checks the per-run counts against the saved receipts and verifies the grade hashes offline. To grade the saved answers yourself, the replay kit includes the fixtures, submitted modules, graders, expected results and instructions for matching the original runtime. Neither check requires a model subscription. [Verification guide](evidence/README.md) · [Main study replay](evidence/functional-replay-source.zip) · [Public-exercise replay](evidence/public-subset-replay.zip)
