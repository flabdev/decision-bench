import { readdir, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { BOOKING_PROFILES } from "../../src/booking/agents";
import type { AgentKind, BookingEvent, ClockMode, TrapKind } from "../../src/booking/types";
import type { BenchSummary, ModelSummary, SummarizeOptions } from "./results";

// Summarizes a Grab the Seat bench folder per model, averaged over seeds. Only the
// generic decision events and the run/task events are read. The two charts read the
// same fields a Tetris summary fills, so the shapes line up; the booking table
// adds the numbers a booking run is judged on (booked tasks, points, traps).

/** A booking mock's id: its numbers are simulated, like a Tetris mock's. */
const BOOKING_MOCK_IDS = new Set<string>(BOOKING_PROFILES.map((p) => p.id));
const TRAP_KINDS: readonly TrapKind[] = ["featured", "fee", "addon", "split", "google", "budget", "wrong-show"];

/** One model's booking results, the numbers of the table's booking columns. All counts are means per run except traps. */
export interface BookingModelResult {
  id: string;
  label: string;
  /** The agent's kind, from the model summary (ModelSummary keeps it as a plain string). */
  kind: string;
  mock: boolean;
  seeds: number;
  /** Tasks booked (met every requirement), mean per run. */
  booked: number;
  /** Bookings that broke the task (over budget, split seats, an add-on), mean per run. */
  badBookings: number;
  /** Tasks with no booking (sold out, gave up or timed out), mean per run. */
  noBooking: number;
  /** Points scored, mean per run. */
  points: number;
  /** Trap clicks by kind, pooled over the runs. */
  traps: Record<TrapKind, number>;
  /** Mean clicks that led to a booking, over the booked tasks; null when it never booked. */
  stepsPerBooking: number | null;
  costUsd: number;
}

/** A booking folder: the chart summary, plus the per-model numbers the table prints. */
export interface BookingBench {
  summary: BenchSummary;
  results: BookingModelResult[];
}

interface BookingMatch {
  mode: ClockMode;
  seed: number;
  agents: { id: string; name: string; kind?: AgentKind }[];
  events: BookingEvent[];
}

type Decision = Extract<BookingEvent, { t: "decision" }>;
type TaskFinished = Extract<BookingEvent, { t: "task_finished" }>;
type RunStarted = Extract<BookingEvent, { t: "run_started" }>;

/** The kind a booking log does not carry: a known mock/baseline's kind, else the configured model's, else language. */
function profileKind(id: string, kinds?: ReadonlyMap<string, string>): AgentKind {
  return BOOKING_PROFILES.find((p) => p.id === id)?.kind ?? (kinds?.get(id) === "system-one" ? "system-one" : "llm");
}

/** Booking logs carry no mode of their own; the site task events say it is a Grab the Seat run. */
const BOOKING_EVENTS = new Set(["task_started", "task_finished"]);

/**
 * "booking" or "tetris", from the folder's bench.json/settings.json environment when
 * it names one, else from the first log's events. A folder whose logs are from two
 * environments throws, naming them in the order they are first seen.
 */
export async function environmentIn(dir: string): Promise<"tetris" | "booking"> {
  const names = (await readdir(dir)).filter((f) => f.endsWith(".jsonl")).sort();
  const seen: string[] = [];
  for (const name of names) {
    const env = environmentOfLog(await Bun.file(join(dir, name)).text());
    if (env && !seen.includes(env)) seen.push(env);
  }
  const bench = await readJson<{ environment?: { id?: string } }>(join(dir, "bench.json"));
  const settings = await readJson<{ environment?: { id?: string } }>(join(dir, "settings.json"));
  const named = bench?.environment?.id ?? settings?.environment?.id;
  if ((named === "booking" || named === "tetris") && !seen.includes(named)) seen.push(named);
  if (seen.length > 1) throw new Error(`Logs from two environments: ${seen.join(" and ")}`);
  return seen[0] === "booking" ? "booking" : "tetris";
}

/** What one log's events say the environment is, or null when run_started is missing. */
function environmentOfLog(text: string): "tetris" | "booking" | null {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  let first: BookingEvent | null = null;
  try {
    first = JSON.parse(lines[0] ?? "") as BookingEvent;
  } catch {
    // A log whose first line is torn is not a mismatch; it just says nothing here.
    return null;
  }
  if (first?.t !== "run_started") return null;
  for (const line of lines.slice(1)) {
    try {
      if (BOOKING_EVENTS.has((JSON.parse(line) as BookingEvent).t)) return "booking";
    } catch {
      // A torn last line of a cut-short log: only the events before it matter.
      break;
    }
  }
  return "tetris";
}

/** Summarizes a Grab the Seat folder: the fields the two charts read, plus tasksPerRun for the footer. */
export async function summarizeBooking(dir: string, options: SummarizeOptions = {}): Promise<BenchSummary> {
  return (await bookingBench(dir, options)).summary;
}

/** Reads a booking folder once: the chart summary and the per-model table inputs. */
export async function bookingBench(dir: string, options: SummarizeOptions = {}): Promise<BookingBench> {
  const names = (await readdir(dir)).filter((f) => f.endsWith(".jsonl")).sort();
  const matches: BookingMatch[] = [];
  const skipped: string[] = [];
  let newest = 0;
  for (const name of names) {
    const file = join(dir, name);
    const { events, complete } = parseBookingLog(await Bun.file(file).text(), name);
    const started = events.find((e): e is RunStarted => e.t === "run_started");
    if (!started) continue;
    if (!complete) {
      skipped.push(name);
      continue;
    }
    // A booking log's run_started carries only the agents; the key carries the clock and seed, like Tetris.
    const key = matchKey(name);
    matches.push({ mode: key?.mode ?? "realtime", seed: key?.seed ?? 0, agents: started.config.agents, events });
    newest = Math.max(newest, (await stat(file)).mtimeMs);
  }
  if (matches.length === 0) throw new Error(skipped.length > 0 ? `${dir} has no finished match logs` : `${dir} has no match logs`);

  const bench = await readJson<{ name?: string; environment?: Environment; createdAt?: string; config?: { tasks?: number } }>(
    join(dir, "bench.json"),
  );
  const settings = await readJson<{ environment?: Environment; booking?: { tasks?: number } }>(join(dir, "settings.json"));
  const env = bench?.environment ?? settings?.environment;

  const agents = new Map<string, AgentKind>();
  const labels = new Map<string, string>();
  for (const m of matches)
    for (const a of m.agents) {
      // A booking run_started carries only the id and name; the kind comes from the mock profiles, or a real model's own file.
      if (!agents.has(a.id)) agents.set(a.id, profileKind(a.id, options.kinds));
      if (!labels.has(a.id)) labels.set(a.id, a.name);
    }

  const models = [...agents.entries()].map(([id, kind]) => summarizeBookingModel(id, kind, matches, options.labels?.get(id) ?? labels.get(id) ?? id));
  // Stable sort: the baseline last, then by correct answers per live run, most first.
  models.sort((a, b) => Number(a.kind === "baseline") - Number(b.kind === "baseline") || (b.live?.correct ?? 0) - (a.live?.correct ?? 0));

  const stamp = bench?.createdAt ?? new Date(newest).toISOString();
  const summary: BenchSummary = {
    name: bench?.name ?? basename(resolve(dir)),
    environment: env?.id ? (env.version ? `${env.id} v${env.version}` : env.id) : "booking",
    seeds: new Set(matches.map((m) => m.seed)).size,
    frozenPieces: null,
    realtimeSeconds: null,
    tasksPerRun: bench?.config?.tasks ?? settings?.booking?.tasks ?? tasksIn(matches[0]),
    deadlines: deadlineRange(matches.filter((m) => m.mode === "realtime")),
    games: { frozen: seedsOn(matches, "frozen"), realtime: seedsOn(matches, "realtime") },
    totalCostUsd: matches.reduce((sum, m) => sum + costOf(m.events, (agentId) => !BOOKING_MOCK_IDS.has(agentId ?? "")), 0),
    skipped,
    date: stamp.slice(0, 10),
    models,
  };
  return { summary, results: summary.models.map((m) => bookingResultFor(m, matches)) };
}

interface Environment {
  id?: string;
  version?: string;
}

function seedsOn(matches: BookingMatch[], mode: ClockMode): number {
  return new Set(matches.filter((m) => m.mode === mode).map((m) => m.seed)).size;
}

/** The clock and seed a log file was played with, from its key "standard-<clock>-seed<n>"; null when it fits no key. */
function matchKey(file: string): { mode: ClockMode; seed: number } | null {
  const m = /^(.+)-(frozen|realtime)-seed(\d+)\.jsonl$/.exec(file);
  return m ? { mode: m[2] as ClockMode, seed: Number(m[3]) } : null;
}

/** Distinct tasks a match opened, for a folder built without a settings.json. */
function tasksIn(match: BookingMatch): number | null {
  return new Set(match.events.filter((e) => e.t === "task_started").map((e) => e.task)).size || null;
}

function summarizeBookingModel(id: string, kind: AgentKind, all: BookingMatch[], label: string): ModelSummary {
  const mine = all.filter((m) => m.agents.some((a) => a.id === id));
  const frozen = mine.filter((m) => m.mode === "frozen");
  const realtime = mine.filter((m) => m.mode === "realtime");

  // A match counts when it has at least one answer; the rate within it is best answers over answers.
  const goodMoves = (matches: BookingMatch[]) =>
    matches.flatMap((m) => {
      const ok = decisionsOf(m, id).filter((d) => d.status === "ok");
      return ok.length ? [(100 * ok.filter((d) => d.grade === "best").length) / ok.length] : [];
    });
  const pausedRates = goodMoves(frozen);
  const rates = pausedRates.length ? pausedRates : goodMoves(realtime);
  const goodMovesFrom: ClockMode | null = pausedRates.length ? "frozen" : rates.length ? "realtime" : null;

  const splits = realtime.map((m) => liveDecisions(m, id));
  const deadlines = realtime.flatMap((m) => decisionsOf(m, id).map((d) => d.deadlineMs));
  const latencies = mine.flatMap((m) => decisionsOf(m, id).map((d) => d.latencyMs));

  return {
    id,
    label,
    kind,
    mock: BOOKING_MOCK_IDS.has(id),
    seeds: new Set(mine.map((m) => m.seed)).size,
    goodMoveRate: mean(rates),
    goodMovesFrom,
    frozenLines: null,
    medianMs: median(latencies),
    realtimeLanded: null,
    tooLate: null,
    live: splits.length
      ? {
          correct: mean(splits.map((d) => d.correct)) ?? 0,
          other: mean(splits.map((d) => d.other)) ?? 0,
          late: mean(splits.map((d) => d.late)) ?? 0,
        }
      : null,
    deadlineMs: median(deadlines),
    costUsd: mine.reduce((sum, m) => sum + costOf(m.events, (agentId) => agentId === id), 0),
  };
}

/** One model's decisions in one live match, split three ways: correct on time, another move on time, and too late. */
function liveDecisions(m: BookingMatch, agentId: string): { correct: number; other: number; late: number } {
  const split = { correct: 0, other: 0, late: 0 };
  for (const d of decisionsOf(m, agentId)) {
    if (d.status !== "ok") split.late += 1;
    else if (d.grade === "best") split.correct += 1;
    else split.other += 1;
  }
  return split;
}

function decisionsOf(m: BookingMatch, agentId: string): Decision[] {
  return m.events.filter((e): e is Decision => e.t === "decision" && e.agentId === agentId);
}

function taskFinishedOf(m: BookingMatch, agentId: string): TaskFinished[] {
  return m.events.filter((e): e is TaskFinished => e.t === "task_finished" && e.agentId === agentId);
}

/** The longest and shortest time any model was given for a live step; null without live runs. */
function deadlineRange(matches: BookingMatch[]): { maxMs: number; minMs: number } | null {
  const all = matches.flatMap((m) => m.events.filter((e): e is Decision => e.t === "decision").map((d) => d.deadlineMs));
  return all.length ? { maxMs: Math.max(...all), minMs: Math.min(...all) } : null;
}

/** Decision spend plus the cost events for paid answers that arrived after their turn moved on. */
function costOf(events: BookingEvent[], include: (agentId: string | undefined) => boolean): number {
  return events.reduce((sum, e) => {
    if (e.t !== "decision" && e.t !== "cost") return sum;
    if (!include(e.agentId)) return sum;
    return sum + (e.t === "cost" ? e.usage.costUsd : (e.usage?.costUsd ?? 0));
  }, 0);
}

function bookingResultFor(model: ModelSummary, all: BookingMatch[]): BookingModelResult {
  const mine = all.filter((m) => m.agents.some((a) => a.id === model.id));
  const perRun = (count: (finishes: TaskFinished[]) => number) => mean(mine.map((m) => count(taskFinishedOf(m, model.id)))) ?? 0;
  const booked = (finishes: TaskFinished[]) => finishes.filter((f) => f.outcome === "booked").length;
  const bad = (finishes: TaskFinished[]) => finishes.filter((f) => f.outcome === "bad-booking").length;
  const none = (finishes: TaskFinished[]) =>
    finishes.filter((f) => f.outcome === "sold-out" || f.outcome === "gave-up" || f.outcome === "timeout").length;

  const traps = Object.fromEntries(TRAP_KINDS.map((k) => [k, 0])) as Record<TrapKind, number>;
  for (const m of mine) for (const d of decisionsOf(m, model.id)) if (d.status === "ok" && d.trap) traps[d.trap] += 1;

  return {
    id: model.id,
    label: model.label,
    kind: model.kind,
    mock: model.mock,
    seeds: model.seeds,
    booked: perRun(booked),
    badBookings: perRun(bad),
    noBooking: perRun(none),
    points: mean(mine.map((m) => taskFinishedOf(m, model.id).reduce((sum, f) => sum + f.points, 0))) ?? 0,
    traps,
    stepsPerBooking: stepsPerBooking(mine, model.id),
    costUsd: model.costUsd,
  };
}

/** Mean clicks that led to a booking, over the booked tasks of the model; null when it never booked. */
function stepsPerBooking(matches: BookingMatch[], agentId: string): number | null {
  const steps: number[] = [];
  for (const m of matches) {
    for (const f of taskFinishedOf(m, agentId)) {
      if (f.outcome !== "booked") continue;
      steps.push(decisionsOf(m, agentId).filter((d) => d.task === f.task).length);
    }
  }
  return mean(steps);
}

/** The booking table: one row per model, the columns a booking run is decided on. */
export function formatBookingTable(summary: BenchSummary, results: BookingModelResult[]): string {
  const n = summary.tasksPerRun;
  const byId = new Map(summary.models.map((m) => [m.id, m]));
  const headers = [
    "Model",
    "Type",
    "Booked (of N)",
    "Bad bookings",
    "Points",
    "On time",
    "Correct",
    "Good-move rate",
    "Time allowed (median)",
    "Typical answer time",
    "Cost",
  ];
  const rows = results.map((r) => {
    const m = byId.get(r.id);
    const onTime = m?.live ? share(m.live.correct + m.live.other, total(m.live)) : null;
    const correct = m?.live ? share(m.live.correct, total(m.live)) : null;
    return [
      r.label,
      kindLabel(r.kind),
      `${num1(r.booked)} of ${n ?? "?"}`,
      num1(r.badBookings),
      num1(r.points),
      percent(onTime),
      percent(correct),
      percent(m?.goodMoveRate ?? null),
      duration(m?.deadlineMs ?? null),
      duration(m?.medianMs ?? null),
      usd(r.costUsd),
    ];
  });
  return markdownTable(headers, rows);
}

const KIND_LABEL: Record<AgentKind, string> = { "system-one": "decision", llm: "language", baseline: "baseline" };

function kindLabel(kind: string): string {
  return KIND_LABEL[kind as AgentKind] ?? kind;
}

function total(live: { correct: number; other: number; late: number }): number {
  return live.correct + live.other + live.late;
}

/** A share (already a percentage) rounded to a whole percent; "—" when there is no data. */
function percent(v: number | null): string {
  return v === null ? "—" : `${Math.round(v)}%`;
}

/** A segment as a whole-number percentage of a whole. */
function share(n: number, whole: number): number | null {
  return whole > 0 ? (100 * n) / whole : null;
}

/** A mean: a whole number stays whole, otherwise one decimal. */
function num1(v: number): string {
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/** Milliseconds under a second read as ms, otherwise seconds with one decimal. */
function duration(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function usd(v: number): string {
  if (v === 0) return "$0";
  return v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`;
}

/** A Markdown table with padded columns, like the stats script's. */
function markdownTable(headers: string[], rows: string[][]): string {
  const cells = [headers, ...rows];
  const widths = headers.map((_, i) => Math.max(...cells.map((r) => (r[i] ?? "").length)));
  const line = (r: string[]) => `| ${r.map((c, i) => (c ?? "").padEnd(widths[i])).join(" | ")} |`;
  return [line(headers), `|${widths.map((w) => "-".repeat(w + 2)).join("|")}|`, ...rows.map(line)].join("\n");
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/** The middle value of the sorted list (the upper one when the count is even), as the Tetris summary takes it. */
function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * The booking events of one log. A line that is not JSON throws, naming the file and
 * line; the exception is a torn last line of a log that never finished.
 */
function parseBookingLog(text: string, file: string): { events: BookingEvent[]; complete: boolean } {
  const lines = text
    .split("\n")
    .map((line, i) => ({ n: i + 1, line }))
    .filter((l) => l.line.trim() !== "");
  const events: BookingEvent[] = [];
  let last: string | undefined;
  for (const [k, { n, line }] of lines.entries()) {
    let event: BookingEvent;
    try {
      event = JSON.parse(line) as BookingEvent;
    } catch {
      if (k === lines.length - 1 && last !== "run_finished") break;
      throw new Error(`${file}: line ${n} is not valid JSON`);
    }
    last = event.t;
    events.push(event);
  }
  return { events, complete: last === "run_finished" };
}

async function readJson<T>(file: string): Promise<T | null> {
  const f = Bun.file(file);
  return (await f.exists()) ? ((await f.json()) as T) : null;
}
