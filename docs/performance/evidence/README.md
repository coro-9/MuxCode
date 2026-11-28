# Reproduce the MuxCode measurements

The main study compared Sol 6.1 alone, Sol 6.1 with ordinary Eco and Sol 6.1 with Eco tools selected by Jev. It covered two synthetic multi-file implementations and two repetitions per task on one Windows machine. The shipment task used 11 project files and 83 held-out cases. The dependency-rebuild task used nine files and 87 held-out cases. All three configurations received the same task, file inventory, general-purpose workspace reader and grading rules. One fresh Sol turn supplied each complete replacement module. The runner requested medium reasoning effort. The provider did not confirm the effective effort.

[Per-run CSV](current-trials.csv) · [Trial and routing receipts](run-receipts.json) · [Prespecified protocol](PROTOCOL.md) · [Source and replay provenance](source-provenance.json)

## Check the headline on any platform

With Python 3.9 or later, run this in the evidence folder. The command makes no network or provider calls and executes no saved model answers.

```sh
python -B verify.py
```

The verifier checks the [package hashes](SHA256SUMS.txt), decodes the receipts, verifies fixture and candidate SHA-256 hashes, checks the individual expected and actual held-out result hashes, and reconstructs the CSV values. It also checks the historical arithmetic and the separate public-exercise totals. The original trial and grader hashes bind the privacy-filtered records to the recorded engineering packet. Checksums identify files and detect edits. They do not authenticate the publisher.

The primary calculation is `100 × (160,988 − 148,829) / 160,988 = 7.55273685%`. It compares the sums over the four matched blocks, weighted by the number of input tokens in each block. The CSV distinguishes Sol input (including cached input), cached input, uncached input, output and reasoning-output tokens. Reasoning is already part of output. A missing quota or billable-request field means the provider supplied no attributable value.

The four adaptive slots used the shipping routing resolver. Each recorded one successful Jev POST, one parsed EDIT decision, three exposed Eco tools and zero fallbacks. The ordinary Eco slots exposed six Eco tools. The CSV includes these external routing calls, their separate token counts and request wall times. Sol’s turn-start and usage-notification counters describe logical events. The study did not obtain Sol billable HTTP counts, cost, or subscription quota usage per task. The 40 reads in the adaptive arm used the common workspace reader.

The first four control answers were retained while live Jev enrollment was pending. The observed order was r01, r02, r05, r06, r03, r04, r07, r08, r09, r10, r11, r12. Cache hits and model responses varied. The outer wall time in the CSV includes local configuration and turn setup. Grading takes place after submission. `peakSampledTreeMiB` in the receipts is sampled driver-plus-descendant working set and may double-count shared pages. Driver CPU covers the driver process alone. The desktop shell, tool-based edits and model-executed tests were outside this protocol.

## Replay the 12 saved solutions

[Download the functional replay sources](functional-replay-source.zip). The archive contains the two frozen projects, submitted modules, held-out cases, grader, expected case-by-case results and the original checksum manifest. Each file from the reference replay retains its original bytes. The Windows x64 Node.js executable is supplied separately to keep this kit small.

1. Extract the entire archive to a fresh folder on Windows x64. The extracted `START-HERE.md` describes the setup. The original README also records the full reference replay instructions.
2. Place the official Windows x64 Node.js **24.22.3** binary at `runtime/node.exe` in the extracted folder. Use a copy of that verified binary if already available. [Official versioned binary](https://nodejs.org/dist/v24.22.3/win-x64/node.exe)
3. Run `Get-FileHash -Algorithm SHA256 -LiteralPath .\runtime\node.exe` in PowerShell. The expected SHA-256 is `86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6`. The original checksum manifest includes this file.
4. Run `.\replay.cmd`. It verifies the files and regrades all 12 answers offline, then writes detailed results to a newly named output folder. The reference archive’s previously verified replay matched every recorded functional case, 1,020 executions in all. That is 170 distinct cases, exercised six times across configurations and repetitions.

This replay checks answer quality against the recorded fixtures. Token totals and routing latency come from the original provider calls. Those measurements can be audited from receipts; identical outcomes cannot be promised on a fresh live run.

## Historical and public-exercise data

The [historical summary](history-summary.json) contains one matched three-turn Mini Log Analyzer project per September 2026 version with Luna 5.6. It records original source-wire hashes, per-turn usage deltas, final token counts and the shared final checks. The 15.46% pre-fix input reduction came from arms with unequal native Python access. After the PATH repair, the matched pair recorded a 4.65% primary-input reduction and 35.25% fewer bytes of captured completed tool-result text. The latter metric depends on the specified result framing. These experiments differ from the main Sol study in model, workload and protocol. The newer result cannot establish the PATH fix’s causal effect.

The [Aider subset summary](public-subset.json) lists every attempted slot and the upstream revisions. It uses two Python exercises from the [Aider Polyglot collection](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f) in MuxCode’s own single-turn harness. One ordinary-Eco infrastructure attempt stopped before a model turn and was replaced. Ten completed turns were graded. No Jev treatment was run. The [separate public-exercise replay kit](public-subset-replay.zip) includes the original tests, saved answers, pinned dependencies, license notices and Windows x64 CPython 3.14.5 instructions. Once that verified interpreter is available, `py -V:3.14 -I -S -B replay.py --verify-only` checks inputs, and the same command without `--verify-only` grades the saved solutions. These are local exercise results rather than an official full-suite leaderboard score.
