import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { bookingSources } from "../booking/sources";
import type { Env } from "../models/env";
import { testModel } from "../sample";
import { createSource, listSources, models, refreshHealth } from "../sources";
import { type BookingBench, bookingBench, environmentIn, formatBookingTable } from "./bookingResults";
import { CHART_PARTS, type ChartPart, renderChart } from "./chart";
import { type BenchConfig, BenchConfigError, loadBench, parseBench, type TetrisBenchConfig } from "./config";
import { agentFor, type BenchEntrant, resolveEntrants } from "./entrants";
import { planMatches } from "./plan";
import { bookingCheckTurn, type Check, estimate, formatChecks, formatEstimate, paceFor, preflight } from "./preflight";
import { type BenchSummary, type ModelSummary, summarizeBench } from "./results";
import { type MatchOutcome, ResumeMismatchError, runMatches, writeManifest } from "./runner";

// The `bun bench` command line: init writes the example files, doctor checks a bench
// without playing it, run plays it (after the same checks), demo plays a built-in
// bench of mock models that needs no keys.

export interface Io {
  out(text: string): void;
  confirm(question: string): Promise<boolean>;
  /** The environment the models read their keys from. Defaults to Bun.env. */
  env?: Env;
}

const ROOT = resolve(import.meta.dir, "../..");
const EXAMPLE = join(ROOT, "bench.example.yaml");
const ENV_EXAMPLE = join(ROOT, ".env.example");
const STATS = join(ROOT, "scripts/stats.ts");

const USAGE = `Usage:
  bun bench init [file] [--force]              write bench.yaml and .env from the examples
  bun bench doctor [file]                      check every model, its key and the estimate
  bun bench run [file] [--yes] [--out dir]     play the bench (asks first when it uses live models)
  bun bench demo [--out dir]                   play the demo bench with mock models, no keys needed
  bun bench chart <folder> [--out prefix] [--allow-mock] [--replace folder]   write the two results charts (light and dark SVG) next to the logs;
                                               --replace takes the rows of models that played in that folder from it (a re-run)
The file defaults to bench.yaml. The output folder defaults to runs/bench/<name>.`;

/** The built-in bench: every mock profile, both clocks, one seed. */
export function demoConfig(overrides: Partial<TetrisBenchConfig> = {}): TetrisBenchConfig {
  const base = parseBench({
    name: "demo",
    environment: "tetris",
    seeds: [1],
    clocks: ["frozen", "realtime"],
    variants: ["described"],
    tetris: { goal: "survive", maxDurationMs: 120_000, maxPieces: 300 },
    models: ["jev", "llm-fast", "llm-frontier", "llm-flaky", "heuristic", "random"],
  });
  return { ...base, ...overrides };
}

export const DEMO: TetrisBenchConfig = demoConfig();

/** Runs one command; returns the process exit code. */
export async function main(argv: string[], io: Io, demo: TetrisBenchConfig = DEMO): Promise<number> {
  const [command, ...rest] = argv;
  if (command === undefined || command === "help") {
    io.out(USAGE);
    return 0;
  }
  const args = parseArgs(rest, command);
  if (args.error) {
    io.out(`${args.error}\n${USAGE}`);
    return 1;
  }
  switch (command) {
    case "init":
      return init(args, io);
    case "doctor":
      return doctor(args, io);
    case "run":
      return run(args, io);
    case "demo":
      return runDemo(args, io, demo);
    case "chart":
      return chart(args, io);
    default:
      io.out(`Unknown command "${command}".\n${USAGE}`);
      return 1;
  }
}

interface Args {
  positional: string[];
  flags: Set<string>;
  out?: string;
  /** chart only: a folder whose models replace the same models' rows (a disclosed re-run). */
  replace?: string;
  error?: string;
}

function parseArgs(rest: string[], command: string): Args {
  const args: Args = { positional: [], flags: new Set() };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--force" || arg === "--yes" || (arg === "--allow-mock" && command === "chart")) {
      args.flags.add(arg);
    } else if (arg === "--out") {
      const dir = rest[++i];
      if (dir === undefined) return { ...args, error: "--out needs a folder" };
      args.out = dir;
    } else if (arg === "--replace" && command === "chart") {
      const dir = rest[++i];
      if (dir === undefined) return { ...args, error: "--replace needs a folder" };
      args.replace = dir;
    } else if (arg.startsWith("--")) {
      return { ...args, error: `unknown option ${arg}` };
    } else {
      args.positional.push(arg);
    }
  }
  return args;
}

function init(args: Args, io: Io): number {
  const file = resolve(args.positional[0] ?? "bench.yaml");
  if (existsSync(file) && !args.flags.has("--force")) {
    io.out(`${file} already exists; use --force to overwrite it.`);
    return 1;
  }
  copyFileSync(EXAMPLE, file);
  io.out(`Wrote ${file}`);
  // Bun reads .env from the folder it runs in; the bench file's folder is that folder for the default file.
  const env = join(dirname(file), ".env");
  if (!existsSync(env)) {
    copyFileSync(ENV_EXAMPLE, env);
    chmodSync(env, 0o600);
    io.out(`Wrote ${env} from .env.example`);
  }
  io.out(`Next: edit ${basename(file)}, put keys in .env, then run bun bench doctor`);
  return 0;
}

async function doctor(args: Args, io: Io): Promise<number> {
  const ins = await inspect("doctor", args.positional[0] ?? "bench.yaml", io);
  if (!ins) return 1;
  io.out(formatChecks(ins.checks));
  io.out(formatEstimate(estimate(ins.cfg, ins.entrants, ins.checks)));
  return ins.checks.every((c) => c.ok) ? 0 : 1;
}

async function run(args: Args, io: Io): Promise<number> {
  const ins = await inspect("run", args.positional[0] ?? "bench.yaml", io);
  if (!ins) return 1;
  io.out(formatChecks(ins.checks));
  io.out(formatEstimate(estimate(ins.cfg, ins.entrants, ins.checks)));
  const failed = ins.checks.filter((c) => !c.ok).length;
  if (failed > 0) {
    io.out(`Not started: ${failed} check${failed === 1 ? "" : "s"} failed.`);
    return 1;
  }
  if (
    paceFor(ins.entrants, ins.cfg.environment === "booking" && ins.cfg.browser) === "wall" &&
    !args.flags.has("--yes") &&
    !(await io.confirm("Start?"))
  ) {
    io.out("Not started.");
    return 0;
  }
  const paid = ins.entrants.filter((e) => e.live).map((e) => e.id);
  return play(ins.cfg, ins.entrants, args.out ?? join("runs", "bench", ins.cfg.name), io, paid);
}

async function runDemo(args: Args, io: Io, demo: TetrisBenchConfig): Promise<number> {
  const entrants = resolveEntrants(demo.models, listSources(), Bun.env);
  const outDir = args.out ?? join("runs", "bench", demo.name);
  const code = await play(demo, entrants, outDir, io, []);
  if (code !== 0) return code;
  io.out(`Output folder: ${outDir}`);
  io.out(`Replay a match: bun dev, then open the page and load a .jsonl file from ${outDir}`);
  io.out("Next: bun bench init");
  return 0;
}

async function chart(args: Args, io: Io): Promise<number> {
  const folder = args.positional[0];
  if (folder === undefined) {
    io.out(`chart needs a bench folder.\n${USAGE}`);
    return 1;
  }
  let summary: BenchSummary;
  let booking: BookingBench | null = null;
  try {
    // A booking folder gets the booking summary and the extra table; a Tetris folder (or one whose logs are ambiguous) keeps the old path.
    if ((await environmentIn(folder)) === "booking") {
      booking = await bookingBench(folder, { labels: await modelLabels(), kinds: await modelKinds() });
      if (args.replace !== undefined)
        booking = replaceModels(booking, await bookingBench(args.replace, { labels: await modelLabels(), kinds: await modelKinds() }));
      summary = booking.summary;
    } else {
      if (args.replace !== undefined) throw new Error("--replace works on Grab the Seat folders only.");
      summary = await summarizeBench(folder, { labels: await modelLabels() });
    }
  } catch (err) {
    io.out(err instanceof Error ? err.message : String(err));
    return 1;
  }
  // A mock that is not a baseline would print simulated numbers beside real ones, so chart refuses it. Baselines are reference rows and always allowed.
  const mocks = summary.models.filter((m) => m.mock && m.kind !== "baseline").map((m) => m.id);
  if (mocks.length > 0 && !args.flags.has("--allow-mock")) {
    io.out(`This bench includes mock models (${mocks.join(", ")}); their numbers are simulated. Use --allow-mock to draw it anyway.`);
    return 1;
  }

  const prefix = outPrefix(args.out, folder);
  mkdirSync(dirname(prefix), { recursive: true });
  for (const part of CHART_PARTS) {
    for (const theme of ["light", "dark"] as const) {
      const file = `${prefix}-${part}-${theme}.svg`;
      await Bun.write(file, renderChart(summary, theme, part));
      io.out(`Wrote ${relative(process.cwd(), file)}`);
    }
  }
  const left = summary.skipped.length;
  if (left > 0) io.out(`Left out ${left} unfinished match log${left === 1 ? "" : "s"}: ${summary.skipped.join(", ")}`);
  for (const m of summary.models) io.out(modelLine(m));
  if (booking) io.out(`\n${formatBookingTable(summary, booking.results)}`);
  for (const part of CHART_PARTS) io.out(pictureSnippet(relative(process.cwd(), prefix), part));
  return 0;
}

/**
 * The bench with each model that also played in `rerun` taken from the re-run instead, in the same place.
 * For a disclosed re-run of one model on the same seeds and settings; the main folder's logs stay as they were.
 */
export function replaceModels(main: BookingBench, rerun: BookingBench): BookingBench {
  const models = new Map(rerun.summary.models.map((m) => [m.id, m]));
  const results = new Map(rerun.results.map((r) => [r.id, r]));
  const missing = main.summary.models.filter((m) => models.has(m.id) && !results.has(m.id));
  if (missing.length > 0) throw new Error(`The re-run has no booking results for ${missing.map((m) => m.id).join(", ")}.`);
  return {
    summary: { ...main.summary, models: main.summary.models.map((m) => models.get(m.id) ?? m) },
    results: main.results.map((r) => results.get(r.id) ?? r),
  };
}

/**
 * The prefix of the chart files. An --out that ends in a slash, or names an existing folder, is a folder:
 * the files go in it as results-choices-light.svg, results-decisions-dark.svg and so on.
 */
function outPrefix(out: string | undefined, folder: string): string {
  // By default the charts go next to the logs they come from, so charting a run never overwrites the README's charts.
  if (out === undefined) return resolve(folder, "results");
  const isFolder = /[\\/]$/.test(out) || (existsSync(out) && statSync(out).isDirectory());
  return isFolder ? resolve(out, "results") : resolve(out);
}

/**
 * Display names by model id from models.json, so a chart of old logs shows today's names. A label still
 * holding a ${...} placeholder is left out, since it depends on .env.
 */
async function modelLabels(): Promise<Map<string, string>> {
  const file = Bun.file("models.json");
  if (!(await file.exists())) return new Map();
  const { models = [] } = (await file.json()) as { models?: { id: string; label?: string }[] };
  return new Map(models.flatMap((m) => (m.label && !m.label.includes("${") ? [[m.id, m.label] as [string, string]] : [])));
}

/** Each built-in model's kind, from its adapter: decision models are "system-one", the rest "llm". */
async function modelKinds(): Promise<Map<string, string>> {
  const file = Bun.file("models.json");
  if (!(await file.exists())) return new Map();
  const { models = [] } = (await file.json()) as { models?: { id: string; adapter?: string }[] };
  return new Map(models.map((m) => [m.id, m.adapter === "decision" ? "system-one" : "llm"] as [string, string]));
}

/** One line per model: label, good-move rate, median and real-time landed; "—" where there is no data. */
function modelLine(m: ModelSummary): string {
  const goodMoves = m.goodMoveRate === null ? "—" : `${Math.round(m.goodMoveRate)}%`;
  const median = m.medianMs === null ? "—" : m.medianMs < 1000 ? `${Math.round(m.medianMs)} ms` : `${(m.medianMs / 1000).toFixed(1)} s`;
  const landed = m.realtimeLanded === null ? "—" : Number.isInteger(m.realtimeLanded) ? String(m.realtimeLanded) : m.realtimeLanded.toFixed(1);
  if (m.realtimeLanded === null && m.live) {
    // Booking: no pieces, so the line gives the correct live decisions per run instead.
    const correct = Number.isInteger(m.live.correct) ? String(m.live.correct) : m.live.correct.toFixed(1);
    return `${m.label}: good moves ${goodMoves}, median ${median}, correct live decisions per run ${correct}`;
  }
  return `${m.label}: good moves ${goodMoves}, median ${median}, live pieces placed per run ${landed}`;
}

const ALT: Record<ChartPart, string> = {
  choices: "Good-move rate against typical answer time, one mark per model",
  decisions: "Decisions per live run, split into correct and on time, other move, and too late",
};

function pictureSnippet(prefix: string, part: ChartPart): string {
  return `<picture>
  <source media="(prefers-color-scheme: dark)" srcset="${prefix}-${part}-dark.svg">
  <img alt="${ALT[part]}" src="${prefix}-${part}-light.svg">
</picture>`;
}

interface Inspection {
  cfg: BenchConfig;
  entrants: BenchEntrant[];
  checks: Check[];
}

/** The steps doctor and run share. Prints the reason and returns null when the bench cannot be read. */
async function inspect(command: "doctor" | "run", file: string, io: Io): Promise<Inspection | null> {
  if (!Bun.semver.satisfies(Bun.version, ">=1.4.0")) {
    io.out(`bun bench needs Bun 1.4.0 or newer; this is Bun ${Bun.version}.`);
    return null;
  }
  if (!existsSync(file)) {
    io.out(`No ${file} found. Run "bun bench init" to create one, or pass a file: bun bench ${command} path/to/bench.yaml`);
    return null;
  }
  try {
    const cfg = await loadBench(file);
    await refreshHealth();
    const entrants = resolveEntrants(cfg.models, cfg.environment === "booking" ? bookingSources() : listSources(), io.env ?? Bun.env);
    const turn = cfg.environment === "booking" ? bookingCheckTurn() : undefined;
    const checks = await preflight(entrants, (e, t) => testModel(e.model ?? models.resolve(e.id), t), turn);
    return { cfg, entrants, checks };
  } catch (err) {
    if (!(err instanceof BenchConfigError)) throw err;
    // A file that cannot be read already starts with its path; validation errors do not.
    io.out(err.field === file ? err.message : `${file}: ${err.message}`);
    return null;
  }
}

/** Plays every match, writes the manifest and prints the stats of the logs. `paid` lists the live models, whose costs are real. */
async function play(cfg: BenchConfig, entrants: BenchEntrant[], outDir: string, io: Io, paid: string[]): Promise<number> {
  const booking = cfg.environment === "booking" ? { tasks: cfg.tasks, lives: cfg.lives, maxSteps: cfg.maxSteps, browser: cfg.browser } : undefined;
  let outcomes: MatchOutcome[];
  try {
    outcomes = await runMatches(planMatches(cfg, entrants), {
      outDir,
      // A booking bench with the browser on is wall-paced even for mocks, since a real Chromium sets the pace.
      pace: paceFor(entrants, cfg.environment === "booking" && cfg.browser),
      stopWhenFinished: cfg.stopWhenFinished,
      ...(booking ? { booking, browser: booking.browser } : {}),
      maxCostUsd: cfg.maxCostUsd,
      paidAgents: paid,
      // Booking plans build their agents from each model's id and config; the entrants are in the plan's agent order.
      ...(cfg.environment === "booking" ? { bookingEntrants: entrants } : {}),
      agentsFor: (plan) => {
        // A booking plan builds its own agents from each model's id and the seed; only Tetris uses these.
        if (plan.environment !== "tetris") return [];
        return plan.config.agents.map((spec, i) => agentFor(entrants[i], plan.config, spec, createSource));
      },
      onMatch: (o, index, total) => io.out(`[${index + 1}/${total}] ${o.key}: ${o.status} (${o.unfinished.length} unfinished)`),
    });
  } catch (err) {
    if (!(err instanceof ResumeMismatchError)) throw err;
    io.out(err.message);
    return 1;
  }
  await writeManifest(outDir, cfg, outcomes);
  io.out(`Wrote ${join(outDir, "bench.json")}`);

  const logs = outcomes.filter((o) => o.status !== "skipped").map((o) => o.file);
  if (logs.length > 0 && cfg.environment === "booking") {
    // The stats script reads Tetris logs; a booking bench prints its own table instead.
    const b = await bookingBench(outDir, { labels: await modelLabels(), kinds: await modelKinds() });
    io.out(formatBookingTable(b.summary, b.results));
  } else if (logs.length > 0) {
    const stats = Bun.spawn(["bun", STATS, ...logs], { stdout: "pipe", stderr: "inherit" });
    io.out((await new Response(stats.stdout).text()).trimEnd());
    await stats.exited;
  }
  return 0;
}

if (import.meta.main) {
  process.exit(
    await main(process.argv.slice(2), {
      out: console.log,
      confirm: async (q) => (prompt(`${q} [y/N]`) ?? "").trim().toLowerCase() === "y",
    }),
  );
}
