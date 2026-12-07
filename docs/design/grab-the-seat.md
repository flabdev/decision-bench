# Design: Grab the Seat, the browser automation environment

Status: 2026-11-24. Steps 1 to 3 of the [build plan](#build-plan) are built,
with mock models: the game (`src/booking/`), the console at `/booking` (run
`bun dev`, open http://localhost:5317/booking), and the real Bench Cinemas pages
(`server/cinema/`) with Playwright reading and clicking them
(`server/booking/browser.ts`). In the console, **Simulated** runs the game in the
page at any speed (`?speed=4`); **Real browser** runs it on the server with one
Chromium tab per model. Each tile shows its model's tab live (Chromium's
screencast), with a cursor moving to each element, a highlight and a click
ripple, and typing key by key; *Seat maps* switches back to the drawn maps.
`BOOKING_HEADED=1` also shows the windows. Real models are still to come. It
builds on [eval-engine.md](eval-engine.md) ("Later: browser automation").

## Goal

An environment where every model drives a real web page in a real browser, and
a slow answer costs it, as in Deadline Tetris.

Each model is a customer on a cinema booking site. It gets a task such as:

> Book **3 seats together** for *The Long Night*, Saturday 7:00 pm, under
> ₹1,500 each. An aisle seat if possible.

It signs in, finds the show, picks seats and pays, one click at a time. While
it thinks, other buyers keep taking seats and its seat hold counts down. A
slow model finds its seats gone.

The person running the benchmark watches every model do this live, on one
console page.

## Our own site, never a real one

We build the booking site ourselves and serve it from the bench server on
localhost. We don't clone a real booking site or point the browser at the live
web.

- **No blocking.** Real sites detect automation (bot checks, CAPTCHAs, rate
  limits) and may block the account or the IP. Our site has none of that, so
  16 browsers can hammer it all day.
- **No terms-of-service or brand issues.** The site has its own name, *Bench
  Cinemas*, and its own look. It isn't modelled on a real site.
- **Same conditions for everyone.** The site's state comes from a seed: same
  shows, same seat maps, same other buyers at the same moments. A real site
  changes from minute to minute.
- **Exact scoring.** We can read the final booking straight from the site's
  state. No AI judge.
- **Resets in milliseconds.** Each model gets its own copy of the site per
  episode, in memory.

### The login page

The site starts at a real sign-in page (email, password, *Sign in*), with
test accounts we create per episode. The task gives the model its email and
password. This makes the flow end to end, and adds traps (below), but it is
not where the difficulty lies.

### Each model gets its own copy, all on one page

Decided 2026-11-24. Each model books on its own copy of the site, as each
model plays its own Tetris board, so its results don't depend on who else is
playing. Every copy has the same shows and the same other buyers at the same
moments. All the copies are shown side by side on one console page (below).

A shared-theatre "race", where models fight over the same seats, may come
later as a showcase mode. It would not be scored.

## How a run works

A **run** is a series of booking **tasks**, like the pieces in Tetris. Every
model gets the same tasks in the same order, each on its own copy of the site.

1. A task opens: the goal, plus the site at its sign-in page.
2. Each **step**, the model sees the page as text and a numbered list of what
   it can do there. It picks one. The browser carries it out.
3. The task ends when the model pays, gives up, or its seat hold or the show
   runs out.
4. The booking is graded. The next task opens.

Tasks get harder as the run goes on (**levels**): more seats (1 → 6), stricter
requirements, faster buyers, shorter holds, more traps.

The model has **3 lives**. A failed task (no booking, or a booking that breaks
the requirements) costs one. A model with no lives left is out. The run ends
after 12 tasks, or when most models are out, as Tetris does.

### Live and Paused modes

| Mode | While the model thinks | What it shows |
|---|---|---|
| **Live** | buyers keep taking seats, the hold keeps counting down | can the model book well *and* in time? |
| **Paused** | the site waits (up to 30 s per step) | can the model book well at all? |

## The site

Four pages, plain HTML with proper labels, so the accessibility tree is clean.

| Page | What's on it | What the model can do |
|---|---|---|
| **Sign in** | email, password, *Sign in*, *Sign in with Google*, *Forgot password* | fill the fields, sign in |
| **Shows** | 4–8 showings: film, day, time, screen, price from, seats left | open a showing |
| **Seat map** | rows A–H × 10 seats: price, free / taken / held, aisle marks; selected seats; *Continue* | select / unselect a seat, continue, back |
| **Checkout** | seats, fees, add-ons, total, hold timer, *Pay* | tick / untick add-ons, pay, back |

### Other buyers

A seeded schedule takes seats over time, faster at higher levels, and heavier
near the best seats. Selecting a seat that was just taken shows "Seat just
taken". Seats on hold expire. In Paused mode the schedule waits while the model
thinks.

### Traps

Each one stops the task from being done by keyword:

- **Featured showing.** A "Recommended" banner for the right film at the wrong
  time, or at a higher price.
- **Hidden fees.** A cheaper row with a booking fee that takes it over budget.
- **Pre-ticked add-on.** "Ticket protection, ₹99/seat", ticked by default. The
  task never asks for it.
- **Held, not free.** Seats that look free but are on someone's hold and come
  back later, or don't.
- **Split seats.** Enough free seats in a row, but with a gap between them.
- **Sign-in decoys.** *Sign in with Google* (no Google account was given).

## What the model sees

### Observation

Text only: no screenshots, no raw HTML. The goal and the clock, then the page
from its accessibility tree (what screen readers and browser agents read),
condensed by `compactPage` in `server/booking/browser.ts`: one line per
element with its role, and the sixty seat buttons gathered into one line per
row. Every model gets the same text; decision models get it as `state`, with
the options as `criteria`; language models get it as the prompt. A real seat
page:

```
GOAL  Book 4 seats together for "Glass Garden", Sat 9:30 pm, at most ₹1,500 per seat including fees.
      No extras. Account: guest6@bench.test / seat-695
TIME  sales close in 50.0 s

PAGE (from the accessibility tree)
[button] Back to shows
# Glass Garden Sat · 9:30 pm · Screen 4
SEATS (screen at the front, row A nearest)
Row A · ₹700 a seat · free 1–2, 6, 8–10 · taken 3–5, 7
Row B · ₹900 a seat · free 4–10 · taken 1–3
Row C · ₹1,200 + ₹350 fee a seat · free 2–9 · taken 1, 10
...
Aisles on both sides: seats 1 and 10 are aisle seats.
Selected: none
```

### Options

Every element the model can act on, numbered, in a seeded order. Fields are
filled from the task with one option ("Fill in the email and password").

```
1  Select seat C5
2  Select seat D1
3  Unselect seat C4
4  Continue to checkout
5  Back to shows
...
```

This is the `choice` action every adapter already supports, so decision models
play too. A free-form `tool` variant (click, type, scroll) can come later.

### Perceive and Act

As in Incident Console, only the decision is compared:

```
 Perceive (shared)                Decide (the model)        Act (shared)
 Playwright snapshot → options    pick one option      →    Playwright clicks / fills
```

The snapshot is taken before the step's clock starts, so browser time never
counts against a model. Each click takes the same fixed simulated time for
everyone. Browser times are logged as `harnessMs`.

A **headless** mode builds the same text straight from the site's state, with
no browser. It is used for tests, mocks and quick runs. A test checks that both
give the same text on every page.

## Scoring

### Each step

The oracle knows the best next option from the current page: the next click on
the best booking still possible. Each step is graded **best**, **fine** (still
leads to a valid booking), **wasted** (no harm, no progress) or **harmful**
(wrong show, a seat over budget, a split block, an add-on).

This gives the same headline numbers as Tetris, so the two environments
compare on the same charts: on time, correct, decisions per run, good-move
rate, time allowed per decision, typical answer time.

### Each task

| Result | Points |
|---|---|
| Booked, every requirement met | 100 |
| + each preference met (aisle, middle rows) | +20 |
| Booked, but over budget, split seats, or an add-on | 20, and a life lost |
| No booking (hold or show ran out, gave up) | 0, and a life lost |

### Booking metrics

Tasks completed; average time to book; steps per booking (against the
shortest possible); seats lost to other buyers; traps fallen for, by kind.

## The console

One page, `/booking`, shows the whole run live. It is built for someone
watching, the same way the Tetris boards are.

```
┌ Grab the Seat · Live · Task 5 of 12 · Level 3 ─────────────────────────────────────────┐
│ GOAL  Book 3 seats together · The Long Night · Sat 7 pm · under ₹1,500 · aisle if poss.│
├────────────────────────────┬────────────────────────────┬──────────────────────────────┤
│ ● Jev            ♥♥♥  420  │ ● Clef           ♥♥   300  │ ┌ Standings ────────────────┐│
│ Sign in ✓ Shows ✓ Seats ▸  │ Sign in ✓ Shows ▸          │ │ 1 ● Jev      420  ♥♥♥     ││
│ ░░▓▓▓▓░░░░  ← seat map     │ ░░▓▓▓▓░░░░                 │ │ 2 ■ Opus     360  ♥♥♥     ││
│ ░░▓▓▓■■■░░    ■ its picks  │ ░░▓▓▓▓▓░░░                 │ │ 3 ● Clef     300  ♥♥      ││
│ last: Select C5   0.31 s   │ thinking…  1.2 s           │ │ …                         ││
├────────────────────────────┼────────────────────────────┤ ├ This task ────────────────┤│
│ ■ Opus           ♥♥♥  360  │ ■ GPT            ♥    140  │ │ booked 3/8 · fastest 9.4 s││
│ Sign in ▸                  │ ✕ seats gone · life lost   │ │ traps hit: add-on ×2      ││
│ thinking…  4.8 s           │                            │ └───────────────────────────┘│
└────────────────────────────┴────────────────────────────┴──────────────────────────────┘
```

- **One tile per model** (up to 16): its progress through the four pages, a
  small seat map of *its* copy of the site with its selected seats in its
  colour, its last action and answer time, or a "thinking…" timer. Lives and
  points in the corner.
- **Moments the viewer should catch:** a seat turning grey just before a slow
  model clicks it, a hold timer running out, *Booked ✓* landing, a trap being
  hit ("added ticket protection").
- **In a real-browser run each tile is the model's live tab** (about 10 frames a
  second, on its own server-sent-event stream). The cursor, highlight and
  ripple are drawn into the page before each action and take about half a
  second, on the browser's side of the clock, so they cost the model nothing.
- **Click a tile** to see that model's tab large and live, with the
  step-by-step log of what it chose.
- **The console fills one window**, as Tetris does. The tiles take whatever
  room is left after the bar, the goal and the standings: `bestFit` picks the
  column count that gives each tile's picture the most room, for 1 to 16
  models, and resizes with the window. Small tiles drop their numbers line.
- **Above the tiles:** the Tetris score strip, one slot per model sliding into
  points order (two rows past eight models).
- **Beside the tiles:** points over the run so far (live chart, a dashed line
  per new task), this task's numbers, and a feed of what just happened.
- **At the end:** the Tetris results layout, revealed in beats: the run
  replayed as racing bars, smart versus fast (best clicks against p50), points
  over the run, a task-by-task grid (booked, booked with aisle, wrong booking
  and why, no booking), and one table row of numbers per model.
- **Short or Full:** a short run is four tasks (levels 1–4, a few minutes, for
  demos); a full run climbs all twelve levels.

Each model keeps one colour and marker everywhere (tile, strip, charts, table),
as in Tetris; past six models the colours repeat with a different marker.

## Fairness checks

- **Oracle baseline** (always the best option, in 30 ms) books every task with
  every preference met.
- **Keyword baseline** (cheapest seat, first *Continue*, never touches add-ons)
  books some tasks but falls for the fee and split-seat traps.
- **Paused ceiling.** Top language models in Paused mode should book about 90%
  of tasks; if not, the tasks are unclear.
- **Same seed, same site.** A test replays one seed twice and compares every
  page.

## Code (planned)

| Path | What it is |
|---|---|
| `src/booking/site.ts` | The site's state: shows, seat maps, holds, fees, add-ons, accounts |
| `src/booking/buyers.ts` | The seeded schedule of other buyers |
| `src/booking/tasks.ts` | Seeded tasks and levels |
| `src/booking/oracle.ts` | Best next option, step grades, task grading |
| `src/booking/turn.ts` | Headless observation and options |
| `src/booking/simulation.ts` | The match: tasks, steps, deadlines, lives, events |
| `src/booking/agents.ts` | Mock models, the oracle and keyword baselines |
| `server/cinema/` | The Bench Cinemas pages, one copy per model per episode |
| `server/booking/browser.ts` | Playwright: Perceive and Act, live frames, the visible cursor |
| `server/booking/run.ts` | A server run: the match, the view stream, the frame stream |
| `src/booking/ui/` | The `/booking` console |

## Build plan

1. **Done.** **The game, headless, with mock models.** Site state, buyers, tasks, oracle,
   simulation, tests. No browser yet.
2. **Done.** **The console** at `/booking`, with mock models, so it can be watched and
   tuned early.
3. **Done.** **The real site and Playwright.** Bench Cinemas pages, Perceive and Act, the
   headless-vs-browser test, and each model's tab live in its tile.
4. **Real models** through the existing adapters, and `bun bench` support
   (`environment: booking`).
5. **Checks and the first published run.**

## Open questions

- **Playwright under Bun.** If it misbehaves, a small Node worker runs the
  browsers and talks to the server over stdio (eval-engine.md).
- **16 browsers on one machine.** One Chromium with a context per model should
  be enough; to be measured in step 3.
- **Typing.** Options cover form filling for now. Whether a free-form variant
  is worth it is for later.
