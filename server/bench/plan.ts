import type { AgentSpec, RunConfig } from "../../src/arena/types";
import { DEFAULT_CONFIG } from "../../src/arena/types";
import { type BookingAgentSpec, type BookingConfig, DEFAULT_BOOKING_CONFIG } from "../../src/booking/types";
import type { BenchConfig, BookingBenchConfig, TetrisBenchConfig } from "./config";
import type { BenchEntrant } from "./entrants";

// The matches a bench runs, in order: variants, then clocks, then seeds. Each
// entrant plays as one board (Tetris) or one booking customer (Grab the Seat),
// with its id and label as the agent's id and name.

interface MatchPlanBase {
  key: string;
  variant: string;
  /** Share of models that must be done for the stop rule. Frozen matches play to the end, so this is 1. */
  stopShare: number;
}

export interface TetrisMatchPlan extends MatchPlanBase {
  environment: "tetris";
  config: RunConfig;
}

export interface BookingMatchPlan extends MatchPlanBase {
  environment: "booking";
  config: BookingConfig;
}

/** One match, as the environment names it. */
export type MatchPlan = TetrisMatchPlan | BookingMatchPlan;

/** Pieces each board places in a frozen match: frozenPieces for survive, maxPieces for a sprint, which ends at 40 lines. */
export function frozenPiecesFor(cfg: TetrisBenchConfig): number {
  return cfg.goal === "sprint40" ? cfg.maxPieces : cfg.frozenPieces;
}

const bookingAgents = (entrants: BenchEntrant[]): BookingAgentSpec[] =>
  entrants.map((e) => ({ id: e.id, name: e.label, kind: e.kind, sourceId: e.id }));

export function planMatches(cfg: BenchConfig, entrants: BenchEntrant[]): MatchPlan[] {
  return cfg.environment === "booking" ? bookingPlans(cfg, entrants) : tetrisPlans(cfg, entrants);
}

function tetrisPlans(cfg: TetrisBenchConfig, entrants: BenchEntrant[]): MatchPlan[] {
  const agents: AgentSpec[] = entrants.map((e) => ({ id: e.id, name: e.label, kind: e.kind, sourceId: e.id }));
  const plans: MatchPlan[] = [];
  for (const variant of cfg.variants) {
    for (const clock of cfg.clocks) {
      for (const seed of cfg.seeds) {
        const frozen = clock === "frozen";
        const framePieces = frozenPiecesFor(cfg);
        plans.push({
          environment: "tetris",
          key: `${variant}-${clock}-seed${seed}`,
          variant,
          config: {
            ...DEFAULT_CONFIG,
            seed,
            mode: clock,
            targetLines: cfg.goal === "sprint40" ? 40 : 0,
            maxDurationMs: frozen ? framePieces * (DEFAULT_CONFIG.frozenTimeoutMs + 1000) : cfg.maxDurationMs,
            maxPieces: frozen ? framePieces : cfg.maxPieces,
            agents: agents.map((a) => ({ ...a })),
          },
          stopShare: frozen ? 1 : cfg.stopWhenFinished,
        });
      }
    }
  }
  return plans;
}

function bookingPlans(cfg: BookingBenchConfig, entrants: BenchEntrant[]): MatchPlan[] {
  const agents = bookingAgents(entrants);
  const plans: MatchPlan[] = [];
  for (const variant of cfg.variants) {
    for (const clock of cfg.clocks) {
      for (const seed of cfg.seeds) {
        plans.push({
          environment: "booking",
          key: `${variant}-${clock}-seed${seed}`,
          variant,
          config: {
            ...DEFAULT_BOOKING_CONFIG,
            seed,
            mode: clock,
            tasks: cfg.tasks,
            lives: cfg.lives,
            maxSteps: cfg.maxSteps,
            stopWhenOut: cfg.stopWhenFinished,
            agents: agents.map((a) => ({ ...a })),
          },
          // Booking's own stop rule (stopWhenOut) ends the match after the reveal that
          // takes enough models out, so the runner must never stop it mid-task: a stop
          // before that reveal would skip the tasks still to be played.
          stopShare: 1,
        });
      }
    }
  }
  return plans;
}
