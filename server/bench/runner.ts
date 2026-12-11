import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "bun";
import { tetris } from "../../src/arena/environment";
import type { ArenaEvent, TetrisAgent } from "../../src/arena/types";
import { type BookingHarness, BookingMatch } from "../../src/booking/simulation";
import type { BookingEvent } from "../../src/booking/types";
import type { Match } from "../../src/core/types";
import { isCoreEvent } from "../../src/core/types";
import { BrowserHarness } from "../booking/browser";
import { bookingAgentFor } from "../booking/sources";
import { cinemaRoutes } from "../cinema/routes";
import { models } from "../sources";
import type { BenchConfig, BenchEnvironment } from "./config";
import type { BenchEntrant } from "./entrants";
import type { BookingMatchPlan, MatchPlan } from "./plan";

// Plays the matches one at a time. A match's events are buffered and written to
// <outDir>/<key>.jsonl when the match ends, so a crash mid-match loses that match's
// log and the next run plays it again. A finished log is reused on the next run;
// a cut-short one is played again from the start. The stop rule ends a realtime
// match once enough boards are done; frozen matches play every board to the end.
//
// Grab the Seat plays through the same loop. When the booking bench drives a
// real Chromium, one server serves the cinema pages for the whole bench and each
// match gets its own browser harness, closed when the match ends. A browser that
// is gone (closed or crashed) cuts that match short (its log never ends with
// run_finished), so the bench goes on to the next match and a re-run plays this
// one again. A per-step browser error is the match's own business: it ends that
// model's task as gave-up and the match keeps playing.

/** A finished log or folder that was made by a different bench: the run stops rather than mix results. */
export class ResumeMismatchError extends Error {}

/** The booked-in environment's id and version, recorded in settings.json and bench.json. */
const BOOKING = { id: "booking", version: "1" };

export interface MatchOutcome {
  key: string;
  file: string;
  /** "played" this time, "resumed" (a finished log was already there), or "skipped" (the cost limit was reached first). */
  status: "played" | "resumed" | "skipped";
  /** Stopped by the stop rule while boards were still playing. */
  stoppedEarly: boolean;
  /** Boards still playing when the match stopped. */
  unfinished: string[];
  costUsd: number;
}

/** The settings a booking folder is built with; a resume compares them like the stop share. */
export interface BookingSettings {
  tasks: number;
  lives: number;
  maxSteps: number;
  browser: boolean;
}

/** A booking harness the runner may close; a plain object is enough in tests. */
export type RunnerHarness = BookingHarness & {
  close?(): Promise<void>;
  /** True once the browser itself is gone (closed or crashed). Per-step errors are not failures. */
  disconnected?(): boolean;
};

export interface RunOptions {
  outDir: string;
  /** Tetris only: the agents for one board each. Booking agents are built from their id and the run seed. */
  agentsFor(plan: MatchPlan): TetrisAgent[];
  /** "fast": simulated time as fast as possible (headless mock-only line-ups). "wall": 1:1 with the wall clock. */
  pace: "fast" | "wall";
  /** Recorded in settings.json, so a folder is not resumed with another value. The stop rule uses each plan's stopShare. */
  stopWhenFinished: number;
  /** Booking only: the bench's booking settings, recorded and compared so a folder is not resumed with other ones. */
  booking?: BookingSettings;
  /** Booking only: true (the default) drives a real Chromium; false reads the site headless. */
  browser?: boolean;
  /** Booking browser only, for tests: the harness for a match instead of launching Chromium. */
  harnessFor?(plan: BookingMatchPlan): Promise<RunnerHarness>;
  /** Booking only: the bench's entrants in the plan's agent order, so an inline model's config reaches its agent. */
  bookingEntrants?: readonly BenchEntrant[];
  maxCostUsd?: number;
  /** The ids of the agents whose costs are real spend (live models). Mock costs are play money and are left out of the cap. */
  paidAgents?: readonly string[];
  /** `index` is the match's position in the plan list, counting from 0. */
  onMatch?(outcome: MatchOutcome, index: number, total: number): void;
}

/** How many of `boards` must be done for the stop rule: at least one, rounded up. */
export function quorum(boards: number, share: number): number {
  return Math.max(1, Math.ceil(boards * share - 1e-9));
}

/** `paid`, when given, is the agents whose answer costs count; without it every agent's cost counts. */
export function outcomeOf(key: string, file: string, events: { t: string }[], paid?: ReadonlySet<string>): Omit<MatchOutcome, "status"> {
  const core = events.filter(isCoreEvent);
  const started = core.find((e) => e.t === "run_started");
  const agents = started?.t === "run_started" ? started.config.agents.map((a) => a.id) : [];
  const done = new Set(core.flatMap((e) => (e.t === "episode_finished" ? [e.agentId] : [])));
  const last = core[core.length - 1];
  const stopped = last?.t === "run_finished" && last.reason === "stopped";
  // Only a stop says which boards were still playing; a time limit ends without a per-board event.
  const unfinished = stopped ? agents.filter((id) => !done.has(id)) : [];
  // A dropped answer or a late one still cost what it cost: `cost` events carry
  // spend that has no decision behind it, and are filtered by `paid` the same way.
  const costUsd = core.reduce((sum, e) => {
    if (e.t !== "decision" && e.t !== "cost") return sum;
    if (paid && !paid.has(e.agentId)) return sum;
    return sum + (e.t === "cost" ? e.usage.costUsd : (e.usage?.costUsd ?? 0));
  }, 0);
  return {
    key,
    file,
    stoppedEarly: stopped && unfinished.length > 0,
    unfinished,
    costUsd,
  };
}

export async function runMatches(plans: MatchPlan[], opts: RunOptions): Promise<MatchOutcome[]> {
  mkdirSync(opts.outDir, { recursive: true });
  const environment: BenchEnvironment = plans[0]?.environment ?? "tetris";
  await checkSettings(opts.outDir, environment, opts);
  // A booking browser bench hammers its own copies of the cinema pages: one server for the whole bench.
  const server = environment === "booking" && (opts.browser ?? true) ? startCinemaServer() : null;
  const baseUrl = server ? `http://127.0.0.1:${server.port}` : null;
  const outcomes: MatchOutcome[] = [];
  const paid = opts.paidAgents ? new Set(opts.paidAgents) : undefined;
  let spent = 0;
  try {
    for (const [index, plan] of plans.entries()) {
      const file = join(opts.outDir, `${plan.key}.jsonl`);
      let outcome: MatchOutcome;
      if (opts.maxCostUsd !== undefined && spent > opts.maxCostUsd) {
        outcome = { key: plan.key, file, status: "skipped", stoppedEarly: false, unfinished: [], costUsd: 0 };
      } else {
        const saved = await readFinished(file);
        if (saved) {
          assertSameRun(file, saved, plan);
          outcome = { ...outcomeOf(plan.key, file, saved, paid), status: "resumed" };
        } else {
          const events = await play(plan, file, opts, baseUrl);
          outcome = { ...outcomeOf(plan.key, file, events, paid), status: "played" };
        }
      }
      spent += outcome.costUsd;
      outcomes.push(outcome);
      opts.onMatch?.(outcome, index, plans.length);
    }
  } finally {
    server?.stop(true);
  }
  return outcomes;
}

export async function writeManifest(outDir: string, cfg: BenchConfig, outcomes: MatchOutcome[]): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const manifest = {
    name: cfg.name,
    environment: environmentOf(cfg.environment),
    createdAt: new Date().toISOString(),
    gitCommit: gitCommit(),
    config: cfg,
    matches: outcomes,
  };
  await Bun.write(join(outDir, "bench.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

const SETTINGS = "settings.json";

/** The id and version recorded for an environment. */
export function environmentOf(environment: BenchEnvironment): { id: string; version: string } {
  return environment === "booking" ? BOOKING : { id: tetris.id, version: tetris.version };
}

/** Refuses a folder run with another environment, version, stop share or booking settings; otherwise records this run's. */
async function checkSettings(outDir: string, environment: BenchEnvironment, opts: RunOptions): Promise<void> {
  const env = environmentOf(environment);
  const file = Bun.file(join(outDir, SETTINGS));
  if (await file.exists()) {
    const saved = (await file.json()) as {
      stopWhenFinished?: number;
      environment?: { id?: string; version?: string };
      booking?: Partial<BookingSettings>;
    };
    const savedEnv = saved.environment?.id ?? "tetris";
    if (savedEnv !== env.id) {
      throw new ResumeMismatchError(`${outDir} was run with the ${savedEnv} environment; use --out <new folder> or delete it`);
    }
    // Folders made before the version was recorded were played with the first version of their environment.
    const savedVersion = saved.environment?.version ?? "1";
    if (savedVersion !== env.version) {
      throw new ResumeMismatchError(`${outDir} was run with ${env.id} version ${savedVersion}; use --out <new folder> or delete it`);
    }
    if (saved.stopWhenFinished !== opts.stopWhenFinished) {
      throw new ResumeMismatchError(`${outDir} was run with stopWhenFinished ${saved.stopWhenFinished}; use --out <new folder> or delete it`);
    }
    if (opts.booking) checkBookingSettings(outDir, saved.booking, opts.booking);
  }
  const settings: Record<string, unknown> = { stopWhenFinished: opts.stopWhenFinished, environment: env };
  if (opts.booking) settings.booking = opts.booking;
  await Bun.write(file, `${JSON.stringify(settings, null, 2)}\n`);
}

/** Every booking setting must match, so a folder is not resumed with another tasks/lives/maxSteps/browser. */
function checkBookingSettings(outDir: string, saved: Partial<BookingSettings> | undefined, now: BookingSettings): void {
  for (const key of ["tasks", "lives", "maxSteps", "browser"] as const) {
    if (saved?.[key] !== now[key]) {
      throw new ResumeMismatchError(`${outDir} was run with booking ${key} ${saved?.[key]}; use --out <new folder> or delete it`);
    }
  }
}

/** A finished log is only reused for the same line-up and settings; anything else is refused and left as it is. */
function assertSameRun(file: string, events: ArenaEvent[], plan: MatchPlan): void {
  const started = events[0];
  if (started.t !== "run_started")
    throw new ResumeMismatchError(`${file} was played with different models or settings; use --out <new folder> or delete it`);
  // A booking log's run_started carries only the agents (id and name); the rest of its settings live in settings.json.
  const wanted = plan.environment === "booking" ? { agents: plan.config.agents.map(({ id, name }) => ({ id, name })) } : plan.config;
  if (JSON.stringify(started.config) !== JSON.stringify(wanted)) {
    throw new ResumeMismatchError(`${file} was played with different models or settings; use --out <new folder> or delete it`);
  }
}

/** The events of a log whose last line is run_finished, or null when it is missing or cut short. */
async function readFinished(file: string): Promise<ArenaEvent[] | null> {
  const f = Bun.file(file);
  if (!(await f.exists())) return null;
  const lines = (await f.text()).split("\n").filter((line) => line.trim() !== "");
  if (lines.length === 0) return null;
  try {
    const events = lines.map((line) => JSON.parse(line) as ArenaEvent);
    return events[events.length - 1].t === "run_finished" ? events : null;
  } catch {
    return null;
  }
}

async function play(plan: MatchPlan, file: string, opts: RunOptions, baseUrl: string | null): Promise<{ t: string }[]> {
  // Build every agent before the browser starts: an unknown model must fail here, not with a Chromium already open.
  const bookingAgents =
    plan.environment === "booking"
      ? plan.config.agents.map((spec, i) => bookingAgentFor(spec, plan.config.seed, models, opts.bookingEntrants?.[i]?.model))
      : null;
  const harness = plan.environment === "booking" ? await launchHarness(plan, opts, baseUrl) : null;
  const writer = Bun.file(file).writer();
  const events: { t: string }[] = [];
  const done = new Set<string>();
  const need = quorum(plan.config.agents.length, plan.stopShare);
  const emit = (batch: { t: string }[]) => {
    for (const e of batch) {
      events.push(e);
      writer.write(`${JSON.stringify(e)}\n`);
      if (isCoreEvent(e) && e.t === "episode_finished") done.add(e.agentId);
    }
  };
  try {
    const match: Match<{ t: string }> =
      plan.environment === "booking"
        ? new BookingMatch(plan.config, bookingAgents!, harness?.guarded ?? null)
        : tetris.createMatch(plan.config, opts.agentsFor(plan));
    emit(match.start());
    let last = performance.now();
    while (!match.finished) {
      if (opts.pace === "fast") {
        emit(match.step(1000));
      } else {
        await Bun.sleep(10);
        const now = performance.now();
        emit(match.step(Math.min(now - last, 250)));
        last = now;
      }
      // A browser that is gone cuts this match short. Fire the abort so in-flight model
      // calls stop, but drop the run_finished it returns: the log stays unfinished and a
      // re-run plays this match again. A per-step error never reaches here (see MatchHarness).
      if (harness?.guarded.failed && !match.finished) {
        match.stop();
        break;
      }
      if (!match.finished && done.size >= need) emit(match.stop());
    }
  } finally {
    await writer.end();
    await harness?.close?.();
  }
  return events;
}

interface LaunchedHarness {
  guarded: MatchHarness;
  close?(): Promise<void>;
}

/** Launches this match's browser (or the injected one) and wraps it so a rejected call is visible to the runner. */
async function launchHarness(plan: BookingMatchPlan, opts: RunOptions, baseUrl: string | null): Promise<LaunchedHarness | null> {
  if (!(opts.browser ?? true)) return null;
  const inner: RunnerHarness = opts.harnessFor
    ? await opts.harnessFor(plan)
    : await BrowserHarness.launch(
        baseUrl!,
        plan.config.agents.map((a) => a.id),
        { headed: false, live: false },
      );
  return { guarded: new MatchHarness(inner), close: inner.close?.bind(inner) };
}

/**
 * Wraps a harness so the runner can tell that the whole browser is gone. A per-step
 * error (a seat taken out from under a click) is left to the match, which ends that
 * model's task as gave-up and keeps playing; only a disconnected browser cuts the
 * match short, so this reports the harness's own liveness rather than watching calls.
 */
class MatchHarness implements BookingHarness {
  constructor(private readonly inner: RunnerHarness) {}

  get failed(): boolean {
    return this.inner.disconnected?.() ?? false;
  }

  open(agentId: string, site: Parameters<BookingHarness["open"]>[1]): Promise<void> {
    return this.inner.open(agentId, site);
  }

  perceive(agentId: string, site: Parameters<BookingHarness["perceive"]>[1]) {
    return this.inner.perceive(agentId, site);
  }

  act(agentId: string, site: Parameters<BookingHarness["act"]>[1], key: Parameters<BookingHarness["act"]>[2], text: string) {
    return this.inner.act(agentId, site, key, text);
  }
}

/** The cinema site, served once for the whole bench on a free port. */
function startCinemaServer(): Server<unknown> {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    routes: cinemaRoutes(null),
    fetch: () => new Response(null, { status: 404 }),
  });
}

/** A booking event stream is a subset of the generic shape the runner reads. */
export type { BookingEvent };

function gitCommit(): string | null {
  try {
    const r = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: import.meta.dir });
    return r.exitCode === 0 ? r.stdout.toString().trim() : null;
  } catch {
    return null;
  }
}
