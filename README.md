# decision-bench

[![CI](https://github.com/flabdev/decision-bench/actions/workflows/ci.yml/badge.svg)](https://github.com/flabdev/decision-bench/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Can a model make a good decision fast enough to act on it?**

In a live system, a late answer is as bad as a wrong one. decision-bench measures both: how well a model chooses, and whether its answer arrives in time.

Every model plays the same **environments** under the same rules: **Deadline Tetris**, where each piece keeps falling while the model thinks, and **Grab the Seat**, where the model books cinema seats in a real browser while showtimes sell out.

[![Six models playing Deadline Tetris](docs/media/demo-six-models.gif)](docs/media/demo-six-models.mp4)

## Results

Nine models on 2026-12-07: Jev (TypeSafe AI), Cloudflare Clef, GPT-6.1 Sol, Claude Opus 5.5, Claude Haiku 5.5, the new Strands Decider v2 (E2B and E4B), and the October Laya and Strands Decider for comparison. Every model played the same seeds of both environments, with the same prompts and deadlines.

### Deadline Tetris: quality vs speed

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/results-2026-12-07-tetris-choices-dark.svg">
  <img alt="Good-move rate against typical answer time, one mark per model" src="docs/media/results-2026-12-07-tetris-choices-light.svg">
</picture>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/results-2026-12-07-tetris-decisions-dark.svg">
  <img alt="Decisions per live run: on time and correct, on time with another move, and too late" src="docs/media/results-2026-12-07-tetris-decisions-light.svg">
</picture>

**Strands Decider E4B v2 has the highest share of correct decisions on time (60%).** It answers about as fast as Jev, and when the game waits for every answer it chooses nearly as well as Claude Opus 5.5 (65% against 71%), though below GPT-6.1 Sol (78%). GPT-6.1 Sol and Claude Opus 5.5 choose best when paused, but in Live runs many of their answers arrive after the piece has landed.

<details>
<summary>Full numbers and what they mean</summary>

| Model | Type | Good-move rate, Paused (higher is better) | On time, Live (higher is better) | Correct, Live (higher is better) | Pieces landed per Live run | Typical answer time (lower is better) | Cost for 6 runs |
|---|---|---|---|---|---|---|---|
| Strands Decider E4B v2 | decision model | 65% | 100% | 60% | 97.0 | 302 ms | self-hosted |
| Jev | decision model | 60% | 100% | 53% | 73.3 | 257 ms | $0.02 |
| Cloudflare Clef | decision model | 42% | 99% | 47% | 73.7 | 347 ms | $0.13 |
| Claude Haiku 5.5 | language model | 51% | 97% | 51% | 57.0 | 1.3 s | $0.08 |
| Strands Decider E2B v2 | decision model | 29% | 100% | 36% | 39.3 | 286 ms | self-hosted |
| GPT-6.1 Sol | language model | 78% | 65% | 45% | 17.7 | 2.5 s | $0.88 |
| Claude Opus 5.5 | language model | 71% | 43% | 31% | 7.7 | 6.8 s | $3.08 |
| Strands Decider 2B v1 | decision model | 24% | 100% | 15% | 24.7 | 306 ms | self-hosted |
| Laya 0.4.8 | decision model | 2% | 100% | 5% | 20.0 | 303 ms | self-hosted |

- **Good-move rate:** how often the model picked the best spot, as scored by the project's own Tetris evaluator,[^grading] when the game waited for every answer. Pooled over all graded answers, as `bun run stats` reports it; the chart averages per run, so it can differ by a point or two.
- **On time:** of the pieces the model had to place in Live runs, the share it placed with an answer that arrived before the piece landed.
- **Correct:** of the same pieces, the share placed on time *and* on the best spot.
- **Pieces landed per Live run:** the longer a model keeps up, the more pieces it lands. A piece lands faster as the game speeds up, from 19.5 s at the start down to 0.5 s.
- **Typical answer time:** the median time from showing the piece to getting the answer, over all answers.
- **Cost:** what the provider charges for the tokens used; Jev and Cloudflare Clef bill input tokens only.

3 Paused runs of 40 pieces and 3 Live runs of up to 2 minutes per model, averaged. A Live run also stops once three quarters of the boards have filled up, so pieces landed rewards staying in the game; Strands Decider E4B v2 was still playing at the end of two of the three Live runs, Claude Haiku 5.5 at the end of two. Details on the [results page](docs/results.md#deadline-tetris).

</details>

[^grading]: The evaluator is a one-piece heuristic with Pierre Dellacherie's weights. It only looks at the current piece, so a model that plans ahead can lose a point for a better move. Read it as a yardstick, not the truth. [How answers are judged](docs/how-it-works.md#how-each-answer-is-judged).

### Grab the Seat: browser automation

[![Nine models booking cinema seats, each in its own browser](docs/media/grab-the-seat.gif)](docs/media/grab-the-seat.mp4)

Each model drives its own Chromium tab on a small cinema-booking site: sign in, find the film, pick seats that fit the task, and pay. In Live runs, showtimes sell out while it thinks.

| Model | Type | Booked per run (of 12) | Wrong bookings per run | Points per run | Typical answer time | Cost for 5 runs |
|---|---|---|---|---|---|---|
| GPT-6.1 Sol | language model | 7.8 | 0 | 1042 | 1.6 s | $1.03 |
| Cloudflare Clef | decision model | 7.2 | 0 | 949 | 335 ms | $0.23 |
| Claude Opus 5.5* | language model | 6.4 | 0 | 856 | 3.3 s | $3.66 |
| Strands Decider E4B v2 | decision model | 4.2 | 2.2 | 608 | 317 ms | self-hosted |
| Jev | decision model | 1.6 | 0.8 | 237 | 268 ms | $0.02 |
| Claude Haiku 5.5 | language model | 1.2 | 1 | 179 | 1.4 s | $0.08 |
| Strands Decider E2B v2 | decision model | 0 | 3 | 60 | 283 ms | self-hosted |
| Laya 0.4.8 | decision model | 0 | 0 | 0 | 251 ms | self-hosted |
| Strands Decider 2B v1 | decision model | 0 | 0 | 0 | 290 ms | self-hosted |

**GPT-6.1 Sol books the most; Cloudflare Clef comes within 10% at a fifth of the answer time,** and books the most in Live runs, where seats sell out while the model thinks. 2 Paused and 3 Live runs per model, averaged.

\* Bedrock errors hit Claude Opus 5.5's first attempt (99 failed decisions), so its row comes from a re-run of Opus alone on the same seeds and settings; the first attempt booked 4.0 per run for 545 points. Both are published; details on the [results page](docs/results.md#grab-the-seat-browser-automation).

Recompute everything from the raw logs in [benchmarks/](benchmarks/README.md):

```sh
bun bench chart benchmarks/2026-12-07/tetris --out docs/media/results-2026-12-07-tetris
bun bench chart benchmarks/2026-12-07/booking --replace benchmarks/2026-12-07/booking-opus-rerun --out docs/media/results-2026-12-07-booking
bun run stats benchmarks/2026-12-07/tetris/*.jsonl    # every number per run and per model
```

The October results, JevBench and the details of each run are on the [results page](docs/results.md). An analysis of why each model scored as it did in October is in [findings](docs/findings.md); it predates the December models.

## How the environment works

1. A piece appears. The model gets the board and a numbered list of every place the piece can land.
2. The model answers with one option.
3. If the answer arrives before the piece lands, the piece goes there. If not, the piece lands wherever it falls.

A **run** is one game from start to finish. Every model plays the same runs, with the same pieces in the same order. In Live runs the answer must arrive before the piece lands: about 20 s at the start, down to 0.5 s as the pieces fall faster every 15 seconds.

| Mode | While the model thinks | What it shows |
|---|---|---|
| **Live** | the piece keeps falling | can the model choose well *and* in time? |
| **Paused** | the game waits (up to 30 s) | can the model choose well at all? |

Every model gets the same pieces, the same prompt and the same options. Rules and timings are in [how it works](docs/how-it-works.md).

## Try it

Needs [Bun](https://bun.sh) 1.4 or later. The demo uses mock models, so it needs no API keys:

```sh
git clone https://github.com/flabdev/decision-bench && cd decision-bench
bun install
bun bench demo
```

To test your own models:

```sh
bun bench init      # creates bench.yaml and .env
bun bench doctor    # checks each model and its key
bun bench run       # plays the runs
bun bench chart runs/bench/<name>    # draws the two charts next to the logs
```

Grab the Seat drives a real browser. Install Chromium for it once with `bunx playwright install chromium` (or set `booking.browser: false` to read the site without one).

Put your models in `bench.yaml` and their [keys](docs/configuration.md#built-in-models) in `.env`. To watch a run in the browser, start `bun dev` and open http://localhost:5317. Full reference: [docs/bench.md](docs/bench.md).

## Limitations

- **No error bars yet.** Three to five runs per model is enough to rank these models, but not to separate models that score close together.
- **Network time is included.** Every request came from one machine in India, which adds about 0.2–0.3 s, even for the self-hosted models in AWS us-east-1.
- **Two environments so far.** More are on the [roadmap](#roadmap).

## Roadmap

- **2D reasoning:** a board-only Tetris variant, where the model gets only rotations and columns and has to picture the result.
- **More models and more runs,** with error bars on every number.
- **Published results:** signed result bundles, and a results site with replays.

The design is in [docs/design/eval-engine.md](docs/design/eval-engine.md).

## Documentation

| Page | What's in it |
|---|---|
| [How it works](docs/how-it-works.md) | Rules, timings, the prompt, how answers are judged |
| [Findings](docs/findings.md) | Why each model scores the way it does |
| [Results](docs/results.md) | Every published result, including JevBench |
| [bun bench](docs/bench.md) | Every command and `bench.yaml` setting |
| [Models](docs/models.md) | Adding a model or writing an adapter |
| [Configuration](docs/configuration.md) | Keys, prices and server settings |
| [Self-hosting](docs/self-hosting.md) | Running Laya and Strands Decider on a GPU |
| [Development](docs/development.md) · [API](docs/api.md) | Code layout, tests and the server API |

## Citation

If you use decision-bench, please cite it:

```bibtex
@software{fission2026decisionbench,
  author  = {{Fission Engineering}},
  title   = {decision-bench},
  version = {0.2.0},
  year    = {2026},
  url     = {https://github.com/flabdev/decision-bench}
}
```

Fission Engineering (2026). *decision-bench* (version 0.2.0). https://github.com/flabdev/decision-bench

The same details are in [CITATION.cff](CITATION.cff), which also feeds GitHub's "Cite this repository" button.

## Contributing, security, license

- [CONTRIBUTING.md](CONTRIBUTING.md) lists the checks: `bun run lint && bun run typecheck && bun test`.
- [SECURITY.md](SECURITY.md) covers reporting and how keys are handled.
- [MIT](LICENSE). Third-party models and the [JevBench](https://github.com/fstandhartinger/jevbench) data in `benchmarks/` keep their own terms.
