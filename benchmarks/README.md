# Benchmark data

The raw logs behind the [README](../README.md#results) and the [results page](../docs/results.md), so anyone can check or recompute them.

## 2026-12-07

Two `bun bench` runs of nine models: Jev, Cloudflare Clef, GPT-6.1 Sol, Claude Opus 5.5 and Claude Haiku 5.5 through their APIs (Bedrock in us-east-1 for GPT and Claude), plus Strands Decider E2B v2, Strands Decider E4B v2 (gemma4, `2611`), Laya 0.4.8 and Strands Decider 2B v1, all self-hosted on one NVIDIA L40S in AWS us-east-1.

**`tetris/`**: Deadline Tetris. 3 Paused runs (40 pieces each, `frozen` in the logs) and 3 Live runs (up to 2 minutes each, `realtime`).

**`booking/`**: Grab the Seat, 12 tasks per run, 3 lives, in a real Chromium. 2 Paused runs and 3 Live runs. The Paused and Live runs were two invocations into one folder; `bench.json` lists all five.

The heuristic (Tetris) and the Oracle and Keyword bot (Grab the Seat) played too, as scripted reference players. Their events were taken out of these logs, because they aren't models. Each board or tab plays on its own, so no other model's numbers change.

During the second Paused booking run, Bedrock failed 88 of Claude Opus 5.5's 177 decisions there with "Bedrock is unable to process your request" (a `ServiceUnavailableException` on the `us.anthropic.claude-opus-5-5` inference profile). The logs don't record the profile: the Live booking runs and the Tetris runs were made after `models.json` switched to `global.anthropic.claude-opus-5-5`, which kept working.

```sh
bun bench chart benchmarks/2026-12-07/tetris --out docs/media/results-2026-12-07-tetris
bun bench chart benchmarks/2026-12-07/booking --out docs/media/results-2026-12-07-booking
bun run stats benchmarks/2026-12-07/tetris/*.jsonl
```

Total cost: $3.62 for Grab the Seat and $4.19 for Tetris in model API calls, plus about $8 for the GPU machine.

## 2026-10-28

**`bench/`**: a `bun bench run` on Deadline Tetris of Jev, GPT-6.1 Sol, Claude Opus 5.5 and Claude Haiku 5.5, plus the heuristic as a yardstick. 3 Paused runs (40 pieces each, `frozen` in the logs) and 3 Live runs (2 minutes each, `realtime`).

The folder holds one log per run, plus `bench.json` (the config as run, with every run's outcome and cost) and `settings.json`.

```sh
bun bench chart benchmarks/2026-10-28/bench --out docs/media/results-2026-10-28   # the results-page charts
bun run stats benchmarks/2026-10-28/bench/*.jsonl      # every number per run and per model
```

All requests came from the same machine in India, through each provider's API (Bedrock in us-east-1 for GPT and Claude), so latencies include about 0.2–0.3 s of network. Total cost $4.48.

## 2026-10-17

**`tetris/`**: the four Live runs (runs 1–4, six models), one event per line, exactly as the server logged them. Each run was stopped once four of the six boards had topped out. `bench.json` records the date and the environment.

```sh
bun bench chart benchmarks/2026-10-17/tetris --out docs/media/results   # the README charts (docs/media/results-*.svg)
bun run stats benchmarks/2026-10-17/tetris/*.jsonl    # every number per run and per model
```

Load any file in the page (**Load log** in the top bar) to replay the run.

**`jevbench/`**: one file per model, each with JevBench's own per-question results for the 231 public questions
([JevBench](https://github.com/fstandhartinger/jevbench) v1.0.0, commit `609a664`), as written by its `run` command. Accuracy per model:

```sh
for f in benchmarks/2026-10-17/jevbench/*.jsonl; do
  echo "$(basename "$f" .jsonl): $(jq -s '(map(select(.correct)) | length) * 100 / length' "$f")%"
done
```

Laya and Strands Decider ran on one NVIDIA A10G in AWS us-east-1; every other model through its provider's API. All
requests came from the same machine in India, so latencies include about 0.2–0.3 s of network.
