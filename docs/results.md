# Results

Every result we have published. The raw logs are in [benchmarks/](../benchmarks/README.md), so you can recompute any number here. The README's charts come from the first section, the December 2026 runs.

- [December 2026: nine models, two environments](#december-2026-nine-models-two-environments)
- [Live runs, six models](#live-runs-six-models)
- [Paused and Live runs, four models](#paused-and-live-runs-four-models)
- [JevBench: decisions on text](#jevbench-decisions-on-text)

## December 2026: nine models, two environments

Run with `bun bench` on 2026-12-07, on both environments: Deadline Tetris and Grab the Seat, our browser-automation environment. Nine models played each one:

- Jev (TypeSafe AI) and Cloudflare Clef through their APIs.
- GPT-6.1 Sol, Claude Opus 5.5 and Claude Haiku 5.5 through AWS Bedrock (us-east-1).
- Five self-hosted decision models, all on one NVIDIA L40S in AWS us-east-1: the two new Strands Decider v2 models (E2B and E4B, gemma4, `2611`), plus the October versions of Laya (0.4.8) and Strands Decider (2B v1) for comparison. All five servers ran at the same time, sharing the GPU, as every model plays the same match together. Laya 0.5.12 was also on the machine but is not in the results: it loads the same Hugging Face weights as 0.4.8 and gave identical answers, so it would only repeat the Laya row. The larger Strands Decider v2 models (12B, 26B-A4B, 31B) were left out to keep the GPU cost down.

Every model played the same seeds, got the same prompt and had the same deadlines. All requests, including those to the self-hosted models, came from one machine in India, which adds about 0.2–0.3 s of network time to every answer. The scripted reference players (the Tetris heuristic, and Grab the Seat's Oracle and Keyword bot) were left out of these results. They aren't models, and each board or browser tab plays on its own, so removing them changes no other model's numbers.

### Deadline Tetris

Each model played 3 Paused runs of 40 pieces and 3 Live runs of up to 2 minutes. A Live run also stops once three quarters of the boards have filled up (counting the heuristic's board, which was in the match). Run 1 stopped that way at 94 s with Claude Haiku 5.5 still playing; run 2 ran to 119 s with Strands Decider E4B v2 still playing; run 3 ran the full 2 minutes with both still playing. Counts such as pieces landed and runs won therefore reward staying in the game; the rates (on time, correct) don't depend on it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/results-2026-12-07-tetris-choices-dark.svg">
  <img alt="Good-move rate against typical answer time, one mark per model" src="media/results-2026-12-07-tetris-choices-light.svg">
</picture>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/results-2026-12-07-tetris-decisions-dark.svg">
  <img alt="Decisions per live run: on time and correct, on time with another move, and too late" src="media/results-2026-12-07-tetris-decisions-light.svg">
</picture>

| Model | Type | Good-move rate, Paused (higher is better)[^pooled] | Lines in 40 pieces, Paused (higher is better) | On time, Live (higher is better) | Correct, Live (higher is better) | Pieces landed per Live run | Live runs won | Typical answer time (lower is better) | Cost for 6 runs |
|---|---|---|---|---|---|---|---|---|---|
| Strands Decider E4B v2 | decision model | 65% | 11.7 | 100% | 60% | 97.0 | 2 of 3 | 302 ms | self-hosted |
| Jev | decision model | 60% | 7.7 | 100% | 53% | 73.3 | 0 | 257 ms | $0.02 |
| Cloudflare Clef | decision model | 42% | 6.7 | 99% | 47% | 73.7 | 1 of 3 | 347 ms | $0.13 |
| Claude Haiku 5.5 | language model | 51% | 11.0 | 97% | 51% | 57.0 | 0 | 1.3 s | $0.08 |
| Strands Decider E2B v2 | decision model | 29% | 2.7 | 100% | 36% | 39.3 | 0 | 286 ms | self-hosted |
| GPT-6.1 Sol | language model | 78% | 13.7 | 65% | 45% | 17.7 | 0 | 2.5 s | $0.88 |
| Claude Opus 5.5 | language model | 71% | 11.3 | 43% | 31% | 7.7 | 0 | 6.8 s | $3.08 |
| Strands Decider 2B v1 | decision model | 24% | 1.3 | 100% | 15% | 24.7 | 0 | 306 ms | self-hosted |
| Laya 0.4.8 | decision model | 2% | 0 | 100% | 5% | 20.0 | 0 | 303 ms | self-hosted |

[^pooled]: Pooled over all graded answers, as `bun run stats` reports it. The chart averages the per-run rates, so a model can differ by a point or two (Strands Decider E2B v2: 29% pooled, 27% in the chart).

- **Good-move rate, Paused:** how often the model's answer was the best spot by the project's own evaluator (a one-piece heuristic with Pierre Dellacherie's weights, see [how answers are judged](how-it-works.md#how-each-answer-is-judged)), when the game waited for every answer.
- **On time, Live:** of the pieces the model had to place in Live runs, the share it placed with an answer that arrived before the piece landed. A piece that landed before any answer counts against it. (`bun run stats` reports on time as a share of answers instead, which is higher for slow models.)
- **Correct, Live:** of the same pieces, the share placed on time *and* on the best spot.
- **Typical answer time:** the median over every answer the model gave, Paused and Live.
- **Cost:** what the provider charges for the tokens used. Jev and Cloudflare Clef bill input tokens only.

**Strands Decider E4B v2 has the highest share of correct decisions on time in Live Tetris (60%).** It answers in about 0.3 s, like the other decision models, and its Paused good-move rate (65%) is close to Claude Opus 5.5's (71%), though below GPT-6.1 Sol's (78%). It also stayed in the game longest, so it landed the most pieces and cleared the most lines, 95 across three runs against Jev's 42. It is a big step up from the October Strands Decider (2B v1).

GPT-6.1 Sol and Claude Opus 5.5 choose best when paused (78% and 71%). Live, many of their answers arrive too late: about a third of GPT's pieces and more than half of Opus's land before the answer. Claude Haiku 5.5 is fast enough to stay on time (97%), but chooses less well (51%). In the Paused runs Opus also hit the 30 s answer limit 8 times and had one request aborted.

### Grab the Seat (browser automation)

Each model drives its own Chromium tab on a small cinema-booking site. It signs in, finds the film, picks seats that match the task, and pays, for 12 tasks per run with 3 lives. It played 2 Paused runs, where the site waits while the model thinks, and 3 Live runs, where showtimes sell out while it thinks. Points: 100 per correct booking, +20 for an aisle seat when asked for, and up to +30 for speed. A wrong booking scores 20 and costs a life.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/results-2026-12-07-booking-choices-dark.svg">
  <img alt="Good-move rate against typical answer time, one mark per model" src="media/results-2026-12-07-booking-choices-light.svg">
</picture>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/results-2026-12-07-booking-decisions-dark.svg">
  <img alt="Decisions per live run: on time and correct, on time with another move, and too late" src="media/results-2026-12-07-booking-decisions-light.svg">
</picture>

| Model | Type | Booked per run (of 12), all runs | Booked, Paused | Booked, Live | Wrong bookings per run | Points per run | On time, Live | Correct, Live | Good-move rate, Paused | Typical answer time | Cost for 5 runs |
|---|---|---|---|---|---|---|---|---|---|---|---|
| GPT-6.1 Sol | language model | 7.8 | 12 | 5.0 | 0 | 1042 | 97% | 74% | 100% | 1.6 s | $1.03 |
| Cloudflare Clef | decision model | 7.2 | 10 | 5.3 | 0 | 949 | 99% | 65% | 79% | 335 ms | $0.23 |
| Claude Opus 5.5[^opus] | language model | 6.4 | 12 | 2.7 | 0 | 856 | 94% | 75% | 100% | 3.3 s | $3.66 |
| Strands Decider E4B v2 | decision model | 4.2 | 4.5 | 4.0 | 2.2 | 608 | 100% | 54% | 71% | 317 ms | self-hosted |
| Jev | decision model | 1.6 | 1.5 | 1.7 | 0.8 | 237 | 100% | 62% | 64% | 268 ms | $0.02 |
| Claude Haiku 5.5 | language model | 1.2 | 0 | 2.0 | 1 | 179 | 96% | 45% | 47% | 1.4 s | $0.08 |
| Strands Decider E2B v2 | decision model | 0 | 0 | 0 | 3 | 60 | 100% | 38% | 39% | 283 ms | self-hosted |
| Laya 0.4.8 | decision model | 0 | 0 | 0 | 0 | 0 | 100% | 2% | 2% | 251 ms | self-hosted |
| Strands Decider 2B v1 | decision model | 0 | 0 | 0 | 0 | 0 | 100% | 0% | 0% | 290 ms | self-hosted |

- **Booked:** tasks that ended in a correct booking, per run of 12 tasks; "all runs" averages the 2 Paused and 3 Live runs.
- **On time, Live / Correct, Live:** of the steps the model had to take in Live runs (one answer per page), the share answered before the page changed, and the share answered in time with the best step.
- **Good-move rate, Paused:** of the answers that arrived in Paused runs, the share that were the best step on the page. Answers that timed out or failed are not counted here; they show up in the bookings.
- **Typical answer time:** the median over every answer, Paused and Live.
- **Cost:** what the provider charges for the tokens used. Jev and Cloudflare Clef bill input tokens only.

[^opus]: Claude Opus 5.5's row comes from a re-run on 2026-12-11 on the same seeds and settings, playing alone, through Bedrock's `global.anthropic.claude-opus-5-5` inference profile; the other models' rows come from the 2026-12-07 runs. In the first attempt, Bedrock failed 99 of Opus's decisions with "Bedrock is unable to process your request" (88 in the second Paused run, 11 in the Live runs), and 41 more Paused answers timed out, so it booked 4.0 tasks per run for 545 points. Each model plays its own browser tab with its own deadlines, so a solo re-run faces the same tasks; the one difference is that the machine ran one browser tab instead of nine. Both sets of logs are published.

**GPT-6.1 Sol and Cloudflare Clef book the most.** GPT-6.1 Sol and Claude Opus 5.5 book every task when the site waits for them; in Live runs, where seats sell out while the model thinks, Clef books the most (5.3 per run against GPT's 5.0) at a fifth of GPT's answer time and a quarter of its cost. Strands Decider E4B v2 is the best self-hosted model, but more of its bookings are wrong. Laya 0.4.8 and Strands Decider 2B v1 never complete a booking.

A [video of a Live run](media/grab-the-seat.mp4) shows the console and opens a few models' browser tabs full-size.

```sh
bun bench chart benchmarks/2026-12-07/tetris --out docs/media/results-2026-12-07-tetris
bun bench chart benchmarks/2026-12-07/booking --replace benchmarks/2026-12-07/booking-opus-rerun --out docs/media/results-2026-12-07-booking
bun run stats benchmarks/2026-12-07/tetris/*.jsonl
```

## Live runs, six models

Four Live runs on 2026-10-17. Every model played the same four runs, with the same pieces, and each run stopped once four of the six boards had filled up. Laya and Strands Decider ran on our own NVIDIA A10G GPU in AWS us-east-1; every other model ran through its provider's API.

| Model | Type | On time (higher is better) | Correct (higher is better) | Decisions per run | Good-move rate (higher is better) | Time allowed per decision (median) | Typical answer time (lower is better) | Cost for 4 runs |
|---|---|---|---|---|---|---|---|---|
| Jev | decision model | 100% | 60% | 118.8 | 59% | 4.8 s | 289 ms | $0.03 |
| Cloudflare Clef | decision model | 99% | 49% | 69.8 | 48% | 7.9 s | 438 ms | $0.11 |
| GPT-6.1 Sol | language model | 87% | 64% | 26.8 | 72% | 7.6 s | 2.04 s | $0.48 |
| Claude Opus 5.5 | language model | 54% | 46% | 17.8 | 79% | 8.1 s | 5.14 s | $1.02 |
| Strands Decider | decision model | 99% | 15% | 21.3 | 15% | 10.5 s | 435 ms | self-hosted |
| Laya | decision model | 100% | 7% | 20.5 | 7% | 9.5 s | 452 ms | self-hosted |

Jev won all four runs. "Correct" is the share of decisions that were on time and the best spot; "time allowed" is how long the piece took to land (19.5 s at the start, down to 0.5 s).

The language models choose best but answer too slowly for the falling pieces. Laya and Strands Decider answer fast but choose poorly. Jev is the only model that does both.

```sh
bun bench chart benchmarks/2026-10-17/tetris --out docs/media/results
bun run stats benchmarks/2026-10-17/tetris/*.jsonl
```

## Paused and Live runs, four models

Run with `bun bench` on 2026-10-28. Each model played 3 Paused runs of 40 pieces and 3 Live runs of 2 minutes.

### Quality vs speed

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/results-2026-10-28-choices-dark.svg">
  <img alt="Good-move rate against typical answer time, one mark per model" src="media/results-2026-10-28-choices-light.svg">
</picture>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/results-2026-10-28-decisions-dark.svg">
  <img alt="Decisions per live run: on time and correct, on time with another move, and too late" src="media/results-2026-10-28-decisions-light.svg">
</picture>

| Model | Type | Good-move rate, Paused (higher is better) | Lines in 40 pieces, Paused (higher is better) | On time, Live (higher is better) | Correct, Live (higher is better) | Decisions per Live run | Time allowed per decision, Live (median) | Typical answer time (lower is better) | Cost for 6 runs |
|---|---|---|---|---|---|---|---|---|---|
| Jev | decision model | 50% | 8.0 | 100% | 55% | 86.7 | 6.1 s | 281 ms | $0.03 |
| Claude Haiku 5.5 | language model | 54% | 12.3 | 97% | 61% | 47.7 | 6.6 s | 1.9 s | $0.07 |
| GPT-6.1 Sol | language model | 69% | 12.3 | 68% | 54% | 30.7 | 5.1 s | 2.4 s | $0.95 |
| Claude Opus 5.5 | language model | 78% | 12.7 | 54% | 46% | 23.3 | 6.5 s | 5.8 s | $3.44 |

When the game waits for them, the slower models choose better. In Live runs, more of their answers arrive after the piece has landed, so fewer of their decisions are on time.

```sh
bun bench chart benchmarks/2026-10-28/bench --out docs/media/results-2026-10-28
bun run stats benchmarks/2026-10-28/bench/*.jsonl
```

## JevBench: decisions on text

[JevBench](https://github.com/fstandhartinger/jevbench) (v1.0.0) is a public, MIT-licensed benchmark for decision models, designed around Jev's API: 231 questions about short texts (yes or no, pick one, rate on a scale), in three levels of difficulty. It shows whether a weak Tetris score means a weak model, or only a poor fit for Tetris. Each model answered every question once, on 2026-10-17.

| Model | Accuracy (higher is better) | Easy | Original | Hard | Median time | Cost per 1,000 decisions |
|---|---|---|---|---|---|---|
| GPT-6.1 Sol | **99.6%** | 48/48 | 72/72 | 110/111 | 1.7 s | $2.12 |
| Claude Opus 5.5 | **99.6%** | 48/48 | 72/72 | 110/111 | 2.5 s | $10.01 |
| Cloudflare Clef | 87.9% | 48/48 | 71/72 | 84/111 | 393 ms | $0.17 |
| Jev | 86.1% | 48/48 | 71/72 | 80/111 | 297 ms | $0.04 |
| Strands Decider | 77.9% | 48/48 | 67/72 | 65/111 | 516 ms | self-hosted |
| Laya | 53.7% | 47/48 | 47/72 | 30/111 | 473 ms | self-hosted |

Given time, the language models answer almost everything correctly. The decision models give up some accuracy to answer in a few hundred milliseconds, which is what the falling pieces reward. Why each model scores the way it does is in [findings](findings.md).
