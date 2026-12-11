# Benchmarks from the command line

`bun bench` plays a benchmark without the page. You describe it in a `bench.yaml`:
which models, how many seeds, which clocks, and when a match stops. It checks
every model, plays the matches one at a time, and writes the same game logs the
page writes. The page is only needed to watch a replay.

In `bench.yaml` the two modes are `realtime` (called **Live** in the README) and
`frozen` (**Paused**); a match is one game.

- [Quick start](#quick-start)
- [Commands](#commands)
- [bench.yaml](#benchyaml)
- [Matches and the stop rule](#matches-and-the-stop-rule)
- [Resuming and the cost limit](#resuming-and-the-cost-limit)
- [Output](#output)
- [The estimate](#the-estimate)
- [Charting results](#charting-results)

## Quick start

```sh
bun bench demo      # six mock models, no keys, about a second
bun bench init      # writes bench.yaml and .env from the examples
bun bench doctor    # checks each model; one real call per live model
bun bench run       # plays the bench; asks first when it uses live models
```

Run these from the repository root. `bench.yaml` is git-ignored, so your
benchmark stays local.

## Commands

| Command | What it does |
|---|---|
| `bun bench init [file] [--force]` | Copies `bench.example.yaml` to `file` (default `bench.yaml`). Creates `.env` from `.env.example` beside it if there isn't one. Refuses to overwrite `file` unless `--force`. |
| `bun bench doctor [file]` | Runs the checks and prints the estimate. Exits 0 when every check passes, 1 otherwise. |
| `bun bench run [file] [--yes] [--out dir]` | Runs the same checks. Refuses to start if any fails. Asks `Start?` when the bench uses a live model, unless `--yes`. Then plays every match. |
| `bun bench demo [--out dir]` | Plays the built-in demo bench (below). Ignores `bench.yaml`. |
| `bun bench help` | Prints the usage. |

The output folder defaults to `runs/bench/<name>`, where `<name>` is the bench's
`name`. `--out` changes it.

**Checks.** Each one prints a line with a ✓ or ✗ and the reason:

- Bun is 1.4.0 or newer.
- Each model is available. A model whose `.env` variable is missing fails here,
  naming the variable, without a call.
- Each live model answers one real move. A model that doesn't answer a valid
  option fails.
- Mock models make no calls and always pass.

Bedrock models use the AWS SDK's own credential chain: the `AWS_*` variables,
`AWS_PROFILE`, or `~/.aws`. So `doctor` makes a real call for a Bedrock model
when `~/.aws` exists, even with nothing set in `.env`.

Self-hosted models with a `healthCheck` are pinged first; one that doesn't
answer is listed as unavailable (see [models.md](models.md#settings)).

**Demo.** Six mock models: Jev, Fast LLM, Frontier LLM, Flaky LLM, Heuristic bot
and Random (ids `jev`, `llm-fast`, `llm-frontier`, `llm-flaky`, `heuristic`,
`random`). Seed 1, both clocks: a realtime match lasts 300 pieces or 120 seconds, a frozen match 100 pieces. It makes no
API calls, so it finishes in about a second and then prints the stats of its
logs. To watch one of its matches, run `bun dev`, open the page and load a
`.jsonl` file from the output folder.

## bench.yaml

Start from `bench.example.yaml`, which has every field with a comment. Unknown
keys are an error, and every error names the field.

| Field | Default | Meaning |
|---|---|---|
| `name` | required | Lowercase letters, digits and dashes, up to 40. Names the default output folder. |
| `environment` | `tetris` | The environment to play: `tetris` (Deadline Tetris) or `booking` (Grab the Seat). |
| `seeds` | `5` | A number `n` means seeds 1 to n (up to 100). Or a list of 1 to 100 different whole numbers, 0 or more, such as `[7, 9]`. |
| `clocks` | `[frozen, realtime]` | Any of `frozen` (turn timer paused) and `realtime` (live clock). |
| `variants` | `[described]` | Rule variants. Tetris has `described`; booking has `standard`. |
| `tetris.goal` | `survive` | `survive` (last as long as possible) or `sprint40` (clear 40 lines). |
| `tetris.maxDurationMs` | `600000` | Longest a realtime match may run, from 10000 to 3600000 ms (10 seconds to 1 hour). Frozen matches use `frozenPieces` (survive) or `maxPieces` (sprint40). |
| `tetris.maxPieces` | `1000` | Most pieces a board may place in a realtime match, from 1 to 10000. A frozen `sprint40` match uses it too, so it can reach 40 lines. |
| `tetris.frozenPieces` | `100` | Pieces every board places in a frozen `survive` match, from 10 to 1000. The match runs until every board has placed them or topped out. A frozen `sprint40` ends at 40 lines or `maxPieces`, not `frozenPieces`. |
| `booking.tasks` | `12` | Grab the Seat only: booking tasks per match, from 1 to 12. |
| `booking.lives` | `3` | Grab the Seat only: lives a model has; each failed task costs one, from 1 to 5. |
| `booking.maxSteps` | `30` | Grab the Seat only: steps a model may take on one task before it counts as given up, from 5 to 100. |
| `booking.browser` | `true` | Grab the Seat only: drive the models through a real Chromium. `false` reads the site headless, much faster. |
| `limits.stopWhenFinished` | `0.75` | Share of boards that must be finished before a realtime match stops. More than 0, at most 1. Frozen matches play to the end. See below. |
| `limits.maxCostUsd` | none | Spend cap for the whole bench, in USD, greater than 0. Off unless set. Only live models count; mock models' simulated costs are not spend. |
| `models` | required | 1 to 16 entries. Each is a model id (a string) or an inline model (an object). |

The `tetris` section belongs to a Tetris bench and `booking` to a booking
bench: each is refused under the other environment, so a wrong `environment`
value cannot quietly drop settings. For a booking bench, a plain `models` id is a
Grab the Seat mock (`bk-oracle`, `bk-keyword`, and the `bk-*` stand-ins), or a
configured model from `models.json`.

**Model ids.** A plain id names a model that the page knows: a built-in from
`models.json` (such as `live-jev`, `live-clef`, `bedrock-opus`), a model added
in the page (saved in `models.local.json`), or a mock: `jev`, `llm-fast`,
`llm-frontier`, `llm-flaky`, `heuristic`, `random`, `no-input` (never answers,
so every piece falls), and the `preview-gpt`, `preview-opus`, `preview-laya`,
`preview-cloudflare` and `preview-strands` stand-ins. The `preview-*` mocks
imitate real models' speed and skill so the page can preview them; they are not
those models. An unknown id is an error that lists the known ids. Each id can
appear once.

**Inline models.** An object takes the same settings as an entry in
`models.json`, listed in [models.md](models.md#settings). Required: `id`,
`label`, `adapter`, `model`, and `baseUrl` (or `url`) for the completion and
decision adapters. The `apiKey` must be a placeholder such as
`"${OPENROUTER_API_KEY}"`, `"${OPENROUTER_API_KEY:-}"`, or
`"${OPENROUTER_API_KEY:-${OTHER_KEY}}"`. A literal key is refused at load time,
including one written as a default (`"${K:-sk-...}"`). The value is read from
`.env` when the bench starts. If the variable is not set, the model
is unavailable and the check names it.

Keys stay in `.env`. The bench's output stores the placeholder, never the key.

## Matches and the stop rule

A **match** is one seed on one clock and one variant. Every model in the bench
plays its own board in that match, and all of them get the same pieces. The
matches run in order: variants first, then clocks (frozen before realtime), then
seeds. One match finishes before the next starts.

**Stop rule.** A board is *done* once it has topped out, survived, or reached
the goal. A realtime match stops as soon as `ceil(models × stopWhenFinished)` boards are
done, with at least one. Boards still playing then are **unfinished**. Their
partial logs are kept, and `bench.json` lists them under `unfinished`. With four
models and the default 0.75, a match stops when three boards are done. A match
that reaches its time limit lists no unfinished boards: its log does not say
which boards were still playing, so none are named.

**Frozen matches** have no stop rule. Every board gets `frozenPieces` pieces (a
frozen `sprint40` gets `maxPieces`, and stops at 40 lines), and the match runs
until each board has placed them or topped out. A board that
answers slowly still places the same pieces as the others, so the ranking
measures judgement, not speed.

**Wall-clock pace.** A bench with any live model runs every match on the wall
clock, frozen matches included. A realtime match takes up to `maxDurationMs`; a
frozen match takes as long as its slowest board needs for its pieces (`frozenPieces`, or `maxPieces` for a sprint). A bench of
mock models only runs as fast as the machine can simulate, and the estimate says
it needs no waiting.

## Resuming and the cost limit

Each match writes its own log, named by its key (below). When you run again:

- A log that ends with a finished match is **resumed**: it is read, not played.
- A log that was cut short (the run stopped mid-match) is **played again** from the
  start, and the file is overwritten.
- A finished log made with different models or settings than the bench now has is
  **refused**: the run stops with the reason, and the file is not changed.
- A match whose spend so far is over `limits.maxCostUsd` is **skipped**. Nothing
  is written for it. The match that crosses the cap still finishes.

The output folder also keeps `settings.json`, with the `stopWhenFinished` it was
run with. A run into that folder with a different value is refused the same way.
To replay with other models or settings, run with a new `--out` folder, or delete
the folder.

## Output

```
runs/bench/<name>/
  described-frozen-seed1.jsonl
  described-realtime-seed1.jsonl
  ...
  settings.json
  bench.json
```

Each `<variant>-<clock>-seed<seed>.jsonl` is a run log in the same format the
page saves. `bun run stats <files>` reads it, and the page replays it.

`settings.json` holds the `stopWhenFinished` and the environment's `id` and `version`
the folder was run with (see [Resuming and the cost limit](#resuming-and-the-cost-limit));
a booking folder also records its `tasks`, `lives`, `maxSteps` and `browser` and
refuses to resume with any of them changed. A folder from another version,
including one made before the version was recorded, is refused.

`bench.json` is the manifest, written after the last match:

| Key | Contents |
|---|---|
| `name`, `environment` | The bench's name, and the environment's `id` and `version`. |
| `createdAt`, `gitCommit` | When the run wrote the manifest; the commit of the code that ran (`null` if git is not available). |
| `config` | The bench as read, with defaults filled in: `seeds` as a list, the `tetris`/`booking` and `limits` fields moved to the top level. Model entries are as written, with `${ENV}` placeholders kept. |
| `matches` | One entry per match, in order: `key`, `file`, `status` (`played`, `resumed` or `skipped`), `stoppedEarly`, `unfinished` (the ids still playing when the match stopped; empty when it ended on its own), `costUsd` (the live models' answer costs). |

`stoppedEarly` is true when the stop rule ended the match while boards were
still playing. `costUsd` is the sum of the answer costs of the live models in the
match, read from its log; mock models' simulated costs are left out. A live model
without `prices` costs $0.

## The estimate

`doctor` and `run` print an estimate before anything plays. Cost is an upper bound for the measured latency. Frozen time is an estimate from one check's latency: the worst case is `frozenPieces × 31 s` per frozen match (or `maxPieces × 31 s` for a frozen sprint).

- **Time** (only with a live model): each realtime match is `maxDurationMs`, and
  each frozen match is `frozenPieces × (slowest latency + 1 s)`, where the slowest
  latency is the slowest live model's check. Matches are assumed to run to their
  full length. Early stops only make it shorter.
- **Cost**: for each live model, its cost per move from the check, times the
  number of moves it could make, summed over the matches. A frozen match has
  `frozenPieces` moves. A realtime match has
  `min(maxPieces, ceil(maxDurationMs / (latency + 200 ms)))`, where the latency
  is from the check and 200 ms is the entry delay of a piece. Every model is
  assumed to play every match to the end. The `maxCostUsd` cap is not applied to
  the estimate.

**Grab the Seat.** A booking bench is estimated from its own timing. A realtime
match is at most `tasks × (longest window + reveal)`; a frozen match at most
`tasks × maxSteps × (slowest latency + click time)`. Cost is moves × cost per
move, where moves = `tasks × maxSteps` per match. A booking bench with
`booking.browser: true` is wall-paced even for mock-only line-ups, since a real
Chromium sets the pace. The live check sends one booking turn (the first task's
sign-in page) rather than a Tetris move.

`matches` is `variants × clocks × seeds`, and the frozen and realtime matches
are counted apart in the time and the cost. The estimate is rounded up, so the
printed figure never undershoots.

The check itself is one real move, so the latency and the cost per move come from
a single answer. Treat the cost as a ceiling for that latency, and the frozen time
as an estimate, not a forecast.

## Charting results

`bun bench chart` draws a finished bench as two SVG charts. Pass it the bench's
output folder:

```sh
bun bench chart runs/bench/<name>
```

It writes four files (each chart in light and dark), then prints one line per
model and a `<picture>` snippet for each chart, ready for the README. A Grab the
Seat folder also gets the booking table after those lines (see below).

`chart` reads the environment from the folder's `bench.json`/`settings.json`
when it names one, and otherwise from the first log's events (a booking log
carries `task_started`). A folder whose logs come from two environments (a
Tetris and a booking folder passed together, or a booking folder with a stray
Tetris log) is refused with `Logs from two environments: <a> and <b>`; it is never
charted into one mixed picture.

| Flag | Meaning |
|---|---|
| `<folder>` | Required. The output folder, with its `.jsonl` logs. |
| `--out prefix` | Where the files go. By default they go next to the logs: `<folder>/results-choices-light.svg`, `results-choices-dark.svg`, `results-decisions-light.svg` and `results-decisions-dark.svg`. A value that ends in `/`, or names an existing folder, is a folder: the files go in it with those names. To redraw the README's charts, pass `--out docs/media/results`. Paths are relative to the repository root, where `bun bench` always runs. |
| `--allow-mock` | Draw a bench that has a mock model (see below). Without it, `chart` refuses. |
| `--replace <folder>` | Grab the Seat only: take the rows of models that also played in `<folder>` from it, in place. For a disclosed re-run of one model on the same seeds and settings, so the main logs stay as they were. |

**The two charts.** Baseline models (`heuristic`, `random`) are yardsticks, not
entrants, so both charts leave them out.

| Chart | Shows | How it is averaged |
|---|---|---|
| `choices`: quality vs speed | One mark per model: good-move rate (0–100%, higher is better) against typical answer time (log scale, faster is better). The best corner is top left. | Good-move rate: the mean per run, from Paused (`frozen`) runs if there are any, otherwise from every Live answer. Answer time: the median over every answer. |
| `decisions`: decisions per run, on time and correct | One bar per model, drawn to scale: its length is the decisions the model made per Live (`realtime`) run. Green arrived on time, dark green for the heuristic's top pick and light green for another move; red came too late. Sorted by correct decisions, most first. The label reads like "100% on time · 60% correct · 119 decisions". The subtitle gives the longest and shortest time any model had to answer. | Mean per run of each part. |

A blue circle is a decision model and an orange square a language model, so the
kind never rests on colour alone. Display names come from `models.json` by model
id, so a chart of old logs shows today's names.

**Footer.** One line: the environment, the number of Live and Paused runs (with
the time limit or the pieces per run; for Grab the Seat, the tasks per run),
any unfinished runs left out, and "no error bars yet". If no model has a graded
answer, the `choices` chart says so instead of drawing marks.

**Unfinished logs.** A match log whose run never finished (its last line is not
`run_finished`, for example because the run was stopped) is left out, not
charted as a full game. `chart` prints `Left out N unfinished match logs:` with
their file names, and the footer says how many runs were left out. A log
whose last line is half written counts as unfinished. If every log is
unfinished, `chart` says so and writes nothing.

**Mock refusal.** A mock model's numbers are simulated, so `chart` refuses a
bench that includes one and writes nothing. It prints "This bench includes mock
models (ids); their numbers are simulated. Use --allow-mock to draw it anyway."
and exits with 1. Baseline models (`heuristic`, `random`) never trigger it, since
the chart leaves them out. With `--allow-mock`, each mock model is labelled "(mock)", and
the total cost leaves out the mock models' costs. To draw the demo, pass the
flag:

```sh
bun bench demo
bun bench chart runs/bench/demo --allow-mock
```

**Grab the Seat.** A booking folder draws the same two charts from booking
numbers: the good-move rate is the share of answers that were the oracle's best
step (Paused runs when there are any, else Live), the typical answer time is the
median over every answer, and the `decisions` bar counts each model's steps per
Live run, split into best steps (on time and correct), other on-time steps and
too late. The footer reads `Grab the Seat · <n> Live runs, <tasks> tasks each ·
no error bars yet`. After the chart lines, `chart` prints a booking table: Model,
Type, Booked (of N), Bad bookings, Points, On time, Correct, Good-move rate,
Time allowed (median), Typical answer time and Cost. Locked-in numbers are mean
per run (or a median, where named), the same way the charts average.

**The picture snippets.** After the files are written, `chart` prints one
`<picture>` element per chart. The dark image is the source for dark mode, and
the light image is the fallback:

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/results-choices-dark.svg">
  <img alt="Good-move rate against typical answer time, one mark per model" src="media/results-choices-light.svg">
</picture>
```

The paths in the snippet follow the `--out` prefix, relative to the repository
root.
