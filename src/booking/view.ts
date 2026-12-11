import type { AgentStats, BookingMatch, StepLog, TaskResult } from "./simulation";
import { seatPrice } from "./tasks";
import { type AgentKind, type ClockMode, type Page, ROWS, SEATS_PER_ROW } from "./types";

// What the console draws, as plain data. A mock run in the page builds it from
// the match every frame; a browser run builds it on the server and streams it,
// so both look the same.

/** One character per seat, row by row: f free, o over budget, t taken, x just taken, l taken from the model, s selected, h held, b booked. */
export type SeatCode = "f" | "o" | "t" | "x" | "l" | "s" | "h" | "b";

export interface SiteView {
  page: Page;
  time: number;
  holdLeft: number | null;
  holdMs: number;
  windowMs: number;
  /** The model is on a seat map, checkout or confirmation (otherwise the map shows the target show, dimmed). */
  looking: boolean;
  wrongShow: { day: string; time: string } | null;
  seats: string;
  feeRows: string[];
}

export interface AgentView {
  id: string;
  name: string;
  kind: AgentKind;
  lives: number;
  points: number;
  out: boolean;
  status: "working" | "done" | "idle";
  busy: "opening" | "reading" | "clicking" | null;
  /** Time spent thinking on the open question, or null when the model isn't thinking. */
  thinkingMs: number | null;
  lostRecently: boolean;
  site: SiteView | null;
  log: StepLog[];
  results: TaskResult[];
  stats: Omit<AgentStats, "latencies"> & { latencies: number[] };
  harnessMs: number;
}

export interface MatchView {
  t: number;
  finished: boolean;
  phase: "task" | "reveal" | "done";
  taskIndex: number;
  taskT: number;
  revealLeft: number;
  mode: ClockMode;
  tasks: number;
  lives: number;
  /** The run drives real browser tabs (screenshots available per model). */
  browser: boolean;
  task: {
    index: number;
    level: number;
    film: string;
    day: string;
    time: string;
    seats: number;
    maxPrice: number;
    wantsAisle: boolean;
    windowMs: number;
  } | null;
  agents: AgentView[];
}

export function toView(m: BookingMatch, browser = false): MatchView {
  const t = m.task;
  return {
    t: m.t,
    finished: m.finished,
    phase: m.phase,
    taskIndex: m.taskIndex,
    taskT: m.taskT,
    revealLeft: m.revealLeft,
    mode: m.config.mode,
    tasks: m.config.tasks,
    lives: m.config.lives,
    browser,
    task: t && {
      index: t.index,
      level: t.level,
      film: t.film,
      day: t.day,
      time: t.time,
      seats: t.seats,
      maxPrice: t.maxPrice,
      wantsAisle: t.wantsAisle,
      windowMs: t.windowMs,
    },
    agents: m.agents.map((a) => {
      const p = a.pending;
      const thinking = p && !a.busy && !(p.answer && p.arrivesAt! <= m.t) ? m.t - p.requestedAt : null;
      return {
        id: a.id,
        name: a.name,
        kind: a.kind,
        lives: a.lives,
        points: a.points,
        out: a.out,
        status: a.status,
        busy: a.busy,
        thinkingMs: thinking,
        lostRecently: a.lostAt !== null && m.t - a.lostAt < 900,
        site: a.site && siteView(a.site),
        log: a.log.slice(-12),
        results: a.results,
        stats: a.stats,
        harnessMs: a.harnessMs,
      };
    }),
  };
}

function siteView(site: NonNullable<BookingMatch["agents"][number]["site"]>): SiteView {
  const task = site.task;
  const looking = site.page === "seats" || site.page === "checkout" || site.page === "booked";
  const show = (looking ? site.show : null) ?? site.target;
  const booked = site.booking?.seats ?? [];
  const taken = site.taken.get(show.id)!;
  const flash = new Map(site.recent.filter((r) => r.showId === show.id).map((r) => [r.seat, r.fromMe]));
  const mine = show.id === site.showId;
  let seats = "";
  for (const r of ROWS)
    for (let n = 1; n <= SEATS_PER_ROW; n++) {
      const id = `${r}${n}`;
      seats += booked.includes(id)
        ? "b"
        : mine && site.held.includes(id)
          ? "h"
          : mine && site.selected.includes(id)
            ? "s"
            : flash.has(id)
              ? flash.get(id)
                ? "l"
                : "x"
              : taken.has(id)
                ? "t"
                : seatPrice(show, id) > task.maxPrice
                  ? "o"
                  : "f";
    }
  return {
    page: site.page,
    time: site.time,
    holdLeft: site.page === "checkout" ? Math.max(0, site.holdUntil - site.time) : null,
    holdMs: task.holdMs,
    windowMs: task.windowMs,
    looking,
    wrongShow: looking && show.id !== task.targetShowId ? { day: show.day, time: show.time } : null,
    seats,
    feeRows: ROWS.filter((r) => show.fee[r] > 0),
  };
}
