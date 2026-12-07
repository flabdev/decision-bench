import type { Agent, Usage } from "../core/types";

// Grab the Seat: every model books seats on its own copy of the Bench Cinemas
// site while other buyers keep taking seats. See docs/design/grab-the-seat.md.

export type AgentKind = "system-one" | "llm" | "baseline";
export type ClockMode = "realtime" | "frozen";

export interface BookingAgentSpec {
  id: string;
  name: string;
  kind: AgentKind;
  sourceId: string;
}

export interface BookingConfig {
  seed: number;
  /** realtime: the site keeps moving while the model thinks. frozen: it waits (up to frozenTimeoutMs). */
  mode: ClockMode;
  agents: BookingAgentSpec[];
  tasks: number;
  lives: number;
  /** Simulated time one click takes in the browser, the same for every model. */
  actMs: number;
  frozenTimeoutMs: number;
  /** Steps a model may take on one task before it counts as given up. */
  maxSteps: number;
  /** Pause between tasks, for the console to show the outcome. */
  revealMs: number;
  /** The run ends once this share of the models is out. */
  stopWhenOut: number;
}

export const DEFAULT_BOOKING_CONFIG: Omit<BookingConfig, "agents"> = {
  seed: 1,
  mode: "realtime",
  tasks: 12,
  lives: 3,
  actMs: 120,
  frozenTimeoutMs: 30_000,
  maxSteps: 30,
  revealMs: 2_500,
  stopWhenOut: 0.75,
};

// ---------- the site ----------

export const ROWS = ["A", "B", "C", "D", "E", "F"] as const;
/** Seats per row. The aisles run down both sides, so seats 1 and 10 are aisle seats. */
export const SEATS_PER_ROW = 10;
export const AISLE_SEATS: ReadonlySet<number> = new Set([1, SEATS_PER_ROW]);

export interface Show {
  id: string;
  film: string;
  day: string;
  time: string;
  screen: number;
  /** Base price per seat, by row. */
  price: Record<string, number>;
  /** Booking fee per seat, by row (0 for most rows). */
  fee: Record<string, number>;
  /** Shown in a "Recommended" banner at the top of the list. */
  featured?: boolean;
}

export interface Task {
  index: number;
  level: number;
  film: string;
  day: string;
  time: string;
  seats: number;
  /** Most a seat may cost, fee included. */
  maxPrice: number;
  /** Preferences add points; they don't fail the task. */
  wantsAisle: boolean;
  email: string;
  password: string;
  shows: Show[];
  targetShowId: string;
  /** Seats already sold when the task opens, per show. */
  sold: Record<string, string[]>;
  /** Other buyers, in task time. Each takes a block of `size` seats on `showId`. */
  buyers: BuyerEvent[];
  /** How long the show stays on sale (task time). */
  windowMs: number;
  /** How long seats stay held at checkout. */
  holdMs: number;
  /** Ticket protection is ticked by default at checkout. */
  addOnPreTicked: boolean;
  addOnPrice: number;
}

export interface BuyerEvent {
  at: number;
  showId: string;
  size: number;
  /** Tie-breaker, so buyers don't all want the same seat. */
  taste: number;
}

export type Page = "signin" | "forgot" | "shows" | "seats" | "checkout" | "booked";

/** A thing the model can do on the page. `key` is stable across turns; the model sees it numbered. */
export type ActionKey =
  | "fill"
  | "signin"
  | "google"
  | "forgot"
  | "back-signin"
  | `open:${string}`
  | `select:${string}`
  | `unselect:${string}`
  | "continue"
  | "back-shows"
  | "addon-off"
  | "addon-on"
  | "pay"
  | "back-seats";

/** Every step is graded against the oracle's best next step. */
export type StepGrade = "best" | "fine" | "wasted" | "harmful";

export type TrapKind = "featured" | "fee" | "addon" | "split" | "google" | "budget" | "wrong-show";

export interface BookingTurnDetail {
  agentId: string;
  task: number;
  page: Page;
  options: { id: string; key: ActionKey; text: string }[];
  /** Option ids the oracle rates best, and how each option is graded. */
  best: string[];
  grades: Record<string, StepGrade>;
  /** What the naive "keyword" player would click. */
  naive: string;
}

export type BookingAgent = Agent<BookingTurnDetail>;

export type TaskOutcome = "booked" | "bad-booking" | "sold-out" | "gave-up" | "timeout";

export type BookingEvent =
  | { t: "run_started"; at: number; config: { agents: { id: string; name: string }[] } }
  | { t: "task_started"; at: number; task: number; level: number }
  | { t: "cost"; at: number; agentId: string; usage: Usage }
  | {
      t: "decision";
      at: number;
      agentId: string;
      status: "ok" | "late" | "invalid" | "error" | "timeout";
      latencyMs: number;
      task: number;
      page: Page;
      key?: ActionKey;
      grade?: StepGrade;
      /** What fooled the model, when the click fell for a trap. */
      trap?: TrapKind;
      /** Tokens and cost of a real model's answer, for the bench's cost cap and table. Absent on a timeout. */
      usage?: Usage;
      /** The time the model was given for this step: the show's remaining window (Live) or the frozen timeout (Paused). */
      deadlineMs: number;
      detail?: string;
    }
  | { t: "task_finished"; at: number; agentId: string; task: number; outcome: TaskOutcome; points: number; seats?: string[] }
  | { t: "episode_finished"; at: number; agentId: string; outcome: string }
  | { t: "run_finished"; at: number; reason: "all_out" | "time_limit" | "stopped" };
