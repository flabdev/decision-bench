import { DEFAULT_CONFIG } from "../../src/arena/types";
import type { Turn } from "../../src/core/types";
import { INSTRUCTIONS } from "../../src/booking/simulation";
import { SiteCopy } from "../../src/booking/site";
import { makeTask } from "../../src/booking/tasks";
import { type BookingTurnDetail, DEFAULT_BOOKING_CONFIG } from "../../src/booking/types";
import { sampleTurn } from "../sample";
import type { TestResult } from "../sample";
import type { BenchConfig } from "./config";
import type { BenchEntrant } from "./entrants";
import { frozenPiecesFor } from "./plan";

// Checks every entrant before a bench starts, and estimates how long and how much
// the whole bench can take. The estimate is an upper bound: matches stop early when
// enough boards finish, and fast-pace matches take no wall-clock time.
//
// A booking bench checks its live models with one booking turn (the first task's
// sign-in page) instead of a Tetris move, so the latency and cost it measures are
// the ones booking will ask for.

export interface Check {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  latencyMs?: number;
  costUsd?: number;
}

export interface Estimate {
  matches: number;
  pace: "fast" | "wall";
  maxMinutes: number;
  maxCostUsd: number;
}

/**
 * One real answer per live entrant, all at once, with `turn`. Mocks pass without a call;
 * unavailable entrants fail without one. The default turn is a Tetris move; a booking
 * bench passes `bookingCheckTurn()`.
 */
export async function preflight(
  entrants: BenchEntrant[],
  test: (e: BenchEntrant, turn: Turn) => Promise<TestResult>,
  turn: Turn = sampleTurn(),
): Promise<Check[]> {
  return Promise.all(entrants.map((e) => check(e, test, turn)));
}

async function check(e: BenchEntrant, test: (e: BenchEntrant, turn: Turn) => Promise<TestResult>, turn: Turn): Promise<Check> {
  if (e.unavailable) return { id: e.id, label: e.label, ok: false, detail: e.unavailable };
  if (!e.live) return { id: e.id, label: e.label, ok: true, detail: "mock, no API calls" };
  try {
    const r = await test(e, turn);
    const ok = r.status === "ok";
    return {
      id: e.id,
      label: e.label,
      ok,
      detail: ok ? `chose ${r.choice} from ${r.options} options` : (r.detail ?? r.status),
      latencyMs: r.latencyMs,
      costUsd: r.usage?.costUsd ?? 0,
    };
  } catch (err) {
    return { id: e.id, label: e.label, ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * One booking turn to check a live model with: the first task's sign-in page for
 * seed 1, built headless, so no browser is needed. Its observation starts with GOAL.
 */
export function bookingCheckTurn(): Turn<BookingTurnDetail> {
  const site = new SiteCopy(makeTask(1, 0));
  const { grades } = site.grade();
  const naive = site.naive();
  const options = site.options();
  const ids: Record<string, string> = {};
  const detailOptions = options.map((o, i) => {
    const id = String(i + 1);
    ids[o.key] = id;
    return { id, key: o.key, text: o.text };
  });
  const gradeById: Record<string, "best" | "fine" | "wasted" | "harmful"> = {};
  detailOptions.forEach((o) => {
    gradeById[o.id] = grades[o.key] ?? "wasted";
  });
  return {
    id: "check",
    instructions: INSTRUCTIONS,
    observation: [{ type: "text", text: site.observation() }],
    action: { kind: "choice", options: detailOptions.map(({ id, text }) => ({ id, text })) },
    deadlineMs: DEFAULT_BOOKING_CONFIG.frozenTimeoutMs,
    requestedAt: 0,
    detail: {
      agentId: "check",
      task: 0,
      page: site.page,
      options: detailOptions,
      best: detailOptions.filter((o) => gradeById[o.id] === "best").map((o) => o.id),
      grades: gradeById,
      naive: naive ? (ids[naive] ?? "1") : "1",
    },
  };
}

export function estimate(cfg: BenchConfig, entrants: BenchEntrant[], checks: Check[]): Estimate {
  const perVariant = cfg.variants.length * cfg.seeds.length;
  const frozenMatches = cfg.clocks.includes("frozen") ? perVariant : 0;
  const realtimeMatches = cfg.clocks.includes("realtime") ? perVariant : 0;
  const matches = frozenMatches + realtimeMatches;
  // A booking bench with the browser on is wall-paced even for mock-only line-ups, since a real Chromium sets the pace.
  const pace = paceFor(entrants, cfg.environment === "booking" && cfg.browser);
  const live = new Set(entrants.filter((e) => e.live).map((e) => e.id));
  const liveChecks = checks.filter((c) => c.ok && live.has(c.id));
  // A frozen match waits for its slowest model on every piece, so the slowest answer sets its pace.
  const slowestMs = Math.max(0, ...liveChecks.map((c) => c.latencyMs ?? 0));

  let maxMinutes = 0;
  let maxCostUsd = 0;
  if (cfg.environment === "booking") {
    const { tasks, maxSteps } = cfg;
    if (pace === "wall") {
      maxMinutes =
        (realtimeMatches * tasks * (bookingMaxWindowMs(tasks) + DEFAULT_BOOKING_CONFIG.revealMs) +
          frozenMatches * tasks * maxSteps * (slowestMs + DEFAULT_BOOKING_CONFIG.actMs)) /
        60_000;
    }
    // A model may answer every step of every task, in every match.
    const moves = matches * tasks * maxSteps;
    for (const c of liveChecks) maxCostUsd += (c.costUsd ?? 0) * moves;
    return { matches, pace, maxMinutes, maxCostUsd };
  }

  const framePieces = frozenPiecesFor(cfg);
  if (pace === "wall") {
    maxMinutes = (realtimeMatches * cfg.maxDurationMs) / 60_000 + (frozenMatches * framePieces * (slowestMs + 1000)) / 60_000;
  }
  for (const c of liveChecks) {
    const turnMs = (c.latencyMs ?? 0) + DEFAULT_CONFIG.entryDelayMs;
    const realtimeTurns = Math.min(cfg.maxPieces, Math.ceil(cfg.maxDurationMs / turnMs));
    const turns = frozenMatches * framePieces + realtimeMatches * realtimeTurns;
    maxCostUsd += (c.costUsd ?? 0) * turns;
  }
  return { matches, pace, maxMinutes, maxCostUsd };
}

/** The longest sales window any of the bench's tasks opens with, from the level's own window. */
function bookingMaxWindowMs(tasks: number): number {
  let max = 0;
  for (let i = 0; i < tasks; i++) max = Math.max(max, makeTask(1, i).windowMs);
  return max;
}

export function paceFor(entrants: BenchEntrant[], forceWall = false): "fast" | "wall" {
  return forceWall || entrants.some((e) => e.live) ? "wall" : "fast";
}

export function formatChecks(checks: Check[]): string {
  const width = Math.max(0, ...checks.map((c) => c.label.length));
  return checks
    .map((c) => {
      const latency = c.latencyMs === undefined ? "" : `${Math.round(c.latencyMs)} ms`;
      return `${c.ok ? "✓" : "✗"} ${c.label.padEnd(width)}  ${latency.padStart(8)}  ${c.detail}`.trimEnd();
    })
    .join("\n");
}

export function formatEstimate(e: Estimate): string {
  const matches = `${e.matches} ${e.matches === 1 ? "match" : "matches"}`;
  if (e.pace === "fast") return `${matches}, fast pace: needs no waiting and costs nothing`;
  return `${matches}, wall-clock pace: at most ${Math.ceil(e.maxMinutes)} min and ${usd(e.maxCostUsd)}`;
}

/** Rounds up to the next cent, so the printed figure never undershoots. */
function usd(v: number): string {
  const cents = Math.ceil(Math.round(v * 1e6) / 1e4) / 100;
  return `$${cents.toFixed(2)}`;
}
