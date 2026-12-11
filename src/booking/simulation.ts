import type { Answer, Match, Turn } from "../core/types";
import { type Booking, SiteCopy } from "./site";
import { makeTask } from "./tasks";
import type {
  ActionKey,
  AgentKind,
  BookingAgent,
  BookingConfig,
  BookingEvent,
  BookingTurnDetail,
  Page,
  StepGrade,
  Task,
  TaskOutcome,
  TrapKind,
} from "./types";

// One Grab the Seat run on simulated time. Every model gets the same tasks at
// the same moment, each on its own copy of the site. A task closes when every
// model still in has booked or failed, or when sales close; after a short
// reveal the next one opens.

const SUBSTEP_MS = 10;

export const INSTRUCTIONS = [
  "You are booking cinema tickets on the Bench Cinemas website for a customer.",
  "Each turn you see the page as text and a numbered list of what you can do on it. Answer with one option.",
  "Meet the goal exactly: the right film, day and time; the number of seats asked for, side by side in one row; every seat within the budget, fees included; no extras.",
  "Other customers are buying seats at the same time, and held seats expire. Be quick, but a wrong booking is worse than none.",
].join("\n");

/** What a model reads on a page, and what it can do there. */
export interface PageView {
  text: string;
  options: { key: ActionKey; text: string }[];
}

/**
 * The browser: reads each model's page and carries out its clicks. Without
 * one, the match reads and changes the site's state directly (headless). The
 * site stands still while the browser works, so browser time never counts
 * against a model.
 */
export interface BookingHarness {
  /** A new task: point the model's tab at its fresh copy of the site. */
  open(agentId: string, site: SiteCopy): Promise<void>;
  perceive(agentId: string, site: SiteCopy): Promise<PageView>;
  /** Carries out the click. "late" when the page no longer offered it (a seat just taken). */
  act(agentId: string, site: SiteCopy, key: ActionKey, text: string): Promise<"ok" | "late">;
}

export interface StepLog {
  task: number;
  page: Page;
  text: string;
  status: "ok" | "late" | "invalid" | "error" | "timeout";
  grade?: StepGrade;
  trap?: TrapKind;
  latencyMs: number;
}

export interface TaskResult {
  task: number;
  outcome: TaskOutcome;
  points: number;
  seats: string[];
  aisle: boolean;
  /** Site time when the booking went through. */
  bookedAtMs?: number;
  steps: number;
  trap?: TrapKind;
}

export interface AgentStats {
  decisions: number;
  onTime: number;
  late: number;
  failed: number;
  correct: number;
  grades: Record<StepGrade, number>;
  latencies: number[];
  traps: Partial<Record<TrapKind, number>>;
  seatsLost: number;
}

interface Pending {
  turnId: string;
  requestedAt: number;
  options: Map<string, { key: ActionKey; text: string }>;
  grades: Record<string, StepGrade>;
  traps: Partial<Record<ActionKey, TrapKind>>;
  page: Page;
  /** The time the model was given for this step, logged on the decision. */
  deadlineMs: number;
  answer?: Answer;
  arrivesAt?: number;
  latencyMs?: number;
}

export interface AgentState {
  id: string;
  name: string;
  kind: AgentKind;
  sourceId: string;
  lives: number;
  points: number;
  out: boolean;
  /** The task this model is on: working, or done with a result. */
  status: "working" | "done" | "idle";
  site: SiteCopy | null;
  /** The open question, while the model thinks. */
  pending: Pending | null;
  /** The browser is carrying out the last click until then. */
  actUntil: number | null;
  steps: number;
  log: StepLog[];
  results: TaskResult[];
  stats: AgentStats;
  /** Seats this model selected that another buyer took, for the console's flash. */
  lostAt: number | null;
  /** The browser is opening, reading or clicking on this model's page. */
  busy: "opening" | "reading" | "clicking" | null;
  /** Total wall-clock time the browser spent on this model, kept out of its clock. */
  harnessMs: number;
  /** Bumped whenever a task starts or ends, so a late browser callback can tell it is stale. */
  gen: number;
}

export class BookingMatch implements Match<BookingEvent> {
  t = 0;
  finished = false;
  phase: "task" | "reveal" | "done" = "task";
  taskIndex = -1;
  task: Task | null = null;
  /** Time since the current task opened. */
  taskT = 0;
  revealLeft = 0;
  readonly agents: AgentState[];
  private impl: BookingAgent[];
  private carry = 0;
  private turnSeq = 0;
  private abort = new AbortController();
  private out: BookingEvent[] = [];

  constructor(
    readonly config: BookingConfig,
    agents: BookingAgent[],
    private harness: BookingHarness | null = null,
  ) {
    if (agents.length !== config.agents.length) throw new Error("Need exactly one agent per model");
    this.impl = agents;
    this.agents = config.agents.map((spec) => ({
      ...spec,
      lives: config.lives,
      points: 0,
      out: false,
      status: "idle",
      site: null,
      pending: null,
      actUntil: null,
      steps: 0,
      log: [],
      results: [],
      stats: {
        decisions: 0,
        onTime: 0,
        late: 0,
        failed: 0,
        correct: 0,
        grades: { best: 0, fine: 0, wasted: 0, harmful: 0 },
        latencies: [],
        traps: {},
        seatsLost: 0,
      },
      lostAt: null,
      busy: null,
      harnessMs: 0,
      gen: 0,
    }));
  }

  get active(): AgentState[] {
    return this.agents.filter((a) => !a.out);
  }

  start(): BookingEvent[] {
    this.out = [{ t: "run_started", at: 0, config: { agents: this.config.agents.map(({ id, name }) => ({ id, name })) } }];
    this.openTask(0);
    return this.flush();
  }

  step(dtMs: number): BookingEvent[] {
    this.carry += dtMs;
    while (this.carry >= SUBSTEP_MS && !this.finished) {
      this.carry -= SUBSTEP_MS;
      this.substep(SUBSTEP_MS);
    }
    return this.flush();
  }

  stop(): BookingEvent[] {
    this.abort.abort();
    if (this.finished) return [];
    this.finished = true;
    this.phase = "done";
    return [{ t: "run_finished", at: this.t, reason: "stopped" }];
  }

  private flush(): BookingEvent[] {
    const out = this.out;
    this.out = [];
    return out;
  }

  private openTask(index: number) {
    this.taskIndex = index;
    this.task = makeTask(this.config.seed, index);
    this.taskT = 0;
    this.phase = "task";
    this.out.push({ t: "task_started", at: this.t, task: index, level: this.task.level });
    for (const a of this.active) {
      a.site = new SiteCopy(this.task);
      a.status = "working";
      a.steps = 0;
      a.actUntil = null;
      a.pending = null;
      a.lostAt = null;
      a.gen++;
      if (this.harness) this.viaBrowser(a, "opening", this.harness.open(a.id, a.site), () => this.ask(a));
      else this.ask(a);
    }
  }

  /** Runs one browser step for a model; `then` runs only if the model is still on the same task. */
  private viaBrowser<T>(a: AgentState, busy: NonNullable<AgentState["busy"]>, work: Promise<T>, then: (v: T) => void) {
    const gen = a.gen;
    const started = performance.now();
    a.busy = busy;
    work.then(
      (v) => {
        a.harnessMs += performance.now() - started;
        if (a.gen !== gen || this.finished) return;
        a.busy = null;
        then(v);
      },
      (err) => {
        if (a.gen !== gen || this.finished) return;
        a.busy = null;
        console.error(`browser ${busy} failed for ${a.name}:`, err);
        this.finishTask(a, "gave-up");
      },
    );
  }

  private substep(dt: number) {
    this.t += dt;
    if (this.phase === "reveal") {
      this.revealLeft -= dt;
      if (this.revealLeft <= 0) this.next();
      return;
    }
    this.taskT += dt;
    const live = this.config.mode === "realtime";
    for (const a of this.active) {
      if (a.status !== "working") continue;
      const site = a.site!;
      // The site stands still while the browser works. Paused mode: it only moves while a click is carried out.
      if (!a.busy && (live || a.actUntil !== null)) {
        if (site.advance(dt).some((n) => n.includes("taken by another buyer"))) a.lostAt = this.t;
      }
      if (site.closed) {
        this.finishTask(a, "sold-out");
        continue;
      }
      if (a.actUntil !== null && this.t >= a.actUntil) {
        a.actUntil = null;
        this.ask(a);
      }
      this.deliver(a);
      if (a.status === "working" && !live && a.pending && !a.pending.answer && this.t - a.pending.requestedAt >= this.config.frozenTimeoutMs) {
        this.record(a, a.pending, "timeout", this.t - a.pending.requestedAt);
        a.pending = null;
        this.afterStep(a);
      }
    }
    if (this.active.every((a) => a.status !== "working")) {
      this.phase = "reveal";
      this.revealLeft = this.config.revealMs;
    }
  }

  private next() {
    const outCount = this.agents.filter((a) => a.out).length;
    const n = this.agents.length;
    if (outCount === n) return this.finish("all_out");
    if (this.taskIndex + 1 >= this.config.tasks) return this.finish("time_limit");
    if (n > 1 && outCount >= Math.ceil(n * this.config.stopWhenOut)) return this.finish("all_out");
    this.openTask(this.taskIndex + 1);
  }

  private finish(reason: "all_out" | "time_limit") {
    this.finished = true;
    this.phase = "done";
    this.abort.abort();
    for (const a of this.active) this.out.push({ t: "episode_finished", at: this.t, agentId: a.id, outcome: "finished" });
    this.out.push({ t: "run_finished", at: this.t, reason });
  }

  /** Shows the model the page and asks for one option. */
  private ask(a: AgentState) {
    const site = a.site!;
    if (this.harness) this.viaBrowser(a, "reading", this.harness.perceive(a.id, site), (view) => this.issue(a, view));
    else this.issue(a, { text: site.observation(), options: site.options() });
  }

  private issue(a: AgentState, view: PageView) {
    const site = a.site!;
    const opts = view.options;
    if (!opts.length) return;
    const { grades, traps } = site.grade();
    const naive = site.naive();
    const options = new Map<string, { key: ActionKey; text: string }>();
    const ids: Record<string, string> = {};
    opts.forEach((o, i) => {
      const id = String(i + 1);
      options.set(id, o);
      ids[o.key] = id;
    });
    const gradeById: Record<string, StepGrade> = {};
    for (const [id, o] of options) gradeById[id] = grades[o.key] ?? "wasted";
    const turnId = `t${++this.turnSeq}`;
    const live = this.config.mode === "realtime";
    const deadlineMs = live ? Math.max(0, site.task.windowMs - site.time) : this.config.frozenTimeoutMs;
    const pending: Pending = { turnId, requestedAt: this.t, options, grades: gradeById, traps, page: site.page, deadlineMs };
    a.pending = pending;
    const detail: BookingTurnDetail = {
      agentId: a.id,
      task: this.taskIndex,
      page: site.page,
      options: [...options].map(([id, o]) => ({ id, key: o.key, text: o.text })),
      best: [...options].filter(([id]) => gradeById[id] === "best").map(([id]) => id),
      grades: gradeById,
      naive: naive ? (ids[naive] ?? "1") : "1",
    };
    const turn: Turn<BookingTurnDetail> = {
      id: turnId,
      instructions: INSTRUCTIONS,
      observation: [{ type: "text", text: view.text }],
      action: { kind: "choice", options: detail.options.map(({ id, text }) => ({ id, text })) },
      deadlineMs,
      requestedAt: this.t,
      detail,
    };
    const impl = this.impl[this.agents.indexOf(a)];
    impl.request(
      turn,
      (answer, arrivesAt, latencyMs) => {
        if (a.pending !== pending || pending.answer || this.finished) {
          // A drop: the turn moved on (sold out, gave up, timed out) while the
          // API was still working. It charged for that answer, so log the spend
          // even though the decision itself is gone. A stopped run is not billed.
          if (a.pending !== pending && !pending.answer && !this.finished && (answer.usage?.costUsd ?? 0) > 0) {
            this.out.push({ t: "cost", at: this.t, agentId: a.id, usage: answer.usage! });
          }
          return;
        }
        pending.answer = answer;
        pending.arrivesAt = Math.max(arrivesAt, pending.requestedAt);
        pending.latencyMs = latencyMs ?? Math.max(0, arrivesAt - pending.requestedAt);
      },
      { now: () => this.t, signal: this.abort.signal },
    );
  }

  private deliver(a: AgentState) {
    const p = a.pending;
    if (!p?.answer || p.arrivesAt! > this.t) return;
    a.pending = null;
    const ans = p.answer;
    const latency = p.latencyMs!;
    if (ans.status !== "ok") {
      this.record(a, p, ans.status, latency);
      return this.afterStep(a);
    }
    const chosen = ans.choice === undefined ? undefined : p.options.get(ans.choice);
    if (!chosen) {
      this.record(a, p, "invalid", latency, undefined, `"${ans.choice}" is not one of the options`);
      return this.afterStep(a);
    }
    const site = a.site!;
    const done = (result: "ok" | "late") => {
      // The page may have moved on while the model thought: a seat taken, a hold expired.
      if (result === "late") {
        this.record(a, p, "late", latency, ans.choice, "The page changed before the answer arrived");
        return this.afterStep(a);
      }
      this.record(a, p, "ok", latency, ans.choice);
      if (site.booking) return this.bookingMade(a, site.booking);
      this.afterStep(a, true);
    };
    if (this.harness) return this.viaBrowser(a, "clicking", this.harness.act(a.id, site, chosen.key, chosen.text), done);
    if (!site.options().some((o) => o.key === chosen.key)) return done("late");
    site.apply(chosen.key);
    done("ok");
  }

  private afterStep(a: AgentState, acted = false) {
    a.steps++;
    if (a.steps >= this.config.maxSteps) return this.finishTask(a, "gave-up");
    if (acted) a.actUntil = this.t + this.config.actMs;
    else this.ask(a);
  }

  private record(a: AgentState, p: Pending, status: StepLog["status"], latencyMs: number, choice?: string, detail?: string) {
    const opt = choice === undefined ? undefined : p.options.get(choice);
    const grade = opt ? p.grades[choice!] : undefined;
    const trap = opt ? p.traps[opt.key] : undefined;
    const s = a.stats;
    s.decisions++;
    s.latencies.push(latencyMs);
    if (status === "ok") s.onTime++;
    else if (status === "late") s.late++;
    else s.failed++;
    if (grade) s.grades[grade]++;
    if (status === "ok" && grade === "best") s.correct++;
    if (trap && status === "ok") s.traps[trap] = (s.traps[trap] ?? 0) + 1;
    const text = opt ? opt.text : status === "timeout" ? "No answer in time" : status === "error" ? "Request failed" : "Not a valid option";
    a.log.push({ task: this.taskIndex, page: p.page, text, status, grade, trap: status === "ok" ? trap : undefined, latencyMs });
    if (a.log.length > 60) a.log.splice(0, a.log.length - 60);
    // Keep the match's own reason first: "999" is not one of the options says why
    // the answer was refused, and the answer's detail (a cut-off prompt) is
    // extra context, not a replacement.
    const answerDetail = p.answer?.detail;
    this.out.push({
      t: "decision",
      at: this.t,
      agentId: a.id,
      status,
      latencyMs,
      task: this.taskIndex,
      page: p.page,
      key: opt?.key,
      grade,
      trap: status === "ok" ? trap : undefined,
      usage: p.answer?.usage,
      deadlineMs: p.deadlineMs,
      detail: detail && answerDetail ? `${detail}; ${answerDetail}` : (detail ?? answerDetail),
    });
  }

  private bookingMade(a: AgentState, b: Booking) {
    const site = a.site!;
    const check = site.check(b);
    const task = site.task;
    if (!check.ok) return this.finishTask(a, "bad-booking", b, check.trap);
    const aisle = task.wantsAisle && site.aisleMet(b);
    // 100 for a valid booking, +20 for the aisle, and up to +30 for booking early in the sales window.
    const speed = Math.round(30 * Math.max(0, 1 - site.time / task.windowMs));
    this.finishTask(a, "booked", b, undefined, 100 + (aisle ? 20 : 0) + speed, aisle);
  }

  private finishTask(a: AgentState, outcome: TaskOutcome, b?: Booking, trap?: TrapKind, points = outcome === "bad-booking" ? 20 : 0, aisle = false) {
    const site = a.site!;
    a.status = "done";
    a.gen++;
    a.busy = null;
    a.pending = null;
    a.actUntil = null;
    a.points += points;
    a.stats.seatsLost += site.lostSeats;
    a.results.push({
      task: this.taskIndex,
      outcome,
      points,
      seats: b?.seats ?? [],
      aisle,
      bookedAtMs: b ? site.time : undefined,
      steps: a.steps,
      trap,
    });
    this.out.push({ t: "task_finished", at: this.t, agentId: a.id, task: this.taskIndex, outcome, points, seats: b?.seats });
    if (outcome !== "booked") {
      a.lives--;
      if (a.lives <= 0) {
        a.out = true;
        this.out.push({ t: "episode_finished", at: this.t, agentId: a.id, outcome: "out" });
      }
    }
  }
}
