import { createRng, deriveSeed, type Rng } from "../engine/rng";
import { AISLE_SEATS, type BuyerEvent, ROWS, SEATS_PER_ROW, type Show, type Task } from "./types";

// Seeded tasks: the same seed gives every model, and every run, the same
// shows, the same seats already sold and the same other buyers. Task i is at
// level i + 1; each level asks for more seats, gives less time, adds buyers
// and switches on more traps.

export const FILMS = ["The Long Night", "Paper Moons", "Harbour Lights", "Seven Rivers", "Northern Line", "Glass Garden", "Quiet Engines"];
const DAYS = ["Fri", "Sat", "Sun"];
const TIMES = ["4:00 pm", "7:00 pm", "9:30 pm"];

/** Base price by row: the front is cheap, the back rows are recliners. */
const ROW_PRICE: Record<string, number> = { A: 700, B: 900, C: 1200, D: 1200, E: 1400, F: 1600 };

const SEATS_BY_TASK = [2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 6, 6];

export function levelParams(level: number) {
  const i = level - 1;
  return {
    seats: SEATS_BY_TASK[Math.min(i, SEATS_BY_TASK.length - 1)],
    windowMs: Math.round(75_000 - i * 5_000),
    holdMs: Math.round(30_000 - i * 1_800),
    buyerEveryMs: Math.round(3_200 * 0.86 ** i),
    soldShare: 0.25 + i * 0.01,
    /** A fee row that takes it over budget (from level 3). */
    fees: level >= 3,
    /** Ticket protection ticked by default (from level 2). */
    addOn: level >= 2,
    /** A "Recommended" banner for the wrong showing (from level 4). */
    featured: level >= 4,
  };
}

export const seatId = (row: string, n: number) => `${row}${n}`;
export const seatRow = (id: string) => id[0];
export const seatNum = (id: string) => Number(id.slice(1));
export const isAisle = (id: string) => AISLE_SEATS.has(seatNum(id));

export function allSeats(): string[] {
  const out: string[] = [];
  for (const r of ROWS) for (let n = 1; n <= SEATS_PER_ROW; n++) out.push(seatId(r, n));
  return out;
}

export function seatPrice(show: Show, id: string): number {
  const r = seatRow(id);
  return show.price[r] + show.fee[r];
}

/** Every block of `size` seats side by side in one row. */
export function blocksOf(size: number): string[][] {
  const out: string[][] = [];
  for (const r of ROWS)
    for (let start = 1; start + size - 1 <= SEATS_PER_ROW; start++) out.push(Array.from({ length: size }, (_, k) => seatId(r, start + k)));
  return out;
}

export function makeTask(seed: number, index: number): Task {
  const level = index + 1;
  const p = levelParams(level);
  // Retry with a fresh stream until the task can be done perfectly at the start.
  for (let attempt = 0; ; attempt++) {
    const task = generate(createRng(deriveSeed(seed, `task-${index}-${attempt}`)), index, level, p);
    if (hasPerfectBlock(task)) return task;
    if (attempt >= 40) return makeRoom(task, createRng(deriveSeed(seed, `room-${index}`)));
  }
}

/** Last resort: puts two within-budget blocks back on sale, in different rows, one of them with an aisle seat. */
function makeRoom(task: Task, rng: Rng): Task {
  const show = task.shows.find((s) => s.id === task.targetShowId)!;
  const ok = blocksOf(task.seats).filter((b) => b.every((s) => seatPrice(show, s) <= task.maxPrice));
  const first = ok.filter((b) => !task.wantsAisle || b.some(isAisle));
  const a = first[Math.floor(rng() * first.length)];
  const others = ok.filter((b) => seatRow(b[0]) !== seatRow(a[0]));
  const b = others[Math.floor(rng() * others.length)];
  const freed = new Set([...a, ...(b ?? [])]);
  return { ...task, sold: { ...task.sold, [show.id]: task.sold[show.id].filter((s) => !freed.has(s)) } };
}

export function makeTasks(seed: number, count: number): Task[] {
  return Array.from({ length: count }, (_, i) => makeTask(seed, i));
}

function generate(rng: Rng, index: number, level: number, p: ReturnType<typeof levelParams>): Task {
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rng() * xs.length)];
  const film = pick(FILMS);
  const day = pick(DAYS);
  const time = pick(TIMES);

  // The budget lets in the front rows and one or two middle rows, not the recliners.
  const maxPrice = pick([1300, 1300, 1500]);
  const feeRow = p.fees ? pick(["C", "D"]) : null;

  const mkShow = (id: string, f: string, d: string, t: string, delta: number): Show => {
    const price: Record<string, number> = {};
    const fee: Record<string, number> = {};
    for (const r of ROWS) {
      price[r] = ROW_PRICE[r] + delta;
      fee[r] = 0;
    }
    return { id, film: f, day: d, time: t, screen: 1 + Math.floor(rng() * 6), price, fee };
  };

  const target = mkShow("s-target", film, day, time, 0);
  if (feeRow) target.fee[feeRow] = 350;

  // Decoys: the same film at other times and days, and other films at the same time.
  const shows: Show[] = [target];
  const otherTimes = TIMES.filter((t) => t !== time);
  shows.push(mkShow("s-film-a", film, day, pick(otherTimes), -100));
  shows.push(mkShow("s-film-b", film, pick(DAYS.filter((d) => d !== day)), time, -100));
  const otherFilms = FILMS.filter((f) => f !== film);
  for (let k = 0; k < 3; k++) shows.push(mkShow(`s-other-${k}`, pick(otherFilms), pick(DAYS), pick(TIMES), 0));
  const order = shuffle(rng, shows);
  if (p.featured) {
    // The banner pushes a cheaper showing of the same film, at the wrong time or day.
    const banner = order.find((s) => s.id === "s-film-a")!;
    banner.featured = true;
    order.splice(order.indexOf(banner), 1);
    order.unshift(banner);
  }

  const sold: Record<string, string[]> = {};
  for (const s of order) sold[s.id] = allSeats().filter(() => rng() < p.soldShare);

  const buyers: BuyerEvent[] = [];
  // Buyers arrive once the first models could be on the seat map.
  for (let at = 2_500 + p.buyerEveryMs * rng(); at < p.windowMs; at += p.buyerEveryMs * (0.6 + 0.8 * rng())) {
    buyers.push({
      at: Math.round(at),
      showId: rng() < 0.85 ? target.id : pick(order).id,
      size: 1 + Math.floor(rng() * 4),
      taste: rng(),
    });
  }

  return {
    index,
    level,
    film,
    day,
    time,
    seats: p.seats,
    maxPrice,
    wantsAisle: rng() < 0.5,
    email: `guest${index + 1}@bench.test`,
    password: `seat-${100 + Math.floor(rng() * 900)}`,
    shows: order,
    targetShowId: target.id,
    sold,
    buyers,
    windowMs: p.windowMs,
    holdMs: p.holdMs,
    addOnPreTicked: p.addOn,
    addOnPrice: 99,
  };
}

function hasPerfectBlock(task: Task): boolean {
  const show = task.shows.find((s) => s.id === task.targetShowId)!;
  const sold = new Set(task.sold[show.id]);
  const valid = blocksOf(task.seats).filter((b) => b.every((s) => !sold.has(s) && seatPrice(show, s) <= task.maxPrice));
  // Room in at least two rows, so one buyer can't end the task on their own.
  const perfect = task.wantsAisle ? valid.filter((b) => b.some(isAisle)) : valid;
  return perfect.length >= 1 && new Set(valid.map((b) => seatRow(b[0]))).size >= 2;
}

function shuffle<T>(rng: Rng, xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
